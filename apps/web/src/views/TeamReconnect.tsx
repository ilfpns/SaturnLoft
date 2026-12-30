import { useEffect, useRef, useState } from 'react';
import type { TeamChange } from '@oma/shared';
import { ApiError, approveTeam, cancelAutoStart, fetchAutoStart } from '../api.ts';
import { useStore } from '../store.ts';
import { RoleChangeReview } from './ChangeReview.tsx';
import { t, type Key } from '../i18n/index.ts';

/**
 * D78 "reconnect without asking again" (plan-11 §5.5, dev-79) on the web:
 * - ReconnectNotice (app-wide): the server reconnected an approved team by itself → "에이전트 팀을 다시 연결했어요 [멈추기]"
 * - TeamChangeCard (Tasks): the team got more power since it was approved → only those changes, asked once
 *   (same shape as dev-77's change review: [Show changes] · [Not now] (recommended) · [Reconnect as it is] after a confirm)
 */

/** dev3-52: a task waits because the approved team changed (server reason code, D78) */
export const TEAM_APPROVAL_CODE = 'task.roleNeedsApproval';
const TEAM_CHANGE_EVENT = 'oma:team-change';

/** "Review the team change" from a waiting task: the Tasks board's team-change card opens its list and takes focus */
export function showTeamChange(officeId: string): void {
  useStore.getState().openTask(officeId);
  // the board (and its card) may mount after this click → tell it on the next frames
  setTimeout(() => window.dispatchEvent(new CustomEvent(TEAM_CHANGE_EVENT, { detail: officeId })), 0);
}

/** dev3-55: the D78 card keeps only changes no role-trust card covers (a prefix / repo change has no role and always stays) */
export const uncoveredChanges = (changes: readonly TeamChange[], covered: readonly string[]): TeamChange[] => changes.filter((c) => !c.role || !covered.includes(c.role));

/** how recent a reconnect must be to still be news when the page opens */
const FRESH_MS = 2 * 60_000;

export function ReconnectNotice() {
  const runtimes = useStore((s) => s.runtimes);
  const agents = useStore((s) => s.agents);
  const seen = useRef(new Set<string>());
  const [cards, setCards] = useState<{ officeId: string; at: number }[]>([]);
  useEffect(() => {
    const fresh: { officeId: string; at: number }[] = [];
    for (const r of Object.values(runtimes)) {
      if (!r.reconnectedAt || Date.now() - r.reconnectedAt > FRESH_MS) continue;
      const key = `${r.officeId}:${r.reconnectedAt}`;
      if (seen.current.has(key)) continue;
      seen.current.add(key);
      fresh.push({ officeId: r.officeId, at: r.reconnectedAt });
    }
    if (fresh.length) setCards((c) => [...c.filter((x) => !fresh.some((f) => f.officeId === x.officeId)), ...fresh]);
  }, [runtimes]);
  useEffect(() => {
    if (!cards.length) return;
    const id = setTimeout(() => setCards([]), 12_000);
    return () => clearTimeout(id);
  }, [cards]);
  if (!cards.length) return null;
  const close = (officeId: string) => setCards((c) => c.filter((x) => x.officeId !== officeId));
  const nameOf = (id: string) => Object.values(agents).find((a) => a.office?.id === id)?.office?.name;
  return (
    <div className="takeover-notice-stack reconnect-stack">
      {cards.map((c) => (
        <div key={c.officeId} className="takeover-notice reconnect-notice" role="status">
          {nameOf(c.officeId) && <b className="tk-project">{nameOf(c.officeId)}</b>}
          <p>{t('rc.reconnected')}</p>
          <button
            type="button"
            className="btn sm"
            onClick={() =>
              void cancelAutoStart(c.officeId).then(
                () => (useStore.getState().notify(t('rc.stopped')), close(c.officeId)),
                (e: unknown) => (useStore.getState().notify(e instanceof ApiError && e.status === 409 ? t('rc.alreadyUp') : (e as Error).message), close(c.officeId)),
              )
            }
          >
            {t('rc.stop')}
          </button>
          <button type="button" className="icon-btn" aria-label={t('common.close')} onClick={() => close(c.officeId)}>
            ×
          </button>
        </div>
      ))}
    </div>
  );
}

/** one change in words ("dev · git access: none → write") */
export function teamChangeText(c: TeamChange): string {
  if (c.kind === 'prefix') return t('rc.chPrefix', { from: c.from ?? '', to: c.to ?? '' });
  if (c.kind === 'added') return t('rc.chAdded', { role: c.role });
  if (c.kind === 'removed') return t('rc.chRemoved', { role: c.role });
  return t('rc.chField', { role: c.role, field: t(`rc.f.${c.field ?? 'kind'}` as Key), from: c.from ?? '', to: c.to ?? '' });
}

/** the weaker changes in a short list for the one-line summary */
export const teamWeakerList = (changes: readonly TeamChange[]) =>
  changes
    .filter((c) => c.weaker)
    .map((c) => (c.kind === 'added' ? t('rc.sumAdded', { role: c.role }) : c.kind === 'prefix' ? t('rc.sumPrefix') : t('rc.sumField', { role: c.role, field: t(`rc.f.${c.field ?? 'kind'}` as Key) })))
    .join(', ');

export function TeamChangeCard({ officeId, onToast }: { officeId: string; onToast: (text: string, kind: 'ok' | 'warn' | 'err') => void }) {
  const [changes, setChanges] = useState<TeamChange[] | null>(null);
  // dev3-55: roles whose file changed outside the app — their role-trust card carries their part of the change
  const [covered, setCovered] = useState<string[]>([]);
  const [reload, setReload] = useState(0);
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  // qa-29 C4: the confirm takes focus (its safe button), Esc goes back, and focus returns to [Reconnect as it is]
  const cancelRef = useRef<HTMLButtonElement>(null);
  const reconnectRef = useRef<HTMLButtonElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const wasConfirm = useRef(false);
  // dev3-52: "Review the team change" from a task → show the list here, scrolled into view
  const [asked, setAsked] = useState(0);
  useEffect(() => {
    const on = (e: Event) => {
      if ((e as CustomEvent<string>).detail !== officeId) return;
      setDismissed(false);
      setOpen(true);
      setAsked((n) => n + 1);
    };
    window.addEventListener(TEAM_CHANGE_EVENT, on);
    return () => window.removeEventListener(TEAM_CHANGE_EVENT, on);
  }, [officeId]);
  useEffect(() => {
    if (!asked || !cardRef.current) return;
    cardRef.current.scrollIntoView({ block: 'nearest' });
    cardRef.current.querySelector<HTMLButtonElement>('button')?.focus();
  }, [asked, changes]);
  useEffect(() => {
    if (confirm) cancelRef.current?.focus();
    else if (wasConfirm.current) reconnectRef.current?.focus();
    wasConfirm.current = confirm;
  }, [confirm]);
  useEffect(() => {
    let alive = true;
    setDismissed(false);
    const load = () =>
      fetchAutoStart(officeId).then(
        (s) => {
          if (!alive) return;
          setChanges(s.team?.state === 'changed' ? s.team.changes : null);
          setCovered(s.team?.state === 'changed' ? (s.roleTrust ?? []) : []);
        },
        () => undefined,
      );
    void load();
    const id = setInterval(load, 15_000);
    return () => {
      alive = false;
      clearInterval(id);
    };
  }, [officeId, reload]);
  if (!changes) return null;
  // one card per change (dev3-55): what a role-trust card covers is shown and decided there; the rest stays on this card
  const roleCards = covered.map((role) => <RoleChangeReview key={role} officeId={officeId} role={role} onToast={onToast} onDone={() => setReload((n) => n + 1)} />);
  const rest = uncoveredChanges(changes, covered);
  if (dismissed || !rest.some((c) => c.weaker)) return roleCards.length ? <>{roleCards}</> : null;
  const weaker = teamWeakerList(rest);
  const approve = async () => {
    setBusy(true);
    try {
      await approveTeam(officeId);
      onToast(t('rc.approved'), 'ok');
      setChanges(null);
    } catch (e) {
      onToast(t('ts.holdFailed', { error: (e as Error).message }), 'err');
    } finally {
      setBusy(false);
      setConfirm(false);
    }
  };
  return (
    <div ref={cardRef} className="rt-warn cr-card team-change" role="status">
      <p className="cr-line">
        <b>{t('rc.changedTitle')}</b> — <span className="cr-weaker">{t('rc.changedWeaker', { list: weaker })}</span>
      </p>
      {open && (
        <ul className="cr-list">
          {rest.map((c, i) => (
            <li key={i} className={c.weaker ? 'weaker' : ''}>
              {teamChangeText(c)}
            </li>
          ))}
        </ul>
      )}
      {confirm ? (
        <div
          className="cr-confirm"
          role="alertdialog"
          aria-modal="false"
          aria-labelledby={`rc-confirm-${officeId}`}
          onKeyDown={(e) => {
            if (e.key === 'Escape' && !busy) {
              e.stopPropagation();
              setConfirm(false);
            }
          }}
        >
          <p id={`rc-confirm-${officeId}`}>{t('rc.confirm', { list: weaker })}</p>
          <div className="cr-btns">
            <button ref={cancelRef} type="button" className="btn sm" disabled={busy} onClick={() => setConfirm(false)}>
              {t('cr.cancel')}
            </button>
            <button type="button" className="btn sm danger" disabled={busy} onClick={() => void approve()}>
              {t('rc.confirmYes')}
            </button>
          </div>
        </div>
      ) : (
        <div className="cr-btns">
          <button type="button" className="btn sm ghost" aria-expanded={open} onClick={() => setOpen((o) => !o)}>
            {open ? t('cr.hide') : t('cr.view')}
          </button>
          <button type="button" className="btn sm primary" title={t('rc.notNowTip')} onClick={() => setDismissed(true)}>
            {t('rc.notNow')}
          </button>
          <button ref={reconnectRef} type="button" className="btn sm" disabled={busy} onClick={() => setConfirm(true)}>
            {t('rc.reconnect')}
          </button>
        </div>
      )}
    </div>
  );
}
