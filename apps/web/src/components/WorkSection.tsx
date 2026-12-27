import type { AgentState } from '@oma/shared';
import { useStore } from '../store.ts';
import { githubUrl, workSummary } from '../repo.ts';
import { relTime } from '../time.ts';
import { Section } from './panel/parts.tsx';
import { t } from '../i18n/index.ts';
import { tRich } from '../i18n/rich.tsx';

const FILE_LIMIT = 8;

/** "이 세션의 결과물": 건드린 파일 · 커밋 안 된 파일 · 만든 커밋 · PR (에이전트 패널·관제 패널) */
export function WorkSection({ agent, now, title = t('work.title') }: { agent: AgentState; now: number; title?: string }) {
  const repo = useStore((s) => (agent.office ? s.repos[agent.office.id] : undefined));
  const setRepoOpen = useStore((s) => s.setRepoOpen);
  const work = agent.work;
  if (!repo) return null; // git 저장소가 아닌 오피스
  const sum = workSummary(work);
  const web = githubUrl(repo);
  const uncommitted = work?.touchedFiles.filter((f) => f.uncommitted) ?? [];
  const commits = (work?.commits ?? []).map((sha) => repo.commits.find((c) => c.sha === sha)).filter((c) => !!c);

  return (
    <Section
      title={title}
      className="work-sec"
      aside={
        <button type="button" className="link-btn" onClick={() => setRepoOpen(true, { tab: 'overview' })}>
          {t('work.openRepo')}
        </button>
      }
    >
      {!work || sum.touched + sum.commits + sum.prs === 0 ? (
        <p className="note">{t('work.empty')}</p>
      ) : (
        <>
          <div className="work-stats">
            <span>
              {tRich('work.touched', { n: sum.touched })}
            </span>
            <span className={sum.uncommitted ? 'warn-text' : ''}>
              <b>{sum.uncommitted}</b> {t('work.uncommitted')}
            </span>
            <span>
              {tRich('work.commits', { n: sum.commits })}
            </span>
            <span>
              {tRich('work.prs', { n: sum.prs })}
            </span>
          </div>
          {uncommitted.length > 0 && (
            <div>
              <div className="mini-label">{t('work.uncommittedFiles')}</div>
              <ul className="work-files">
                {uncommitted.slice(0, FILE_LIMIT).map((f) => (
                  <li key={f.path}>
                    <button type="button" className="work-file" onClick={() => setRepoOpen(true, { tab: 'changes', path: f.path })} title={t('work.edits', { path: f.path, n: f.count })}>
                      <span className="mono-sm trunc">{f.path}</span>
                      <span className="muted small">{relTime(f.lastTs, now)}</span>
                    </button>
                  </li>
                ))}
              </ul>
              {uncommitted.length > FILE_LIMIT && <div className="note">{t('common.more', { n: uncommitted.length - FILE_LIMIT })}</div>}
            </div>
          )}
          {commits.length > 0 && (
            <div>
              <div className="mini-label">{t('work.madeCommits')}</div>
              <ul className="work-files">
                {commits.slice(0, FILE_LIMIT).map((c) => (
                  <li key={c.sha}>
                    <button type="button" className="work-file" onClick={() => setRepoOpen(true, { tab: 'commits', sha: c.sha })} title={c.subject}>
                      <span className="mono-sm sha">{c.short}</span>
                      <span className="trunc">{c.subject}</span>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {work.prs.length > 0 && (
            <div className="work-prs">
              <span className="mini-label">PR</span>
              {work.prs.map((n) =>
                web ? (
                  <a key={n} href={`${web}/pull/${n}`} target="_blank" rel="noreferrer">
                    #{n} ↗
                  </a>
                ) : (
                  <span key={n}>#{n}</span>
                ),
              )}
            </div>
          )}
        </>
      )}
    </Section>
  );
}
