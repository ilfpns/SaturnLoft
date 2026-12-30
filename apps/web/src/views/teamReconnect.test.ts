import { describe, expect, it } from 'vitest';
import type { TeamChange } from '@oma/shared';
import { teamChangeText, teamWeakerList } from './TeamReconnect.tsx';
import { ko } from '../i18n/ko.ts';
import { getLang, setLang } from '../i18n/index.ts';

const withLang = <R,>(lang: 'en' | 'ko', fn: () => R): R => {
  const before = getLang();
  setLang(lang, false);
  try {
    return fn();
  } finally {
    setLang(before, false);
  }
};

describe('D78 team changes in words (dev-79)', () => {
  const changes: TeamChange[] = [
    { role: 'deploy', kind: 'added', weaker: true },
    { role: 'dev', kind: 'changed', field: 'git', from: 'none', to: 'write', weaker: true },
    { role: 'docs', kind: 'removed', weaker: false },
  ];
  it('each change, and a short list of what is newly allowed (removals are not in it)', () => {
    withLang('ko', () => {
      expect(changes.map((c) => teamChangeText(c).replace(/\u00a0/g, ' '))).toEqual(['새 역할: deploy', 'dev · git 권한: none → write', '없어진 역할: docs']);
      expect(teamWeakerList(changes)).toBe('새 역할 deploy, dev git 권한');
    });
    withLang('en', () => {
      expect(teamChangeText(changes[1]!).replace(/\u00a0/g, ' ')).toBe('dev · git access: none → write');
      expect(teamWeakerList(changes)).toBe('new role deploy, dev git access');
    });
  });
  it('the quiet reconnect line and its stop button', () => {
    expect([ko['rc.reconnected'], ko['rc.stop']]).toEqual(['에이전트 팀을 다시 연결했어요', '멈추기']);
  });
});
