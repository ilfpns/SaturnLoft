import { describe, expect, it } from 'vitest';
import { parseBudget, permSummary, presetPreview } from './harness.ts';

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

  it('permSummary', () => {
    expect(permSummary({ write: true, git: 'none' })).toBe('쓰기 · git 없음');
    expect(permSummary({ write: true, git: 'write', paths: ['src/**'] })).toBe('쓰기(src/**) · git 쓰기');
    expect(permSummary({ write: false, git: 'read' })).toBe('읽기 전용 · git 읽기');
  });
});
