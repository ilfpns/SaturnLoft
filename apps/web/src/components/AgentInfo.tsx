import type { AgentState, TaskPhase, TaskStatus } from '@oma/shared';
import { useStore } from '../store.ts';
import { t } from '../i18n/index.ts';
import { officeHasApi, formatDuration, formatUsd } from '../control.ts';
import { compact } from '../views/dashboardModel.ts';
import { PHASE_LABEL, STATUS_LABEL } from '../views/TaskSide.tsx';
import { agentFacts, type Fact, type FactKey } from '../agentFacts.ts';
import type { SummaryStatus } from '../views/resultSummaryModel.ts';
import { permissionLine, resolveRole, type AgentRole } from '../agentRole.ts';
import { roleDefs, useOfficeRoles } from '../officeRoles.ts';
import { REMOTE } from '../remote/mode.ts';
import { Label } from './ui.tsx';

/** the role this agent plays (harness role > hints > none), for any surface */
export function useAgentRole(agent: AgentState | undefined): AgentRole {
  const officeId = agent?.office?.id;
  const roles = useOfficeRoles(officeId);
  const tasks = useStore((s) => s.tasks);
  if (!agent) return { source: 'none' };
  return resolveRole(agent, { ...(roles?.prefix ? { prefix: roles.prefix } : {}), roles: roleDefs(roles), tasks: tasks.filter((x) => x.office === officeId) });
}

const ar = (k: 'ar.readOnly' | 'ar.writeAll' | 'ar.writePaths' | 'ar.git', p?: Record<string, string>) => t(k, p);

/** dev3-47: the role, prominent under the name — harness role (lead badge, one-line description, permissions), an inferred hint, or none */
export function AgentRoleBlock({ agent }: { agent: AgentState }) {
  const r = useAgentRole(agent);
  const officeId = agent.office?.id;
  const mode = typeof agent.meta?.permissionMode === 'string' ? agent.meta.permissionMode : undefined;
  if (r.source === 'none')
    return (
      <div className="ar-block none">
        <span className="ar-name">{t('ar.none')}</span>
        {officeId && !REMOTE && (
          <button type="button" className="link-btn" onClick={() => useStore.getState().openTask(officeId, undefined, 'roles')}>
            {t('ar.setRoles')}
          </button>
        )}
      </div>
    );
  if (r.source !== 'harness')
    return (
      <div className="ar-block">
        <span className="ar-k">{t('ar.role')}</span>
        <span className="ar-name">{r.name}</span>
        <span className="ar-tag" title={t(r.source === 'agentDef' ? 'ar.fromDef' : 'ar.fromName')}>
          {t('ar.inferred')}
        </span>
      </div>
    );
  return (
    <div className="ar-block">
      <div className="ar-row">
        <span className="ar-k">{t('ar.role')}</span>
        <span className="ar-name">{r.name}</span>
        {r.lead && <span className="mp-badge">{t('mp.badge')}</span>}
      </div>
      {r.role.description && <p className="ar-desc">{r.role.description}</p>}
      <p className="ar-perm">
        {permissionLine(r.role, ar)}
        {mode ? ` · ${mode}` : ''}
      </p>
    </div>
  );
}

const FACT_LABEL: Record<FactKey, string> = {
  task: 'af.task',
  result: 'af.result',
  reason: 'af.reason',
  model: 'af.model',
  context: 'af.context',
  tokens: 'af.tokens',
  cost: 'af.cost',
  uptime: 'af.uptime',
  folder: 'af.folder',
  branch: 'af.branch',
  files: 'af.files',
  tools: 'af.tools',
  mode: 'af.mode',
};

/** dev2-60: the worker's result word ("implemented", "done — tests pass") in plain words; its text stays in the tooltip */
const RESULT_WORD = { done: 'af.resDone', failed: 'af.resFailed', partial: 'af.resPartial', blocked: 'af.resBlocked' } as const satisfies Record<SummaryStatus, string>;

export const factLabels = {
  status: (s: TaskStatus) => STATUS_LABEL[s],
  phase: (p: string) => PHASE_LABEL[p as TaskPhase] ?? p,
  tokens: (n: number) => compact(n),
  usd: (n: number) => formatUsd(n),
  duration: (ms: number) => formatDuration(ms),
  files: (paths: string[]) => paths.map((p) => p.split('/').pop()).join(', '),
  tools: (n: number) => t('af.toolsN', { n }),
  result: (s: SummaryStatus) => t(RESULT_WORD[s]),
};

/** dev3-47: compact facts — rows with no data are hidden */
export function AgentFactsCard({ agent, now }: { agent: AgentState; now: number }) {
  const tasks = useStore((s) => s.tasks);
  const api = useStore((s) => officeHasApi(s.agents, agent.office?.id) && agent.source === 'api');
  const facts = agentFacts(agent, { tasks: tasks.filter((x) => x.office === agent.office?.id), now, api }, factLabels);
  if (!facts.length) return null;
  const officeId = agent.office?.id;
  const open = (f: Fact) => (f.taskId && officeId && !REMOTE ? () => useStore.getState().openTask(officeId, f.taskId) : undefined);
  return (
    <div className="ez-card af-card">
      <Label>{t('af.title')}</Label>
      <dl className="af-list">
        {facts.map((f) => {
          const go = open(f);
          return (
            <div key={f.key} className={`af-row af-${f.key}`}>
              <dt>{t(FACT_LABEL[f.key] as 'af.task')}</dt>
              <dd title={f.title}>
                {go ? (
                  <button type="button" className="link-btn af-link" onClick={go}>
                    {f.value}
                  </button>
                ) : (
                  f.value
                )}
              </dd>
            </div>
          );
        })}
      </dl>
    </div>
  );
}
