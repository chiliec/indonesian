import { InlineKeyboard, InputFile } from 'grammy';
import type { BotCtx } from '../bot.js';
import { tryStudyVoice } from './practice.js';
import { SCENARIO_DONE } from './scenarios.js';
import { escapeHtml } from '../services/session/html.js';

const MAX_VOICE_SECONDS = 60;

export async function voiceHandler(ctx: BotCtx): Promise<void> {
  if (!ctx.from || !ctx.message?.voice) return;
  try {
    // nothing is listening: don't pay for a transcription nobody will use
    const [scenario, study] = await Promise.all([
      ctx.deps.conversation.deps.sessions.findActive(ctx.from.id),
      ctx.deps.study.deps.sessions.findActive(ctx.from.id),
    ]);
    if (!scenario && !study) {
      await ctx.reply('No active scenario. /scenarios');
      return;
    }

    // transcription is billed per minute
    if (ctx.message.voice.duration > MAX_VOICE_SECONDS) {
      await ctx.reply(`Please keep voice messages under ${MAX_VOICE_SECONDS} seconds.`);
      return;
    }

    const file = await ctx.getFile();
    const url = `https://api.telegram.org/file/bot${ctx.deps.token}/${file.file_path}`;
    const buf = Buffer.from(await (await fetch(url)).arrayBuffer());
    const transcript = await ctx.deps.deepgram.transcribe(buf, 'audio/ogg');
    if (!transcript) {
      await ctx.reply("Couldn't hear you — try again?");
      return;
    }
    await ctx.reply(`🗣 <i>${escapeHtml(transcript)}</i>`, { parse_mode: 'HTML' });

    if (await tryStudyVoice(ctx, transcript)) return;

    const session = await ctx.deps.conversation.deps.sessions.findActive(ctx.from.id);
    if (!session) {
      // mid-practice voice on a non-speaking exercise: ignore, same as typed text
      if (!study) await ctx.reply('No active scenario. /scenarios');
      return;
    }
    const result = await ctx.deps.conversation.handleUserTurn(
      session._id,
      transcript,
      ctx.message.voice.file_id,
    );
    const kb = new InlineKeyboard().text('💡 Correct me', `correct:${session._id.toString()}`);
    const text = result.characterReply + (result.ended ? SCENARIO_DONE : '');
    let audio: Buffer;
    try {
      audio = await ctx.deps.tts.synthesize(result.characterReply);
    } catch (err) {
      // the turn is already recorded, so the reply must still reach the user
      ctx.deps.logger.warn({ err }, 'tts failed; replying with text');
      await ctx.reply(text, { reply_markup: kb });
      return;
    }
    await ctx.replyWithVoice(new InputFile(audio, 'reply.ogg'), { caption: text, reply_markup: kb });
  } catch (err) {
    ctx.deps.logger.error({ err }, 'voice failed');
    await ctx.reply('⚠️ Something went wrong. Try again in a moment.');
  }
}
