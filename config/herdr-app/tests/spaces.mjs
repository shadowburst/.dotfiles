// Run: node --experimental-vm-modules config/herdr-app/tests/spaces.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

// Keep the element tree so tests exercise row rendering and event handlers too.
function element(kind) {
  const node = { kind, children: [], attrs: {}, handlers: {} };
  const proxy = new Proxy(node, { get(target, key) {
    if (key in target) return target[key];
    return (...args) => {
      if (key === "child") node.children.push(args[0]);
      else if (key === "children") node.children.push(...args[0]);
      else if (key === "when") { if (args[0]) args[1](proxy); }
      else if (key.startsWith("on_")) node.handlers[`${key}:${typeof args[0] === "string" ? args[0] : ""}`] = args.at(-1);
      else node.attrs[key] = args[0];
      return proxy;
    };
  } });
  return proxy;
}
const text = node => typeof node === "string" ? node : (node?.children ?? []).map(text).join(" | ");
const nodes = node => typeof node === "object" && node ? [node, ...node.children.flatMap(nodes)] : [];
const store = {};
const context = vm.createContext({ console, localStorage: { getItem: k => store[k] ?? null, setItem: (k, v) => { store[k] = String(v); } } });
const module = values => new vm.SyntheticModule(Object.keys(values), function () {
  for (const [key, value] of Object.entries(values)) this.setExport(key, value);
}, { context });
let sp = [], allAgents = [], calls = [];
const overlays = [];
const shared = {};
const conversion = [];
const favicon = Buffer.from("test favicon");
const t = { foreground: "#eeeeee", muted: "#aaaaaa", dim: "#777777", selected: "#333333", hover: "#222222", accent: "#abcdef", blocked: "#ffaaaa", done: "#aaffaa", working: "#aaaaff", idle: "#aaaaaa", unknown: "#777777" };
const kit = module({ View: class {}, div: () => element("div"), svg: path => element(path), image: path => element(path) });
const base = module({ v_flex: () => element("column"), h_flex: () => element("row") });
const herdr = module({
  spaces: () => sp, panes: () => [], agents: () => allAgents, machines: () => [], theme: () => t,
  shared: key => shared[key], setShared: (key, value) => { shared[key] = value; },
  run: (command, args) => calls.push({ command, args }),
  layout: () => ({ id: "sidebar", size: { px: 340 } }),
  openOverlay: spec => overlays.push(spec), closeOverlay() {}, props() {}, hc() {}, watchFolder() {}, window() {},
  appHome: () => "/herdr", readTextFile() {}, async exec(command, args, { cwd } = {}) {
    if (command === "git") return { code: 1, stdout: "" };
    if (!cwd) { conversion.push(args.slice(3)); return { code: 0 }; }
    return { code: 0, stdout: cwd !== "/repo" ? "" : args[1].includes("base64") ? favicon.toString("base64") : "public/favicon.ico" };
  },
});
const pr = module({ PullRequests: class {} });
const source = await readFile(new URL("../mods/spaces-pr/project.js", import.meta.url), "utf8");
for (const mod of ["git", "t3-inbox"]) {
  assert.equal(await readFile(new URL(`../mods/${mod}/project.js`, import.meta.url), "utf8"), source, `Keep ${mod}'s isolated copy in sync`);
}
const project = new vm.SourceTextModule(source, { context });
await project.link(name => ({
  "gpui-kit": kit, "gpui-base": base, herdr, buffer: module({ Buffer }), crypto: module({ createHash }),
  "fs/promises": module({ exists: () => false, mkdir() {}, writeFile() {} }),
})[name]);
const main = new vm.SourceTextModule(await readFile(new URL("../mods/spaces-pr/main.js", import.meta.url), "utf8"), { context });
await main.link(name => ({ "gpui-kit": kit, "gpui-base": base, herdr, "./pr.js": pr, "./project.js": project })[name]);
await main.evaluate();
const { activity, default: Spaces } = main.namespace;
const agent = (status, title = status, space = "root") => ({ status, title, space, program: { name: "OpenCode", icon: "icons/opencode.svg", tint: true } });

assert.equal(activity([]).label, "No agents");
for (const [status, label] of [["blocked", "Needs input"], ["done", "Finished"], ["working", "Working"], ["idle", "Idle"], ["unexpected", "Unknown"], ["constructor", "Unknown"]]) {
  assert.equal(activity([agent(status)]).label, label);
}
const list = [agent("working"), agent("idle"), agent("done"), agent("blocked", "Approve database change"), agent("working")];
const mixed = activity(list);
assert.equal(mixed.status, "blocked");
assert.equal(mixed.label, "1 needs input · 1 finished · 2 working · 1 idle");
assert.equal(mixed.agent, list[3]);
assert.equal(list[0].status, "working", "Do not reorder live agent data");
assert.equal(activity(list.filter(a => a.status !== "blocked")).status, "done");
assert.equal(activity(list.filter(a => ["idle", "working"].includes(a.status))).status, "working");
assert.equal(activity([agent("working", "First"), agent("working", "Second")]).agent.title, "First", "Keep equal-priority titles stable");

const view = new Spaces();
Object.assign(view, { pressed: null, over: null, git: {}, unsure: new Set(), prs: { badge: () => element("pr").child("#42") }, shown: new Set(), born: {}, machines: [], reconnecting: {}, folded: new Set(), repoFold: {} });
const root = { id: "root", name: "Project", folder: "/repo", tabs: [], active: true };
const child = { id: "child", name: "feature/a-very-long-branch-name", folder: "/worktrees/feature", tabs: [], active: false };
const row = (w, g, tree = null) => ({ w, i: w === root ? 0 : 1, g, tree, key: JSON.stringify([null, w.folder]) });
const git = { name: "Project", branch: "main", ahead: 2, behind: 1, repo: "repo", linked: false };
for (const branch of ["main", "master", child.name, "(detached)", null]) {
  const line = view.gitTail({ ...git, branch }, null, child.name, t, element("pr").child("#42"));
  assert(text(line).includes(branch === "(detached)" ? "Detached HEAD" : branch ?? "Branch unknown"));
  assert(text(line).includes("#42"));
  assert(text(line).includes("↑2"));
  assert(text(line).includes("↓1"));
  assert(nodes(line).some(n => "text_ellipsis_middle" in n.attrs), "Keep both ends of long branches");
}
sp = [root, child];
allAgents = list;
let rendered = view.row(row(root, git), t, mixed);
assert(nodes(rendered).some(n => n.attrs.bg === "#22a99a" && text(n) === "P"), "Keep the Spaces mark while the favicon loads");
await new Promise(setImmediate);
const hash = createHash("sha256").update(favicon).digest("hex").slice(0, 16);
const thumbnail = `cache/project-icons/${hash}.png`;
assert.deepEqual(Array.from(conversion[0]), ["/herdr/bin/magick", `ICO:/herdr/cache/project-icons/${hash}.ico.source[-1]`, `/herdr/${thumbnail}`]);
assert(nodes(view.row(row(root, git), t, mixed)).some(n => n.kind === thumbnail), "Prefer the filtered favicon when it is available");
assert.equal(project.namespace.projectMark(root, 16, t, root.folder).kind, thumbnail, "Other mods use the same favicon");
shared["spaces-pr.marks"] = { child: { icon: "mods/workspace-chrome/branch.svg" } };
assert.equal(project.namespace.projectMark(child, 16, t, child.folder).kind, "mods/workspace-chrome/branch.svg", "Keep the Spaces branch mark for a worktree without a favicon");
assert(text(rendered).includes("Approve database change"));
assert(text(rendered).includes(mixed.label));
assert(text(rendered).includes("main"));
assert(rendered.attrs.accessibility_label.includes("main"), "Include the branch in the accessible row label");
assert(nodes(rendered).some(n => n.attrs.tooltip === mixed.label), "Full counts stay available on hover");
assert.equal(rendered.attrs.py, 8);
assert(!("h" in rendered.attrs), "Let extra lines set the row height");
assert.equal(nodes(rendered).filter(n => n.kind === "mods/workspace-chrome/branch.svg").length, 1, "Keep one branch icon on the main checkout's Git line");
const cx = { notify() {}, stop_propagation() {} };
rendered.handlers["on_mouse_down:left"]();
rendered.handlers["on_mouse_up:left"]({}, cx);
assert.equal(calls.at(-1).command, "space.select");
assert.equal(calls.at(-1).args.id, root.id);
view.pressed = root.id;
view.over = child.id;
rendered = view.worktree(row(child, { ...git, branch: "feat/b", linked: true }, "└─"), t, activity([]), true);
rendered.handlers["on_mouse_up:left"]({}, cx);
assert.equal(calls.at(-1).command, "space.move");
assert.equal(calls.at(-1).args.index, 2);
assert(!text(rendered).includes("Untitled agent"), "No task line without an agent");
assert(text(rendered).includes("No agents"));
assert(text(rendered).includes("feat/b"), "A worktree is titled by its branch");
assert(!text(rendered).includes(child.name), "Not by its folder too");
assert(nodes(rendered).some(n => String(n.attrs.tooltip).includes(child.name)), "Its folder shows on hover");
assert(text(rendered).includes("#42") && text(rendered).includes("↑2") && text(rendered).includes("↓1"), "PR and ahead/behind stay on the title line");
assert.equal(nodes(rendered).filter(n => n.kind === "mods/workspace-chrome/branch.svg").length, 0, "No branch line on a worktree");
assert.equal(rendered.children.filter(n => n.kind === "row").length, 2, "A worktree takes two lines");
rendered = view.worktree(row(child, { ...git, branch: "feat/b", linked: true }, "└─"), t, activity([agent("working", "Write tests", "child")]), true);
assert(text(rendered).includes("Write tests") && text(rendered).includes("Working"), "The task and its status share the second line");

const missing = row(root, null);
assert(text(view.row(missing, t, activity([]))).includes("Checking Git…"));
view.git[missing.key] = null;
assert(text(view.row(missing, t, activity([]))).includes("No Git repository"));
view.unsure.add(missing.key);
assert(text(view.row(missing, t, activity([]))).includes("Git unavailable"));
assert(text(view.row({ ...missing, w: { ...root, branch: "develop" } }, t, activity([]))).includes("develop"), "Use a known branch before Git details arrive");
assert(text(view.row(row(root, git), t, activity([agent("idle", " ")]))).includes("OpenCode"));
assert.equal(view.compact(row(root, git), t).attrs.h, 26, "Preserve the compact rail");

view.shown = new Set(sp.map(s => s.id));
view.git = { [missing.key]: git, [row(child).key]: { ...git, linked: true, branch: child.name } };
assert.deepEqual(Array.from(view.ordered(), r => [r.w.id, Boolean(r.tree)]), [["root", false], ["child", true]]);
calls = [];
const grouped = view.grouped(t, false);
assert.equal(grouped[0].attrs.id, "space-root");
assert.equal(grouped[1].attrs.id, "space-child");
assert(text(grouped[0]).includes("Approve database change"));
assert(text(grouped[1]).includes("No agents"), "Do not mix agents from different spaces");
allAgents = [agent("done", "Finished task", "child")];
const updated = view.grouped(t, false);
assert.equal(updated[0].attrs.id, "space-root");
assert(text(updated[1]).includes("Finished task"));
assert.equal(calls.length, 0, "Status changes must not move spaces");

// Folding a repo's worktrees: the toggle under its avatar cycles all, agents only, none.
const toggleOf = r => nodes(r).find(n => n.attrs.id === "fold-root");
const ids = () => Array.from(view.grouped(t, false), r => r.attrs.id);
const click = () => toggleOf(view.grouped(t, false)[0]).handlers["on_click:"]({}, cx);
assert(toggleOf(updated[0]), "A repo with worktrees has a fold toggle");
assert(nodes(toggleOf(updated[0])).some(n => n.kind === "mods/workspace-chrome/chevron-down.svg"), "Expanded: a down arrow");
toggleOf(updated[0]).handlers["on_mouse_down:left"]({}, cx);
toggleOf(updated[0]).handlers["on_click:"]({}, cx);
assert.equal(view.repoFold.repo, "agents");
assert.equal(calls.length, 0, "Folding selects nothing");
assert(nodes(toggleOf(view.grouped(t, false)[0])).some(n => n.kind === "icons/agent.svg"), "Agents only: a bot");
assert.deepEqual(ids(), ["space-root", "space-child"], "Agents only: a worktree with a finished agent stays");
allAgents = [agent("idle", "Waiting", "child")];
assert.deepEqual(ids(), ["space-root", "space-child"], "Agents only: an idle agent counts too");
allAgents = [];
assert.deepEqual(ids(), ["space-root"], "Agents only: a worktree without agents is hidden");
assert.deepEqual(Array.from(shared["spaces-pr.visible"]), ["root"], "Hidden worktrees are not in the alt+tab cycle");
child.active = true;
assert.deepEqual(ids(), ["space-root", "space-child"], "Agents only: the active worktree stays");
child.active = false;
allAgents = [agent("done", "Finished task", "child")];
click();
assert.equal(view.repoFold.repo, "collapsed");
assert.equal(store["repos.fold"], JSON.stringify({ repo: "collapsed" }), "The mode is kept");
assert.deepEqual(ids(), ["space-root"], "Collapsed: the worktrees are hidden");
assert(nodes(toggleOf(view.grouped(t, false)[0])).some(n => n.kind === "mods/workspace-chrome/circle-check.svg"), "Collapsed: a finished agent shows as a check");
allAgents = [agent("working", "Busy", "child")];
assert(nodes(toggleOf(view.grouped(t, false)[0])).some(n => n.kind === "mods/workspace-chrome/spinner.svg"), "Collapsed: a working agent shows as a spinner");
allAgents = [agent("blocked", "Ask", "child")];
assert(nodes(toggleOf(view.grouped(t, false)[0])).some(n => n.kind === "mods/spaces-pr/circle-alert.svg"), "Collapsed: a blocked agent shows as an alert");
allAgents = [];
assert(nodes(toggleOf(view.grouped(t, false)[0])).some(n => n.kind === "mods/workspace-chrome/layers.svg"), "Collapsed and quiet: a stack");
child.active = true;
assert.deepEqual(ids(), ["space-root", "space-child"], "Collapsed: the active worktree stays");
child.active = false;
click();
assert(!("repo" in view.repoFold), "Back to expanded");
assert.deepEqual(ids(), ["space-root", "space-child"], "Expanded shows them again");
assert.deepEqual(Array.from(shared["spaces-pr.visible"]), ["root", "child"], "Shown worktrees are in the alt+tab cycle");
view.repoFold = { repo: "bogus" };
assert.deepEqual(ids(), ["space-root", "space-child"], "An unknown mode shows all");
view.repoFold = {};
assert(!toggleOf(view.row(row(root, git), t, mixed)), "No toggle without worktrees");
// alt+tab: the next or previous visible space, with wrap.
const switchHerdr = module({
  agents: () => [], layout: () => ({}), nextCommand: () => new Promise(() => {}), props: () => ({}), theme: () => t,
  run: (command, args) => calls.push({ command, args }), shared: key => shared[key], spaces: () => sp,
});
const switchMod = new vm.SourceTextModule(await readFile(new URL("../mods/sidebar-switch/main.js", import.meta.url), "utf8"), { context });
await switchMod.link(name => ({ "gpui-kit": kit, "gpui-base": base, herdr: switchHerdr })[name]);
await switchMod.evaluate();
const { cycle } = switchMod.namespace;
const third = { id: "third", name: "Other", folder: "/other", tabs: [], active: false };
sp = [root, child, third];
const cycled = (command, visible) => { shared["spaces-pr.visible"] = visible; calls = []; cycle(command); return calls[0] && JSON.parse(JSON.stringify(calls[0])); };
assert.deepEqual(cycled("next", ["root", "third"]), { command: "space.select", args: { id: "third" } }, "Skip hidden spaces");
assert.deepEqual(cycled("prev", ["root", "third"]), { command: "space.select", args: { id: "third" } }, "Wrap backward");
root.active = false; third.active = true;
assert.deepEqual(cycled("next", ["root", "third"]), { command: "space.select", args: { id: "root" } }, "Wrap forward");
third.active = false; child.active = true;
assert.deepEqual(cycled("next", ["root", "third"]), { command: "space.select", args: { id: "root" } }, "From a hidden space, the first visible");
assert.deepEqual(cycled("next", ["gone"]), { command: "space.next", args: {} }, "No list: the app's order");
assert.equal(cycled("next", ["child"]), undefined, "One visible space: stay");
child.active = false; root.active = true;
const layout = JSON.parse(await readFile(new URL("../layouts/inbox.json", import.meta.url), "utf8"));
assert.equal(layout.children.find(n => n.id === "sidebar").size.px, 340);
const prModule = new vm.SourceTextModule(await readFile(new URL("../mods/spaces-pr/pr.js", import.meta.url), "utf8"), { context });
await prModule.link(name => ({ "gpui-kit": kit, "gpui-base": base, herdr })[name]);
await prModule.evaluate();
const prs = new prModule.namespace.PullRequests();
for (const state of ["OPEN", "MERGED", "CLOSED"]) {
  prs.pr.test = { number: 42, state, reviewDecision: "APPROVED" };
  const badge = prs.badge("test", t);
  if (state === "CLOSED") assert.equal(badge, null);
  else {
    assert(text(badge).includes("#42"), "Keep PR numbers");
    assert(!nodes(badge).some(n => n.kind === "mods/workspace-chrome/git-compare.svg"), "Do not repeat a Git icon in PR badges");
    assert(nodes(badge).some(n => n.kind === "mods/workspace-chrome/check.svg"), "Keep review status marks");
  }
}
// The space menu: worktree items open the Git popup (wt), never Herdr's own git dialog.
const menuModule = new vm.SourceTextModule(await readFile(new URL("../mods/space-menu/main.js", import.meta.url), "utf8"), { context });
await menuModule.link(name => ({ "gpui-kit": kit, "gpui-base": base, herdr })[name]);
await menuModule.evaluate();
const labels = git => Array.from(menuModule.namespace.items({ id: "root", git }), item => item.label);
assert.deepEqual(labels(null), ["Rename", "Close"]);
assert.deepEqual(labels("main"), ["Rename", "New worktree", "Open worktree", "Close"]);
assert.deepEqual(labels("linked"), ["Rename", "New worktree", "Open worktree", "Remove worktree", "Close"]);
overlays.length = 0;
for (const item of menuModule.namespace.items({ id: "root", git: "linked" })) if (item.label.includes("worktree")) item.act();
assert.deepEqual(overlays.map(o => [o.mod, o.props.space, o.props.action]), [["git", "root", "new"], ["git", "root", "open"], ["git", "root", "remove"]]);
for (const [g, git] of [[{ linked: true }, "linked"], [{ linked: false }, "main"], [null, null]]) {
  overlays.length = 0;
  const menuView = new Spaces();
  const target = { id: "root", folder: "/repo", machine: null, tabs: [] };
  menuView.git = new Proxy({}, { get: () => g });
  menuView.menu(target);
  assert.equal(overlays[0].mod, "space-menu");
  assert.equal(overlays[0].props.git, git);
}
console.log("Space menu: Git-aware items and wt worktree actions passed.");

console.log("Spaces: status, tasks, one branch icon per row, worktree folding, visible-only alt+tab, plain PR numbers, Git details, grouping, compact mode, selection and drag passed.");
