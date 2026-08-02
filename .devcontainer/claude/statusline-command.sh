#!/bin/bash
# Claude Code status line: cwd, git branch, context usage bar (5% steps), 5h rate-limit window

input=$(cat)

# --- colors (dim variants, since Claude Code renders the status line dimmed) ---
DIM=$'\033[2m'
RESET=$'\033[0m'
CYAN=$'\033[36m'
YELLOW=$'\033[33m'
GREEN=$'\033[32m'
MAGENTA=$'\033[35m'
GRAY=$'\033[90m'

# --- cwd ---
cwd=$(echo "$input" | jq -r '.workspace.current_dir // .cwd // empty')
if [ -n "$cwd" ]; then
    dir_display="${cwd/#$HOME/~}"
else
    dir_display="?"
fi

# --- model ---
model_display=$(echo "$input" | jq -r '.model.display_name // empty')

# --- git branch (skip optional locks so we never block/contend with other git ops) ---
branch=""
if [ -n "$cwd" ] && git -C "$cwd" --no-optional-locks rev-parse --is-inside-work-tree >/dev/null 2>&1; then
    branch=$(git -C "$cwd" --no-optional-locks symbolic-ref --short HEAD 2>/dev/null)
    if [ -z "$branch" ]; then
        branch=$(git -C "$cwd" --no-optional-locks rev-parse --short HEAD 2>/dev/null)
    fi
fi

# --- context window usage bar, 5% per segment (20 segments total) ---
used_raw=$(echo "$input" | jq -r '.context_window.used_percentage // empty')
if [ -n "$used_raw" ]; then
    used_int=$(printf '%.0f' "$used_raw")
    segments=20
    filled=$(( used_int / 5 ))
    [ "$filled" -gt "$segments" ] && filled=$segments
    empty=$(( segments - filled ))
    bar=""
    # GNU tr is byte-oriented, so `tr ' ' '█'` emits only the first byte of the
    # 3-byte UTF-8 sequence and the terminal shows U+FFFD. Repeat in bash instead.
    for ((i = 0; i < filled; i++)); do bar+="█"; done
    for ((i = 0; i < empty; i++)); do bar+="-"; done
    ctx_display="[${bar}] ${used_int}%"
else
    ctx_display=""
fi

# --- 5-hour rate limit window (usage % and reset time) ---
five_hour=$(echo "$input" | jq -r '.rate_limits.five_hour.used_percentage // empty')
five_resets_at=$(echo "$input" | jq -r '.rate_limits.five_hour.resets_at // empty')
if [ -n "$five_hour" ]; then
    five_int=$(printf '%.0f' "$five_hour")
    five_display="5h:${five_int}%"
    if [ -n "$five_resets_at" ]; then
        reset_time=$(date -d "@${five_resets_at}" '+%H:%M' 2>/dev/null || date -r "${five_resets_at}" '+%H:%M' 2>/dev/null)
        [ -n "$reset_time" ] && five_display="${five_display} ↻${reset_time}"
    fi
else
    five_display=""
fi

# --- assemble ---
printf "%s%s%s" "${DIM}${CYAN}" "${dir_display}" "${RESET}"
[ -n "$branch" ] && printf " %s(%s)%s" "${DIM}${YELLOW}" "${branch}" "${RESET}"
[ -n "$model_display" ] && printf " %s%s%s" "${DIM}${GRAY}" "${model_display}" "${RESET}"
[ -n "$ctx_display" ] && printf " %s%s%s" "${DIM}${GREEN}" "${ctx_display}" "${RESET}"
[ -n "$five_display" ] && printf " %s%s%s" "${DIM}${MAGENTA}" "${five_display}" "${RESET}"
printf "\n"
