/**
 * Luna's ears through Deepgram Flux: the visitor's mic streamed to Deepgram's speech-to-text, whose own end-of-turn
 * detection decides when they have finished, so a breath pause doesn't cut them off (the browser's own recognition
 * ends a turn on the first pause). The browser gets a short-lived token from /api/listen-token; the API key stays on
 * the server. Anything that goes wrong (no key, no credit, a refused or dropped connection, no audio APIs) answers
 * `null` or `{ error: 'deepgram' }`, and the talk falls back to the browser's own speech recognition, as before.
 *
 * Flux's interface, from Deepgram's docs (checked 30 Nov 2026): `wss://api.deepgram.com/v2/listen`, raw audio as binary
 * frames (linear16 at 16 kHz, 80 ms chunks recommended), `TurnInfo` messages whose `event` is `Update`, `StartOfTurn`,
 * `EagerEndOfTurn`, `TurnResumed` or `EndOfTurn` with the words so far in `transcript`, and `{"type":"CloseStream"}` to
 * end a stream.
 */

/** Audio Flux takes: 16-bit PCM at 16 kHz, in 80 ms chunks. */
export const FLUX_RATE = 16_000;
export const FLUX_CHUNK = 1_280;
/**
 * Flux's English model. An end-of-turn threshold a little above its default (0.7) waits for more confidence that the
 * visitor has finished, which suits questions said with pauses in the middle; the 5 s timeout is its default.
 */
export const FLUX_URL = `wss://api.deepgram.com/v2/listen?model=flux-general-en&encoding=linear16&sample_rate=${FLUX_RATE}&eot_threshold=0.8&eot_timeout_ms=5000`;
/** A turn with no words at all for this long counts as quiet, as the browser's own recognition does. */
const NO_SPEECH_MS = 8_000;

/** What one Flux message means for a turn. */
export type FluxEvent =
  | { kind: 'update'; text: string }
  | { kind: 'end'; text: string }
  | { kind: 'error'; message: string }
  | { kind: 'other' };

/** Reads one Flux message (already parsed from JSON). Unknown types and events are ignored, as the docs advise. */
export function readFlux(message: unknown): FluxEvent {
  if (!message || typeof message !== 'object') return { kind: 'other' };
  const m = message as { type?: unknown; event?: unknown; transcript?: unknown; description?: unknown };
  if (m.type === 'Error') return { kind: 'error', message: typeof m.description === 'string' ? m.description : '' };
  if (m.type !== 'TurnInfo') return { kind: 'other' };
  const text = typeof m.transcript === 'string' ? m.transcript.trim() : '';
  if (m.event === 'EndOfTurn') return { kind: 'end', text };
  if (m.event === 'Update' || m.event === 'StartOfTurn' || m.event === 'EagerEndOfTurn' || m.event === 'TurnResumed')
    return { kind: 'update', text };
  return { kind: 'other' };
}

/** The mic's samples (−1 to 1, at the device's rate) as 16-bit PCM at `outRate`, averaging the samples in each step. */
export function toPcm16(input: Float32Array, inRate: number, outRate = FLUX_RATE): Int16Array {
  const ratio = inRate / outRate;
  const out = new Int16Array(Math.floor(input.length / ratio));
  for (let i = 0; i < out.length; i++) {
    const from = Math.floor(i * ratio);
    const to = Math.max(from + 1, Math.min(input.length, Math.floor((i + 1) * ratio)));
    let sum = 0;
    for (let j = from; j < to; j++) sum += input[j];
    const v = Math.max(-1, Math.min(1, sum / (to - from)));
    out[i] = v < 0 ? Math.round(v * 0x8000) : Math.round(v * 0x7fff);
  }
  return out;
}

/** Cuts a stream of samples into chunks of exactly `size`, keeping the rest for the next call. */
export class Chunker {
  private rest = new Int16Array(0);
  constructor(private readonly size = FLUX_CHUNK) {}
  push(samples: Int16Array): Int16Array[] {
    const all = new Int16Array(this.rest.length + samples.length);
    all.set(this.rest);
    all.set(samples, this.rest.length);
    const chunks: Int16Array[] = [];
    let at = 0;
    for (; at + this.size <= all.length; at += this.size) chunks.push(all.slice(at, at + this.size));
    this.rest = all.slice(at);
    return chunks;
  }
}

/** One turn being heard: `done` settles with the words (empty when it stayed quiet) or `{ error: 'deepgram' }`. */
export interface Hearing {
  done: Promise<{ text: string } | { error: string }>;
  stop: () => void;
}

/** The mic, open for a whole talk; each turn streams to its own Flux connection. */
export interface Ear {
  hear: (onPartial: (text: string) => void) => Hearing;
  close: () => void;
}

/** Set once this server or Deepgram can't listen for us: the browser's own recognition for the rest of the visit. */
let unavailable = false;

async function fetchToken(fetcher: typeof fetch): Promise<{ token: string; expiresAtMs: number } | null> {
  try {
    const res = await fetcher('/api/listen-token', { method: 'POST' });
    if (!(res.headers.get('Content-Type') ?? '').includes('application/json')) return null;
    const body = (await res.json()) as { token?: unknown; expiresIn?: unknown };
    if (!res.ok || typeof body.token !== 'string') return null;
    const seconds = typeof body.expiresIn === 'number' ? body.expiresIn : 30;
    return { token: body.token, expiresAtMs: Date.now() + seconds * 1000 };
  } catch {
    return null;
  }
}

/**
 * Opens the mic for a talk and gets a first token, or answers null when Deepgram can't be used here (the talk then
 * uses the browser's own recognition). `context` is the audio output unlocked on the visitor's tap, reused for the mic.
 */
export async function openEar(context: AudioContext | null, fetcher: typeof fetch = fetch): Promise<Ear | null> {
  if (unavailable || typeof window === 'undefined' || typeof WebSocket === 'undefined') return null;
  if (!navigator.mediaDevices?.getUserMedia) return null;
  let token = await fetchToken(fetcher);
  if (!token) {
    unavailable = true;
    return null;
  }
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true },
    });
  } catch {
    // Mic refused: the browser's recognition asks again and says so.
    return null;
  }
  const own = !context;
  const ctx = context ?? new AudioContext();
  if (ctx.state === 'suspended') void ctx.resume().catch(() => {});
  const source = ctx.createMediaStreamSource(stream);
  const tap = ctx.createScriptProcessor(4096, 1, 1);
  // The processor only runs while connected to the output; a silent gain keeps the mic out of the speakers.
  const silent = ctx.createGain();
  silent.gain.value = 0;
  source.connect(tap);
  tap.connect(silent);
  silent.connect(ctx.destination);
  let sink: ((pcm: Int16Array) => void) | null = null;
  tap.onaudioprocess = (e) => sink?.(toPcm16(e.inputBuffer.getChannelData(0), ctx.sampleRate));

  const freshToken = async () => {
    if (token && token.expiresAtMs - Date.now() > 5_000) return token.token;
    token = await fetchToken(fetcher);
    return token?.token ?? null;
  };

  return {
    hear: (onPartial) => {
      const chunker = new Chunker();
      const waiting: Int16Array[] = [];
      let socket: WebSocket | null = null;
      let opened = false;
      let words = '';
      let settled = false;
      let settle: (r: { text: string } | { error: string }) => void = () => {};
      const done = new Promise<{ text: string } | { error: string }>((r) => {
        settle = r;
      });
      let quiet = setTimeout(() => finish({ text: '' }), NO_SPEECH_MS);
      function finish(result: { text: string } | { error: string }) {
        if (settled) return;
        settled = true;
        sink = null;
        clearTimeout(quiet);
        const s = socket;
        if (s?.readyState === WebSocket.OPEN) {
          try {
            s.send(JSON.stringify({ type: 'CloseStream' }));
          } catch {
            // Already closing.
          }
          setTimeout(() => s.close(), 1_000);
        } else s?.close();
        settle(result);
      }
      const failed = () => {
        // A connection that never opened means Deepgram can't be used (refused token, no credit): the browser listens
        // from now on. One that drops mid-turn keeps what was heard.
        if (!opened) unavailable = true;
        finish(opened ? { text: words } : { error: 'deepgram' });
      };
      // The mic is heard from the moment the turn starts; what comes before the socket opens is sent once it does.
      sink = (pcm) => {
        for (const chunk of chunker.push(pcm)) {
          if (socket && opened) socket.send(chunk.buffer as ArrayBuffer);
          else waiting.push(chunk);
        }
      };
      void freshToken().then((t) => {
        if (settled) return;
        if (!t) return failed();
        try {
          socket = new WebSocket(FLUX_URL, ['bearer', t]);
        } catch {
          return failed();
        }
        socket.binaryType = 'arraybuffer';
        socket.onopen = () => {
          opened = true;
          for (const chunk of waiting.splice(0)) socket?.send(chunk.buffer as ArrayBuffer);
        };
        socket.onmessage = (m) => {
          if (typeof m.data !== 'string') return;
          let event: FluxEvent;
          try {
            event = readFlux(JSON.parse(m.data));
          } catch {
            return;
          }
          if (event.kind === 'update' && event.text) {
            words = event.text;
            clearTimeout(quiet);
            // Once the visitor is talking, Flux decides when they have finished (its own end-of-turn timeout).
            quiet = setTimeout(() => finish({ text: words }), 60_000);
            onPartial(words);
          } else if (event.kind === 'end') finish({ text: event.text || words });
          else if (event.kind === 'error') failed();
        };
        socket.onerror = failed;
        socket.onclose = failed;
      });
      return { done, stop: () => finish({ text: words }) };
    },
    close: () => {
      sink = null;
      tap.onaudioprocess = null;
      source.disconnect();
      tap.disconnect();
      silent.disconnect();
      for (const t of stream.getTracks()) t.stop();
      if (own) void ctx.close().catch(() => {});
    },
  };
}
