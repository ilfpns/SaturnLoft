import { useEffect, useRef, useState, type FocusEvent, type ReactNode } from 'react';
import { useStore } from '../store.ts';
import { t } from '../i18n/index.ts';
import { useEscLayer } from '../escape.ts';
import { usePresence } from '../presence.ts';
import { REPO_URL, safeHttpsUrl, SPONSOR_URL } from '../config.ts';
import { Brand } from './Brand.tsx';
import { CoffeeCup } from './CoffeeCup.tsx';
import { DiagnosticsDialog, ReportBugLink } from './ReportBug.tsx';

/** About 버튼 (셸: 왼쪽 메뉴 아래 "설정"). children = 버튼 내용 (기본 로고). 작은 팝오버: 버전, 라이선스, GitHub · 개인정보 · 커피(SPONSOR_URL이 있을 때만), 버그 제보 · 진단 정보 */
export function AboutMenu({ children, className = 'about-btn', label }: { children?: ReactNode; className?: string; label?: string } = {}) {
  const version = useStore((s) => s.serverVersion);
  const [open, setOpen] = useState(false);
  // lives outside the popover: the dialog stays open after the popover closes
  const [diag, setDiag] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const coffee = safeHttpsUrl(SPONSOR_URL);
  const pop = usePresence(open);
  // universe mode (brief-27 §3-9): the popover is "Settings" with About as its first tab
  const tabbed = !useStore((s) => s.classicView);
  const [tab, setTab] = useState<'about' | 'display'>('about');

  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector('a')?.focus();
    const close = (e: MouseEvent) => {
      if (!box.current?.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [open]);

  // Esc 겹: 포커스가 어디 있든 Esc 한 번은 팝오버만 닫는다 — 전역 Esc(뷰 전환·패널 닫기)로 번지지 않게 (qa-4 N-5)
  useEscLayer(
    () => {
      setOpen(false);
      button.current?.focus();
    },
    { active: open },
  );

  // 탭으로 팝오버 밖으로 나가면 닫는다 (relatedTarget이 없으면 창 밖 — 그대로 둔다)
  const onBlur = (e: FocusEvent<HTMLDivElement>) => {
    const next = e.relatedTarget as Node | null;
    if (open && next && !box.current?.contains(next)) setOpen(false);
  };

  const link = (href: string, label: string, className?: string) => (
    <a href={href} target="_blank" rel="noopener noreferrer" className={className}>
      {label}
    </a>
  );

  return (
    <div className="about" ref={box} onBlur={onBlur}>
      <button
        ref={button}
        type="button"
        className={className}
        aria-haspopup="dialog"
        aria-expanded={open}
        title={label ?? t('about.open')}
        aria-label={label ?? t('about.open')}
        onClick={() => setOpen((o) => !o)}
      >
        {children ?? <Brand />}
      </button>
      {pop.mounted && (
        <div className="about-pop" role="dialog" aria-label={t('about.open')} ref={panel} data-state={pop.state} onAnimationEnd={pop.onAnimationEnd} inert={!open}>
          {tabbed && (
            <div className="about-tabs" role="tablist" aria-label={t('u.settings')}>
              {(['about', 'display'] as const).map((k) => (
                <button key={k} type="button" role="tab" aria-selected={tab === k} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
                  {k === 'about' ? t('u.about') : t('u.display')}
                </button>
              ))}
            </div>
          )}
          {(!tabbed || tab === 'about') && (
            <>
          <p className="about-title">{t('about.title')}</p>
          <p className="about-tagline muted">{t('about.tagline')}</p>
          <dl className="about-meta">
            <dt>{t('about.version')}</dt>
            <dd>{version ?? t('about.versionUnknown')}</dd>
            <dt>{t('about.license')}</dt>
            <dd>
              {link(`${REPO_URL}/blob/main/LICENSE`, 'AGPL-3.0')} {t('about.licenseCore')}
              <span aria-hidden="true"> · </span>
              {link(`${REPO_URL}/blob/main/ee/LICENSE.txt`, 'ELv2')} {t('about.licenseEe')}
            </dd>
          </dl>
          {/* 작은 버튼 3개: GitHub · 개인정보 · 커피 (brief-10 §3-17) */}
          <p className="about-links ez-row ez-wrap">
            {link(REPO_URL, t('about.github'), 'btn sm')}
            {link(`${REPO_URL}/blob/main/PRIVACY.md`, t('about.privacy'), 'btn sm')}
            {coffee && (
              <a className="btn sm about-coffee coffee-cup-host" href={coffee} target="_blank" rel="noopener noreferrer" title={t('about.coffee')}>
                <CoffeeCup />
                <span>{t('ez.coffee')}</span>
              </a>
            )}
          </p>
            </>
          )}
          {(!tabbed || tab === 'display') && (
            <>
          {/* Settings › Display › Classic view (brief-25 §3-7): the station office and block view, kept for one release */}
          <ClassicToggle />
          {/* Settings > Phone access (B40, laptop only — the phone never sees this menu) */}
          <p className="about-links ez-row ez-wrap">
            {/* brief-30 §42-1: Mobile is its own menu tab now — this old path just leads there */}
            <button
              type="button"
              className="link-btn"
              onClick={() => {
                setOpen(false);
                useStore.getState().setView('phone');
              }}
            >
              {t('ph.openTab')}
            </button>
          </p>
            </>
          )}
          {(!tabbed || tab === 'about') && (
            <>
          {/* 문제가 있을 때: 버그 제보 · 진단 정보 복사 (dev-39) — 같은 작은 버튼 줄 */}
          <p className="about-links about-bug ez-row ez-wrap">
            <ReportBugLink className="btn sm" />
            <button
              type="button"
              className="btn sm"
              onClick={() => {
                setOpen(false);
                setDiag(true);
              }}
            >
              {t('bug.diagnostics')}
            </button>
          </p>
            </>
          )}
        </div>
      )}
      {diag && <DiagnosticsDialog onClose={() => setDiag(false)} />}
    </div>
  );
}

function ClassicToggle() {
  const on = useStore((s) => s.classicView);
  return (
    <div className="about-display">
      <span className="about-display-h">{t('u.display')}</span>
      <label className="about-toggle">
        <input type="checkbox" checked={on} onChange={(e) => useStore.getState().setClassicView(e.target.checked)} />
        <span>
          <b>{t('u.classic')}</b>
          <small className="muted">{t('u.classicSub')}</small>
        </span>
      </label>
    </div>
  );
}
