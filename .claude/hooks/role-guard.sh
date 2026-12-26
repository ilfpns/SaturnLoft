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
case "$role" in master|dev|git) ;; *) exit 0 ;; esac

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
        case "$rel" in *.md|.claude/*|.herdr/*) exit 0 ;; esac
        echo "Blocked: master는 코드를 직접 고치지 않는다 — dev에게 작업 파일로 넘겨라 ($rel)" >&2; exit 2 ;;
      git)
        case "$rel" in .gitignore|.gitattributes|.herdr/*) exit 0 ;; esac
        echo "Blocked: git 담당은 코드 파일을 수정하지 않는다 — master에게 보고해라 ($rel)" >&2; exit 2 ;;
    esac ;;
  Bash)
    cmd=$(jq -r '.tool_input.command // empty' <<<"$input")
    if [ "$role" != git ] && grep -Eq "$git_write" <<<"$cmd"; then
      echo "Blocked: git 쓰기 명령은 git 담당만 한다 — master를 통해 git pane에 맡겨라" >&2; exit 2
    fi ;;
esac
exit 0
