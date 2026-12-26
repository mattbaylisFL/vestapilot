#!/usr/bin/env bash
# Text files in this repository are plain ASCII: no smart quotes, no long
# dashes, no invisible characters. The exceptions are the files that exist to
# handle such characters: the board character set and the fit tests.
set -euo pipefail
cd "$(dirname "$0")/.."

ALLOWED='src/core/fit/charset.ts src/core/fit/welcome.ts fixtures/fit-goldens.json test/fit.test.ts test/fixtures/fit-corpus.ts'
# An exported copy has no .gitattributes, and nothing left out to skip.
IGNORED=""
if [ -f .gitattributes ]; then IGNORED="$(sed -n 's|^/\([^ ]*\) export-ignore$|\1|p' .gitattributes)"; fi
status=0
while IFS= read -r file; do
  case " $ALLOWED " in *" $file "*) continue ;; esac
  case "$file" in *.png|*.ico|*.webp|package-lock.json) continue ;; esac
  # Files and folders left out of an exported copy are not checked.
  skip=0
  for ignored in $IGNORED; do
    case "$file" in "$ignored"|"$ignored"/*) skip=1 ;; esac
  done
  [ "$skip" = 1 ] && continue
  if LC_ALL=C grep -n '[^[:print:][:space:]]' "$file" >/dev/null 2>&1; then
    echo "Non-ASCII text in $file:"
    LC_ALL=C grep -n '[^[:print:][:space:]]' "$file" | head -5
    status=1
  fi
done < <(git ls-files)
exit $status
