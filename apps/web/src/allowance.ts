/**
 * Each visitor's fair share of Luna's free services in one day. The AI and the voice run on free plans shared by
 * everyone, so without a share one long visit could leave Luna with nothing for the next visitor. Past it nothing
 * stops: the built-in matcher answers and the browser's voice speaks. The count is kept in the browser, so it is a
 * courtesy and not a lock; the relay's own rate limits are what stop a script.
 */
export type Allowance = 'questions' | 'voiceChars';

/** The AI's free daily allocation covers very roughly 65 questions for the whole site (estimated, not measured). */
export const DAILY: Record<Allowance, number> = { questions: 20, voiceChars: 3_000 };

const KEY = 'siteline.lunaAllowance';
/** Stands in for storage where it is off (a private window), so the share still counts for this page. */
let memory: string | null = null;

interface Used {
  day: string;
  questions: number;
  voiceChars: number;
}

function read(nowMs: number): Used {
  // Cloudflare's free allocation starts again at 00:00 UTC, so the share does too.
  const day = new Date(nowMs).toISOString().slice(0, 10);
  let raw = memory;
  try {
    raw = localStorage.getItem(KEY) ?? memory;
  } catch {
    // Storage is off.
  }
  try {
    const v = JSON.parse(raw ?? 'null') as Partial<Used> | null;
    if (v?.day === day) return { day, questions: Number(v.questions) || 0, voiceChars: Number(v.voiceChars) || 0 };
  } catch {
    // Not ours, or damaged: start the day again.
  }
  return { day, questions: 0, voiceChars: 0 };
}

export const hasLeft = (what: Allowance, nowMs = Date.now()): boolean => read(nowMs)[what] < DAILY[what];

export function spend(what: Allowance, amount: number, nowMs = Date.now()): void {
  const used = read(nowMs);
  used[what] += amount;
  memory = JSON.stringify(used);
  try {
    localStorage.setItem(KEY, memory);
  } catch {
    // Storage is off: `memory` holds it.
  }
}
