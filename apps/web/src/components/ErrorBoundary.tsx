import { Component, type ErrorInfo, type ReactNode } from 'react';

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
    console.error('[oma] 화면 오류', error, info.componentStack);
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
      <h1 className="error-title">문제가 생겼습니다 — 새로고침</h1>
      <p className="muted">화면을 그리다 오류가 났습니다. 새로고침하면 대부분 돌아옵니다.</p>
      <div className="error-actions">
        <button className="btn primary" onClick={() => location.reload()}>
          새로고침
        </button>
        {onRetry && (
          <button className="btn" onClick={onRetry}>
            다시 시도
          </button>
        )}
      </div>
      <details className="error-detail">
        <summary>오류 내용</summary>
        <pre>{`${error.name}: ${error.message}${error.stack ? `\n\n${error.stack}` : ''}`}</pre>
      </details>
    </div>
  );
}
