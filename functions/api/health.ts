/**
 * Luna's health on Cloudflare Pages, at /api/health: whether her voice, ears and AI answer right now, as `ok` or a short
 * error code. The logic is in apps/copilot-worker/src/health.ts, where the tests reach it; this hands it the request and
 * the Pages project's settings (the keys and the Workers AI binding), which never leave the server.
 */
import { type HealthEnv, health } from '../../apps/copilot-worker/src/health';

export function onRequest({ request, env }: { request: Request; env: HealthEnv }): Promise<Response> {
  return health(request, env);
}
