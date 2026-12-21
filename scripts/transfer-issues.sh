#!/usr/bin/env bash
# Moves every issue, open and closed, from rrharvey/whorl-archive to rrharvey/whorl.
#
# Issues are moved oldest first, so they keep their order under the new numbers.
# GitHub keeps each issue's comments, state, labels and milestone, because the new
# repo already has the same labels and milestones. The old URL redirects to the new one.
#
# Usage: ./transfer-issues.sh            (asks before moving anything)
# Needs: gh, signed in as rrharvey.
# It appends old -> new numbers to ./issue-map.tsv. Claude can rebuild the map
# from issue titles, so nothing needs to be sent back.
set -euo pipefail

FROM=rrharvey/whorl-archive
TO=rrharvey/whorl
MAP=issue-map.tsv

numbers=$(gh issue list --repo "$FROM" --state all --limit 1000 --json number --jq '.[].number' | sort -n)
count=$(echo "$numbers" | grep -c . || true)
if [ "$count" -eq 0 ]; then
  echo "No issues left in $FROM."
  exit 0
fi

echo "About to move $count issues from $FROM to $TO, oldest first."
read -r -p "Continue? [y/N] " answer
[ "$answer" = y ] || [ "$answer" = Y ] || { echo "Nothing moved."; exit 1; }

# Appends, so a rerun after a failure moves only what is left and keeps the map.
moved=0
for n in $numbers; do
  url=$(gh issue transfer "$n" "$TO" --repo "$FROM")
  new=${url##*/}
  printf '%s\t%s\n' "$n" "$new" >> "$MAP"
  moved=$((moved + 1))
  echo "[$moved/$count] #$n -> #$new"
  # GitHub throttles bursts of writes, so space the calls out.
  sleep 1
done

echo
echo "Done: $moved issues moved. Map in $MAP."
echo "Left in $FROM: $(gh issue list --repo "$FROM" --state all --limit 1000 --json number --jq length)"
