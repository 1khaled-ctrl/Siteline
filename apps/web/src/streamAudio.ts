/**
 * Plays one line of Luna's voice while it is still arriving from /api/speak, through the browser's MediaSource player,
 * instead of waiting for the whole clip: the voice services send the first audio within about half a second, and the
 * rest faster than it plays, so she starts speaking about three seconds sooner on a typical sentence.
 *
 * Only where the browser can play MP3 this way (Chrome, Edge, Firefox, desktop Safari). Everywhere else, and whenever
 * this fails before a sound (a blocked play, a refused format, nothing within a few seconds), the caller plays the
 * whole clip as before. `STREAM_PLAYBACK = false` turns it off entirely.
 */
export const STREAM_PLAYBACK = true;

/** How long to wait for the first sound before giving up on streaming this line. */
const FIRST_SOUND_MS = 8_000;

export function canStreamAudio(): boolean {
  try {
    return (
      STREAM_PLAYBACK &&
      typeof MediaSource !== 'undefined' &&
      typeof Audio !== 'undefined' &&
      MediaSource.isTypeSupported('audio/mpeg')
    );
  } catch {
    return false;
  }
}

export interface StreamPlayer {
  /**
   * Plays the line, calling `onSound` as it starts to sound. Settles true once it has played to the end (or was closed
   * after it began), false when it never sounded, so the caller can play it another way.
   */
  play(onSound: () => void): Promise<boolean>;
  /** Stops it and lets go of the player; safe to call more than once. */
  close(): void;
}

/** A player for one MP3 stream; it starts buffering at once, so a line prepared early is ready when its turn comes. */
export function streamPlayer(body: ReadableStream<Uint8Array>): StreamPlayer {
  const source = new MediaSource();
  const el = new Audio();
  const url = URL.createObjectURL(source);
  el.preload = 'auto';
  el.src = url;
  const reader = body.getReader();
  let closed = false;
  let failed = false;
  let onFail = () => {};
  let finish: (played: boolean) => void = () => {};
  const fail = () => {
    if (closed) return;
    failed = true;
    onFail();
  };

  source.addEventListener(
    'sourceopen',
    async () => {
      try {
        const buffer = source.addSourceBuffer('audio/mpeg');
        buffer.mode = 'sequence';
        for (;;) {
          const { done, value } = await reader.read();
          if (done || closed) break;
          await new Promise<void>((resolve, reject) => {
            buffer.addEventListener('updateend', () => resolve(), { once: true });
            buffer.addEventListener('error', () => reject(new Error('append')), { once: true });
            buffer.appendBuffer(value as Uint8Array<ArrayBuffer>);
          });
        }
        if (!closed && source.readyState === 'open') source.endOfStream();
      } catch {
        fail();
      }
    },
    { once: true },
  );
  el.addEventListener('error', fail, { once: true });

  return {
    play(onSound) {
      return new Promise<boolean>((resolve) => {
        let sounded = false;
        let quiet: ReturnType<typeof setTimeout> | undefined;
        const settle = (played: boolean) => {
          clearTimeout(quiet);
          finish = () => {};
          onFail = () => {};
          resolve(played);
        };
        finish = settle;
        if (failed || closed) return settle(false);
        onFail = () => settle(sounded);
        quiet = setTimeout(() => {
          if (!sounded) settle(false);
        }, FIRST_SOUND_MS);
        el.addEventListener('playing', () => {
          if (sounded) return;
          sounded = true;
          clearTimeout(quiet);
          onSound();
        });
        el.addEventListener('ended', () => settle(true), { once: true });
        el.play().catch(() => settle(sounded));
      });
    },
    close() {
      if (closed) return;
      closed = true;
      finish(true);
      void reader.cancel().catch(() => {});
      el.pause();
      el.removeAttribute('src');
      el.load();
      URL.revokeObjectURL(url);
    },
  };
}
