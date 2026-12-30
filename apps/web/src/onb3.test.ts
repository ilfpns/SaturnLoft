import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { GitInitPreview } from '@oma/shared';
import { phaseFor, refusalText, GitInitOffer } from './components/GitInit.tsx';
import { teamLabels } from './harness.ts';
import { teamOn } from './universe/GettingStarted.tsx';
import { getLang, setLang } from './i18n/index.ts';
import { en } from './i18n/en.ts';
import { ko } from './i18n/ko.ts';

let before = getLang();
beforeEach(() => {
  before = getLang();
});
afterEach(() => setLang(before, false));

describe('onb-3 U2: change history card', () => {
  const base: GitInitPreview = { root: '/Users/me/notes', short: '~/notes', files: 12, excluded: [], excludedCount: 0, gitignoreNew: true, author: 'saturnloft', branch: 'main' };
  it('a preview goes to the confirm card, a refusal to its reason', () => {
    expect(phaseFor(base)).toEqual({ s: 'confirm', p: base });
    expect(phaseFor({ ...base, refused: 'broad' }).s).toBe('refused');
  });
  it('every refusal has plain words in KO/EN (no template particles, the top folder in short form)', () => {
    for (const lang of ['en', 'ko'] as const) {
      setLang(lang, false);
      for (const r of ['already', 'inside', 'broad', 'sync', 'big', 'missing', 'noGit', 'gitBroken', 'gitError'] as const) {
        const text = refusalText({ refused: r, repoTop: '~/…/app', files: 50000 });
        expect(text, `${lang} ${r}`).not.toMatch(/\{|이\(가\)|을\(를\)|은\(는\)/);
        expect(text.length).toBeGreaterThan(10);
      }
      expect(refusalText({ refused: 'inside', repoTop: '~/…/app', files: 0 })).toContain('~/…/app');
    }
  });
  it('the offer: one button and the shield line, never the full path', () => {
    setLang('ko', false);
    const offer = renderToStaticMarkup(createElement(GitInitOffer, { officeId: 'o1', info: { root: '/Users/me/notes', notRepo: 'none' } }));
    expect(offer).toContain(ko['gi.make']);
    expect(offer).toContain(ko['gi.shield']);
    expect(offer).toContain('data-tip="git-init"');
    expect(offer).not.toContain('/Users/me/notes');
  });
});

describe('onb-3 U9 / qa-27 B4', () => {
  it('team labels instead of oma-master, oma-dev, oma-git', () => {
    setLang('ko', false);
    expect(teamLabels(['master', 'dev', 'git'])).toBe('리더(Master) · 개발 · Git 담당');
    setLang('en', false);
    expect(teamLabels(['master', 'dev', 'reviewer'])).toBe('Lead (Master) · Developer · reviewer');
  });
  it('Getting started step 2 counts the open project only, never another SaturnLoft’s lock', () => {
    expect(teamOn({ o2: { state: 'running' } }, 'o1')).toBe(false);
    expect(teamOn({ o1: { state: 'locked' } }, 'o1')).toBe(false);
    expect(teamOn({ o1: { state: 'paused' } }, 'o1')).toBe(true);
    expect(teamOn({ o2: { state: 'running' } }, null)).toBe(true);
    expect(teamOn({}, null)).toBe(false);
  });
});

describe('onb-3 copy rules', () => {
  it('gi.* and the new onb-3 strings: no template particles; merge/push jargon left the wizard’s plain screens', () => {
    const keys = (Object.keys(en) as (keyof typeof en)[]).filter((k) => /^gi\./.test(k) || ['hd.installSteps', 'roles.startLead', 'auto.startLead', 'hx.readyNext', 'hx.firstTask'].includes(k));
    expect(keys.length).toBeGreaterThan(35);
    for (const k of keys) {
      expect(ko[k], k).toBeTruthy();
      expect(ko[k], k).not.toMatch(/이\(가\)|을\(를\)|은\(는\)|와\(과\)/);
    }
    for (const k of ['hx.aboutBody', 'hx.teamRecBody', 'hx.teamSmallBody'] as const) expect(ko[k], k).not.toMatch(/merge|push/);
  });
});
