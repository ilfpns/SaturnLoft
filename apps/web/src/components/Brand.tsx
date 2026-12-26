import saturn16 from '../assets/brand/saturn-16.svg?raw';

/** 16px 토성 마크 (디자인 확정 에셋 그대로). fill="currentColor"라 CSS color로 흑/백을 정한다 */
export function SaturnMark({ className = 'brand-mark' }: { className?: string }) {
  return <span className={className} aria-hidden="true" dangerouslySetInnerHTML={{ __html: saturn16 }} />;
}

/** 헤더 왼쪽 로고: [토성] OH-MY-AGENTS (표시 문자열만 대문자, 문서 제목은 그대로) */
export function Brand() {
  return (
    <span className="brand-logo">
      <SaturnMark />
      <span className="brand-name">OH-MY-AGENTS</span>
    </span>
  );
}

/** 서버 연결 상태. 색만으로 구분하지 않도록 끊겼을 때는 글자도 보인다 */
export function ConnStatus({ connected }: { connected: boolean }) {
  return (
    <span className="conn-status" title={connected ? '서버 연결됨' : '서버 연결 끊김 — 재연결 중'}>
      <span className={`conn ${connected ? 'on' : 'off'}`} />
      {!connected && <span className="conn-text">재연결 중</span>}
    </span>
  );
}
