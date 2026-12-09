import { describe, expect, it } from 'vitest';
import { DAILY, hasLeft, spend } from './allowance';

describe('a visitor’s daily share', () => {
  it('runs out at its limit, each kind on its own, and starts again at midnight UTC', () => {
    const noon = Date.parse('2030-05-01T12:00:00Z');
    for (let i = 0; i < DAILY.questions; i++) {
      expect(hasLeft('questions', noon)).toBe(true);
      spend('questions', 1, noon);
    }
    expect(hasLeft('questions', noon)).toBe(false);
    expect(hasLeft('voiceChars', noon)).toBe(true);
    spend('voiceChars', DAILY.voiceChars, noon);
    expect(hasLeft('voiceChars', noon)).toBe(false);
    const tomorrow = Date.parse('2030-05-02T00:00:00Z');
    expect(hasLeft('questions', tomorrow)).toBe(true);
    expect(hasLeft('voiceChars', tomorrow)).toBe(true);
  });
});
