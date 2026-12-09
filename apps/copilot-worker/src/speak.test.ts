import { beforeEach, describe, expect, it, vi } from 'vitest';
import { speakable } from '../../web/src/voice';
import {
  AURA,
  CARTESIA,
  LUNA_VOICE_ID,
  MAX_SPEAK_CHARS,
  readSpeakText,
  speak,
  speakAllowed,
  speakableText,
  wakeProviders,
} from './speak';

const post = (body: unknown, origin = 'http://localhost:5173', ip = 'ip-default') =>
  new Request('https://siteline.test/api/speak', {
    method: 'POST',
    headers: { Origin: origin, 'CF-Connecting-IP': ip, 'Content-Type': 'application/json' },
    body: typeof body === 'string' ? body : JSON.stringify(body),
  });
const mp3 = () => new Response(new Uint8Array([0xff, 0xfb, 0x90, 0x00]), { headers: { 'Content-Type': 'audio/mpeg' } });

describe('speakableText', () => {
  it('reads a reply the way the browser does: no emoji or arrows, one pause per line', () => {
    const reply = 'Found 3 sites ✨\n↳ Malapert Massif · passes\n\nIt’s on your screen.';
    expect(speakableText(reply)).toBe('Found 3 sites. Malapert Massif passes. It’s on your screen.');
    for (const s of [reply, 'Hi 👋 there', 'A\n\nB.', '• one\n• two']) expect(speakableText(s)).toBe(speakable(s));
  });
});

describe('readSpeakText', () => {
  it('takes {text}, cleans it and cuts it to a spoken length', () => {
    expect(readSpeakText(JSON.stringify({ text: 'Hello 🌙' }))).toBe('Hello');
    expect(readSpeakText(JSON.stringify({ text: 'a '.repeat(500) }))?.length).toBe(MAX_SPEAK_CHARS);
    expect(readSpeakText('not json')).toBeNull();
    expect(readSpeakText(JSON.stringify({ text: 5 }))).toBeNull();
    expect(readSpeakText(JSON.stringify({ text: 'x'.repeat(5000) }))).toBeNull();
  });
});

describe('speakAllowed', () => {
  it('lets a visitor have 150 lines in ten minutes, then refuses until the window moves on', () => {
    for (let i = 0; i < 150; i++) expect(speakAllowed('ip-limit', 1_000 + i)).toBe(true);
    expect(speakAllowed('ip-limit', 2_000)).toBe(false);
    expect(speakAllowed('ip-other', 2_000)).toBe(true);
    expect(speakAllowed('ip-limit', 1_000 + 10 * 60_000 + 150)).toBe(true);
  });
});

describe('speak', () => {
  beforeEach(wakeProviders);

  it('goes down the providers until one speaks, and leaves one that failed alone for a while', async () => {
    const hosts: string[] = [];
    const fetcher = (async (url: string) => {
      const host = new URL(url).hostname;
      hosts.push(host);
      return host.includes('groq')
        ? new Response('x', { headers: { 'Content-Type': 'audio/wav' } })
        : new Response('{}', { status: host.includes('cartesia') ? 402 : 401 });
    }) as unknown as typeof fetch;
    const env = {
      CARTESIA_API_KEY: 'a',
      AZURE_SPEECH_KEY: 'b',
      AZURE_SPEECH_REGION: 'westeurope',
      DEEPGRAM_API_KEY: 'c',
      GROQ_API_KEY: 'd',
    };
    const res = await speak(post({ text: 'Hello' }, undefined, 'ip-chain'), env, 0, fetcher);
    expect(res.headers.get('X-Luna-Voice')).toBe('groq');
    expect(res.headers.get('Content-Type')).toBe('audio/wav');
    expect(hosts).toEqual([
      'api.cartesia.ai',
      'westeurope.tts.speech.microsoft.com',
      'api.deepgram.com',
      'api.groq.com',
    ]);
    await speak(post({ text: 'Again' }, undefined, 'ip-chain'), env, 1_000, fetcher);
    expect(hosts.slice(4)).toEqual(['api.groq.com']);
    await speak(post({ text: 'Later' }, undefined, 'ip-chain'), env, 6 * 60_000, fetcher);
    expect(hosts[5]).toBe('api.cartesia.ai');
    // Too long a line for Groq, and the rest failing: the reason says what each one answered.
    wakeProviders();
    const none = await speak(post({ text: 'word '.repeat(60) }, undefined, 'ip-chain'), env, 0, fetcher);
    expect(await none.json()).toEqual({ error: 'no_voice', reason: 'cartesia_402,azure_401,deepgram_401' });
  });

  it('never lets a reply or a setting break out of the Azure request', async () => {
    const fetcher = vi.fn(async () => mp3()) as unknown as typeof fetch;
    const env = { AZURE_SPEECH_KEY: 'b', AZURE_SPEECH_REGION: 'westeurope' };
    await speak(post({ text: 'A <b> & "c"' }, undefined, 'ip-xml'), env, 0, fetcher);
    const init = (fetcher as unknown as ReturnType<typeof vi.fn>).mock.calls[0][1] as RequestInit;
    expect(String(init.body)).toContain('A &lt;b&gt; &amp; &quot;c&quot;');
    const odd = { ...env, AZURE_SPEECH_REGION: 'evil.com/' };
    expect((await speak(post({ text: 'x' }, undefined, 'ip-xml'), odd, 0, fetcher)).status).toBe(503);
  });

  it('speaks a repeated line from the cache', async () => {
    const kept = new Map<string, Response>();
    const cache = {
      store: {
        match: async (k: RequestInfo | URL) => kept.get(String(k))?.clone(),
        put: async (k: RequestInfo | URL, r: Response) => void kept.set(String(k), r),
      },
      later: () => {},
    };
    const fetcher = vi.fn(async () => mp3()) as unknown as typeof fetch;
    const env = { CARTESIA_API_KEY: 'k' };
    const first = await speak(post({ text: 'Hello' }, undefined, 'ip-k'), env, 0, fetcher, cache);
    const again = await speak(post({ text: 'Hello' }, undefined, 'ip-k'), env, 0, fetcher, cache);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(new Uint8Array(await again.arrayBuffer())).toEqual(new Uint8Array(await first.arrayBuffer()));
    expect(again.headers.get('X-Luna-Voice')).toBe('cartesia');
  });

  it('speaks with Cartesia in Luna’s voice, and leaves Workers AI’s daily allocation to the chat', async () => {
    const ai = { run: vi.fn(async () => new Response(new Uint8Array([1, 2, 3])).body) };
    const fetcher = vi.fn(async () => mp3()) as unknown as typeof fetch;
    const res = await speak(
      post({ text: 'Hi, I’m Luna!' }, undefined, 'ip-c'),
      { CARTESIA_API_KEY: 'sk_car_test', AI: ai, LUNA_AURA: 'on' },
      0,
      fetcher,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get('Content-Type')).toBe('audio/mpeg');
    expect(res.headers.get('X-Luna-Voice')).toBe('cartesia');
    expect(ai.run).not.toHaveBeenCalled();
    const [url, init] = (fetcher as unknown as ReturnType<typeof vi.fn>).mock.calls[0] as [string, RequestInit];
    expect(url).toBe(CARTESIA.url);
    const headers = init.headers as Record<string, string>;
    expect(headers.Authorization).toBe('Bearer sk_car_test');
    expect(headers['Cartesia-Version']).toBe(CARTESIA.version);
    expect(JSON.parse(String(init.body))).toMatchObject({
      model_id: 'sonic-3.6',
      transcript: 'Hi, I’m Luna!',
      voice: { id: LUNA_VOICE_ID },
      output_format: { container: 'mp3' },
    });
  });

  it('never spends the chat’s allocation on Aura unless LUNA_AURA is on', async () => {
    const ai = { run: vi.fn(async () => new Response(new Uint8Array([1, 2, 3])).body) };
    const refused = vi.fn(async () => new Response('{"error":"quota"}', { status: 402 })) as unknown as typeof fetch;
    const off = await speak(post({ text: 'Hello' }, undefined, 'ip-a'), { CARTESIA_API_KEY: 'k', AI: ai }, 0, refused);
    expect(off.status).toBe(503);
    expect(await off.json()).toEqual({ error: 'no_voice', reason: 'cartesia_402' });
    expect(ai.run).not.toHaveBeenCalled();
    const on = await speak(
      post({ text: 'Hello' }, undefined, 'ip-a2'),
      { CARTESIA_API_KEY: 'k', AI: ai, LUNA_AURA: 'on' },
      0,
      refused,
    );
    expect(on.headers.get('X-Luna-Voice')).toBe('aura');
    expect(ai.run).toHaveBeenCalledWith(AURA.model, { text: 'Hello', speaker: 'luna', encoding: 'mp3' });
  });

  it('says no_voice when no voice answers, so the browser speaks instead', async () => {
    const ai = { run: vi.fn(async () => Promise.reject(new Error('4006: daily free allocation used'))) };
    const res = await speak(post({ text: 'Hello' }, undefined, 'ip-n'), { AI: ai, LUNA_AURA: 'on' }, 0);
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: 'no_voice', reason: 'aura_unreachable' });
    expect(ai.run).toHaveBeenCalledTimes(1);
  });

  it('refuses other sites, other methods, bad bodies and empty text', async () => {
    const env = { AI: { run: vi.fn() } };
    expect((await speak(post({ text: 'x' }, 'https://evil.example', 'ip-o'), env)).status).toBe(403);
    const get = new Request('https://siteline.test/api/speak', { headers: { Origin: 'http://localhost:5173' } });
    expect((await speak(get, env)).status).toBe(405);
    expect(await (await speak(post('nope', undefined, 'ip-b'), env)).json()).toEqual({ error: 'bad_request' });
    expect(await (await speak(post({ text: '👋' }, undefined, 'ip-e'), env)).json()).toEqual({ error: 'empty' });
    expect(env.AI.run).not.toHaveBeenCalled();
  });
});
