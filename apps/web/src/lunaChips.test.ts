import { describe, expect, it } from 'vitest';
import { TOOL_NAMES } from '../../copilot-worker/src/relay';
import en from './i18n/en.json';
import { chipsFor, type OnScreen, surfaceIntent } from './lunaChips';
import type { MoonView } from './store';

const VIEWS: MoonView[] = ['solar', 'earth', 'mars', 'globe', 'pole', 'site'];
const at = (o: Partial<OnScreen>): OnScreen => ({ view: 'solar', landed: false, canLand: true, ...o });
const ABOUT_A_SITE = ['passes', 'sunset', 'sunsetHere', 'steep', 'tripod', 'sure'];

describe('chipsFor', () => {
  it('asks about "this site" only where there is one', () => {
    for (const view of ['solar', 'earth', 'mars', 'globe'] as const)
      for (const a of chipsFor(at({ view })).asks) expect(ABOUT_A_SITE).not.toContain(a.id);
    expect(chipsFor(at({ view: 'pole' })).asks.map((a) => a.id)).toContain('passes');
  });

  it('always offers the way back to the solar system, except when already there', () => {
    const ids = (o: Partial<OnScreen>) => chipsFor(at(o)).actions.map((a) => a.id);
    for (const view of VIEWS) expect(ids({ view }).includes('solar')).toBe(view !== 'solar');
    expect(ids({ view: 'pole', landed: true })).toEqual(expect.arrayContaining(['solar', 'lightOn', 'lightOff']));
  });

  it('offers Land Here only where the terrain reaches, and names the planet or mission on screen', () => {
    expect(chipsFor(at({ view: 'pole', canLand: false })).actions.map((a) => a.id)).not.toContain('land');
    expect(chipsFor(at({ planet: 'Saturn' })).asks[0]).toEqual({ id: 'aboutPlanet', values: { name: 'Saturn' } });
    const mars = chipsFor(at({ view: 'site', mission: { name: 'Curiosity', body: 'Mars' } }));
    expect(mars.asks[0].values).toEqual({ name: 'Curiosity' });
    expect(mars.actions[0].id).toBe('mars');
  });

  it('uses only real tools, and has words for every button', () => {
    for (const view of VIEWS)
      for (const landed of [true, false])
        for (const planet of [undefined, 'Saturn']) {
          const c = chipsFor(at({ view, landed, planet, mission: { name: 'X', body: 'Moon' } }));
          for (const a of c.actions) {
            expect(TOOL_NAMES).toContain(a.call.name);
            expect(en.copilot.chips.act).toHaveProperty(a.id);
          }
          for (const q of c.asks) expect(en.copilot.chips.ask).toHaveProperty(q.id);
        }
  });
});

describe('surfaceIntent', () => {
  it('reads a plain command for the surface view', () => {
    expect(surfaceIntent('Turn on the light')).toBe('light_on');
    expect(surfaceIntent('can you turn the lights off please')).toBe('light_off');
    expect(surfaceIntent('switch to third person')).toBe('third_person');
    expect(surfaceIntent('Replay the landing')).toBe('replay_descent');
  });

  it('leaves questions about light alone', () => {
    for (const q of [
      'How long does light take to reach Mars?',
      'How many light years away is it?',
      'Find me a landing site',
      'Is there sunlight here?',
    ])
      expect(surfaceIntent(q)).toBeNull();
  });
});
