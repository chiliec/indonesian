// src/services/anthropic.ts
import Anthropic from '@anthropic-ai/sdk';
import type { Logger } from 'pino';

export const MODEL_SONNET = 'claude-sonnet-5-5';
export const MODEL_HAIKU = 'claude-haiku-5-5';

/** Thinking is on by default on these models and counts toward max_tokens, so the
 *  cap leaves room for it; reply length is set by the prompts, not by the cap. */
const MAX_TOKENS = 2048;

export interface AnthropicTurn {
  role: 'user' | 'assistant';
  text: string;
}

export interface AnthropicMessage {
  role: 'user' | 'assistant';
  content: string;
}

export function buildMessageHistory(turns: AnthropicTurn[], limit = 40): AnthropicMessage[] {
  const sliced = turns.slice(-limit);
  return sliced.map((t) => ({ role: t.role, content: t.text }));
}

export interface AnthropicClientDeps {
  apiKey: string;
  logger: Logger;
}

export class AnthropicService {
  private client: Anthropic;

  constructor(private deps: AnthropicClientDeps) {
    this.client = new Anthropic({ apiKey: deps.apiKey });
  }

  /** One short text completion. Low effort: these are quick chat-sized tasks. */
  private async text(
    what: string,
    model: string,
    system: string,
    messages: AnthropicMessage[],
  ): Promise<string> {
    const res = await this.client.messages.create({
      model,
      max_tokens: MAX_TOKENS,
      output_config: { effort: 'low' },
      system,
      messages,
    });
    if (res.stop_reason === 'refusal') throw new Error(`${what}: model declined the request`);
    // read by type: a response can begin with thinking blocks
    const block = res.content.find((c) => c.type === 'text');
    if (!block || block.type !== 'text') throw new Error(`no text block in ${what}`);
    return block.text.trim();
  }

  async respondAsCharacter(systemPrompt: string, history: AnthropicMessage[]): Promise<string> {
    // a scenario opens with the character's line, but the API needs a user turn first
    const messages: AnthropicMessage[] =
      history[0]?.role === 'assistant'
        ? [{ role: 'user', content: '(The learner approaches. Begin the scene.)' }, ...history]
        : history;
    return this.text('response', MODEL_SONNET, systemPrompt, messages);
  }

  async correctTurn(userText: string, characterReply: string): Promise<string> {
    const sys = `You are an Indonesian-language tutor. The user is practicing Bahasa Indonesia in a role-play.
Given the user's last message in Indonesian, identify 1–3 small fixes (grammar, word choice, naturalness).
For each fix, show:  "❌ wrong → ✅ right" with a one-line explanation in English.
If the user's message was already natural, say so in one short line.
Keep total response under 6 lines. Never quote the character's reply.`;
    return this.text('correction', MODEL_HAIKU, sys, [
      { role: 'user', content: `User said: "${userText}"\nCharacter replied: "${characterReply}"` },
    ]);
  }

  async correctVoiceTurn(
    userText: string,
    characterReply: string,
  ): Promise<string> {
    const sys = `You are an Indonesian-language tutor. The user spoke (we have their Deepgram transcript).
Identify 1–3 fixes for grammar/word choice AND one pronunciation tip likely to help the learner
(based on common Indonesian-as-second-language pitfalls — final-syllable stress, "ng" sound, the
schwa "e", soft "c" as "ch"). Format: "❌ wrong → ✅ right" then "🔊 Pronunciation tip: …" in
English. Total under 6 lines.`;
    return this.text('voice correction', MODEL_HAIKU, sys, [
      {
        role: 'user',
        content: `User said (transcript): "${userText}"\nCharacter replied: "${characterReply}"`,
      },
    ]);
  }

  /** Is the learner's transcript an acceptable spoken rendering of the target? */
  async judgeSpokenAnswer(transcript: string, target: string): Promise<boolean> {
    const answer = await this.text(
      'judge response',
      MODEL_HAIKU,
      'You judge Indonesian speaking practice. The learner was asked to say the target phrase. ' +
        'Deepgram transcribed their speech. Answer YES if the transcript is an acceptable rendering ' +
        '(same meaning, minor transcription artifacts, particles like "saya" added) and NO otherwise. ' +
        'Answer with exactly YES or NO.',
      [{ role: 'user', content: `Target: "${target}"\nTranscript: "${transcript}"` }],
    );
    return answer.toUpperCase().startsWith('YES');
  }
}
