import type { ReactNode } from 'react';
import { Modal } from './RepoActions.tsx';
import { t } from '../i18n/index.ts';

/** 되돌릴 수 없는 동작 전에 한 번 묻는다 (저장소 확인 창과 같은 Modal). 포커스는 확인 버튼에서 시작 */
export function ConfirmModal({
  title,
  children,
  confirmLabel,
  onConfirm,
  onClose,
}: {
  title: string;
  children: ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  onClose: () => void;
}) {
  return (
    <Modal title={title} onClose={onClose} danger>
      <p className="modal-summary">{children}</p>
      <footer className="modal-foot">
        <button type="button" className="btn ghost" onClick={onClose}>
          {t('common.cancel')}
        </button>
        <button
          type="button"
          className="btn primary btn-danger"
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
