import { describe, expect, it } from 'vitest';
import { msg, SRV_KO, type AgentState, type Gate, type Task } from '@oma/shared';
import { en } from '../i18n/en.ts';
import { ko } from '../i18n/ko.ts';
import { detailText, getLang, msgText, setLang, t } from '../i18n/index.ts';
import { MergeConfirm, splitDiff } from './GateDiff.tsx';
import { orphanMerges, taskLinkText, timeline } from '../universe/MasterChat.tsx';
import { teamRole } from '../universe/MasterPanel.tsx';
import { noteText } from '../universe/QuestionCard.tsx';
import { focusModel, RECENT_MOON_MS } from '../universe/model.ts';
import { latestLine } from '../activity.ts';
import { TOUR_STEPS } from '../tour/steps.ts';
import type { ProgressEvent } from '../universe/masterFlow.ts';

const withLang = <R,>(lang: 'en' | 'ko', fn: () => R): R => {
  const before = getLang();
  setLang(lang, false);
  try {
    return fn();
  } finally {
    setLang(before, false);
  }
};

describe('dev-88 B3 / B6: one merge question everywhere, and it never promises an undo button', () => {
  it('the confirm (chat card, Master panel, board, approvals) asks the same thing in plain words', () => {
    // MergeConfirm = ConfirmModal(title tb.qMerge, label tb.mergeConfirm, body tb.mergeBody, note mc.mergeRevert)
    expect(typeof MergeConfirm).toBe('function');
    const words = withLang('ko', () => [t('tb.qMerge'), t('tb.mergeBody', { to: 'main' }), t('tb.mergeConfirm'), t('mc.mergeRevert')]);
    expect(words.slice(0, 3)).toEqual(['프로젝트에 합칠까요?', '이 변경을 프로젝트(main)에 합쳐요. 프로젝트를 받는 모든 사람이 이 변경을 받게 돼요.', '합치기']);
    expect(words[3]).toContain('되돌리는 버튼은 없어요');
    expect(words.join(' ')).not.toMatch(/merge|revert|commit/);
    // the card line, the confirm note and the first-time tip say the same about undo
    for (const k of ['mc.mergeRevert', 'tip1.merge.body'] as const) {
      expect(ko[k]).toContain('되돌리는 버튼은 없어요');
      expect(en[k]).toContain('no undo button');
    }
    expect(ko['mc.mergeRevert']).not.toContain('한 번에 되돌릴 수 있어요');
  });

  it('a waiting main merge without a chat card gets one at the end of the chat; carded ones are not repeated', () => {
    const gate = (id: string, status: Gate['status'] = 'pending', kind: Gate['kind'] = 'merge-main'): Gate => ({ id, kind, status, office: 'o1', taskIds: [], createdAt: 1, summary: '' });
    const ev: ProgressEvent = { id: 'merge:g1', kind: 'merge.waiting', at: 1, firstAt: 1, data: { gateId: 'g1' } };
    expect(orphanMerges([gate('g1'), gate('g2'), gate('g3', 'approved'), gate('p1', 'pending', 'push')], [ev])).toEqual(['g2']);
    expect(orphanMerges(undefined, [])).toEqual([]);
  });
});

describe('dev-88 B5: "바뀐 내용 보기" shows the changed lines, file by file', () => {
  it('splits a unified diff per file', () => {
    const diff = 'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1 +1 @@\n-old\n+new\ndiff --git a/README.md b/README.md\n@@ -0,0 +1 @@\n+hi\n';
    const parts = splitDiff(diff);
    expect(parts.map((p) => p.path)).toEqual(['src/a.ts', 'README.md']);
    expect(parts[0]!.text).toContain('+new');
    expect(splitDiff('')).toEqual([]);
  });
});

describe('dev-88 B13 / B14: team members by role, links by title', () => {
  const a = (name: string, pane?: string): Pick<AgentState, 'name' | 'meta'> => ({ name, ...(pane ? { meta: { herdr: { name: pane } } } : {}) });
  it('a member is a `<prefix>-<role>[-n]` pane; unnamed panes and bare transcript sessions are not', () => {
    expect(teamRole(a('ext-dev', 'ext-dev'), 'ext')).toBe('dev');
    expect(teamRole(a('ext-dev-2', 'ext-dev-2'), 'ext')).toBe('dev');
    expect(teamRole(a('✳ Fix login redirect'), 'ext')).toBeUndefined();
    expect(teamRole(a('ext'), 'ext')).toBeUndefined();
    expect(teamRole(a('shop-dev', 'shop-dev'), 'ext')).toBeUndefined();
    expect(withLang('ko', () => t('mp.roleIs', { role: 'dev' }))).toBe('역할: dev');
  });
  it('a task link never shows the internal id', () => {
    expect(withLang('ko', () => taskLinkText('goal-cac037', 1))).toBe('작업 보기');
    expect(withLang('en', () => taskLinkText('goal-cac037', 1))).toBe('View the task');
  });
});

describe('dev-88 C: Korean copy', () => {
  it('no 하네스 / 게이트 / merge in KO UI copy (the git tool texts git.*, ra.*, rp.*, act.*, del.*, cf.instr.* keep git words)', () => {
    const dev = /^(ra|rp|rp2|act|del|git|cf\.instr|wt\.|repo\.)/;
    const bad = (cat: Record<string, string>) =>
      Object.entries(cat)
        // 하네스 / 게이트 are never git words: no key may use them; merge stays only in the git tool texts
        .filter(([k, v]) => /하네스|게이트/.test(v) || (!dev.test(k) && /\bmerge\b/i.test(v)))
        .map(([k]) => k);
    expect(bad(ko as Record<string, string>)).toEqual([]);
    expect(bad(SRV_KO as Record<string, string>).filter((k) => !k.startsWith('oma.'))).toEqual([]);
  });
  it('no English section titles or level names on a KO screen, one set of state words', () => {
    expect([ko['wm.space'], ko['wm.dashboard'], ko['wm.connections'], ko['wm.mobile'], ko['mp.mainGoal'], ko['cx2.next'], ko['cx2.connected'], ko['cx2.available'], ko['tag.beta'], ko['cx2.apiKeyName']]).toEqual(['우주', '대시보드', '연결', '모바일', '지금 목표', '다음에 할 것', '연결됨', '더 연결하기', '베타', 'API 키']);
    expect([ko['u.lvGalaxy'], ko['u.lvSystem'], ko['u.lvAgent']]).toEqual(['우주', '프로젝트', '에이전트']);
    expect(withLang('ko', () => [t('chip.aria.working', { n: 0 }), t('chip.aria.waiting', { n: 0 })])).toEqual(['일하는 중 0명', '기다리는 중 0명']);
    const caps = Object.entries(ko as Record<string, string>).filter(([, v]) => /^[A-Z][A-Z ]{2,}$/.test(v));
    expect(caps).toEqual([]);
  });
  it('the listed lines read as suggested', () => {
    expect(ko['u.gate']).toBe('합치기 승인');
    expect(ko['u.gateNone']).toBe('기다리는 것 없어요');
    expect(withLang('ko', () => t('u.gateWaitingN', { n: 1 }))).toBe('1개 기다려요');
    expect(ko['gate.merged']).toBe('승인했어요. 프로젝트에 합쳤어요');
    expect(ko['ez.gatesTitle']).toBe('승인할 것 {n}개');
    expect(ko['dov.needsTitle']).toBe('나를 기다리는 것');
    expect(ko['ad.herdrBlocked']).toBe('내 승인이나 답을 기다려요');
    expect(ko['ib.k.choice']).toBe('답 고르기');
    expect(withLang('ko', () => t('ev.goalDone', { done: 1, total: 1 }))).toBe('목표를 마쳤어요 (확인할 것 1개 중 1개)');
    expect(ko['mc.mergeBy']).toBe('만든 에이전트: {by}');
    expect(ko['tb.stTest']).toBe('검사');
    expect(ko['ph.learn']).toBe('어떻게 동작하나요?');
    expect(ko['ph.thisWifi']).toBe('이 컴퓨터의 와이파이');
    expect(ko['ph.okLine']).toBe('내가 수락한 기기만 연결해요');
    expect(withLang('ko', () => t('cx2.status', { n: 2 }))).toBe('도구 2개가 연결돼 있어요.');
    expect(withLang('ko', () => detailText('HTTP 401'))).toBe('키가 맞지 않아요');
    expect(withLang('en', () => detailText('HTTP 500'))).toBe("Couldn't check it (server answered 500)");
    expect(withLang('ko', () => t('hx.advLang', { v: '한국어' }))).toBe('언어 한국어');
    expect(ko['about.licenseView']).toBe('라이선스 보기');
    expect(withLang('ko', () => msgText(msg('gate.summary', { from: 'a', to: 'b', commits: 2, files: 1, add: 3, del: 0 })))).toBe('바뀐 파일 1개 (저장 기록 2개, +3 −0)');
  });
  it('C22: Claude\'s English warning reads as plain words (the original stays in the tooltip)', () => {
    expect(withLang('ko', () => noteText('Brace expansion'))).toBe('여러 파일을 한 번에 가리키는 명령이에요 (중괄호 묶음)');
    expect(noteText('Something new')).toBe('Something new');
  });
  it('C18: an accepted proposal and its goal.created line don\'t both say "made a goal"', () => {
    const prop: ProgressEvent = { id: 'prop:1', kind: 'chat.proposal', at: 1, firstAt: 1, data: { state: 'accepted', goal: 'Add coupons\nmore' } };
    const made: ProgressEvent = { id: 'goal:g', kind: 'goal.created', at: 2, firstAt: 2, data: { goal: 'Add coupons' } };
    const keys = timeline([], [prop, made], 3).map((i) => i.key);
    expect(keys).toEqual(['ev:prop:1']);
  });
  it('addendum: the empty state says to use a CLI AI once', () => {
    expect([ko['empty.body'], ko['u.emptyBody']]).toEqual(['Claude Code 같은 CLI AI를 한 번 쓰면 시작돼요.', 'Claude Code 같은 CLI AI를 한 번 쓰면 시작돼요.']);
    expect([en['empty.body'], en['u.emptyBody']]).toEqual(['Use a CLI AI like Claude Code once to get started.', 'Use a CLI AI like Claude Code once to get started.']);
  });
});

describe('dev-88 A / B fixes', () => {
  const office = { id: 'o1', name: 'shop', path: '/s' };
  const agent = (status: AgentState['status'], extra: Partial<AgentState> = {}): AgentState => ({ id: 'a1', name: 'shop-dev', source: 'claude-code', status, lastTs: 100, tokens: { in: 0, out: 0 }, log: [], office, ...extra });
  it('A15: moons are open work and recently finished tasks only', () => {
    const now = 10 * 60 * 60_000;
    const T = (id: string, status: Task['status'], endedAt?: number): Task => ({ id, title: id, deps: [], status, office: 'o1', createdAt: 1, assignee: 'a1', ...(endedAt !== undefined ? { endedAt } : {}) });
    const m = focusModel(agent('thinking'), [T('run', 'running'), T('new', 'done', now - 60_000), T('old', 'done', now - RECENT_MOON_MS - 1), T('held', 'failed', now - 60_000), T('skip', 'skipped')], now);
    expect(m.moons.map((x) => x.title)).toEqual(['run', 'new']);
  });
  it('A7: after the answer the bar shows the state word, not the stale waiting note kept as the detail', () => {
    const a = agent('idle', { detail: 'herdr: 승인/질문 대기', statusSince: 200, log: [{ agentId: 'a1', source: 'claude-code', kind: 'waiting-user', detail: 'herdr: 승인/질문 대기', ts: 100 }] });
    const rows = [{ key: 'k', agentId: 'a1', name: 'shop-dev', ts: 100, tone: 'wait' as const, text: 'x', kind: 'waiting-user' as const }];
    const line = withLang('ko', () => latestLine(rows as never, { a1: a }))!;
    expect(line.text).not.toContain('기다려요');
  });
  it('B8: the empty tour never points at a number that is not there', () => {
    const waiting = TOUR_STEPS.find((s) => s.id === 'waiting')!;
    expect(waiting.body).toBe('tour.waiting.none');
    expect(waiting.when?.body).toBe('tour.waiting.body');
    expect(TOUR_STEPS.find((s) => s.id === 'handoff')!.empty?.body).toBe('tour.handoff.later');
  });
});
