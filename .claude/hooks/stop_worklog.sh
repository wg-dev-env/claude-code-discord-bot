#!/bin/bash
# 作業ログの書き漏れ確認（Stop フック）。
#
# この会話が始まった後で、かつ作業ログ（Obsidian の 00_作業ログ.md）を最後に書いた後に、
#   - コミットがある、または
#   - 未コミットの変更ファイルが更新されている
# ときは、exit 2 で Claude に追記を促す。何も無ければ黙って終わる（質問だけのターンでは出ない）。
# 会話の開始時刻は transcript ファイルの作成時刻で見る（前の会話の残りの変更で毎回止めないため）。
#
# 出さないとき:
#   - このフックで一度止めた直後（stop_hook_active。追記できない事情があるときに堂々巡りしないため）
#   - Firstmate の作業者（linked worktree で動く。作業ログは Firstmate が書くため）
#   - 作業ログのファイルが見つからない（iCloud 未同期など）
#
# プロジェクトごとに違うのは WORKLOG の1行だけ（Vault 直下からの相対パス）。

WORKLOG="01_Projects/60_claude-discord-bridge/00_作業ログ.md"

input=$(cat)
if echo "$input" | grep -q '"stop_hook_active"[[:space:]]*:[[:space:]]*true'; then
  exit 0
fi

cd "${CLAUDE_PROJECT_DIR:-$(dirname "$0")/../..}" || exit 0

# linked worktree では git-dir と git-common-dir が食い違う。
git_dir=$(git rev-parse --absolute-git-dir 2>/dev/null) || exit 0
common_dir=$(cd "$(git rev-parse --git-common-dir 2>/dev/null)" 2>/dev/null && pwd -P)
[ "$git_dir" != "$common_dir" ] && exit 0

worklog="$HOME/Library/Mobile Documents/iCloud~md~obsidian/Documents/おりんの宝物/$WORKLOG"
[ -f "$worklog" ] || exit 0

# 基準時刻 = 作業ログの最終更新と、この会話の開始のうち遅いほう。
since=$(stat -f %m "$worklog")
transcript=$(echo "$input" | sed -n 's/.*"transcript_path"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p')
if [ -n "$transcript" ] && [ -f "$transcript" ]; then
  started=$(stat -f %B "$transcript")
  [ "$started" -gt "$since" ] && since=$started
fi

reasons=()

last_commit=$(git log -1 --format=%ct 2>/dev/null)
if [ -n "$last_commit" ] && [ "$last_commit" -gt "$since" ]; then
  reasons+=("作業ログより後のコミット: $(git log -1 --format='%h %s')")
fi

while IFS= read -r line; do
  path=${line:3}
  path=${path##* -> }
  path=${path%\"}; path=${path#\"}
  [ -e "$path" ] || continue
  if [ "$(stat -f %m "$path")" -gt "$since" ]; then
    reasons+=("作業ログより新しい未コミットの変更: $path")
    break
  fi
done < <(git status --porcelain 2>/dev/null)

[ ${#reasons[@]} -eq 0 ] && exit 0

{
  echo "作業ログ（Obsidian ${WORKLOG}）が未更新です。"
  printf '  - %s\n' "${reasons[@]}"
  echo "CLAUDE.md の作業ログのルールに従い、今日の見出し（## YYYY-MM-DD）の下にタスク／完了／決定を追記してから終わってください。"
  echo "記録するものが無い場合は、その理由を一言伝えて終わってください。"
} >&2
exit 2
