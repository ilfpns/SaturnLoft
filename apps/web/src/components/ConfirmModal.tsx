import type { ReactNode } from 'react';
import { Modal } from './RepoActions.tsx';
import { t } from '../i18n/index.ts';

/**
 * 동작 전에 한 번 묻는다 (저장소 확인 창과 같은 Modal). 포커스는 확인 버튼에서 시작 —
 * danger면 취소에서 시작 (qa-22 N4: Enter 한 번에 지워지지 않게).
 * brief-10 §3-17: 제목은 질문, 본문 한 문장, 아래 작은 글씨로 되돌릴 수 있는지(note), 취소 / 동사 버튼.
 * danger(기본) = 되돌리기 어려운 동작 → 빨간 버튼, 아니면 초록 주 버튼
 */
export function ConfirmModal({
  title,
  children,
  confirmLabel,
  onConfirm,
  onClose,
  note,
  danger = true,
}: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  onClose: () => void;
  note?: ReactNode;
  danger?: boolean;
}) {
  return (
    <Modal title={title} onClose={onClose} danger={danger}>
      <p className="modal-summary">{children}</p>
      {note && <p className="ez-dim confirm-note">{note}</p>}
      <footer className="modal-foot">
        <button type="button" className="btn quiet" data-autofocus={danger ? '' : undefined} onClick={onClose}>
          {t('common.cancel')}
        </button>
        <button
          type="button"
          className={`btn primary${danger ? ' btn-danger' : ''}`}
          onClick={() => {
            onClose();
            onConfirm();
          }}
        >
          {confirmLabel}
        </button>
      </footer>
    </Modal>
  );
}
