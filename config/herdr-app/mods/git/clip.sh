#!/bin/sh
# The clipboard as Hex does it: a text goes into the clipboard history (Noctalia), and
# the clipboard from before comes back as the current item.
#   clip.sh save <dir>      keeps the current clipboard (its first type) in <dir>
#   clip.sh restore <dir>   once Noctalia shows <dir>/text, puts the kept clipboard back
# The caller copies <dir>/text between the two. Run restore detached (setsid -f).
dir=$2
case $1 in
save)
  rm -f "$dir/prev" "$dir/type" "$dir/sensitive"
  types=$(wl-paste --list-types 2>/dev/null) || exit 0
  type=$(printf '%s\n' "$types" | head -n1)
  [ -n "$type" ] || exit 0
  wl-paste --no-newline --type "$type" > "$dir/prev" 2>/dev/null || exit 0
  printf '%s' "$type" > "$dir/type"
  # A password manager's copy stays out of the history when it comes back.
  printf '%s\n' "$types" | grep -q '^x-kde-passwordManagerHint$' && : > "$dir/sensitive"
  exit 0
  ;;
restore)
  want=$(cat "$dir/text")
  # Noctalia drops an entry whose read a new copy cancels: wait until it has the text.
  i=0
  while [ $i -lt 50 ]; do
    [ "$(noctalia msg clipboard-text 2>/dev/null)" = "$want" ] && break
    i=$((i + 1))
    sleep 0.02
  done
  sleep 0.05
  # A copy made meanwhile wins.
  [ "$(wl-paste --no-newline 2>/dev/null)" = "$want" ] || exit 0
  if [ -f "$dir/type" ]; then
    set -- --type "$(cat "$dir/type")"
    [ -f "$dir/sensitive" ] && set -- "$@" --sensitive
    wl-copy "$@" < "$dir/prev" >/dev/null 2>&1
  else
    wl-copy --clear
  fi
  ;;
esac
