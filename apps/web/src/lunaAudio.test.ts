import { readdirSync, readFileSync } from 'node:fs';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LINES_INDEX_URL, lineFileUrl, lineKey, lunaClip, resetLunaAudio } from './lunaAudio';
import { fixedLines } from './lunaLines';

const mp3 = (voice?: string) =>
  new Response(new Uint8Array([0xff, 0xfb, 0x90, 0x00]), {
    headers: { 'Content-Type': 'audio/mpeg', ...(voice ? { 'X-Luna-Voice': voice } : {}) },
  });
const index = (voice: string, words: string[]) =>
  Response.json({ voice, lines: Object.fromEntries(words.map((w) => [lineKey(w), w])) });

/** A fake site: the ready-made lines it has, and what its /api/speak answers. */
function site(opts: { ready?: string[]; readyVoice?: string; speak?: () => Response; noIndex?: 'html' | 404 }) {
  return vi.fn(async (url: string) => {
    if (url === LINES_INDEX_URL) {
      if (opts.noIndex === 'html') return new Response('<!doctype html>', { headers: { 'Content-Type': 'text/html' } });
      if (opts.noIndex === 404 || !opts.ready) return new Response('', { status: 404 });
      return index(opts.readyVoice ?? 'aura', opts.ready);
    }
    if (url === '/api/speak') return opts.speak ? opts.speak() : new Response('{"error":"no_voice"}', { status: 503 });
    const ready = opts.ready?.find((w) => lineFileUrl(lineKey(w)) === url);
    return ready ? mp3() : new Response('', { status: 404 });
  }) as unknown as typeof fetch & ReturnType<typeof vi.fn>;
}
const speakCalls = (f: ReturnType<typeof vi.fn>) => f.mock.calls.filter(([u]) => u === '/api/speak').length;

/** The Cache API, in memory. */
function fakeCaches() {
  const entries = new Map<string, Response>();
  const cache = {
    match: async (k: string) => entries.get(k)?.clone(),
    put: async (k: string, r: Response) => void entries.set(k, r),
    keys: async () => [...entries.keys()].map((k) => new Request(`https://x${k}`)),
    delete: async (k: Request | string) => entries.delete(typeof k === 'string' ? k : new URL(k.url).pathname),
  };
  return { entries, caches: { open: async () => cache } };
}

beforeEach(() => resetLunaAudio());
afterEach(() => vi.unstubAllGlobals());

describe('lunaClip', () => {
  const hello = "Hi, I'm Luna, SiteLine's guide!";

  it('plays a ready-made line from its file, without asking the voice service', async () => {
    const fetcher = site({ ready: [hello], speak: () => mp3('aura') });
    const clip = await lunaClip(hello, fetcher);
    expect(clip).toMatchObject({ from: 'file', voice: 'aura' });
    expect(speakCalls(fetcher)).toBe(0);
  });

  it('asks the server for any other line, and when the site has no ready-made lines at all', async () => {
    const other = site({ ready: [hello], speak: () => mp3('aura') });
    expect(await lunaClip('Malapert Massif passes.', other)).toMatchObject({ from: 'server' });
    for (const noIndex of ['html', 404] as const) {
      resetLunaAudio();
      const bare = site({ noIndex, speak: () => mp3('aura') });
      expect(await lunaClip(hello, bare)).toMatchObject({ from: 'server' });
    }
  });

  it('falls back to the server when a ready-made file is missing', async () => {
    const fetcher = vi.fn(async (url: string) =>
      url === LINES_INDEX_URL
        ? index('aura', [hello])
        : url === '/api/speak'
          ? mp3('aura')
          : new Response('', { status: 404 }),
    ) as unknown as typeof fetch;
    expect(await lunaClip(hello, fetcher)).toMatchObject({ from: 'server' });
  });

  it('never makes a repeated line twice: memory in this visit, the Cache API on the next', async () => {
    const store = fakeCaches();
    vi.stubGlobal('caches', store.caches);
    const fetcher = site({ speak: () => mp3('cartesia') });
    expect(await lunaClip('It passes.', fetcher)).toMatchObject({ from: 'server', voice: 'cartesia' });
    expect(await lunaClip('It passes.', fetcher)).toMatchObject({ from: 'memory', voice: 'cartesia' });
    await vi.waitFor(() => expect(store.entries.size).toBe(1));
    resetLunaAudio();
    expect(await lunaClip('It passes.', fetcher)).toMatchObject({ from: 'cache', voice: 'cartesia' });
    expect(speakCalls(fetcher)).toBe(1);
    // Keyed by a hash of Luna's line, never by the words themselves.
    expect([...store.entries.keys()][0]).toBe(`/__luna-voice/${lineKey('It passes.')}`);
  });

  it('keeps one voice: once the server speaks in another voice, ready-made lines in the first are made again', async () => {
    const fetcher = site({ ready: [hello], readyVoice: 'aura', speak: () => mp3('cartesia') });
    expect(await lunaClip('Something new.', fetcher)).toMatchObject({ voice: 'cartesia' });
    expect(await lunaClip(hello, fetcher)).toMatchObject({ from: 'server', voice: 'cartesia' });
  });

  it('still plays ready-made lines when the server has no voice, and stops asking it', async () => {
    const fetcher = site({ ready: [hello] });
    expect(await lunaClip('An answer.', fetcher)).toBeNull();
    expect(await lunaClip('Another answer.', fetcher)).toBeNull();
    expect(speakCalls(fetcher)).toBe(1);
    expect(await lunaClip(hello, fetcher)).toMatchObject({ from: 'file' });
  });

  it('hands a line the server makes back as it streams in, and still remembers it once it is all in', async () => {
    const fetcher = site({ speak: () => mp3('aura') });
    const clip = await lunaClip('Mars is far.', fetcher, undefined, { stream: true });
    if (!clip || !('stream' in clip)) throw new Error('expected a stream');
    expect(clip.voice).toBe('aura');
    expect(new Uint8Array(await new Response(clip.stream).arrayBuffer())).toEqual(
      new Uint8Array([0xff, 0xfb, 0x90, 0x00]),
    );
    expect((await clip.full)?.byteLength).toBe(4);
    expect(await lunaClip('Mars is far.', fetcher, undefined, { stream: true })).toMatchObject({ from: 'memory' });
    expect(speakCalls(fetcher)).toBe(1);
  });

  it('settles with nothing when offline, so the browser speaks', async () => {
    const offline = vi.fn(async () => {
      throw new TypeError('offline');
    }) as unknown as typeof fetch;
    expect(await lunaClip('Hello.', offline)).toBeNull();
  });
});

describe('fixedLines', () => {
  it('lists the greeting, the goodbye and every region and robot progress line, sentence by sentence', () => {
    const lines = fixedLines();
    expect(lines).toContain("Hi, I'm Luna, SiteLine's guide!");
    expect(lines).toContain('What would you like?');
    expect(lines).toContain('Thanks for talking with me!');
    expect(lines).toContain('Found a spot that passes in Malapert Massif.');
    expect(lines).toContain('Another one passes, in Haworth.');
    expect(lines.some((l) => l.startsWith('Now checking the'))).toBe(true);
    expect(new Set(lines).size).toBe(lines.length);
    expect(lines.every((l) => !/\{\{/.test(l))).toBe(true);
  });

  it('every committed ready-made file is listed in its index with the words of a current fixed line', () => {
    const dir = new URL('../public/luna/', import.meta.url);
    let files: string[];
    try {
      files = readdirSync(dir);
    } catch {
      return; // No ready-made lines yet: every line is made as it is spoken.
    }
    const ready = JSON.parse(readFileSync(new URL('lines.json', dir), 'utf8')) as { lines: Record<string, string> };
    const current = new Set(fixedLines());
    for (const [key, words] of Object.entries(ready.lines)) {
      expect(lineKey(words)).toBe(key);
      expect(current.has(words)).toBe(true);
      expect(files).toContain(`${key}.mp3`);
    }
  });
});
