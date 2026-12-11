import { afterEach, describe, expect, it, vi } from 'vitest';
import { logGreeting, logTurn, turnLine } from './lunaTiming';

afterEach(() => vi.restoreAllMocks());

describe('Luna timing', () => {
  it('splits a spoken turn into heard → sent, sent → reply and reply → first audio', () => {
    expect(turnLine({ heardAt: 1000, sentAt: 2500, replyAt: 3400 }, 4100.4, 'server')).toBe(
      '[Luna timing] heard → sent 1500 ms · sent → reply 900 ms · reply → first audio 700 ms (server) · total 3100 ms',
    );
    expect(turnLine({ heardAt: 1000 }, 2000, 'file')).toBeNull();
  });

  it('writes only to the console, and only times, where the line came from and no words', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    logTurn({ heardAt: 0, sentAt: 10, replyAt: 20 }, 30, 'browser');
    logTurn({ heardAt: 0, sentAt: 10, replyAt: 20 }, 30, 'none');
    logGreeting(0, 42, 'file');
    expect(info).toHaveBeenCalledTimes(2);
    expect(info.mock.calls[1][0]).toBe('[Luna timing] tap → greeting audio 42 ms (file)');
  });
});
