import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import type { AgentState, GitActionKind, GitActionPreview, GitActionRequest, GitActionResult, GitActionsInfo, RepoFileChange, RepoState } from '@oma/shared';
import { useStore } from '../store.ts';
import { relTime } from '../time.ts';
import { ApiError, draftCommit, executeAction, fetchActionInfo, previewAction, setAutoFetch } from '../api.ts';
import { ACTION_LABEL, availability, DELEGATE_PRESETS, delegateText, isDirty, prDefaults, stagedCount, withTrailer, type DelegatePreset } from '../repoActions.ts';
import { touchedBy } from '../repo.ts';
import { AgentAvatar } from './AgentAvatar.tsx';
import { StatusBadge } from './panel/parts.tsx';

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
  | { type: 'delegate' };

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
        else push({ kind: 'ok', title: `${ACTION_LABEL[r.kind]} 완료`, detail: r.commit ? `${r.summary} · ${r.commit.slice(0, 7)}` : r.summary, ...(r.url ? { url: r.url } : {}) }, toast);
      } else push({ kind: 'err', title: `${ACTION_LABEL[r.kind]} 실패`, detail: r.error ?? r.summary, output: r.output }, toast);
      reload();
    },
    [dismiss, push, reload],
  );

  const run = useCallback(
    async (preview: GitActionPreview, confirmText: string | undefined, quiet: boolean): Promise<boolean> => {
      setBusy(preview.kind);
      const toast = push({ kind: 'running', title: `${ACTION_LABEL[preview.kind]} 실행 중…`, detail: preview.summary });
      try {
        const r = await executeAction(officeId, preview.token, confirmText);
        finish(r, toast, quiet);
        return r.ok;
      } catch (e) {
        fail(`${ACTION_LABEL[preview.kind]} 실패`, e, toast);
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
        else fail(`${ACTION_LABEL[req.kind]}: 할 수 없습니다`, e);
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
    <button type="button" className="act-btn" disabled={!av[key].ok} title={av[key].ok ? title : av[key].reason} aria-label={typeof label === 'string' ? label : title} onClick={onClick}>
      {label}
    </button>
  );
  return (
    <div className="act-bar" role="toolbar" aria-label="저장소 작업">
      {btn('fetch', <>⟳ 가져오기</>, () => void ctl.start({ kind: 'fetch' }), 'git fetch --prune — 원격 정보만 가져옵니다 (작업 트리는 그대로)')}
      {btn('switch', <>⎇ 브랜치</>, () => ctl.setDialog({ type: 'switch' }), '브랜치 전환 · 새 브랜치')}
      {btn('commit', <>● 커밋{staged > 0 && <span className="act-n">{staged}</span>}</>, onCommit, '스테이징된 파일을 커밋 (확인 창)')}
      {btn('push', <>↑ 푸시{!!repo.ahead && <span className="act-n">{repo.ahead}</span>}</>, () => void ctl.start({ kind: 'push' }), '원격으로 보내기 (확인 창)')}
      {btn('pr', <>⇄ PR</>, () => ctl.setDialog({ type: 'pr' }), 'GitHub PR 만들기 (확인 창)')}
      {btn('delegate', <>✉ 부탁</>, () => ctl.setDialog({ type: 'delegate' }), `직접 실행하지 않고 ${ctl.info?.gitAgent?.name ?? 'git 에이전트'}에게 부탁`)}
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
      aria-label={`${change.path} ${staged ? '스테이징 해제' : '스테이징'}`}
      title={staged ? '스테이징 해제 (git restore --staged)' : '스테이징 (git add)'}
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
      {staged ? '모두 해제' : '모두 스테이징'}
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
      setNote(d.source === 'llm' ? 'API 키 연결(LLM)로 만든 초안입니다. 고쳐서 쓰세요.' : `파일 목록으로 만든 템플릿입니다${d.note ? ` (LLM 실패: ${d.note})` : ''}.`);
    } catch (e) {
      setNote(`초안을 만들지 못했습니다: ${(e as Error).message}`);
    } finally {
      setDrafting(false);
    }
  };

  return (
    <section className="composer" aria-label="커밋 작성">
      <div className="composer-head">
        <h4 className="chg-title">
          커밋 <span className="muted">스테이징 {staged.length}</span>
        </h4>
        <button type="button" className="btn ghost sm" onClick={() => void draft()} disabled={drafting || !staged.length} title={staged.length ? '스테이징된 변경으로 메시지 초안 만들기' : '스테이징된 파일이 없습니다'}>
          {drafting ? '만드는 중…' : '✎ 초안'}
        </button>
      </div>
      <textarea
        ref={inputRef}
        className="input composer-msg"
        rows={4}
        placeholder="커밋 메시지 (첫 줄 = 제목)"
        value={ctl.message}
        onChange={(e) => ctl.setMessage(e.target.value)}
        aria-label="커밋 메시지"
      />
      {ctl.info?.draftProvider && <p className="note small muted">초안을 만들면 스테이징된 변경(최대 12KB)이 {ctl.info.draftProvider}로 전송됩니다 (.env·키 파일 내용은 빼고 보냅니다).</p>}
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
          title={!av.ok ? av.reason : !ctl.message.trim() ? '메시지를 쓰세요' : '확인 창에서 파일과 메시지를 확인한 뒤 커밋합니다'}
          onClick={() => void ctl.start({ kind: 'commit', message: withTrailer(ctl.message, coAuthor) })}
        >
          커밋…
        </button>
      </div>
    </section>
  );
}

// ─── 대화 상자 ───────────────────────────────────────────────

export function Modal({ title, onClose, children, danger }: { title: string; onClose: () => void; children: ReactNode; danger?: boolean }) {
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const prev = document.activeElement as HTMLElement | null;
    box.current?.querySelector<HTMLElement>('input, textarea, select, button.primary')?.focus();
    return () => prev?.focus?.();
  }, []);
  return createPortal(
    <div
      className="modal-back"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        ref={box}
        className={`modal ${danger ? 'modal-danger' : ''}`}
        role="dialog"
        aria-modal="true"
        aria-label={title}
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            e.nativeEvent.stopImmediatePropagation();
            onClose();
          }
        }}
      >
        <header className="modal-head">
          <h3>{title}</h3>
          <button className="close" onClick={onClose} aria-label="닫기">
            ×
          </button>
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
  const t = preview.target;
  const title = preview.kind === 'commit' ? '커밋 확인' : preview.kind === 'push' ? '푸시 확인' : preview.kind === 'pr' ? 'PR 만들기 확인' : `${ACTION_LABEL[preview.kind]} 확인`;
  const action = preview.kind === 'commit' ? '커밋하기' : preview.kind === 'push' ? '푸시하기' : preview.kind === 'pr' ? 'PR 만들기' : '실행';
  return (
    <Modal title={title} onClose={close} danger={need !== undefined}>
      <p className="modal-summary">{preview.summary}</p>
      {preview.kind === 'push' && t && (
        <dl className="modal-kv">
          <dt>원격</dt>
          <dd className="mono-sm">{t.remote}</dd>
          <dt>대상 브랜치</dt>
          <dd className="mono-sm">
            {t.branch}
            {t.setUpstream && <span className="muted small"> (새로 만들고 upstream으로 연결)</span>}
          </dd>
        </dl>
      )}
      {preview.kind === 'commit' && t?.branch && (
        <dl className="modal-kv">
          <dt>브랜치</dt>
          <dd className="mono-sm">{t.branch}</dd>
        </dl>
      )}
      {preview.kind === 'pr' && t && (
        <dl className="modal-kv">
          <dt>브랜치</dt>
          <dd className="mono-sm">
            {t.branch} → {t.base}
          </dd>
          <dt>제목</dt>
          <dd>{preview.message}</dd>
        </dl>
      )}
      {preview.files && (
        <>
          <h4 className="modal-sub">커밋할 파일 {preview.files.length}개</h4>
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
          <h4 className="modal-sub">메시지</h4>
          <pre className="modal-pre">{preview.message}</pre>
        </>
      )}
      {preview.commits && preview.commits.length > 0 && (
        <>
          <h4 className="modal-sub">보낼 커밋 {preview.commits.length}개</h4>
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
          <h4 className="modal-sub">본문</h4>
          <pre className="modal-pre">{preview.body}</pre>
        </>
      )}
      {need !== undefined && (
        <div className="danger-box" role="alert">
          <b>기본 브랜치({need})에 직접 push합니다.</b> 다른 사람과 CI가 바로 이 커밋을 보게 되고, 되돌리려면 새 커밋이 필요합니다.
          <label className="danger-input">
            <span>
              확인하려면 브랜치 이름 <code>{need}</code>을(를) 그대로 입력하세요
            </span>
            <input className="input mono-sm" value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" spellCheck={false} aria-label="브랜치 이름 입력" />
          </label>
        </div>
      )}
      <p className="modal-cmd mono-sm" title="실행할 명령">
        $ {preview.command}
      </p>
      <footer className="modal-foot">
        <button type="button" className="btn ghost" onClick={close}>
          취소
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
    <Modal title="브랜치" onClose={close}>
      <p className="modal-summary">
        지금 브랜치: <b className="mono-sm">{repo.branch ?? '분리된 HEAD'}</b>
      </p>
      <h4 className="modal-sub">다른 브랜치로 전환</h4>
      {dirty ? (
        <p className="note err-text">작업 트리에 변경이 있어 전환할 수 없습니다. 먼저 커밋하거나 stash 하세요.</p>
      ) : !others.length ? (
        <p className="note">다른 로컬 브랜치가 없습니다.</p>
      ) : (
        <div className="modal-row">
          <select className="select mono-sm" value={target} onChange={(e) => setTarget(e.target.value)} aria-label="전환할 브랜치">
            {others.map((b) => (
              <option key={b.name} value={b.name}>
                {b.name}
              </option>
            ))}
          </select>
          <button type="button" className="btn" disabled={!target} onClick={() => void go({ kind: 'switch', branch: target })}>
            전환
          </button>
        </div>
      )}
      <h4 className="modal-sub">새 브랜치 만들고 전환</h4>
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
          aria-label="새 브랜치 이름"
          aria-invalid={nameError ? true : undefined}
          aria-describedby={nameError ? 'branch-name-error' : undefined}
          spellCheck={false}
        />
        <button type="submit" className="btn" disabled={!name.trim() || ctl.busy === 'branch'}>
          만들기
        </button>
      </form>
      {nameError && (
        <p id="branch-name-error" className="note err-text" role="alert">
          {nameError}
        </p>
      )}
      <p className="note small">변경 중인 파일은 새 브랜치로 그대로 따라갑니다. 이름은 서버가 git check-ref-format으로 검사합니다.</p>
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
    <Modal title="PR 만들기" onClose={close}>
      <form
        className="modal-form"
        onSubmit={(e) => {
          e.preventDefault();
          close();
          void ctl.start({ kind: 'pr', title, body, base });
        }}
      >
        <label>
          제목
          <input className="input" value={title} onChange={(e) => setTitle(e.target.value)} required maxLength={256} />
        </label>
        <label>
          본문
          <textarea className="input" rows={6} value={body} onChange={(e) => setBody(e.target.value)} />
        </label>
        <p className="note small">본문 끝에 “Oh-my-Agents에서 만듦” 한 줄이 붙습니다.</p>
        <label>
          대상(base) 브랜치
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
            취소
          </button>
          <button type="submit" className="btn primary" disabled={!title.trim()}>
            다음: 확인
          </button>
        </footer>
      </form>
    </Modal>
  );
}

function DelegateDialog({ repo, ctl }: { repo: RepoState; ctl: ActionCtl }) {
  const ga = ctl.info?.gitAgent;
  const agent = useStore((s) => (ga ? s.agents[ga.id] : undefined));
  const [preset, setPreset] = useState<DelegatePreset>('commit');
  const [text, setText] = useState(() => delegateText('commit', repo));
  const close = () => ctl.setDialog(null);
  return (
    <Modal title="git 에이전트에게 부탁" onClose={close}>
      {ga ? (
        <div className="delegate-agent">
          {agent && <AgentAvatar agent={agent} size={24} />}
          <b>{ga.name}</b>
          {agent ? <StatusBadge status={agent.status} size="sm" /> : <span className="muted small">{ga.status}</span>}
          {agent?.detail && <span className="muted small trunc">{agent.detail}</span>}
        </div>
      ) : (
        <p className="note err-text">이 오피스에 git 에이전트가 없습니다.</p>
      )}
      <p className="note small">서버가 git을 직접 실행하지 않고 herdr로 이 에이전트에게 메시지를 보냅니다.</p>
      <div className="dl-seg" role="radiogroup" aria-label="부탁 종류">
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
      <textarea className="input" rows={4} value={text} onChange={(e) => setText(e.target.value)} aria-label="부탁 내용" maxLength={4000} />
      <footer className="modal-foot">
        <button type="button" className="btn ghost" onClick={close}>
          취소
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
          보내기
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
  return <DelegateDialog repo={repo} ctl={ctl} />;
}

// ─── 알림 · 기록 ─────────────────────────────────────────────

export function ActionToasts({ ctl }: { ctl: ActionCtl }) {
  if (!ctl.toasts.length) return null;
  return (
    <div className="act-toasts" aria-live="polite">
      {ctl.toasts.map((t) => (
        <div key={t.id} className={`act-toast t-${t.kind}`} role={t.kind === 'err' ? 'alert' : 'status'}>
          <div className="act-toast-top">
            <span aria-hidden>{t.kind === 'running' ? '…' : t.kind === 'ok' ? '✓' : '✕'}</span>
            <b>{t.title}</b>
            {t.kind !== 'running' && (
              <button className="close" onClick={() => ctl.dismiss(t.id)} aria-label="알림 닫기">
                ×
              </button>
            )}
          </div>
          {t.detail && <div className="small">{t.detail}</div>}
          {t.url && (
            <a href={t.url} target="_blank" rel="noreferrer" className="small">
              {t.url} ↗
            </a>
          )}
          {t.output && (
            <details>
              <summary className="small">git 출력 보기</summary>
              <pre className="act-out">{t.output}</pre>
            </details>
          )}
        </div>
      ))}
    </div>
  );
}

export function ActionLog({ ctl, now }: { ctl: ActionCtl; now: number }) {
  const log = ctl.info?.log ?? [];
  if (!log.length) return <p className="note">아직 이 저장소에서 실행한 작업이 없습니다.</p>;
  return (
    <ol className="act-log">
      {log.slice(0, 20).map((e, i) => (
        <li key={`${e.ts}-${i}`} className={e.ok ? '' : 'fail'}>
          <span className={`act-log-st ${e.ok ? 'ok' : 'err'}`} aria-label={e.ok ? '성공' : '실패'}>
            {e.ok ? '✓' : '✕'}
          </span>
          <span className="act-log-main">
            <span>
              <b>{ACTION_LABEL[e.action]}</b> {e.summary}
            </span>
            {(e.commit || e.url || e.error) && (
              <span className="muted small">
                {e.commit && <span className="mono-sm">{e.commit.slice(0, 7)} </span>}
                {e.url && (
                  <a href={e.url} target="_blank" rel="noreferrer">
                    {e.url.replace(/^https:\/\/github\.com\//, '')} ↗
                  </a>
                )}
                {e.error && <span className="err-text">{e.error}</span>}
              </span>
            )}
          </span>
          <span className="muted small" title={new Date(e.ts).toLocaleString()}>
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
    <label className="check small" title="켜면 10분마다 git fetch --prune (작업 트리는 바뀌지 않음)">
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
      자동 가져오기 (10분)
    </label>
  );
}

/** 토글 실패는 조용히 콘솔에만 (다음 reload에서 원래 값으로 돌아온다) */
function alertLess(err: unknown): void {
  console.warn('[oma] auto-fetch toggle failed', err instanceof ApiError ? `${err.status} ${err.message}` : err);
}
