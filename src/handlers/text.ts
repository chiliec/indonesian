import { InlineKeyboard } from 'grammy';
import type { BotCtx } from '../bot.js';
import { matchAction } from './keyboard.js';
import { practiceHandler, tryStudyTyped } from './practice.js';
import { scenariosButtonHandler, SCENARIO_DONE } from './scenarios.js';
import { progressHandler } from './progress.js';
import { settingsCommand } from './settings.js';

export async function textHandler(ctx: BotCtx): Promise<void> {
  if (!ctx.from || !ctx.message?.text) return;
  if (ctx.message.text.startsWith('/')) return;

  const action = matchAction(ctx.message.text);
  if (action) {
    if (action === 'practice') return practiceHandler(ctx);
    if (action === 'scenarios') return scenariosButtonHandler(ctx);
    if (action === 'progress') return progressHandler(ctx);
    if (action === 'settings') return settingsCommand(ctx);
  }

  if (await tryStudyTyped(ctx)) return;

  const session = await ctx.deps.conversation.deps.sessions.findActive(ctx.from.id);
  if (!session) {
    // mid-practice typing on a button-based exercise: ignore instead of scenario noise
    if (await ctx.deps.study.deps.sessions.findActive(ctx.from.id)) return;
    await ctx.reply('No active scenario. Use /scenarios to pick one.');
    return;
  }
  try {
    const result = await ctx.deps.conversation.handleUserTurn(session._id, ctx.message.text);
    const kb = new InlineKeyboard().text('💡 Correct me', `correct:${session._id.toString()}`);
    await ctx.reply(result.characterReply + (result.ended ? SCENARIO_DONE : ''), { reply_markup: kb });
  } catch (err) {
    ctx.deps.logger.error({ err }, 'handleUserTurn failed');
    await ctx.reply('⚠️ Something went wrong. Try again in a moment.');
  }
}
