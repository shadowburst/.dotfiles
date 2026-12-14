#!/usr/bin/env bash
set -euo pipefail

lone_tiles='
  map(select(.workspace != "" and (.pinned | not) and .scratchpad == ""))
  | group_by(.workspace)[]
  | select(length == 1)
  | .[0] | select(.floating | not)
'

maximize_if_still_lone() {
  local id=$1 already_sized

  # shortcut: focus can change after the check; use a window-ID action when Umbriel adds one.
  already_sized=$(umbriel windows --json | jq -r --arg id "$id" "$lone_tiles"'
    | select(.id == $id and .active)
    | .maximized or .maximized_to_edges or .fullscreen or .windowed_fullscreen
  ') || return 1

  case "$already_sized" in
    true) return 0 ;;
    false) umbriel msg window-toggle-maximize-to-edges >/dev/null ;;
    *) return 1 ;;
  esac
}

declare -A handled=()
umbriel subscribe windows | while IFS= read -r event; do
  tiles=$(jq -r ".data | $lone_tiles"' | [.id, .active] | @tsv' <<< "$event")
  declare -A lone=()
  while IFS=$'\t' read -r id active; do
    [[ -n "$id" ]] || continue
    lone[$id]=1
    if [[ "$active" == true && ! ${handled[$id]-} ]] && maximize_if_still_lone "$id"; then
      handled[$id]=1
    fi
  done <<< "$tiles"

  for id in "${!handled[@]}"; do
    [[ ${lone[$id]-} ]] || unset 'handled[$id]'
  done
done
