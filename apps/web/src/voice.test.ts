import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  bestVoice,
  CONFIRM_MS,
  confirmWindow,
  isGoodbye,
  prepareLuna,
  sentences,
  speakAsLuna,
  speakable,
} from './voice';

describe('speakable', () => {
  it('drops emoji and turns lines into sentences', () => {
    expect(speakable('✅ Good news: it passes.\n☀️ Sunlight: the Sun stays up\n💡 Try the slider')).toBe(
      'Good news: it passes. Sunlight: the Sun stays up. Try the slider',
    );
  });
  it('keeps numbers as they are written', () => {
    expect(speakable('🌍 Earth: in view 55.9% of the stay.')).toBe('Earth: in view 55.9% of the stay.');
  });
});

describe('bestVoice', () => {
  const voices = [
    { name: 'Microsoft David - English (United States)', lang: 'en-US' },
    { name: 'Microsoft Zira - English (United States)', lang: 'en-US' },
    { name: 'Microsoft Aria Online (Natural) - English (United States)', lang: 'en-US' },
    { name: 'Google français', lang: 'fr-FR' },
  ];
  it('prefers a natural neural voice in the language', () => {
    expect(bestVoice(voices, 'en-US')?.name).toContain('Aria Online (Natural)');
  });
  it('falls back to a female voice when there is no natural one', () => {
    expect(bestVoice(voices.slice(0, 2), 'en-US')?.name).toContain('Zira');
  });
  it('lets the browser choose when no voice speaks the language', () => {
    expect(bestVoice(voices.slice(0, 2), 'ar-SA')).toBeUndefined();
  });
});

describe('isGoodbye', () => {
  it('ends the talk on a goodbye or a request to hang up', () => {
    for (const s of [
      'Bye',
      'bye bye!',
      'Goodbye, Luna.',
      "OK, that's all",
      'Thanks, bye',
      'End call',
      'please end the call',
      'hang up',
      "I'm done",
    ])
      expect(isGoodbye(s)).toBe(true);
  });
  it('keeps going on a question that only mentions the words', () => {
    for (const s of [
      'Fly to Mars',
      'Thanks',
      'What does the end of the stay look like?',
      'Is that all the sites?',
      'Find me a landing site for a rover',
    ])
      expect(isGoodbye(s)).toBe(false);
  });
});

describe('speakAsLuna', () => {
  it('never asks the server before a tap has unlocked the audio, and settles at once where the browser has no voice', async () => {
    const fetcher = vi.fn() as unknown as typeof fetch;
    const speech = speakAsLuna('Hello from the Moon 🌙', 'en', fetcher);
    expect(await speech.done).toBe('browser');
    expect(fetcher).not.toHaveBeenCalled();
    expect(await speakAsLuna('👋', 'en', fetcher).done).toBe('none');
  });
});

describe('sentences', () => {
  it('cuts a reply into sentences, so the first can be spoken while the rest are made', () => {
    expect(
      sentences('Malapert Massif passes all four checks. The Sun stays up for 94% of the stay! Want me to fly there?'),
    ).toEqual([
      'Malapert Massif passes all four checks.',
      'The Sun stays up for 94% of the stay!',
      'Want me to fly there?',
    ]);
  });

  it("doesn't cut inside a number or after an abbreviation", () => {
    expect(
      sentences('The nearest cold trap is 4.9 km away, at 85.17° S. Mt. Malapert blocks the Sun at dawn.'),
    ).toEqual(['The nearest cold trap is 4.9 km away, at 85.17° S.', 'Mt. Malapert blocks the Sun at dawn.']);
  });

  it('joins a short piece to the next, reads lines as sentences, and keeps a reply without a full stop', () => {
    expect(sentences('Yes. It passes all four checks.')).toEqual(['Yes. It passes all four checks.']);
    expect(sentences('Found 3 sites 🌙\n↳ Malapert Massif passes\nIt’s on your screen.')).toEqual([
      'Found 3 sites. Malapert Massif passes.',
      'It’s on your screen.',
    ]);
    expect(sentences('Flying to Mars')).toEqual(['Flying to Mars']);
    expect(sentences('Sure. OK.')).toEqual(['Sure. OK.']);
    expect(sentences('  ')).toEqual([]);
  });
});

describe('confirmWindow', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('sends the heard words after a short pause', async () => {
    const w = confirmWindow();
    let got: string | undefined;
    void w.result.then((r) => {
      got = r;
    });
    await vi.advanceTimersByTimeAsync(CONFIRM_MS - 1);
    expect(got).toBeUndefined();
    await vi.advanceTimersByTimeAsync(1);
    expect(got).toBe('send');
  });

  it('sends at once on "Send now", and stops for a correction on "Edit"; the first choice wins', async () => {
    const now = confirmWindow();
    now.sendNow();
    now.edit();
    expect(await now.result).toBe('send');
    const fix = confirmWindow();
    fix.edit();
    await vi.advanceTimersByTimeAsync(CONFIRM_MS * 2);
    expect(await fix.result).toBe('edit');
  });
});

describe('prepareLuna', () => {
  it('asks for nothing before a tap has unlocked the audio, and still speaks through the browser', async () => {
    const fetcher = vi.fn() as unknown as typeof fetch;
    const line = prepareLuna('It passes.', 'en', fetcher);
    expect(await line.play().done).toBe('browser');
    expect(fetcher).not.toHaveBeenCalled();
    line.cancel();
  });
});
