import { describe, expect, it } from 'vitest';
import { browserName, bugReportUrl } from './reportBug.ts';

describe('reportBug (B38)', () => {
  it('prefills only version, OS family, Node and browser', () => {
    const url = new URL(bugReportUrl({ version: '0.4.2+abc1234', os: 'macOS', node: 'v22.12.0' }, 'Chrome 131'));
    expect(url.origin + url.pathname).toBe('https://github.com/ilfpns/SaturnLoft/issues/new');
    expect([...url.searchParams.keys()]).toEqual(['template', 'version', 'os', 'node', 'browser']);
    expect(url.searchParams.get('template')).toBe('bug.yml');
    expect(url.searchParams.get('version')).toBe('0.4.2+abc1234');
  });

  it('works without server info (server down)', () => {
    expect(bugReportUrl(null)).toBe('https://github.com/ilfpns/SaturnLoft/issues/new?template=bug.yml');
  });

  it.each([
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36', 'Chrome 131'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15', 'Safari 18'],
    ['Mozilla/5.0 (X11; Linux x86_64; rv:133.0) Gecko/20100101 Firefox/133.0', 'Firefox 133'],
    ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0', 'Edge 131'],
    ['curl/8', ''],
  ])('browserName %#', (ua, name) => {
    expect(browserName(ua)).toBe(name);
  });
});
