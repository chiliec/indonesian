import { InlineKeyboard } from 'grammy';
import type { BotCtx } from '../bot.js';

/** appended to the character's last line when the scenario hit its turn limit */
export const SCENARIO_DONE = '\n\n🏁 Scenario complete! Tap 🎭 Scenarios to start another.';

export async function scenariosCommand(ctx: BotCtx): Promise<void> {
  const list = ctx.deps.scenarioEngine.list();
  const kb = new InlineKeyboard();
  for (const s of list) {
    kb.text(`${s.title.en} [${s.difficulty}]`, `start:${s.id}`).row();
  }
  await ctx.reply('Pick a scenario:', { reply_markup: kb });
}

export async function startCallback(ctx: BotCtx): Promise<void> {
  if (!ctx.callbackQuery?.data || !ctx.from) return;
  const m = ctx.callbackQuery.data.match(/^start:(.+)$/);
  if (!m || !m[1]) return;
  await ctx.answerCallbackQuery();

  // stale button for a removed scenario: bail before spending the daily quota
  if (!ctx.deps.scenarioEngine.get(m[1])) {
    await ctx.reply('That scenario is no longer available. Tap 🎭 Scenarios for the current list.');
    return;
  }
  const ent = await ctx.deps.entitlement.canStartScenario(ctx.from.id);
  if (!ent.allowed) {
    await ctx.reply(
      '⏳ Free limit reached for today. /subscribe for unlimited practice, or come back tomorrow.',
    );
    return;
  }
  // one input consumer at a time: starting a scenario retires any active practice card
  await ctx.deps.study.deps.sessions.abandonActive(ctx.from.id);
  const { opener } = await ctx.deps.conversation.start(ctx.from.id, m[1]);
  await ctx.reply(opener);
}

/**
 * 🎭 Scenarios button — if a scenario is active, resume it by re-sending the
 * last character line (with the Correct-me button); otherwise show the picker.
 */
export async function scenariosButtonHandler(ctx: BotCtx): Promise<void> {
  if (!ctx.from) return;
  const active = await ctx.deps.conversation.deps.sessions.findActive(ctx.from.id);
  if (!active) {
    await scenariosCommand(ctx);
    return;
  }
  const lastAssistant = [...active.turns].reverse().find((tn) => tn.role === 'assistant');
  const body = lastAssistant?.text ?? '';
  const kb = new InlineKeyboard().text('💡 Correct me', `correct:${active._id.toString()}`);
  await ctx.reply('⏩ Resuming your scenario…\n\n' + body, { reply_markup: kb });
}
