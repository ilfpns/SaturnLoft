import { useEffect, useRef, useState, type FocusEvent, type ReactNode } from 'react';
import { OPEN_SETTINGS_EVENT } from '../desktopShell.ts';
import { useStore } from '../store.ts';
import { getLang, selfName, setLang, t, type Lang } from '../i18n/index.ts';

const LANGS: readonly Lang[] = ['ko', 'en'];
import { useEscLayer } from '../escape.ts';
import { usePresence } from '../presence.ts';
import { REPO_URL, safeHttpsUrl, SPONSOR_URL } from '../config.ts';
import { Brand, SaturnMark } from './Brand.tsx';
import { LineIcon } from './AboutIcons.tsx';
import { CoffeeCup } from './CoffeeCup.tsx';
import { DiagnosticsDialog, ReportBugLink } from './ReportBug.tsx';

/**
 * About 버튼 (셸: 왼쪽 메뉴 아래 "설정"). children = 버튼 내용 (기본 로고).
 * 팝오버 (brief-33): 머리글(타일 · 이름 · 버전 칩 · 새 빌드면 새로고침) · 라이선스 한 줄 · 아이콘 목록(GitHub · 개인정보 · 커피(SPONSOR_URL) · 버그 제보 · 진단 정보)
 */
export function AboutMenu({ children, className = 'about-btn', label }: { children?: ReactNode; className?: string; label?: string } = {}) {
  const version = useStore((s) => s.serverVersion);
  const newVersion = useStore((s) => s.newVersion);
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

  // app-5: the desktop menu's Settings ⌘, opens this popover on its Display tab (narrow layout: the drawer first)
  useEffect(() => {
    const onOpen = () => {
      const menu = document.querySelector<HTMLElement>('.head-menu');
      if (menu && menu.offsetParent !== null && !useStore.getState().drawerOpen) useStore.getState().setDrawerOpen(true);
      if (tabbed) setTab('display');
      setOpen(true);
    };
    window.addEventListener(OPEN_SETTINGS_EVENT, onOpen);
    return () => window.removeEventListener(OPEN_SETTINGS_EVENT, onOpen);
  }, [tabbed]);

  useEffect(() => {
    if (!open) return;
    // brief-33: first focus on the first list row (GitHub), not the license link mid-paragraph
    panel.current?.querySelector<HTMLElement>('.about-row')?.focus();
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
              <AboutHead version={version} newVersion={newVersion} />
              <p className="about-tagline">{t('about.tagline')}</p>
              {/* dev-88 C23: one plain link; the license names are on the page it opens (and in the tooltip) */}
              <p className="about-lic">{link(`${REPO_URL}#license`, t('about.licenseView'))}</p>
              <div className="about-sep" role="presentation" />
              {/* §3-3: icon list — ↗ = opens a new tab, › = opens a dialog here */}
              <div className="about-list">
                <a className="about-row" href={REPO_URL} target="_blank" rel="noopener noreferrer">
                  <LineIcon name="code" className="ic" />
                  {t('about.github')}
                  <LineIcon name="external" className="tr" />
                </a>
                <a className="about-row" href={`${REPO_URL}/blob/main/PRIVACY.md`} target="_blank" rel="noopener noreferrer">
                  <LineIcon name="shield" className="ic" />
                  {t('about.privacy')}
                  <LineIcon name="external" className="tr" />
                </a>
                {coffee && (
                  <a className="about-row coffee-cup-host" href={coffee} target="_blank" rel="noopener noreferrer">
                    <CoffeeCup />
                    {t('about.coffee')}
                    <LineIcon name="external" className="tr" />
                  </a>
                )}
                <p className="about-grp">{t('about.troubleH')}</p>
                <ReportBugLink className="about-row">
                  <LineIcon name="bug" className="ic" />
                  {t('bug.report')}
                  <LineIcon name="external" className="tr" />
                </ReportBugLink>
                <button
                  type="button"
                  className="about-row"
                  aria-haspopup="dialog"
                  onClick={() => {
                    setOpen(false);
                    setDiag(true);
                  }}
                >
                  <LineIcon name="clipboard" className="ic" />
                  {t('bug.diagnostics')}
                  <LineIcon name="chevron" className="tr" />
                </button>
              </div>
            </>
          )}
          {(!tabbed || tab === 'display') && (
            <>
          {/* dev-88 B10: the language lives here too (the sidebar keeps its own switch) */}
          <LangSetting />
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
        </div>
      )}
      {diag && <DiagnosticsDialog onClose={() => setDiag(false)} />}
    </div>
  );
}

/** brief-33 §3-1: mark tile · name · version chip; ↻ Reload only when the server runs another build (newVersion) */
export function AboutHead({ version, newVersion }: { version: string | null | undefined; newVersion: boolean }) {
  return (
    <div className="about-head">
      <span className="about-tile">
        <SaturnMark className="about-tile-mark" />
      </span>
      <div>
        <p className="about-name">{t('about.title')}</p>
        <div className="about-sub">
          <span className="about-ver">{version ? `v${version}` : t('about.versionUnknown')}</span>
          {newVersion && (
            <button type="button" className="about-reload" title={t('app.newVersion').replace(/\s*—\s*$/, '')} onClick={() => location.reload()}>
              <LineIcon name="rotate" />
              {t('about.reload')}
            </button>
          )}
        </div>
      </div>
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

/** dev-88 B10: 설정 › 화면 › 언어 */
function LangSetting() {
  const [lang, set] = useState<Lang>(getLang());
  return (
    <div className="about-display" role="radiogroup" aria-label={t('lang.toggle')}>
      <span className="about-display-h">{t('lang.toggle')}</span>
      <div className="ez-row ez-wrap">
        {LANGS.map((l) => (
          <label key={l} className="about-toggle about-lang" lang={l}>
            <input
              type="radio"
              name="about-lang"
              checked={lang === l}
              onChange={() => {
                set(l);
                if (getLang() !== l) setLang(l);
              }}
            />
            <span>
              <b>{selfName(l)}</b>
            </span>
          </label>
        ))}
      </div>
    </div>
  );
}
