import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import type { HarnessRuntimeState, HarnessTakeoverStatus } from '@oma/shared';
import { ago, bannerState, secondsLeft } from './takeoverModel.ts';
import { TakeoverBanner } from './Takeover.tsx';
import { en } from '../i18n/en.ts';
import { ko } from '../i18n/ko.ts';
import { getLang, setLang } from '../i18n/index.ts';

const locked = (extra: Partial<HarnessRuntimeState> = {}): HarnessRuntimeState => ({
  officeId: 'o1',
  state: 'locked',
  prefix: 'demo',
  planner: 'noop',
  lockedBy: { harness: 'oh-my-agents', pid: 4242, host: 'mac-b', startedAt: '', instanceId: 'b'.repeat(32) },
  ...extra,
});
const st = (heldBy: Partial<NonNullable<HarnessTakeoverStatus['heldBy']>> = {}): HarnessTakeoverStatus => ({ mine: false, heldBy: { host: 'mac-b', pid: 4242, sameMachine: true, stale: false, lastBeatMs: 3000, ...heldBy } });

describe('takeover banner state (dev-73)', () => {
  it('live holder → held; stale → stale (force); older version → old (U19)', () => {
    expect(bannerState(locked(), st())).toBe('held');
    expect(bannerState(locked(), undefined)).toBe('held');
    expect(bannerState(locked(), st({ stale: true }))).toBe('stale');
    expect(bannerState(locked(), st({ oldVersion: true }))).toBe('old');
  });
  it('request phases win over the holder line', () => {
    const out = (o: NonNullable<NonNullable<HarnessRuntimeState['takeover']>['outgoing']>) => locked({ takeover: { outgoing: o } });
    expect(bannerState(out({ phase: 'waiting', since: 1 }), st())).toBe('waiting');
    expect(bannerState(out({ phase: 'waiting', since: 1, handAt: 9 }), st())).toBe('handing');
    expect(bannerState(out({ phase: 'handing-over', since: 1 }), st())).toBe('handing');
    expect(bannerState(out({ phase: 'rejected', since: 1 }), st())).toBe('rejected');
    expect(bannerState(out({ phase: 'no-answer', since: 1 }), st())).toBe('no-answer');
    // done → running: no banner
    expect(bannerState({ ...locked(), state: 'running', takeover: { outgoing: { phase: 'done', since: 1 } } }, undefined)).toBe('none');
  });
  it('holder side after the hand-over shows "moved"; a running office shows nothing', () => {
    const { lockedBy: _l, ...noHolder } = locked();
    expect(bannerState({ ...noHolder, takeover: { moved: { at: 1, host: 'mac-b' } } }, { mine: false })).toBe('moved');
    expect(bannerState({ ...locked(), takeover: { moved: { at: 1, host: 'mac-b' } } }, st())).toBe('moved');
    expect(bannerState({ ...locked(), takeover: { moved: { at: 1, host: 'mac-b' } } }, st({ stale: true }))).toBe('stale');
    expect(bannerState({ ...locked(), state: 'running' }, undefined)).toBe('none');
  });
  it('countdown and "last signal" wording', () => {
    expect(secondsLeft(10_000, 0)).toBe(10);
    expect(secondsLeft(10_400, 0)).toBe(10);
    expect(secondsLeft(0, 5_000)).toBe(0);
    expect(ago(3_400)).toEqual({ key: 'tk.secAgo', n: 3 });
    expect(ago(5 * 60_000)).toEqual({ key: 'tk.minAgo', n: 5 });
  });
});

describe('takeover banner render (EN/KO)', () => {
  it('shows host, [Take over here] [Leave it]; pid only in the tooltip; no 이(가) particle', () => {
    const before = getLang();
    try {
      for (const [lang, cat] of [['en', en], ['ko', ko]] as const) {
        setLang(lang, false);
        const html = renderToStaticMarkup(createElement(TakeoverBanner, { officeId: 'o1', runtime: locked() }));
        const text = html.replace(/<[^>]+>/g, ' ');
        expect(html).toContain(cat['tk.take']);
        expect(html).toContain(cat['tk.keep']);
        expect(text).toContain('mac-b');
        expect(text).not.toContain('4242');
        expect(html).toMatch(/title="pid 4242[^"]*mac-b"/);
      }
      for (const [k, v] of Object.entries(ko)) if (k.startsWith('tk.')) expect(v.includes('이(가)'), k).toBe(false);
      expect(ko['tk.done']).toBe('이어받았어요. 하던 작업을 이어서 해요');
      expect(ko['tk.rejected']).toBe('그쪽에서 거절했어요');
    } finally {
      setLang(before, false);
    }
  });
});

describe('sec-29 UI (dev-76)', () => {
  it('holder notice: after an incomplete takeover it asks for [Hand over] (no countdown) next to [Reject]', async () => {
    const { IncomingNotice } = await import('./Takeover.tsx');
    const before = getLang();
    try {
      setLang('ko', false);
      const html = renderToStaticMarkup(createElement(IncomingNotice, { name: 'tk1', inc: { host: 'mac-b', handAt: 0, needsConfirm: true }, now: 1000, onAccept: () => undefined, onReject: () => undefined }));
      expect(html).toContain(ko['tk.accept']);
      expect(html).toContain(ko['tk.reject']);
      expect(html).toContain('mac-b의 SaturnLoft가 이 프로젝트의 에이전트 팀을 이어받으려 해요');
      expect(html).not.toContain('초 뒤 넘겨줘요');
      // the normal case keeps the countdown and has no [Hand over]
      const plain = renderToStaticMarkup(createElement(IncomingNotice, { inc: { host: 'mac-b', handAt: 9000 }, now: 1000, onAccept: () => undefined, onReject: () => undefined }));
      expect(plain).toContain('8초 뒤 넘겨줘요');
      expect(plain).not.toContain(ko['tk.accept']);
    } finally {
      setLang(before, false);
    }
  });
  it('requester banner: the holder saw the request and waits for its user → says so', () => {
    const before = getLang();
    try {
      setLang('en', false);
      const html = renderToStaticMarkup(createElement(TakeoverBanner, { officeId: 'o1', runtime: locked({ takeover: { outgoing: { phase: 'waiting', since: 1, awaitingConfirm: true } } }) }));
      expect(html).toContain('someone has to press [Hand over] on its screen');
      expect(en['tk.forceConfirm']).toBe('The other SaturnLoft isn’t responding — take the lock?'.replace('’', "'"));
      expect(ko['tk.forceConfirm']).toBe('다른 SaturnLoft가 응답하지 않아요. 잠금을 가져올까요?');
    } finally {
      setLang(before, false);
    }
  });
});
