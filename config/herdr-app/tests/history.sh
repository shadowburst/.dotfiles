#!/usr/bin/env bash
# Run: bash config/herdr-app/tests/history.sh
set -euo pipefail
reader=$(dirname "$0")/../mods/history/sessions.sh
fixture=$(mktemp -d)
trap 'rm -rf "$fixture"' EXIT
export HOME=$fixture PATH="$fixture:$PATH"
mkdir -p "$HOME/.claude/projects/example" "$HOME/.local/state/herdr-automations/runs/job/1"
echo '{"entrypoint":"opencode"}' > "$HOME/.claude/projects/example/sdk.jsonl"
echo '{"session":"automation"}' > "$HOME/.local/state/herdr-automations/runs/job/1/run.json"

cat > "$fixture/atuin" <<'SH'
#!/usr/bin/env bash
[[ $* == "threads list --this-host --exclude-subagents "* ]] || exit 1
jq -n '[{session_id:"hidden"}, {session_id:"automation"}, {preview:"hc send t7"},
        {cwd:"/tmp/scratch"}, {harness:"claude-code",session_id:"sdk"},
        {}, {harness:"claude-code",session_id:"cli",title:"Claude"}, {harness:"codex"}] |
  map({cwd:"/",updated_at:"2026-01-01T01:00:00.123+01:00",harness:"opencode",
       atuin_id:"thread",session_id:"native",preview:"first\nprompt"} + .)'
SH
cat > "$fixture/hc" <<'SH'
#!/usr/bin/env bash
case $1 in
  ls) echo '{"terminals":[{"state":"live","address":"t1","agent":"opencode"}]}' ;;
  get) echo '{"records":{"native":{}}}' ;;
esac
SH
chmod +x "$fixture/atuin" "$fixture/hc"
bash "$reader" 2 / hidden | jq -e '
  .here.tree == "/" and .sessions[0].repo == "/" and
  [.sessions[].id] == ["native","cli"] and .sessions[0].atuin_id == "thread" and
  .sessions[0].title == "first prompt" and .sessions[1].agent == "claude" and
  .live[0].address == "t1" and .live[0].ids == ["native"]'
