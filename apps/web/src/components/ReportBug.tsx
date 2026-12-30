import { useEffect, useState, type ReactNode } from 'react';
import { t } from '../i18n/index.ts';
import { useServerInfo } from '../hooks.ts';
import { fetchDiagnostics } from '../api.ts';
import { bugReportUrl, currentBrowser } from '../reportBug.ts';
import { Modal } from './RepoActions.tsx';
import { CopyButton } from './CopyButton.tsx';

/** "Report a bug" → GitHub issue form in a new tab (prefilled: version, OS family, Node). Works without the server */
export function ReportBugLink({ className, children }: { className?: string; children?: ReactNode }) {
  const info = useServerInfo();
  return (
    <a className={className} href={bugReportUrl(info)} target="_blank" rel="noopener noreferrer">
      {children ?? t('bug.report')}
    </a>
  );
}

/** "Copy diagnostics": shows the anonymized text first; copying is a separate click. Nothing is uploaded */
export function DiagnosticsDialog({ onClose }: { onClose: () => void }) {
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    let alive = true;
    fetchDiagnostics(currentBrowser()).then(
      (d) => alive && setText(d),
      () => alive && setFailed(true),
    );
    return () => {
      alive = false;
    };
  }, []);
  return (
    <Modal title={t('bug.diagTitle')} onClose={onClose}>
      <p className="modal-summary">{t('bug.diagIntro')}</p>
      {failed ? (
        <p className="muted" role="alert">
          {t('bug.diagFailed')}
        </p>
      ) : (
        <pre className="diag-preview" tabIndex={0} aria-label={t('bug.diagTitle')} aria-busy={text === null}>
          {text ?? t('bug.diagLoading')}
        </pre>
      )}
      <footer className="modal-foot">
        <ReportBugLink className="btn ghost" />
        {text !== null && <CopyButton text={text} label={t('bug.diagCopy')} className="btn primary diag-copy" icons />}
      </footer>
    </Modal>
  );
}

/** Button that opens DiagnosticsDialog */
export function DiagnosticsButton({ className }: { className?: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button
        type="button"
        className={className}
        onClick={() => setOpen(true)}
      >
        {t('bug.diagnostics')}
      </button>
      {open && <DiagnosticsDialog onClose={() => setOpen(false)} />}
    </>
  );
}
