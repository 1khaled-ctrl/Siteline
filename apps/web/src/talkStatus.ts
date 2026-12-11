/**
 * What a talk with Luna is falling back on, for one small, honest line in her panel instead of her silently sounding
 * different: the browser's own voice when hers can't be made, the browser's own speech recognition when Deepgram can't
 * listen.
 */
export interface Backups {
  voice: boolean;
  ears: boolean;
}

export const NO_BACKUPS: Backups = { voice: false, ears: false };

/** The i18n key of the line to show, or null when she is using her own voice and Deepgram. */
export function backupNoteKey(b: Backups): string | null {
  if (b.voice && b.ears) return 'copilot.talk.backupBoth';
  if (b.voice) return 'copilot.talk.backupVoice';
  if (b.ears) return 'copilot.talk.backupEars';
  return null;
}
