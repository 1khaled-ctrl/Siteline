/**
 * Luna's voice (POST /api/speak): a reply's text in, MP3 audio out, so "Talk live" speaks in her own voice without a
 * paid voice platform. Her voice is Cartesia's, the one the LiveKit agent used (apps/voice-agent/src/voice.ts), with an
 * API key set as a secret on the Pages project (`CARTESIA_API_KEY`).
 * When it can't speak, the next provider with a key does: Azure (`AZURE_SPEECH_KEY`, `AZURE_SPEECH_REGION`), Deepgram
 * (`DEEPGRAM_API_KEY`), then Groq (`GROQ_API_KEY`). One that fails is left alone for a few minutes, so the lines after
 * don't wait on it. When none can, the browser reads the reply with its own voice.
 *
 * Deepgram's Aura 2 "luna" on Workers AI is off unless the Pages project sets `LUNA_AURA=on`: it is paid from the same
 * small free daily allocation as Luna's chat, so speaking with it used the day up early and left her with no answers
 * (the chat's `quota` error) and, from then on, the browser's voice. It also sounds different from Cartesia, so a reply
 * could switch voices halfway through. When it is on, it is only a fallback after Cartesia.
 *
 * Neither the key nor the visitor's text is ever logged.
 */
import { allowedOrigin } from './relay';

export interface SpeakEnv {
  CARTESIA_API_KEY?: string;
  /** An Azure Speech key on the free F0 tier, and its region, such as `westeurope`. */
  AZURE_SPEECH_KEY?: string;
  AZURE_SPEECH_REGION?: string;
  /** The key Luna's ears already use (listenToken.ts); it can speak too. */
  DEEPGRAM_API_KEY?: string;
  GROQ_API_KEY?: string;
  /** `on` lets Aura speak when Cartesia can't; anything else keeps the chat's daily allocation for the chat. */
  LUNA_AURA?: string;
  AI?: { run(model: string, input: unknown): Promise<unknown> };
}

/** The Cartesia voice SiteLine speaks with, as in the LiveKit agent. */
export const LUNA_VOICE_ID = 'db6b0ed5-d5d3-463d-ae85-518a07d3c2b4';
/** Cartesia's bytes endpoint, from its API reference (docs.cartesia.ai, "TTS bytes"), checked 20 Nov 2026. */
export const CARTESIA = { url: 'https://api.cartesia.ai/tts/bytes', version: '2026-08-14', model: 'sonic-3.6' };
/** Azure's neural voice, meant for the free F0 tier, which refuses rather than bills once its month is used up. */
export const AZURE_VOICE = 'en-US-AvaNeural';
/** Deepgram's own API, with the key Luna's ears use (developers.deepgram.com), checked 10 Dec 2026. */
export const DEEPGRAM_SPEAK_URL = 'https://api.deepgram.com/v1/speak?model=aura-2-luna-en&encoding=mp3';
/** Groq's Orpheus: free, but only about 100 short lines a day (console.groq.com, checked 10 Dec 2026). */
export const GROQ = {
  url: 'https://api.groq.com/openai/v1/audio/speech',
  model: 'canopylabs/orpheus-v1-english',
  voice: 'hannah',
  maxChars: 200,
};
/** Workers AI's Aura 2 (English), whose default speaker is "luna". */
export const AURA = { model: '@cf/deepgram/aura-2-en', speaker: 'luna' };
/** A spoken reply is one to three sentences; more than this is cut, so one request can't spend the month's voice. */
export const MAX_SPEAK_CHARS = 600;
/** Bigger bodies are refused before they are read as JSON. */
const MAX_BODY_BYTES = 4_000;
/** A talk of ten questions fits, each answer and progress line spoken sentence by sentence; a script asking for more is refused. */
const SPEAK_LIMIT = { requests: 150, windowMs: 10 * 60_000 };

/**
 * What a reply sounds like read aloud: no emoji, arrows or markup, and one pause per line. The same rules as
 * `speakable` in apps/web/src/voice.ts (a test checks they agree).
 */
export function speakableText(text: string): string {
  return text
    .replace(/\p{Extended_Pictographic}|️|‍/gu, '')
    .replace(/[↳•·]/g, ' ')
    .split('\n')
    .map((l) => l.trim())
    .filter(Boolean)
    .join('. ')
    .replace(/\.\s*\./g, '.')
    .replace(/\s+/g, ' ')
    .trim();
}

const asked = new Map<string, number[]>();
/** True when this visitor may have another line spoken; counts the request. */
export function speakAllowed(visitor: string, nowMs: number): boolean {
  const recent = (asked.get(visitor) ?? []).filter((t) => nowMs - t < SPEAK_LIMIT.windowMs);
  const ok = recent.length < SPEAK_LIMIT.requests;
  if (ok) recent.push(nowMs);
  asked.set(visitor, recent);
  if (asked.size > 5000) asked.clear();
  return ok;
}

const json = (body: unknown, status: number) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' },
  });

const audio = (body: BodyInit, voice: string, type: string) =>
  new Response(body, {
    headers: { 'Content-Type': type, 'Cache-Control': 'no-store', 'X-Luna-Voice': voice },
  });

/** Workers AI hands back audio as a stream, bytes, or base64 in an object, depending on the model's version. */
function audioBody(out: unknown): BodyInit | null {
  if (out instanceof ReadableStream || out instanceof ArrayBuffer || out instanceof Uint8Array) return out as BodyInit;
  if (out && typeof out === 'object' && typeof (out as { audio?: unknown }).audio === 'string') {
    return Uint8Array.from(atob((out as { audio: string }).audio), (c) => c.charCodeAt(0));
  }
  return null;
}

/** The edge cache for spoken lines, and how to finish writing to it after the reply is sent. */
export interface SpeakCache {
  store: Pick<Cache, 'match' | 'put'>;
  later: (work: Promise<unknown>) => void;
}

/** A line's place in the cache: a hash of its words, so the words themselves are not in the address. */
async function cacheKey(request: Request, text: string): Promise<string> {
  const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  const hex = [...new Uint8Array(hash)].map((b) => b.toString(16).padStart(2, '0')).join('');
  return `${new URL(request.url).origin}/api/speak/${hex}`;
}

interface Provider {
  name: string;
  /** Whether its key is set, and it can take this line. */
  ready: (env: SpeakEnv, text: string) => boolean;
  speak: (text: string, env: SpeakEnv, fetcher: typeof fetch) => Promise<Response>;
}

const XML: Record<string, string> = { '<': '&lt;', '>': '&gt;', '&': '&amp;', "'": '&apos;', '"': '&quot;' };
const xml = (s: string) => s.replace(/[<>&'"]/g, (c) => XML[c]);
/** A provider slower than this is skipped, so the visitor isn't left in silence. */
const PROVIDER_TIMEOUT_MS = 6_000;
const post = (fetcher: typeof fetch, url: string, headers: Record<string, string>, body: string) =>
  fetcher(url, { method: 'POST', headers, body, signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS) });
const JSON_TYPE = { 'Content-Type': 'application/json' };

/** Luna's voices, tried in this order. One without its key set is passed over. */
const PROVIDERS: Provider[] = [
  {
    name: 'cartesia',
    ready: (env) => !!env.CARTESIA_API_KEY,
    speak: (text, env, fetcher) =>
      post(
        fetcher,
        CARTESIA.url,
        { Authorization: `Bearer ${env.CARTESIA_API_KEY}`, 'Cartesia-Version': CARTESIA.version, ...JSON_TYPE },
        JSON.stringify({
          model_id: CARTESIA.model,
          transcript: text,
          voice: { id: LUNA_VOICE_ID },
          output_format: { container: 'mp3', sample_rate: 44100, bit_rate: 128000 },
          language: 'en',
        }),
      ),
  },
  {
    name: 'azure',
    ready: (env) => !!env.AZURE_SPEECH_KEY && /^[a-z0-9]+$/.test(env.AZURE_SPEECH_REGION ?? ''),
    speak: (text, env, fetcher) =>
      post(
        fetcher,
        `https://${env.AZURE_SPEECH_REGION}.tts.speech.microsoft.com/cognitiveservices/v1`,
        {
          'Ocp-Apim-Subscription-Key': env.AZURE_SPEECH_KEY ?? '',
          'Content-Type': 'application/ssml+xml',
          'X-Microsoft-OutputFormat': 'audio-24khz-96kbitrate-mono-mp3',
          'User-Agent': 'siteline',
        },
        `<speak version='1.0' xml:lang='en-US'><voice name='${AZURE_VOICE}'>${xml(text)}</voice></speak>`,
      ),
  },
  {
    name: 'deepgram',
    ready: (env) => !!env.DEEPGRAM_API_KEY,
    speak: (text, env, fetcher) =>
      post(
        fetcher,
        DEEPGRAM_SPEAK_URL,
        { Authorization: `Token ${env.DEEPGRAM_API_KEY}`, ...JSON_TYPE },
        JSON.stringify({ text }),
      ),
  },
  {
    name: 'groq',
    ready: (env, text) => !!env.GROQ_API_KEY && text.length <= GROQ.maxChars,
    speak: (text, env, fetcher) =>
      post(
        fetcher,
        GROQ.url,
        { Authorization: `Bearer ${env.GROQ_API_KEY}`, ...JSON_TYPE },
        JSON.stringify({ model: GROQ.model, voice: GROQ.voice, input: text, response_format: 'wav' }),
      ),
  },
  {
    name: 'aura',
    ready: (env) => !!env.AI && env.LUNA_AURA === 'on',
    speak: async (text, env) => {
      const body = audioBody(await env.AI?.run(AURA.model, { text, speaker: AURA.speaker, encoding: 'mp3' }));
      return new Response(body, { status: body ? 200 : 502, headers: { 'Content-Type': 'audio/mpeg' } });
    },
  },
];

/** Until when each provider that failed is left alone, per isolate. */
const resting = new Map<string, number>();
/** Forgets which providers failed (for tests). */
export const wakeProviders = () => resting.clear();

/** The reply's text from the request, cleaned for speech and cut to length; null when the body isn't `{text}`. */
export function readSpeakText(body: string): string | null {
  if (body.length > MAX_BODY_BYTES) return null;
  try {
    const text = (JSON.parse(body) as { text?: unknown }).text;
    return typeof text === 'string' ? speakableText(text).slice(0, MAX_SPEAK_CHARS) : null;
  } catch {
    return null;
  }
}

/**
 * One line spoken. Audio comes back as `audio/mpeg` with `X-Luna-Voice` naming the voice used; errors come back as a
 * short `error` code: `method`, `origin`, `rate_limited`, `bad_request`, `empty` and `no_voice` (neither voice
 * answered, so the browser speaks instead), which adds a `reason`:
 * what each provider said, such as `cartesia_402,deepgram_401`, or `no_key`.
 */
export async function speak(
  request: Request,
  env: SpeakEnv,
  nowMs = Date.now(),
  fetcher: typeof fetch = fetch,
  cache?: SpeakCache,
): Promise<Response> {
  if (request.method !== 'POST') return json({ error: 'method' }, 405);
  if (!allowedOrigin(request)) return json({ error: 'origin' }, 403);
  const ip = request.headers.get('CF-Connecting-IP') ?? 'local';
  if (!speakAllowed(ip, nowMs)) return json({ error: 'rate_limited' }, 429);
  const text = readSpeakText(await request.text());
  if (text === null) return json({ error: 'bad_request' }, 400);
  if (!text) return json({ error: 'empty' }, 400);

  // The same line spoken again (her greeting, "let me think") costs nothing.
  const key = cache && (await cacheKey(request, text));
  const kept = key && (await cache?.store.match(key).catch(() => undefined));
  if (kept) return kept;

  const why: string[] = [];
  for (const p of PROVIDERS) {
    if (!p.ready(env, text)) continue;
    if ((resting.get(p.name) ?? Number.NEGATIVE_INFINITY) > nowMs) {
      why.push(`${p.name}_resting`);
      continue;
    }
    try {
      const res = await p.speak(text, env, fetcher);
      if (res.ok && res.body) {
        const type = res.headers.get('Content-Type') ?? '';
        const out = audio(res.body, p.name, type.startsWith('audio/') ? type : 'audio/mpeg');
        if (key && cache) {
          const copy = out.clone();
          const headers = new Headers(copy.headers);
          headers.set('Cache-Control', 'public, max-age=86400');
          cache.later(cache.store.put(key, new Response(copy.body, { headers })).catch(() => {}));
        }
        return out;
      }
      why.push(`${p.name}_${res.status}`);
      // Too many at once clears in seconds; a used-up plan or a bad key doesn't, so the next lines skip it.
      resting.set(p.name, nowMs + (res.status === 429 ? 15_000 : 5 * 60_000));
    } catch {
      why.push(`${p.name}_unreachable`);
      resting.set(p.name, nowMs + 60_000);
    }
  }
  const reason = why.join(',') || 'no_key';
  return json({ error: 'no_voice', reason }, 503);
}
