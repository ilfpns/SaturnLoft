import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const css = readFileSync(new URL('../styles.css', import.meta.url), 'utf8');
const tsx = readFileSync(new URL('./MasterPanel.tsx', import.meta.url), 'utf8');

describe('dev3-60: the Master panel title and tabs stay visible while the chat scrolls', () => {
  it('header and tabs share one sticky block at the top of the panel scroller', () => {
    const top = tsx.indexOf('<div className="mp-top">');
    expect(top).toBeGreaterThan(0);
    expect(tsx.indexOf('<header className="ez-head mp-head">')).toBeGreaterThan(top);
    expect(tsx.indexOf('<div className="mp-tabs"')).toBeGreaterThan(top);
    expect(tsx.indexOf('<div className="mp-tabs"')).toBeLessThan(tsx.indexOf("{tab === 'chat' && ("));
    const body = /\n\.mp-top \{([^}]*)\}/.exec(css)?.[1] ?? '';
    expect(body).toMatch(/position:\s*sticky/);
    expect(body).toMatch(/top:\s*0/);
    expect(body).toMatch(/margin:\s*-20px -20px 0/);
    expect(body).toMatch(/background:\s*var\(--glass-strong/);
  });
});
