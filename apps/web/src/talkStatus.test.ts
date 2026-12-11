import { describe, expect, it } from 'vitest';
import en from './i18n/en.json';
import { backupNoteKey, NO_BACKUPS } from './talkStatus';

describe('backupNoteKey', () => {
  it('says nothing while Luna uses her own voice and Deepgram, and names each backup in use', () => {
    expect(backupNoteKey(NO_BACKUPS)).toBeNull();
    expect(backupNoteKey({ voice: true, ears: false })).toBe('copilot.talk.backupVoice');
    expect(backupNoteKey({ voice: false, ears: true })).toBe('copilot.talk.backupEars');
    expect(backupNoteKey({ voice: true, ears: true })).toBe('copilot.talk.backupBoth');
  });

  it('has an English line for every key', () => {
    const talk = en.copilot.talk as Record<string, string>;
    for (const key of ['backupVoice', 'backupEars', 'backupBoth']) expect(talk[key]).toMatch(/backup/i);
  });
});
