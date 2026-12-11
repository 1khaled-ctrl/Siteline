/**
 * Where each line of Luna's voice comes from, quickest first:
 *
 * 1. A ready-made file, for her fixed lines (lunaLines.ts): served with the site, so it plays at once and needs no voice
 *    service at all.
 * 2. This page's memory, for a line she has already said in this visit.
 * 3. The browser's Cache API, for a line she said on an earlier visit.
 * 4. /api/speak, which makes it; the audio is then remembered in 2 and 3, so a repeated line is never made twice.
 *
 * Nothing here holds or logs the visitor's words: the caches are keyed by a short hash of Luna's own line.
 *
 * One talk keeps one voice: once the server has said which voice it speaks in, ready-made and remembered lines in any
 * other voice are skipped and made again. Only the greeting can come before that is known.
 */

/** Where the ready-made lines are served from: an index, and one MP3 per line. */
export const LINES_INDEX_URL = '/luna/lines.json';
export const lineFileUrl = (key: string): string => `/luna/${key}.mp3`;

export type LunaVoice = 'cartesia' | 'aura';

/** The index of ready-made lines: the voice they were made in, and each line's words by its key. */
export interface LinesIndex {
  voice: LunaVoice;
  lines: Record<string, string>;
}

/** A line's audio, still encoded (MP3), the voice it is in, and where it came from. */
export interface Clip {
  bytes: ArrayBuffer;
  voice: LunaVoice;
  from: 'file' | 'memory' | 'cache' | 'server';
}

/**
 * A line still arriving from the server, for playing while it streams in: `stream` is the audio as it comes, and `full`
 * settles with the whole clip once it is in (then remembered like any other), or null if it never completes.
 */
export interface StreamClip {
  stream: ReadableStream<Uint8Array>;
  full: Promise<ArrayBuffer | null>;
  voice: LunaVoice;
  from: 'server';
}

/**
 * A short, stable name for a line's words (FNV-1a, 32 bits, with the length), the same in the browser and in Node. The
 * index keeps the words too, so a ready-made line is only ever played for exactly the words it says.
 */
export function lineKey(words: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < words.length; i++) {
    h ^= words.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return `${h.toString(16).padStart(8, '0')}-${words.length}`;
}

const CACHE_NAME = 'luna-voice-1';
/** Lines kept in memory, and in the Cache API, before the oldest are dropped. */
const MEMORY_MAX = 60;
const STORE_MAX = 200;
const storeUrl = (key: string) => `/__luna-voice/${key}`;

let index: Promise<LinesIndex | null> | null = null;
const memory = new Map<string, { bytes: ArrayBuffer; voice: LunaVoice }>();
/** The voice the server last spoke in, once known. */
let serverVoice: LunaVoice | null = null;
/** Set when this server has no voice (no endpoint, or none answers): stop asking, the browser speaks instead. */
let noServerVoice = false;

/** Forgets everything above (for tests). */
export function resetLunaAudio(): void {
  index = null;
  memory.clear();
  serverVoice = null;
  noServerVoice = false;
}

const isAudio = (res: Response) => res.ok && (res.headers.get('Content-Type') ?? '').startsWith('audio/');
const fits = (voice: LunaVoice) => serverVoice === null || serverVoice === voice;

/**
 * The ready-made lines' index, fetched once. Null when there is none: a site without the files answers 404, or its own
 * page (a single-page app's fallback), which isn't JSON.
 */
export function loadLines(fetcher: typeof fetch = fetch): Promise<LinesIndex | null> {
  index ??= (async () => {
    try {
      const res = await fetcher(LINES_INDEX_URL);
      if (!res.ok || !(res.headers.get('Content-Type') ?? '').includes('json')) return null;
      const body = (await res.json()) as Partial<LinesIndex>;
      const voiceOk = body.voice === 'aura' || body.voice === 'cartesia';
      return voiceOk && body.lines && typeof body.lines === 'object' ? (body as LinesIndex) : null;
    } catch {
      return null;
    }
  })();
  return index;
}

async function openStore(): Promise<Cache | null> {
  try {
    return typeof caches === 'undefined' ? null : await caches.open(CACHE_NAME);
  } catch {
    // No Cache API here (an insecure page, a private window that refuses it): memory only.
    return null;
  }
}

function keep(key: string, bytes: ArrayBuffer, voice: LunaVoice): void {
  memory.delete(key);
  memory.set(key, { bytes: bytes.slice(0), voice });
  while (memory.size > MEMORY_MAX) memory.delete(memory.keys().next().value as string);
}

async function store(key: string, bytes: ArrayBuffer, voice: LunaVoice): Promise<void> {
  const cache = await openStore();
  if (!cache) return;
  try {
    await cache.put(
      storeUrl(key),
      new Response(bytes.slice(0), { headers: { 'Content-Type': 'audio/mpeg', 'X-Luna-Voice': voice } }),
    );
    const all = await cache.keys();
    for (const old of all.slice(0, Math.max(0, all.length - STORE_MAX))) await cache.delete(old);
  } catch {
    // Storage full or refused: the line is still in memory.
  }
}

/**
 * The audio for one line of Luna's words, from the quickest place that has it; null when none does, and the browser's
 * own voice should say it. Each step's failure only moves on to the next, so this never does worse than asking the
 * server alone. With `stream`, a line the server makes comes back as it arrives (a StreamClip), to start playing
 * sooner.
 */
export async function lunaClip(
  words: string,
  fetcher: typeof fetch = fetch,
  signal?: AbortSignal,
  { stream = false }: { stream?: boolean } = {},
): Promise<Clip | StreamClip | null> {
  const key = lineKey(words);

  const ready = await loadLines(fetcher);
  if (ready && ready.lines[key] === words && fits(ready.voice)) {
    try {
      const res = await fetcher(lineFileUrl(key), { signal });
      if (isAudio(res)) return { bytes: await res.arrayBuffer(), voice: ready.voice, from: 'file' };
    } catch {
      // Not there after all, or cancelled: the next step.
    }
  }

  const known = memory.get(key);
  if (known && fits(known.voice)) return { bytes: known.bytes.slice(0), voice: known.voice, from: 'memory' };

  const cache = await openStore();
  if (cache) {
    try {
      const hit = await cache.match(storeUrl(key));
      const voice = hit?.headers.get('X-Luna-Voice');
      if (hit && (voice === 'aura' || voice === 'cartesia') && fits(voice)) {
        const bytes = await hit.arrayBuffer();
        keep(key, bytes, voice);
        return { bytes, voice, from: 'cache' };
      }
    } catch {
      // A broken entry: make the line again.
    }
  }

  if (noServerVoice || signal?.aborted) return null;
  try {
    const res = await fetcher('/api/speak', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text: words }),
      signal,
    });
    if (isAudio(res)) {
      const voice: LunaVoice = res.headers.get('X-Luna-Voice') === 'cartesia' ? 'cartesia' : 'aura';
      serverVoice = voice;
      if (stream && res.body) {
        const [play, rest] = res.body.tee();
        const full = new Response(rest).arrayBuffer().then(
          (bytes) => {
            keep(key, bytes, voice);
            void store(key, bytes, voice);
            return bytes;
          },
          () => null,
        );
        return { stream: play, full, voice, from: 'server' };
      }
      const bytes = await res.arrayBuffer();
      keep(key, bytes, voice);
      void store(key, bytes, voice);
      return { bytes, voice, from: 'server' };
    }
    // No endpoint (a plain Vite server answers 404 with its own page) or no voice behind it: stop asking.
    if (res.status === 404 || res.status === 503) noServerVoice = true;
  } catch {
    // Offline or cancelled: the browser speaks this line.
  }
  return null;
}
