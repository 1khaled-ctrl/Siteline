/** How long Luna stays quiet before her first "let me think": a quick answer needs none. */
export const FIRST_MS = 1_200;
/** The longest she then stays quiet while still working. */
export const AGAIN_MS = 8_000;

/** Luna's small talk while she works: `said` puts off the next line because something else was just said. */
export interface ThinkingAloud {
  said: () => void;
  stop: () => void;
}

/**
 * Fills the wait while Luna works, so a slow answer doesn't look like a crash: one of `first` after a moment, then the
 * `still` lines in turn until `stop`. `pick` chooses the first line, so she doesn't always open the same way.
 */
export function thinkAloud(
  lines: { first: readonly string[]; still: readonly string[] },
  say: (line: string) => void,
  pick: number = Math.random(),
): ThinkingAloud {
  let turn = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const wait = (ms: number) => {
    clearTimeout(timer);
    timer = setTimeout(() => {
      const line =
        turn === 0 ? lines.first[Math.floor(pick * lines.first.length)] : lines.still[(turn - 1) % lines.still.length];
      turn += 1;
      wait(AGAIN_MS);
      say(line);
    }, ms);
  };
  wait(FIRST_MS);
  let stopped = false;
  return {
    said: () => {
      if (stopped) return;
      turn = Math.max(turn, 1);
      wait(AGAIN_MS);
    },
    stop: () => {
      stopped = true;
      clearTimeout(timer);
    },
  };
}
