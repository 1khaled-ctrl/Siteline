/**
 * Voice for Luna: the browser's own speech recognition for the mic (Chrome and Edge send the audio to their vendor,
 * Safari may run it on the device), and Luna's own voice for replies: the reply's text goes to /api/speak
 * (Cartesia), with the browser's speech synthesis as the fallback. No audio of the visitor goes to
 * SiteLine.
 */
import { type Clip, loadLines, lunaClip } from './lunaAudio';
import { canStreamAudio, type StreamPlayer, streamPlayer } from './streamAudio';

interface RecognitionResult {
  readonly isFinal: boolean;
  readonly 0: { readonly transcript: string };
}
interface RecognitionEvent {
  readonly resultIndex: number;
  readonly results: { readonly length: number; readonly [i: number]: RecognitionResult };
}
interface Recognition {
  lang: string;
  interimResults: boolean;
  continuous: boolean;
  onresult: ((e: RecognitionEvent) => void) | null;
  onerror: ((e: { error: string }) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
}
type RecognitionClass = new () => Recognition;

const Recognizer = (): RecognitionClass | undefined => {
  if (typeof window === 'undefined') return undefined;
  const w = window as unknown as { SpeechRecognition?: RecognitionClass; webkitSpeechRecognition?: RecognitionClass };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition;
};

export const canListen = (): boolean => Recognizer() !== undefined;
export const canSpeak = (): boolean => typeof window !== 'undefined' && 'speechSynthesis' in window;

/** The browser locale for a UI language. */
const localeOf = (language: string) => (language.startsWith('ar') ? 'ar-SA' : 'en-US');

/**
 * Listens for one utterance. `onPartial` gets the words so far; `onDone` gets the final text (empty if nothing was
 * heard) or an error code. Returns a function that stops listening early.
 */
export function listen(
  language: string,
  onPartial: (text: string) => void,
  onDone: (result: { text: string } | { error: string }) => void,
): () => void {
  const R = Recognizer();
  if (!R) {
    onDone({ error: 'unsupported' });
    return () => {};
  }
  const rec = new R();
  rec.lang = localeOf(language);
  rec.interimResults = true;
  rec.continuous = false;
  let finalText = '';
  let failed = false;
  rec.onresult = (e) => {
    let partial = '';
    for (let i = e.resultIndex; i < e.results.length; i++) {
      const r = e.results[i];
      if (r.isFinal) finalText += r[0].transcript;
      else partial += r[0].transcript;
    }
    onPartial((finalText + partial).trim());
  };
  rec.onerror = (e) => {
    failed = true;
    // "no-speech" and "aborted" are a quiet mic or a stop, not something to report.
    onDone(e.error === 'no-speech' || e.error === 'aborted' ? { text: '' } : { error: e.error });
  };
  rec.onend = () => {
    if (!failed) onDone({ text: finalText.trim() });
  };
  rec.start();
  return () => rec.stop();
}

/** What a reply sounds like read aloud: no emoji, arrows or markup, and one pause per line. */
export function speakable(text: string): string {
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

/** Reads `text` aloud. A new answer cuts off what was being said; `queue` waits its turn (progress lines). */
export interface VoiceInfo {
  name: string;
  lang: string;
  localService?: boolean;
}

/**
 * The most natural voice a device offers for the language, best first: the neural "Natural" and "Online" voices (Edge,
 * Windows), Google's and Apple's own, a female voice where the name says so (Luna is a she), then any voice in the
 * language. Undefined lets the browser choose.
 */
export function bestVoice<V extends VoiceInfo>(voices: readonly V[], locale: string): V | undefined {
  const base = locale.slice(0, 2).toLowerCase();
  const score = (v: V) => {
    if (!v.lang.toLowerCase().startsWith(base)) return -1;
    let n = 0;
    if (/natural|neural|online/i.test(v.name)) n += 8;
    if (/google|samantha|siri|premium|enhanced/i.test(v.name)) n += 4;
    if (/aria|jenny|ava|emma|sonia|libby|michelle|zira|female|samantha|karen|moira|tessa|serena/i.test(v.name)) n += 2;
    if (v.lang.toLowerCase() === locale.toLowerCase()) n += 1;
    return n;
  };
  let best: V | undefined;
  let bestScore = -1;
  for (const v of voices) {
    const sc = score(v);
    if (sc > bestScore) {
      best = v;
      bestScore = sc;
    }
  }
  return bestScore >= 0 ? best : undefined;
}

export function speak(text: string, language: string, { queue = false }: { queue?: boolean } = {}): void {
  if (!canSpeak()) return;
  const words = speakable(text);
  if (!words) return;
  if (!queue) window.speechSynthesis.cancel();
  const u = new SpeechSynthesisUtterance(words);
  u.lang = localeOf(language);
  const voice = bestVoice(window.speechSynthesis.getVoices(), u.lang);
  if (voice) u.voice = voice;
  u.rate = 1.02;
  window.speechSynthesis.speak(u);
}

// Voices load after the page in some browsers: ask early, so the first reply already has the good one.
if (canSpeak()) window.speechSynthesis.getVoices();

export function stopSpeaking(): void {
  if (canSpeak()) window.speechSynthesis.cancel();
}

// Luna's own voice ------------------------------------------------------------------------------------------------

/** The longest line sent to /api/speak, as the endpoint itself cuts it. */
const MAX_SPEAK_CHARS = 600;

let audio: AudioContext | null = null;

/**
 * Wakes the audio output from inside a tap, the only moment iPhones allow it, with a silent sample so the tap counts.
 * Called on "Talk live" and the mic button; safe to call on every tap.
 */
export function unlockAudio(): void {
  if (typeof window === 'undefined') return;
  const Ctx =
    window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
  if (!Ctx) return;
  try {
    audio ??= new Ctx();
    if (audio.state === 'suspended') void audio.resume();
    // The ready-made lines' index, so the greeting that follows this tap is already on its way.
    void loadLines();
    const tick = audio.createBufferSource();
    tick.buffer = audio.createBuffer(1, 1, 22_050);
    tick.connect(audio.destination);
    tick.start(0);
  } catch {
    audio = null;
  }
}

/** A line being spoken: `done` settles when it has been said (or stopped) and names the voice used. */
export interface Speech {
  done: Promise<'cartesia' | 'aura' | 'browser' | 'none'>;
  /**
   * Settles as the line starts to sound, naming where its audio came from (`browser` for the browser's own voice), or
   * `none` when it never does (stopped first, or nothing to say).
   */
  started: Promise<Clip['from'] | 'stream' | 'browser' | 'none'>;
  stop: () => void;
}

/** The browser's own voice for one line, settling when it ends; Chrome sometimes never says so, hence the timer. */
function browserSay(
  words: string,
  language: string,
  onStop: (stop: () => void) => void,
  onStart: () => void = () => {},
): Promise<void> {
  return new Promise((resolve) => {
    if (!canSpeak()) return resolve();
    const u = new SpeechSynthesisUtterance(words);
    u.lang = localeOf(language);
    const voice = bestVoice(window.speechSynthesis.getVoices(), u.lang);
    if (voice) u.voice = voice;
    u.rate = 1.02;
    const timer = setTimeout(resolve, 3_000 + words.length * 90);
    const end = () => {
      clearTimeout(timer);
      resolve();
    };
    u.onstart = onStart;
    u.onend = end;
    u.onerror = end;
    onStop(() => {
      window.speechSynthesis.cancel();
      end();
    });
    window.speechSynthesis.speak(u);
  });
}

/** The audio output unlocked on the visitor's tap, if any: the mic for Deepgram is read through it too. */
export const audioOutput = (): AudioContext | null => audio;

/** A line whose audio is already being made: `play` speaks it (waiting for the audio if need be), `cancel` drops it. */
export interface PreparedLine {
  play: () => Speech;
  cancel: () => void;
}

/**
 * Starts making one line in Luna's own voice now, to be played later: /api/speak (Cartesia) through the unlocked audio output. Lines prepared together are made at the same time, so the second is ready
 * while the first plays. Any failure, or no unlocked output, falls back to the browser's own voice when played, so she
 * always answers out loud where the browser can speak.
 */
export function prepareLuna(text: string, language: string, fetcher: typeof fetch = fetch): PreparedLine {
  const words = speakable(text).slice(0, MAX_SPEAK_CHARS);
  const abort = new AbortController();
  const out = audio;
  type Ready =
    | { buffer: AudioBuffer; voice: Clip['voice']; from: Clip['from'] }
    | { player: StreamPlayer; full: Promise<ArrayBuffer | null>; voice: Clip['voice'] };
  const clip: Promise<Ready | null> =
    !words || !out
      ? Promise.resolve(null)
      : (async () => {
          try {
            const made = await lunaClip(words, fetcher, abort.signal, { stream: canStreamAudio() });
            if (!made) return null;
            // Arriving from the server: it starts buffering for play now, while earlier lines are still speaking.
            if ('stream' in made) return { player: streamPlayer(made.stream), full: made.full, voice: made.voice };
            return { buffer: await out.decodeAudioData(made.bytes), voice: made.voice, from: made.from };
          } catch {
            // Audio that wouldn't decode: the browser speaks this line.
            return null;
          }
        })();
  return {
    cancel: () => {
      abort.abort();
      void clip.then((made) => made && 'player' in made && made.player.close());
    },
    play: () => {
      let stopped = false;
      let stopNow = () => {};
      let markStarted: (from: Awaited<Speech['started']>) => void = () => {};
      const started = new Promise<Awaited<Speech['started']>>((resolve) => {
        markStarted = resolve;
      });
      const done = (async (): Promise<Awaited<Speech['done']>> => {
        if (!words) return 'none';
        let made = await clip;
        if (stopped) {
          if (made && 'player' in made) made.player.close();
          return 'none';
        }
        if (made && 'player' in made) {
          const { player, full, voice } = made;
          stopNow = () => player.close();
          const played = await player.play(() => markStarted('stream'));
          player.close();
          if (played || stopped) return stopped ? 'none' : voice;
          // It couldn't play as it streamed in (blocked, or a format this browser's player refuses): the whole clip,
          // the way every line used to be played, once it is in.
          const bytes = await Promise.race([full, new Promise<null>((r) => setTimeout(() => r(null), 15_000))]);
          made = null;
          try {
            if (bytes && out && !stopped) made = { buffer: await out.decodeAudioData(bytes), voice, from: 'server' };
          } catch {
            // Wouldn't decode either: the browser's voice below.
          }
          if (stopped) return 'none';
        }
        if (made && 'buffer' in made && out) {
          const line = made;
          await new Promise<void>((resolve) => {
            const src = out.createBufferSource();
            src.buffer = line.buffer;
            src.connect(out.destination);
            src.onended = () => resolve();
            stopNow = () => {
              try {
                src.stop();
              } catch {
                // Already ended.
              }
              resolve();
            };
            src.start();
            markStarted(line.from);
          });
          return line.voice;
        }
        await browserSay(
          words,
          language,
          (s) => {
            stopNow = s;
          },
          () => markStarted('browser'),
        );
        return 'browser';
      })();
      // A line that ends without ever sounding settles `started` too.
      void done.then(() => markStarted('none'));
      return {
        done,
        started,
        stop: () => {
          stopped = true;
          abort.abort();
          stopNow();
        },
      };
    },
  };
}

/** Says one line in Luna's own voice, made and played at once. */
export function speakAsLuna(text: string, language: string, fetcher: typeof fetch = fetch): Speech {
  return prepareLuna(text, language, fetcher).play();
}

/** Words a sentence can end in without ending it: "Mt. Malapert", "e.g. a rover". */
const NOT_AN_END = /\b(mt|st|dr|mr|mrs|ms|prof|vs|approx|e\.g|i\.e|al)\.$/i;
/** Pieces shorter than this go with the next one: "Yes." alone would be its own request and its own pause. */
const MIN_PIECE = 16;

/**
 * A reply cut into sentences, so the first can be spoken while the rest are still being made. A full stop inside a
 * number ("1.6 km", "85.17° S") or after an abbreviation doesn't end a sentence; short pieces join the next one.
 */
export function sentences(text: string): string[] {
  const words = speakable(text);
  const pieces: string[] = [];
  let start = 0;
  for (const m of words.matchAll(/[.!?]+["')\]]?(?=\s)/g)) {
    const end = (m.index ?? 0) + m[0].length;
    const piece = words.slice(start, end).trim();
    if (!piece || NOT_AN_END.test(piece)) continue;
    pieces.push(piece);
    start = end;
  }
  const last = words.slice(start).trim();
  if (last) pieces.push(last);
  const out: string[] = [];
  let carry = '';
  for (const p of pieces) {
    const joined = carry ? `${carry} ${p}` : p;
    if (joined.length < MIN_PIECE) carry = joined;
    else {
      out.push(joined);
      carry = '';
    }
  }
  if (carry) {
    if (out.length) out[out.length - 1] = `${out[out.length - 1]} ${carry}`;
    else out.push(carry);
  }
  return out;
}

/** How long the heard words wait in the box before they are sent, so a mishearing can be caught. */
export const CONFIRM_MS = 1_500;

/**
 * The short wait before heard words are sent: `result` settles on "send" after `ms` or on `sendNow`, or on "edit"
 * when the visitor starts correcting them. Whichever comes first wins.
 */
export function confirmWindow(ms = CONFIRM_MS) {
  let settle: (r: 'send' | 'edit') => void = () => {};
  const result = new Promise<'send' | 'edit'>((r) => {
    settle = r;
  });
  let done = false;
  const end = (r: 'send' | 'edit') => {
    if (done) return;
    done = true;
    clearTimeout(timer);
    settle(r);
  };
  const timer = setTimeout(() => end('send'), ms);
  return { result, sendNow: () => end('send'), edit: () => end('edit') };
}

/** Whether a spoken message ends the conversation: a goodbye, or asking to end or hang up. */
export function isGoodbye(text: string): boolean {
  const t = text
    .toLowerCase()
    .replace(/[.!?,]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (/\b(end|stop) (the )?(call|conversation|talking)\b|\bhang up\b/.test(t)) return true;
  return /^(ok(ay)? |thanks? (you )?|thank you )?(bye( bye)?|goodbye|good bye|see you|that'?s all|that'?s it|i'?m done|we'?re done)( luna)?( thanks?( you)?)?$/.test(
    t,
  );
}
