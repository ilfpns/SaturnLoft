import { useState } from 'react';
import type { Task } from '@oma/shared';
import { patchOfficeTask } from '../api.ts';
import { t } from '../i18n/index.ts';
import { askRework } from './masterFlow.ts';

/**
 * dev2-52 (qa-35 N1, user decision): the user said no to an agent's command ([안 돼요]). The task waits as "내가 거절함" (no
 * silent retry, not a failure toward replan) until the user picks:
 * - [다른 방법으로 해 보라고 하기]: a note box, prefilled "이 명령은 하지 말고 다른 방법으로 해 주세요: <command>" → the existing rework
 * - [작업 빼기]: skip the task
 * Shown on the agent panel, task panel, inbox row and the Master chat
 */
export const isDenied = (task: Pick<Task, 'status' | 'reasonMsg'> | undefined): boolean => !!task && task.status === 'failed' && task.reasonMsg?.code === 'task.userDenied';

export function DeniedCard({ officeId, taskId, command, onDone }: { officeId: string; taskId: string; command: string; onDone?: (what: 'rework' | 'skip') => void }) {
  const [open, setOpen] = useState(false);
  const [text, setText] = useState(() => t('dn.prefill', { command }));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const run = async (what: 'rework' | 'skip', fn: () => Promise<unknown>) => {
    setBusy(true);
    setError(undefined);
    try {
      await fn();
      onDone?.(what);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="qc dn">
      <p className="mc-card-title">{t('dn.title')}</p>
      {command && <pre className="mc-cmd">{command}</pre>}
      <p className="mc-card-small">{t('dn.held')}</p>
      {error && (
        <p className="mc-err err-text" role="alert">
          {error}
        </p>
      )}
      {open ? (
        <form
          className="dn-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (text.trim()) void run('rework', () => askRework(officeId, taskId, text.trim()));
          }}
        >
          <textarea className="input" rows={3} value={text} maxLength={2000} onChange={(e) => setText(e.target.value)} aria-label={t('dn.another')} />
          <div className="mc-btns">
            <button type="button" className="btn sm quiet" disabled={busy} onClick={() => setOpen(false)}>
              {t('common.cancel')}
            </button>
            <button type="submit" className="btn sm primary" disabled={busy || !text.trim()}>
              {t('qc.send')}
            </button>
          </div>
        </form>
      ) : (
        <div className="mc-btns">
          <button type="button" className="btn sm" disabled={busy} onClick={() => void run('skip', () => patchOfficeTask(officeId, taskId, { status: 'skipped' }))}>
            {t('dn.skip')}
          </button>
          <button type="button" className="btn sm primary" disabled={busy} onClick={() => setOpen(true)}>
            {t('dn.another')}
          </button>
        </div>
      )}
    </div>
  );
}
