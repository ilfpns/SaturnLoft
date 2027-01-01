import { useEffect, useState } from 'react';
import { fetchGateDiff } from '../api.ts';
import { t } from '../i18n/index.ts';
import { Modal } from '../components/RepoActions.tsx';
import { ConfirmModal } from '../components/ConfirmModal.tsx';
import { DiffView } from '../components/RepoPanel.tsx';

/**
 * dev-88 B5 / B3: what a main merge adds, and the one confirm every merge path uses.
 * - GateDiffModal: "바뀐 내용 보기" opens the changed lines straight away (file by file), not a list of names
 * - MergeConfirm: the chat card, the Master panel, the board and the approvals dialog all ask the same question
 */

/** a unified diff → one block per file (`diff --git a/x b/x` → x) */
export function splitDiff(text: string): { path: string; text: string }[] {
  const out: { path: string; text: string }[] = [];
  for (const part of text.split(/^(?=diff --git )/m)) {
    if (!part.trim()) continue;
    const head = /^diff --git a\/(.+?) b\/(.+)$/m.exec(part);
    out.push({ path: head ? head[2]! : '', text: part });
  }
  return out;
}

export function GateDiffModal({ officeId, gateId, onClose }: { officeId: string; gateId: string; onClose: () => void }) {
  const [diff, setDiff] = useState<{ files: string[]; diff: string }>();
  const [error, setError] = useState<string>();
  useEffect(() => {
    let alive = true;
    fetchGateDiff(officeId, gateId).then(
      (d) => alive && setDiff(d),
      (e: Error) => alive && setError(e.message),
    );
    return () => {
      alive = false;
    };
  }, [officeId, gateId]);
  const parts = diff ? splitDiff(diff.diff) : [];
  return (
    <Modal title={t('mc.diffTitle')} onClose={onClose} className="gate-diff-modal">
      {error && <p className="err-text">{t('ts.readFailed', { error })}</p>}
      {!diff && !error && <p className="modal-summary">{t('common.reading')}</p>}
      {diff && !parts.length && (
        <>
          <p className="modal-summary">{t('mc.diffNone')}</p>
          {diff.files.length > 0 && (
            <ul className="modal-list">
              {diff.files.map((f) => (
                <li key={f} className="mono-sm">
                  {f}
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      {parts.map((p, i) => (
        <section key={`${p.path}-${i}`} className="gate-diff-file">
          <h4 className="mono-sm gate-diff-path">{p.path}</h4>
          <DiffView text={p.text} />
        </section>
      ))}
    </Modal>
  );
}

/** the one merge question (same words and the same step on every path) */
export function MergeConfirm({ to, onConfirm, onClose }: { to: string; onConfirm: () => void; onClose: () => void }) {
  return (
    <ConfirmModal title={t('tb.qMerge')} confirmLabel={t('tb.mergeConfirm')} danger={false} onClose={onClose} onConfirm={onConfirm} note={t('mc.mergeRevert')}>
      {t('tb.mergeBody', { to })}
    </ConfirmModal>
  );
}
