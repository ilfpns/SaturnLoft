import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { msg, type ChatEntry, type ChatView } from '@oma/shared';
import { chatItems, chatPending, ChatItemView } from './MasterChat.tsx';
import { en } from '../i18n/en.ts';
import { ko } from '../i18n/ko.ts';
import { getLang, msgText, setLang } from '../i18n/index.ts';

const withLang = <R,>(lang: 'en' | 'ko', fn: () => R): R => {
  const before = getLang();
  setLang(lang, false);
  try {
    return fn();
  } finally {
    setLang(before, false);
  }
};
const v = (over: Partial<ChatView>): ChatView => ({ available: true, leadState: 'idle', queued: 0, entries: [], ...over });
const sent: ChatEntry = { id: 'u1', at: 1000, sentAt: 1000, from: 'user', mode: 'chat', text: '지금 개발 상황 알려줘', state: 'sent', turn: 1 };
const replyingKeys = (items: ReturnType<typeof chatItems>) => items.filter((i) => i.kind === 'progress' && i.dot === 'now').map((i) => i.key);

describe('dev-86: "Master is replying" ends when the server stops waiting', () => {
  it('the server says which message it is collecting a reply for; null (also after a restart) = none', () => {
    expect(replyingKeys(chatItems([sent], 2000, 'u1'))).toEqual(['u1:p']);
    // the server stopped waiting (no reply found, restart) → no "replying" line, even within 30 minutes
    expect(replyingKeys(chatItems([sent], 2000, null))).toEqual([]);
    // an older server without the field → by time as before
    expect(replyingKeys(chatItems([sent], 2000))).toEqual(['u1:p']);
    expect(chatPending(v({ entries: [sent], awaiting: null }), 2000)).toBe(false);
    expect(chatPending(v({ entries: [sent], awaiting: 'u1' }), 2000)).toBe(true);
    expect(chatPending(v({ entries: [sent] }), 2000)).toBe(true);
  });

  it('a note instead of a reply: the plain line and "open terminal" (KO / EN)', () => {
    const note: ChatEntry = { id: 'm1', at: 2000, from: 'master', text: '', noteMsg: msg('chat.noReply'), replyTo: 'u1' };
    const items = chatItems([sent, note], 3000, null);
    expect(replyingKeys(items)).toEqual([]);
    const html = (lang: 'en' | 'ko') => withLang(lang, () => renderToStaticMarkup(createElement(ChatItemView, { item: items.at(-1)!, now: 3000, officeId: 'o1', lead: 'toy-master' })));
    expect(html('ko')).toContain('답을 화면에서 못 읽었어요. 터미널에서 봐 주세요');
    expect(html('ko')).toContain('터미널 창 열기');
    expect(html('en')).toContain('read the reply on the screen. Please check the terminal');
    expect(html('en')).toContain('Open terminal');
    expect(withLang('ko', () => msgText(msg('chat.replyTimeout')))).toBe('30분 동안 답이 오지 않았어요. 터미널에서 봐 주세요');
    expect(withLang('ko', () => msgText(msg('chat.replyGone')))).toBe('답하기 전에 Master 터미널이 닫혔어요');
  });
});

describe('dev-86: Mobile page copy', () => {
  it('"모바일 연동" / "Connect mobile"; no "폰 연결" and no English "Waiting Agents" left in KO', () => {
    expect(ko['ph.turnOnEllipsis']).toBe('모바일 연동');
    expect(en['ph.turnOnEllipsis']).toBe('Connect mobile');
    expect([ko['ph.turnOn'], ko['ph.startAgain'], ko['ph.title'], ko['ph.menu']]).toEqual(['모바일 연동 켜기', '모바일 연동 다시 켜기', '모바일 연동', '모바일 연동']);
    expect(ko['ph.b1t']).toBe('기다리는 에이전트를 바로 봐요');
    const vals = Object.values(ko as Record<string, string>);
    expect(vals.filter((s) => s.includes('폰 연결') || s.includes('Waiting Agents'))).toEqual([]);
    expect(Object.values(en as Record<string, string>).filter((s) => /phone access/i.test(s))).toEqual([]);
  });
});
