#!/usr/bin/env bash
# Moves the issues, open and closed, from rrharvey/whorl-archive to rrharvey/whorl.
#
# GitHub refuses to move an issue from a private repo to a public one, so the
# script makes rrharvey/whorl private while it runs and public again when it
# stops, even after a failure or Ctrl-C. The repo is new and has no stars or
# forks yet, so the switch costs nothing.
#
# Issues are moved oldest first, so they keep their order under the new numbers.
# GitHub keeps each issue's comments, state, labels and milestone, because the new
# repo already has the same labels and milestones. The old URL redirects to the new one.
#
# A few closed issues name private host apps. They stay behind in the archive.
#
# Usage: ./scripts/transfer-issues.sh       (asks before changing anything)
# Needs: gh, signed in as rrharvey.
# It appends old -> new numbers to ./issue-map.tsv. Claude can rebuild the map
# from issue titles, so nothing needs to be sent back.
set -euo pipefail

FROM=rrharvey/whorl-archive
TO=rrharvey/whorl
MAP=issue-map.tsv
# Closed issues whose text names a private host app.
SKIP=" 1 83 86 87 113 117 118 119 120 "

numbers=$(gh issue list --repo "$FROM" --state all --limit 1000 --json number --jq '.[].number' | sort -n)
todo=""
for n in $numbers; do
  case "$SKIP" in *" $n "*) ;; *) todo="$todo $n" ;; esac
done
count=$(echo $todo | wc -w | tr -d ' ')
if [ "$count" -eq 0 ]; then
  echo "No issues left to move in $FROM."
  exit 0
fi

echo "About to move $count issues from $FROM to $TO, oldest first."
echo "$TO will be private while they move, and public again afterwards."
read -r -p "Continue? [y/N] " answer
[ "$answer" = y ] || [ "$answer" = Y ] || { echo "Nothing changed."; exit 1; }

make_public() {
  echo "Making $TO public again."
  gh repo edit "$TO" --visibility public --accept-visibility-change-consequences
}
gh repo edit "$TO" --visibility private --accept-visibility-change-consequences
trap make_public EXIT

# Appends, so a rerun after a failure moves only what is left and keeps the map.
moved=0
for n in $todo; do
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
