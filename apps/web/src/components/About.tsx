import { useEffect, useRef, useState, type FocusEvent } from 'react';
import { useStore } from '../store.ts';
import { t } from '../i18n/index.ts';
import { useEscLayer } from '../escape.ts';
import { REPO_URL, safeHttpsUrl, SPONSOR_URL } from '../config.ts';
import { Brand } from './Brand.tsx';
import { CoffeeCup } from './CoffeeCup.tsx';
import { DiagnosticsDialog, ReportBugLink } from './ReportBug.tsx';

/** 헤더 로고 = About 버튼. 작은 팝오버: 버전, GitHub, 개인정보, 라이선스, 커피 링크(SPONSOR_URL이 있을 때만) */
export function AboutMenu() {
  const version = useStore((s) => s.serverVersion);
  const [open, setOpen] = useState(false);
  // lives outside the popover: the dialog stays open after the popover closes
  const [diag, setDiag] = useState(false);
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

  const link = (href: string, label: string) => (
    <a href={href} target="_blank" rel="noopener noreferrer">
      {label}
    </a>
  );

  return (
    <div className="about" ref={box} onBlur={onBlur}>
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
            <dd>
              {link(`${REPO_URL}/blob/main/LICENSE`, 'AGPL-3.0')} {t('about.licenseCore')}
              <span aria-hidden="true"> · </span>
              {link(`${REPO_URL}/blob/main/ee/LICENSE.txt`, 'ELv2')} {t('about.licenseEe')}
            </dd>
          </dl>
          <p className="about-links">
            {link(REPO_URL, t('about.github'))}
            <span aria-hidden="true"> · </span>
            {link(`${REPO_URL}/blob/main/PRIVACY.md`, t('about.privacy'))}
          </p>
          <p className="about-links about-bug">
            <ReportBugLink />
            <span aria-hidden="true"> · </span>
            <button
              type="button"
              className="link-btn"
              onClick={() => {
                setOpen(false);
                setDiag(true);
              }}
            >
              {t('bug.diagnostics')}
            </button>
          </p>
          {coffee && (
            <a className="about-coffee coffee-cup-host" href={coffee} target="_blank" rel="noopener noreferrer">
              <CoffeeCup />
              <span>{t('about.coffee')}</span>
            </a>
          )}
        </div>
      )}
      {diag && <DiagnosticsDialog onClose={() => setDiag(false)} />}
    </div>
  );
}
