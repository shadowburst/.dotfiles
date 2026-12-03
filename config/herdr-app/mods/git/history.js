// Git history and row geometry. No UI or mutable repository operations.
import { git } from "./data.js";

export const PAGE = 300;
export const HEIGHT = 30;
export const laneX = (lane) => 12 + lane * 14;

// `compact`: only the commits that branches point to; Git links each one to the
// nearest such commit below it (see collapse for the junctions it keeps). Git rewrites
// those parents, so `real` keeps each commit's true parents: a link that is not one of
// them skips hidden commits.
export async function history(repo, tips, skip = 0, count = PAGE, on, compact = false) {
  if (!tips.length) return { commits: [], more: false };
  // Snapshot hashes, not moving ref names, keep pagination stable during commits.
  if (tips.some((sha) => !/^[a-f0-9]{40,64}$/.test(sha))) throw new Error("A branch has no valid commit ID.");
  const simplify = compact ? ["--simplify-by-decoration", "--decorate-refs=refs/heads/", "--decorate-refs=refs/remotes/"] : [];
  const r = await git(repo, ["log", "--topo-order", "--no-show-signature", "--no-decorate", ...simplify, "--format=%H%x00%P%x00%s%x00%an%x00%aI%x00%ae", `--skip=${skip}`, `--max-count=${count + 1}`, ...tips, "--"], on);
  if (!r.ok) throw new Error(r.err);
  const commits = r.out.trimEnd().split("\n").filter(Boolean).map((line) => {
    const [sha, parents, subject, author, date, email] = line.split("\0");
    if (!/^[a-f0-9]{40,64}$/.test(sha) || email === undefined) throw new Error("Cannot read Git history.");
    return { sha, parents: parents ? parents.split(" ") : [], subject, author, date, email: email.toLowerCase() };
  });
  const page = commits.slice(0, count);
  if (compact && page.length) {
    const real = await git(repo, ["log", "--no-walk=unsorted", "--no-show-signature", "--no-decorate", "--format=%H %P", ...page.map((c) => c.sha), "--"], on);
    if (!real.ok) throw new Error(real.err);
    const parents = new Map(real.out.trimEnd().split("\n").filter(Boolean).map((line) => { const [sha, ...p] = line.split(" "); return [sha, p]; }));
    for (const c of page) c.real = parents.get(c.sha) ?? c.parents;
  }
  return { commits: page, more: commits.length > count };
}

export async function commitDetails(repo, sha, on) {
  if (!/^[a-f0-9]{40,64}$/.test(sha)) throw new Error("Invalid commit ID.");
  const [message, files] = await Promise.all([
    git(repo, ["show", "--no-show-signature", "-s", "--format=%B", sha, "--"], on),
    git(repo, ["diff-tree", "--root", "--no-commit-id", "--stat", "-r", `${sha}^1`, sha, "--"], on),
  ]);
  if (!message.ok) throw new Error(message.err);
  // A root commit has no first parent.
  const summary = files.ok ? files : await git(repo, ["diff-tree", "--root", "--no-commit-id", "--stat", "-r", sha, "--"], on);
  if (!summary.ok) throw new Error(summary.err);
  return { message: message.out.trimEnd(), files: summary.out.trimEnd() };
}

// One line per branch: drops the commits that are not tips (Git keeps the merges where
// branches join) and links each tip to the tips below it. A parent that is not loaded
// yet stays as it is: the next page replaces it. `gaps`: the parents reached through
// hidden commits (the graph draws those links dashed).
export function collapse(commits, tips) {
  const bySha = new Map(commits.map((c) => [c.sha, c]));
  const memo = new Map();
  const below = (sha) => {
    if (tips.has(sha) || !bySha.has(sha)) return [sha];
    if (!memo.has(sha)) {
      memo.set(sha, []); // a cycle cannot happen in Git; this only stops a broken list
      memo.set(sha, [...new Set(bySha.get(sha).parents.flatMap(below))]);
    }
    return memo.get(sha);
  };
  return commits.filter((c) => tips.has(c.sha)).map((c) => {
    const parents = [...new Set(c.parents.flatMap(below))];
    const real = new Set(c.real ?? c.parents);
    return { ...c, parents, gaps: parents.filter((sha) => !real.has(sha)) };
  });
}

export function firstParents(commits, tip) {
  const bySha = new Map(commits.map((c) => [c.sha, c]));
  const chain = new Set();
  while (tip && !chain.has(tip)) { chain.add(tip); tip = bySha.get(tip)?.parents[0]; }
  return chain;
}

// Each active lane names a pending parent. Holes are reused, never compacted
// across rows: continuing lines must not slide under unrelated commit dots.
export function layout(commits) {
  const lanes = [];
  let width = 1;
  const color = (sha) => parseInt(sha.slice(0, 6), 16) % 6;
  const free = () => { const at = lanes.indexOf(null); return at < 0 ? lanes.length : at; };
  const rows = commits.map((commit) => {
    let lane = lanes.findIndex((l) => l?.sha === commit.sha);
    const incoming = lane >= 0;
    if (lane < 0) { lane = free(); lanes[lane] = { sha: commit.sha, color: color(commit.sha) }; }
    const tone = lanes[lane].color;
    const edges = lanes.flatMap((l, i) => !l || (i === lane && !incoming) ? [] : [{ from: i, to: i, start: 0, end: i === lane ? 0.5 : 1, color: l.color, target: l.sha, gap: l.gap }]);
    lanes[lane] = null;
    commit.parents.forEach((sha, n) => {
      const gap = Boolean(commit.gaps?.includes(sha));
      let to = lanes.findIndex((l) => l?.sha === sha);
      if (to < 0) {
        to = n === 0 && !lanes[lane] ? lane : free();
        lanes[to] = { sha, color: n === 0 ? tone : color(sha), gap };
      } else lanes[to].gap &&= gap; // a lane that a direct link joins is drawn solid
      edges.push({ from: lane, to, start: 0.5, end: 1, color: lanes[to].color, source: commit.sha, target: sha, first: n === 0, gap });
    });
    width = Math.max(width, lanes.length, lane + 1);
    while (lanes.length && !lanes.at(-1)) lanes.pop();
    return { ...commit, lane, color: tone, edges };
  });
  return { rows, width: laneX(width) + 8 };
}
