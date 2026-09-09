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
LOG_FILE="/Users/watarugoto/Library/Logs/claude_discord_bridge_wrapper.log"
BOT_LOG_FILE="/Users/watarugoto/Library/Logs/claude_discord_bridge_bot.log"

export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:$PATH"

log_msg() {
  local timestamp=$(date '+%Y-%m-%d %H:%M:%S')
  echo "[$timestamp] $1" | tee -a "$LOG_FILE"
}

rotate_log_if_needed() {
  local log_file=$1
  local max_size=$((10 * 1024 * 1024))  # 10MB

  if [ -f "$log_file" ] && [ $(stat -f%z "$log_file") -gt $max_size ]; then
    local backup="${log_file}.$(date +%s).bak"
    mv "$log_file" "$backup"
    log_msg "Rotated log file to $backup"
  fi
}

log_msg "run_bot.sh started (PID: $$)"
rotate_log_if_needed "$LOG_FILE"
rotate_log_if_needed "$BOT_LOG_FILE"

cd "$PROJECT_DIR" || {
  log_msg "ERROR: Failed to cd to $PROJECT_DIR"
  exit 1
}

if ! tmux has-session -t "$SESSION_NAME" 2>/dev/null; then
  log_msg "Creating tmux session: $SESSION_NAME"
  # Redirect bot's stdout/stderr to log file and also capture it in tmux
  tmux new-session -d -s "$SESSION_NAME" -c "$PROJECT_DIR" \
    "exec bun run src/index.ts 2>&1 | tee -a '$BOT_LOG_FILE'" 2>&1 | tee -a "$LOG_FILE"
  sleep 1
  log_msg "tmux session created"
else
  log_msg "tmux session already exists"
fi

log_msg "Starting polling loop..."
last_check=$(date +%s)
check_interval=30

while tmux has-session -t "$SESSION_NAME" 2>/dev/null; do
  now=$(date +%s)
  if [ $((now - last_check)) -ge $check_interval ]; then
    pane_count=$(tmux list-panes -t "$SESSION_NAME" 2>/dev/null | wc -l)
    if [ $pane_count -gt 0 ]; then
      log_msg "Bot session alive (panes: $pane_count)"
    fi
    last_check=$now
  fi
  sleep 5
done

log_msg "tmux session ended - Bot crashed or was terminated"
exit 1
