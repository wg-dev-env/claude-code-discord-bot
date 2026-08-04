#!/bin/bash
# launchdから常駐起動されるDiscord Botのラッパースクリプト。
# launchdはシェルのPATH/環境変数を継承しないため、ここで明示的に設定する。
#
# tmuxセッション内でbotを起動し、セッションが生きている間はこのスクリプト自体も
# 起動し続ける（tmux has-sessionをポーリング）。launchdのKeepAlive=trueと組み合わせることで、
# tmuxセッションが死んだ（=bot異常終了）タイミングでこのスクリプトも終了し、launchdが再起動、
# 再起動時に新しいtmuxセッションが作られる、という自己修復ループになる。
# 手動で `tmux attach -t claude-discord-bridge` すればbotの生ログをそのまま確認できる。

PROJECT_DIR="/Users/watarugoto/Documents/Claude_PJ/60_claude-discord-bridge"
SESSION_NAME="claude-discord-bridge"

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"

cd "$PROJECT_DIR" || exit 1

if ! tmux has-session -t "$SESSION_NAME" 2>/dev/null; then
  tmux new-session -d -s "$SESSION_NAME" -c "$PROJECT_DIR" "exec bun run src/index.ts"
fi

while tmux has-session -t "$SESSION_NAME" 2>/dev/null; do
  sleep 5
done
