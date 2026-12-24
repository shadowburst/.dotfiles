#!/usr/bin/env bash
# sessions.sh LIMIT HERE [HIDDEN_ID...] — local Atuin threads for the History dialog.
set -euo pipefail
shopt -s nullglob
limit=$1 here=$2
shift 2
[[ $limit =~ ^[1-9][0-9]*$ ]] || exit 2

# Automation and hidden ids are the agents' native ids, not Atuin's resume ids.
for run in "$HOME"/.local/state/herdr-automations/runs/*/*/run.json; do
  if id=$(jq -er '.session // empty' "$run" 2>/dev/null); then
    set -- "$@" "$id"
  fi
done

# Atuin also indexes OpenCode's Claude SDK transcripts, without exposing their entrypoint.
declare -A transcripts=()
for file in "$HOME"/.claude/projects/*/*.jsonl; do
  name=${file##*/}
  transcripts[${name%.jsonl}]=$file
done

threads() {
  # Most local threads can be SDK copies, helpers or removed worktrees.
  timeout 20 atuin threads list --this-host --exclude-subagents --limit "$((limit * 8 + $#))" --style json |
    jq -n --raw-output0 --args '
      INDEX($ARGS.positional[]; .) as $hidden |
      input | if type != "array" then error("Expected a list of Atuin threads") else .[] end |
      objects | select(.harness == "claude-code" or .harness == "opencode" or .harness == "codex") |
      select(.session_id and .atuin_id and .updated_at and (.cwd | type == "string")) |
      select($hidden[.session_id] == null) |
      (.preview // "") as $prompt |
      select($prompt | test("hc send t|<hc from=|You are a subagent spawned by another session\\.") | not) |
      select(.harness != "claude-code" or .title or ($prompt | startswith("/") | not)) |
      (if (.title // "") == "" then $prompt else .title end) as $title |
      select($title != "") |
      .session_id, .cwd, .harness,
      ({id: .session_id, atuin_id, folder: .cwd, updated: .updated_at,
        agent: (if .harness == "claude-code" then "claude" else .harness end),
        title: ($title | gsub("[\\r\\n]+"; " "))} | tojson)
    ' -- "$@"
}

# Emit one Git lookup per folder. Outside a repository the folder is its own scope.
declare -A seen=()
place() {
  local folder=$1 branch
  local -a git
  [[ -d $folder && ! ${seen[$folder]+yes} ]] || return 0
  seen[$folder]=1
  mapfile -t git < <(timeout 5 git -C "$folder" rev-parse --path-format=absolute \
    --git-common-dir --show-toplevel --abbrev-ref HEAD 2>/dev/null)
  branch=${git[2]-}
  [[ $branch != HEAD ]] || branch=
  jq -cn --arg folder "$folder" --arg common "${git[0]-}" --arg tree "${git[1]-}" --arg branch "$branch" '
    {folder: $folder, place: (if $tree == "" then {repo: $folder, tree: $folder, branch: ""}
      else {repo: ($common | sub("/\\.git/?$"; "")), tree: $tree, branch: $branch} end)}'
}

sessions() {
  local id folder harness row entry count=0
  place "$here"
  while IFS= read -r -d '' id && IFS= read -r -d '' folder &&
        IFS= read -r -d '' harness && IFS= read -r -d '' row; do
    (( count < limit )) || continue
    [[ $folder == /* && $folder != /tmp/* && -d $folder && -n $id ]] || continue
    if [[ $harness == claude-code && -n ${transcripts[$id]-} ]]; then
      entry=$(jq -nr 'first(inputs | .entrypoint // empty)' "${transcripts[$id]}" 2>/dev/null) || entry=
      [[ -z $entry || $entry == cli ]] || continue
    fi
    place "$folder"
    printf '%s\n' "$row"
    ((++count))
  done
}

# Terminal discovery is optional: a stopped core must not hide saved threads.
live() {
  local address agent info pid id
  timeout 5 hc ls --json | jq -r '.terminals[] | select(.state == "live") |
    select(.agent == "claude" or .agent == "codex" or .agent == "opencode") | [.address, .agent] | @tsv' |
  while IFS=$'\t' read -r address agent; do
    info=$(timeout 5 hc get "$address" --json) || continue
    if [[ $agent == opencode ]]; then
      jq -c --arg address "$address" '
        (.foreground.argv // []) as $args |
        {address: $address, folder: (.foreground.cwd // .cwd), title: .title,
         ids: [(.records // {} | keys[]), ($args | range(length - 1) as $i |
           select(.[$i] == "--session" or .[$i] == "-s") | .[$i+1])]}
      ' <<<"$info"
      continue
    fi
    pid=$(jq -er '.foreground.pid' <<<"$info") || continue
    if [[ $agent == claude ]]; then
      id=$(jq -er '.sessionId' "$HOME/.claude/sessions/$pid.json") || continue
    else
      id=$(readlink /proc/"$pid"/fd/* | sed -nE 's|.*/rollout-.*-([0-9a-f-]{36})\.jsonl$|\1|p' | head -n1) || continue
    fi
    [[ -z $id ]] || jq -cn --arg address "$address" --arg id "$id" '{address: $address, ids: [$id]}'
  done
}

threads "$@" | sessions | jq -cs --arg here "$here" --slurpfile live <(live 2>/dev/null) '
  INDEX(.[] | select(.place); .folder) as $places |
  {here: $places[$here].place, live: $live,
   sessions: [.[] | select(.id) | . + $places[.folder].place]}'
