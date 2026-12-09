import type { ToolCall } from './copilotAi';
import type { MoonView } from './store';

/** What the visitor is looking at, as far as Luna's suggestions care. */
export interface OnScreen {
  view: MoonView;
  /** Standing on the surface in Land Here, over whatever view is behind it. */
  landed: boolean;
  /** The lander whose card is open, if any: its name and planet. */
  mission?: { name: string; body: string };
  /** The planet whose card is open in the solar system, by name. */
  planet?: string;
  /** Whether Land Here's terrain reaches the selected spot. */
  canLand: boolean;
}

/** A button that does something at once, with one of Luna's own tools and no AI. */
export interface ActionChip {
  id: string;
  call: Pick<ToolCall, 'name' | 'arguments'>;
}
/** A question the visitor can tap; `values` fill its text. */
export interface AskChip {
  id: string;
  values?: Record<string, string>;
}

const go = (target: string): ActionChip => ({ id: target, call: { name: 'fly_to', arguments: { target } } });
const surface = (id: string, action: string): ActionChip => ({
  id,
  call: { name: 'surface_control', arguments: { action } },
});

const SOLAR = go('solar');
const MOON = go('moon');
const POLE = go('pole');
const MARS = go('mars');
const EARTH = go('earth');
const JOURNEY: ActionChip = { id: 'journey', call: { name: 'simulate_journey', arguments: {} } };
const LAND: ActionChip = { id: 'land', call: { name: 'land_here', arguments: {} } };

/**
 * Luna's buttons and suggested questions for what is on screen: nothing about "this site" where no site is, and
 * always a way back to the solar system.
 */
export function chipsFor(s: OnScreen): { actions: ActionChip[]; asks: AskChip[] } {
  if (s.landed)
    return {
      actions: [
        surface('lightOn', 'light_on'),
        surface('lightOff', 'light_off'),
        SOLAR,
        surface('thirdPerson', 'third_person'),
        surface('firstPerson', 'first_person'),
        surface('replay', 'replay_descent'),
      ],
      asks: [{ id: 'sunsetHere' }, { id: 'steep' }, { id: 'passes' }],
    };
  switch (s.view) {
    case 'solar':
      return {
        actions: [MOON, POLE, MARS, EARTH],
        asks: s.planet
          ? [{ id: 'aboutPlanet', values: { name: s.planet } }, { id: 'tour' }, { id: 'findSite' }]
          : [{ id: 'tour' }, { id: 'howFarMars' }, { id: 'aboutSaturn' }, { id: 'findSite' }],
      };
    case 'earth':
      return { actions: [SOLAR, MOON, MARS], asks: [{ id: 'howFarMoon' }, { id: 'aboutEarth' }, { id: 'findSite' }] };
    case 'mars':
      return { actions: [SOLAR, EARTH, MOON], asks: [{ id: 'coldMars' }, { id: 'howFarMars' }, { id: 'curiosity' }] };
    case 'globe':
      return { actions: [SOLAR, POLE, EARTH], asks: [{ id: 'findSite' }, { id: 'apollo11' }, { id: 'howFarMoon' }] };
    case 'site':
      return {
        actions: [s.mission?.body === 'Mars' ? MARS : MOON, SOLAR],
        asks: [
          ...(s.mission ? [{ id: 'aboutMission', values: { name: s.mission.name } }] : []),
          s.mission?.body === 'Mars' ? { id: 'coldMars' } : { id: 'findSite' },
        ],
      };
    case 'pole':
      return {
        actions: [
          SOLAR,
          ...(s.canLand ? [LAND] : []),
          JOURNEY,
          { id: 'sunMap', call: { name: 'show_layer', arguments: { layer: 'sun' } } },
          { id: 'shadowMap', call: { name: 'show_layer', arguments: { layer: 'shadow' } } },
        ],
        asks: [{ id: 'passes' }, { id: 'findSite' }, { id: 'sunset' }, { id: 'tripod' }, { id: 'sure' }],
      };
  }
}

/** "Turn on the light", "third person", "replay the descent": done at once on the surface, without the AI. */
export function surfaceIntent(message: string): string | null {
  const s = ` ${message
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim()} `;
  const words = s.trim().split(' ').length;
  if (/ (lights?|lamp|flashlight|torch|headlamp) /.test(s) && words <= 9 && !/ (years?|how|map) /.test(s)) {
    if (/ off /.test(s)) return 'light_off';
    if (/ (on|turn|switch|use|need|bring|give) /.test(s) || words <= 2) return 'light_on';
  }
  if (/ third person /.test(s)) return 'third_person';
  if (/ first person /.test(s)) return 'first_person';
  if (/ (replay|again) /.test(s) && / (descent|landing) /.test(s)) return 'replay_descent';
  if (/ skip /.test(s) && / (descent|landing) /.test(s)) return 'skip_descent';
  if (/ (back to|reset|return to) /.test(s) && / (touchdown|landing point|position) /.test(s)) return 'reset_position';
  return null;
}
