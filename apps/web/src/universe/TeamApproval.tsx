import { useState } from 'react';
import type { TeamRoleSummary } from '@oma/shared';
import { approveTeam } from '../api.ts';
import { t } from '../i18n/index.ts';
import { pathWords } from './MasterCards.tsx';

/**
 * dev2-56 (qa-38 B1, master decision): a team made outside the app whose role files were never OK'd gets no work until the
 * user says so. One plain card, in the Master chat and the inbox: "이 팀에 일을 맡길까요?", each role and what it may do (git
 * write stands out). [맡기기] approves the team (the same D78 store as the wizard / "Reconnect as it is"); [취소] leaves the
 * goal waiting (the card folds to one line, the inbox keeps the item)
 */
export function roleLines(r: Pick<TeamRoleSummary, 'write' | 'git' | 'paths' | 'orchestrator'>): { text: string; warn?: boolean }[] {
  const out: { text: string; warn?: boolean }[] = [];
  if (r.orchestrator) out.push({ text: t('ta2.lead') });
  out.push({ text: r.write ? (r.paths.some((p) => !p.startsWith('!')) ? t('mc.roleWrites', { paths: pathWords(r.paths) }) : t('ta2.writesAll')) : t('mc.roleReadOnly') });
  if (r.git === 'write') out.push({ text: t('ta2.gitWrite'), warn: true });
  else if (r.git === 'read') out.push({ text: t('ta2.gitRead') });
  return out;
}

export function TeamApprovalCard({ officeId, prefix, roles, done }: { officeId: string; prefix?: string | undefined; roles: readonly TeamRoleSummary[]; done?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [later, setLater] = useState(false);
  if (done) return <p className="mc-card-note">{t('ta2.approved')}</p>;
  if (later)
    return (
      <p className="mc-card-note">
        {t('ta2.later')}{' '}
        <button type="button" className="link-btn" onClick={() => setLater(false)}>
          {t('ta2.again')}
        </button>
      </p>
    );
  const ok = async () => {
    setBusy(true);
    setError(undefined);
    try {
      await approveTeam(officeId);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="mc-card ta2-card" role="group" aria-label={t('ta2.title')}>
      <p className="mc-card-title">
        <b>{t('ta2.title')}</b>
      </p>
      <p className="mc-card-note">{t('ta2.why')}</p>
      <ul className="mc-roles">
        {roles.map((r) => (
          <li key={r.name} className="mc-role">
            <p className="mc-role-name">
              <b>{prefix ? `${prefix}-${r.name}` : r.name}</b>
            </p>
            <ul className="mc-card-list plain">
              {roleLines(r).map((l) => (
                <li key={l.text} className={l.warn ? 'warn-text' : undefined}>
                  {l.text}
                </li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
      {error && <p className="mc-err">{error}</p>}
      <div className="mc-btns">
        <button type="button" className="btn sm ghost" disabled={busy} onClick={() => setLater(true)}>
          {t('common.cancel')}
        </button>
        <button type="button" className="btn sm primary" disabled={busy} onClick={() => void ok()}>
          {t('ta2.entrust')}
        </button>
      </div>
    </div>
  );
}
