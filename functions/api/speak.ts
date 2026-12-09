/**
 * Luna's voice on Cloudflare Pages, at /api/speak. The logic is in apps/copilot-worker/src/speak.ts, where the tests
 * reach it; this hands it the request, the voice providers' keys the Pages project's settings hold (secrets), the
 * Workers AI binding (AI) for Aura, used only when LUNA_AURA is on, and the edge cache for lines said before.
 */
import { type SpeakEnv, speak } from '../../apps/copilot-worker/src/speak';

interface Context {
  request: Request;
  env: SpeakEnv;
  waitUntil(work: Promise<unknown>): void;
}

export function onRequest(context: Context): Promise<Response> {
  const store = (caches as unknown as { default: Cache }).default;
  return speak(context.request, context.env, undefined, undefined, {
    store,
    later: (work) => context.waitUntil(work),
  });
}
