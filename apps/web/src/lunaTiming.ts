/**
 * How long a spoken turn with Luna takes, written to the browser console only (never sent anywhere, and never with
 * anyone's words), so the delays can be measured on a real device before anything is changed:
 *
 * - heard → sent: from the moment the words were heard (the end of speech, as the recogniser reports it) to the
 *   question going to Luna's AI. Most of it is the short confirm window in which a mishearing can be caught.
 * - sent → reply: Luna's AI answering (and any tool it runs first).
 * - reply → first audio: the first sentence of the answer starting to sound, and where its audio came from.
 *
 * Open the console and look for "[Luna timing]".
 */

/** The moments of one turn, from `performance.now()`. */
export interface TurnTimes {
  heardAt: number;
  sentAt?: number;
  replyAt?: number;
}

const ms = (n: number) => `${Math.round(n)} ms`;

/** The console line for one turn, or null when a moment is missing (the turn was cut short). */
export function turnLine(times: TurnTimes, soundAt: number, from: string): string | null {
  if (times.sentAt === undefined || times.replyAt === undefined) return null;
  return (
    `[Luna timing] heard → sent ${ms(times.sentAt - times.heardAt)} · sent → reply ${ms(times.replyAt - times.sentAt)}` +
    ` · reply → first audio ${ms(soundAt - times.replyAt)} (${from}) · total ${ms(soundAt - times.heardAt)}`
  );
}

export function logTurn(times: TurnTimes, soundAt: number, from: string): void {
  const line = turnLine(times, soundAt, from);
  if (line && from !== 'none') console.info(line);
}

export function logGreeting(tappedAt: number, soundAt: number, from: string): void {
  if (from !== 'none') console.info(`[Luna timing] tap → greeting audio ${ms(soundAt - tappedAt)} (${from})`);
}
