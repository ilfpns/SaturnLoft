#!/bin/bash
# herdr pane 이름으로 역할을 구분해 역할 밖의 작업을 막는다. exit 2 = block.
#   master : 지휘만. 코드 파일 수정·git 쓰기 금지 (문서 *.md, .claude/, .herdr/ 는 허용)
#   dev    : 구현. git 쓰기 금지
#   git    : 커밋. 코드 파일 수정 금지 (.gitignore, .gitattributes, .herdr/ 는 허용)
# herdr 밖이거나 이름 없는 pane 에는 제한을 걸지 않는다.
[ "${HERDR_ENV:-}" = 1 ] && [ -n "${HERDR_PANE_ID:-}" ] || exit 0
command -v jq >/dev/null || exit 0
role=$(herdr agent get "$HERDR_PANE_ID" 2>/dev/null | jq -r '.result.agent.name // empty')
role="${role#oma-}"
role="${role%-[0-9]*}"   # oma-dev-2 → dev
case "$role" in master|dev|git|harness|design|biz|qa|manager|sec|onboard|app) ;; *) exit 0 ;; esac

input=$(cat)
tool=$(jq -r '.tool_name // empty' <<<"$input")
root="${CLAUDE_PROJECT_DIR:-$(pwd)}"
git_write='(^|[;&|(] *)git( +-C +[^ ]+)? +(init|add|commit|checkout|switch|branch|merge|rebase|reset|push|pull|stash|tag|restore|rm|mv|cherry-pick|revert|clean|worktree|am|apply)( |$)'

case "$tool" in
  Edit|Write|NotebookEdit|MultiEdit)
    file=$(jq -r '.tool_input.file_path // .tool_input.notebook_path // empty' <<<"$input")
    case "$file" in "$root"/*) ;; *) exit 0 ;; esac   # 프로젝트 밖(스크래치패드 등)은 자유
    rel="${file#"$root"/}"
    case "$role" in
      master)
        case "$rel" in *.md|.claude/*|.herdr/*|docs/*) exit 0 ;; esac
        echo "Blocked: master는 코드를 직접 고치지 않는다 — dev에게 작업 파일로 넘겨라 ($rel)" >&2; exit 2 ;;
      harness)
        case "$rel" in .herdr/harness/*|docs/harness/*) exit 0 ;; esac
        echo "Blocked: harness 설계자는 .herdr/harness/ 계획서만 쓴다 — 구현은 master에게 넘겨라 ($rel)" >&2; exit 2 ;;
      design)
        case "$rel" in .herdr/design/*|docs/design/*) exit 0 ;; esac
        echo "Blocked: 디자이너는 .herdr/design/ 브리프·시안만 쓴다 — 구현은 master에게 넘겨라 ($rel)" >&2; exit 2 ;;
      biz)
        case "$rel" in .herdr/business/*|docs/business/*) exit 0 ;; esac
        echo "Blocked: 비즈니스 담당은 .herdr/business/ 문서만 쓴다 — 제품 반영은 master에게 넘겨라 ($rel)" >&2; exit 2 ;;
      manager)
        case "$rel" in .herdr/manager/*) exit 0 ;; esac
        echo "Blocked: 매니저는 .herdr/manager/ 메모만 쓴다 ($rel)" >&2; exit 2 ;;
      qa)
        case "$rel" in .herdr/qa/*|.herdr/tasks/qa-*) exit 0 ;; esac
        echo "Blocked: QA는 코드를 고치지 않는다 — 버그는 보고서로 master에게 ($rel)" >&2; exit 2 ;;
      git)
        case "$rel" in .gitignore|.gitattributes|.herdr/*) exit 0 ;; esac
        echo "Blocked: git 담당은 코드 파일을 수정하지 않는다 — master에게 보고해라 ($rel)" >&2; exit 2 ;;
    esac ;;
  Bash)
    cmd=$(jq -r '.tool_input.command // empty' <<<"$input")
    # heredoc 본문과 따옴표 안의 글자는 명령이 아니므로 지우고 검사한다
    code=$(printf '%s' "$cmd" | python3 -c '
import re, sys
s = sys.stdin.read()
out, lines, i = [], s.split("\n"), 0
while i < len(lines):
    line = lines[i]; out.append(line)
    for m in re.finditer(r"<<-?\s*([\x27\"]?)(\w+)\1", line):
        end = m.group(2); i += 1
        while i < len(lines) and lines[i].strip() != end: i += 1
    i += 1
s = "\n".join(out)
s = re.sub(r"\x27[^\x27]*\x27", "\x27\x27", s)
s = re.sub(r"\"(?:\\.|[^\"\\])*\"", "\"\"", s)
s = re.sub(r"git( +-C +\S+)? +worktree +list\b", "", s)
s = re.sub(r"git( +-C +\S+)? +branch +(--show-current|--list|-a|-v|-vv|-r)\b", "", s)
print(s)' 2>/dev/null || printf '%s' "$cmd")
    if [ "$role" != git ] && grep -Eq "$git_write" <<<"$code"; then
      echo "Blocked: git 쓰기 명령은 git 담당만 한다 — master를 통해 git pane에 맡겨라" >&2; exit 2
    fi ;;
esac
exit 0
