import { Component, type ErrorInfo, type ReactNode } from 'react';
import { t } from '../i18n/index.ts';
import { DiagnosticsButton, ReportBugLink } from './ReportBug.tsx';

interface State {
  error: Error | null;
}

/**
 * 맨 위 오류 경계: 렌더 중 예외가 나도 빈 화면 대신 새로고침 안내를 보여 준다.
 * "다시 시도"는 경계만 다시 그린다 (일시적인 데이터 문제면 그대로 살아난다).
 */
export class ErrorBoundary extends Component<{ children: ReactNode }, State> {
  override state: State = { error: null };

  static getDerivedStateFromError(error: Error): State {
    return { error };
  }

  override componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[oma] render error', error, info.componentStack);
  }

  override render(): ReactNode {
    const { error } = this.state;
    if (!error) return this.props.children;
    return <ErrorFallback error={error} onRetry={() => this.setState({ error: null })} />;
  }
}

export function ErrorFallback({ error, onRetry }: { error: Error; onRetry?: () => void }) {
  return (
    <div className="error-fallback" role="alert">
      <h1 className="error-title">{t('error.title')}</h1>
      <p className="muted">{t('error.body')}</p>
      <div className="error-actions">
        <button className="btn primary" onClick={() => location.reload()}>
          {t('common.reload')}
        </button>
        {onRetry && (
          <button className="btn" onClick={onRetry}>
            {t('common.retry')}
          </button>
        )}
      </div>
      <details className="error-detail">
        <summary>{t('error.details')}</summary>
        <pre>{`${error.name}: ${error.message}${error.stack ? `\n\n${error.stack}` : ''}`}</pre>
      </details>
      <p className="error-report muted">
        {t('bug.errorHint')} <ReportBugLink />
        <span aria-hidden="true"> · </span>
        <DiagnosticsButton className="link-btn" />
      </p>
    </div>
  );
}
