import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, describe, expect, it } from 'vitest';
import type { AgentState, ChatView } from '@oma/shared';
import { systemModel } from './model.ts';
import { levelOf } from './UniverseView.tsx';
import { chatItems, chatNext, chatPending, ChatItemView } from './MasterChat.tsx';
import { isMasterSel, masterSel, masterSelection } from '../offices.ts';
import { useStore } from '../store.ts';
import { getLang, setLang } from '../i18n/index.ts';

const office = { id: 'o1', name: 'toy', path: '/w/toy' };
const mk = (id: string, status: AgentState['status']): AgentState => ({ id, name: id, source: 'claude-code', status, lastTs: 1, tokens: { in: 0, out: 0 }, log: [], office });

describe('dev3-46: the center planet is always Master', () => {
  it('a project without a lead agent still has a selectable sun (synthetic Master)', () => {
    const m = systemModel({ officeId: 'o1', agents: { plan: mk('plan', 'idle') }, tasks: [], mainId: undefined, gatesPending: 0, harness: false });
    expect(m.sun?.id).toBe(masterSel('o1'));
    expect(m.sun?.name).toBe('Master');
    expect(m.order).toContain(masterSel('o1'));
    expect(m.planets.map((p) => p.id)).toEqual(['plan']);
  });
  it('with a lead agent the sun is that agent (unchanged)', () => {
    const m = systemModel({ officeId: 'o1', agents: { lead: mk('lead', 'thinking'), w: mk('w', 'idle') }, tasks: [], mainId: 'lead', gatesPending: 0, harness: false });
    expect(m.sun?.id).toBe('lead');
  });
  it('selecting Master stays at the Project level (opens its panel, no close-up); other planets zoom in', () => {
    expect(levelOf('office', masterSel('o1'), undefined)).toBe(1);
    expect(levelOf('office', 'lead', 'lead')).toBe(1);
    expect(levelOf('office', 'plan', 'lead')).toBe(2);
    expect(levelOf('lobby', masterSel('o1'), undefined)).toBe(0);
  });
  it('"Talk to Master" selects the lead (or the synthetic Master) and asks the chat input to take focus', () => {
    expect(masterSelection('lead', 'o1')).toBe('lead');
    expect(masterSelection(undefined, 'o1')).toBe('master:o1');
    expect(isMasterSel('master:o1')).toBe(true);
    expect(isMasterSel('lead')).toBe(false);
    useStore.setState({ selectedAgentId: 'plan', repoOpen: true, chatFocus: 0 });
    useStore.getState().talkToMaster(masterSelection(undefined, 'o1'));
    const s = useStore.getState();
    expect(s.selectedAgentId).toBe('master:o1');
    expect(s.repoOpen).toBe(false);
    expect(s.chatFocus).toBeGreaterThan(0);
  });
});

describe('dev3-46: chat panel helpers', () => {
  const v = (over: Partial<ChatView>): ChatView => ({ available: true, leadState: 'idle', queued: 0, entries: [], ...over });
  it('poll fast only while a message waits or a reply is due', () => {
    expect(chatPending(undefined)).toBe(false);
    expect(chatPending(v({ queued: 1 }))).toBe(true);
    const sent = { id: 'u1', at: 1000, sentAt: 1000, from: 'user' as const, mode: 'chat' as const, text: 'hi', state: 'sent' as const };
    expect(chatPending(v({ entries: [sent] }), 2000)).toBe(true);
    expect(chatPending(v({ entries: [sent, { id: 'm1', at: 1500, from: 'master', text: 'ok', replyTo: 'u1' }] }), 2000)).toBe(false);
    expect(chatPending(v({ entries: [{ ...sent, mode: 'goal' }] }), 2000)).toBe(false);
  });
  it('the next step when chat is off: set up the harness · start Master · team roles', () => {
    expect(chatNext(v({ available: false, reason: { code: 'chat.noHarness' } }))).toBe('setup');
    expect(chatNext(v({ available: false, reason: { code: 'chat.noPane' } }))).toBe('start');
    expect(chatNext(v({ available: false, reason: { code: 'chat.noLead' } }))).toBe('roles');
    expect(chatNext(v({ available: false, reason: { code: 'chat.headless' } }))).toBeUndefined();
  });
});

describe('dev3-46 / brief-34 §3-2: message kinds', () => {
  const before = getLang();
  afterEach(() => setLang(before, false));
  const html = (e: Parameters<typeof chatItems>[0][number], now = 2) =>
    chatItems([e], now)
      .map((item) => renderToStaticMarkup(createElement(ChatItemView, { item, now, officeId: 'o1' })))
      .join('');
  it('Master reply: plain text under "Master" + agent output tag; HTML / markdown never rendered', () => {
    setLang('en', false);
    const out = html({ id: 'm', at: 1, from: 'master', text: '<img src=x onerror=alert(1)> [link](http://evil)' });
    expect(out).toContain('class="mc-reply"');
    expect(out).toContain('>Master<');
    expect(out).toContain('agent output');
    expect(out).toContain('&lt;img src=x onerror=alert(1)&gt;');
    expect(out).not.toContain('<img');
    expect(out).not.toContain('<a ');
    setLang('ko', false);
    expect(html({ id: 'm', at: 1, from: 'master', text: 'ok' })).toContain('에이전트 출력');
  });
  it('my message is a bubble; delivery state is a progress line (dot + text), not a colour alone', () => {
    setLang('en', false);
    const held = html({ id: 'u', at: 1, from: 'user', mode: 'chat', text: 'go', state: 'held', reasonMsg: { code: 'chat.leadWaiting' } });
    expect(held).toContain('class="mc-bubble"');
    expect(held).toContain('mc-dot wait');
    expect(held).toContain('Paused — Master is waiting for you');
    expect(html({ id: 'q', at: 1, from: 'user', mode: 'chat', text: 'later', state: 'queued' })).toContain('Sends when Master is free');
    expect(html({ id: 's', at: 1, sentAt: 1, from: 'user', mode: 'chat', text: 'hi', state: 'sent' })).toContain('mc-dot now');
    const goal = html({ id: 'g', at: 1, from: 'user', mode: 'goal', text: 'add coupons', state: 'sent', taskIds: ['plan-g1'] });
    expect(goal).toContain('mc-dot done');
    expect(goal).toContain('View the task');
    expect(html({ id: 'x', at: 1, from: 'user', mode: 'chat', text: 'hi', state: 'sent', check: 'mixed' })).toContain('check the pane');
    // answered → no "answering" line
    const items = chatItems([{ id: 'a', at: 1, sentAt: 1, from: 'user', mode: 'chat', text: 'q', state: 'sent' }, { id: 'b', at: 2, from: 'master', text: 'r', replyTo: 'a' }], 3);
    expect(items.map((i) => i.kind)).toEqual(['mine', 'reply']);
  });
  it('no cards are made yet (plan-16 NS1a/b hook)', () => {
    const items = chatItems([{ id: 'a', at: 1, from: 'user', mode: 'goal', text: 'x', state: 'sent' }], 2);
    expect(items.some((i) => i.kind === 'card')).toBe(false);
  });
  it('KO chat strings: 해요체, no 이(가)-style particles', async () => {
    const { ko } = await import('../i18n/ko.ts');
    const { SRV_KO } = await import('@oma/shared');
    const all = [...Object.entries(ko).filter(([k]) => k.startsWith('mc.') || k.startsWith('mp.')), ...Object.entries(SRV_KO).filter(([k]) => k.startsWith('chat.'))];
    expect(all.length).toBeGreaterThan(20);
    for (const [k, v] of all) expect(v, k).not.toMatch(/이\(가\)|을\(를\)|은\(는\)|와\(과\)/);
  });
});

describe('brief-34 §3-1: "Hand off work" opens the Master chat in the universe', () => {
  it('openAssign selects Master, focuses the chat, and does not open the Assign dialog; classic keeps the dialog', () => {
    useStore.setState({ classicView: false, agents: {}, mainPinned: null, officeId: 'o1', view: 'dashboard', selectedAgentId: null, assignFor: null, chatFocus: 0 });
    useStore.getState().openAssign('o1');
    let s = useStore.getState();
    expect(s.assignFor).toBeNull();
    expect(s.view).toBe('office');
    expect(s.selectedAgentId).toBe('master:o1');
    expect(s.chatFocus).toBeGreaterThan(0);
    useStore.setState({ classicView: true, selectedAgentId: null });
    useStore.getState().openAssign('o1');
    s = useStore.getState();
    expect(s.assignFor).toBe('o1');
    useStore.setState({ classicView: false, assignFor: null });
  });
});
