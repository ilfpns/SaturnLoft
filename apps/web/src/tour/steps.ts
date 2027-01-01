import { useStore } from '../store.ts';
import { pickMainAgent } from '../control.ts';
import { agentsInOffice, buildOffices, pickStartOffice } from '../offices.ts';
import type { Key } from '../i18n/index.ts';
import type { StepLike } from './engine.ts';
import type { TargetAlt } from './targets.ts';
import { setTourLength } from './store.ts';

/** the prototype's four pixel glyphs (.herdr/design/tour/proto.html) */
export type Glyph = 'sun' | 'work' | 'wait' | 'ok';

/**
 * One stop of the main tour (onb-4, aligned to the approved prototype in onb-5).
 * `targets` are tried in order. No target → a centered bubble with `missing`. In an app with no agents, steps marked
 * `skipIfMissing` are dropped and `empty` (when given) replaces the title and body.
 */
export interface TourStep extends StepLike {
  title: Key;
  body: Key;
  missing: Key;
  empty?: { title: Key; body: Key };
  /** phone (≤ 720 px, decided once per run): a body for the phone layout (qa-29 C1: "menu", not "sidebar") */
  phoneBody?: Key;
  /** phone: the `missing` text for the phone layout (dev3-58, app-1 R10: the hand-off button is a "+" there) */
  phoneMissing?: Key;
  /** dropped on a phone: its target isn't shown there (qa-29 N8: the status chips) */
  phoneSkip?: boolean;
  /** a richer body that is only true when `has` is on screen (e.g. the panel's "Talk to Master" button, dev3-46) */
  when?: { has: string; body: Key };
  glyph: Glyph;
  targets: TargetAlt[];
  /** which screen the step lives on (a change waits a 260 ms beat before the spotlight moves) */
  screen: 'universe' | 'tasks' | 'any';
  /** move the app to where the target is (open / close the panel, switch screens). Runs before the target is looked up */
  prepare?: () => void;
}

/** the project to show: the open one, else the busiest one */
function currentOffice(): string | null {
  const s = useStore.getState();
  if (s.officeId) return s.officeId;
  return pickStartOffice(buildOffices(s.agents, Date.now(), s.mainPinned, s.projects), s.lastOfficeId) ?? null;
}

/** Universe, project level, no panel open */
export function toSystem() {
  const s = useStore.getState();
  const id = currentOffice();
  if (id) {
    if (s.view !== 'office' || s.officeId !== id) s.enterOffice(id);
  } else if (s.view !== 'office' && s.view !== 'lobby') s.setView('office');
  if (useStore.getState().selectedAgentId) useStore.getState().select(null);
  if (useStore.getState().repoOpen) useStore.getState().setRepoOpen(false);
}

/** a planet (not the Master sun) to open, for the panel stop */
function firstPlanet(): string | null {
  const s = useStore.getState();
  const id = currentOffice();
  if (!id) return null;
  const here = agentsInOffice(s.agents, id);
  const main = pickMainAgent(here, s.mainPinned);
  return Object.keys(here).find((a) => a !== main && here[a]!.status !== 'offline') ?? main ?? null;
}

const narrow = () => typeof window !== 'undefined' && window.innerWidth <= 720;

export const TOUR_STEPS: TourStep[] = [
  {
    id: 'sun',
    title: 'tour.sun.title',
    body: 'tour.sun.body',
    missing: 'tour.sun.emptyBody',
    empty: { title: 'tour.sun.emptyTitle', body: 'tour.sun.emptyBody' },
    glyph: 'sun',
    screen: 'universe',
    // empty app: the empty-state card (its "install Claude Code" action), else the sun
    targets: [{ find: '@sun', pad: 4 }, { find: '[data-tour~="u-empty"]', pad: 4 }],
    prepare: toSystem,
  },
  {
    id: 'chips',
    title: 'tour.chips.title',
    body: 'tour.chips.body',
    missing: 'tour.chips.body',
    glyph: 'work',
    screen: 'universe',
    // a phone header has no status chips (qa-29 N8): the stop is dropped there
    phoneSkip: true,
    // each chip its own pill (design update), not one box around the row
    targets: [{ find: '[data-tour~="status-chips"]', parts: '.hx-chip', pad: 3 }],
    prepare: toSystem,
  },
  {
    id: 'planet',
    title: 'tour.planet.title',
    body: 'tour.planet.body',
    missing: 'tour.planet.body',
    glyph: 'work',
    screen: 'universe',
    skipIfMissing: true,
    // the planet as a circle and its name tag as its own rounded rect; the arrow points at the planet
    targets: [{ find: '@planet', pad: 4 }],
    prepare: toSystem,
  },
  {
    id: 'panel',
    title: 'tour.panel.title',
    body: 'tour.panel.body',
    missing: 'tour.panel.body',
    // the prototype's "Master에게 말하기" line, when the panel has that button (universe, laptop; not the classic view)
    when: { has: 'aside.side .ez-talk-btn', body: 'tour.panel.talk' },
    glyph: 'work',
    screen: 'universe',
    skipIfMissing: true,
    // the panel, with its "Talk to Master" button first: the arrow points at what the copy names, and a phone sheet
    // docks to the other edge instead of covering it (qa-29 N8)
    targets: [{ find: 'aside.side', pad: 0, first: { sel: '.ez-talk-btn', pad: 3 } }],
    prepare: () => {
      toSystem();
      const id = firstPlanet();
      if (id) useStore.getState().select(id);
    },
  },
  {
    id: 'handoff',
    title: 'tour.handoff.title',
    body: 'tour.handoff.body',
    missing: 'tour.handoff.later',
    // dev-88 B8: an empty app has no project to hand work to yet, so the stop says when the button comes
    empty: { title: 'tour.handoff.title', body: 'tour.handoff.later' },
    // a phone header shows the hand-off action as an icon-only "+" (app-1 R10): the copy names that
    phoneBody: 'tour.handoff.phone',
    phoneMissing: 'tour.handoff.phoneLater',
    glyph: 'sun',
    screen: 'universe',
    targets: [{ find: '[data-tour~="handoff"]', pad: 4 }],
    prepare: toSystem,
  },
  {
    id: 'tasks',
    title: 'tour.tasks.title',
    body: 'tour.tasks.body',
    missing: 'tour.tasks.body',
    glyph: 'ok',
    screen: 'tasks',
    skipIfMissing: true,
    // a waiting merge card when there is one (prototype), else the board
    targets: [{ find: '[data-tip~="merge"]', pad: 4 }, { find: '[data-tour~="tasks"]', pad: 4 }],
    prepare: () => {
      const id = currentOffice();
      if (id) useStore.getState().openTask(id);
    },
  },
  {
    id: 'waiting',
    title: 'tour.waiting.title',
    // dev-88 B8: "the yellow number" only when a number is there; otherwise where it will show
    body: 'tour.waiting.none',
    when: { has: '[data-tour~="waiting-badge"]', body: 'tour.waiting.body' },
    missing: 'tour.waiting.none',
    glyph: 'wait',
    screen: 'any',
    // the yellow count (a pill) when something waits, else the menu item; a phone has no rail → the Waiting sheet
    targets: [{ find: '[data-tour~="waiting-badge"]', pad: 3 }, { find: '[data-tour~="waiting"]', pad: 4 }],
    prepare: () => {
      if (narrow()) toSystem();
    },
  },
  {
    id: 'help',
    title: 'tour.help.title',
    body: 'tour.help.body',
    missing: 'tour.help.body',
    phoneBody: 'tour.help.phone',
    glyph: 'sun',
    screen: 'any',
    targets: [{ find: '[data-tour~="help"]', pad: 4 }, { find: '.head-more .ez-menu-btn', pad: 4 }],
  },
];

/** the stops for this app: an app with no agents drops the stops that need one (prototype "empty app"); a phone drops
 *  the stops whose target it doesn't show (qa-29 N8) */
export function tourSteps(empty: boolean, phone = false): TourStep[] {
  return TOUR_STEPS.filter((s) => !(empty && s.skipIfMissing) && !(phone && s.phoneSkip));
}

setTourLength(TOUR_STEPS.length);
