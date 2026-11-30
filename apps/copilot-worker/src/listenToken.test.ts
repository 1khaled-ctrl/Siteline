import { describe, expect, it, vi } from 'vitest';
import { DEEPGRAM_GRANT_URL, LISTEN_TOKEN_TTL_S, listenAllowed, listenToken } from './listenToken';

const KEY = 'dg_secret_key_0123';
const post = (origin = 'http://localhost:5173', ip = 'ip-default') =>
  new Request('https://siteline.test/api/listen-token', {
    method: 'POST',
    headers: { Origin: origin, 'CF-Connecting-IP': ip },
  });
const granted = () =>
  vi.fn(async () => Response.json({ access_token: 'eyJ.short.lived', expires_in: 120 })) as unknown as typeof fetch;

describe('listenToken', () => {
  it('mints a short-lived Deepgram token with the key, and hands the browser only the token', async () => {
    const fetcher = granted();
    const res = await listenToken(post(undefined, 'ip-ok'), { DEEPGRAM_API_KEY: KEY }, 0, fetcher);
    expect(res.status).toBe(200);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ token: 'eyJ.short.lived', expiresIn: 120 });
    expect(text).not.toContain(KEY);
    const [url, init] = (fetcher as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe(DEEPGRAM_GRANT_URL);
    expect((init.headers as Record<string, string>).Authorization).toBe(`Token ${KEY}`);
    expect(JSON.parse(String(init.body))).toEqual({ ttl_seconds: LISTEN_TOKEN_TTL_S });
  });

  it('says no_listen without a key, so the browser uses its own speech recognition', async () => {
    const fetcher = granted();
    const res = await listenToken(post(undefined, 'ip-nokey'), {}, 0, fetcher);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'no_listen' });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('says grant_failed when Deepgram refuses or is unreachable, without repeating what Deepgram said', async () => {
    const refused = vi.fn(async () =>
      Response.json({ err_code: 'FORBIDDEN', err_msg: `Insufficient permissions for ${KEY}` }, { status: 403 }),
    ) as unknown as typeof fetch;
    const res = await listenToken(post(undefined, 'ip-refused'), { DEEPGRAM_API_KEY: KEY }, 0, refused);
    expect(res.status).toBe(502);
    const text = await res.text();
    expect(JSON.parse(text)).toEqual({ error: 'grant_failed' });
    expect(text).not.toContain(KEY);
    const offline = vi.fn(async () => Promise.reject(new TypeError('fetch failed'))) as unknown as typeof fetch;
    expect((await listenToken(post(undefined, 'ip-offline'), { DEEPGRAM_API_KEY: KEY }, 0, offline)).status).toBe(502);
  });

  it('refuses other sites and other methods before asking Deepgram', async () => {
    const fetcher = granted();
    const env = { DEEPGRAM_API_KEY: KEY };
    expect((await listenToken(post('https://evil.example', 'ip-o'), env, 0, fetcher)).status).toBe(403);
    const get = new Request('https://siteline.test/api/listen-token', { headers: { Origin: 'http://localhost:5173' } });
    expect((await listenToken(get, env, 0, fetcher)).status).toBe(405);
    expect(fetcher).not.toHaveBeenCalled();
  });
});

describe('listenAllowed', () => {
  it('gives a visitor thirty tokens in ten minutes, then refuses until the window moves on', () => {
    for (let i = 0; i < 30; i++) expect(listenAllowed('ip-limit', 1_000 + i)).toBe(true);
    expect(listenAllowed('ip-limit', 2_000)).toBe(false);
    expect(listenAllowed('ip-other', 2_000)).toBe(true);
    expect(listenAllowed('ip-limit', 1_000 + 10 * 60_000 + 30)).toBe(true);
  });
});
