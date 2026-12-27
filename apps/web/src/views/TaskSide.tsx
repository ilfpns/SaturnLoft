import { useEffect, useMemo, useState } from 'react';
import type { Task, TaskAttention, TaskFiles, TaskPatch, TaskPhase, TaskStatus } from '@oma/shared';
import { fetchHarness, fetchTaskFiles, patchOfficeTask } from '../api.ts';
import { useStore } from '../store.ts';

export const STATUS_LABEL: Record<TaskStatus, string> = {
  pending: '보류',
  queued: '대기',
  running: '실행 중',
  done: '완료',
  failed: '실패',
  skipped: '건너뜀',
};

export const ATTENTION_LABEL: Record<TaskAttention, string> = {
  'no-agent-for-role': '역할 담당 없음',
  'agent-busy': '담당이 다른 일 중',
  'agent-blocked': '담당 승인 대기',
  'dispatch-failed': '지시 전송 실패',
  'no-result-file': '결과 파일 없음',
  'herdr-missing': 'herdr 없음',
  stalled: '멈춤 경고',
  'approval-waiting': '승인 대기',
  'needs-human': '사람이 결정',
  'budget-stop': '예산 중지',
  'rate-limited': '레이트리밋',
  'merge-conflict': '병합 충돌',
  'gate-failed': '게이트 불통과',
  'role-error': '역할 설정 오류',
  'conflict-hold': '충돌로 보류',
};

export const PHASE_LABEL: Record<TaskPhase, string> = { work: '작업', test: '테스트', review: '리뷰', merge: '머지' };

/** 사람이 봐야 하는 알림 (노드·패널에서 강조) */
export const LOUD_ATTENTIONS: ReadonlySet<TaskAttention> = new Set(['stalled', 'approval-waiting', 'needs-human', 'budget-stop', 'rate-limited', 'merge-conflict', 'gate-failed', 'role-error']);

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** 담당 고정 후보: `<접두사>-<역할>` + 지금 보이는 `<접두사>-<역할>-<n>` herdr 에이전트 */
export function pinOptions(prefix: string | undefined, role: string | undefined, names: readonly string[]): string[] {
  if (!prefix || !role) return [];
  const re = new RegExp(`^${escapeRe(prefix)}-${escapeRe(role)}(?:-\\d+)?$`);
  return [...new Set([`${prefix}-${role}`, ...names.filter((n) => re.test(n))])].sort((a, b) => a.length - b.length || a.localeCompare(b));
}

type Form = { title: string; goal: string; scope: string; doneCriteria: string; feature: string; role: string; pin: string; deps: string[] };

const formOf = (t: Task): Form => ({
  title: t.title,
  goal: t.goal ?? '',
  scope: t.scope ?? '',
  doneCriteria: t.doneCriteria ?? '',
  feature: t.feature ?? '',
  role: t.role ?? '',
  pin: t.pin ?? '',
  deps: t.deps,
});

/** 바뀐 필드만 */
function diff(t: Task, f: Form): TaskPatch {
  const p: TaskPatch = {};
  const o = formOf(t);
  for (const k of ['title', 'goal', 'scope', 'doneCriteria', 'feature'] as const) if (f[k] !== o[k]) p[k] = f[k];
  if (f.role && f.role !== o.role) p.role = f.role;
  if (f.pin !== o.pin) p.assigneeName = f.pin || null;
  if (f.deps.join('\n') !== o.deps.join('\n')) p.deps = f.deps;
  return p;
}

/** 작업 그래프 오른쪽: Task 상세 + 편집 (실행 중이면 읽기만) */
export function TaskSide({
  officeId,
  task,
  tasks,
  onClose,
  onFiles,
  onToast,
}: {
  officeId: string;
  task: Task;
  tasks: Task[];
  onClose: () => void;
  onFiles: () => void;
  onToast: (text: string, kind: 'ok' | 'warn' | 'err') => void;
}) {
  const apply = useStore((s) => s.apply);
  const prefix = useStore((s) => s.runtimes[officeId]?.prefix);
  const agents = useStore((s) => s.agents);
  // 지금 보이는 herdr 이름 (meta.displayName) + 이 오피스 Task들이 썼던 담당
  const herdrNames = useMemo(() => {
    const out: string[] = [];
    for (const a of Object.values(agents)) if (a.status !== 'offline' && typeof a.meta?.displayName === 'string') out.push(a.meta.displayName);
    for (const t of tasks) if (t.assigneeName) out.push(t.assigneeName);
    return out;
  }, [agents, tasks]);
  const [form, setForm] = useState<Form>(() => formOf(task));
  const [roles, setRoles] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const running = task.status === 'running';
  // 끝난 Task는 편집하지 않는다 (서버도 409) — "다시 시도"로 대기열에 넣은 뒤 고친다
  const finished = task.status === 'done' || task.status === 'skipped';

  // 다른 Task를 고르거나 서버에서 바뀌면 폼을 다시 채운다
  useEffect(() => setForm(formOf(task)), [task]);
  useEffect(() => {
    let alive = true;
    fetchHarness(officeId)
      .then((s) => alive && setRoles(s.roles.flatMap((r) => (r.role ? [r.role.name] : []))))
      .catch(() => undefined);
    return () => {
      alive = false;
    };
  }, [officeId]);

  const save = async (extra: TaskPatch = {}) => {
    const patch = { ...diff(task, form), ...extra };
    if (Object.keys(patch).length === 0) return;
    setBusy(true);
    try {
      const t = await patchOfficeTask(officeId, task.id, patch);
      apply({ type: 'task', officeId, task: t });
      onToast(
        extra.status === 'skipped' ? '건너뛰었습니다' : extra.otherAgent ? '다른 담당에게 다시 보냅니다' : extra.status === 'queued' ? '다시 시도합니다' : '저장했습니다',
        'ok',
      );
    } catch (e) {
      onToast(`저장하지 못했습니다: ${(e as Error).message}`, 'err');
    } finally {
      setBusy(false);
    }
  };

  const set = <K extends keyof Form>(k: K, v: Form[K]) => setForm((f) => ({ ...f, [k]: v }));
  const dirty = Object.keys(diff(task, form)).length > 0;
  const others = tasks.filter((t) => t.id !== task.id);

  return (
    <aside className="task-side" aria-label="Task 상세">
      <header className="task-side-head">
        <div>
          <div className="mini-label">
            {task.id} · {STATUS_LABEL[task.status]}
            {task.status === 'running' && task.phase ? ` (${PHASE_LABEL[task.phase]})` : ''}
            {task.assigneeName ? ` · ${task.assigneeName}` : ''}
            {task.attempts ? ` · 시도 ${task.attempts}` : ''}
            {task.failedOn?.length ? ` · 실패 ${task.failedOn.length}` : ''}
          </div>
          <h3 title={task.title}>{task.title}</h3>
        </div>
        <button className="close" onClick={onClose} aria-label="닫기" title="닫기">
          ×
        </button>
      </header>

      {task.attention && (
        <p className={`task-side-attn${LOUD_ATTENTIONS.has(task.attention) ? ` loud ${task.attention}` : ''}`}>
          ! {ATTENTION_LABEL[task.attention]}
          {task.reason ? ` — ${task.reason}` : ''}
        </p>
      )}
      {task.screenTail && (
        <>
          <div className="mini-label">담당 화면 (마지막 20줄) — 무엇을 묻는지 확인하고 herdr pane에서 답하세요</div>
          <pre className="modal-pre screen-tail">{task.screenTail}</pre>
        </>
      )}
      {!task.attention && task.reason && <p className="task-side-note">{task.reason}</p>}
      {(task.branch || task.worktree) && (
        <dl className="task-side-git">
          {task.branch && (
            <>
              <dt>브랜치</dt>
              <dd className="mono-sm">{task.branch}</dd>
            </>
          )}
          {task.worktree && (
            <>
              <dt>worktree</dt>
              <dd className="mono-sm" title={task.worktree}>
                {task.worktree}
              </dd>
            </>
          )}
          {task.mergedAs && (
            <>
              <dt>통합 머지</dt>
              <dd className="mono-sm">{task.mergedAs.slice(0, 7)} → oma/integration</dd>
            </>
          )}
          {task.review && (
            <>
              <dt>리뷰</dt>
              <dd>
                {task.review.blocking === null ? '판정 줄 없음' : task.review.blocking === 0 ? 'Blocking 없음' : `Blocking ${task.review.blocking}`} ({task.review.taskId})
              </dd>
            </>
          )}
          {task.reviewOf && (
            <>
              <dt>리뷰 대상</dt>
              <dd className="mono-sm">{task.reviewOf}</dd>
            </>
          )}
        </dl>
      )}
      {task.conflictFiles?.length ? (
        <>
          <div className="mini-label">충돌 파일 — "다시 시도"하면 하네스가 oma/integration을 먼저 머지해 두고, 담당은 충돌 표시만 고칩니다</div>
          <pre className="modal-pre">{task.conflictFiles.join('\n')}</pre>
        </>
      ) : null}
      {task.test && (
        <>
          <div className="mini-label">
            테스트 {task.test.ok ? '통과' : task.test.timedOut ? '시간 초과' : `실패 (exit ${task.test.code ?? '?'})`}
          </div>
          <pre className={`modal-pre test-tail${task.test.ok ? '' : ' fail'}`}>
            {task.test.command ? `$ ${task.test.command}\n` : ''}
            {task.test.tail}
          </pre>
        </>
      )}
      {running && <p className="task-side-note">실행 중인 Task는 편집할 수 없습니다.</p>}
      {finished && <p className="task-side-note">{task.status === 'done' ? '끝난' : '건너뛴'} Task는 편집할 수 없습니다. "다시 시도"로 대기열에 넣은 뒤 고치세요.</p>}

      <fieldset className="task-form" disabled={running || finished || busy}>
        <label>
          제목
          <input className="input" value={form.title} onChange={(e) => set('title', e.target.value)} />
        </label>
        <label>
          목표
          <textarea className="input" rows={2} value={form.goal} onChange={(e) => set('goal', e.target.value)} />
        </label>
        <label>
          범위
          <textarea className="input" rows={2} value={form.scope} onChange={(e) => set('scope', e.target.value)} />
        </label>
        <label>
          완료 기준
          <textarea className="input" rows={2} value={form.doneCriteria} onChange={(e) => set('doneCriteria', e.target.value)} />
        </label>
        <label>
          기능 태그 <span className="muted small">(같은 태그의 후속 Task면 컨텍스트를 정리하지 않음)</span>
          <input className="input" value={form.feature} placeholder="예: login" onChange={(e) => set('feature', e.target.value)} />
        </label>
        <label>
          역할
          <select className="input" value={form.role} onChange={(e) => setForm((f) => ({ ...f, role: e.target.value, pin: '' }))}>
            {!form.role && <option value="">(없음)</option>}
            {[...new Set([...roles, ...(form.role ? [form.role] : [])])].map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        </label>
        <label>
          담당 고정
          <select className="input" value={form.pin} onChange={(e) => set('pin', e.target.value)} disabled={!prefix || !form.role}>
            <option value="">(자동 배정)</option>
            {pinOptions(prefix, form.role, [...herdrNames, ...(form.pin ? [form.pin] : [])]).map((n) => (
              <option key={n} value={n}>
                {n}
              </option>
            ))}
          </select>
        </label>
        {others.length > 0 && (
          <div className="task-deps">
            <span>먼저 끝나야 하는 Task</span>
            {others.map((o) => (
              <label key={o.id} className="check">
                <input
                  type="checkbox"
                  checked={form.deps.includes(o.id)}
                  onChange={(e) => set('deps', e.target.checked ? [...form.deps, o.id] : form.deps.filter((d) => d !== o.id))}
                />
                <span title={o.id}>{o.title}</span>
              </label>
            ))}
          </div>
        )}
        <div className="task-actions">
          <button className="btn primary sm" type="button" disabled={!dirty} onClick={() => void save()}>
            저장
          </button>
          {(task.status === 'failed' || task.status === 'skipped' || task.status === 'pending' || task.status === 'done') && (
            <button className="btn sm" type="button" title="재시도 횟수를 처음부터 다시 셉니다" onClick={() => void save({ status: 'queued' })}>
              다시 시도
            </button>
          )}
          {(task.status === 'failed' || task.status === 'queued') && (task.assigneeName || task.failedOn?.length) && (
            <button className="btn sm" type="button" title="지난 담당을 피해 같은 역할의 다른 담당에게 보냅니다" onClick={() => void save({ status: 'queued', otherAgent: true })}>
              다른 담당에게
            </button>
          )}
          {(task.status === 'queued' || task.status === 'failed' || task.status === 'pending') && (
            <button className="btn ghost sm" type="button" onClick={() => void save({ status: 'skipped' })}>
              건너뛰기
            </button>
          )}
        </div>
      </fieldset>

      {(task.instructionPath || task.resultPath) && (
        <button className="btn ghost sm" type="button" onClick={onFiles}>
          지시·결과 파일 보기
        </button>
      )}
      {task.summary && (
        <>
          <div className="mini-label">결과 요약</div>
          <pre className="modal-pre">{task.summary}</pre>
        </>
      )}
      {task.fallbackOutput && (
        <>
          <div className="mini-label">pane 출력 (결과 파일 없음)</div>
          <pre className="modal-pre">{task.fallbackOutput}</pre>
        </>
      )}
    </aside>
  );
}

/** 지시·결과 파일 보기 (읽기 전용) */
export function TaskFilesModal({ officeId, taskId, onClose }: { officeId: string; taskId: string; onClose: () => void }) {
  const [files, setFiles] = useState<TaskFiles | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    let alive = true;
    fetchTaskFiles(officeId, taskId)
      .then((f) => alive && setFiles(f))
      .catch((e: Error) => alive && setError(e.message));
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => {
      alive = false;
      window.removeEventListener('keydown', onKey);
    };
  }, [officeId, taskId, onClose]);

  return (
    <div className="modal-back" onClick={onClose}>
      <div className="modal task-files" role="dialog" aria-label="지시·결과 파일" onClick={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h3>지시·결과 파일</h3>
          <button className="close" onClick={onClose} aria-label="닫기">
            ×
          </button>
        </div>
        {error && <p className="modal-summary">읽지 못했습니다: {error}</p>}
        {!files && !error && <p className="modal-summary">읽는 중…</p>}
        {files && (
          <>
            <p className="modal-sub">지시 {files.instruction ? <span className="mono-sm">{files.instruction.path}</span> : '— 없음'}</p>
            {files.instruction && <pre className="modal-pre">{files.instruction.text}</pre>}
            <p className="modal-sub">결과 {files.result ? <span className="mono-sm">{files.result.path}</span> : '— 아직 없음'}</p>
            {files.result && <pre className="modal-pre">{files.result.text}</pre>}
          </>
        )}
      </div>
    </div>
  );
}
