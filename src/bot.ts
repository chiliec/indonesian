import { Bot, Context } from 'grammy';
import type { Logger } from 'pino';
import { Types } from 'mongoose';
import type { UsersRepo } from './db/users.js';
import type { ConversationService } from './services/ConversationService.js';
import type { CorrectionService } from './services/CorrectionService.js';
import type { DeepgramService } from './services/DeepgramService.js';
import type { TtsService } from './services/TtsService.js';
import type { ScenarioEngine } from './services/scenarios/ScenarioEngine.js';
import type { Entitlement } from './services/Entitlement.js';
import { settingsCommand, settingsHelpCallback, settingsSpeakCallback, settingsLengthCallback, settingsDailyCallback, settingsRichCallback } from './handlers/settings.js';
import { mainKeyboard } from './handlers/keyboard.js';
import { scenariosCommand, startCallback } from './handlers/scenarios.js';
import { textHandler } from './handlers/text.js';
import { voiceHandler } from './handlers/voice.js';
import { endCommand } from './handlers/end.js';
import { subscribeCommand, recordSuccessfulPayment } from './handlers/subscribe.js';
import { statsCommand } from './handlers/stats.js';
import { practiceHandler, practiceStartCallback, modulePicker, sessionCallback, handleWidgetQuery } from './handlers/practice.js';
import type { WidgetQuery } from './services/session/widgetApi.js';
import type { QuizService } from './services/QuizService.js';
import type { AudioCacheRepo } from './db/audioCache.js';
import type { SessionEngine } from './services/session/SessionEngine.js';
import type { DailySentenceService } from './services/DailySentenceService.js';
import { sentenceCommand, dailyAnotherCallback } from './handlers/dailySentence.js';

/** The only commands advertised in Telegram's command menu. */
export const ADVERTISED_COMMANDS = [
  { command: 'start', description: 'Open the bot / show the keyboard' },
] as const;

/** Listed explicitly because Telegram delivers widget_query only when asked for it. */
export const ALLOWED_UPDATES = ['message', 'callback_query', 'pre_checkout_query', 'widget_query'] as const;

export interface BotDeps {
  token: string;
  usersRepo: UsersRepo;
  conversation: ConversationService;
  correction: CorrectionService;
  deepgram: DeepgramService;
  tts: TtsService;
  scenarioEngine: ScenarioEngine;
  entitlement: Entitlement;
  quiz: QuizService;
  audioCache: AudioCacheRepo;
  study: SessionEngine;
  dailySentence: DailySentenceService;
  adminIds: string;
  logger: Logger;
}

export interface BotCtx extends Context {
  deps: BotDeps;
}

export function createBot(deps: BotDeps): Bot<BotCtx> {
  const bot = new Bot<BotCtx>(deps.token);

  bot.use(async (ctx, next) => {
    ctx.deps = deps;
    if (ctx.from) await deps.usersRepo.touchUser(ctx.from.id);
    await next();
  });

  // Bot API 10.4 widget taps. grammy has no filter for this update type yet,
  // so it is read from the raw update (ctx.from is not set for it).
  bot.use(async (ctx, next) => {
    const q = (ctx.update as { widget_query?: WidgetQuery }).widget_query;
    if (!q) return next();
    await handleWidgetQuery(ctx.api, deps, q);
  });

  bot.command('start', async (ctx) => {
    await ctx.reply(
      'Welcome! I help you learn Indonesian. Tap ▶️ Practice to begin, or 🎭 Scenarios to chat.',
      { reply_markup: mainKeyboard() },
    );
  });

  bot.command('menu', settingsCommand); // silent alias
  bot.callbackQuery('menu:settings', settingsCommand);
  bot.callbackQuery('settings:help', settingsHelpCallback);
  bot.callbackQuery('settings:speak', settingsSpeakCallback);
  bot.callbackQuery('settings:length', settingsLengthCallback);
  bot.callbackQuery('settings:modules', modulePicker);

  bot.command('scenarios', scenariosCommand);
  bot.callbackQuery('menu:scenarios', scenariosCommand);
  bot.callbackQuery(/^start:.+$/, startCallback);

  bot.command('quiz', practiceHandler);
  bot.callbackQuery('menu:quiz', modulePicker);
  bot.callbackQuery(/^practice:start:.+$/, practiceStartCallback);
  bot.callbackQuery('p:again', practiceHandler);
  bot.callbackQuery(/^s:[0-9a-f]{24}:.+$/, sessionCallback);

  bot.command('sentence', sentenceCommand);
  bot.callbackQuery('ds:another', dailyAnotherCallback);
  bot.callbackQuery('settings:daily', settingsDailyCallback);
  bot.callbackQuery('settings:rich', settingsRichCallback);

  bot.command('end', endCommand);

  bot.command('subscribe', subscribeCommand);
  bot.callbackQuery('menu:subscribe', subscribeCommand);

  bot.command('stats', statsCommand);

  bot.on('pre_checkout_query', async (ctx) => {
    await ctx.answerPreCheckoutQuery(true);
  });

  bot.on('message:successful_payment', async (ctx) => {
    const sp = ctx.message?.successful_payment;
    if (!sp || !ctx.from) return;
    const promoted = await recordSuccessfulPayment({
      telegramId: ctx.from.id,
      telegramChargeId: sp.telegram_payment_charge_id,
      starsAmount: sp.total_amount,
      payload: sp.invoice_payload,
      usersRepo: deps.usersRepo,
    });
    if (promoted) {
      await ctx.reply('✅ Subscription active for 30 days. Enjoy unlimited practice!');
    }
  });

  bot.callbackQuery(/^correct:(.+)$/, async (ctx) => {
    if (!ctx.from || !ctx.callbackQuery.data) return;
    await ctx.answerCallbackQuery();
    const parts = ctx.callbackQuery.data.split(':');
    const sid = parts[1];
    if (!sid) return;
    let sessionObjectId: Types.ObjectId;
    try {
      sessionObjectId = new Types.ObjectId(sid);
    } catch {
      return;
    }
    const session = await deps.conversation.deps.sessions.findById(sessionObjectId);
    if (!session || session.telegramId !== ctx.from.id) return;
    const turns = session.turns;
    const reversedUserIdx = [...turns].reverse().findIndex((t) => t.role === 'user');
    if (reversedUserIdx < 0) return;
    const userTurnIdx = turns.length - 1 - reversedUserIdx;
    const userTurn = turns[userTurnIdx];
    const assistantTurn = turns[userTurnIdx + 1];
    if (!userTurn || !assistantTurn) return;
    try {
      const recap = await deps.correction.correctLastTurn({
        telegramId: ctx.from.id,
        sessionId: session._id,
        userText: userTurn.text,
        characterReply: assistantTurn.text,
        ...(userTurn.audioFileId ? { audioFileId: userTurn.audioFileId } : {}),
      });
      await ctx.reply(recap);
    } catch (err) {
      deps.logger.error({ err }, 'correctLastTurn failed');
      await ctx.reply('⚠️ Something went wrong. Try again in a moment.');
    }
  });

  bot.on('message:text', textHandler);
  bot.on('message:voice', voiceHandler);

  bot.catch((err) => {
    deps.logger.error({ err: err.error, update: err.ctx.update }, 'bot error');
  });

  return bot;
}
