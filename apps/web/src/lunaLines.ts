/**
 * Luna's fixed lines: the ones she always says in the same words (her greeting, her goodbye, and the progress lines
 * of a landing-site search, for each of NASA's nine regions and each robot). Their audio is made once, ahead of time,
 * by apps/web/scripts/luna-voice-lines.mjs, into apps/web/public/luna/, so they play at once, spend no voice quota,
 * and still sound like her when every voice service is down. Any other line is made as it is spoken.
 */
import en from './i18n/en.json';

export { LINES_INDEX_URL, type LinesIndex, lineFileUrl, lineKey } from './lunaAudio';

import { REGIONS } from './regions';
import { sentences, speakable } from './voice';

const fill = (template: string, vars: Record<string, string>) =>
  template.replace(/\{\{(\w+)\}\}/g, (_, k: string) => vars[k] ?? '');

/**
 * Every fixed line, as the words /api/speak is sent: each text cut into sentences the way Luna speaks it, and read
 * aloud the way `speakable` reads it. Progress lines that carry a count ("Still searching: 3 of 9…") aren't fixed.
 */
export function fixedLines(): string[] {
  const say = en.copilot.agent.say;
  const texts = [
    en.copilot.talk.greeting,
    en.copilot.talk.bye,
    ...REGIONS.flatMap((r) => [fill(say.first, { region: r.name }), fill(say.another, { region: r.name })]),
    ...Object.values(en.robot.name).map((robot) => fill(say.robot, { robot })),
  ];
  const lines = texts.flatMap((text) => sentences(text).map(speakable)).filter(Boolean);
  return [...new Set(lines)];
}
