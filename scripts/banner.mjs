// `pnpm dev` 시작 때 열 주소를 눈에 띄게 보여 준다.
// localhost가 아니라 127.0.0.1로 열어야 한다 (다른 앱이 [::1]:5173을 쓰고 있을 수 있음).
const line = '─'.repeat(52);
console.log(`\n  ${line}\n   Oh-my-Agents  →  http://127.0.0.1:5173\n   (localhost 대신 127.0.0.1 주소로 여세요)\n  ${line}\n`);
