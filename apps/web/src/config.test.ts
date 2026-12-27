import { describe, expect, it } from 'vitest';
import { REPO_URL, safeHttpsUrl, SPONSOR_URL } from './config.ts';

describe('config links', () => {
  it('accepts only https URLs', () => {
    expect(safeHttpsUrl('')).toBeUndefined();
    expect(safeHttpsUrl('   ')).toBeUndefined();
    expect(safeHttpsUrl('http://ko-fi.com/x')).toBeUndefined();
    expect(safeHttpsUrl('javascript:alert(1)')).toBeUndefined();
    expect(safeHttpsUrl('not a url')).toBeUndefined();
    expect(safeHttpsUrl('https://ko-fi.com/x')).toBe('https://ko-fi.com/x');
  });

  it('ships a valid repo URL and an empty-or-valid sponsor URL', () => {
    expect(safeHttpsUrl(REPO_URL)).toBeDefined();
    expect(SPONSOR_URL === '' || safeHttpsUrl(SPONSOR_URL) !== undefined).toBe(true);
  });
});
