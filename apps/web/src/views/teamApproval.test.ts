import { afterEach, describe, expect, it, vi } from 'vitest';
import { getLang, msgText, setLang } from '../i18n/index.ts';
import { useStore } from '../store.ts';
import { attentionLabel } from './TaskSide.tsx';
import { showTeamChange, TEAM_APPROVAL_CODE } from './TeamReconnect.tsx';

const before = getLang();
afterEach(() => {
  setLang(before, false);
  vi.unstubAllGlobals();
});

describe('dev3-52 (qa-31 #8): a task waiting for the team approval says so', () => {
  it('label and reason name the approval, not a missing agent (EN / KO)', () => {
    setLang('en', false);
    expect(attentionLabel('no-agent-for-role', undefined, TEAM_APPROVAL_CODE)).toBe('Waiting for your team approval');
    expect(attentionLabel('no-agent-for-role', undefined, 'task.roleMissing')).toBe('No agent for role');
    expect(msgText({ code: TEAM_APPROVAL_CODE, params: { role: 'dev2', name: 'beta-dev2' } })).toBe('The dev2 role starts once you approve the team change (beta-dev2).');
    setLang('ko', false);
    expect(attentionLabel('no-agent-for-role', undefined, TEAM_APPROVAL_CODE)).toBe('팀 변경 승인을 기다려요');
    expect(msgText({ code: TEAM_APPROVAL_CODE, params: { role: 'dev2', name: 'beta-dev2' } })).toBe('팀 변경을 승인해야 dev2 역할이 시작돼요 (beta-dev2).');
  });
  it('"Review the team change" opens Tasks for that project and asks its team-change card to open', async () => {
    const win = new EventTarget();
    vi.stubGlobal('window', win);
    const opened: unknown[][] = [];
    const real = useStore.getState().openTask;
    useStore.setState({ openTask: (...a: unknown[]) => void opened.push(a) } as never);
    const got: string[] = [];
    win.addEventListener('oma:team-change', (e) => got.push((e as CustomEvent<string>).detail));
    showTeamChange('o-beta');
    await new Promise((r) => setTimeout(r, 5));
    expect(opened).toEqual([['o-beta']]);
    expect(got).toEqual(['o-beta']);
    useStore.setState({ openTask: real });
  });
});
