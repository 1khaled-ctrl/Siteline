import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { AGAIN_MS, FIRST_MS, thinkAloud } from './thinkingAloud';

const lines = { first: ['a', 'b'], still: ['x', 'y'] };

describe('thinkAloud', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('says nothing when the answer comes quickly', () => {
    const say = vi.fn();
    const t = thinkAloud(lines, say, 0);
    vi.advanceTimersByTime(FIRST_MS - 1);
    t.stop();
    t.said();
    vi.advanceTimersByTime(60_000);
    expect(say).not.toHaveBeenCalled();
  });

  it('opens with a first line, then keeps reassuring in turn until stopped', () => {
    const said: string[] = [];
    const t = thinkAloud(lines, (l) => said.push(l), 0.9);
    vi.advanceTimersByTime(FIRST_MS + 3 * AGAIN_MS);
    expect(said).toEqual(['b', 'x', 'y', 'x']);
    t.stop();
    vi.advanceTimersByTime(60_000);
    expect(said).toHaveLength(4);
  });

  it('waits its turn after something else was said', () => {
    const said: string[] = [];
    const t = thinkAloud(lines, (l) => said.push(l), 0);
    vi.advanceTimersByTime(FIRST_MS - 1);
    t.said();
    vi.advanceTimersByTime(AGAIN_MS - 1);
    expect(said).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(said).toEqual(['x']);
  });
});
