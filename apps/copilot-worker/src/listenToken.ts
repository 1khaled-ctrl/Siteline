/**
 * Luna's ears (POST /api/listen-token): a short-lived Deepgram token, so the visitor's browser can stream the mic to
 * Deepgram's Flux speech-to-text, whose own end-of-turn detection doesn't cut a visitor off on a breath pause. The API
 * key stays here, set as a secret on the Pages project (`DEEPGRAM_API_KEY`, Member permissions or higher); the
 * browser only ever sees a token minted with Deepgram's `POST /v1/auth/grant`, which opens a connection only while it
 * is fresh. Without the key, or when Deepgram refuses (its free credit used up), the browser listens with its own
 * speech recognition instead, as it did before.
 *
 * Neither the key nor the token is ever logged.
 */
import { allowedOrigin } from './relay';

export interface ListenEnv {
  DEEPGRAM_API_KEY?: string;
}

/** Deepgram's token grant, from its API reference ("Token-based authentication"), checked 30 Nov 2026. */
export const DEEPGRAM_GRANT_URL = 'https://api.deepgram.com/v1/auth/grant';
/**
 * A token only has to be fresh when a connection opens (the connection then stays up), and each turn of a talk opens
 * one, so two minutes covers several turns before the browser asks again.
 */
export const LISTEN_TOKEN_TTL_S = 120;
/** A talk of ten minutes asks for a handful; a script asking for more is refused. */
const LISTEN_LIMIT = { tokens: 30, windowMs: 10 * 60_000 };

const issued = new Map<string, number[]>();
/** True when this visitor may have another token; counts the request. */
export function listenAllowed(visitor: string, nowMs: number): boolean {
  const recent = (issued.get(visitor) ?? []).filter((t) => nowMs - t < LISTEN_LIMIT.windowMs);
  const ok = recent.length < LISTEN_LIMIT.tokens;
  if (ok) recent.push(nowMs);
  issued.set(visitor, recent);
  if (issued.size > 5000) issued.clear();
  return ok;
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });

/**
 * One token. The reply is `{ token, expiresIn }`; errors come back as a short `error` code the browser reads as "use
 * your own speech recognition": `method`, `origin`, `no_listen` (no key set), `rate_limited` and `grant_failed`
 * (Deepgram refused, for example once the free credit is used up).
 */
export async function listenToken(
  request: Request,
  env: ListenEnv,
  nowMs = Date.now(),
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  if (request.method !== 'POST') return json({ error: 'method' }, 405);
  if (!allowedOrigin(request)) return json({ error: 'origin' }, 403);
  const key = env.DEEPGRAM_API_KEY;
  if (!key) return json({ error: 'no_listen' }, 503);
  const ip = request.headers.get('CF-Connecting-IP') ?? 'local';
  if (!listenAllowed(ip, nowMs)) return json({ error: 'rate_limited' }, 429);
  const granted = await grantListenToken(key, fetcher);
  return granted ? json(granted) : json({ error: 'grant_failed' }, 502);
}

/** A fresh token from Deepgram for this key, or null when Deepgram refuses or can't be reached. Also used by /api/health. */
export async function grantListenToken(
  key: string,
  fetcher: typeof fetch = fetch,
): Promise<{ token: string; expiresIn: number } | null> {
  try {
    const res = await fetcher(DEEPGRAM_GRANT_URL, {
      method: 'POST',
      headers: { Authorization: `Token ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ttl_seconds: LISTEN_TOKEN_TTL_S }),
    });
    if (res.ok) {
      const body = (await res.json()) as { access_token?: unknown; expires_in?: unknown };
      if (typeof body.access_token === 'string' && body.access_token) {
        const expiresIn = typeof body.expires_in === 'number' ? body.expires_in : LISTEN_TOKEN_TTL_S;
        return { token: body.access_token, expiresIn };
      }
    }
  } catch {
    // Deepgram unreachable: the browser listens with its own speech recognition.
  }
  return null;
}
