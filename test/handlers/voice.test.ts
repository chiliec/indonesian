import { test } from 'node:test';
import assert from 'node:assert/strict';
import { voiceHandler } from '../../src/handlers/voice.js';

function makeCtx(over: { scenario: unknown; tts: () => Promise<Buffer> }) {
  const out = { replies: [] as string[], voices: 0, transcribed: 0 };
  const ctx = {
    from: { id: 1 },
    message: { voice: { file_id: 'f1' } },
    getFile: async () => ({ file_path: 'voice/x.oga' }),
    reply: async (text: string) => { out.replies.push(text); },
    replyWithVoice: async () => { out.voices++; },
    deps: {
      token: 't',
      logger: { warn() {}, error() {} },
      conversation: {
        deps: { sessions: { findActive: async () => over.scenario } },
        handleUserTurn: async () => ({ characterReply: 'Mau ke mana?', turnCount: 3, ended: false }),
      },
      study: { deps: { sessions: { findActive: async () => null } }, submitSpoken: async () => null },
      deepgram: { transcribe: async () => { out.transcribed++; return 'halo <pak>'; } },
      tts: { synthesize: over.tts },
    },
  };
  return { ctx: ctx as never, out };
}

test('voice with nothing active is not transcribed', async () => {
  const { ctx, out } = makeCtx({ scenario: null, tts: async () => Buffer.alloc(1) });
  await voiceHandler(ctx);
  assert.equal(out.transcribed, 0);
  assert.deepEqual(out.replies, ['No active scenario. /scenarios']);
});

test('voice reply falls back to text when TTS fails', async (t) => {
  t.mock.method(globalThis, 'fetch', async () => new Response(new Uint8Array(4)));
  const { ctx, out } = makeCtx({
    scenario: { _id: { toString: () => 'a'.repeat(24) } },
    tts: async () => { throw new Error('billing closed'); },
  });
  await voiceHandler(ctx);
  assert.equal(out.voices, 0);
  assert.deepEqual(out.replies, ['🗣 <i>halo &lt;pak&gt;</i>', 'Mau ke mana?']);
});
