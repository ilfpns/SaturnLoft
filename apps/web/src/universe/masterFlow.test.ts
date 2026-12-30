import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import { useStore } from '../store.ts';
import { getLang, setLang } from '../i18n/index.ts';
import { isProgressMessage, upsertEvent, type ProgressEvent } from './masterFlow.ts';
import { cardKind, dotOf, EventCard, eventText } from './MasterCards.tsx';
import { timeline } from './MasterChat.tsx';

const ev = (id: string, kind: ProgressEvent['kind'], firstAt: number, data: Record<string, unknown> = {}, extra: Partial<ProgressEvent> = {}): ProgressEvent => ({ id, kind, at: firstAt, firstAt, data, ...extra });
const before = getLang();
afterEach(() => setLang(before, false));

describe('NS1a progress lines', () => {
  it('same id updates the line in place; order is firstAt; ws messages land in the store', () => {
    let list = upsertEvent([], ev('task:t1', 'task.working', 20, { title: 'Build' }));
    list = upsertEvent(list, ev('goal:g1', 'goal.created', 10, { goal: 'Coupons' }));
    list = upsertEvent(list, { ...ev('task:t1', 'task.done', 20, { title: 'Build' }), at: 30 });
    expect(list.map((e) => `${e.id}:${e.kind}`)).toEqual(['goal:g1:goal.created', 'task:t1:task.done']);
    expect(isProgressMessage({ type: 'progress', officeId: 'o1', event: ev('x', 'held', 1) })).toBe(true);
    expect(isProgressMessage({ type: 'progress', officeId: 'o1' })).toBe(false);
    useStore.setState({ progress: {} });
    useStore.getState().apply({ type: 'progress', officeId: 'o1', event: ev('task:t1', 'task.working', 5, { title: 'A' }) } as never);
    useStore.getState().apply({ type: 'progress', officeId: 'o1', event: { ...ev('task:t1', 'task.done', 5, { title: 'A' }), at: 9 } } as never);
    expect(useStore.getState().progress.o1!.map((e) => e.kind)).toEqual(['task.done']);
  });
  it('line text (EN / KO), dots by state — not colour alone', () => {
    setLang('en', false);
    expect(eventText(ev('p', 'plan.ready', 1, { tasks: 3 }))).toBe('Split into 3 tasks');
    expect(eventText(ev('t', 'task.working', 1, { title: 'Checkout' }, { agent: 'app-dev' }))).toBe('app-dev is working on it — Checkout');
    expect(eventText(ev('h', 'held', 1, { reason: { code: 'chat.leadWaiting' } }))).toContain('Paused — Master is waiting');
    setLang('ko', false);
    expect(eventText(ev('m', 'merge.waiting', 1))).toBe('내 승인을 기다려요');
    expect(eventText(ev('t', 'test.failed', 1, { title: '로그인', tried: 2 })).replace(/\u00a0/g, ' ')).toBe('테스트 실패 — 2번 해 봤어요 · 로그인');
    expect(dotOf(ev('x', 'task.working', 1))).toBe('now');
    expect(dotOf(ev('x', 'task.failed', 1))).toBe('fail');
    expect(dotOf(ev('x', 'merge.waiting', 1))).toBe('wait');
    expect(dotOf(ev('x', 'task.done', 1))).toBe('done');
  });
  it('cards: proposal · merge waiting · merge done · permission (only while waiting); the rest are lines', () => {
    expect(cardKind(ev('a', 'chat.proposal', 1))).toBe('proposal');
    expect(cardKind(ev('b', 'merge.waiting', 1))).toBe('merge');
    expect(cardKind(ev('c', 'merge.done', 1))).toBe('merge-done');
    expect(cardKind(ev('d', 'pane.waitingPermission', 1, { state: 'waiting' }))).toBe('permission');
    expect(cardKind(ev('e', 'pane.waitingPermission', 1, { state: 'answered' }))).toBeUndefined();
    expect(cardKind(ev('f', 'task.done', 1))).toBeUndefined();
  });
  it('chat entries and events interleave by time', () => {
    const items = timeline(
      [
        { id: 'u1', at: 10, from: 'user', mode: 'chat', text: 'add coupons?', state: 'sent', sentAt: 10 },
        { id: 'm1', at: 30, from: 'master', text: 'Sure.', replyTo: 'u1' },
      ],
      [ev('proposal:p1', 'chat.proposal', 40, { proposalId: 'app-master:1', goal: 'Coupons', criteria: [], roles: [], state: 'open' }), ev('goal:g', 'goal.created', 20, { goal: 'x' })],
      50,
    );
    expect(items.map((i) => i.kind)).toEqual(['mine', 'progress', 'reply', 'card']);
  });
});

describe('NS1a cards render plain text with the right buttons', () => {
  const html = (e: ProgressEvent) => renderToStaticMarkup(createElement(EventCard, { kind: cardKind(e)!, officeId: 'o1', e, now: 100 }));
  it('open proposal: goal, criteria, Make the goal / Just chat; decided folds to one line', () => {
    setLang('en', false);
    const open = html(ev('proposal:3', 'chat.proposal', 1, { proposalId: 'app-master:3', goal: 'Onboarding <page>', criteria: ['shows 3 steps'], roles: [], deferredRoles: ['onboarding'], state: 'open' }));
    expect(open).toContain('Make this a goal?');
    expect(open).toContain('Onboarding &lt;page&gt;');
    expect(open).toContain('shows 3 steps');
    expect(open).toContain('Make the goal');
    expect(open).toContain('Just chat');
    expect(open).toContain('later step');
    const done = html(ev('proposal:3', 'chat.proposal', 1, { proposalId: 'app-master:3', goal: 'Onboarding', criteria: [], roles: [], state: 'accepted' }));
    expect(done).toContain('mc-card folded');
    expect(done).toContain('Made it a goal — Onboarding');
  });
  it('permission: command in a mono box, one-time allow only when allowed (else the refusal), never "always"', () => {
    setLang('ko', false);
    const ok = html(ev('perm:app-dev', 'pane.waitingPermission', 1, { state: 'waiting', agent: 'app-dev', tool: 'Bash', command: 'pnpm test', writes: false, oneTimeAllowed: true, fingerprint: 'f1' }));
    expect(ok).toContain('이 명령을 실행해도 될까요?');
    expect(ok).toContain('<pre class="mc-cmd">pnpm test</pre>');
    expect(ok).toContain('이번 한 번 실행하기');
    expect(ok).toContain('팀 설정에서만');
    const no = html(ev('perm:app-dev', 'pane.waitingPermission', 1, { state: 'waiting', agent: 'app-dev', tool: 'Bash', command: 'rm -rf .git', writes: true, oneTimeAllowed: false, refusal: { code: 'chat.leadWaiting' }, fingerprint: 'f2' }));
    expect(no).not.toContain('이번 한 번 실행하기');
    expect(no).toContain('안 돼요');
    expect(no).toContain('터미널에서 보기');
  });
  it('merge done: summaries tagged agent output, files with + ~ − symbols', () => {
    setLang('en', false);
    const out = html(ev('merge:g1', 'merge.done', 1, { gateId: 'g1', files: [{ path: 'a.ts', status: 'A' }, { path: 'b.ts', status: 'M' }, { path: 'c.ts', status: 'D' }], summaries: [{ taskId: 't1', title: 'Coupons', text: '**Added** <b>coupons</b>' }] }));
    expect(out).toContain('Added to your project');
    expect(out).toContain('agent output');
    expect(out).toContain('**Added** &lt;b&gt;coupons&lt;/b&gt;');
    expect(out).toMatch(/f-A.*\+.*a\.ts/);
    expect(out).toMatch(/f-D.*−.*c\.ts/);
  });
  it('dev3-48: a two-layer summary shows as labelled rows; a goal title carrying criteria shows its first line', () => {
    setLang('en', false);
    const out = html(ev('merge:g2', 'merge.done', 1, { gateId: 'g2', files: [], summaries: [{ taskId: 't1', title: 'Coupons\n\nAcceptance criteria the user confirmed in chat:\n- x', text: 'status: done — added it\nchanged: coupon.ts\nrisks: none\ndetail: none' }] }));
    expect(out).toContain('<dt>Status</dt>');
    expect(out).toContain('<dt>Changed</dt>');
    expect(out).not.toContain('<dt>Details</dt>');
    expect(out).toContain('>Coupons<');
    expect(out).not.toContain('>Acceptance criteria');
    expect(eventText(ev('t', 'task.working', 1, { title: 'Coupons\n\nAcceptance criteria …' }, { agent: 'app-dev' }))).toBe('app-dev is working on it — Coupons');
  });
});
