import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import type { HarnessRuntimeState, Task } from '@oma/shared';
import { firstJob } from './universe/GettingStarted.tsx';
import { firstRunSteps } from './components/FirstRun.tsx';
import { getLang, setLang, t } from './i18n/index.ts';
import { en } from './i18n/en.ts';
import { ko } from './i18n/ko.ts';

const withLang = <R,>(lang: 'en' | 'ko', fn: () => R): R => {
  const before = getLang();
  setLang(lang, false);
  try {
    return fn();
  } finally {
    setLang(before, false);
  }
};
const css = readFileSync(new URL('./styles.css', import.meta.url), 'utf8');

describe('dev3-59 qa-40 minor / cosmetic batch', () => {
  it('m5: the Master chat follows the panel scroller (the list itself never scrolls), opening at the newest line', () => {
    const src = readFileSync(new URL('./universe/MasterChat.tsx', import.meta.url), 'utf8');
    expect(src).toContain("el?.closest<HTMLElement>('.panel-scroll')");
    expect(src).toMatch(/new ResizeObserver\(toEnd\)/);
    expect(src).not.toMatch(/el\.scrollTop = el\.scrollHeight/);
  });

  it('c4: the sticky chat input reaches into the panel padding, so its help line never sits on the edge', () => {
    const body = /\n\.mc-foot \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(body).toMatch(/position:\s*sticky/);
    expect(body).toMatch(/margin:\s*4px -4px -14px/);
    expect(body).toMatch(/padding:\s*8px 4px 16px/);
  });

  it('m7: held work (a team not OK\'d yet) is not "handed off"; it says so and points to the approve step', () => {
    const rt = (over: Partial<HarnessRuntimeState> = {}) => ({ state: 'running', ...over }) as HarnessRuntimeState;
    const task = { id: 't', title: 't', deps: [], status: 'pending', office: 'o1' } as Task;
    expect(firstJob([], {}, 'o1')).toBe('none');
    expect(firstJob([task], { o1: rt({ teamApproval: true } as Partial<HarnessRuntimeState>) }, 'o1')).toBe('held');
    expect(firstJob([task], { o1: rt() }, 'o1')).toBe('sent');
    expect(firstJob([task], { o1: rt() }, 'o2')).toBe('none');
    expect(firstRunSteps({ agents: {}, runtimes: { o1: rt({ teamApproval: true } as Partial<HarnessRuntimeState>) }, tasks: [task] }, 'o1').assigned).toBe(false);
    expect(ko['gs.s3held']).toContain('[맡기기]');
    expect(en['gs.s3held']).toContain('[Hand it over]');
    const src = readFileSync(new URL('./universe/GettingStarted.tsx', import.meta.url), 'utf8');
    expect(src).toContain("t('gs.s1done', { n: agentsHere || agents })");
  });

  it('c5: the merge tag says "waiting" once (the chip 승인 대기, then only the count)', () => {
    expect(withLang('ko', () => t('u.gateCountN', { n: 1 }))).toBe('1개');
    const model = readFileSync(new URL('./universe/model.ts', import.meta.url), 'utf8');
    expect(model).toContain("t('u.gateCountN', { n: input.gatesPending })");
  });

  it('c1: "한 명 더" before the OK reads a 200 question (no 403 in the console)', () => {
    const src = readFileSync(new URL('./universe/RoleScale.tsx', import.meta.url), 'utf8');
    expect(src).toMatch(/if \('ask' in out\)/);
  });

  it('c2: EN copy on the swept screens has no dash joins and no "Harness"', () => {
    const areas = /^(mc|ev|tb|tgp|ts|cx2|ez|gs|u|tg|tk|att|hatt|rp2|chat|inbox|master|fail|pane)\./;
    const dashed = Object.entries(en as Record<string, string>).filter(([k, v]) => areas.test(k) && /—| - /.test(v));
    expect(dashed).toEqual([]);
    for (const k of ['rp.harness', 'tb.harnessMenu', 'tb.harnessRunning', 'tb.harnessNoHerdr', 'tb.harnessPaused'] as const) expect(en[k], k).not.toMatch(/Harness/);
    expect(en['tgp.nextMerge']).toBe('Next: merge (your approval)');
    expect(en['tb.more']).toBe('Details (changed files · logs · agent screen)');
  });
});
