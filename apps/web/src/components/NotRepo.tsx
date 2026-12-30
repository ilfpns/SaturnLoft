import type { HarnessStatus } from '@oma/shared';
import { t } from '../i18n/index.ts';
import { tRich } from '../i18n/rich.tsx';

/** 하네스를 켤 수 없는 폴더 (qa-25 N2): GET /harness가 200 + `notRepo`로 알려 준다 */
export type NotRepoInfo = Pick<HarnessStatus, 'root' | 'notRepo' | 'repoTop'>;

/** 이유 · 폴더 · 다음에 할 일 (Tasks 빈 화면과 하네스 창이 같은 문구) */
export function NotRepoText({ info }: { info: NotRepoInfo }) {
  const sub = info.notRepo === 'subfolder' && info.repoTop;
  return (
    <>
      <p className="empty-card-body">{t(sub ? 'tg.subfolderBody' : 'tg.notRepoBody')}</p>
      {info.root && (
        <div className="committed-cmd not-repo-path">
          <code>{info.root}</code>
        </div>
      )}
      <p className="empty-card-note not-repo-note">{sub ? tRich('tg.subfolderHint', { top: info.repoTop ?? '' }) : tRich('tg.notRepoHint')}</p>
    </>
  );
}

/** Tasks 빈 화면: "하네스 설정" 버튼 대신 이유와 다시 확인 */
export function NotRepoCard({ info, onRecheck }: { info: NotRepoInfo; onRecheck: () => void }) {
  return (
    <div className="empty-overlay">
      <div className="empty-card" role="region" aria-labelledby="not-repo-title">
        <h2 id="not-repo-title" className="empty-card-title">
          {t('tg.notRepoTitle')}
        </h2>
        <NotRepoText info={info} />
        <div className="empty-card-actions">
          <button type="button" className="empty-card-primary" onClick={onRecheck}>
            {t('hd.recheck')}
          </button>
        </div>
      </div>
    </div>
  );
}
