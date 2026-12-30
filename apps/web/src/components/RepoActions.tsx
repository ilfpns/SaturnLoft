import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { AgentState, GitActionKind, GitActionPreview, GitActionRequest, GitActionResult, GitActionsInfo, RepoFileChange, RepoState } from '@oma/shared';
import { useStore } from '../store.ts';
import { useEscLayer } from '../escape.ts';
import { GHOST_CLASS, useExitGhost } from '../presence.ts';
import { relTime } from '../time.ts';
import { ApiError, draftCommit, executeAction, fetchActionInfo, previewAction, setAutoFetch } from '../api.ts';
import { ACTION_LABEL, availability, CONFIRM_QUESTION, CONFIRM_UNDO, DELEGATE_PRESETS, delegateText, isDirty, prDefaults, stagedCount, withTrailer, type DelegatePreset } from '../repoActions.ts';
import { touchedBy } from '../repo.ts';
import { pushTrap, trapTab } from '../focusTrap.ts';
import { StarIcon } from './StarIcon.tsx';
import { StatusBadge } from './panel/parts.tsx';
import { detailText, locale, msgText, t } from '../i18n/index.ts';
import { tRich } from '../i18n/rich.tsx';
import { breakable } from './breakable.tsx';

// ─── 상태 (패널 하나당 하나) ─────────────────────────────────

export interface Toast {
  id: number;
  kind: 'running' | 'ok' | 'err';
  title: string;
  detail?: string;
  /** 실패한 git 출력 (펼쳐 보기) */
  output?: string;
  url?: string;
}

type Dialog =
  | { type: 'confirm'; preview: GitActionPreview }
  | { type: 'switch' }
  | { type: 'pr' }
  | { type: 'delegate'; preset?: DelegatePreset };

export interface ActionCtl {
  officeId: string;
  info: GitActionsInfo | null;
  reload: () => void;
  busy: GitActionKind | null;
  /** 미리보기 → (확인 창) → 실행. 성공하면 true */
  start: (req: GitActionRequest, opts?: StartOptions) => Promise<boolean>;
  confirm: (preview: GitActionPreview, confirmText?: string) => Promise<boolean>;
  dialog: Dialog | null;
  setDialog: (d: Dialog | null) => void;
  toasts: Toast[];
  dismiss: (id: number) => void;
  /** 커밋 작성기 (탭을 옮겨도 남게 여기 둔다) */
  message: string;
  setMessage: (m: string) => void;
  coAuthor: boolean | null;
  setCoAuthor: (on: boolean) => void;
}

let toastSeq = 0;

export interface StartOptions {
  /** 성공 토스트 없이 */
  quiet?: boolean;
  /** 미리보기 실패를 토스트 대신 여기로 (대화상자 안 오류 표시) */
  onPreviewError?: (message: string) => void;
  /** 미리보기가 통과한 직후 (대화상자 닫기) */
  onPreview?: () => void;
}

export function useActionCtl(officeId: string): ActionCtl {
  const [info, setInfo] = useState<GitActionsInfo | null>(null);
  const [busy, setBusy] = useState<GitActionKind | null>(null);
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [message, setMessage] = useState('');
  const [coAuthor, setCoAuthor] = useState<boolean | null>(null);
  const timers = useRef(new Map<number, number>());

  const reload = useCallback(() => {
    fetchActionInfo(officeId).then(setInfo, () => undefined);
  }, [officeId]);

  useEffect(() => {
    reload();
    // git 에이전트 상태·자동 fetch 기록을 따라가게 가끔 다시 읽는다
    const t = window.setInterval(reload, 10_000);
    return () => window.clearInterval(t);
  }, [reload]);
  useEffect(() => () => timers.current.forEach((t) => window.clearTimeout(t)), []);

  const dismiss = useCallback((id: number) => {
    setToasts((ts) => ts.filter((t) => t.id !== id));
    const t = timers.current.get(id);
    if (t) window.clearTimeout(t);
    timers.current.delete(id);
  }, []);

  const push = useCallback(
    (t: Omit<Toast, 'id'>, replace?: number): number => {
      const id = replace ?? ++toastSeq;
      setToasts((ts) => [...ts.filter((x) => x.id !== id), { ...t, id }].slice(-4));
      // 성공은 잠깐, 실패는 닫을 때까지
      if (t.kind === 'ok') timers.current.set(id, window.setTimeout(() => dismiss(id), 5000));
      return id;
    },
    [dismiss],
  );

  const fail = useCallback((title: string, e: unknown, replace?: number) => {
    push({ kind: 'err', title, detail: e instanceof Error ? e.message : String(e) }, replace);
  }, [push]);

  const finish = useCallback(
    (r: GitActionResult, toast: number, quiet: boolean) => {
      if (r.ok) {
        if (quiet) dismiss(toast);
        else push({ kind: 'ok', title: t('ra.done', { action: ACTION_LABEL[r.kind] }), detail: r.commit ? `${msgText(r.summaryMsg, r.summary)} · ${r.commit.slice(0, 7)}` : msgText(r.summaryMsg, r.summary), ...(r.url ? { url: r.url } : {}) }, toast);
      } else push({ kind: 'err', title: t('ra.failed', { action: ACTION_LABEL[r.kind] }), detail: r.error !== undefined ? msgText(r.errorMsg, r.error) : msgText(r.summaryMsg, r.summary), output: r.output }, toast);
      reload();
    },
    [dismiss, push, reload],
  );

  const run = useCallback(
    async (preview: GitActionPreview, confirmText: string | undefined, quiet: boolean): Promise<boolean> => {
      setBusy(preview.kind);
      const toast = push({ kind: 'running', title: t('ra.running', { action: ACTION_LABEL[preview.kind] }), detail: msgText(preview.summaryMsg, preview.summary) });
      try {
        const r = await executeAction(officeId, preview.token, confirmText);
        finish(r, toast, quiet);
        return r.ok;
      } catch (e) {
        fail(t('ra.failed', { action: ACTION_LABEL[preview.kind] }), e, toast);
        return false;
      } finally {
        setBusy(null);
      }
    },
    [officeId, push, finish, fail],
  );

  const start = useCallback(
    async (req: GitActionRequest, opts: StartOptions = {}): Promise<boolean> => {
      let preview: GitActionPreview;
      setBusy(req.kind);
      try {
        preview = await previewAction(officeId, req);
      } catch (e) {
        // 대화상자 안에서 고칠 수 있는 오류(이름 등)는 토스트 대신 그 자리에
        if (opts.onPreviewError) opts.onPreviewError(e instanceof Error ? e.message : String(e));
        else fail(t('ra.cant', { action: ACTION_LABEL[req.kind] }), e);
        return false;
      } finally {
        setBusy(null);
      }
      opts.onPreview?.();
      if (preview.needsConfirm) {
        setDialog({ type: 'confirm', preview });
        return false;
      }
      return run(preview, undefined, !!opts.quiet);
    },
    [officeId, fail, run],
  );

  const confirm = useCallback(
    async (preview: GitActionPreview, confirmText?: string) => {
      setDialog(null);
      const ok = await run(preview, confirmText, false);
      if (ok && preview.kind === 'commit') setMessage('');
      return ok;
    },
    [run],
  );

  return { officeId, info, reload, busy, start, confirm, dialog, setDialog, toasts, dismiss, message, setMessage, coAuthor, setCoAuthor };
}

// ─── 작업 막대 ───────────────────────────────────────────────

export function ActionBar({ repo, ctl, onCommit }: { repo: RepoState; ctl: ActionCtl; onCommit: () => void }) {
  const av = availability(repo, ctl.info, ctl.busy);
  const staged = stagedCount(repo);
  const btn = (key: keyof typeof av, label: ReactNode, onClick: () => void, title: string) => (
    // 이름 = 보이는 글자 (WCAG 2.5.3), 툴팁·못 누르는 이유는 설명으로 (qa-7 P2-3)
    <button type="button" className="act-btn" disabled={!av[key].ok} title={av[key].ok ? title : av[key].reason} onClick={onClick}>
      {label}
    </button>
  );
  return (
    <div className="act-bar" role="toolbar" aria-label={t('ra.toolbar')}>
      {btn('fetch', <>⟳ {t('act.fetch')}</>, () => void ctl.start({ kind: 'fetch' }), t('ra.fetchTip'))}
      {btn('switch', <>⎇ {t('ra.branch')}</>, () => ctl.setDialog({ type: 'switch' }), t('ra.switchTip'))}
      {btn('commit', <>● {t('act.commit')}{staged > 0 && <span className="act-n">{staged}</span>}</>, onCommit, t('ra.commitTip'))}
      {btn('push', <>↑ {t('act.push')}{!!repo.ahead && <span className="act-n">{repo.ahead}</span>}</>, () => void ctl.start({ kind: 'push' }), t('ra.pushTip'))}
      {btn('pr', <>⇄ PR</>, () => ctl.setDialog({ type: 'pr' }), t('ra.prTip'))}
      {btn('delegate', <>✉ {t('ra.ask')}</>, () => ctl.setDialog({ type: 'delegate' }), t('ra.delegateTip', { name: ctl.info?.gitAgent?.name ?? t('ra.gitAgent') }))}
    </div>
  );
}

// ─── 변경 탭: 스테이징 체크박스 · 커밋 작성기 ───────────────────

export function StageBox({ change, ctl }: { change: RepoFileChange; ctl: ActionCtl }) {
  const staged = change.group === 'staged';
  return (
    <input
      type="checkbox"
      className="stage-box"
      checked={staged}
      disabled={!!ctl.busy}
      aria-label={`${change.path} ${staged ? t('act.unstage') : t('act.stage')}`}
      title={staged ? t('ra.unstageTip') : t('ra.stageTip')}
      onChange={() => void ctl.start({ kind: staged ? 'unstage' : 'stage', paths: [change.path] }, { quiet: true })}
      onClick={(e) => e.stopPropagation()}
    />
  );
}

/** 한 그룹 전체 스테이징/해제 */
export function StageAll({ items, ctl }: { items: RepoFileChange[]; ctl: ActionCtl }) {
  if (!items.length) return null;
  const staged = items[0]!.group === 'staged';
  return (
    <button type="button" className="link-btn" disabled={!!ctl.busy} onClick={() => void ctl.start({ kind: staged ? 'unstage' : 'stage', paths: items.map((c) => c.path) }, { quiet: true })}>
      {staged ? t('ra.unstageAll') : t('ra.stageAll')}
    </button>
  );
}

export function CommitComposer({ repo, ctl, agents, inputRef }: { repo: RepoState; ctl: ActionCtl; agents: Record<string, AgentState>; inputRef?: React.RefObject<HTMLTextAreaElement | null> }) {
  const staged = repo.changes.filter((c) => c.group === 'staged');
  const [drafting, setDrafting] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  // 기본값: 스테이징된 파일을 Claude 세션이 건드렸으면 켠다
  const touchedByClaude = useMemo(() => {
    const who = touchedBy(Object.values(agents));
    return staged.some((c) => (who.get(c.path) ?? []).some((id) => agents[id]?.source === 'claude-code'));
  }, [agents, staged]);
  const coAuthor = ctl.coAuthor ?? touchedByClaude;
  const av = availability(repo, ctl.info, ctl.busy).commit;

  const draft = async () => {
    setDrafting(true);
    setNote(null);
    try {
      const d = await draftCommit(repo.officeId);
      ctl.setMessage(withTrailer(d.message, coAuthor));
      setNote(d.source === 'llm' ? t('ra.draftLlm') : d.note ? t('ra.draftTemplateFail', { note: msgText(d.noteMsg, d.note) }) : t('ra.draftTemplate'));
    } catch (e) {
      setNote(t('ra.draftFailed', { error: (e as Error).message }));
    } finally {
      setDrafting(false);
    }
  };

  return (
    <section className="composer" aria-label={t('ra.composer')}>
      <div className="composer-head">
        <h4 className="chg-title">
          {t('act.commit')} <span className="muted">{t('ra.stagedN', { n: staged.length })}</span>
        </h4>
        <button type="button" className="btn ghost sm" onClick={() => void draft()} disabled={drafting || !staged.length} title={staged.length ? t('ra.draftTip') : t('ra.noStaged')}>
          {drafting ? t('common.creating') : `✎ ${t('ra.draft')}`}
        </button>
      </div>
      <textarea
        ref={inputRef}
        className="input composer-msg"
        rows={4}
        placeholder={t('ra.msgPh')}
        value={ctl.message}
        onChange={(e) => ctl.setMessage(e.target.value)}
        aria-label={t('ra.msgLabel')}
      />
      {ctl.info?.draftProvider && <p className="note small muted">{t('ra.draftPrivacy', { provider: ctl.info.draftProvider })}</p>}
      {note && <p className="note small">{note}</p>}
      <div className="composer-foot">
        <label className="check">
          <input
            type="checkbox"
            checked={coAuthor}
            onChange={(e) => {
              ctl.setCoAuthor(e.target.checked);
              if (ctl.message.trim()) ctl.setMessage(withTrailer(ctl.message, e.target.checked));
            }}
          />
          Co-Authored-By: Claude
        </label>
        <button
          type="button"
          className="btn"
          disabled={!av.ok || !ctl.message.trim()}
          title={!av.ok ? av.reason : !ctl.message.trim() ? t('ra.writeMsg') : t('ra.commitConfirmTip')}
          onClick={() => void ctl.start({ kind: 'commit', message: withTrailer(ctl.message, coAuthor) })}
        >
          {t('act.commit')}…
        </button>
      </div>
    </section>
  );
}

// ─── 대화 상자 ───────────────────────────────────────────────

/** head = 제목 줄 오른쪽(닫기 왼쪽)에 둘 작은 버튼 */
export function Modal({ title, onClose, children, danger, head, className }: { title: string; onClose: () => void; children: ReactNode; danger?: boolean; head?: ReactNode; className?: string }) {
  const box = useRef<HTMLDivElement>(null);
  const back = useRef<HTMLDivElement>(null);
  // 다른 대화 상자 위에 뜨면(역할 → 삭제 확인) 덮개를 더 어둡게 — 아래 대화 상자가 뒤로 물러나 보이게 (닫히는 중인 복제본은 빼고)
  const [stacked] = useState(() => !!document.querySelector(`.modal-back:not(.${GHOST_CLASS})`));
  // 닫을 때(어느 길로든) 짧게 가라앉으며 사라진다 (brief-12 §3-3)
  useExitGhost(back);
  // Esc는 포커스가 어디 있든 맨 위 대화 상자만 닫는다
  useEscLayer(onClose);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    // 처음 포커스: 입력칸 → 주 버튼 → (아직 불러오는 중이라 아무것도 없으면) 상자 자체 — 포커스가 뒤에 남지 않게 (qa-8 P2-2).
    // 비활성 요소는 포커스를 받지 못한다 (불러오는 동안 꺼진 "시작" 버튼 → 포커스가 BODY에 남던 문제, qa-10 P2-5)
    const el = box.current;
    // a marked control wins (qa-22 N4: destructive confirms start on Cancel), else the first field / primary button
    (el?.querySelector<HTMLElement>('[data-autofocus]:not(:disabled)') ?? el?.querySelector<HTMLElement>(':is(input, textarea, select, button.primary):not(:disabled)') ?? el)?.focus();
    // Tab은 맨 위 대화 상자 안에서만 돈다 (aria-modal). 포커스가 상자 밖(BODY 등)에 있어도 상자로 데려온다
    const onKey = (e: KeyboardEvent) => {
      const boxes = document.querySelectorAll('.modal');
      if (el && boxes[boxes.length - 1] === el) trapTab(el, e);
    };
    document.addEventListener('keydown', onKey, true);
    // 덫 쌓기: 이 상자가 맨 위인 동안 아래 시트(≤700 패널)는 Tab을 건드리지 않는다 (qa-14 N1)
    const popTrap = el ? pushTrap(el) : undefined;
    return () => {
      popTrap?.();
      document.removeEventListener('keydown', onKey, true);
      prev?.focus?.();
    };
  }, []);
  return createPortal(
    <div
      ref={back}
      data-state="open"
      className={`modal-back${stacked ? ' stacked' : ''}`}
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={box}
        className={`modal ${danger ? 'modal-danger' : ''}${className ? ` ${className}` : ''}`}
        data-state="open"
        role="dialog"
        aria-modal="true"
        aria-label={title}
        tabIndex={-1}
      >
        <header className="modal-head">
          <h3>{title}</h3>
          {head ? (
            <div className="modal-head-actions">
              {head}
              <button className="close" onClick={onClose} aria-label={t('common.close')}>
                ×
              </button>
            </div>
          ) : (
            <button className="close" onClick={onClose} aria-label={t('common.close')}>
              ×
            </button>
          )}
        </header>
        {children}
      </div>
    </div>,
    document.body,
  );
}

function ConfirmDialog({ preview, ctl }: { preview: GitActionPreview; ctl: ActionCtl }) {
  const [typed, setTyped] = useState('');
  const close = () => ctl.setDialog(null);
  const need = preview.confirmText;
  const ready = need === undefined || typed === need;
  const tg = preview.target;
  const title = CONFIRM_QUESTION[preview.kind];
  const action = preview.kind === 'commit' ? t('ra.doCommit') : preview.kind === 'push' ? t('ra.doPush') : preview.kind === 'pr' ? t('act.pr') : t('ra.run');
  return (
    <Modal title={title} onClose={close} danger={need !== undefined}>
      <p className="modal-summary">{msgText(preview.summaryMsg, preview.summary)}</p>
      {preview.kind === 'push' && tg && (
        <dl className="modal-kv">
          <dt>{t('ra.remote')}</dt>
          <dd className="mono-sm">{tg.remote}</dd>
          <dt>{t('ra.targetBranch')}</dt>
          <dd className="mono-sm">
            {tg.branch}
            {tg.setUpstream && <span className="muted small"> ({t('ra.setUpstream')})</span>}
          </dd>
        </dl>
      )}
      {preview.kind === 'commit' && tg?.branch && (
        <dl className="modal-kv">
          <dt>{t('ra.branch')}</dt>
          <dd className="mono-sm">{tg.branch}</dd>
        </dl>
      )}
      {preview.kind === 'pr' && tg && (
        <dl className="modal-kv">
          <dt>{t('ra.branch')}</dt>
          <dd className="mono-sm">
            {tg.branch} → {tg.base}
          </dd>
          <dt>{t('ra.title')}</dt>
          <dd>{preview.message}</dd>
        </dl>
      )}
      {preview.files && (
        <>
          <h4 className="modal-sub">{t('ra.filesToCommit', { n: preview.files.length })}</h4>
          <ul className="modal-list">
            {preview.files.map((f) => (
              <li key={f.path}>
                <span className={`chg-st st-${f.status === '?' ? 'new' : f.status}`}>{f.status}</span>
                <span className="mono-sm trunc">{f.path}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {preview.kind === 'commit' && preview.message && (
        <>
          <h4 className="modal-sub">{t('ra.message')}</h4>
          <pre className="modal-pre">{preview.message}</pre>
        </>
      )}
      {preview.commits && preview.commits.length > 0 && (
        <>
          <h4 className="modal-sub">{t('ra.commitsToPush', { n: preview.commits.length })}</h4>
          <ul className="modal-list">
            {preview.commits.map((c) => (
              <li key={c.sha}>
                <span className="mono-sm muted">{c.short}</span>
                <span className="trunc">{c.subject}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {preview.kind === 'pr' && preview.body !== undefined && (
        <>
          <h4 className="modal-sub">{t('ra.body')}</h4>
          <pre className="modal-pre">{preview.body}</pre>
        </>
      )}
      {need !== undefined && (
        <div className="danger-box" role="alert">
          <b>{t('ra.dangerTitle', { branch: need })}</b> {t('ra.dangerBody')}
          <label className="danger-input">
            <span>
              {tRich('ra.typeToConfirm', { branch: need })}
            </span>
            <input className="input mono-sm" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} aria-label={t('ra.typeBranch')} />
          </label>
        </div>
      )}
      <p className="modal-cmd mono-sm breakable" title={t('ra.command')}>
        $ {breakable(msgText(preview.commandMsg, preview.command))}
      </p>
      {/* 되돌릴 수 있는지 (기본 브랜치 경고 상자가 이미 말하면 생략) */}
      {need === undefined && <p className="ez-dim confirm-note">{CONFIRM_UNDO[preview.kind]}</p>}
      <footer className="modal-foot">
        <button type="button" className="btn ghost" onClick={close}>
          {t('common.cancel')}
        </button>
        <button type="button" className={`btn primary ${need !== undefined ? 'btn-danger' : ''}`} disabled={!ready} onClick={() => void ctl.confirm(preview, need === undefined ? undefined : typed)}>
          {action}
        </button>
      </footer>
    </Modal>
  );
}

function SwitchDialog({ repo, ctl }: { repo: RepoState; ctl: ActionCtl }) {
  const others = repo.branches.filter((b) => !b.current);
  const [target, setTarget] = useState(others[0]?.name ?? '');
  const [name, setName] = useState('');
  /** 새 브랜치 이름 오류 (대화상자를 닫지 않고 입력한 이름을 그대로 둔다) */
  const [nameError, setNameError] = useState<string | null>(null);
  const dirty = isDirty(repo);
  const close = () => ctl.setDialog(null);
  const go = async (req: GitActionRequest) => {
    close();
    await ctl.start(req);
  };
  const create = async (branch: string) => {
    setNameError(null);
    await ctl.start({ kind: 'branch', name: branch }, { onPreviewError: setNameError, onPreview: close });
  };
  return (
    <Modal title={t('ra.branch')} onClose={close}>
      <p className="modal-summary">
        {t('ra.currentBranch')} <b className="mono-sm">{repo.branch ?? t('act.detached')}</b>
      </p>
      <h4 className="modal-sub">{t('ra.switchOther')}</h4>
      {dirty ? (
        <p className="note err-text">{t('ra.dirtyCantSwitch')}</p>
      ) : !others.length ? (
        <p className="note">{t('ra.noOtherBranches')}</p>
      ) : (
        <div className="modal-row">
          <select className="select mono-sm" value={target} onChange={(e) => setTarget(e.target.value)} aria-label={t('ra.branchToSwitch')}>
            {others.map((b) => (
              <option key={b.name} value={b.name}>
                {b.name}
              </option>
            ))}
          </select>
          <button type="button" className="btn" disabled={!target} onClick={() => void go({ kind: 'switch', branch: target })}>
            {t('ra.switch')}
          </button>
        </div>
      )}
      <h4 className="modal-sub">{t('ra.newAndSwitch')}</h4>
      <form
        className="modal-row"
        onSubmit={(e) => {
          e.preventDefault();
          if (name.trim()) void create(name.trim());
        }}
      >
        <input
          className="input mono-sm"
          placeholder="feat/my-change"
          value={name}
          onChange={(e) => {
            setName(e.target.value);
            setNameError(null);
          }}
          aria-label={t('ra.newBranchName')}
          aria-invalid={nameError ? true : undefined}
          aria-describedby={nameError ? 'branch-name-error' : undefined}
          spellCheck={false}
        />
        <button type="submit" className="btn" disabled={!name.trim() || ctl.busy === 'branch'}>
          {t('common.create')}
        </button>
      </form>
      {nameError && (
        <p id="branch-name-error" className="note err-text" role="alert">
          {nameError}
        </p>
      )}
      <p className="note small">{t('ra.newBranchNote')}</p>
    </Modal>
  );
}

function PrDialog({ repo, ctl }: { repo: RepoState; ctl: ActionCtl }) {
  const d = useMemo(() => prDefaults(repo), [repo.officeId]); // eslint-disable-line react-hooks/exhaustive-deps
  const [title, setTitle] = useState(d.title);
  const [body, setBody] = useState(d.body);
  const [base, setBase] = useState(d.base);
  const bases = [...new Set([d.base, ...repo.branches.filter((b) => !b.current).map((b) => b.name)])];
  const close = () => ctl.setDialog(null);
  return (
    <Modal title={t('act.pr')} onClose={close}>
      <form
        className="modal-form"
        onSubmit={(e) => {
          e.preventDefault();
          close();
          void ctl.start({ kind: 'pr', title, body, base });
        }}
      >
        <label>
          {t('ra.title')}
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={256} />
        </label>
        <label>
          {t('ra.body')}
          <textarea className="input" rows={6} value={body} onChange={(e) => setBody(e.target.value)} />
        </label>
        <p className="note small">{t('ra.prFooterNote')}</p>
        <label>
          {t('ra.baseBranch')}
          <select className="select mono-sm" value={base} onChange={(e) => setBase(e.target.value)}>
            {bases.map((b) => (
              <option key={b} value={b}>
                {b}
              </option>
            ))}
          </select>
        </label>
        <p className="modal-summary">
          <span className="mono-sm">{repo.branch}</span> → <span className="mono-sm">{base}</span>
        </p>
        <footer className="modal-foot">
          <button type="button" className="btn ghost" onClick={close}>
            {t('common.cancel')}
          </button>
          <button type="submit" className="btn primary" disabled={!title.trim()}>
            {t('ra.nextConfirm')}
          </button>
        </footer>
      </form>
    </Modal>
  );
}

function DelegateDialog({ repo, ctl, initial = 'commit' }: { repo: RepoState; ctl: ActionCtl; initial?: DelegatePreset }) {
  const ga = ctl.info?.gitAgent;
  const agent = useStore((s) => (ga ? s.agents[ga.id] : undefined));
  const [preset, setPreset] = useState<DelegatePreset>(initial);
  const [text, setText] = useState(() => delegateText(initial, repo));
  const close = () => ctl.setDialog(null);
  return (
    <Modal title={t('ra.askGitAgent')} onClose={close}>
      {ga ? (
        <div className="delegate-agent">
          {agent && <StarIcon agent={agent} size={24} />}
          <b>{ga.name}</b>
          {agent ? <StatusBadge status={agent.status} size="sm" /> : <span className="muted small">{ga.status}</span>}
          {agent?.detail && <span className="muted small trunc">{detailText(agent.detail)}</span>}
        </div>
      ) : (
        <p className="note err-text">{t('ra.noGitAgent')}</p>
      )}
      <p className="note small">{t('ra.delegateNote')}</p>
      <div className="dl-seg" role="radiogroup" aria-label={t('ra.askKind')}>
        {DELEGATE_PRESETS.map((p) => (
          <button
            key={p.id}
            type="button"
            role="radio"
            aria-checked={preset === p.id}
            className={`dl-seg-btn ${preset === p.id ? 'on' : ''}`}
            onClick={() => {
              setPreset(p.id);
              setText(delegateText(p.id, repo));
            }}
          >
            {p.label}
          </button>
        ))}
      </div>
      <textarea className="input" rows={4} value={text} onChange={(e) => setText(e.target.value)} aria-label={t('ra.askText')} maxLength={4000} />
      <footer className="modal-foot">
        <button type="button" className="btn ghost" onClick={close}>
          {t('common.cancel')}
        </button>
        <button
          type="button"
          className="btn primary"
          disabled={!ga || !text.trim()}
          onClick={() => {
            close();
            void ctl.start({ kind: 'delegate', request: text });
          }}
        >
          {t('ra.send')}
        </button>
      </footer>
    </Modal>
  );
}

export function ActionDialogs({ repo, ctl }: { repo: RepoState; ctl: ActionCtl }) {
  const d = ctl.dialog;
  if (!d) return null;
  if (d.type === 'confirm') return <ConfirmDialog key={d.preview.token} preview={d.preview} ctl={ctl} />;
  if (d.type === 'switch') return <SwitchDialog repo={repo} ctl={ctl} />;
  if (d.type === 'pr') return <PrDialog repo={repo} ctl={ctl} />;
  return <DelegateDialog repo={repo} ctl={ctl} {...(d.preset ? { initial: d.preset } : {})} />;
}

// ─── 알림 · 기록 ─────────────────────────────────────────────

export function ActionToasts({ ctl }: { ctl: ActionCtl }) {
  if (!ctl.toasts.length) return null;
  return (
    <div className="act-toasts" aria-live="polite">
      {ctl.toasts.map((n) => (
        <div key={n.id} className={`act-toast t-${n.kind}`} role={n.kind === 'err' ? 'alert' : 'status'}>
          <div className="act-toast-top">
            <span aria-hidden>{n.kind === 'running' ? '…' : n.kind === 'ok' ? '✓' : '✕'}</span>
            <b>{n.title}</b>
            {n.kind !== 'running' && (
              <button className="close" onClick={() => ctl.dismiss(n.id)} aria-label={t('ra.closeToast')}>
                ×
              </button>
            )}
          </div>
          {n.detail && <div className="small">{n.detail}</div>}
          {n.url && (
            <a href={n.url} target="_blank" rel="noreferrer" className="small">
              {n.url} ↗
            </a>
          )}
          {n.output && (
            <details>
              <summary className="small">{t('ra.gitOutput')}</summary>
              <pre className="act-out">{n.output}</pre>
            </details>
          )}
        </div>
      ))}
    </div>
  );
}

export function ActionLog({ ctl, now }: { ctl: ActionCtl; now: number }) {
  const log = ctl.info?.log ?? [];
  if (!log.length) return <p className="note">{t('ra.noLog')}</p>;
  return (
    <ol className="act-log">
      {log.slice(0, 20).map((e, i) => (
        <li key={`${e.ts}-${i}`} className={e.ok ? '' : 'fail'}>
          <span className={`act-log-st ${e.ok ? 'ok' : 'err'}`} aria-label={e.ok ? t('ra.ok') : t('ra.fail')}>
            {e.ok ? '✓' : '✕'}
          </span>
          <span className="act-log-main">
            <span>
              <b>{ACTION_LABEL[e.action]}</b> {msgText(e.summaryMsg, e.summary)}
            </span>
            {(e.commit || e.url || e.error) && (
              <span className="muted small">
                {e.commit && <span className="mono-sm">{e.commit.slice(0, 7)} </span>}
                {e.url && (
                  <a href={e.url} target="_blank" rel="noreferrer">
                    {e.url.replace(/^https:\/\/github\.com\//, '')} ↗
                  </a>
                )}
                {e.error && <span className="err-text">{msgText(e.errorMsg, e.error)}</span>}
              </span>
            )}
          </span>
          <span className="muted small" title={new Date(e.ts).toLocaleString(locale())}>
            {relTime(e.ts, now)}
          </span>
        </li>
      ))}
    </ol>
  );
}

export function AutoFetchToggle({ ctl }: { ctl: ActionCtl }) {
  const on = ctl.info?.autoFetch ?? false;
  const [pending, setPending] = useState(false);
  return (
    <label className="check small" title={t('ra.autoFetchTip')}>
      <input
        type="checkbox"
        checked={on}
        disabled={pending || !ctl.info}
        onChange={async (e) => {
          setPending(true);
          try {
            await setAutoFetch(ctl.officeId, e.target.checked);
          } catch (err) {
            alertLess(err);
          } finally {
            setPending(false);
            ctl.reload();
          }
        }}
      />
      {t('ra.autoFetch')}
    </label>
  );
}

/** 토글 실패는 조용히 콘솔에만 (다음 reload에서 원래 값으로 돌아온다) */
function alertLess(err: unknown): void {
  console.warn('[oma] auto-fetch toggle failed', err instanceof ApiError ? `${err.status} ${err.message}` : err);
}
