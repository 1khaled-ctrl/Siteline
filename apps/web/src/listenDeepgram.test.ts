import { describe, expect, it, vi } from 'vitest';
import { Chunker, FLUX_CHUNK, FLUX_URL, openEar, readFlux, toPcm16 } from './listenDeepgram';

describe('readFlux', () => {
  const turn = (event: string, transcript = 'is there ice near here') => ({
    type: 'TurnInfo',
    event,
    turn_index: 0,
    transcript,
    words: [],
    end_of_turn_confidence: 0.4,
  });

  it('shows the words so far while the visitor talks, through a pause, and ends only on EndOfTurn', () => {
    expect(readFlux(turn('StartOfTurn', 'is there'))).toEqual({ kind: 'update', text: 'is there' });
    expect(readFlux(turn('Update'))).toEqual({ kind: 'update', text: 'is there ice near here' });
    // An eager end that the visitor talks on from is not the end of the turn.
    expect(readFlux(turn('EagerEndOfTurn'))).toEqual({ kind: 'update', text: 'is there ice near here' });
    expect(readFlux(turn('TurnResumed'))).toEqual({ kind: 'update', text: 'is there ice near here' });
    expect(readFlux(turn('EndOfTurn', ' is there ice near here? '))).toEqual({
      kind: 'end',
      text: 'is there ice near here?',
    });
  });

  it('reads an error, and ignores the rest', () => {
    expect(readFlux({ type: 'Error', code: 'INSUFFICIENT_CREDITS', description: 'no credit' })).toEqual({
      kind: 'error',
      message: 'no credit',
    });
    for (const m of [{ type: 'Connected', request_id: 'x' }, { type: 'Warning' }, turn('SomethingNew'), null, 'x'])
      expect(readFlux(m)).toEqual({ kind: 'other' });
  });
});

describe('toPcm16', () => {
  it('turns 48 kHz float samples into 16 kHz 16-bit PCM, averaging each step and clipping', () => {
    const input = new Float32Array([0, 0, 0, 1, 1, 1, -1, -1, -1, 2, 2, 2, 0.5]);
    expect(Array.from(toPcm16(input, 48_000))).toEqual([0, 32767, -32768, 32767]);
  });

  it('keeps the rate it is given, and rounds an uneven ratio down', () => {
    expect(toPcm16(new Float32Array(160), 16_000)).toHaveLength(160);
    expect(toPcm16(new Float32Array(4096), 44_100)).toHaveLength(1486);
  });
});

describe('Chunker', () => {
  it('sends Flux exact 80 ms chunks, keeping the rest for the next call', () => {
    const c = new Chunker();
    expect(c.push(new Int16Array(1000))).toHaveLength(0);
    const out = c.push(new Int16Array(2000).fill(7));
    expect(out.map((x) => x.length)).toEqual([FLUX_CHUNK, FLUX_CHUNK]);
    expect(out[1][0]).toBe(7);
    expect(c.push(new Int16Array(840))).toHaveLength(1);
  });
});

describe('the Flux connection', () => {
  it('asks for linear16 at 16 kHz from the English Flux model', () => {
    const url = new URL(FLUX_URL);
    expect(url.origin + url.pathname).toBe('wss://api.deepgram.com/v2/listen');
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      model: 'flux-general-en',
      encoding: 'linear16',
      sample_rate: '16000',
    });
  });

  it('stays out of the way where it cannot run, so the browser listens as before', async () => {
    const fetcher = vi.fn() as unknown as typeof fetch;
    expect(await openEar(null, fetcher)).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
  });
});
