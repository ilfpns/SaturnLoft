import { Component, lazy, type ComponentType, type LazyExoticComponent, type ReactNode } from 'react';
import { t } from './i18n/index.ts';
import { ReportBugLink } from './components/ReportBug.tsx';

/**
 * 나중에 불러오는 뷰 하나. React.lazy는 한 번 실패한 import를 계속 실패로 기억하므로,
 * 실패했을 때만 `reset()`으로 새 lazy를 만들어 다시 불러올 수 있게 한다.
 */
export interface RetryableRoute<C extends ComponentType<any>> {
  get(): LazyExoticComponent<C>;
  /** 실패했던 route만 새로 만든다 (true = 새로 만듦) */
  reset(): boolean;
  /** 미리 받아 둔다 — 서버가 끊긴 뒤에 처음 여는 뷰도 열리게. 실패하면 다음 reset 대상 */
  preload(): Promise<void>;
}

export function retryableLazy<C extends ComponentType<any>>(load: () => Promise<{ default: C }>): RetryableRoute<C> {
  let failed = false;
  const guarded = () =>
    load().catch((err: unknown) => {
      failed = true;
      throw err;
    });
  let current = lazy(guarded);
  return {
    get: () => current,
    reset: () => {
      if (!failed) return false;
      failed = false;
      current = lazy(guarded);
      return true;
    },
    preload: () => guarded().then(
      () => undefined,
      () => undefined,
    ),
  };
}

/** 뷰 조각(chunk)을 못 받은 오류인지 — 서버가 꺼져 있거나 재빌드로 파일이 바뀐 경우 */
export function isChunkLoadError(err: unknown): boolean {
  if (!(err instanceof Error)) return false;
  if (err.name === 'ChunkLoadError') return true;
  return /dynamically imported module|Importing a module script failed|Unable to preload CSS|Failed to fetch/i.test(err.message);
}

interface BoundaryProps {
  /** 서버와 연결돼 있는지 — 끊겼다가 다시 붙으면 자동으로 다시 불러온다 */
  connected: boolean;
  /** 실패한 route를 새로 만든다 (부모가 다시 그린다) */
  onRetry: () => void;
  /** 바뀌면(다른 뷰로 이동) 오류 안내를 걷고 다시 그린다 */
  resetKey: string;
  children: ReactNode;
}

/**
 * 뷰 조각을 못 받았을 때 앱 전체 오류 화면 대신 그 자리에 안내만 띄운다.
 * 연결이 돌아오면 저절로 다시 시도한다. 조각 오류가 아니면 바깥 ErrorBoundary로 넘긴다.
 */
export class RouteBoundary extends Component<BoundaryProps, { error: Error | null }> {
  override state: { error: Error | null } = { error: null };

  static getDerivedStateFromError(error: Error) {
    return { error };
  }

  override componentDidUpdate(prev: BoundaryProps): void {
    if (!this.state.error) return;
    if ((this.props.connected && !prev.connected) || this.props.resetKey !== prev.resetKey) this.retry();
  }

  private retry = () => {
    this.props.onRetry();
    this.setState({ error: null });
  };

  override render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    if (!isChunkLoadError(error)) throw error;
    return (
      <div className="view route-offline" role="status">
        <p className="muted">{this.props.connected ? t('route.failed') : t('route.offline')}</p>
        {this.props.connected && (
          <div className="error-actions">
            <button className="btn primary" type="button" onClick={this.retry}>
              {t('common.retry')}
            </button>
            <button className="btn" type="button" onClick={() => location.reload()}>
              {t('common.reload')}
            </button>
          </div>
        )}
        {this.props.connected && (
          <p className="error-report muted">
            {t('bug.errorHint')} <ReportBugLink />
          </p>
        )}
      </div>
    );
  }
}
