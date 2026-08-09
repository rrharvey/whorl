#!/bin/bash
# Claude Code status line: model (+ effort), context usage bar (5% steps), 5h rate-limit window, git branch, cwd

input=$(cat)

# --- colors (bright ANSI variants for legibility on a dark background) ---
RESET=$'\033[0m'
CYAN=$'\033[96m'
YELLOW=$'\033[93m'
GREEN=$'\033[92m'
MAGENTA=$'\033[95m'
WHITE=$'\033[97m'
RED=$'\033[91m'

# --- cwd ---
cwd=$(echo "$input" | jq -r '.workspace.current_dir // .cwd // empty')
if [ -n "$cwd" ]; then
    dir_display="${cwd/#$HOME/~}"
else
    dir_display="?"
fi

# --- advisor-running indicator (best-effort; relies on undocumented transcript internals,
# verified against Claude Code 2.1.226 — degrades to no indicator if the format changes) ---
advisor_display=""
transcript_path=$(echo "$input" | jq -r '.transcript_path // empty')
if [ -n "$transcript_path" ] && [ -r "$transcript_path" ]; then
    advisor_display=$(tail -n 200 "$transcript_path" 2>/dev/null | jq -Rrn '
        [inputs | fromjson? // empty] as $lines
        | ([$lines[] | select(.type=="assistant") | .message.content[]?
            | select(.type=="advisor_tool_result") | .tool_use_id]) as $done
        | [$lines[] | select(.type=="assistant")
            | select(any(.message.content[]?; .type=="server_tool_use" and .name=="advisor"))
            | {id: (.message.content[] | select(.type=="server_tool_use" and .name=="advisor") | .id),
               model: .advisorModel}]
        | map(select(.id as $i | ($done | index($i)) | not))
        | if length > 0 then "advising:" + (.[-1].model // "advisor") else empty end
    ' 2>/dev/null)
fi

# --- model (with reasoning effort, when present) ---
model_display=$(echo "$input" | jq -r '.model.display_name // empty')
effort=$(echo "$input" | jq -r '.effort.level // empty')
[ -n "$effort" ] && model_display="${model_display} (${effort})"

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

# --- assemble: model:ctx:5h:branch:cwd ---
first=1
emit() {
    local color="$1" text="$2"
    [ -z "$text" ] && return
    if [ "$first" -eq 1 ]; then
        printf "%s%s%s" "${color}" "${text}" "${RESET}"
        first=0
    else
        printf " %s%s%s" "${color}" "${text}" "${RESET}"
    fi
}
emit "${WHITE}" "${model_display}"
emit "${GREEN}" "${ctx_display}"
emit "${MAGENTA}" "${five_display}"
emit "${RED}" "${advisor_display}"
[ -n "$branch" ] && emit "${YELLOW}" "(${branch})"
emit "${CYAN}" "${dir_display}"
printf "\n"
