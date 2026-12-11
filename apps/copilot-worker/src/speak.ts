/**
 * Luna's voice (POST /api/speak): a reply's text in, MP3 audio out, so "Talk live" speaks in her own voice without a
 * paid voice platform. Each voice is tried in turn, and the first that answers speaks:
 *
 * 1. Cartesia, the voice the LiveKit agent used (apps/voice-agent/src/voice.ts), when the Pages project has its key
 *    (`CARTESIA_API_KEY`, a secret).
 * 2. Deepgram's Aura 2 "luna", called directly with the key the ears already use (`DEEPGRAM_API_KEY`), on Deepgram's
 *    own credit.
 * 3. The same Aura 2 "luna" voice on Workers AI, only when the Pages project sets `LUNA_AURA=on`: it is paid from the
 *    same small free daily allocation as Luna's chat, so it is kept for last, and off unless asked for.
 * 4. Otherwise `no_voice`, and the browser reads the reply with its own voice.
 *
 * Steps 2 and 3 are the same voice, so a reply that moves from one to the other mid-way sounds the same.
 *
 * Neither the key nor the visitor's text is ever logged.
 */
import { allowedOrigin } from './relay';

export interface SpeakEnv {
  CARTESIA_API_KEY?: string;
  /** Deepgram's key, the ears' (listenToken.ts), also speaks with Aura 2 "luna" directly. */
  DEEPGRAM_API_KEY?: string;
  /** `on` lets Aura speak when Cartesia can't; anything else keeps the chat's daily allocation for the chat. */
  LUNA_AURA?: string;
  AI?: { run(model: string, input: unknown): Promise<unknown> };
}

/** The Cartesia voice SiteLine speaks with, as in the LiveKit agent. */
export const LUNA_VOICE_ID = 'db6b0ed5-d5d3-463d-ae85-518a07d3c2b4';
/** Cartesia's bytes endpoint, from its API reference (docs.cartesia.ai, "TTS bytes"), checked 20 Nov 2026. */
export const CARTESIA = { url: 'https://api.cartesia.ai/tts/bytes', version: '2026-08-14', model: 'sonic-3.6' };
/**
 * Deepgram's text-to-speech, from its API reference ("Speak", developers.deepgram.com/reference/text-to-speech/
 * speak-request), checked 11 Dec 2026: POST with `Authorization: Token <key>` and `{text}`, the voice in `model`, MP3
 * (`audio/mpeg`) in the default bit rate. Up to 2,000 characters a request, well above MAX_SPEAK_CHARS.
 */
export const DEEPGRAM_SPEAK = { url: 'https://api.deepgram.com/v1/speak?model=aura-2-luna-en&encoding=mp3' };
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

/** Which voice spoke (`cartesia` or `aura`), and through which service (`deepgram` or `workers-ai` for Aura). */
export interface Voiced {
  body: BodyInit;
  voice: 'cartesia' | 'aura';
  via: 'cartesia' | 'deepgram' | 'workers-ai';
}

const audio = ({ body, voice, via }: Voiced) =>
  new Response(body, {
    headers: { 'Content-Type': 'audio/mpeg', 'Cache-Control': 'no-store', 'X-Luna-Voice': voice, 'X-Luna-Via': via },
  });

/** Workers AI hands back audio as a stream, bytes, or base64 in an object, depending on the model's version. */
function audioBody(out: unknown): BodyInit | null {
  if (out instanceof ReadableStream || out instanceof ArrayBuffer || out instanceof Uint8Array) return out as BodyInit;
  if (out && typeof out === 'object' && typeof (out as { audio?: unknown }).audio === 'string') {
    return Uint8Array.from(atob((out as { audio: string }).audio), (c) => c.charCodeAt(0));
  }
  return null;
}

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
 * short `error` code: `method`, `origin`, `rate_limited`, `bad_request`, `empty` and `no_voice` (no voice
 * answered, so the browser speaks instead).
 */
export async function speak(
  request: Request,
  env: SpeakEnv,
  nowMs = Date.now(),
  fetcher: typeof fetch = fetch,
): Promise<Response> {
  if (request.method !== 'POST') return json({ error: 'method' }, 405);
  if (!allowedOrigin(request)) return json({ error: 'origin' }, 403);
  const ip = request.headers.get('CF-Connecting-IP') ?? 'local';
  if (!speakAllowed(ip, nowMs)) return json({ error: 'rate_limited' }, 429);
  const text = readSpeakText(await request.text());
  if (text === null) return json({ error: 'bad_request' }, 400);
  if (!text) return json({ error: 'empty' }, 400);

  const voiced = await voiceFor(text, env, fetcher);
  if (voiced) return audio(voiced);
  return json({ error: 'no_voice' }, 503);
}

/**
 * The line in the first voice that answers, in the order above; null when none does. Each step's failure (no key,
 * refused, unreachable, over a quota) only moves on to the next. Also used by /api/health.
 */
export async function voiceFor(text: string, env: SpeakEnv, fetcher: typeof fetch = fetch): Promise<Voiced | null> {
  if (env.CARTESIA_API_KEY) {
    try {
      const res = await fetcher(CARTESIA.url, {
        method: 'POST',
        headers: {
          Authorization: `Bearer ${env.CARTESIA_API_KEY}`,
          'Cartesia-Version': CARTESIA.version,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          model_id: CARTESIA.model,
          transcript: text,
          voice: { id: LUNA_VOICE_ID },
          output_format: { container: 'mp3', sample_rate: 44100, bit_rate: 128000 },
          language: 'en',
        }),
      });
      if (res.ok && res.body) return { body: res.body, voice: 'cartesia', via: 'cartesia' };
    } catch {
      // Cartesia unreachable: the next voice.
    }
  }
  if (env.DEEPGRAM_API_KEY) {
    try {
      const res = await fetcher(DEEPGRAM_SPEAK.url, {
        method: 'POST',
        headers: { Authorization: `Token ${env.DEEPGRAM_API_KEY}`, 'Content-Type': 'application/json' },
        body: JSON.stringify({ text }),
      });
      if (res.ok && res.body) return { body: res.body, voice: 'aura', via: 'deepgram' };
    } catch {
      // Deepgram unreachable: the next voice.
    }
  }
  if (env.AI && env.LUNA_AURA === 'on') {
    try {
      const body = audioBody(await env.AI.run(AURA.model, { text, speaker: AURA.speaker, encoding: 'mp3' }));
      if (body) return { body, voice: 'aura', via: 'workers-ai' };
    } catch {
      // Over the daily allocation, or the model failed: the browser speaks instead.
    }
  }
  return null;
}
