/**
 * Luna's ears on Cloudflare Pages, at /api/listen-token. The logic is in apps/copilot-worker/src/listenToken.ts, where
 * the tests reach it; this hands it the request and the Deepgram key the Pages project's settings hold
 * (DEEPGRAM_API_KEY, a secret).
 */
import { type ListenEnv, listenToken } from '../../apps/copilot-worker/src/listenToken';

export function onRequest({ request, env }: { request: Request; env: ListenEnv }): Promise<Response> {
  return listenToken(request, env);
}
