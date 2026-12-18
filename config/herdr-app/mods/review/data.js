import { appHome, exec, readTextFile } from "herdr";

export const MODES = { all: "Uncommitted", unstaged: "Unstaged", staged: "Staged", branch: "Branches" };
export const label = (ref) => ref.replace(/^refs\/(heads|remotes)\//, "");

async function command(cwd, on, program, args) {
  const r = await exec(program, args, { cwd, on });
  if (r.code !== 0) throw new Error(r.stderr?.trim() || `${program} exited with code ${r.code}.`);
  return r.stdout;
}

export async function repository(folder, on, def) {
  if (!folder) throw new Error("Open Review from a Git working directory.");
  const git = (...args) => command(folder, on, "git", args);
  const cwd = (await git("rev-parse", "--show-toplevel")).trimEnd();
  const [common, branch, catalog] = await Promise.all([
    git("rev-parse", "--path-format=absolute", "--git-common-dir"),
    git("branch", "--show-current"),
    git("for-each-ref", "--format=%(refname)%00%(symref)", "refs/heads", "refs/remotes"),
  ]);
  const root = common.trimEnd().replace(/\/\.git\/?$/, "");
  const names = new Map(catalog.trimEnd().split("\n").filter(Boolean).map((line) => line.split("\0")));
  const refs = [...names.keys()].filter((ref) => !names.get(ref));
  const head = branch.trim() ? `refs/heads/${branch.trim()}` : "HEAD";
  if (head === "HEAD") refs.unshift(head);
  const upstream = names.get("refs/remotes/origin/HEAD");
  const base = [def, upstream?.replace("refs/remotes/origin/", ""), "main", "master"]
    .map((name) => `refs/heads/${name}`).find((ref) => names.has(ref)) || upstream || refs[0] || "";
  return { cwd, root, on, refs, head, base };
}

// Worktrunk records the parent of a stacked branch. Prefer it over the repository default.
export async function defaultBase(repo, target) {
  if (target.startsWith("refs/heads/")) {
    const r = await exec("git", ["config", "--get", `branch.${label(target)}.gh-merge-base`], { cwd: repo.cwd, on: repo.on });
    const name = r.stdout.trim();
    if (name) {
      const local = `refs/heads/${name}`;
      if (repo.refs.includes(local)) return local;
      const remote = repo.refs.find((ref) => ref.startsWith("refs/remotes/") && ref.endsWith("/" + name));
      if (remote) return remote;
    }
  }
  return repo.base;
}

// Use a private index for worktree snapshots, including untracked files. In unstaged
// mode the original index tree is the left side, even for partially staged files.
const snapshot = `set -e
index=$(git rev-parse --path-format=absolute --git-path index)
tmp=$(mktemp); trap 'rm -f "$tmp" "$tmp.lock"' EXIT
if [ -f "$index" ]; then cp "$index" "$tmp"; else rm -f "$tmp"; fi
export GIT_INDEX_FILE="$tmp"
mode=$1; shift
if [ "$mode" = unstaged ]; then set -- "$@" "$(git write-tree)"; fi
git add -A
git diff --cached "$@" --`;

export async function filesFor({ cwd, on }, mode, base, target) {
  const args = ["--no-ext-diff", "--no-textconv", "--no-color", "--raw", "--numstat", "-z", "--no-abbrev", "-M"];
  if (mode === "branch" && (!base || !target)) throw new Error("Choose a base and a target branch.");
  const out = mode === "branch" || mode === "staged"
    ? await command(cwd, on, "git", ["diff", ...args, mode === "branch" ? `${base}...${target}` : "--cached", "--"])
    : await command(cwd, on, "sh", ["-c", snapshot, "sh", mode, ...args]);
  return parseFiles(out);
}

// The files of `git diff --raw --numstat -z --no-abbrev`: status letter, path (and
// old path), blob ids ("" for a missing side), and line counts (null: binary).
export function parseFiles(out) {
  const t = out.split("\0");
  const files = [];
  let i = 0;
  const blob = (id) => (/^0+$/.test(id) ? "" : id);
  while (t[i]?.startsWith(":")) {
    const [before, after, left, right, code] = t[i].slice(1).split(" ");
    const status = code[0], moved = status === "R" || status === "C";
    if (status === "U") throw new Error(`Resolve the merge conflict in ${t[i + 1]} first.`);
    files.push({ status, old: t[i + 1], path: t[moved ? i + 2 : i + 1], left: blob(left), right: blob(right),
      before, after, add: null, del: null });
    i += moved ? 3 : 2;
  }
  for (const f of files) {
    const [add, del] = (t[i] ?? "").split("\t");
    i += f.path === f.old ? 1 : 3; // a rename puts its two paths in the next two fields
    if (add !== "-") Object.assign(f, { add: Number(add), del: Number(del) });
  }
  return files;
}

// Both sides of a file and CodeDiff's changes between them, as side-by-side rows.
// codediff.lua runs codediff.nvim's engine in a headless Neovim on the target machine.
export async function loadFileDiff(cwd, file, on) {
  if (file.add === null) return { info: "Binary file" };
  if ([file.before, file.after].includes("160000")) return { info: `Submodule: ${file.left} → ${file.right}` };
  const script = `f=$(mktemp) && printf '%s' "$1" > "$f" || exit 1
VSCODE_DIFF_NO_AUTO_INSTALL=1 nvim -u NONE -i NONE -l "$f" "$2" "$3"; code=$?
rm -f "$f"; exit $code`;
  try {
    const source = await readTextFile(`${appHome()}/mods/review/codediff.lua`);
    const r = await exec("sh", ["-c", script, "sh", source ?? "", file.left, file.right], { cwd, on });
    if (r.code !== 0) return { err: (r.stderr || r.stdout || "").trim() || `Neovim exited with code ${r.code}.` };
    const d = JSON.parse(r.stdout);
    const clean = (lines) => list(lines).map((line) => line.replace(/\r$/, ""));
    const left = clean(d.left), right = clean(d.right);
    return { rows: diffRows(left, right, list(d.changes)), left, right };
  } catch (e) {
    return { err: String(e) };
  }
}

// Lua's JSON writes an empty list as {}.
const list = (v) => (Array.isArray(v) ? v : []);

// A line as parts [text, marked]: `marks` are [from, to) UTF-16 ranges.
export function lineParts(text, marks = []) {
  text = text.replace(/\r$/, "");
  const parts = [];
  let at = 0;
  for (const [from, to] of [...marks].sort((a, b) => a[0] - b[0])) {
    const a = Math.max(from, at), b = Math.min(to, text.length);
    if (a > at) parts.push([text.slice(at, a), false]);
    if (b > a) parts.push([text.slice(a, b), true]);
    at = Math.max(at, b);
  }
  if (at < text.length || !parts.length) parts.push([text.slice(at), false]);
  return parts.map(([s, marked]) => [s.replaceAll("\t", "    "), marked]);
}

// CodeDiff's side-by-side view in compact mode: each change with `context` unchanged
// lines around it. A row is { left, right, change } (a side is { n, parts }, or null
// in front of lines that the other side adds) or { gap: n hidden unchanged lines }.
export function diffRows(left, right, changes, context = 3) {
  // The engine finds no change when a side is empty: an added or a deleted file.
  if (!left.length !== !right.length) changes = [{ original: { start_line: 1, end_line: left.length + 1 }, modified: { start_line: 1, end_line: right.length + 1 } }];
  const rows = [];
  const side = (lines, n, marks) => ({ n, parts: lineParts(lines[n - 1] ?? "", marks?.get(n)) });
  let o = 1, m = 1;
  const same = (n) => { rows.push({ left: side(left, o++), right: side(right, m++), change: false }); };
  const unchanged = (count, first, last) => {
    const head = first ? 0 : Math.min(context, count);
    const tail = last ? 0 : Math.min(context, count - head);
    for (let k = 0; k < head; k++) same();
    if (count - head - tail > 0) rows.push({ gap: count - head - tail });
    o += count - head - tail; m += count - head - tail;
    for (let k = 0; k < tail; k++) same();
  };
  changes.forEach((c, k) => {
    unchanged(c.original.start_line - o, k === 0, false);
    const marks = [new Map(), new Map()];
    for (const inner of list(c.inner_changes)) {
      [[inner.original, left, 0], [inner.modified, right, 1]].forEach(([r, lines, s]) => {
        for (let n = r.start_line; n <= r.end_line; n++) {
          const from = n === r.start_line ? r.start_col - 1 : 0;
          const to = n === r.end_line ? r.end_col - 1 : (lines[n - 1] ?? "").length;
          if (to > from) marks[s].set(n, [...(marks[s].get(n) ?? []), [from, to]]);
        }
      });
    }
    const a = c.original.end_line - c.original.start_line, b = c.modified.end_line - c.modified.start_line;
    for (let i = 0; i < Math.max(a, b); i++) {
      rows.push({
        left: i < a ? side(left, c.original.start_line + i, marks[0]) : null,
        right: i < b ? side(right, c.modified.start_line + i, marks[1]) : null,
        change: true,
      });
    }
    [o, m] = [c.original.end_line, c.modified.end_line];
  });
  if (changes.length) unchanged(left.length + 1 - o, false, true);
  return rows;
}
