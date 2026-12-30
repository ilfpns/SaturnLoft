import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { AboutHead } from './About.tsx';
import { CopyButton } from './CopyButton.tsx';
import { LineIcon } from './AboutIcons.tsx';
import { en } from '../i18n/en.ts';
import { ko } from '../i18n/ko.ts';
import { getLang, setLang } from '../i18n/index.ts';

// brief-33: Settings › About
describe('About header (brief-33 §3-1)', () => {
  it('version chip; reload chip only when the server runs another build', () => {
    const before = getLang();
    try {
      for (const [lang, cat] of [['en', en], ['ko', ko]] as const) {
        setLang(lang, false);
        const plain = renderToStaticMarkup(createElement(AboutHead, { version: '0.7.2', newVersion: false }));
        expect(plain).toContain('>v0.7.2<');
        expect(plain).not.toContain('about-reload');
        const fresh = renderToStaticMarkup(createElement(AboutHead, { version: '0.7.2', newVersion: true }));
        expect(fresh).toContain('class="about-reload"');
        expect(fresh).toContain(cat['about.reload']);
        expect(fresh).not.toMatch(/title="[^"]*—"/);
        expect(renderToStaticMarkup(createElement(AboutHead, { version: null, newVersion: false }))).toContain(cat['about.versionUnknown']);
      }
    } finally {
      setLang(before, false);
    }
  });
  it('license words without brackets; new group heading', () => {
    expect([ko['about.licenseCore'], ko['about.licenseEe'], en['about.licenseCore'], en['about.licenseEe']]).toEqual(['코어', 'ee/', 'core', 'ee/']);
    expect([ko['about.github'], en['about.github'], ko['about.troubleH'], en['about.troubleH']]).toEqual(['GitHub 저장소', 'GitHub repository', '문제가 있나요?', 'Something wrong?']);
  });
});

describe('copy feedback with icons (brief-33 §3-4)', () => {
  it('idle: copy icon + label in a polite live region', () => {
    const html = renderToStaticMarkup(createElement(CopyButton, { text: 'x', label: 'Copy to clipboard', className: 'btn primary diag-copy', icons: true }));
    expect(html).toContain('class="btn primary diag-copy idle"');
    expect(html).toContain('<rect width="14" height="14"');
    expect(html).toContain('<span aria-live="polite">Copy to clipboard</span>');
  });
  it('line icons are decorative (aria-hidden) with no brand logos', () => {
    expect(renderToStaticMarkup(createElement(LineIcon, { name: 'external' }))).toContain('aria-hidden="true"');
  });
});
