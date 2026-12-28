/**
 * Server → web user-facing text as a message code + params.
 * The server keeps sending the Korean string (old field, compatibility) and adds `*Msg` next to it;
 * the web renders `t('srv.<code>', params)` in the active language.
 * SRV_KO is the Korean catalog (server fallback text and the web's ko catalog for `srv.*`).
 */

export type MsgParam = string | number | Msg;

export interface Msg {
  code: SrvCode;
  params?: Record<string, MsgParam>;
}

export const SRV_KO = {
  // ─── task reasons (harness runtime) ───
  'task.pinMissing': '고정한 담당 없음: herdr {pin}',
  'task.roleMissing': 'herdr에 {name} 에이전트가 없어요. 팀 역할에서 시작하기를 누르세요.',
  'task.noOtherAgent': '다른 담당 없음 (피할 담당: {avoid})',
  'task.agentBusyTask': '{name}: 다른 하네스 Task 실행 중',
  'task.agentBusyWorking': '{name}: working',
  'task.agentBlocked': '{name}: 승인/질문 대기 중',
  'task.agentsUnresponsive': '역할 담당이 응답 없음: {list}',
  'task.rateLimited': '레이트리밋 쿨다운: {kinds}',
  'task.serial': '다른 Task 실행 중 — worktree가 없어 쓰기 Task와 같은 역할 Task는 하나씩',
  'task.skippedByUser': '사용자가 건너뜀',
  'task.roleErrors': '역할 설정 오류 — 고칠 때까지 배정 중지: {errors}',
  'task.budgetStop': '오늘 {today} / 예산 {limit} — 새 배정 중지 (내일 또는 예산을 올리면 재개)',
  'task.agentListFailed': 'herdr agent list 실패',
  'task.roleFileMissing': '역할 파일 없음: {role}',
  'task.noRole': '역할이 정해지지 않음',
  'task.promptFailed': 'herdr agent prompt 실패: {message}',
  'task.stalledWorking': '{name}: {elapsed} 동안 이벤트 없음 (working)',
  'task.stalledIdleBackground': '{name}: {elapsed} 동안 이벤트 없음 (idle, 백그라운드 작업 {n}개 대기)',
  'task.stalledIdleTurn': '{name}: {elapsed} 동안 이벤트 없음 (idle, 턴 진행 중)',
  'task.approvalWaiting': '{name}: {elapsed}째 승인/질문 대기',
  'task.needsHuman': '{reason} — 재시도 {n}번 실패, 사람이 결정',
  'task.retrySame': '재시도 대기 (같은 담당): {reason}',
  'task.retryOther': '재시도 대기 (다른 담당): {reason}',
  'task.roleMismatch': '결과 파일 마지막 줄의 역할({got})이 Task 역할({want})과 다름',
  'task.gateError': '게이트 처리 오류: {error}',
  'task.noWorktree': 'worktree/브랜치 정보가 없음',
  'task.commitFailed': '커밋 실패: {error}',
  'task.noChanges': '변경 없음 — {branch}에 {integration}보다 앞선 커밋이 없어 머지하지 않음',
  'task.testTimeout': '테스트 시간 초과',
  'task.testFailed': '테스트 실패 (exit {code})',
  'task.reviewNoVerdict': '리뷰 결과에 `Blocking: none` 줄이 없음 ({id}) — 사람이 판단',
  'task.reviewBlocking': '리뷰 Blocking {n} ({id})',
  'task.reviewFailed': '리뷰 Task {id}가 실패함 — 사람이 판단',
  'task.mergeConflict': '{integration}와 병합 충돌 (머지하지 않음): {files} — 해결 방법을 정해 "다시 시도"하거나 건너뛰세요',
  'task.readFailed': '(herdr agent read 실패: {error})',
  'task.agentGone': '(herdr 에이전트가 사라짐)',
  'task.conflictHold': '{who}이(가) {where}을(를) 쓰는 중 — worktree가 없어 쓰기 Task 보류',
  'task.held': '{name}: {reason}',
  'elapsed.sec': '{n}초',
  'elapsed.min': '{n}분',

  // ─── attention defaults (runtime ATTENTION_TEXT) ───
  'attn.no-agent-for-role': '역할 담당 없음',
  'attn.agent-busy': '담당이 다른 일을 하는 중',
  'attn.agent-blocked': '담당이 승인/질문 대기 중',
  'attn.dispatch-failed': '지시를 보내지 못함',
  'attn.no-result-file': '결과 파일 없음',
  'attn.herdr-missing': 'herdr를 찾을 수 없음',
  'attn.stalled': '담당이 오래 조용함',
  'attn.approval-waiting': '승인 대기',
  'attn.needs-human': '주의 필요: 사람이 결정',
  'attn.budget-stop': '예산 초과로 배정 중지',
  'attn.rate-limited': '레이트리밋 쿨다운',
  'attn.merge-conflict': '병합 충돌',
  'attn.gate-failed': '게이트 불통과',
  'attn.role-error': '역할 설정 오류',
  'attn.conflict-hold': '충돌로 보류',

  // ─── worktree / merge reasons ───
  'wt.dirty': '{path}에 커밋 안 된 변경 {n}개가 있습니다 ({branch}) — 정리하거나 커밋한 뒤 다시 실행하세요',
  'wt.branchOutside': '{branch}가 하네스 밖 작업 트리({path})에 체크아웃되어 있습니다',
  'wt.holderDirty': '{branch}를 쓰던 {path}에 커밋 안 된 변경이 있습니다',
  'wt.prepareFailed': 'worktree 준비 실패: {error}',
  'wt.mergeConflict': '병합 충돌: {files}',
  'wt.mergeFailed': '머지 실패: {error}',
  'wt.cwdDirty': '{path}에 커밋 안 된 변경이 있습니다',
  'wt.integrationPrepareFailed': '통합 worktree 준비 실패: {error}',
  'wt.mainWrongBranch': 'main 작업 트리가 {branch}가 아닌 {current}에 있음',
  'wt.mainDirty': 'main 작업 트리에 커밋 안 된 변경이 있음',

  // ─── gates ───
  'gate.summary': '{from} → {to}: 커밋 {commits}개, 파일 {files}개 (+{add} −{del})',
  'gate.summaryTests': '테스트 {ok}/{total} 통과',
  'gate.summaryReviews': '리뷰 Blocking {n}',
  'gate.pushSummary': '{to} 브랜치를 원격에 올리기 (승인하면 저장소 패널의 push 확인 창으로)',
  'gate.prSummary': '{to} 브랜치로 PR 만들기 (승인하면 저장소 패널의 PR 확인 창으로)',
  'gate.noWorktree': 'worktree를 쓸 수 없는 저장소라 게이트가 없습니다',
  'gate.alreadyApproved': '이미 승인된 게이트입니다',
  'gate.alreadyRejected': '이미 거절된 게이트입니다',
  'gate.alreadyDecided': '이미 결정된 게이트입니다',
  'gate.reasonRequired': '거절 사유가 필요합니다',

  // ─── task edit errors ───
  'edit.running': '실행 중인 Task는 편집할 수 없습니다',
  'edit.done': '끝난 Task는 편집할 수 없습니다 — "다시 시도"로 대기열에 넣으세요',
  'edit.skipped': '건너뛴 Task는 편집할 수 없습니다 — "다시 시도"로 대기열에 넣으세요',
  'edit.badAssignee': '담당은 {a} 또는 {b}이어야 합니다',

  // ─── runtime / lock ───
  'lock.heldBy': '다른 SaturnLoft 서버(pid {pid}, {host})가 이 오피스 하네스를 실행 중입니다',
  'lock.failed': '.oma/lock을 잡지 못했습니다: {error}',
  'harness.planFailed': '하네스가 목표를 작업으로 나누지 못했어요',
  'harness.none': '이 오피스에는 하네스가 없어요',
  'limit.codex': 'Codex {key} 한도 {pct}% 사용',

  // ─── conflicts ───
  'cf.accept': '위험 수용 (이 안내 닫기)',
  'cf.instr.what': '{doc}: {quotes}',
  'cf.shared.what': '{who} ({where})',
  'cf.trigger.paneWhat': '`{name}` pane',
  'cf.prefix.what': '접두사 `{prefix}`',
  'cf.prefix.fixed': '접두사를 `{to}`(으)로 바꿨습니다 — 이 오피스 pane 이름도 `{to}-<역할>`로 띄워 주세요',
  'cf.prefixPinned.what': '직접 정한 접두사 `{prefix}` (`{prefix}-*` 이름)',
  'cf.prefixPinned.with': '이미 쓰는 곳: {takenBy}',
  'cf.prefixPinned.fix1': '접두사를 바꾸면 해결됩니다 (추천: `{to}`)',
  'cf.prefixPinned.fix2': '또는 그쪽 pane·오피스의 이름을 바꾸면 해결됩니다',
  'cf.prefixPinned.action': '접두사를 {to}(으)로 바꾸기',
  'cf.prefix.waiting': '실행 중인 Task {n}개가 끝나면 접두사를 `{to}`(으)로 바꿉니다',
  'cf.prefix.failed': '접두사를 바꾸지 못했습니다: {error}',
  'cf.prefix.failedFix': '접두사를 직접 바꾸면 해결됩니다',
  'cf.hook.label': '{file}의 {event}({matcher}) 훅 `{command}`',
  'cf.hook.needs': '역할 {roles}에 필요한 도구 {tools}',
  'cf.hook.ifBlocked': '역할 작업이 이 훅에 막히면, 그 훅에 herdr 이름 `{prefix}-*` 예외를 넣거나 훅을 끄면 해결됩니다',
  'cf.hook.appWontEdit': '(앱은 {file}을(를) 수정하지 않습니다)',
  'cf.hook.unreadable': '{needs} (스크립트를 읽을 수 없어 막는지 알 수 없음)',
  'cf.hook.assumeOk': '막지 않는다고 보고 계속합니다',
  'cf.hook.thisRepo': '이 저장소 `{root}`',
  'cf.hook.notThisRepo': '이 저장소에는 적용되지 않는 훅 — 함께 둬도 됩니다',
  'cf.hook.scope': '훅이 막는 범위: {scopes}',
  'cf.hook.unknownScope': '{needs} (조건에 따라 exit 2로 막을 수 있으나 범위를 읽어 낼 수 없음)',
  'cf.hook.unconditional': '조건 없이 exit 2로 막음',
  'cf.hook.defaultDeny': '목록에 없는 이름·경로는 막음',
  'cf.hook.inScope': '이 저장소가 막는 범위 `{match}`에 들어감',
  'cf.hook.blocks': '{needs} ({why})',
  'cf.hook.fixException': '그 훅에 herdr 이름 `{prefix}-*` 예외를 넣으면 해결됩니다',
  'cf.hook.fixDisable': '또는 그 훅을 끄면 해결됩니다',
  'cf.hook.fixPerms': '또는 해당 역할의 권한(write·git)을 줄이면 해결됩니다',
  'cf.hooks.what': '{file}의 {event} 훅 {n}개',
  'cf.hooks.with': '이 오피스의 역할 경계 훅',
  'cf.hooks.fix': '우리 훅은 `{prefix}-*` 이름일 때만 판단하고 나머지는 바로 통과시켜 서로 막지 않습니다',
  'cf.hooks.item': '`{command}` ({matcher})',
  'cf.instr.removeRule': '또는 {file}에서 이 규칙을 빼면 해결됩니다',
  'cf.instr.removeRuleFirst': '{file}에서 이 규칙을 빼면 해결됩니다',
  'cf.instr.dropRole': '또는 역할 `{role}`을(를) 쓰지 않으면(.oma/roles/{role}.md 삭제) 해결됩니다',
  'cf.instr.commitClash': 'git: {git} — 커밋하지 않는 역할',
  'cf.instr.commitFix': '역할 `{role}`에 git: write를 주면 해결됩니다',
  'cf.instr.commitAction': '{role}에 git: write 주기',
  'cf.instr.noCommitClash': 'git: write — 커밋하는 역할',
  'cf.instr.noCommitFix': '역할 `{role}`의 git 권한을 read로 줄이면 해결됩니다 (하네스가 남은 변경을 대신 커밋)',
  'cf.instr.noCommitAction': '{role}의 git 권한을 read로',
  'cf.instr.pushClash': 'push는 사람 승인 게이트를 거친다 (D17)',
  'cf.instr.pushFix': '또는 push는 게이트 탭에서 승인하는 것으로 정하면(역할 `{role}` 본문에 적기) 해결됩니다',
  'cf.instr.branchClash': 'Task마다 `oma/<id>` 브랜치·worktree에서 작업 (D12)',
  'cf.instr.readOnlyFix': '또는 역할 `{role}`을(를) 읽기 전용(write: false)으로 바꾸면 해결됩니다',
  'cf.instr.readOnlyAction': '{role}을 읽기 전용으로',
  'cf.instr.noEditClash': 'write: true — 파일을 고치는 역할',
  'cf.instr.langFix': '역할 `{role}`의 lang을 맞추면 해결됩니다',
  'cf.instr.langWhy': 'lang: {lang} (지시문은 {doc})',
  'cf.instr.with': '역할 `{role}` ({why})',
  'cf.lang.en': '영어',
  'cf.lang.ko': '한국어',
  'cf.lang.ja': '일본어',
  'cf.lang.zh': '중국어',
  'cf.shared.ourWrites': '이 오피스 하네스의 쓰기 Task',
  'cf.shared.ourHeld': '이 오피스 하네스의 {held}',
  'cf.shared.wtContinue': '우리 쓰기는 자체 worktree(`<저장소>.oma-wt/`)에서 하므로 계속 진행합니다',
  'cf.shared.heldResume': '{held}을(를) 보류했습니다 — 그쪽이 끝나면 자동으로 재개합니다',
  'cf.shared.longWhat': '다른 도구({who})가 {min}분째 {where}에서 작업 중이에요.',
  'cf.shared.longWith': '이 오피스의 쓰기 작업 {n}개가 기다리는 중',
  'cf.shared.longWithAny': '이 오피스의 쓰기 작업이 기다리는 중',
  'cf.shared.fixDone': '그쪽 작업이 끝나면 풀려요',
  'cf.shared.fixMove': '그쪽을 다른 작업 폴더(worktree)로 옮기면 풀려요',
  'cf.shared.fixSkip': '기다리는 작업을 건너뛰면 풀려요',
  'cf.shared.skipAction': '기다리는 작업 건너뛰기',
  'cf.shared.herdrWho': 'herdr `{name}`',
  'cf.shared.unnamedWho': '이름 없는 {agent} pane',
  'cf.shared.mainTree': '이 저장소 메인 트리 {path}',
  'cf.shared.mainFolder': '이 저장소의 메인 폴더',
  'cf.shared.writeTask': '쓰기 Task',
  'cf.shared.branchWho': '브랜치 `{branch}` 체크아웃',
  'cf.lock.what': '`.oma/lock` (끝난 프로세스의 잠금)',
  'cf.lock.with': '이 서버의 오피스 하네스',
  'cf.lock.fix': '죽은 pid의 잠금을 회수하고 이어서 맡았습니다',
  'cf.trigger.hookWhat': '{file}의 {event} 훅 `{command}` (다음 일을 보냄)',
  'cf.trigger.ourInstr': '이 오피스 하네스의 지시',
  'cf.trigger.hookFix1': '우리 지시는 훅이 아니라 서버 감시로만 보내서 겹쳐 반응하지 않습니다',
  'cf.trigger.hookFix2': '이 훅이 우리 pane에 지시를 보내면 그 pane을 "외부 사용 중"으로 두고 배정에서 뺍니다',
  'cf.trigger.ourAssign': '이 오피스 하네스 배정',
  'cf.trigger.excludedFix': '사용자가 하네스에서 뺐습니다 — 새 배정을 하지 않습니다',
  'cf.trigger.includeAction': '다시 하네스에 넣기',
  'cf.trigger.excluded': '하네스에서 뺌',
  'cf.trigger.foreignWhat': '`{name}`에 하네스가 보내지 않은 지시 ("{text}")',
  'cf.trigger.foreignFix': '이 pane을 "외부 사용 중"으로 두고 새 배정에서 뺐습니다 (30분 동안 외부 지시가 없으면 다시 배정)',
  'cf.trigger.external': '외부 사용 중',
  'cf.trigger.repeatWhat': '`{name}` pane에 다른 곳(사람·다른 오케스트레이터)이 계속 지시를 보냄',
  'cf.trigger.repeatWhatHook': '`{name}` pane에 다른 곳(사람·다른 오케스트레이터, 예: 훅 `{command}`)이 계속 지시를 보냄',
  'cf.trigger.repeatFix1': '다른 쪽 트리거(훅·스크립트)가 이 pane에 보내지 않게 하면 해결됩니다',
  'cf.trigger.repeatFix2': '또는 이 pane을 하네스에서 빼면 해결됩니다',
  'cf.trigger.excludeAction': '이 pane을 하네스에서 빼기',
  'cf.perm.planWhat': '`{name}`가 plan(계획) 모드',
  'cf.perm.defaultWhat': '`{name}`가 default(매번 승인) 모드',
  'cf.perm.writeWith': '역할 `{role}`의 파일 수정·명령 실행 (승인 대기로 멈춤) — 이 pane에는 배정을 보류했습니다',
  'cf.perm.gitWith': '역할 `{role}`의 git 명령 (승인 대기로 멈춤) — 이 pane에는 배정을 보류했습니다',
  'cf.perm.fix1': '`--permission-mode auto`(또는 acceptEdits)로 다시 띄우면 해결됩니다',
  'cf.perm.fix2': '또는 이 역할을 수동 승인으로 쓰려면 "위험 수용"을 누르세요 (배정 재개)',
  'cf.perm.held': '{mode} 모드',
  'cf.codex.sandbox': 'sandbox {list}',
  'cf.codex.sandboxUnknown': 'sandbox 모름',
  'cf.codex.what': 'Codex 역할 `{role}` ({sandbox})',
  'cf.codex.withWrite': '역할 경계 훅 — Codex는 Claude 훅을 쓰지 않아 경로·git: {git} 제한을 강제할 수 없음',
  'cf.codex.withRead': '역할 경계 훅 — Codex는 Claude 훅을 쓰지 않아 읽기 전용을 강제할 수 없음',
  'cf.codex.fixWrite': 'sandbox를 workspace-write로 두고 경로·git 제한은 사람이 확인하면 됩니다',
  'cf.codex.fixRead': '`codex --sandbox read-only`로 띄우면 해결됩니다',
  'cf.codex.fixClaude': '또는 이 역할을 claude로 바꾸면 해결됩니다',
  'cf.codex.fixAccept': '또는 위험을 받아들이면(위험 수용) 이 안내를 닫습니다',
  'cf.codex.action': '{role}을 claude로 바꾸기',
  'cf.cost.lounge': '라운지',
  'cf.cost.elsewhere': '다른 곳',
  'cf.cost.what': '오늘 {kind} 사용량의 {pct}%({others} / {total})를 다른 오피스·하네스가 씀 (최다: {top} {topUsd})',
  'cf.cost.with': '{kind} 레이트리밋({reason}) → 이 오피스 새 배정 중지 (이 오피스 {mine})',
  'cf.cost.fix1': '{top}을(를) 잠시 멈추면 해결됩니다',
  'cf.cost.fix2': '또는 이 오피스 역할 kind를 {alt}로 바꾸면 해결됩니다',
  'cf.cost.fix3': '또는 쿨다운이 끝나면({until}) 자동으로 재개합니다',
  'cf.limit.what': '{kind} 레이트리밋 ({reason})',
  'cf.limit.with': '이 오피스 새 배정',
  'cf.limit.fix': '새 배정을 멈췄습니다 (진행 중인 작업은 계속) — {until}에 쿨다운이 끝나면 자동으로 재개합니다',
  'cf.doc.project': '프로젝트 {path}',
  'cf.doc.global': '전역 {path}',
  'cf.res.gone': '조건이 사라짐',
  'cf.res.accepted': '위험 수용',
  'cf.res.prefix': '접두사를 {to}(으)로 변경',
  'cf.res.role': '역할 {role} 수정',
  'cf.res.excluded': '{name}을(를) 하네스에서 뺌',
  'cf.res.skipped': '보류된 Task 건너뜀',
  'cf.err.noConfig': 'config.json 없음',
  'cf.err.notAction': '이 충돌에 없는 조치입니다: {action}',
  'cf.err.unknownAction': '모르는 조치: {action}',
  'cf.err.noRoles': '역할 폴더가 없습니다',
  'cf.err.noRole': '역할 없음: {role}',

  // ─── git actions ───
  'git.unknownToken': '미리보기가 없거나 이미 쓴 토큰입니다. 다시 미리보기 하세요.',
  'git.expired': '미리보기가 만료됐습니다. 다시 미리보기 하세요.',
  'git.confirmBranch': '기본 브랜치로 보내려면 브랜치 이름({branch})을 정확히 입력해야 합니다.',
  'git.busy': '이 저장소에서 이미 작업이 실행 중입니다 ({action}).',
  'git.changedSincePreview': '미리보기 뒤에 HEAD나 스테이징이 바뀌었습니다. 다시 미리보기 하세요.',
  'git.dirty': '작업 트리에 변경이 있습니다. 먼저 커밋하거나 stash 하세요.',
  'git.failed': '실패',
  'git.gitFailed': 'git 실패',
  'git.noRemoteFetch': '원격(remote)이 없어 가져올 곳이 없습니다.',
  'git.fetchSummary': '원격의 새 커밋·브랜치 정보를 가져옵니다 (작업 트리는 바뀌지 않음)',
  'git.alreadyOn': '이미 {branch} 브랜치입니다.',
  'git.noLocalBranch': '로컬 브랜치 {branch}가 없습니다.',
  'git.switchSummary': '{branch} 브랜치로 전환합니다',
  'git.badBranchName': '브랜치 이름으로 쓸 수 없습니다: {name}',
  'git.branchExists': '이미 있는 브랜치입니다: {name}',
  'git.branchSummary': '{from}에서 새 브랜치 {name}를 만들고 전환합니다 (변경은 그대로 따라감)',
  'git.stageSummary': '파일 {n}개를 스테이징합니다',
  'git.unstageSummary': '파일 {n}개를 스테이징에서 뺍니다 (작업 트리 내용은 그대로)',
  'git.nothingStaged': '스테이징된 파일이 없습니다.',
  'git.conflictsLeft': '충돌이 남아 있어 커밋할 수 없습니다.',
  'git.commitSummary': '{branch}에 파일 {n}개를 커밋합니다',
  'git.detachedHead': '분리된 HEAD',
  'git.noGitAgent': '이 오피스에 git 에이전트(herdr 이름이 -git으로 끝남)가 없습니다.',
  'git.noHerdr': 'herdr를 찾을 수 없어 부탁을 보낼 수 없습니다.',
  'git.delegateSummary': '{name}에게 부탁합니다',
  'git.pushDetached': '분리된 HEAD에서는 push할 수 없습니다. 브랜치로 전환하세요.',
  'git.noRemote': '원격(remote)이 없습니다.',
  'git.noUpstreamRemote': 'upstream {upstream}의 원격을 찾지 못했습니다.',
  'git.nothingToPush': '보낼 커밋이 없습니다.',
  'git.pushSummary': '{branch}의 커밋 {n}개를 {where}에 올려요.',
  'git.pushSummaryUpstream': '{branch}의 커밋 {n}개를 {where}에 올려요. (upstream 연결)',
  'git.pushBranchOnly': '{branch} 브랜치를 {where}에 올려요. (upstream 연결 — 새 커밋 없음)',
  'git.remoteGithub': 'GitHub({remote})',
  'git.pushRejectedBehind': '원격에 새 커밋이 있어서 올리지 못했어요. 먼저 받아 합친 뒤(git pull --rebase) 다시 올리세요.',
  'git.pushBehind': '{summary} — 원격이 {n}개 앞서 있어 거절될 수 있습니다',
  'git.noGithub': 'GitHub 원격이 없는 저장소입니다.',
  'git.githubUnavailable': 'GitHub에 연결되지 않았습니다: {reason}',
  'git.prDetached': '분리된 HEAD에서는 PR을 만들 수 없습니다.',
  'git.notOnRemote': '이 브랜치가 아직 원격에 없습니다. 먼저 push 하세요.',
  'git.unpushed': '원격에 보내지 않은 커밋 {n}개가 있습니다. 먼저 push 하세요.',
  'git.sameBase': 'base와 head가 같습니다.',
  'git.prExists': '이 브랜치의 열린 PR이 이미 있습니다: #{n}',
  'git.prSummary': '{repo}에 {head} → {base} PR을 만듭니다',
  'git.llmEmpty': 'LLM 응답이 비어 있습니다',
  'git.autoFetch': '자동 fetch',

  // ─── GitHub (gh) ───
  'gh.notInstalled': 'gh CLI가 설치되어 있지 않습니다',
  'gh.notLoggedIn': 'gh에 로그인되어 있지 않습니다 (gh auth login)',
  'gh.rateLimited': 'GitHub API 사용 한도에 걸렸습니다 — 잠시 뒤 다시 시도합니다',
  'gh.repoNotFound': 'GitHub에서 저장소를 찾을 수 없습니다 (권한 확인)',
  'gh.slow': 'GitHub 응답이 늦습니다 — 잠시 뒤 다시 시도합니다',
  'gh.failed': 'gh 호출 실패: {error}',
  'gh.loading': 'GitHub 정보를 불러오는 중',

  // ─── command preview placeholders ───
  'cmd.ph': '{before}{ph}{after}',
  'ph.message': '<메시지>',
  'ph.files': '<{n}개>',
  'ph.newPane': '<새 pane>',

  // ─── harness setup / roles / pane start ───
  'oma.noRepoFolder': '이 오피스는 저장소 폴더가 없습니다 (라운지·이름만 있는 오피스)',
  'oma.notRepoRoot': '이 오피스 폴더는 git 저장소 최상위가 아닙니다',
  'oma.committed': '이 저장소는 .oma/를 git에 커밋해 두었습니다. 저장소가 보낸 지시를 에이전트에게 자동으로 보내지 않도록 하네스 런타임을 시작하지 않습니다 (.oma/를 추적에서 빼면 다시 시작됩니다: git rm -r --cached .oma).',
  'oma.alreadyInit': '이미 초기화된 오피스입니다 (.oma/config.json)',
  'oma.prefixTaken': "접두사 '{prefix}'를 이미 {takenBy}이(가) 쓰고 있습니다 (추천: {suggestion})",
  'oma.notInit': '하네스가 초기화되지 않은 오피스입니다 (.oma/config.json 없음)',
  'role.missing': "역할 '{name}'이(가) 없습니다",
  'role.missingOrBroken': "역할 '{name}'이(가) 없거나 파일에 오류가 있습니다",
  'role.fileExists': '역할 파일 {file}이(가) 이미 있습니다',
  'role.cantSave': '저장할 수 없습니다',
  'role.noHerdr': 'herdr를 찾을 수 없어 pane을 띄울 수 없습니다',
  'role.herdrReadFailed': 'herdr를 읽지 못했습니다: {error}',
  'role.herdrCallFailed': 'herdr 호출이 실패했습니다: {error}',
  'pane.alreadyRunning': 'herdr 에이전트 `{agent}`가 이미 떠 있습니다',
  'pane.resolveFirst': '충돌을 먼저 해결하세요: {list}',
  'pane.blocker': '{what} ↔ {with}',
  'pane.blockerCode': '{code} {what} ↔ {with}',
  'pane.createFailed': 'pane을 만들지 못했습니다: {error}',
  'pane.noPaneId': 'herdr가 새 pane id를 돌려주지 않았습니다',
  'pane.started': '{agent}를 띄웠습니다 (pane {pane})',
  'pane.trustPending': '승인 대기 — 새 패널에서 폴더 신뢰를 직접 승인하세요',
  'pane.startFailed': '에이전트를 시작하지 못했습니다 (pane {pane}): {error}',
  'skill.confirmRequired': '확인 창에서 동의한 뒤에만 설치합니다 (confirm: true)',
  'skill.conflict': '같은 이름의 스킬이 이미 있습니다 ({path}) — 덮어쓰지 않습니다. 그 폴더를 옮기거나 지운 뒤 다시 설치하세요',
  'skill.conflictShort': '같은 이름의 스킬이 이미 있습니다 ({path}) — 덮어쓰지 않습니다',

  // ─── generic ───
  'raw': '{s}',
  'join.dot': '{a} · {b}',
  'join.colon': '{a}: {b}',
  'join.slash': '{a} / {b}',
} as const satisfies Record<string, string>;

export type SrvCode = keyof typeof SRV_KO;

export function msg(code: SrvCode, params?: Record<string, MsgParam>): Msg {
  return params ? { code, params } : { code };
}

export function isMsg(x: unknown): x is Msg {
  return typeof x === 'object' && x !== null && typeof (x as Msg).code === 'string';
}

/** `{name}` → params.name (모르는 자리는 그대로 둔다) */
export function interpolate(tpl: string, params?: Record<string, string | number>): string {
  if (!params) return tpl;
  return tpl.replace(/\{(\w+)\}/g, (all, k: string) => (k in params ? String(params[k]) : all));
}

/** 코드 → 템플릿 (lookup이 모르는 코드면 SRV_KO) 으로 그린다. 중첩 Msg 매개변수도 같은 lookup으로 */
export function formatMsg(m: Msg, lookup: (code: string) => string | undefined): string {
  const tpl = lookup(m.code) ?? (SRV_KO as Record<string, string>)[m.code] ?? m.code;
  if (!m.params) return tpl;
  const flat: Record<string, string | number> = {};
  for (const [k, v] of Object.entries(m.params)) flat[k] = isMsg(v) ? formatMsg(v, lookup) : v;
  return interpolate(tpl, flat);
}

/** 여러 조각을 " · "로 잇는다 (조각이 Msg여도 언어마다 그려지게) */
export function joinDot(parts: readonly MsgParam[]): MsgParam {
  if (!parts.length) return '';
  return parts.slice(1).reduce<MsgParam>((a, b) => msg('join.dot', { a, b }), parts[0]!);
}

/** 문자열 또는 Msg → 한국어 문자열 */
export function textOf(x: MsgParam): string {
  return isMsg(x) ? koText(x) : String(x);
}

/** 서버 쪽 한국어 문자열 (예전 필드·로그용) */
export function koText(m: Msg): string {
  return formatMsg(m, (c) => (SRV_KO as Record<string, string>)[c]);
}
