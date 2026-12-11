import { beforeEach, describe, expect, it, vi } from 'vitest';
import { forgetHealth, HEALTH_KEEP_MS, health } from './health';
import { DEEPGRAM_GRANT_URL } from './listenToken';
import { CARTESIA, DEEPGRAM_SPEAK } from './speak';

const get = () => new Request('https://siteline.test/api/health');
const mp3 = () => new Response(new Uint8Array([0xff, 0xfb]), { headers: { 'Content-Type': 'audio/mpeg' } });
/** Deepgram and Cartesia, each answering `ok` or refusing with a status. */
const services = (s: { cartesia?: 'ok' | number; speak?: 'ok' | number; grant?: 'ok' | number }) =>
  vi.fn(async (url: string) => {
    const how =
      url === CARTESIA.url
        ? s.cartesia
        : url === DEEPGRAM_SPEAK.url
          ? s.speak
          : url === DEEPGRAM_GRANT_URL
            ? s.grant
            : 404;
    if (how !== 'ok') return new Response('{"err_code":"INVALID_AUTH"}', { status: how ?? 404 });
    return url === DEEPGRAM_GRANT_URL ? Response.json({ access_token: 'tok_secret', expires_in: 120 }) : mp3();
  }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
const ai = (fail?: string) => ({
  run: vi.fn(async (model: string) => {
    if (fail) throw new Error(fail);
    return model.includes('aura') ? new Response(new Uint8Array([1])).body : { response: 'OK' };
  }),
});
const read = async (res: Response) => (await res.json()) as Record<string, string>;

beforeEach(() => forgetHealth());

describe('/api/health', () => {
  it('says ok for every part that answers, and nothing else: no keys, no tokens, no text', async () => {
    const env = { CARTESIA_API_KEY: 'sk_car_secret', DEEPGRAM_API_KEY: 'dg_secret', AI: ai() };
    const res = await health(get(), env, 0, services({ cartesia: 'ok', grant: 'ok' }));
    expect(res.status).toBe(200);
    const body = await read(res);
    expect(body).toEqual({ speak: 'ok', listen: 'ok', copilot: 'ok', checkedAt: '1970-01-01T00:00:00.000Z' });
    expect(JSON.stringify(body)).not.toMatch(/secret|tok_/);
  });

  it('names the short error code for each part that fails, as the browser would see it', async () => {
    const res = await health(
      get(),
      { DEEPGRAM_API_KEY: 'dg', AI: ai('4006: daily free allocation used') },
      0,
      services({ speak: 402, grant: 401 }),
    );
    expect(await read(res)).toMatchObject({ speak: 'no_voice', listen: 'grant_failed', copilot: 'quota' });
    forgetHealth();
    const bare = await read(await health(get(), {}, 0, services({})));
    expect(bare).toMatchObject({ speak: 'no_voice', listen: 'no_listen', copilot: 'no_ai' });
    forgetHealth();
    const broken = await read(await health(get(), { AI: ai('model exploded') }, 0, services({})));
    expect(broken.copilot).toBe('model_failed');
  });

  it('speaks through the same order as /api/speak: Deepgram Aura counts when Cartesia refuses', async () => {
    const env = { CARTESIA_API_KEY: 'c', DEEPGRAM_API_KEY: 'd', AI: ai() };
    expect((await read(await health(get(), env, 0, services({ cartesia: 402, speak: 'ok', grant: 'ok' })))).speak).toBe(
      'ok',
    );
  });

  it('keeps one answer for a minute, so opening it often spends nothing more', async () => {
    const fetcher = services({ grant: 'ok' });
    const env = { DEEPGRAM_API_KEY: 'd', AI: ai() };
    await health(get(), env, 0, fetcher);
    await health(get(), env, HEALTH_KEEP_MS - 1, fetcher);
    expect(env.AI.run).toHaveBeenCalledTimes(1);
    await health(get(), env, HEALTH_KEEP_MS, fetcher);
    expect(env.AI.run).toHaveBeenCalledTimes(2);
  });

  it('only answers GET', async () => {
    const res = await health(new Request('https://siteline.test/api/health', { method: 'POST' }), {}, 0);
    expect(res.status).toBe(405);
  });
});
