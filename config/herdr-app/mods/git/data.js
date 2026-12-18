// The repository data the popup shows, and the commands it runs. No UI here.

import { agents, appHome, exec, panes, readTextFile, spaces } from "herdr";

// The agents in the New form. Each must be on PATH.
export const AGENT_KINDS = ["claude", "codex", "opencode"];
const DEFAULT_NAMING = ["textgen"];

// Runs a command and waits for it: { ok, out, err }. Pull, push and commit take another
// runner of this shape; the popup's runs them as tasks.
export async function runHere(argv, cwd, on) {
  try {
    const r = await exec(argv[0], argv.slice(1), { cwd, on });
    return { ok: r.code === 0, out: r.stdout ?? "", err: (r.stderr || r.stdout || "").trim() };
  } catch (e) {
    return { ok: false, out: "", err: String(e) };
  }
}

export const git = (cwd, args, on) => runHere(["git", ...args], cwd, on);

// worktrees.json, written by Nix: { naming_command, agents: { kind: { models, efforts } },
// opencode: { providers } }. The first value of each list is the default. OpenCode's
// models come from its service, limited to the listed providers.
export async function loadConfig() {
  let cfg = {};
  try {
    cfg = JSON.parse((await readTextFile(`${appHome()}/worktrees.json`)) ?? "{}");
  } catch {}
  return {
    naming_command: cfg.naming_command?.length ? cfg.naming_command : DEFAULT_NAMING,
    agents: cfg.agents ?? {},
    opencodeProviders: cfg.opencode?.providers ?? [],
  };
}

async function opencodeApi(cwd, path, on) {
  const r = await exec("sh", ["-c", 'exec timeout 20 opencode api get "$1"', "sh", path], { cwd, on });
  if (r.code !== 0) throw new Error(`opencode api get ${path}: ${(r.stderr || r.stdout).trim()}`);
  return JSON.parse(r.stdout).data ?? [];
}

// OpenCode's chat models, by provider in the order of `providers` (all when empty):
// [{ id, name, models: [{ id, name, variants }] }]. Its variants are the effort levels.
// A service that just started lists no models, then adds each provider as it loads
// (about a second): ask again until every wanted provider is there. Never an empty list.
export async function loadOpencodeModels(cwd, providers, on) {
  for (let tries = 1; ; tries++) {
    const [list, known] = await Promise.all([opencodeApi(cwd, "/api/model", on), opencodeApi(cwd, "/api/provider", on)]);
    const names = Object.fromEntries(known.map((p) => [p.id, p.name]));
    const ids = providers.length ? providers : [...new Set(list.map((m) => m.providerID))];
    const out = ids.map((id) => ({
      id,
      name: names[id] ?? id,
      models: list
        .filter((m) => m.providerID === id && m.type !== "image" && m.enabled !== false && m.status !== "deprecated")
        .map((m) => ({ id: m.id, name: m.name || m.id, variants: (m.variants ?? []).map((v) => (typeof v === "string" ? v : v.id)) })),
    })).filter((p) => p.models.length);
    const ready = out.length > 0 && (!providers.length || out.length === providers.length);
    if (ready || tries >= 10) {
      if (!out.length) throw new Error("OpenCode lists no models yet. Open the form again in a moment.");
      return out;
    }
    await exec("sleep", ["0.5"], { on });
  }
}

// The repository of a folder: its main checkout, name, and the current branch.
export async function detectRepo(cwd, machine = null) {
  if (!cwd) return null;
  const common = await git(cwd, ["rev-parse", "--path-format=absolute", "--git-common-dir"], machine);
  if (!common.ok) return null;
  const root = common.out.trim().replace(/\/\.git\/?$/, "");
  let base = (await git(cwd, ["branch", "--show-current"], machine)).out.trim();
  if (!base) base = (await git(cwd, ["rev-parse", "--short", "HEAD"], machine)).out.trim(); // detached
  const top = (await git(cwd, ["rev-parse", "--show-toplevel"], machine)).out.trim();
  return { root, name: root.split("/").pop(), base, top, machine };
}

export const rowName = (r) => r.remote ? `${r.remote}/${r.branch}` : r.branch || "(detached)";
export const rowRef = (r) => r.branch ? `refs/${r.remote ? `remotes/${r.remote}` : "heads"}/${r.branch}` : r.sha;
// A PR badge's color, as GitHub's PR states and the Spaces mod (spaces-pr/pr.js):
// open green, draft gray. wt lists open PRs only, so merged (purple) never shows.
export const prColor = (r, t) => r.review === "draft" ? t.dim : t.ansi2;
export const rowKey = (r) => r.branch ? JSON.stringify([rowRef(r), r.path || ""]) : r.path;

function rowData(it) {
  const w = it.worktree, d = it.default_branch, c = w?.changes ?? {};
  return {
    branch: it.branch ?? "",
    remote: it.remote ?? "",
    sha: it.head?.sha ?? "",
    upstream: it.upstream?.remote ? `${it.upstream.remote}/${it.upstream.branch}` : "",
    path: w?.path ?? "",
    main: Boolean(w?.main),
    dirty: Boolean(c.staged || c.modified || c.untracked || c.renamed || c.deleted || c.conflicted),
    merged: Boolean(d?.integration),
    ahead: d?.ahead ?? 0,
    behind: d?.behind ?? 0,
    pr: it.pr?.number ?? 0,
    review: it.pr?.review ?? "",
    date: 0,
    busy: false,
    spaces: [],
  };
}

function remoteParts(ref, remotes) {
  const short = ref.slice(13);
  const remote = remotes.find((name) => short.startsWith(`${name}/`)) ?? short.split("/")[0];
  return { remote, branch: short.slice(remote.length + 1) };
}

// Keep full ref identities: local and remote branches can have different tips.
export function parseRows(raw) {
  const list = JSON.parse(raw);
  return { def: list.repo?.default_branch ?? "", rows: list.items.map(rowData) };
}

// Worktrees first (the main checkout on top), then local branches, then remote ones;
// the newest commit first in each group. Both passes sort the same, so rows stay in place.
function sortRows(rows) {
  const group = (r) => (r.main ? 0 : r.path ? 1 : r.remote ? 3 : 2);
  return rows.sort((a, b) => group(a) - group(b) || b.date - a.date || rowName(a).localeCompare(rowName(b)) || a.path.localeCompare(b.path));
}

// Every row comes from Git's refs. Remote rows are the remote-tracking refs: Git's own
// cache of the last fetch, read with no network. `status: false` skips wt, so the rows
// show at once and stay `pending` (no status yet). `full` also asks the forge for the
// PRs, which needs the network.
export async function loadRows(repo, full, on, status = true) {
  try {
    let list;
    if (status) {
      const args = ["-C", repo, "list", "--format=json", "--branches", "--remotes", ...(full ? ["--full"] : ["--config-set", "list.full=false"])];
      const r = await exec("wt", args, { cwd: repo, on });
      if (r.code !== 0) return { error: `wt list: ${(r.stderr || r.stdout).trim()}` };
      list = parseRows(r.stdout);
    } else {
      const r = await git(repo, ["worktree", "list", "--porcelain", "-z"], on);
      if (!r.ok) return { error: r.err };
      list = { def: "", rows: r.out.split("\0\0").filter(Boolean).map((record) => {
        const fields = record.split("\0");
        const value = (key) => fields.find((f) => f.startsWith(`${key} `))?.slice(key.length + 1) ?? "";
        const path = value("worktree");
        return rowData({ branch: value("branch").replace(/^refs\/heads\//, ""), head: { sha: value("HEAD") }, worktree: { path, main: path === repo } });
      }) };
    }
    // wt can omit matching remote tips. Git is the authoritative ref catalog.
    const [refs, remoteList] = await Promise.all([
      git(repo, ["for-each-ref", "--format=%(refname)%00%(objectname)%00%(upstream:short)%00%(symref)%00%(committerdate:unix)", "refs/heads", "refs/remotes"], on),
      git(repo, ["remote"], on),
    ]);
    if (!refs.ok) return { error: refs.err };
    if (!remoteList.ok) return { error: remoteList.err };
    const remoteNames = remoteList.out.trim().split("\n").filter(Boolean).sort((a, b) => b.length - a.length);
    const byRef = new Map();
    for (const row of list.rows) byRef.set(rowRef(row), [...(byRef.get(rowRef(row)) ?? []), row]);
    for (const line of refs.out.trim().split("\n")) {
      const [ref, sha, upstream, symbolic, date] = line.split("\0");
      if (!ref || symbolic) continue;
      const { remote, branch } = ref.startsWith("refs/remotes/") ? remoteParts(ref, remoteNames) : { remote: "", branch: ref.slice(11) };
      if (remote && branch === "HEAD") continue;
      let rows = byRef.get(ref);
      if (!rows) {
        rows = [rowData({ branch, remote })];
        list.rows.push(...rows);
      }
      for (const row of rows) Object.assign(row, { sha: sha ?? row.sha, upstream: upstream ?? row.upstream, date: Number(date) || 0 });
    }
    if (!status) for (const row of list.rows) row.pending = true;
    sortRows(list.rows);
    return list;
  } catch (e) {
    return { error: `wt list: ${e}` };
  }
}

const inside = (p, dir) => p === dir || p.startsWith(dir + "/");

// The spaces and the agents of each checkout. A space or an agent belongs to the
// checkout with the longest path that holds its folder (worktrees can be inside
// the main checkout).
export function attach(rows, machine = null) {
  const holder = (cwd) => {
    let best = null;
    for (const r of rows) if (r.path && cwd && inside(cwd, r.path) && (!best || r.path.length > best.path.length)) best = r;
    return best;
  };
  const ps = panes();
  for (const s of spaces()) {
    if ((s.machine ?? null) !== machine) continue;
    const tabs = new Set(s.tabs.map((t) => t.id));
    const r = holder(ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder);
    if (r) r.spaces.push(s.id);
  }
  const tabs = new Set(spaces().filter((s) => (s.machine ?? null) === machine).flatMap((s) => s.tabs.map((t) => t.id)));
  const cwd = Object.fromEntries(ps.filter((p) => tabs.has(p.tab)).map((p) => [p.pane, p.cwd]));
  for (const a of agents()) {
    const r = holder(cwd[a.pane]);
    if (!r) continue;
    const busy = a.status === "working" || a.status === "blocked";
    r.busy ||= busy;
  }
  return rows;
}

// Choices keep remote prefixes; the bare sets keep new names unique.
export async function loadBranches(repo, on) {
  const [r, remoteList] = await Promise.all([
    git(repo, ["for-each-ref", "--format=%(refname)", "refs/heads", "refs/remotes"], on),
    git(repo, ["remote"], on),
  ]);
  const remotes = remoteList.out.trim().split("\n").filter(Boolean).sort((a, b) => b.length - a.length);
  const local = new Set(), remote = new Set(), qualified = [];
  for (const ref of r.out.split("\n")) {
    if (ref.startsWith("refs/heads/")) local.add(ref.slice(11));
    else if (ref.startsWith("refs/remotes/")) {
      const name = remoteParts(ref, remotes).branch;
      if (name && name !== "HEAD") { remote.add(name); qualified.push(ref); }
    }
  }
  return { local, remote, names: [...new Set([...local, ...qualified])].sort() };
}

export async function lastFetch(repo, on) {
  const path = await git(repo, ["rev-parse", "--path-format=absolute", "--git-path", "FETCH_HEAD"], on);
  if (!path.ok) return null;
  try {
    const r = await exec("python3", ["-I", "-c", "import os, sys; print(os.stat(sys.argv[1]).st_mtime)", path.out.trim()], { cwd: repo, on });
    return r.code === 0 && Number(r.stdout) > 0 ? Number(r.stdout) * 1000 : null;
  } catch { return null; }
}

// The fetch that runs when the popup opens: the same as Fetch all, with no terminal and
// no prompt. It updates the remote-tracking refs that the list reads.
export async function fetchRemotes(repo, on) {
  try {
    const r = await exec("env", ["GIT_TERMINAL_PROMPT=0", "SSH_ASKPASS_REQUIRE=never", "git", "fetch", "--all", "--prune", "--quiet"], { cwd: repo, on, timeout: 120000 });
    return { ok: r.code === 0, err: (r.stderr || r.stdout || "").trim() };
  } catch (e) {
    return { ok: false, err: String(e) };
  }
}

// The base that a New launch recorded for the branch.
export async function mergeBase(repo, branch, on) {
  return (await git(repo, ["config", "--get", `branch.${branch}.gh-merge-base`], on)).out.trim();
}

// Updates a branch from its upstream: `git pull` in its worktree, else a fast-forward fetch.
// Without upstream, it uses the branch of the same name on the push remote (else origin),
// and that branch becomes the upstream, as push does.
export async function pull(repo, row, on, run = (argv, cwd) => runHere(argv, cwd, on)) {
  const config = async (key) => (await git(repo, ["config", "--get", key], on)).out.trim();
  let [remote, merge] = await Promise.all([config(`branch.${row.branch}.remote`), config(`branch.${row.branch}.merge`)]);
  const tracked = Boolean(remote && merge);
  if (!tracked) {
    remote = (await config(`branch.${row.branch}.pushRemote`)) || (await config("remote.pushDefault")) || "origin";
    merge = `refs/heads/${row.branch}`;
    const known = await git(repo, ["show-ref", "--verify", "--quiet", `refs/remotes/${remote}/${row.branch}`], on);
    if (!known.ok) return { ok: false, out: "", err: `${row.branch} has no upstream, and ${remote} has no ${row.branch} branch. Push it first.` };
  }
  const step = row.path
    ? ["git", "pull", ...(tracked ? [] : [remote, merge])]
    : ["git", "fetch", remote, `${merge}:refs/heads/${row.branch}`];
  if (tracked) return run(step, row.path || repo);
  // One command, so the upstream is set even when nobody waits for the pull.
  return run(["sh", "-c", 'b=$1 u=$2; shift 2; "$@" && git branch --set-upstream-to="$u" "$b"', "sh", row.branch, `${remote}/${row.branch}`, ...step], row.path || repo);
}

// Sends a branch to its upstream. Without one, it goes to origin (else the only remote)
// and becomes the upstream. `rejected`: the remote has commits that the branch does not
// have, so only a force push can replace them.
export async function push(repo, row, on, force = false, run = (argv, cwd) => runHere(argv, cwd, on)) {
  const cwd = row.path || repo;
  const config = async (key) => (await git(repo, ["config", "--get", `branch.${row.branch}.${key}`], on)).out.trim();
  const [remote, merge] = await Promise.all([config("remote"), config("merge")]);
  const lease = force ? ["--force-with-lease"] : [];
  let r;
  if (remote && merge) r = await run(["git", "push", ...lease, remote, `refs/heads/${row.branch}:${merge}`], cwd);
  else {
    const remotes = (await git(repo, ["remote"], on)).out.split("\n").filter(Boolean);
    const to = remotes.includes("origin") ? "origin" : remotes.length === 1 ? remotes[0] : "";
    if (!to) return { ok: false, out: "", err: remotes.length ? `${row.branch} has no upstream, and there is no origin remote.` : "This repository has no remote." };
    r = await run(["git", "push", ...lease, "--set-upstream", to, `refs/heads/${row.branch}:refs/heads/${row.branch}`], cwd);
  }
  return { ...r, rejected: !r.ok && /\[rejected\]|non-fast-forward|fetch first/.test(r.err) };
}

// The prompt that asks `textgen` for a commit message.
export const COMMIT_PROMPT = `Write a git commit message for the staged diff below. Reply with the message only, without code fences.
Use this format:

<type>(<optional-scope>): <imperative summary>

<short intent-focused body>

The type is a Conventional Commit type. The summary has at most 72 characters.`;

// `git diff --cached <args>` of every change in a worktree (untracked files too), as
// `git add -A` would commit it. A copy of the index takes the changes, so the real
// index does not change.
async function diffAll(path, args, on) {
  const script = `set -e
index=$(git rev-parse --path-format=absolute --git-path index)
tmp=$(mktemp); trap 'rm -f "$tmp"' EXIT
if [ -f "$index" ]; then cp "$index" "$tmp"; else rm -f "$tmp"; fi
export GIT_INDEX_FILE="$tmp"
git add -A
git diff --cached --no-color --no-ext-diff "$@"`;
  try {
    const r = await exec("sh", ["-c", script, "sh", ...args], { cwd: path, on });
    return { ok: r.code === 0, out: r.stdout ?? "", err: (r.stderr || "").trim() };
  } catch (e) {
    return { ok: false, out: "", err: String(e) };
  }
}

export const commitDiff = (path, on) => diffAll(path, [], on);
export const commitSummary = (path, on) => diffAll(path, ["--stat=120"], on);

// A commit message from `textgen`.
export async function generateCommit(path, on) {
  const diff = await commitDiff(path, on);
  if (!diff.ok) return { ok: false, err: diff.err || "Cannot read the changes." };
  if (!diff.out.trim()) return { ok: false, err: "There are no changes to commit." };
  const prompt = `${COMMIT_PROMPT}\n\n<diff>\n${diff.out.slice(0, 60000)}\n</diff>\n`;
  try {
    // exec has no stdin: the prompt goes through an argument. It must end in 30 s.
    const r = await exec("sh", ["-c", 'printf "%s" "$1" | timeout 25 textgen', "sh", prompt], { cwd: path, on });
    const message = (r.stdout ?? "").replace(/^\s*```\w*\n/, "").replace(/\n```\s*$/, "").trim();
    if (r.code !== 0 || !message) return { ok: false, err: (r.stderr || "").trim().slice(-500) || `textgen exited with code ${r.code}.` };
    return { ok: true, message };
  } catch (e) {
    return { ok: false, err: String(e) };
  }
}

// Commits every change in a worktree (`git add -A`).
export function commit(path, message, on, run = (argv, cwd) => runHere(argv, cwd, on)) {
  return run(["sh", "-c", 'git add -A && git commit -m "$1"', "sh", message], path);
}


export function uniqueName(name, taken) {
  let candidate = name;
  for (let n = 2; taken(candidate); n++) candidate = `${name}-${n}`;
  return candidate;
}

// ---------------------------------------------------------------- launch

// OpenCode's TUI has no model flag: the script makes a session with the model and
// the variant ($1, a Model.Ref) in the checkout, then opens it with the prompt ($2).
const OPENCODE_SESSION = `
d=$(printf %s "$PWD" | sed 's/[\\\\"]/\\\\&/g')
r=$(opencode api post /api/session -d "{\\"model\\":$1,\\"location\\":{\\"directory\\":\\"$d\\"} }")
id=$(printf %s "$r" | grep -o '"id":"ses_[^"]*"' | head -n 1 | cut -d '"' -f 4)
[ -n "$id" ] || { printf 'No OpenCode session with this model: %s\\n' "$r" >&2; exec opencode --prompt "$2"; }
exec opencode --session "$id" --prompt "$2"`;

// The agent and its native flags; the prompt comes last.
export function agentArgv(kind, sel = {}) {
  const { provider, model, effort } = sel;
  if (kind === "opencode") {
    if (!provider || !model) return ["opencode", "--prompt"];
    const ref = { providerID: provider, id: model, ...(effort ? { variant: effort } : {}) };
    return ["sh", "-c", OPENCODE_SESSION, "sh", JSON.stringify(ref)];
  }
  const argv = [kind];
  if (kind === "codex") argv.push("--no-daemon"); // else its commands run outside herdr-core
  const flags = { claude: ["--model", "--effort"], codex: ["-m", "-c"] }[kind];
  if (flags && model) argv.push(flags[0], model);
  if (flags && effort) argv.push(flags[1], kind === "codex" ? `model_reasoning_effort=${effort}` : effort);
  return argv;
}
