import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { getLang, setLang } from '../i18n/index.ts';
import { GOAL_STALL_MS, goalAgePill, panelChipText } from './MasterPanel.tsx';

const before = getLang();
afterEach(() => setLang(before, false));

const MIN = 60_000;
const HOUR = 60 * MIN;
const DAY = 24 * HOUR;

describe('dev3-56: Master panel chat tab', () => {
  it('the goal time pill uses one readable unit (min → h → d), KO / EN', () => {
    const now = 10 * DAY;
    const running = (age: number) => [{ status: 'running' as const, createdAt: now - age, startedAt: now - age }];
    setLang('ko', false);
    expect(goalAgePill(running(12 * MIN), now)).toBe('12분째');
    expect(goalAgePill(running(5 * HOUR + 20 * MIN), now)).toBe('5시간째');
    expect(goalAgePill(running(4277 * MIN), now)).toBe('2일째');
    setLang('en', false);
    expect(goalAgePill(running(12 * MIN), now)).toBe('12 min in');
    expect(goalAgePill(running(4277 * MIN), now)).toBe('2d in');
  });

  it('a goal where nothing moved for a long time says so; a finished goal has no time pill', () => {
    const now = 10 * DAY;
    const stale = [
      { status: 'queued' as const, createdAt: now - 3 * DAY },
      { status: 'done' as const, createdAt: now - 3 * DAY, startedAt: now - 3 * DAY, endedAt: now - 3 * DAY + HOUR },
    ];
    setLang('ko', false);
    expect(goalAgePill(stale, now)).toBe('2일째 진행 없음');
    setLang('en', false);
    expect(goalAgePill(stale, now)).toBe('No progress for 2d');
    // recent movement (under the stall limit) still counts from the start
    expect(goalAgePill([{ status: 'queued', createdAt: now - 3 * DAY, endedAt: now - GOAL_STALL_MS + MIN }], now)).toBe('3d in');
    expect(goalAgePill([{ status: 'done', createdAt: now - DAY }], now)).toBeUndefined();
    expect(goalAgePill([{ status: 'queued' }], now)).toBeUndefined();
  });

  it('the header chip speaks the UI language (no raw "sleeping" on a Korean screen)', () => {
    setLang('ko', false);
    expect(panelChipText('sleeping')).toBe('쉬는 중');
    expect(panelChipText('planning')).not.toMatch(/[a-z]/);
    setLang('en', false);
    expect(panelChipText('sleeping')).toBe('sleeping');
  });

  it('the pills are one-line chips at their own height (the chat pane is a column, not the stretching grid)', () => {
    const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
    const rule = (sel: string) => {
      const m = new RegExp(`(?:^|\\n)${sel.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\{([^}]*)\\}`).exec(css);
      return m?.[1] ?? '';
    };
    expect(rule('.mp-chat')).toMatch(/display:\s*flex/);
    expect(rule('.mp-chat')).toMatch(/flex-direction:\s*column/);
    expect(rule('.mp-pills')).toMatch(/flex:\s*none/);
    expect(rule('.mp-pills')).toMatch(/align-items:\s*center/);
    expect(rule('.mp-pill')).toMatch(/white-space:\s*nowrap/);
    expect(rule('.mp-pill.ez-ell')).toMatch(/text-overflow:\s*ellipsis/);
    expect(rule('.mp-pill.ez-ell')).toMatch(/min-width:\s*0/);
  });

  it('the notes (goal done, team reconnected) keep clear of an open side panel, and its text has no dash (KO / EN)', async () => {
    const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
    const stack = /\n\.takeover-notice-stack \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(stack).toMatch(/right:\s*calc\(16px \+ var\(--panel-inset/);
    expect(stack).toMatch(/width:\s*min\(420px, calc\(100vw - 32px - var\(--panel-inset/);
    expect(css).toMatch(/body:has\(\.side\.resizable\[data-state='open'\]\) :is\(\.goal-done-stack, \.reconnect-stack\) \{\s*display: none/);
    const { ko } = await import('../i18n/ko.ts');
    const { en } = await import('../i18n/en.ts');
    for (const k of ['gd.done', 'gd.waiting', 'mp.pillFor', 'mp.pillStalled', 'mc.emptyGoal'] as const) {
      expect(ko[k]).not.toContain('—');
      expect(en[k]).not.toContain('—');
    }
  });
});
