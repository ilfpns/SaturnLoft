import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useStore } from '../store.ts';
import { t } from '../i18n/index.ts';
import { REPO_URL, safeHttpsUrl, SPONSOR_URL } from '../config.ts';
import { Brand } from './Brand.tsx';
import { CoffeeCup } from './CoffeeCup.tsx';

/** 헤더 로고 = About 버튼. 작은 팝오버: 버전, GitHub, 개인정보, 라이선스, 커피 링크(SPONSOR_URL이 있을 때만) */
export function AboutMenu() {
  const version = useStore((s) => s.serverVersion);
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const coffee = safeHttpsUrl(SPONSOR_URL);

  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector('a')?.focus();
    const close = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [open]);

  const onKey = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'Escape' || !open) return;
    e.preventDefault();
    e.stopPropagation(); // 전역 Esc(뷰 전환·패널 닫기)로 번지지 않게
    setOpen(false);
    button.current?.focus();
  };

  const link = (href: string, label: string) => (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {label}
    </a>
  );

  return (
    <div className="about" ref={box} onKeyDown={onKey}>
      <button
        ref={button}
        type="button"
        className="about-btn"
        aria-haspopup="dialog"
        aria-expanded={open}
        title={t('about.open')}
        aria-label={t('about.open')}
        onClick={() => setOpen((o) => !o)}
      >
        <Brand />
      </button>
      {open && (
        <div className="about-pop" role="dialog" aria-label={t('about.open')} ref={panel}>
          <p className="about-title">{t('about.title')}</p>
          <p className="about-tagline muted">{t('about.tagline')}</p>
          <dl className="about-meta">
            <dt>{t('about.version')}</dt>
            <dd>{version ?? t('about.versionUnknown')}</dd>
            <dt>{t('about.license')}</dt>
            <dd>{link(`${REPO_URL}/blob/main/LICENSE`, 'AGPL-3.0')}</dd>
          </dl>
          <p className="about-links">
            {link(REPO_URL, t('about.github'))}
            <span aria-hidden="true"> · </span>
            {link(`${REPO_URL}/blob/main/PRIVACY.md`, t('about.privacy'))}
          </p>
          {coffee && (
            <a className="about-coffee coffee-cup-host" href={coffee} target="_blank" rel="noopener noreferrer">
              <CoffeeCup />
              <span>{t('about.coffee')}</span>
            </a>
          )}
        </div>
      )}
    </div>
  );
}
