/**
 * Luna's health (GET /api/health), to open before a demo: whether each of her parts answers right now, as `ok` or the
 * short error code the browser would see, and nothing else (no keys, no text, no counts).
 *
 * - speak: a two-letter line through the voice order (speak.ts); `ok` or `no_voice` (the browser's voice would speak).
 * - listen: one Deepgram token (listenToken.ts); `ok`, `no_listen` (no key set) or `grant_failed` (Deepgram refused:
 *   the browser's own recognition would listen).
 * - copilot: a five-token reply from Luna's AI (relay.ts); `ok`, `no_ai` (no binding), `quota` (the day's free
 *   allocation is used up) or `model_failed`.
 *
 * Each check is real, so each spends a little: the answer is kept for a minute, whoever asks.
 */
import { grantListenToken, type ListenEnv } from './listenToken';
import { MODEL, NO_THINKING } from './relay';
import { type SpeakEnv, voiceFor } from './speak';

export type HealthEnv = SpeakEnv & ListenEnv & { COPILOT_MODEL?: string };

export interface Health {
  speak: 'ok' | 'no_voice';
  listen: 'ok' | 'no_listen' | 'grant_failed';
  copilot: 'ok' | 'no_ai' | 'quota' | 'model_failed';
  checkedAt: string;
}

/** How long one set of checks is kept. */
export const HEALTH_KEEP_MS = 60_000;
let kept: { at: number; health: Promise<Health> } | null = null;

/** Forgets the kept answer (for tests). */
export function forgetHealth(): void {
  kept = null;
}

async function checkSpeak(env: HealthEnv, fetcher: typeof fetch): Promise<Health['speak']> {
  const voiced = await voiceFor('OK.', env, fetcher);
  if (!voiced) return 'no_voice';
  if (voiced.body instanceof ReadableStream) void voiced.body.cancel().catch(() => {});
  return 'ok';
}

async function checkListen(env: HealthEnv, fetcher: typeof fetch): Promise<Health['listen']> {
  if (!env.DEEPGRAM_API_KEY) return 'no_listen';
  return (await grantListenToken(env.DEEPGRAM_API_KEY, fetcher)) ? 'ok' : 'grant_failed';
}

async function checkCopilot(env: HealthEnv): Promise<Health['copilot']> {
  if (!env.AI) return 'no_ai';
  const model = env.COPILOT_MODEL || MODEL;
  try {
    await env.AI.run(model, {
      messages: [{ role: 'user', content: 'Reply with the word OK.' }],
      max_tokens: 5,
      ...(model.startsWith('@cf/google/gemma') ? NO_THINKING : {}),
    });
    return 'ok';
  } catch (e) {
    // The same test as relay.ts: Workers AI answers with a daily-limit error once the free allocation is spent.
    const message = e instanceof Error ? e.message : String(e);
    return /neuron|daily|limit|quota|4006|capacity/i.test(message) ? 'quota' : 'model_failed';
  }
}

export async function health(
  request: Request,
  env: HealthEnv,
  nowMs = Date.now(),
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  if (request.method !== 'GET') {
    return new Response(JSON.stringify({ error: 'method' }), {
      status: 405,
      headers: { 'Content-Type': 'application/json' },
    });
  }
  if (!kept || nowMs - kept.at >= HEALTH_KEEP_MS) {
    const checks = Promise.all([checkSpeak(env, fetcher), checkListen(env, fetcher), checkCopilot(env)]);
    kept = {
      at: nowMs,
      health: checks.then(([speak, listen, copilot]) => ({
        speak,
        listen,
        copilot,
        checkedAt: new Date(nowMs).toISOString(),
      })),
    };
  }
  return new Response(JSON.stringify(await kept.health, null, 2), {
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });
}
