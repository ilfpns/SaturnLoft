import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { interpolate } from '@oma/shared';
import { DEFAULT_ROLE_SET, TEAM_PRESETS, WIZARD_STEPS, parseBudget, permSummary, presetPreview } from './harness.ts';
import { harnessChip, HerdrBannerView, herdrAttentionKey, HerdrRequirement, herdrState, HERDR_URL } from './components/HerdrStatus.tsx';
import { EmptyCard, HARNESS_README_URL } from './components/EmptyState.tsx';
import { en, enSrv } from './i18n/en.ts';
import { ko, koSrv } from './i18n/ko.ts';
import { getLang, setLang, t } from './i18n/index.ts';

describe('harness onboarding helpers', () => {
  it('parseBudget', () => {
    expect(parseBudget('')).toBeNull();
    expect(parseBudget('  ')).toBeNull();
    expect(parseBudget('12.5')).toBe(12.5);
    expect(parseBudget('$3')).toBe(3);
    expect(parseBudget('0')).toBeUndefined();
    expect(parseBudget('abc')).toBeUndefined();
  });

  it('presetPreview uses user language for master, worker language for the rest', () => {
    expect(presetPreview({ user: 'ko', worker: 'en' }).map((r) => `${r.name}:${r.lang}`)).toEqual(['master:ko', 'dev:en', 'git:en']);
  });

  it('plan-16 Q1: the recommended (first, default) team is the solo developer (master + dev)', () => {
    expect(DEFAULT_ROLE_SET).toBe('small');
    expect(TEAM_PRESETS.map((p) => p.id)).toEqual(['small', 'preset', 'empty']);
    expect(presetPreview({ user: 'ko', worker: 'en' }, DEFAULT_ROLE_SET).map((r) => r.name)).toEqual(['master', 'dev']);
  });

  it('permSummary', () => {
    expect(permSummary({ write: true, git: 'none' })).toBe('쓰기 · git 없음');
    expect(permSummary({ write: true, git: 'write', paths: ['src/**'] })).toBe('고치기(src/**) · git 쓰기');
    expect(permSummary({ write: false, git: 'read' })).toBe('읽기 전용 · git 읽기');
  });
});

describe('harness onboarding without herdr / no-harness graph (qa-3 P1-4, P1-6)', () => {
  it('wizard starts with step 0 "About" (3 steps, brief-10)', () => {
    expect(WIZARD_STEPS.length).toBe(3);
    expect(WIZARD_STEPS[0]).toBe(t('hx.wStepAbout'));
  });

  it('herdr requirement row: icon and text change with the state, install + check again only when missing', () => {
    const before = getLang();
    try {
      for (const lang of ['en', 'ko'] as const) {
        setLang(lang, false);
        const cat = lang === 'en' ? en : ko;
        const found = renderToStaticMarkup(createElement(HerdrRequirement, { check: { installed: true, connected: true }, busy: false, onRecheck: () => {} }));
        expect(found).toContain('✓');
        expect(found).toContain(cat['hx.herdrFound']);
        expect(found).not.toContain(HERDR_URL);
        const missing = renderToStaticMarkup(createElement(HerdrRequirement, { check: { installed: false, connected: false }, busy: false, onRecheck: () => {} }));
        expect(missing).toContain('!');
        expect(missing).toContain(cat['hx.herdrMissing'].replace(/'/g, '&#x27;'));
        expect(missing).toContain(`href="${HERDR_URL}"`);
        expect(missing).toContain(cat['hd.recheck']);
        // installed after the server started: say a restart is needed
        const later = renderToStaticMarkup(createElement(HerdrRequirement, { check: { installed: true, connected: false }, busy: false, onRecheck: () => {} }));
        expect(later).toContain(cat['hd.restart'].replace(/'/g, '&#x27;'));
      }
    } finally {
      setLang(before, false);
    }
  });

  it('herdr banner: one consistent state, Install only when missing, hidden once running (qa-4 N-7)', () => {
    expect(herdrState(undefined)).toBe('unknown');
    expect(herdrState({ installed: false, connected: false })).toBe('missing');
    expect(herdrState({ installed: true, connected: false })).toBe('restart');
    expect(herdrState({ installed: true, connected: true })).toBe('running');
    expect(herdrAttentionKey(undefined)).toBe('ta.herdrMissing');
    expect(herdrAttentionKey({ installed: false, connected: false })).toBe('ta.herdrMissing');
    expect(herdrAttentionKey({ installed: true, connected: false })).toBe('ta.herdrWaiting');
    const before = getLang();
    try {
      for (const lang of ['en', 'ko'] as const) {
        setLang(lang, false);
        const cat = lang === 'en' ? en : ko;
        const esc = (v: string) => v.replace(/'/g, '&#x27;');
        const view = (check: Parameters<typeof herdrState>[0], rechecked = false) =>
          renderToStaticMarkup(createElement(HerdrBannerView, { check, busy: false, rechecked, onRecheck: () => {} }));
        const missing = view({ installed: false, connected: false });
        expect(missing).toContain(esc(cat['tg.herdrNotInstalled']));
        expect(missing).toContain(`href="${HERDR_URL}"`);
        expect(missing).toContain(cat['hd.recheck']);
        expect(missing).not.toContain(esc(cat['hd.stillMissing']));
        expect(view({ installed: false, connected: false }, true)).toContain(esc(cat['hd.stillMissing']));
        // found after "Check again": restart copy only — no "isn't running", no Install, no "still missing"
        const restart = view({ installed: true, connected: false }, true);
        expect(restart).toContain(esc(cat['tg.herdrRestart']));
        expect(restart).not.toContain(HERDR_URL);
        expect(restart).not.toContain(esc(cat['tg.herdrNotInstalled']));
        expect(restart).not.toContain(esc(cat['hd.stillMissing']));
        expect(restart).toContain(cat['hd.recheck']);
        // not checked yet: neutral copy, no Install
        const unknown = view(undefined);
        expect(unknown).toContain(esc(cat['tg.herdrMissing']));
        expect(unknown).not.toContain(HERDR_URL);
        expect(view({ installed: true, connected: true })).toBe('');
      }
    } finally {
      setLang(before, false);
    }
  });

  it('no-harness card: title, primary action, README link and the PUT /api/tasks note', () => {
    const html = renderToStaticMarkup(
      createElement(EmptyCard, { title: en['tg.noneTitle'], body: en['tg.noneBody'], action: { label: en['tg.setupHarness'], onClick: () => {} }, link: { label: en['tg.noneWhat'], href: HARNESS_README_URL }, note: 'note' }),
    );
    expect(html).toContain(en['tg.noneTitle']);
    expect(html).toContain(en['tg.setupHarness']);
    expect(html).toContain(`href="${HARNESS_README_URL}"`);
    expect(html).toContain('empty-card-note');
  });

  it('planner ids never reach the UI copy: no "noop", no {planner}/{harness} params', () => {
    for (const cat of [en, ko, enSrv, koSrv] as Record<string, string>[]) {
      for (const [k, v] of Object.entries(cat)) {
        expect(/noop/i.test(v), k).toBe(false);
        expect(/\{(planner|harness)\}/.test(v), k).toBe(false);
      }
    }
    expect(en['tg.splitOne']).toBe('Split into 1 task');
    expect(interpolate(en['tg.split'], { n: 3 })).toBe('Split into 3 tasks');
  });
});

describe('qa-24 N4: Tasks header chip', () => {
  it('never "running" while a herdr banner says tasks cannot go out', () => {
    expect(harnessChip(false, false, { installed: true, connected: true, started: true })).toBe('running');
    expect(harnessChip(false, false, { installed: true, connected: false, started: true, down: 'not-running' })).toBe('noHerdr');
    expect(harnessChip(false, true, undefined)).toBe('noHerdr');
    expect(harnessChip(true, true, undefined)).toBe('paused');
    expect(harnessChip(false, false, undefined)).toBe('running');
  });
});
