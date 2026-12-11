// Run: node --experimental-vm-modules config/herdr-app/tests/git.mjs
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import vm from "node:vm";

const root = "/repo";
let failTaskStart, calls, jobs;
let testSpaces = [], testPanes = [], testFocus = null;
let testAgents = [], fixtureRoot, fixtureItems, historyGate, remoteGate;
let testTerminals = [], testProps;
let testPanel, testPanelBody, testLayout, testTheme = {};
const taskNotices = [];
const taskFinalStates = {};
const gitCalls = [];
const execCalls = [];
const fetchCalls = [];
const hcCalls = [];
const testShared = {};
const overlays = [];
const closedOverlays = [];
const watched = [];
const ranTasks = {};
let watchCode = 0;
let opencodeLists = []; // OpenCode's /api/model answers in turn; the last one stays
let draftWrites = 0;
let commentFile = null; // data/git-comments.json
const commentWrites = [];
const context = vm.createContext({ console, localStorage: { getItem() { return null; }, setItem(key) { if (key === "draft") draftWrites++; }, removeItem() {} } });
const module = (values) => new vm.SyntheticModule(Object.keys(values), function () {
  for (const [key, value] of Object.entries(values)) this.setExport(key, value);
}, { context });
let virtualLists = 0;
const actions = new Map();
const buttons = new Map();
const lists = new Map();
const text = [], icons = [];
let capturedElements;
let deferred = false;
const element = (record = {}) => new Proxy({}, { get: (_target, method) => (...args) => {
  assert(!(deferred && method.startsWith("on_")), "Virtual rows must not install handlers during native layout");
  if (record && typeof record === "object") record[method] = args;
  if (method === "id") capturedElements?.set(args[0], record);
  if (method === "child" && typeof args[0] === "string") text.push(args[0]);
  if (method === "on_action") actions.set(args[0], args[1]);
  if (method === "when" && args[0]) return args[1](element(record));
  return element(record);
} });
context.window = { paint_path: element };
const artwork = path => { icons.push(path); return element(); };
const kit = module({ View: class {}, div: element, image: artwork, svg: artwork,
  PathBuilder: { stroke: element, fill: element }, Background: { linear_gradient: element } });
const state = (opts = {}) => {
  const handlers = {};
  return { on(event, fn) { (handlers[event] ??= []).push(fn); }, emit(event, cx, data = {}) { for (const fn of handlers[event] ?? []) fn(data, cx); },
    focus() {}, value() { return opts.value ?? ""; }, set_value(v) { opts.value = v; }, replace(v) { opts.value = (opts.value ?? "") + v; } };
};
const base = module({ ...Object.fromEntries([
  "h_flex", "v_flex", "Button", "Input", "InputState", "Scrollbar", "Textarea", "TextareaState", "VirtualListScrollHandle", "v_virtual_list", "Combobox", "Popup",
].map((key) => [key, { new: element }])), h_flex: element, v_flex: element, h_resizable: element, resizable_panel: element,
  Button: { new(id) { const record = { button: true }; buttons.set(id, record); return element(record); } },
  Scrollbar: { vertical: element },
  v_virtual_list(id, count, sizes, key, render) { virtualLists++; const record = { count, sizes, key, render }; lists.set(id, record); return element(record); },
  InputState: { new: state }, TextareaState: { new: state }, VirtualListScrollHandle: { new: () => ({ scroll_to_item() {} }) },
  ScrollHandle: { new: () => ({ scroll_to_item() {} }) }, TextView: { markdown: element } });
const herdr = module({
  agents() { return testAgents; }, appHome() { return "/config/herdr-app"; }, home() { return "/home/test"; }, panes() { return testPanes; },
  terminals() { return testTerminals; }, notify(notice) { taskNotices.push(notice); },
  async readTextFile(path) { if (path.endsWith("/git-comments.json")) return commentFile; for (const name of ["create.py", "codediff.lua"]) if (path.endsWith(`/${name}`)) return readFile(new URL(`../mods/git/${name}`, import.meta.url), "utf8"); }, spaces() { return testSpaces; },
  async writeTextFile(path, text, expected) {
    if ((commentFile ?? null) !== expected) throw new Error("stale");
    commentFile = text;
    commentWrites.push(path);
    return null;
  },
  closeOverlay(id) { closedOverlays.push(id); }, checking() { return false; }, focused() { return testFocus; }, props() { return testProps; }, settings() { return {}; }, theme() { return testTheme; },
  shared(key) { return testShared[key]; }, setShared(key, value) { testShared[key] = value; },
  machines() { return []; }, openOverlay(spec) { overlays.push(spec); return `o${overlays.length}`; }, async hc(args) {
    hcCalls.push(Array.from(args));
    if (args[0] === "run") {
      if (failTaskStart) return { code: 1, stdout: "", stderr: "Cannot start test worker" };
      // In a fixture repository the task's command really runs; its output is what the task shows.
      const cwd = args[args.indexOf("--cwd") + 1], argv = args.slice(args.indexOf("--") + 1);
      if (fixtureRoot && cwd?.startsWith(fixtureRoot)) {
        const r = spawnSync(argv[0], argv.slice(1), { cwd, encoding: "utf8", env: gitEnv });
        const address = `job-${Object.keys(ranTasks).length + 1}`;
        ranTasks[address] = { code: r.status, out: `${r.stdout ?? ""}${r.stderr ?? ""}` };
        return { code: 0, stdout: JSON.stringify({ address }) };
      }
      const viewer = args.find((arg) => String(arg).startsWith("shells.session="));
      if (viewer) return { code: 0, stdout: JSON.stringify({ address: `v-${viewer.split("=")[1]}` }) };
      return { code: 0, stdout: JSON.stringify({ address: "t99" }) };
    }
    if (args[0] === "get") return { code: 0, stdout: JSON.stringify(taskFinalStates[args[1]] || { state: "finished", exit_code: 0 }) };
    return { code: 0, stdout: "done\n" };
  }, watchFolder() {}, window() {}, layout() { return testLayout; },
  run(command, args) {
    calls.push({ command, args });
    if (command === "layout.select" && args.stack === "panel-body" && testPanelBody) testPanelBody.active = args.child;
    if (["layout.show", "layout.hide"].includes(command) && args.id === "panel" && testPanel) testPanel.hidden = command === "layout.hide";
  },
  async exec(command, args, { cwd, on } = {}) {
    execCalls.push({ command, args, cwd, on });
    if (command === "git") gitCalls.push({ cwd, args, on });
    // The background fetch on open: no network in tests.
    if (command === "env" && args.includes("fetch")) { fetchCalls.push({ cwd, args, on }); return { code: 0, stdout: "", stderr: "" }; }
    if (fixtureRoot && cwd?.startsWith(fixtureRoot)) {
      if (command === "wt") {
        if (args.includes("--remotes") && remoteGate) {
          const gate = remoteGate;
          gate.enter(); await gate.wait;
          if (gate.error) return { code: 1, stdout: "", stderr: gate.error };
        }
        return { code: 0, stdout: JSON.stringify({ repo: { default_branch: "main" }, items: fixtureItems }) };
      }
      if (command === "git" && args[0] === "log" && historyGate) await historyGate;
      const r = spawnSync(command, args, { cwd, encoding: "utf8", env: gitEnv });
      return { code: r.status, stdout: r.stdout ?? "", stderr: r.stderr ?? String(r.error ?? "") };
    }
    if (command === "python3") return { code: 1, stdout: "", stderr: "no fetch yet" };
    if (command === "rm") return { code: 0, stdout: "", stderr: "" };
    if (command === "tail") return { code: 0, stdout: "Saved setup output", stderr: "" };
    if (command === "sleep" || command === "setsid") return { code: 0, stdout: "", stderr: "" };
    if (command === "sh" && args.includes("/api/model")) return { code: 0, stdout: JSON.stringify({ data: opencodeLists.length > 1 ? opencodeLists.shift() : opencodeLists[0] ?? [] }), stderr: "" };
    if (command === "sh") return { code: 0, stdout: args.includes("/api/provider") ? '{"data":[]}' : "/home/test/.cache/herdr-worktrees/task-abc", stderr: "" };
    if (command === "wt") return { code: 0, stdout: JSON.stringify({ repo: { default_branch: "develop" }, items: [{ branch: "develop", worktree: { path: cwd, main: true } }] }) };
    assert.equal(command, "git");
    if (cwd === "/not-a-repo") return { code: 1, stdout: "", stderr: "not a repository" };
    if (args[0] === "rev-parse") return { code: 0, stdout: args.includes("--git-common-dir") ? `${cwd}/.git` : cwd };
    if (args[0] === "branch") return { code: 0, stdout: "develop" };
    if (args[0] === "for-each-ref") return { code: 0, stdout: "refs/heads/develop\n" };
    if (args[0] === "worktree" && args.includes("-z")) return { code: 0, stdout: `worktree ${cwd}\0HEAD ${"a".repeat(40)}\0branch refs/heads/develop\0\0` };
    return { code: 0, stdout: "", stderr: "" };
  },
});
const realJob = new vm.SourceTextModule(await readFile(new URL("../mods/git/job.js", import.meta.url), "utf8"), { context });
await realJob.link(() => herdr); await realJob.evaluate();
const job = module({ Job: { async start(spec) {
  jobs.push(spec);
  return realJob.namespace.Job.start(spec);
}, async watch(t, onLines) {
  if (ranTasks[t]) {
    onLines(ranTasks[t].out.split("\n"));
    return ranTasks[t].code;
  }
  watched.push(t);
  onLines(["Removing…"]);
  return watchCode;
} } });
const data = new vm.SourceTextModule(await readFile(new URL("../mods/git/data.js", import.meta.url), "utf8"), { context });
await data.link(() => herdr);
const history = new vm.SourceTextModule(await readFile(new URL("../mods/git/history.js", import.meta.url), "utf8"), { context });
await history.link(() => data);
const avatars = new vm.SourceTextModule(await readFile(new URL("../mods/git/avatars.js", import.meta.url), "utf8"), { context });
await avatars.link((name) => ({ herdr, "fs/promises": module({ async exists() { return false; } }) })[name]);
const graph = new vm.SourceTextModule(await readFile(new URL("../mods/git/graph.js", import.meta.url), "utf8"), { context });
await graph.link((name) => ({ "gpui-kit": kit, "gpui-base": base, herdr, "./data.js": data, "./history.js": history, "./avatars.js": avatars })[name]);
const creation = new vm.SourceTextModule(await readFile(new URL("../mods/git/create.js", import.meta.url), "utf8"), { context });
await creation.link((name) => ({ herdr, "./data.js": data })[name]);
const removal = new vm.SourceTextModule(await readFile(new URL("../mods/git/remove.js", import.meta.url), "utf8"), { context });
await removal.link((name) => ({ herdr, "./data.js": data, "./job.js": job })[name]);
const project = new vm.SourceTextModule(await readFile(new URL("../mods/git/project.js", import.meta.url), "utf8"), { context });
await project.link((name) => ({
  "gpui-kit": kit, "gpui-base": base, herdr, buffer: module({ Buffer }), crypto: module({ createHash }),
  "fs/promises": module({ exists: () => false, mkdir() {}, writeFile() {} }),
})[name]);
// The dialog kit, one copy per mod (tests/ui.mjs keeps them the same).
const uiKit = async (mod) => {
  const ui = new vm.SourceTextModule(await readFile(new URL(`../mods/${mod}/ui.js`, import.meta.url), "utf8"), { context });
  await ui.link((name) => ({ "gpui-kit": kit, "gpui-base": base })[name]);
  return ui;
};
const comments = new vm.SourceTextModule(await readFile(new URL("../mods/git/comments.js", import.meta.url), "utf8"), { context });
await comments.link(() => herdr);
const clipWrites = [];
const fsMock = module({ async mkdir() {}, async writeFile(path, text) { clipWrites.push([path, text]); } });
const main = new vm.SourceTextModule(await readFile(new URL("../mods/git/main.js", import.meta.url), "utf8"), { context });
await main.link(async (name) => ({ "gpui-kit": kit, "gpui-base": base, herdr, "fs/promises": fsMock, "./comments.js": comments, "./data.js": data, "./job.js": job, "./graph.js": graph, "./create.js": creation, "./remove.js": removal, "./project.js": project, "./ui.js": await uiKit("git") })[name]);
await main.evaluate();

async function launch(prompt = "", remote = "", machine = null) {
  calls = [];
  jobs = [];
  const view = new main.namespace.default();
  Object.assign(view, {
    repo: { root, machine }, names: { local: new Set(), remote: new Set() }, rows: remote ? [{ branch: "fix/test", remote }] : [],
    close() {}, prompt: state({ value: prompt }), branch: state({ value: "fix/test" }),
  });
  let task;
  const cx = { notify() {}, spawn(fn) { task = fn(cx); } };
  view.launch({ branch: "fix/test", base: remote ? `refs/remotes/${remote}/fix/test` : "main", remote, prompt, agent: "codex", sel: {} }, cx);
  await task;
  return view;
}

await launch();
assert.equal(jobs.length, 0, "Plain branch checkouts also run outside the popup");
assert(!calls.some((c) => c.command === "space.new"));
assert.equal(JSON.parse(execCalls.at(-1).args.at(-1)).agent.length, 0, "A plain checkout must not start a coding agent");
await launch("Fix this");
assert.equal(jobs.length, 0, "Setup no longer belongs to the popup's task lifetime");
assert(!calls.some((c) => ["space.new", "tab.new", "space.select"].includes(c.command)), "Queuing a task must not steal focus");
assert(hcCalls.at(-1).includes("--outlive-parent"), "The task must survive the popup closing");
assert(hcCalls.at(-1).includes("task.state=running"));
assert(hcCalls.at(-1).includes("task.branch=fix/test"), "A known branch never shows as being named");
assert.equal(testShared["tasks.records"]["t99"]?.labels["task.branch"], "fix/test");
assert.equal(JSON.parse(execCalls.at(-1).args.at(-1)).prompt, "Fix this");
failTaskStart = true;
const failedSubmission = await launch("Keep this draft");
failTaskStart = false;
assert.equal(failedSubmission.prompt.value(), "Keep this draft", "Keep the draft when the core refuses the submission");
assert.match(failedSubmission.message, /Cannot start test worker/);
assert.equal(execCalls.at(-1).command, "rm", "Remove the private submission file if starting the worker fails");
await creation.namespace.startCreation({ branch: "", base: "main", prompt: "An automatic name", agent: "codex" }, { root }, {});
const automaticTask = JSON.parse(execCalls.at(-1).args.at(-1));
assert.equal(automaticTask.branch, "", "An empty branch lets the worker name it");
assert(!hcCalls.at(-1).some((arg) => arg.startsWith("task.branch=")), "An automatic name has no branch label yet");
console.log("Worktree submission: background checkout and agent tasks, background naming, retained focus, and failed submission passed.");

const view = new main.namespace.default();
view.graph = { enabled: false };
const handle = { focus() {}, is_focused: () => false };
const cx = { notify() {} };
let scrolledTo;
Object.assign(view, {
  agent: "opencode", selections: { opencode: { provider: "a", model: "one", effort: "high" } },
  opencode: [
    { id: "a", name: "A", models: [{ id: "one", name: "One", variants: ["high"] }] },
    { id: "b", name: "B", models: [{ id: "one", name: "One via B", variants: ["low"] }, { id: "two", name: "Two", variants: ["low"] }] },
  ],
  cfg: { agents: { claude: { models: ["sonnet", "opus"], efforts: ["high", "low"] }, codex: {} } },
  choiceHandles: Object.fromEntries(["workspace", "agent", "model", "effort", "branch", "base", "launch"].map((f) => [f, handle])),
  choiceSearch: state(), choiceQuery: "", choiceScroll: { scroll_to_item(i) { scrolledTo = i; } },
  prompt: handle, branch: handle, base: state({ value: "main" }), savePrefs() {}, saveDraft() {},
});
assert(!view.fields().includes("provider"), "The provider is not a separate field");
assert.deepEqual(Array.from(view.options("model"), (o) => [o.provider, o.model, o.group]), [
  ["a", "one", "A"], ["b", "one", "B"], ["b", "two", "B"],
]);
assert.equal(new Set(view.options("model").map((o) => o.value)).size, 3, "Identical model IDs from different providers stay distinct");
assert.deepEqual(Array.from(view.choiceRows("model"), (o) => o.heading ? o.label : o.model), ["A", "one", "B", "one", "two"]);
view.showChoice("model", true, cx);
assert.equal(scrolledTo, 1, "Scroll to the model, not its provider heading");
view.choiceKey("down", cx);
assert.equal(view.choiceAt, 1);
assert.equal(scrolledTo, 3, "Keyboard navigation skips provider headings");
assert.equal(view.selections.opencode.provider, "a", "Browsing must not change the saved value");
view.choiceKey("end", cx);
view.choiceKey("down", cx);
assert.equal(view.choiceAt, 2, "Stop at the end of the list");
view.choiceKey("escape", cx);
assert.equal(view.dropdown, null);
assert.equal(view.selections.opencode.provider, "a");
view.pickChoice("model", "group:b");
assert.equal(view.selections.opencode.provider, "a", "Provider headings cannot be selected");
view.showChoice("model", true, cx);
view.choiceKey("down", cx);
view.choiceKey("enter", cx);
assert.equal(view.dropdown, null);
assert.equal(view.selections.opencode.provider, "b");
assert.equal(view.selections.opencode.model, "one", "Pick the provider even when its model ID is identical");
assert.equal(view.selections.opencode.effort, "", "A new model resets invalid effort");
assert.equal(JSON.parse(data.namespace.agentArgv("opencode", view.selections.opencode).at(-1)).providerID, "b", "Launch with the selected provider");
view.showChoice("model", true, cx);
assert.equal(view.choiceAt, 1, "Reopen on the selected provider/model pair");
view.choiceKey("end", cx);
view.choiceKey("enter", cx);
assert.equal(view.selections.opencode.model, "two");
view.showChoice("model", true, cx);
view.choiceKey("tab", cx);
assert.equal(view.dropdown, null);
assert.equal(view.fields()[view.field], "effort");
view.showChoice("model", true, cx);
view.choiceKey("shift-tab", cx);
assert.equal(view.fields()[view.field], "agent");
const restored = view.validSelection({ provider: "b", model: "one", effort: "low" }, "opencode");
assert.equal(restored.provider, "b");
assert.equal(restored.model, "one");
assert.equal(restored.effort, "low", "Keep saved native provider/model/effort IDs");
assert.equal(view.validSelection({ provider: "b", model: "gone" }, "opencode").model, "one", "Use a model from the saved provider if its previous model is gone");
assert.equal(view.validSelection({ provider: "gone", model: "gone" }, "opencode").provider, "a");
view.opencode = view.opencode.slice(0, 1);
assert.equal(view.options("model")[0].group, "", "Do not add a provider heading for a single provider");
view.opencode = null;
assert(view.fields().includes("model"), "Keep the model control while loading");
assert(!view.fields().includes("effort"));
view.agent = "claude";
view.selections.claude = view.validSelection({ model: "opus", effort: "low" }, "claude");
view.pickChoice("model", "sonnet");
assert.equal(view.selections.claude.model, "sonnet");
assert.equal(view.selections.claude.effort, "low");
assert.equal(view.choiceValue("model"), "sonnet", "Other harnesses keep their plain model IDs");
console.log("Dropdowns: grouped providers, duplicate models, saved choices, launch IDs, keyboard navigation, and loading passed.");

testSpaces = [
  { id: "current", name: "Current project", tabs: [{ id: "current-tab" }], folder: "/repo", active: true },
  { id: "other", name: "Other project", tabs: [{ id: "other-tab" }], folder: "/stale" },
  { id: "invalid", name: "Not a repository", tabs: [], folder: "/not-a-repo" },
  { id: "remote", name: "Remote project", machine: "server", tabs: [], folder: "/remote" },
];
testPanes = [{ tab: "other-tab", cwd: "/other" }];
testFocus = { space: "current", cwd: "/repo" };
const workspaceView = new main.namespace.default();
const initCx = { focus_handle() { return handle; }, bind_keys() {}, timer: { after() {}, every() {} }, spawn() {} };
workspaceView.init({}, initCx);
assert.equal(workspaceView.workspace, "current", "Preselect the current space, not the last used workspace");
assert.deepEqual(Array.from(workspaceView.options("workspace"), (o) => o.value), ["current", "other", "invalid", "remote"], "Offer spaces from every machine");
assert.equal(workspaceView.options("workspace").at(-1).label, "Remote project · server");
Object.assign(workspaceView, {
  repo: { root, base: "main" }, selections: { claude: {} }, agent: "claude", view: "new",
  saveDraft() {}, refreshOpencode() {},
});
workspaceView.prompt.set_value("Keep this task");
workspaceView.branch.set_value("fix/task");
const workspaceTasks = [];
const workspaceCx = { notify() {}, spawn(fn) { workspaceTasks.push(fn(workspaceCx)); } };
const settleWorkspaces = async () => { while (workspaceTasks.length) await Promise.all(workspaceTasks.splice(0)); };
workspaceView.pickChoice("workspace", "other", workspaceCx);
assert(workspaceView.busy, "Block launch until the new repository is ready");
await settleWorkspaces();
assert.equal(workspaceView.workspace, "other");
assert.equal(workspaceView.repo.root, "/other", "Resolve the selected space's live terminal folder, not the focused space or stale saved folder");
assert.equal(workspaceView.base.value(), "develop");
assert(workspaceView.names.local.has("develop"));
assert(workspaceView.rows[0].spaces.includes("other"), "Load the selected repository's existing worktrees so an open space can be reused");
assert.equal(workspaceView.prompt.value(), "Keep this task");
assert.equal(workspaceView.branch.value(), "fix/task");
assert.equal(workspaceView.busy, null);
workspaceView.showChoice("workspace", true, workspaceCx);
workspaceView.pickChoice("workspace", "other", workspaceCx);
assert.equal(workspaceView.dropdown, null, "Selecting the current workspace closes the menu");
workspaceView.pickChoice("workspace", "invalid", workspaceCx);
await settleWorkspaces();
assert.equal(workspaceView.workspace, "other", "Reject a non-repository without changing the launch target");
assert.equal(workspaceView.repo.root, "/other");
assert.match(workspaceView.message, /Git repository/);
const noRepoView = new main.namespace.default();
noRepoView.init({}, initCx);
noRepoView.repo = null;
noRepoView.refreshOpencode = () => {};
noRepoView.pickChoice("workspace", "other", workspaceCx);
await settleWorkspaces();
assert.equal(noRepoView.view, "new", "Allow a new worktree for another workspace when the current space is not a repository");
assert.equal(noRepoView.repo.root, "/other");
assert.equal(noRepoView.agent, "claude");
console.log("Workspaces: current default, target repository, base branch, preserved task, and invalid selection passed.");

execCalls.length = 0;
workspaceView.pickChoice("workspace", "remote", workspaceCx);
await settleWorkspaces();
assert.equal(workspaceView.repo.machine, "server");
assert.equal(workspaceView.repo.root, "/remote");
assert(execCalls.length && execCalls.every((c) => c.on === "server"), "Repository detection, branches and rows run on the selected machine");
assert(workspaceView.rows[0].spaces.includes("remote"));
assert.equal(workspaceView.modelCacheKey(), "opencode-models:server");
execCalls.length = 0;
await launch("Remote task", "", "server");
assert.deepEqual(hcCalls.at(-1).slice(0, 3), ["run", "--on", "server"], "Background setup and the agent run on the target machine");
assert(!calls.some((c) => ["space.new", "tab.new"].includes(c.command)));
assert(execCalls.every((c) => c.on === "server"), "Git and the private task file stay on the target machine");
assert(hcCalls.at(-1).includes("/home/test/.cache/herdr-worktrees/task-abc"));

hcCalls.length = 0;
const started = await realJob.namespace.Job.start({ kind: "worktree-test", title: "Test", argv: ["wt", "switch", "topic"], repo: { root: "/repo", machine: "server" }, space: "sp-repo" });
assert(hcCalls[0].includes("shells.space=sp-repo"), "Shells lists a popup action under the space it was started from");
assert.equal(started, "server/t99");
assert.deepEqual(hcCalls[0].slice(0, 3), ["run", "--on", "server"]);
assert(hcCalls[0].includes("--outlive-parent"), "A popup action survives the popup and the window closing");
assert(hcCalls[0].includes("task.quiet=1"), "A popup action stays out of the Tasks list");
assert.equal(await realJob.namespace.Job.watch(started, () => {}), 0);
assert(hcCalls.slice(1).every((args) => args[1] === "server/t99"), "Wait, get and read use the qualified remote terminal address");

testSpaces.push({ id: "remote-same-path", machine: "server", tabs: [{ id: "server/tab" }], folder: "/repo" });
testPanes.push({ pane: "server/pane", tab: "server/tab", cwd: "/repo" });
testAgents = [{ pane: "server/pane", status: "working" }];
const localRows = data.namespace.attach([{ path: "/repo", spaces: [], busy: false }]);
assert(!localRows[0].busy && !localRows[0].spaces.includes("remote-same-path"), "A remote agent at the same path must not block local work");
const remoteRows = data.namespace.attach([{ path: "/repo", spaces: [], busy: false }], "server");
assert(remoteRows[0].busy && remoteRows[0].spaces.includes("remote-same-path"));
testAgents = [];
execCalls.length = 0;
await assert.rejects(data.namespace.loadOpencodeModels("/repo", [], "server"), /no models yet/,
  "A service that lists no models yet is an error, not an empty list to cache");
assert(execCalls.some((c) => c.command === "sleep") && execCalls.every((c) => c.on === "server"), "Ask the remote service again, on its machine");
const model = (providerID, id) => ({ providerID, id, name: id, type: "chat" });
opencodeLists = [[], [model("a", "one")], [model("a", "one"), model("b", "two")]];
const loaded = await data.namespace.loadOpencodeModels("/repo", ["a", "b"], "server");
assert.deepEqual(loaded.map((p) => p.id), ["a", "b"], "Wait until every listed provider has loaded");
opencodeLists = [];
execCalls.length = 0;
await creation.namespace.startCreation({ branch: "", base: "main", prompt: "Fix remote test", agent: "codex" }, { root: "/repo", machine: "server" }, { naming_command: ["/nix/store/local-only/bin/textgen"] });
const namingTask = execCalls.find((c) => c.args.at(-1)?.includes?.("Fix remote test"));
assert.equal(namingTask.on, "server");
assert.deepEqual(JSON.parse(namingTask.args.at(-1)).naming, ["textgen"], "Do not send a local Nix store path to another machine");
Object.assign(workspaceView, { view: "merge", sel: { path: "/worktree", branch: "topic", spaces: [] }, target: state({ value: "main" }), handle, showCheckout() {}, close() {} });
workspaceView.confirm(workspaceCx); await settleWorkspaces();
assert.equal(jobs.at(-1).repo.machine, "server", "merge runs on the target machine");
assert.equal(jobs.at(-1).kind, "worktree-merge");
assert(jobs.at(-1).after.some((c) => c.name === "space.select" || c.name === "space.new"), "The tabs mod shows the main checkout after a merge, even with the popup closed");
Object.assign(workspaceView, { view: "remove", sel: { path: "/worktree", branch: "topic", spaces: [] } });
workspaceView.confirm(workspaceCx); await settleWorkspaces();
assert.deepEqual(hcCalls.at(-1).slice(0, 3), ["run", "--on", "server"], "remove runs on the target machine");
assert(testShared["tasks.records"]["server/t99"], "A remote removal task has a machine-qualified address");
console.log("Machines: workspace switching, setup, task file, agent launch, terminal cleanup and busy detection passed.");


const workspace = workspaceView.workspace;
workspaceView.workspace = "other";
testShared["spaces-pr.marks"] = { other: { icon: "mods/workspace-chrome/branch.svg" } };
icons.length = 0;
workspaceView.choiceView("workspace", false, {});
assert(icons.includes("mods/workspace-chrome/branch.svg"), "Use the Spaces worktree mark without a favicon");
const workspaceFavicon = "cache/project-icons/test.png";
testShared["spaces-pr.project-icons"] = { '[null,"/other"]': workspaceFavicon };
icons.length = 0;
workspaceView.choiceView("workspace", false, {});
assert(icons.includes(workspaceFavicon), "Use the favicon for the live workspace folder");
delete testShared["spaces-pr.project-icons"];
delete testShared["spaces-pr.marks"];
workspaceView.workspace = workspace;

function search(view, field, query) {
  view.showChoice(field, true, cx);
  view.choiceSearch.set_value(query);
  view.filterChoices(cx);
  return Array.from(view.choiceOptions(field), (o) => o.value);
}
view.names = { names: ["develop", "feat/search", "main"], local: new Set(["develop", "feat/search", "main"]), remote: new Set() };
assert.deepEqual(search(view, "base", "FEAT/"), ["feat/search"]);
assert.equal(view.base.value(), "main", "Typing only filters; it must not commit an incomplete branch name");
view.choiceKey("enter", cx);
assert.equal(view.base.value(), "feat/search");
view.pickChoice("base", "not-a-branch", cx);
assert.equal(view.base.value(), "feat/search", "Only existing branches can be selected");
assert.deepEqual(search(view, "base", "missing"), []);
view.choiceKey("enter", cx);
assert.equal(view.dropdown, "base", "Enter with no matches must not launch or select anything");
view.choiceKey("escape", cx);
assert.equal(view.base.value(), "feat/search");
assert.deepEqual(search(view, "agent", "Claude Code"), ["claude"], "Spaces must be allowed in search queries");
assert.deepEqual(search(view, "workspace", "other"), ["other"]);
assert.deepEqual(search(view, "model", "son"), ["sonnet"]);
assert.deepEqual(search(view, "effort", "lo"), ["low"]);
view.agent = "opencode";
view.opencode = [
  { id: "a", name: "Provider A", models: [{ id: "one", name: "One", variants: [] }] },
  { id: "b", name: "Provider B", models: [{ id: "one", name: "One", variants: [] }] },
];
assert.deepEqual(search(view, "model", "provider b"), [JSON.stringify(["b", "one"])]);
assert.equal(view.choiceRows("model")[0].label, "Provider B", "Keep only the matching provider's heading");
view.choiceKey("enter", cx);
assert.equal(view.selections.opencode.provider, "b");
view.showChoice("base", true, cx);
assert.equal(view.choiceQuery, "", "Clear the previous field's query on open");
assert.equal(view.options("base").length, 3, "Searching must not alter the available branch catalog");
view.choiceKey("tab", cx);
assert.equal(view.fields()[view.field], "workspace", "Tab wraps after Base: the form has no Back button");
view.handle = { is_focused: () => false };
view.view = "new";
view.choiceHandles = Object.fromEntries(["workspace", "agent", "model", "effort", "branch", "base", "launch"].map((field) => [field, { focus() {}, is_focused: () => field === "base" }]));
view.field = view.fields().indexOf("base");
view.key({ key_char: "f", keystroke: "f", modifiers: {} }, cx);
assert.equal(view.dropdown, "base", "Typing on a focused selector opens autocomplete without an extra click");
assert.equal(view.choiceQuery, "f", "Keep the first typed character");
workspaceView.repo.base = "detached-sha";
workspaceView.restoreForm();
assert.equal(workspaceView.base.value(), "develop", "A detached checkout defaults to an existing branch");
console.log("Autocomplete: all selectors, branch validation, cancellation, empty results, provider groups, and Tab passed.");

let notifications = 0;
const timers = [], bindings = [];
const inputCx = { ...initCx, notify() { notifications++; }, bind_keys(keys) { bindings.push(...keys); }, timer: { every() {}, after(ms, fn) {
  const timer = { ms, fn, cancelled: false, cancel() { this.cancelled = true; } };
  timers.push(timer);
  return timer;
} } };
const inputView = new main.namespace.default();
inputView.init({}, inputCx);
Object.assign(inputView, { repo: { root, base: "main" }, selections: { claude: {} }, agent: "claude", view: "new" });
for (const text of ["F", "Fi", "Fix"]) {
  inputView.prompt.set_value(text);
  inputView.prompt.emit("change", inputCx);
}
assert.equal(notifications, 1, "Only redraw the form when the Start button changes between enabled and disabled");
assert.equal(draftWrites, 0, "Do not save a draft on every keystroke");
for (const timer of timers.filter((t) => !t.cancelled && t.ms < 600)) timer.fn(inputCx);
assert.equal(draftWrites, 1, "Save the latest draft after typing stops");
inputView.prompt.set_value("");
inputView.prompt.emit("change", inputCx);
assert.equal(notifications, 2, "Disable Start when the task becomes empty");
inputView.prompt.set_value("Restored task");
inputView.formView({}, inputView.ui({}));
inputView.prompt.set_value("");
inputView.prompt.emit("change", inputCx);
assert.equal(notifications, 3, "Clearing a restored draft also disables Start");
console.log("Task edits: native text updates, only button-state redraws, and one deferred draft save passed.");

// Closed selectors must not rebuild their option lists while the task is edited.
view.dropdown = null;
view.choiceWidths = {};
view.names = { names: Array.from({ length: 10000 }, (_, i) => `branch-${i}`), local: new Set(), remote: new Set() };
view.prompt = state({ value: "A task" });
view.branch = state();
for (let i = 0; i < 100; i++) view.formView({}, view.ui({}));
assert.equal(virtualLists, 0, "Typing with all selectors closed must not build any dropdown lists");
view.showChoice("base", true, cx);
view.formView({}, view.ui({}));
assert.equal(virtualLists, 1, "Build the dropdown list when its selector is open");
view.dropdown = null;

let submitted = 0;
view.submitNew = () => submitted++;
view.field = view.fields().indexOf("prompt");
view.enter(cx);
assert.equal(submitted, 0, "Plain Enter in the task must not launch the agent");
view.newKey("enter", cx);
assert.equal(submitted, 0, "Plain Enter must not launch through the form's fallback key handler");
view.repo = { root, base: "main" };
view.render();
for (const key of ["enter", "shift-enter"]) {
  const binding = bindings.find((b) => b.keystroke === key && b.context === "WtPrompt > Input");
  assert(binding, `${key} must override the legacy Input binding inside the task`);
  const before = view.prompt.value();
  actions.get(binding.action)({}, cx);
  assert.equal(view.prompt.value(), before + "\n", `${key} inserts a new line`);
}
assert.equal(submitted, 0, "New lines never submit the task");
const launchBinding = bindings.find((b) => b.keystroke === "ctrl-enter");
actions.get(launchBinding.action)({}, cx);
assert.equal(submitted, 1, "Ctrl+Enter still launches the task");
const promptLaunch = bindings.find((b) => b.keystroke === "ctrl-enter" && b.context === "WtPrompt > Input");
assert(promptLaunch, "Ctrl+Enter must override the native task field's key binding");
actions.get(promptLaunch.action)({}, cx);
assert.equal(submitted, 2);
const hexPaste = bindings.find((b) => b.keystroke === "ctrl-shift-v" && b.context === "WtPrompt > Input");
assert(hexPaste, "Accept the Ctrl+Shift+V shortcut Hex sends");
const beforePaste = view.prompt.value();
actions.get(hexPaste.action)({}, { ...cx, read_from_clipboard: () => "Dictated text" });
assert.equal(view.prompt.value(), beforePaste + "Dictated text");
console.log("Task input: closed dropdowns skip list construction; plain Enter does not submit.");

let focusedField;
const branchView = new main.namespace.default();
const branchCx = { ...initCx, notify() {} };
branchView.init({}, branchCx);
Object.assign(branchView, {
  repo: { root, base: "main" }, selections: { claude: {} }, agent: "claude", view: "new",
  names: { names: ["develop", "feat/search", "feat/settings", "main"], local: new Set(["develop", "feat/search", "feat/settings", "main"]), remote: new Set() },
  saveDraft() {}, savePrefs() {},
});
assert(!branchView.fields().includes("launch"), "Skip disabled Start when the task is empty");
branchView.prompt.set_value("Fix this");
branchView.prompt.emit("change", branchCx);
branchView.choiceHandles = Object.fromEntries(["workspace", "agent", "model", "effort", "branch", "base", "launch"].map((f) => [f, {
  focus() { focusedField = f; }, is_focused: () => focusedField === f,
}]));
branchView.branch.focus = () => { focusedField = "branch-input"; };
branchView.prompt.focus = () => { focusedField = "prompt-input"; };
branchView.setField(branchView.fields().indexOf("branch"));
branchView.branch.set_value("FEAT/S");
branchView.branch.emit("change", branchCx);
assert.equal(branchView.dropdown, "branch", "Typing opens the existing-branch list");
assert.equal(focusedField, "branch-input", "Typing keeps focus in the editable input");
assert.deepEqual(Array.from(branchView.choiceOptions("branch"), (o) => o.value), ["feat/search", "feat/settings"]);
assert.equal(branchView.choiceAt, -1, "Do not select a suggestion merely because it matches");
branchView.branchKey("enter", branchCx);
assert.equal(branchView.branch.value(), "FEAT/S", "Enter without a highlight keeps the typed name");
branchView.branchKey("down", branchCx);
assert.equal(branchView.choiceAt, 0);
assert.equal(branchView.branch.value(), "FEAT/S", "Browsing does not replace the typed name");
branchView.branchKey("down", branchCx);
branchView.branchKey("enter", branchCx);
assert.equal(branchView.branch.value(), "feat/settings", "Enter accepts the highlighted branch");
assert.equal(branchView.dropdown, null);
assert.equal(focusedField, "branch-input", "Selection returns to the same editable input");
branchView.branch.emit("change", branchCx);
assert.equal(branchView.dropdown, null, "A selected value's change event must not reopen its popup");
branchView.pickChoice("branch", "develop", branchCx);
assert.equal(branchView.branch.value(), "develop", "Pointer selection uses the same existing-branch selection path");
branchView.showChoice("branch", true, branchCx);
assert.equal(branchView.branch.value(), "develop", "Reopening must not clear the input");
branchView.branch.set_value("fix/new-name");
branchView.branch.emit("change", branchCx);
assert.equal(branchView.choiceOptions("branch").length, 0);
branchView.branchKey("down", branchCx);
branchView.branchKey("enter", branchCx);
assert.equal(branchView.branch.value(), "fix/new-name", "A new name remains valid with no matching suggestions");
branchView.escape(branchCx);
assert.equal(branchView.dropdown, null);
assert.equal(branchView.view, "new", "Escape dismisses the branch popup before leaving the form");
assert.equal(branchView.branch.value(), "fix/new-name", "Escape preserves free input");
branchView.branchKey("enter", branchCx);
assert.equal(branchView.dropdown, null, "Enter on a closed branch input does not open or launch anything");
branchView.branch.set_value("feat/s");
branchView.branch.emit("change", branchCx);
branchView.branchKey("down", branchCx);
branchView.tab(1, branchCx);
assert.equal(branchView.branch.value(), "feat/s", "Tab must not accept the highlighted branch");
assert.equal(branchView.dropdown, null);
assert.equal(focusedField, "base");
branchView.tab(1, branchCx);
assert.equal(focusedField, "workspace");
branchView.tab(-1, branchCx);
assert.equal(focusedField, "base");
branchView.setField(branchView.fields().indexOf("launch"));
assert.equal(focusedField, "launch", "Start is a keyboard stop");
branchView.tab(1, branchCx);
assert.equal(focusedField, "branch-input", "Tab follows the visible order from Start to Branch");
branchView.branch.set_value("");
branchView.branch.emit("change", branchCx);
assert.equal(branchView.choiceOptions("branch").length, 4, "An empty input shows all existing branches");
branchView.branchKey("up", branchCx);
assert.equal(branchView.choiceAt, 3, "Up from the input starts at the last suggestion");
branchView.tab(1, branchCx);
assert.equal(branchView.branch.value(), "", "Leaving Branch empty preserves automatic naming");
assert(!bindings.some((b) => b.keystroke === "end"), "End retains its native cursor behavior");
let launchSpec;
branchView.prompt.set_value("Fix this");
branchView.base.set_value("main");
branchView.launch = (spec) => { launchSpec = spec; };
branchView.prompt.emit("submit", branchCx);
assert(!launchSpec, "Plain native Enter must not submit the task");
branchView.prompt.emit("submit", branchCx, { secondary: true });
assert.equal(launchSpec.branch, "", "Submit keeps the automatic-naming path");
branchView.branch.set_value("fix/custom");
branchView.submitNew(branchCx);
assert.equal(launchSpec.branch, "fix/custom", "Submit accepts a new branch name without selecting an option");
branchView.ui({}).button("launch", "Start", "Ctrl ↵", (cx) => branchView.submitNew(cx), "primary");
assert.equal(buttons.get("btn-launch").track_focus[0], branchView.choiceHandles.launch, "Start uses a native button with the form's focus handle");
assert.equal(buttons.get("btn-launch").disabled[0], false);
launchSpec = null;
buttons.get("btn-launch").on_click[0]({}, branchCx);
assert.equal(launchSpec.branch, "fix/custom", "The native Start button keeps the existing submit path");
branchView.base.set_value("missing");
launchSpec = null;
branchView.submitNew(branchCx);
assert.equal(launchSpec, null, "Base must still be an existing branch");
assert.match(branchView.message, /existing base branch/);
branchView.base.set_value("main");
branchView.prompt.set_value("  ");
branchView.prompt.emit("change", branchCx);
branchView.branch.set_value("");
branchView.branch.emit("change", branchCx);
assert(!branchView.fields().includes("launch"));
branchView.submitNew(branchCx);
assert.equal(launchSpec, null, "Without a task and a branch there is nothing to start");
branchView.setField(branchView.fields().indexOf("branch"));
branchView.branch.set_value("f");
branchView.branch.emit("change", branchCx);
assert(branchView.fields().includes("launch"), "A branch alone can start");
assert.equal(branchView.fields()[branchView.field], "branch", "Start's arrival does not move the cursor");
assert.equal(branchView.dropdown, "branch");
branchView.submitNew(branchCx);
assert.equal(launchSpec.prompt, "", "A blank task starts no agent");
assert.equal(launchSpec.branch, "f");
console.log("Editable branch: matching, free input, explicit selection, cancellation, automatic naming, and action-button Tab stops passed.");

await launch("", "origin");
const remoteTask = JSON.parse(execCalls.at(-1).args.at(-1));
assert.equal(remoteTask.remote, "origin");
assert.equal(remoteTask.base, "refs/remotes/origin/fix/test");
assert.equal(remoteTask.mergeBase, "fix/test", "Keep forge branch names separate from exact Git base refs");
console.log("Remote checkout submission: exact remote identity and base passed.");

const gitEnv = { ...process.env, GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_NOSYSTEM: "1", GIT_AUTHOR_NAME: "Graph Test", GIT_AUTHOR_EMAIL: "graph@example.invalid", GIT_COMMITTER_NAME: "Graph Test", GIT_COMMITTER_EMAIL: "graph@example.invalid" };
fixtureRoot = await mkdtemp("/tmp/opencode/herdr-graph-");
const fixtureGit = (...args) => {
  const r = spawnSync("git", args, { cwd: fixtureRoot, encoding: "utf8", env: gitEnv });
  assert.equal(r.status, 0, r.stderr);
  return r.stdout.trim();
};
try {
  fixtureGit("init", "--initial-branch=main");
  await writeFile(`${fixtureRoot}/readme.txt`, "root\n");
  fixtureGit("add", "."); fixtureGit("commit", "-m", "root");
  const a = fixtureGit("rev-parse", "HEAD");
  fixtureGit("checkout", "-b", "topic");
  await writeFile(`${fixtureRoot}/feature.txt`, "feature\n");
  fixtureGit("add", "."); fixtureGit("commit", "-m", "feature");
  const b = fixtureGit("rev-parse", "HEAD");
  fixtureGit("checkout", "main");
  await writeFile(`${fixtureRoot}/main.txt`, "main\n");
  fixtureGit("add", "."); fixtureGit("commit", "-m", "main work");
  const c = fixtureGit("rev-parse", "HEAD");
  fixtureGit("merge", "--no-ff", "topic", "-m", "merge topic");
  const m = fixtureGit("rev-parse", "HEAD");
  fixtureGit("branch", "feature", b);
  fixtureGit("update-ref", "refs/remotes/origin/feature", c);
  fixtureGit("update-ref", "refs/remotes/backup/feature", a);
  fixtureGit("update-ref", "refs/remotes/origin/main", m);
  fixtureGit("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/main");
  fixtureGit("config", "remote.origin.url", "https://example.invalid/repo");
  fixtureGit("config", "remote.origin.fetch", "+refs/heads/*:refs/remotes/origin/*");
  fixtureGit("branch", "--set-upstream-to=refs/remotes/origin/main", "main");
  const tree = fixtureGit("rev-parse", "HEAD^{tree}");
  const detached = fixtureGit("commit-tree", tree, "-m", "detached checkout");
  fixtureItems = [
    { branch: "main", head: { sha: m }, upstream: { remote: "origin", branch: "main" }, worktree: { path: fixtureRoot, main: true, changes: { modified: true } } },
    { branch: "feature", head: { sha: b } },
    { head: { sha: detached }, worktree: { path: `${fixtureRoot}/detached`, detached: true } },
  ];
  const { rowKey, rowName, rowRef, loadRows, loadBranches } = data.namespace;
  const refs = await loadRows(fixtureRoot, false);
  assert(!refs.error);
  assert.equal(refs.rows.length, 7, "Supplement wt's omitted local and remote refs, while keeping detached worktrees");
  assert.equal(refs.rows.find((r) => r.remote === "origin" && r.branch === "feature").sha, c);
  assert.equal(refs.rows.find((r) => r.remote === "backup").sha, a);
  assert(!refs.rows.some((r) => r.branch === "HEAD"), "The symbolic remote HEAD is not an extra branch");
  assert.equal(new Set(refs.rows.map(rowKey)).size, refs.rows.length);
  const names = await loadBranches(fixtureRoot);
  assert(names.names.includes("refs/remotes/origin/feature"));
  assert(names.names.includes("refs/remotes/backup/feature"));
  assert(names.names.includes("feature"));
  fixtureGit("remote", "add", "team/upstream", "https://example.invalid/other");
  fixtureGit("update-ref", "refs/remotes/team/upstream/main", m);
  const slashRemote = await loadRows(fixtureRoot, false);
  assert(slashRemote.rows.some((r) => r.remote === "team/upstream" && r.branch === "main"), "Remote names containing slashes retain their exact identity");
  assert(!(await loadBranches(fixtureRoot)).remote.has("upstream/main"));
  assert.equal(rowName(refs.rows.find((r) => r.remote === "origin" && r.branch === "feature")), "origin/feature");
  assert.notEqual(rowKey({ branch: "main", path: "/one" }), rowKey({ branch: "main", path: "/two" }), "Multiple worktrees on one branch have distinct list keys");

  const detachedPath = `${fixtureRoot}/checkout with\nnewline`;
  fixtureGit("worktree", "add", "--detach", detachedPath, detached);
  execCalls.length = 0;
  const localSnapshot = await loadRows(fixtureRoot, false, undefined, false);
  assert(localSnapshot.rows.every((r) => r.pending));
  assert.equal(localSnapshot.rows.find((r) => r.path === fixtureRoot).sha, m);
  assert(localSnapshot.rows.some((r) => r.branch === "topic" && !r.path), "Include local branches without worktrees");
  assert(localSnapshot.rows.some((r) => r.path === detachedPath && !r.branch && r.sha === detached), "Keep detached worktrees and paths with spaces or newlines");
  assert.equal(localSnapshot.rows.find((r) => r.remote === "origin" && r.branch === "feature")?.sha, c, "The first snapshot has the remote rows of Git's last fetch");
  assert(execCalls.every((c) => c.command === "git"), "The first snapshot skips wt");
  const fastKeys = localSnapshot.rows.map(rowKey), statusKeys = (await loadRows(fixtureRoot, false)).rows.map(rowKey);
  assert.deepEqual(Array.from(fastKeys.filter((k) => statusKeys.includes(k))), Array.from(statusKeys.filter((k) => fastKeys.includes(k))), "Both passes sort the rows the same way: nothing moves when the status arrives");
  assert.equal(localSnapshot.rows[0].path, fixtureRoot, "The main checkout comes first");

  const progressiveTasks = [];
  const holdRemotes = (error = "") => {
    let enter, release;
    const entered = new Promise((resolve) => { enter = resolve; });
    remoteGate = { enter, error, wait: new Promise((resolve) => { release = resolve; }) };
    return { entered, release };
  };
  const held = holdRemotes();
  const progressiveCx = { ...initCx, notify() {}, spawn(fn) {
    const task = Promise.resolve().then(() => fn(progressiveCx));
    progressiveTasks.push(task);
    return task;
  } };
  testSpaces = [{ id: "progressive", active: true, folder: fixtureRoot, tabs: [] }];
  testFocus = { space: "progressive", cwd: fixtureRoot };
  // A real store, so the status cache works across popups.
  const savedStorage = context.localStorage, storage = new Map();
  context.localStorage = { getItem: (k) => storage.get(k) ?? null, setItem: (k, v) => storage.set(k, String(v)), removeItem: (k) => storage.delete(k) };
  fetchCalls.length = 0;
  const progressive = new main.namespace.default();
  progressive.init({}, progressiveCx);
  await held.entered;
  assert(progressive.rows.some((r) => r.path === fixtureRoot), "Show local worktrees before the status load finishes");
  assert(progressive.rows.some((r) => r.remote === "origin" && r.branch === "feature"), "The first draw has the remote rows from Git's refs");
  assert(progressive.names.local.has("main"), "Local branch choices are ready during status loading");
  text.length = 0; icons.length = 0;
  progressive.footer({}, progressive.ui({}));
  assert(!icons.includes("mods/workspace-chrome/spinner.svg") && !text.some((s) => /Loading/.test(s)), "A status load shows no spinner: the rows swap in place");
  progressive.openAction("remove", progressiveCx);
  assert.equal(progressive.view, "list", "Do not allow destructive actions before worktree status is ready");
  progressive.filter.set_value("feature");
  const selectedLocal = progressive.current();
  const firstOrder = progressive.rows.map(rowKey);
  held.release();
  while (progressiveTasks.length) await Promise.all(progressiveTasks.splice(0));
  remoteGate = null;
  assert.deepEqual(progressive.rows.map(rowKey).filter((k) => firstOrder.includes(k)), firstOrder.filter((k) => progressive.rows.some((r) => rowKey(r) === k)), "Rows keep their order when the status arrives");
  assert.equal(rowKey(progressive.current()), rowKey(selectedLocal), "Keep the selected row when the status arrives");
  assert.equal(progressive.filter.value(), "feature", "Keep the active search");
  assert(progressive.names.names.includes("refs/remotes/origin/feature"), "Remote base choices are ready");
  assert(progressive.rows.every((r) => !r.pending), "Replace pending identities with real status data");
  assert.equal(fetchCalls.length, 1, "Opening the popup fetches the remotes once, in the background");
  assert.deepEqual(Array.from(fetchCalls[0].args.slice(-4)), ["fetch", "--all", "--prune", "--quiet"], "The automatic fetch prunes, as Fetch all does");
  assert(!progressive.fetching, "The automatic fetch ends");
  assert(progressive.rows.find((r) => r.path === fixtureRoot).dirty);

  // The next popup shows the last status at once, before wt answers.
  const cachedHold = holdRemotes();
  const again = new main.namespace.default();
  again.init({}, progressiveCx);
  await cachedHold.entered;
  const cachedMain = again.rows.find((r) => r.path === fixtureRoot);
  assert(cachedMain.pending && cachedMain.dirty, "The first draw has the cached status of the last popup");
  assert.equal(again.def, "main", "The cached default branch is ready for the first draw");
  cachedHold.release();
  while (progressiveTasks.length) await Promise.all(progressiveTasks.splice(0));
  remoteGate = null;
  context.localStorage = savedStorage;

  for (const [action, expected] of [["open", "list"], ["new", "new"], ["remove", "remove"]]) {
    testProps = { space: "progressive", action };
    const asked = new main.namespace.default();
    asked.init({}, progressiveCx);
    while (progressiveTasks.length) await Promise.all(progressiveTasks.splice(0));
    assert.equal(asked.view, expected, `The space menu's ${action} action starts in its view`);
    if (action === "remove") assert.equal(asked.sel.path, fixtureRoot, "Remove targets the space's own checkout");
  }
  testProps = undefined;

  const failedRemote = holdRemotes("remote list unavailable");
  const loadedRows = progressive.rows;
  const failedReload = progressive.reload(progressiveCx);
  await failedRemote.entered;
  failedRemote.release(); await failedReload;
  assert.equal(progressive.rows, loadedRows, "A failed remote load keeps the existing rows");
  assert.match(progressive.message, /remote list unavailable/);
  assert(!progressive.reloading, "A failed load clears the loading state");

  const stale = holdRemotes("old workspace error");
  const staleReload = progressive.reload(progressiveCx);
  await stale.entered;
  const next = holdRemotes();
  testSpaces.push({ id: "next-workspace", machine: "server", folder: fixtureRoot, tabs: [] });
  progressive.selectWorkspace("next-workspace", progressiveCx);
  await next.entered;
  assert.equal(progressive.repo.machine, "server");
  assert(!progressive.busy, "Workspace switching is usable before remote rows finish loading");
  assert(progressive.rows.length && progressive.rows.every((r) => r.pending));
  progressive.prompt.set_value("Keep edits made during remote loading");
  stale.release(); await staleReload;
  assert.equal(progressive.reloading, progressive.repo, "An old workspace response cannot end the new workspace's load");
  assert(!progressive.message.includes("old workspace error"));
  next.release();
  while (progressiveTasks.length) await Promise.all(progressiveTasks.splice(0));
  remoteGate = null;
  assert(progressive.rows.some((r) => r.remote) && progressive.rows.every((r) => !r.pending));
  assert.equal(progressive.prompt.value(), "Keep edits made during remote loading");
  assert(!progressive.reloading);
  assert(fetchCalls.some((c) => c.on === "server"), "A new workspace fetches its own remotes");
  console.log("Progressive loading: Git's refs at once, cached status, stable order, no spinner, background fetch with prune, safe actions, failure recovery, and workspace switching passed.");

  const full = await history.namespace.history(fixtureRoot, [m], 0, 100);
  assert.equal(full.commits.length, 4);
  const page1 = await history.namespace.history(fixtureRoot, [m], 0, 2);
  const page2 = await history.namespace.history(fixtureRoot, [m], 2, 2);
  assert(page1.more); assert(!page2.more);
  assert.deepEqual(Array.from([...page1.commits, ...page2.commits], (x) => x.sha), Array.from(full.commits, (x) => x.sha), "Snapshot pagination has no duplicates or gaps");
  const chain = history.namespace.firstParents(full.commits, m);
  assert(chain.has(m) && chain.has(c) && chain.has(a));
  assert(!chain.has(b), "First-parent highlighting excludes merged-in side history");
  const geometry = history.namespace.layout(full.commits);
  assert(!geometry.rows[0].edges.some((e) => e.start === 0), "A branch tip has no invented incoming edge");
  for (const [index, row] of geometry.rows.entries()) {
    const outgoing = row.edges.filter((e) => e.source);
    assert.equal(outgoing.length, row.parents.length, "Draw every merge parent");
    for (const edge of outgoing) {
      const end = geometry.rows.findIndex((r) => r.sha === edge.target);
      assert(end > index);
      assert.equal(geometry.rows[end].lane, edge.to, "Edges reach their real parent node");
      for (const passing of geometry.rows.slice(index + 1, end)) assert(passing.edges.some((e) => !e.source && e.from === edge.to && e.to === edge.to && e.target === edge.target), "A continuing lane stays connected through intervening rows");
    }
  }
  const octopus = history.namespace.layout([{ sha: "f".repeat(40), parents: [m, b, detached] }, ...full.commits, { sha: detached, parents: [] }]);
  assert.equal(octopus.rows[0].edges.filter((e) => e.source).length, 3, "Octopus merges draw all parents");
  const rootDetails = await history.namespace.commitDetails(fixtureRoot, a);
  assert.match(rootDetails.files, /readme\.txt/);
  const mergeDetails = await history.namespace.commitDetails(fixtureRoot, m);
  assert.match(mergeDetails.files, /feature\.txt/);
  assert.equal(mergeDetails.message, "merge topic");
  await assert.rejects(history.namespace.history(fixtureRoot, ["--all"]), /valid commit ID/);
  await writeFile(`${fixtureRoot}/.git/shallow`, `${m}\n`);
  const shallow = await history.namespace.history(fixtureRoot, [m]);
  assert.equal(shallow.commits.length, 1);
  assert.equal(shallow.commits[0].parents.length, 0, "Shallow boundaries do not invent unavailable parents");
  await rm(`${fixtureRoot}/.git/shallow`);
  // Compact: the visible tips only, linked through the commits it hides.
  const compact = await history.namespace.history(fixtureRoot, [m, b], 0, 100, null, true);
  assert.deepEqual(Array.from(history.namespace.collapse(compact.commits, new Set([m, b])), (x) => [x.sha, [...x.parents]]), [[m, [b]], [b, []]],
    "Compact keeps the visible tips and links them through hidden commits");
  assert.deepEqual(Array.from(history.namespace.collapse(compact.commits, new Set([m, b])), (x) => [...x.gaps]), [[], []], "A link to a real parent is solid");
  const skipping = await history.namespace.history(fixtureRoot, [m, a], 0, 100, null, true);
  const skipped = history.namespace.collapse(skipping.commits, new Set([m, a]));
  assert.deepEqual(Array.from(skipped, (x) => [x.sha, [...x.parents], [...x.gaps]]), [[m, [a], [a]], [a, [], []]], "A link through hidden commits is a gap");
  const dashed = history.namespace.layout(skipped).rows;
  assert(dashed[0].edges.every((e) => e.gap) && dashed[1].edges.every((e) => e.gap), "Every segment of a gap link is dashed, also where it ends");
  const bare = await mkdtemp(`${fixtureRoot}-compact-`);
  try {
    const bg = (...args) => { const r = spawnSync("git", args, { cwd: bare, encoding: "utf8", env: gitEnv }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
    bg("init", "--initial-branch=main");
    for (const n of ["one", "two", "three"]) bg("commit", "--allow-empty", "-m", n);
    bg("tag", "v1", "HEAD~2");
    const tip = bg("rev-parse", "HEAD");
    const r = await history.namespace.history(bare, [tip], 0, 100, null, true);
    assert.deepEqual(Array.from(history.namespace.collapse(r.commits, new Set([tip])), (x) => x.sha), [tip], "Compact skips commits without a branch, tagged ones too");
  } finally {
    await rm(bare, { recursive: true, force: true });
  }

  const tasks = [], polling = [];
  let focusedHandle, scrollTarget;
  const graphCx = {
    notify() {}, bind_keys() {},
    focus_handle() { const h = { focus() { focusedHandle = h; }, is_focused() { return focusedHandle === h; } }; return h; },
    timer: { every(_ms, fn) { polling.push(fn); }, after(_ms, fn) { return { cancel() {}, fn }; } },
    spawn(fn) { const task = Promise.resolve().then(() => fn(graphCx)); tasks.push(task); return task; },
  };
  const settle = async () => { while (tasks.length) await Promise.all(tasks.splice(0)); };
  let selectedRef;
  const g = new graph.namespace.Graph(graphCx, (key) => { selectedRef = key; });
  g.scroll = { scroll_to_item(index, strategy) { scrollTarget = [index, strategy]; } };
  const mainRef = refs.rows.find((r) => r.branch === "main" && !r.remote);
  g.configure(fixtureRoot, refs.rows, mainRef, graphCx, true);
  await settle();
  assert.equal(g.rows.length, 5, "Unreferenced detached worktree HEADs are graph roots too");
  assert.equal(g.rows[scrollTarget[0]].sha, m);
  assert.equal(scrollTarget[1], "center");
  assert.equal(g.labels(m).filter((l) => l.ref).length, 1, "Use one tag for a local branch and matching remote tips at the same commit");
  assert(g.labels(m)[0].remotes.some((r) => rowRef(r) === "refs/remotes/origin/main"));
  assert(!g.labels(b)[0].remotes.some((r) => rowRef(r) === "refs/remotes/origin/feature"), "Do not combine branches at different commits");
  text.length = 0;
  g.renderRow(g.rows.find((r) => r.sha === m), {});
  assert(text.includes("main") && !text.includes("origin/main"), "A matching remote uses an icon, not a second name");
  const oldScroll = scrollTarget;
  g.configure(fixtureRoot, refs.rows, mainRef, graphCx, false);
  assert.equal(scrollTarget, oldScroll, "A badge refresh does not reset manual scrolling");
  gitCalls.length = 0;
  g.toggleCompact(graphCx);
  await settle();
  assert(g.compact && gitCalls.some((c) => c.args[0] === "log" && c.args.includes("--simplify-by-decoration")), "z loads the compact history");
  assert.deepEqual(new Set(g.rows.map((r) => r.sha)), new Set([m, b, c, a, detached]), "Every branch tip keeps its line");
  g.toggleCompact(graphCx);
  await settle();
  assert(!g.compact && g.rows.length === 5 && !gitCalls.at(-1).args.includes("--simplify-by-decoration"), "z again shows every commit");
  g.pressRefs = g.refs; g.pressSelected = g.selected;
  g.pressX = graph.namespace.SHA + g.width + 28;
  g.click(m, graphCx);
  assert.equal(selectedRef, rowKey(refs.rows.find((r) => rowRef(r) === "refs/remotes/origin/main")), "Clicking the remote label selects that exact remote row");
  const remote = refs.rows.find((r) => rowRef(r) === "refs/remotes/origin/feature");
  g.configure(fixtureRoot, [remote], remote, graphCx, true);
  await settle();
  assert.deepEqual(new Set(g.rows.map((r) => r.sha)), new Set([c, a]), "Search retains matching-ref ancestry but excludes unrelated history");
  assert.equal(g.refsAt(m).length, 0, "Excluded ref labels stay hidden");
  g.inspect(c, graphCx); await settle();
  assert.equal(g.details.message, "main work");
  g.handle.focus();
  calls = [];
  g.key("j", graphCx); g.key("enter", graphCx); await settle();
  assert.equal(calls.length, 0, "Graph keyboard navigation and inspection never run a checkout or space command");

  const t = Object.fromEntries(["background", "accent", "border", "selected", "hover", "foreground", "muted", "dim", "raised", "ansi1", "ansi2", "ansi3", "ansi4", "ansi5", "ansi6"].map((key) => [key, "#abcdef"]));
  g.configure(fixtureRoot, refs.rows, mainRef, graphCx, true); await settle();
  g.render(t);
  deferred = true;
  lists.get("wt-graph-rows").render({ start: 0, end: g.rows.length });
  deferred = false;

  // New tips (a fetch, a commit) keep the old graph on screen, with no notice, until the
  // new history replaces it in one step; the scroll position stays.
  const shownRows = g.rows;
  let openHistory;
  historyGate = new Promise((resolve) => { openHistory = resolve; });
  g.visibleStart = 0;
  scrollTarget = null;
  g.configure(fixtureRoot, [remote], remote, graphCx, false);
  await Promise.resolve();
  assert.equal(g.rows, shownRows, "The old graph stays while the new history loads");
  text.length = 0;
  g.render(t);
  assert(!text.includes("Loading history…"), "A background graph refresh shows no loading notice");
  openHistory(); historyGate = null; await settle();
  assert.notEqual(g.rows, shownRows);
  assert.deepEqual(new Set(g.rows.map((r) => r.sha)), new Set([c, a]));
  assert.equal(scrollTarget, null, "A refresh at the top does not scroll");
  g.configure(fixtureRoot, refs.rows, mainRef, graphCx, true); await settle();

  const popup = new main.namespace.default();
  popup.init({}, { ...graphCx, spawn() {} });
  Object.assign(popup, { repo: { root: fixtureRoot, top: fixtureRoot }, rows: refs.rows, names, def: "main", view: "list", preview: 0, loadPreview() {} });
  popup.cursor = refs.rows.indexOf(remote);
  let opened, launched;
  popup.openNew = (_cx, fromRemote) => { opened = fromRemote; };
  popup.launch = (spec) => { launched = spec; };
  popup.open(graphCx);
  assert.equal(opened, true, "A colliding remote ref opens New from remote instead of opening the local branch");
  assert(!launched);
  let shown;
  const { showCheckout, close } = popup;
  Object.assign(popup, { showCheckout(row) { shown = row; }, close() {} });
  opened = undefined;
  popup.cursor = refs.rows.findIndex((r) => r.remote === "origin" && r.branch === "main");
  popup.open(graphCx);
  assert.equal(opened, undefined, "A remote ref that the local branch tracks does not open New from remote");
  assert.equal(shown?.path, fixtureRoot, "A remote ref that the local branch tracks opens the local checkout");
  Object.assign(popup, { showCheckout, close });
  const onlyRemote = refs.rows.find((r) => r.remote === "backup");
  popup.names = { ...names, local: new Set() };
  popup.cursor = refs.rows.indexOf(onlyRemote);
  popup.open(graphCx);
  assert.equal(launched.base, "refs/remotes/backup/feature");
  assert.equal(launched.remote, "backup", "Same-named refs on different remotes remain exact targets");
  popup.names = names;
  Object.assign(popup, { selections: { claude: {} }, agent: "claude", saveDraft() {} });
  popup.cursor = refs.rows.indexOf(remote);
  main.namespace.default.prototype.openNew.call(popup, graphCx, true);
  assert.equal(popup.base.value(), "refs/remotes/origin/feature");
  assert.equal(popup.branch.value(), "feature-2");
  popup.prompt.set_value("Work from the remote tip");
  popup.submitNew(graphCx);
  assert.equal(launched.createFromBase, true, "A New from remote form cannot silently reuse a newly colliding local worktree");
  popup.branch.set_value("feature");
  launched = null;
  popup.submitNew(graphCx);
  assert(!launched);
  assert.match(popup.message, /unused local branch/);
  popup.view = "list";
  popup.filter.set_value("origin/feature");
  assert.deepEqual(Array.from(popup.visible(), rowName), ["origin/feature"], "Search includes the remote prefix");
  popup.filter.set_value(""); popup.cursor = 0;
  let openedOnClick = 0;
  popup.open = () => openedOnClick++;
  popup.listView(t, popup.ui(t));
  const click = lists.get("wt-rows").on_item_click[0];
  click(rowKey(refs.rows[0]), graphCx); click(rowKey(refs.rows[0]), graphCx);
  assert.equal(openedOnClick, 0, "Repeated single clicks only select");
  popup.graph.handle.focus(); popup.tabKey(1, graphCx);
  assert(popup.handle.is_focused(), "Tab wraps from graph to list when details are closed");
  popup.graph.details = { sha: m }; popup.graph.handle.focus(); popup.tabKey(1, graphCx);
  assert(popup.graph.detailsHandle.is_focused(), "Tab reaches open commit details");
  popup.graph.detailsHandle.focus(); popup.tabKey(-1, graphCx);
  assert(popup.graph.handle.is_focused());
  popup.graph.details = { sha: m, parents: [], message: "" };
  const paneKeys = [], press = (key) => popup.key({ key_char: key.length === 1 ? key : undefined, modifiers: {}, keystroke: key }, graphCx);
  const listMethods = { openNew: "n", pullCurrent: "p", pushCurrent: "P", openCommit: "c", fetchAll: "f", startFilter: "/", close: "q" };
  popup.openAction = (view) => paneKeys.push(popup.removeBranch && view === "remove" ? "X" : { merge: "m", adopt: "a", remove: "x" }[view]);
  for (const [method, key] of Object.entries(listMethods)) popup[method] = () => paneKeys.push(key);
  const everyKey = [...Object.values(listMethods), "m", "a", "x", "X"];
  const wasLoading = popup.graph.loading;
  popup.graph.loading = true; // c commits while history loads, too
  for (const focusPane of [() => popup.handle.focus(), () => popup.graph.handle.focus(), () => popup.graph.detailsHandle.focus(), () => { popup.preview = 1; popup.previewHandle.focus(); }]) {
    focusPane();
    paneKeys.length = 0;
    everyKey.forEach(press);
    assert.deepEqual(paneKeys, everyKey, "List commands work from every pane");
  }
  const listCursor = popup.cursor, opensBefore = openedOnClick;
  popup.preview = 0;
  popup.graph.detailsHandle.focus();
  ["enter", "j", "G"].forEach(press);
  assert.equal(openedOnClick, opensBefore, "Enter in a pane does not open the selected checkout");
  assert.equal(popup.cursor, listCursor, "A pane's navigation does not move the list");
  popup.graph.loading = wasLoading;
  for (const method of ["openAction", ...Object.keys(listMethods)]) delete popup[method];
  popup.graph.details = { sha: m };
  popup.graph.detailsHandle.focus();
  popup.graph.catalogKey = "changed";
  popup.graph.configure(popup.graph.repo, popup.graph.refs, popup.graph.selected, graphCx);
  assert(!popup.graph.details && popup.graph.handle.is_focused(), "Details closed by a refresh give the keyboard back to the graph");
  popup.rows[0].pr = 123;
  popup.setRows("main", popup.rows.map((r) => ({ ...r, pr: 0 })));
  assert.equal(popup.rows[0].pr, 123, "Local-only polling keeps forge metadata already loaded");
  g.inspect(m, graphCx); await settle();
  g.detailsHandle.focus();
  let detailAt;
  g.detailsScroll = { scroll_to_item(index) { detailAt = index; } };
  g.key("end", graphCx);
  assert.equal(detailAt, g.detailLines().length - 1, "Commit details can be scrolled with the keyboard");
  testPanes = [{ pane: "busy-pane", tab: "busy-tab", cwd: fixtureRoot }];
  testSpaces = [{ id: "busy-space", tabs: [{ id: "busy-tab" }] }]; testAgents = [{ pane: "busy-pane", status: "working", app: "opencode" }];
  const attached = data.namespace.attach(refs.rows.map((r) => ({ ...r, spaces: [] })));
  assert(attached.find((r) => r.path === fixtureRoot).busy, "Hiding agent badges does not remove busy-agent safety checks");
  testAgents = [];

  let longTip = m;
  for (let i = 0; i < 310; i++) longTip = fixtureGit("commit-tree", tree, "-p", longTip, "-m", `history ${i}`);
  const longRefs = [{ branch: "long", sha: longTip }, { branch: "old", sha: a }];
  const autoPoll = polling.length;
  const automatic = new graph.namespace.Graph(graphCx, () => {});
  automatic.configure(fixtureRoot, [longRefs[0]], longRefs[0], graphCx, true);
  await settle();
  assert.equal(automatic.rows.length, history.namespace.PAGE);
  automatic.render(t);
  lists.get("wt-graph-rows").render({ start: 0, end: 20 });
  polling[autoPoll](graphCx); await settle();
  assert.equal(automatic.rows.length, history.namespace.PAGE, "Do not load older history before scrolling near the bottom");
  lists.get("wt-graph-rows").render({ start: history.namespace.PAGE - 10, end: history.namespace.PAGE });
  polling[autoPoll](graphCx); await settle();
  assert(automatic.rows.length > history.namespace.PAGE, "Scrolling to the bottom loads the next page without a button");
  g.configure(fixtureRoot, longRefs, longRefs[1], graphCx, true);
  await settle();
  assert(g.rows.length > history.namespace.PAGE, "Selecting an old tip automatically loads beyond the first page");
  assert.equal(g.rows[scrollTarget[0]].sha, a);
  let release;
  historyGate = new Promise((resolve) => { release = resolve; });
  g.configure(fixtureRoot, [longRefs[0]], longRefs[0], graphCx, true);
  g.cancel(graphCx);
  release(); await settle(); historyGate = null;
  assert.equal(g.rows.length, 0, "Cancelled responses cannot replace the graph");
  assert(!g.loading);
  g.reveal(graphCx); await settle();
  assert(g.rows.length > 0, "Reveal can resume after cancellation");
  g.configure(fixtureRoot, [], null, graphCx, true); await settle();
  assert.equal(g.rows.length, 0); assert(!g.more); assert(!g.loading);
  assert.equal(g.refs.length, 0, "A no-match search empties both graph roots and labels");
  const fetchPopup = new main.namespace.default();
  fetchPopup.repo = { root };
  fetchPopup.reload = async () => {};
  const fetchRuns = () => hcCalls.filter((args) => args[0] === "run" && args.includes("task.kind=worktree-fetch"));
  const beforeFetch = fetchRuns().length;
  fetchPopup.fetchAll(graphCx); fetchPopup.fetchAll(graphCx); await settle();
  assert.equal(fetchRuns().length, beforeFetch + 1, "Ignore repeated Fetch presses while one fetch runs");
  const fetchRun = fetchRuns().at(-1);
  assert.deepEqual(Array.from(fetchRun.slice(fetchRun.indexOf("--") + 1)), [...realJob.namespace.NO_PROMPTS, "git", "fetch", "--all", "--prune"], "A hidden task never waits for an editor or a password");
  assert(fetchPopup.ok && /Fetched/.test(fetchPopup.message));
  gitCalls.length = 0;
  g.configure(fixtureRoot, refs.rows, mainRef, graphCx, true, "server"); await settle();
  g.inspect(m, graphCx); await settle();
  await data.namespace.loadPreview(fixtureRoot, "main", refs.rows.find((r) => r.branch === "feature" && !r.remote), 1, "server");
  await data.namespace.loadPreview(fixtureRoot, "main", mainRef, 2, "server");
  await data.namespace.lastFetch(fixtureRoot, "server");
  assert(gitCalls.length && gitCalls.every((c) => c.on === "server"), "History, commit details, both previews and fetch time stay on the target machine");
  assert.equal(g.details.message, "merge topic");
  await assert.rejects(history.namespace.commitDetails(fixtureRoot, "not-a-sha"), /Invalid commit ID/);
  console.log("Graph: real Git refs, merges, first-parent lanes, pagination, detached and shallow history, details, filtering, reverse selection, cancellation, keyboard focus, clean badges, and busy protection passed.");
} finally {
  await rm(fixtureRoot, { recursive: true, force: true });
  fixtureRoot = null;
}

fixtureRoot = await mkdtemp("/tmp/opencode/herdr-pull-");
try {
  const at = (cwd) => (...args) => {
    const r = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const fg = at(fixtureRoot);
  const commit = async (name) => { await writeFile(`${fixtureRoot}/${name}.txt`, `${name}\n`); fg("add", "."); fg("commit", "-m", name); return fg("rev-parse", "HEAD"); };
  fg("init", "--initial-branch=main");
  const old = await commit("root");
  fg("checkout", "-b", "base"); await commit("base-work");
  fg("checkout", "-b", "child"); await commit("child-work");
  fg("checkout", "main"); await commit("main-work");
  fg("config", "branch.child.gh-merge-base", "base");
  fg("branch", "ghost", old);
  fg("update-ref", "refs/remotes/origin/far", fg("rev-parse", "base"));
  fg("config", "branch.ghost.gh-merge-base", "far");
  const row = (branch, extra = {}) => ({ branch, remote: "", path: "", sha: fg("rev-parse", branch), ...extra });
  const d = data.namespace;

  assert.deepEqual({ ...await d.diffBase(fixtureRoot, "main", row("child")) }, { ref: "refs/heads/base", name: "base" }, "Diff compares a branch with its recorded base");
  assert.deepEqual({ ...await d.diffBase(fixtureRoot, "main", row("ghost")) }, { ref: "refs/remotes/origin/far", name: "far" }, "A base only on a remote uses the remote ref");
  assert.deepEqual({ ...await d.diffBase(fixtureRoot, "main", row("base")) }, { ref: "main", name: "main" }, "Without a recorded base, Diff uses the default branch");
  const plain = (v) => JSON.parse(JSON.stringify(v));
  const childDiff = await d.loadPreview(fixtureRoot, "main", row("child"), 1);
  assert.equal(childDiff.base, "base");
  assert.deepEqual(plain(childDiff.files.map((f) => [f.status, f.path, f.add, f.del])), [["A", "child-work.txt", 1, 0]], "The diff holds only the branch's own commits");
  assert.equal(childDiff.files[0].left, "", "An added file has no left blob");
  assert.equal((await d.loadPreview(fixtureRoot, "main", row("main"), 1)).files.length, 0, "The default branch has no diff with itself");
  assert.equal(childDiff.defaultBase, "base", "Diff reports its own base as a choice");
  const picked = await d.loadPreview(fixtureRoot, "main", row("child"), 1, null, "main");
  assert.deepEqual(plain([picked.base, picked.defaultBase, picked.files.map((f) => f.path).sort()]), ["main", "base", ["base-work.txt", "child-work.txt"]], "A picked base replaces the recorded one");
  const remotePick = await d.loadPreview(fixtureRoot, "main", row("child"), 1, null, "refs/remotes/origin/far");
  assert.deepEqual(plain([remotePick.base, remotePick.files.map((f) => f.path)]), ["origin/far", ["child-work.txt"]], "A remote ref can be the base");
  const self = await d.loadPreview(fixtureRoot, "main", row("child"), 1, null, "child");
  assert.deepEqual(plain([self.base, self.files]), ["child", []], "A branch picked as its own base has no diff");

  // A branch without a worktree fast-forwards from its upstream; one without upstream is refused.
  fg("branch", "lag", old);
  fg("config", "branch.lag.remote", "."); fg("config", "branch.lag.merge", "refs/heads/main");
  assert((await d.pull(fixtureRoot, row("lag"))).ok);
  assert.equal(fg("rev-parse", "lag"), fg("rev-parse", "main"), "Pull fast-forwards a branch without a worktree");
  const none = await d.pull(fixtureRoot, row("base"));
  assert(!none.ok && /no upstream/.test(none.err));
  // A worktree runs `git pull` in its own folder.
  const wtPath = `${fixtureRoot}/.wt-lag2`;
  fg("worktree", "add", "-b", "lag2", wtPath, old);
  at(wtPath)("config", "branch.lag2.remote", "."); at(wtPath)("config", "branch.lag2.merge", "refs/heads/main");
  const pulled = await d.pull(fixtureRoot, row("lag2", { path: wtPath }));
  assert(pulled.ok, pulled.err);
  assert.equal(fg("rev-parse", "lag2"), fg("rev-parse", "main"), "Pull updates a worktree's branch");
  assert(gitCalls.some((c) => c.cwd === wtPath && c.args[0] === "pull"));
  // Without upstream, pull uses the branch of the same name on the push remote, then tracks it.
  const bare = `${fixtureRoot}.remote.git`;
  spawnSync("git", ["init", "--bare", bare], { encoding: "utf8", env: gitEnv });
  fg("remote", "add", "origin", bare);
  fg("push", "origin", "main:refs/heads/shared", "main:refs/heads/loose");
  fg("fetch", "origin");
  const wtShared = `${fixtureRoot}/.wt-shared`;
  fg("worktree", "add", "-b", "shared", wtShared, old);
  fg("config", "branch.shared.pushRemote", "origin");
  const sharedPull = await d.pull(fixtureRoot, row("shared", { path: wtShared }));
  assert(sharedPull.ok, sharedPull.err);
  assert.equal(fg("rev-parse", "shared"), fg("rev-parse", "main"), "A worktree without upstream pulls its branch from the push remote");
  assert.equal(fg("rev-parse", "--abbrev-ref", "shared@{upstream}"), "origin/shared", "The pulled branch becomes the upstream");
  fg("branch", "loose", old);
  assert((await d.pull(fixtureRoot, row("loose"))).ok);
  assert.equal(fg("rev-parse", "loose"), fg("rev-parse", "main"), "A branch without worktree or upstream fast-forwards from origin");
  // A worktree whose branch is on no remote is refused before `git pull` runs.
  const wtNone = `${fixtureRoot}/.wt-none`;
  fg("worktree", "add", "-b", "none", wtNone, old);
  const callsBefore = gitCalls.length;
  const noneWt = await d.pull(fixtureRoot, row("none", { path: wtNone }));
  assert(!noneWt.ok && /no upstream/.test(noneWt.err), noneWt.err);
  assert(gitCalls.slice(callsBefore).every((c) => c.args[0] !== "pull"));

  // Keys: H and L change the preview, p pulls, Tab keeps moving the focus.
  const tasks = [];
  const cx = {
    notify() {}, bind_keys() {},
    focus_handle() { const h = { focus() {}, is_focused() { return false; } }; return h; },
    timer: { every() {}, after() { return { cancel() {} }; } },
    spawn(fn) { const t = Promise.resolve().then(() => fn(cx)); tasks.push(t); return t; },
  };
  const popup = new main.namespace.default();
  popup.init({}, { ...cx, spawn() {} });
  let reloads = 0;
  Object.assign(popup, { repo: { root: fixtureRoot, top: fixtureRoot }, rows: [row("child"), row("main", { remote: "origin" })], def: "main", view: "list", preview: 0, loadPreview() {}, reload: async () => { reloads++; } });
  popup.listKey("L", cx); assert.equal(popup.preview, 1);
  popup.listKey("L", cx); popup.listKey("L", cx); assert.equal(popup.preview, 0, "L wraps from Changes to Graph");
  popup.listKey("H", cx); assert.equal(popup.preview, 2, "H wraps from Graph to Changes");
  const before = gitCalls.length;
  popup.listKey("p", cx);
  assert.equal(popup.busy, "Pulling child…");
  while (tasks.length) await Promise.all(tasks.splice(0));
  assert(!popup.busy && !popup.ok && /no upstream/.test(popup.message), "A failed pull shows Git's reason");
  assert.equal(reloads, 1);
  assert(gitCalls.slice(before).every((c) => c.args[0] !== "fetch" && c.args[0] !== "pull"));
  popup.cursor = 1;
  popup.listKey("p", cx);
  assert(!popup.busy && /only on origin/.test(popup.message), "A remote-only row is not pulled");
  // Diff and Changes: closed files with CodeDiff's side-by-side rows.
  {
    const rows = d.diffRows(["a", "b", "c", "d", "e", "f", "g", "h", "x y", "j"], ["a", "b", "c", "d", "e", "f", "g", "h", "x z", "new", "j"], [{
      original: { start_line: 9, end_line: 10 }, modified: { start_line: 9, end_line: 11 },
      inner_changes: [{ original: { start_line: 9, start_col: 3, end_line: 9, end_col: 4 }, modified: { start_line: 9, start_col: 3, end_line: 10, end_col: 4 } }],
    }], 3);
    assert.deepEqual(plain(rows[0]), { gap: 5 }, "Unchanged lines before the first change fold into a gap");
    assert.deepEqual(plain(rows.slice(1, 4).map((r) => [r.left.n, r.right.n, r.change])), [[6, 6, false], [7, 7, false], [8, 8, false]], "Three context lines before a change");
    assert.deepEqual(plain(rows[4].left.parts), [["x ", false], ["y", true]]);
    assert.deepEqual(plain(rows[4].right.parts), [["x ", false], ["z", true]], "Changed characters are marked");
    assert.equal(rows[5].left, null, "An added line has a filler on the left");
    assert.deepEqual(plain(rows[5].right.parts), [["new", true]]);
    assert.deepEqual(plain([rows[6].left.n, rows[6].right.n, rows.length]), [10, 11, 7], "Context after the last change, without a gap");
    assert.deepEqual(plain(d.lineParts("\tab\r", [[1, 2]])), [["    ", false], ["a", true], ["b", false]], "Tabs widen after the marks; CR goes");
    assert.deepEqual(plain(d.diffRows(["a"], ["a"], [])), [], "A file without changes has no rows");

    fg("checkout", "child");
    await writeFile(`${fixtureRoot}/child-work.txt`, "child work\nmore\n");
    await writeFile(`${fixtureRoot}/fresh.txt`, "fresh\n");
    fg("mv", "base-work.txt", "moved.txt");
    const changes = await d.loadPreview(fixtureRoot, "main", row("child", { path: fixtureRoot }), 2);
    assert.deepEqual(plain(changes.files.filter((f) => !f.path.startsWith(".wt-")).map((f) => [f.status, f.old, f.path]).sort()), [["A", "fresh.txt", "fresh.txt"], ["M", "child-work.txt", "child-work.txt"], ["R", "base-work.txt", "moved.txt"]], "Changes lists untracked files and renames");
    assert.equal(fg("status", "--porcelain", "--", "fresh.txt"), "?? fresh.txt", "Changes leaves the index alone");
    const modified = changes.files.find((f) => f.path === "child-work.txt");
    const codediff = spawnSync("nvim", ["-u", "NONE", "-i", "NONE", "--headless", "+lua vim.cmd.packadd('codediff.nvim') require('codediff.core.diff')", "+qa!"], { encoding: "utf8" });
    if (codediff.status === 0 && !codediff.stderr) {
      const diff = await d.loadFileDiff(fixtureRoot, modified);
      assert(!diff.err, diff.err);
      assert.deepEqual(plain(diff.rows.map((r) => [r.left?.parts, r.right?.parts])), [
        [[["child", false], ["-", true], ["work", false]], [["child", false], [" ", true], ["work", false]]],
        [null, [["more", true]]],
      ], "CodeDiff compares the blobs");
      const added = await d.loadFileDiff(fixtureRoot, changes.files.find((f) => f.path === "fresh.txt"));
      assert.deepEqual(plain(added.rows.map((r) => [r.left, r.right.n])), [[null, 1]], "An added file has only right lines");
    } else console.log("CodeDiff: codediff.nvim is not installed; its diff was not checked.");
    const broken = await d.loadFileDiff(fixtureRoot, { left: "f".repeat(40), right: modified.right });
    assert(broken.err, "A failed CodeDiff gives an error");
    fg("reset", "--hard"); fg("clean", "-fd");

    // The files are closed; a click or Enter opens one, and j/k move between them.
    const popup = new main.namespace.default();
    const cx = {
      notify() {}, bind_keys() {}, spawn(fn) { fn(cx); },
      focus_handle() { return { focus() {}, is_focused() { return false; } }; },
      timer: { every() {}, after() { return { cancel() {} }; } },
    };
    popup.init({}, { ...cx, spawn() {} });
    const r = row("child", { path: fixtureRoot });
    Object.assign(popup, { repo: { root: fixtureRoot, top: fixtureRoot, machine: null }, rows: [r], def: "main", view: "list", preview: 2 });
    const key = popup.previewKey(r);
    popup.previews[key] = { base: "", cwd: fixtureRoot, files: [{ status: "M", old: "a", path: "a", left: "1", right: "2", add: 1, del: 1 }, { status: "A", old: "b", path: "b", left: "", right: "3", add: null, del: null }] };
    popup.fileDiffs[JSON.stringify([null, fixtureRoot, "1", "2"])] = { rows: [{ gap: 2 }] };
    const kinds = () => popup.previewItems(popup.previewFiles()).map((it) => it.kind);
    assert.deepEqual(plain(kinds()), ["summary", "file", "file"], "Every file starts closed");
    popup.toggleFile(0, cx);
    assert.deepEqual(plain(kinds()), ["summary", "file", "row", "file"], "An open file shows its CodeDiff rows");
    popup.previewHandle.is_focused = () => true;
    popup.key({ key_char: "j", modifiers: {}, keystroke: "j" }, cx);
    popup.key({ key_char: " ", modifiers: {}, keystroke: "space" }, cx);
    assert.equal(popup.fileCursor, 1);
    assert.deepEqual(plain(popup.previewItems(popup.previewFiles()).at(-1).text), "Binary file.", "Space opens the file under the cursor");
    popup.toggleFile(0, cx);
    assert.deepEqual(plain(kinds()), ["summary", "file", "row", "file"], "Opening a file closes the open one");
    popup.toggleFile(0, cx);
    assert.deepEqual(plain(kinds()), ["summary", "file", "file"], "A second toggle closes the file");
    const fileKey = JSON.stringify([null, fixtureRoot, "1", "2"]);
    popup.fileDiffs[fileKey] = { right: ["a y", "b"], rows: plain(d.diffRows(["a x"], ["a y", "b"], [{ original: { start_line: 1, end_line: 2 }, modified: { start_line: 1, end_line: 3 }, inner_changes: [] }])) };
    const t = Object.fromEntries(["background", "accent", "border", "selected", "hover", "foreground", "muted", "dim", "raised", "blocked", "input", "ansi1", "ansi2", "ansi3", "ansi4"].map((k) => [k, "#abcdef"]));
    popup.listView(t, popup.ui(t));
    const preview = lists.get("wt-preview");
    assert.equal(preview.count, 3, "Closed files: a summary and two headers in the virtual list");
    deferred = true;
    preview.render({ start: 0, end: preview.count });
    deferred = false;
    preview.on_item_click[0]("file:0", cx);
    assert.deepEqual(plain(kinds()), ["summary", "file", "row", "row", "file"], "A click on a header opens the file");
    lists.delete("wt-preview");
    popup.listView(t, popup.ui(t));
    assert(!lists.has("wt-preview"), "An open file draws plain rows, which take the mouse");

    // Review comments: a drag over the "+" gutter takes lines, the editor opens below the last.
    const lineRows = () => popup.previewItems(popup.previewFiles()).filter((it) => it.kind === "row");
    popup.startDrag(lineRows()[0], 1, { modifiers: {} }, cx);
    popup.dragTo(2, cx);
    assert.deepEqual(plain(lineRows().map((it) => it.picked)), [true, true], "The dragged lines show as picked");
    popup.endDrag(null, cx);
    assert.deepEqual(plain({ start: popup.composer.start, end: popup.composer.end, lines: popup.composer.lines }), { start: 1, end: 2, lines: ["a y", "b"] });
    assert.deepEqual(plain(kinds()), ["summary", "file", "row", "row", "composer", "file"], "The editor is below the last line");
    popup.listView(t, popup.ui(t));
    popup.commentBox.set_value("Rename y.\n");
    popup.suggest();
    assert.equal(popup.commentBox.value(), "Rename y.\n```suggestion\na y\nb\n```\n", "Suggest adds the lines as a suggestion block");
    popup.saveComment(cx);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(popup.composer, null);
    assert.deepEqual(plain(kinds()), ["summary", "file", "row", "row", "comment", "file"], "The comment shows below its last line");
    assert.equal(popup.previewItems(popup.previewFiles())[1].count, 1, "The file's header counts its comments");
    popup.listView(t, popup.ui(t));
    assert.equal(JSON.parse(commentFile).comments.length, 1, "The comment is kept in data/git-comments.json");
    const reopened = new main.namespace.default();
    reopened.init({}, { ...cx, spawn() {} });
    await reopened.comments.ready;
    assert.equal(reopened.comments.list[0]?.body, "Rename y.\n```suggestion\na y\nb\n```", "A popup opened again reads it back");

    // The code moves: the comment follows its lines. They change: it is outdated, first in the file.
    const { anchor, reviewPrompt } = comments.namespace;
    const saved = popup.comments.list[0];
    assert.equal(anchor(saved, ["new", "a y", "b"]), 2, "Lines that moved down are found");
    assert.equal(anchor(saved, ["a z", "b"]), null, "Changed lines make the comment outdated");
    popup.fileDiffs[fileKey] = { ...popup.fileDiffs[fileKey], right: ["a z", "b"] };
    const outdated = popup.previewItems(popup.previewFiles()).find((it) => it.kind === "comment");
    assert.equal(outdated.where, "outdated");
    assert.deepEqual(plain(kinds()), ["summary", "file", "comment", "row", "row", "file"], "An outdated comment comes before the rows");
    popup.fileDiffs[fileKey] = { ...popup.fileDiffs[fileKey], right: ["a y", "b"] };

    // The prompt: each comment's place, its lines, its text, and the suggestion in plain words.
    const prompt = reviewPrompt("child", [saved]);
    assert.match(prompt, /^Please address these review comments on child\./);
    assert(prompt.includes("1. a:1-2\n```\na y\nb\n```\nRename y.\nSuggested change: replace lines 1-2 with:\n```\na y\nb\n```"), prompt);
    assert(reviewPrompt("x", [{ ...saved, lines: ["```js"], start: 3, end: 3, body: "No." }]).includes("1. a:3\n````\n```js\n````\nNo."), "A fence is longer than the code's backticks");

    // S pastes them into the focused terminal and deletes them; the clipboard goes through clip.sh.
    let clip = null;
    const sendCx = { ...cx, write_to_clipboard(text) { clip = text; } };
    sendCx.spawn = (fn) => fn(sendCx);
    calls = [];
    execCalls.length = 0;
    closedOverlays.length = 0;
    testProps = { overlay: "git-popup" };
    popup.previewHandle.is_focused = () => false;
    popup.handle.is_focused = () => true;
    popup.key({ key_char: "S", modifiers: {}, keystroke: "shift-s" }, sendCx);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(clip, prompt, "The prompt is on the clipboard");
    assert.deepEqual(plain(calls.map((c) => c.command)), ["terminal.paste"], "It is pasted, without Enter");
    assert.deepEqual(plain(execCalls.map((c) => [c.command, c.args.slice(-2)])), [
      ["sh", ["save", "/config/herdr-app/cache/git-clip"]], ["setsid", ["restore", "/config/herdr-app/cache/git-clip"]]], "The clipboard is saved before, and restored after");
    assert.deepEqual(clipWrites.at(-1), ["/config/herdr-app/cache/git-clip/text", prompt]);
    assert.equal(JSON.parse(commentFile).comments.length, 0, "Pasted comments are deleted");
    assert.deepEqual(closedOverlays, ["git-popup"], "The popup closes");
    popup.key({ key_char: "S", modifiers: {}, keystroke: "shift-s" }, sendCx);
    assert.match(popup.message, /No review comments/);
    popup.handle.is_focused = () => false;
    popup.message = "";

    // Diff's dropdown shows the default base; a pick loads another list; the default clears the pick.
    popup.preview = 1;
    popup.names = { local: new Set(["main", "child"]), remote: new Set(), names: ["child", "main", "refs/remotes/origin/far"] };
    popup.diffDefaults[d.rowKey(r)] = "main";
    const loaded = [];
    popup.loadFiles = (row, mode) => loaded.push(popup.previewKey(row, mode));
    const defaultKey = popup.previewKey(r, 1);
    assert.equal(popup.choiceValue("diffbase"), "main", "The dropdown starts on the default base");
    text.length = 0;
    popup.listView(t, popup.ui(t));
    assert(text.includes("Compare with") && text.includes("main"), "The Diff tab shows the base dropdown");
    popup.showChoice("diffbase", true, cx);
    assert.equal(popup.dropdown, "diffbase");
    assert.deepEqual(plain(popup.choiceOptions("diffbase").map((o) => o.label)), ["child", "main", "origin/far"], "Every branch is a choice");
    popup.pickChoice("diffbase", "refs/remotes/origin/far", cx);
    assert.equal(popup.dropdown, null);
    assert.equal(popup.choiceValue("diffbase"), "refs/remotes/origin/far");
    assert.notEqual(loaded.at(-1), defaultKey, "A picked base has its own list");
    popup.pickChoice("diffbase", "main", cx);
    assert.equal(popup.diffBases[d.rowKey(r)], undefined, "The default base clears the pick");
    assert.equal(loaded.at(-1), defaultKey);
  }

  console.log("Pull and diff base: recorded, remote, default and picked bases, the base dropdown, collapsible CodeDiff files, fast-forward and worktree pulls, refusals, and H/L/p keys passed.");
} finally {
  await rm(fixtureRoot, { recursive: true, force: true });
  await rm(`${fixtureRoot}.remote.git`, { recursive: true, force: true });
  fixtureRoot = null;
}

fixtureRoot = await mkdtemp("/tmp/opencode/herdr-push-");
const savedPath = gitEnv.PATH;
try {
  const at = (cwd) => (...args) => {
    const r = spawnSync("git", args, { cwd, encoding: "utf8", env: gitEnv });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout.trim();
  };
  const remote = `${fixtureRoot}/remote.git`, work = `${fixtureRoot}/work`, other = `${fixtureRoot}/other`;
  spawnSync("git", ["init", "--bare", "--initial-branch=main", remote], { env: gitEnv });
  spawnSync("git", ["init", "--initial-branch=main", work], { env: gitEnv });
  const fg = at(work);
  fg("remote", "add", "origin", remote);
  await writeFile(`${work}/a.txt`, "a\n"); fg("add", "."); fg("commit", "-m", "a");
  const d = data.namespace;
  const row = (branch, extra = {}) => ({ branch, remote: "", path: work, sha: fg("rev-parse", branch), ...extra });

  // Without an upstream, push goes to origin and sets it.
  const first = await d.push(work, row("main"));
  assert(first.ok, first.err);
  assert.equal(fg("config", "--get", "branch.main.remote"), "origin", "Push sets origin as the upstream");
  assert.equal(at(remote)("rev-parse", "main"), fg("rev-parse", "main"));

  // Another clone moves the remote ahead: a plain push is rejected, a push with lease after a fetch wins.
  spawnSync("git", ["clone", remote, other], { env: gitEnv });
  await writeFile(`${other}/b.txt`, "b\n"); at(other)("add", "."); at(other)("commit", "-m", "b"); at(other)("push");
  fg("fetch");
  fg("commit", "--amend", "-m", "a2");
  const rejected = await d.push(work, row("main"));
  assert(!rejected.ok && rejected.rejected, "A non-fast-forward push is a rejection");
  const forced = await d.push(work, row("main"), null, true);
  assert(forced.ok, forced.err);
  assert.equal(at(remote)("rev-parse", "main"), fg("rev-parse", "main"), "Force push with lease replaces the remote commits");
  // An auth or network error is not a rejection.
  fg("remote", "set-url", "origin", `${fixtureRoot}/missing.git`);
  const broken = await d.push(work, row("main"));
  assert(!broken.ok && !broken.rejected, "Other failures do not offer a force push");
  fg("remote", "set-url", "origin", remote);

  // The diff holds tracked and untracked changes; the real index does not change.
  await writeFile(`${work}/a.txt`, "a changed\n");
  await writeFile(`${work}/new.txt`, "new\n");
  const diff = await d.commitDiff(work);
  assert(diff.ok, diff.err);
  assert(diff.out.includes("a changed") && diff.out.includes("new.txt"), "The AI diff has every change");
  assert.equal(fg("diff", "--cached", "--name-only"), "", "The AI diff does not stage");

  // textgen gets the commit prompt on stdin; the code fence is removed.
  const bin = `${fixtureRoot}/bin`;
  spawnSync("mkdir", [bin]);
  await writeFile(`${bin}/textgen`, `#!/bin/sh\ncat > "${fixtureRoot}/prompt.txt"\nprintf '\`\`\`\\nfeat(a): change a\\n\\nAdd new.\\n\`\`\`\\n'\n`, { mode: 0o755 });
  gitEnv.PATH = `${bin}:${savedPath}`;
  const gen = await d.generateCommit(work);
  assert(gen.ok, gen.err);
  assert.equal(gen.message, "feat(a): change a\n\nAdd new.");
  const sent = await readFile(`${fixtureRoot}/prompt.txt`, "utf8");
  assert(sent.startsWith(d.COMMIT_PROMPT) && sent.includes("<diff>") && sent.includes("new.txt"), "textgen reads the prompt and the diff");

  // Keys: c opens Commit, Ctrl+G fills it, Ctrl+Enter commits all; P after a rejection asks for force.
  const tasks = [];
  const cx = {
    notify() {}, bind_keys() {},
    focus_handle() { return { focus() {}, is_focused() { return false; } }; },
    timer: { every() {}, after() { return { cancel() {} }; } },
    spawn(fn) { const t = Promise.resolve().then(() => fn(cx)); tasks.push(t); return t; },
  };
  const settle = async () => { while (tasks.length) await Promise.all(tasks.splice(0)); };
  const popup = new main.namespace.default();
  popup.init({}, { ...cx, spawn() {} });
  Object.assign(popup, { repo: { root: work, top: work }, rows: [row("main"), row("main", { remote: "origin", path: "" })], def: "main", view: "list", preview: 0, loadPreview() {}, reload: async () => {} });
  popup.listKey("c", cx);
  assert.equal(popup.view, "commit");
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(popup.previewFiles().p.files.map((f) => [f.status, f.path]))), [["M", "a.txt"], ["A", "new.txt"]], "Commit lists the changes that it commits");
  popup.render();
  assert.equal(lists.get("wt-preview").count, 3, "The Commit view shows the Changes list: a summary and two closed files");
  assert(!text.some((l) => /git add -A/.test(l)), "No card about git add");
  popup.previewHandle.is_focused = () => true;
  popup.key({ key_char: "j", modifiers: {}, keystroke: "j" }, cx);
  popup.key({ key_char: "p", modifiers: {}, keystroke: "p" }, cx);
  assert.equal(popup.fileCursor, 1, "j moves between the files of the commit");
  assert.equal(popup.busy, undefined, "List keys do nothing in the Commit view");
  popup.tabKey(1, cx);
  popup.previewHandle.is_focused = () => false;
  actions.get("wt_launch")({}, cx);
  assert(/empty/.test(popup.message), "An empty message is refused");
  actions.get("wt_generate")({}, cx);
  assert(popup.generating);
  await settle();
  assert.equal(popup.commitMsg.value(), "feat(a): change a\n\nAdd new.");
  actions.get("wt_launch")({}, cx);
  await settle();
  assert.equal(popup.view, "list");
  assert(popup.ok && /Committed main: feat\(a\): change a/.test(popup.message));
  assert.equal(fg("status", "--porcelain"), "", "Commit takes every change");
  assert.equal(fg("log", "-1", "--format=%B").trim(), "feat(a): change a\n\nAdd new.");
  assert(hcCalls.some((args) => args[0] === "run" && args.includes("task.kind=worktree-commit")), "Commit runs as a task that outlives the window");

  at(other)("pull", "--rebase"); await writeFile(`${other}/c.txt`, "c\n"); at(other)("add", "."); at(other)("commit", "-m", "c"); at(other)("push");
  fg("fetch");
  popup.listKey("P", cx);
  assert.equal(popup.busy, "Pushing main…");
  await settle();
  assert.equal(popup.view, "push", "A rejected push asks for a force push");
  assert(popup.out.some((l) => /rejected/.test(l)));
  popup.handle = { focus() {}, is_focused() { return true; } };
  popup.key({ key_char: "y", modifiers: {}, keystroke: "y" }, cx);
  await settle();
  assert.equal(popup.view, "list");
  assert(popup.ok && /Pushed main/.test(popup.message), popup.message);
  assert(hcCalls.some((args) => args[0] === "run" && args.includes("task.title=Force push · main")), "Push runs as a task that outlives the window");
  assert.equal(at(remote)("rev-parse", "main"), fg("rev-parse", "main"));
  popup.key({ key_char: "?", modifiers: { shift: true }, keystroke: "shift-/" }, cx);
  assert(popup.help, "? shows the key list");
  popup.key({ key_char: "p", modifiers: {}, keystroke: "p" }, cx);
  assert(popup.help && !popup.busy, "List keys do nothing while the key list shows");
  popup.escape(cx);
  assert(!popup.help && popup.view === "list", "Esc closes only the key list");
  popup.cursor = 1;
  popup.listKey("P", cx);
  assert(/only on origin/.test(popup.message), "A remote-only row is not pushed");
  popup.listKey("c", cx);
  assert.equal(popup.view, "commit");
  popup.submitCommit(cx);
  assert.equal(popup.busy, null, "A remote-only row cannot be committed");
  console.log("Push and commit: upstream setup, rejection and force with lease, AI diff and textgen prompt, commit of all changes, and c/P keys passed.");
} finally {
  gitEnv.PATH = savedPath;
  await rm(fixtureRoot, { recursive: true, force: true });
  fixtureRoot = null;
}

{
  calls = []; jobs = []; hcCalls.length = 0;
  delete testShared["tasks.records"];
  let closed = 0;
  const removing = new main.namespace.default();
  Object.assign(removing, {
    repo: { root: "/repo", top: "/wt", machine: null }, handle, view: "remove", removeBranch: true,
    rows: [{ branch: "main", path: "/repo", main: true, spaces: ["main-space"] }],
    sel: { branch: "topic", path: "/wt", spaces: ["wt-space"] }, close() { closed++; }, reload() {},
  });
  removing.setMessage("", false);
  const removeTasks = [];
  const removeCx = { notify() {}, spawn(fn) { removeTasks.push(fn(removeCx)); } };
  removing.confirm(removeCx);
  await Promise.all(removeTasks.splice(0));
  assert.equal(closed, 0, "The popup stays open once the removal is queued");
  assert.equal(removing.view, "list", "The popup goes back to the list once the removal is queued");
  assert.equal(watched.at(-1), "t99", "The list follows the queued removal");
  watched.length = 0;
  assert.match(removing.message, /Removed topic/, "The list says when the removal ends");
  const run = hcCalls.at(-1);
  assert(run.includes("--outlive-parent") && run.includes("task.kind=worktree-remove") && run.includes("task.state=running") && run.includes("task.quiet=1"));
  assert(!removing.message.includes("background"), "Status texts do not say where the task runs");
  assert.deepEqual(Array.from(run.slice(run.indexOf("--") + 4)), ["wt", "-C", "/repo", "remove", "topic", "--yes", "--foreground", "--force-delete"]);
  assert(!calls.some((c) => c.command === "space.close"), "Spaces stay open until wt succeeds");
  const record = testShared["tasks.records"].t99;
  assert.deepEqual(JSON.parse(JSON.stringify(record.onSuccess)), [{ name: "space.select", args: { id: "main-space" } }, { name: "space.close", args: { id: "wt-space", confirmed: true } }],
    "Removing the caller's checkout shows the main checkout, then closes the removed spaces");
  assert(!record.overlay, "A removal is not in the Tasks list, so it has no view to open there");

  failTaskStart = true; closed = 0;
  removing.view = "remove";
  removing.confirm(removeCx);
  await Promise.all(removeTasks.splice(0));
  failTaskStart = false;
  assert(closed === 0 && removing.failed && /Cannot start test worker/.test(removing.message), "Keep the popup open when the removal cannot start");

  // A failed removal says so in the list.
  watchCode = 3;
  Object.assign(removing, { view: "remove", failed: false, running: false });
  removing.confirm(removeCx);
  await Promise.all(removeTasks.splice(0));
  watchCode = 0;
  assert(!removing.ok && /Cannot remove topic \(exit code 3\): Removing…/.test(removing.message), removing.message);
  assert(!calls.some((c) => c.command === "space.close"), "The popup does not run the follow-up commands itself");

  // A remote row deletes only the branch on its remote; a local removal never pushes.
  assert(!run.includes("push"), "Removing a worktree and its local branch leaves the remote branch alone");
  closed = 0;
  Object.assign(removing, { view: "remove", failed: false, running: false, removeBranch: false, sel: { branch: "topic", remote: "origin", spaces: [] } });
  removing.confirm(removeCx);
  await Promise.all(removeTasks.splice(0));
  assert(!removing.failed && removing.view === "list", "Removing a remote-only branch is allowed");
  const remoteRun = hcCalls.at(-1);
  assert.deepEqual(Array.from(remoteRun.slice(remoteRun.indexOf("--") + 4)), ["git", "-C", "/repo", "push", "origin", "--delete", "topic"]);
  assert(remoteRun.includes("task.title=Delete remote branch · origin/topic"));
  console.log("Worktree removal: quiet task, follow-up commands, failed start, failure message, and remote-only branch deletion passed.");
}

{
  calls = []; hcCalls.length = 0; watched.length = 0;
  delete testShared["tasks.records"];
  const adopting = new main.namespace.default();
  const mainRow = { branch: "main", path: "/repo", main: true, spaces: [] };
  Object.assign(adopting, {
    repo: { root: "/repo", top: "/repo", machine: null }, handle: { focus() {}, is_focused: () => true }, view: "list", cursor: 1, out: [], cfg: { agents: {} }, names: { local: new Set(), names: [] }, filter: state(),
    rows: [mainRow, { branch: "topic", path: "/wt", dirty: true, spaces: ["wt-space"] }], close() {}, reload() {},
  });
  const adoptTasks = [];
  const adoptCx = { notify() {}, spawn(fn) { adoptTasks.push(fn(adoptCx)); } };
  for (const [row, why] of [[mainRow, /main checkout/], [{ branch: "topic", remote: "origin", spaces: [] }, /only on origin/],
    [{ branch: "topic", spaces: [] }, /no worktree/], [{ branch: "topic", path: "/wt", busy: true, spaces: [] }, /agent is working/]]) {
    Object.assign(adopting, { view: "adopt", sel: row, running: false, failed: false });
    adopting.confirm(adoptCx);
    assert(!adopting.running && hcCalls.length === 0, "Adopt refuses this row");
    text.length = 0;
    adopting.actionView({}, adopting.ui({}));
    assert(text.some((s) => why.test(s)), `Adopt says why it refuses: ${why}`);
  }
  adopting.view = "list";
  adopting.listKey("a", adoptCx);
  assert.equal(adopting.view, "adopt", "a opens the Adopt view");
  assert.equal(adopting.sel.branch, "topic");
  text.length = 0;
  adopting.actionView({}, adopting.ui({}));
  assert(text.some((s) => /main checkout \(\/repo\) will switch to topic/.test(s)), "Adopt says what happens to the main checkout");
  assert(text.some((s) => /stashed, then applied/.test(s)), "Adopt says that uncommitted changes go with the branch");
  adopting.key({ key_char: "a", modifiers: {}, keystroke: "a" }, adoptCx);
  await Promise.all(adoptTasks.splice(0));
  assert.equal(adopting.view, "list", "The popup goes back to the list once the adoption is queued");
  assert.match(adopting.message, /Adopted topic/);
  const run = hcCalls.at(-1);
  assert(run.includes("task.kind=worktree-adopt") && run.includes("task.title=Adopt worktree · topic"));
  const argv = run.slice(run.indexOf("--") + 4);
  assert.deepEqual([argv[0], argv[1], ...argv.slice(3)], ["sh", "-c", "sh", "/repo", "/wt", "topic"]);
  const record = testShared["tasks.records"].t99;
  assert.deepEqual(JSON.parse(JSON.stringify(record.onSuccess)), [{ name: "space.new", args: { folder: "/repo", machine: "" } }, { name: "space.close", args: { id: "wt-space", confirmed: true } }],
    "Adopt always shows the main checkout, then closes the worktree's spaces");
  assert.equal(record.labels["task.quiet"], "1", "An adoption stays out of the Tasks list");

  // The script itself, in real repositories. A small wt stands in for worktrunk.
  const dir = await mkdtemp("/tmp/opencode/herdr-adopt-");
  try {
    const sh = (cwd, cmd, env = {}) => spawnSync("sh", ["-c", cmd], { cwd, encoding: "utf8", env: { ...process.env, ...env } });
    await writeFile(`${dir}/wt`, `#!/bin/sh
# wt -C <main> remove <branch> --no-delete-branch ...
[ "$5" = --no-delete-branch ] || exit 9
p=$(git -C "$2" worktree list --porcelain | awk -v b="branch refs/heads/$4" '/^worktree /{w=substr($0,10)} $0==b{print w}')
exec git -C "$2" worktree remove "$p"
`, { mode: 0o755 });
    const env = { PATH: `${dir}:${process.env.PATH}`, GIT_AUTHOR_NAME: "t", GIT_AUTHOR_EMAIL: "t@t", GIT_COMMITTER_NAME: "t", GIT_COMMITTER_EMAIL: "t@t" };
    const adoptRun = (main, wt, branch) => spawnSync("sh", ["-c", argv[2], "sh", main, wt, branch], { encoding: "utf8", env: { ...process.env, ...env } });
    const setup = (name) => {
      const m = `${dir}/${name}`;
      assert.equal(sh(dir, `git init -q -b main ${name} && cd ${name} && echo a > a && git add a && git commit -qm a && git worktree add -q -b topic ../${name}-wt`, env).status, 0);
      return [m, `${dir}/${name}-wt`];
    };
    // Changes go with the branch: staged, unstaged and untracked.
    let [m, w] = setup("dirty");
    sh(w, "echo b > a && echo new > new && echo s > s && git add s", env);
    let r = adoptRun(m, w, "topic");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(sh(m, "git branch --show-current").stdout.trim(), "topic", "The main checkout is on the branch");
    assert.equal(sh(dir, `test -e ${w} && echo yes || echo no`).stdout.trim(), "no", "The worktree is gone");
    assert.equal(sh(m, "cat a new s").stdout, "b\nnew\ns\n", "The worktree's changes are in the main checkout");
    assert.equal(sh(m, "git stash list").stdout, "", "The stash entry is dropped");
    // A clean worktree needs no stash.
    [m, w] = setup("clean");
    r = adoptRun(m, w, "topic");
    assert.equal(r.status, 0, r.stderr);
    assert.equal(sh(m, "git branch --show-current").stdout.trim(), "topic");
    // When git cannot switch, the changes stay in the stash and the script says so.
    [m, w] = setup("conflict");
    sh(w, "echo b > a && git commit -qam b && echo c > a", env);
    sh(m, "echo x > a");
    r = adoptRun(m, w, "topic");
    assert.notEqual(r.status, 0);
    assert.match(r.stderr, /stay in the stash: [0-9a-f]{40}/, "A failed switch names the stash");
    assert.equal(sh(m, "git branch --show-current").stdout.trim(), "main");
    assert.match(sh(m, "git stash list").stdout, /adopt topic/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
  console.log("Worktree adoption: refusals, a key and Adopt view, quiet task, follow-up commands, and the script in real repositories passed.");
}

const shellsChildren = new vm.SourceTextModule(await readFile(new URL("../mods/shells/children.js", import.meta.url), "utf8"), { context });
await shellsChildren.link(() => herdr);
const shellsData = new vm.SourceTextModule(await readFile(new URL("../mods/shells/data.js", import.meta.url), "utf8"), { context });
await shellsData.link((name) => ({ herdr, "./children.js": shellsChildren })[name]);
const shellsMod = new vm.SourceTextModule(await readFile(new URL("../mods/shells/main.js", import.meta.url), "utf8"), { context });
await shellsMod.link(async (name) => ({ "gpui-kit": kit, "gpui-base": base, herdr, "./data.js": shellsData, "./children.js": shellsChildren, "./ui.js": await uiKit("shells") })[name]);
await shellsMod.evaluate();
const tabsMod = new vm.SourceTextModule(await readFile(new URL("../mods/tabs-tasks/main.js", import.meta.url), "utf8"), { context });
await tabsMod.link((name) => ({ "gpui-kit": kit, "gpui-base": base, herdr })[name]);
await tabsMod.evaluate();
// Tabs share the strip and stay fixed on hover and selection. Overflow lists hidden tabs by ID.
{
  const Tabs = tabsMod.namespace.default;
  const savedProps = testProps;
  testProps = undefined;
  testTheme = { working: "#f9e2af", blocked: "#f38ba8", done: "#89b4fa", hover: "#313244" };
  testSpaces = [{ active: true, tabs: [
    { id: "left", active: false, named: true, name: "left", status: "working" },
    { id: "active", active: true, named: true, name: "active", status: "idle" },
    { id: "right", active: false, named: true, name: "right", status: null },
  ] }];
  const scheduled = [];
  const cx = { notify() {}, stop_propagation() {}, focus_handle: () => ({ focus() {} }),
    timer: { every() {}, after(_ms, fn) { scheduled.push(fn); return {}; } }, spawn() {} };
  const bar = new Tabs();
  bar.init({}, cx);
  let offset = 0, viewportWidth = 0;
  bar.scroll = { offset: () => ({ x: offset }), viewport_size: () => ({ width: viewportWidth }), scroll_to_item() {} };
  capturedElements = new Map();
  const slots = () => testSpaces[0].tabs.map(({ id }) => {
    const slot = capturedElements.get(`tab-slot-${id}`);
    return [slot.min_w[0], slot.px[0]];
  });
  const render = () => { capturedElements.clear(); bar.render(cx); };
  bar.render(cx);
  const initialSlots = slots();
  const [width] = initialSlots[0];
  assert(width > 0 && initialSlots.every(([w, padding]) => w === width && padding === initialSlots[0][1]));
  assert(testSpaces[0].tabs.every(({ id }) => capturedElements.get(`tab-slot-${id}`).flex_1), "Each tab gets an equal share");
  assert(!capturedElements.has("close-active"), "Selection alone does not show the close button");
  assert(capturedElements.get("tab-left").justify_center, "The program icon and title are centered");
  assert(!capturedElements.has("tab-status-left"), "Status no longer takes space beside the title");
  assert.equal(capturedElements.get("tab-left").accessibility_label[0], "left · Working");
  assert.equal(capturedElements.get("tab-outline-left").border_color[0], testTheme.working);
  assert.equal(capturedElements.get("tab-outline-left").loop[0], "opacity");
  assert.deepEqual(capturedElements.get("tab-outline-left").rounded_t, capturedElements.get("tab-left").rounded_t);
  assert.equal(capturedElements.get("tab-outline-left").inset[0], 0, "The outline follows the outer edge of the tab");
  assert.equal(capturedElements.get("tab-outline-left").border_t[0], 2);
  assert(!capturedElements.get("tab-outline-left").border, "The status line only draws on the top edge");
  assert(!capturedElements.get("tab-outline-left").bg, "The outline does not cover the tab background");
  assert(!capturedElements.has("tab-outline-active"), "An idle tab has no status outline");
  assert(!capturedElements.has("tab-outline-right"), "A regular terminal has no status outline");
  for (const status of ["blocked", "done"]) {
    testSpaces[0].tabs[0].status = status;
    render();
    assert.equal(capturedElements.get("tab-outline-left").border_color[0], testTheme[status]);
    assert(!capturedElements.get("tab-outline-left").loop, "Only working tabs pulse");
  }
  testSpaces[0].tabs[0].status = "working";
  capturedElements.get("tab-right").on_hover[0](true, cx);
  render();
  const terminalHover = capturedElements.get("tab-right").bg[0];
  assert.equal(terminalHover, testTheme.hover);
  capturedElements.get("tab-left").on_hover[0](true, cx);
  render();
  assert.equal(capturedElements.get("tab-left").bg[0], terminalHover, "A working tab uses the regular terminal hover color");
  const close = capturedElements.get("close-left");
  assert(close.absolute, "On hover, the inactive tab's close button overlays the title");
  assert(!close.bg, "The close button uses the tab's own background");
  assert.deepEqual(slots(), initialSlots);
  const beforeClose = calls.length;
  close.on_mouse_down[1]({}, cx);
  capturedElements.get("tab-left").on_mouse_up[1]();
  close.on_click[0]({}, cx);
  assert.deepEqual(calls.slice(beforeClose).map(({ command, args }) => [command, args.id]), [["tab.close", "left"]]);
  calls.length = beforeClose;
  capturedElements.get("tab-left").on_hover[0](false, cx);
  testSpaces[0].tabs[1].active = false;
  testSpaces[0].tabs[0].active = true;
  render();
  assert(!capturedElements.has("close-left"), "The close button hides when the pointer leaves");
  assert.deepEqual(slots(), initialSlots);
  offset = width;
  viewportWidth = width * 1.5;
  capturedElements.get("tab-strip").on_size_change[0]({ width: viewportWidth }, cx);
  scheduled.shift()(cx);
  render();
  assert.equal(capturedElements.get("more-left-button").child[0], "‹ 1");
  assert.equal(capturedElements.get("more-right-button").child[0], "1 ›");
  capturedElements.get("more-right-button").on_click[0]();
  const popup = overlays.pop();
  assert.equal(popup.mod, "tabs-tasks");
  testProps = { ...popup.props, overlay: "overflow" };
  const menu = new Tabs();
  menu.init(testProps, cx);
  menu.render(cx);
  const callCount = calls.length;
  capturedElements.get("hidden-tabs").on_key_down[0]({ key: "enter" }, cx);
  assert.equal(closedOverlays.pop(), "overflow");
  assert.equal(calls.at(-1).command, "tab.select");
  assert.equal(calls.at(-1).args.id, "right");
  calls.length = callCount;
  testProps = savedProps;
  offset = 0;
  capturedElements.get("tab-strip").on_size_change[0]({ width: width * 3 }, cx);
  render();
  assert(!capturedElements.has("more-left-button") && !capturedElements.has("more-right-button"),
    "Overflow buttons cannot keep themselves visible when the strip has room");
  viewportWidth = width * 3;
  capturedElements.get("tab-scroll").on_size_change[0]({}, cx);
  scheduled.shift()(cx);
  render();
  assert(!capturedElements.has("more-left-button") && !capturedElements.has("more-right-button"),
    "Overflow counts disappear when all tabs fit");

  const shellSpinner = () => {
    icons.length = 0;
    render();
    return icons.includes("mods/workspace-chrome/spinner.svg");
  };
  const savedTerminals = testTerminals, savedPanes = testPanes, savedEnded = testShared["tasks.ended"];
  delete testShared["tasks.ended"];
  testPanes = [{ terminal: "pane" }];
  const shell = { address: "shell", state: "live", labels: {} };
  testTerminals = [shell];
  assert(shellSpinner(), "A plain live shell keeps the Shells button spinning");
  testTerminals.push({ address: "server", state: "live", labels: {} });
  shell.state = "finished";
  testShared["tasks.ended"] = "done";
  assert(shellSpinner(), "A completed task does not hide remaining shell activity");
  assert.equal(capturedElements.get("shells").accessibility_label[0], "Shells: Done · 1 active");
  testTerminals = [shell, { address: "pane", state: "live" },
    { address: "viewer", state: "live", labels: { "shells.session": "ses_viewed" } }];
  assert(!shellSpinner(), "The spinner stops when the last shell in the list exits");
  testTerminals = savedTerminals;
  testPanes = savedPanes;
  if (savedEnded === undefined) delete testShared["tasks.ended"];
  else testShared["tasks.ended"] = savedEnded;
  capturedElements = undefined;
  testTheme = {};
}
const { shells: shellList, sections: shellSections } = shellsData.namespace;
const shellKeys = () => Array.from(shellList(), (s) => s.key);
delete testShared["tasks.records"];
testPanes = []; testSpaces = []; testAgents = [];
testTerminals = [
  { address: "running", created_ms: 1, state: "live", labels: { "task.kind": "worktree", "task.state": "running" } },
  { address: "ready", created_ms: 2, state: "live", labels: { "task.kind": "worktree", "task.state": "ready", "task.path": "/new-worktree", "task.branch": "feat/new" } },
  { address: "failed", created_ms: 3, state: "finished", exit_code: 7, labels: { "task.kind": "worktree", "task.state": "running" } },
  { address: "other", created_ms: 4, state: "finished", exit_code: 0, labels: { "task.kind": "build" } },
  { address: "unrelated", created_ms: 5, state: "live", labels: {} },
];
assert.deepEqual(shellKeys().sort(), ["ready", "running", "unrelated"], "Shells lists every live terminal without a pane, task or not");
const taskPolling = [];
const taskSyncJobs = [];
const taskSyncCx = { timer: { every(_ms, fn) { taskPolling.push(fn); } }, spawn(fn) { taskSyncJobs.push(fn(taskSyncCx)); } };
testPanelBody = { id: "panel-body", active: "files" };
testPanel = { id: "panel", hidden: true, children: [testPanelBody] };
testLayout = { children: [testPanel] };
const taskTabs = new tabsMod.namespace.default();
taskTabs.init({}, taskSyncCx);
await Promise.all(taskSyncJobs.splice(0));
assert(testPanel.hidden && testPanelBody.active === "files", "Active tasks do not open a panel");
calls = [];
taskPolling[0](taskSyncCx);
await Promise.all(taskSyncJobs.splice(0));
assert.equal(taskNotices.length, 3, "Notify once for each ready or failed task");
assert.equal(calls.length, 0, "Notifications do not change spaces or keyboard focus");
assert(taskNotices.some((n) => n.level === "error"));
assert(shellKeys().includes("failed"), "A failed task stays in Shells after it leaves the live list");
assert(!shellKeys().includes("other"), "A task that succeeded leaves Shells when it ends");
// Placement must not need the dialog: the layout's float places ready worktrees.
{
  const floats = JSON.parse(await readFile(new URL("../layouts/inbox.json", import.meta.url), "utf8")).floating;
  assert(!floats.some((f) => f.content.mod === "tasks"), "The Tasks mod is gone");
  const float = floats.find((f) => f.content.mod === "shells");
  assert(float?.content.props?.poll, "The layout always runs the copy that places worktrees");
  const placed = () => hcCalls.filter((args) => args[0] === "label" && args.some((arg) => arg.startsWith("herdr.space="))).map((args) => args[1]);
  const before = placed().length, timers = [], jobs = [];
  const cx = { ...initCx, notify() {}, timer: { every(_ms, fn) { timers.push(fn); }, after() { return { cancel() {} }; } }, spawn(fn) { jobs.push(fn(cx)); } };
  const tick = async () => { for (const fn of timers) fn(cx); await Promise.all(jobs.splice(0)); };
  const savedProps = testProps;
  testProps = float.content.props;
  const poll = new shellsMod.namespace.default();
  poll.init({}, cx);
  await tick();
  assert.deepEqual(placed().slice(before), ["ready"], "Place only a live, ready worktree");
  await tick();
  assert.equal(placed().length, before + 1, "Place a worktree once: a tab that the person closes stays closed");
  text.length = 0;
  poll.render();
  assert.equal(text.length, 0, "The poll copy draws nothing");
  testProps = savedProps;
}
testTerminals = testTerminals.filter((t) => t.state !== "finished");
testShared["tasks.records"].short = { address: "short", created_ms: 6, state: "live", labels: { "task.kind": "worktree", "task.state": "running" } };
taskFinalStates.short = { state: "finished", exit_code: 7, labels: { "task.kind": "worktree", "task.state": "failed" } };
taskTabs.syncTasks(taskSyncCx);
await Promise.all(taskSyncJobs.splice(0));
assert.equal(shellList().find((s) => s.key === "short")?.status, "failed", "Keep an immediate failure after it disappears from the live API");
assert.equal(taskNotices.length, 4);

// The list: worktree setup says what it does; finished output comes from the task's log.
{
  const list = new shellsMod.namespace.default();
  const cx = { ...initCx, notify() {}, timer: { every() {}, after() { return { cancel() {} }; } }, spawn(fn) { return fn(cx); } };
  testProps = { part: "list", overlay: "o-list" };
  list.init({}, cx);
  text.length = 0;
  list.render(cx);
  assert(text.includes("Everywhere") && text.some((l) => /naming the branch/.test(l)), "A worktree task without a branch is being named");
  testTerminals.find((t) => t.address === "running").labels["task.branch"] = "fix/existing";
  text.length = 0;
  list.render(cx);
  assert(text.some((l) => /fix\/existing/.test(l)) && !text.some((l) => /naming the branch/.test(l)));
  assert(text.includes("Failed"), "Do not label a failed process as finished");
  const log = await shellsData.namespace.output({ address: "short", labels: { "task.log": "/private/setup.log" } });
  assert.equal(log, "Saved setup output", "Keep setup logs separate from the coding agent's screen");
  testProps = undefined;
}

testPanel.hidden = true;
testTerminals.push({ address: "new-job", created_ms: 7, state: "live", labels: { "task.kind": "build", "task.state": "running" } });
taskTabs.syncTasks(taskSyncCx);
await Promise.all(taskSyncJobs.splice(0));
assert(testPanel.hidden, "A new task does not open a panel");
testPanel.hidden = false; testPanelBody.active = "automations";
testTerminals.filter((t) => t.labels["task.kind"]).forEach((t) => { t.labels["task.state"] = "ready"; });
taskTabs.syncTasks(taskSyncCx);
await Promise.all(taskSyncJobs.splice(0));
assert(!testPanel.hidden && testPanelBody.active === "automations", "A task finishing does not close the open panel");

// Follow-up commands.
calls = [];
testShared["tasks.records"]["rm-ok"] = { address: "rm-ok", created_ms: 9, state: "live",
  onSuccess: [{ name: "space.close", args: { id: "gone", confirmed: true } }], labels: { "task.kind": "worktree-remove", "task.state": "running" } };
testShared["tasks.records"]["rm-bad"] = { address: "rm-bad", created_ms: 10, state: "live",
  onSuccess: [{ name: "space.close", args: { id: "kept", confirmed: true } }], labels: { "task.kind": "worktree-remove", "task.state": "running" } };
taskFinalStates["rm-bad"] = { state: "finished", exit_code: 1, labels: { "task.kind": "worktree-remove", "task.state": "running" } };
testTerminals.push({ address: "rm-ok", created_ms: 9, state: "live", labels: { "task.kind": "worktree-remove", "task.state": "running" } });
taskTabs.syncTasks(taskSyncCx);
await Promise.all(taskSyncJobs.splice(0));
assert(testShared["tasks.records"]["rm-ok"].onSuccess, "Syncing with the live terminal keeps the launcher's fields");
Object.assign(testTerminals.find((t) => t.address === "rm-ok"), { state: "finished", exit_code: 0 });
taskTabs.syncTasks(taskSyncCx);
await Promise.all(taskSyncJobs.splice(0));
assert.deepEqual(calls.filter((c) => c.command === "space.close").map((c) => c.args.id), ["gone"], "Follow-up commands run only after success");
assert(!testShared["tasks.records"]["rm-ok"].onSuccess && !testShared["tasks.records"]["rm-bad"].onSuccess);
taskTabs.syncTasks(taskSyncCx);
await Promise.all(taskSyncJobs.splice(0));
assert.equal(calls.filter((c) => c.command === "space.close").length, 1, "Follow-up commands run once");

// Quiet tasks (the Git popup's actions): in Shells under their space, a notification
// only on failure, follow-up commands on success, then the finished terminal and its record go.
{
  calls = [];
  const before = taskNotices.length;
  const quiet = (kind, extra = {}) => ({ "task.kind": kind, "task.state": "running", "task.quiet": "1", "shells.space": "sp-repo", ...extra });
  testShared["tasks.records"]["quiet-ok"] = { address: "quiet-ok", created_ms: 11, state: "live", labels: quiet("worktree-merge"),
    onSuccess: [{ name: "space.select", args: { id: "main-space" } }] };
  testShared["tasks.records"]["quiet-bad"] = { address: "quiet-bad", created_ms: 12, state: "live", labels: quiet("worktree-push", { "task.title": "Push · main" }) };
  testTerminals.push({ address: "quiet-run", created_ms: 13, state: "live", labels: quiet("worktree-fetch", { "task.title": "Fetch · repo" }) });
  taskFinalStates["quiet-ok"] = { state: "finished", exit_code: 0, labels: quiet("worktree-merge") };
  taskFinalStates["quiet-bad"] = { state: "finished", exit_code: 1, labels: quiet("worktree-push", { "task.title": "Push · main" }) };
  const running = shellList().find((s) => s.key === "quiet-run");
  assert.equal(running.name, "Fetch · repo");
  assert.deepEqual(Array.from(shellSections([running], { space: "sp-repo", tab: "tb-x" }).space, (s) => s.key), ["quiet-run"], "A popup task shows under the space that started it");
  taskTabs.syncTasks(taskSyncCx);
  await Promise.all(taskSyncJobs.splice(0));
  assert.deepEqual(calls.filter((c) => c.command === "space.select").map((c) => c.args.id), ["main-space"], "A quiet task's follow-up commands run on success");
  assert.equal(taskNotices.length, before + 1, "Only the failed quiet task notifies");
  assert.equal(taskNotices.at(-1).title, "Task failed");
  assert.equal(taskNotices.at(-1).body, "Push · main");
  assert(testShared["tasks.records"]["quiet-ok"], "A popup that follows the task can still read how it ended");
  for (const address of ["quiet-ok", "quiet-bad"]) taskTabs.taskSeen[address] -= 10001;
  taskTabs.syncTasks(taskSyncCx);
  await Promise.all(taskSyncJobs.splice(0));
  assert(!testShared["tasks.records"]["quiet-ok"] && !testShared["tasks.records"]["quiet-bad"], "Then their records go");
  assert(["quiet-ok", "quiet-bad"].every((a) => hcCalls.some((args) => args[0] === "rm" && args[1] === a)), "And their finished terminals");
  assert.equal(taskNotices.length, before + 1, "Nothing notifies twice");
  testTerminals = testTerminals.filter((t) => t.address !== "quiet-run");
}
console.log("Tasks: generic jobs, running/ready/failed states, one notification, placement, follow-up commands, and quiet tasks passed.");

// Opening a branch without a checkout creates a space when its setup terminal exits.
{
  const popup = new main.namespace.default();
  Object.assign(popup, {
    repo: { root, machine: "server" }, rows: [{ branch: "topic", spaces: [] }], def: "main",
    filter: state(), cursor: 0, saveDraft() {},
  });
  const pending = [];
  const cx = { notify() {}, spawn(fn) { pending.push(fn(cx)); } };
  const settle = async () => { while (pending.length) await Promise.all(pending.splice(0)); };
  const poll = new shellsMod.namespace.default();
  poll.placed = {};
  testShared["tasks.records"] = {};
  testSpaces = [{ id: "local", folder: "/worktrees/topic", tabs: [] }];
  testPanes = []; testTerminals = []; calls = [];

  popup.listKey("enter", cx);
  await settle();
  const address = "server/t99";
  const labels = { ...testShared["tasks.records"][address].labels, "task.state": "ready", "task.path": "/worktrees/topic" };
  const task = { address, state: "live", labels };
  testTerminals = [task];
  const before = hcCalls.length;
  taskTabs.syncTasks(cx);
  await settle();
  poll.poll(cx);
  await settle();

  testTerminals = [];
  taskFinalStates[address] = { state: "finished", exit_code: 0, labels };
  taskTabs.syncTasks(cx);
  await settle();
  poll.poll(cx);
  await settle();
  assert.deepEqual(JSON.parse(JSON.stringify(calls)), [
    { command: "space.new", args: { folder: "/worktrees/topic", machine: "server" } },
  ], "The first Open shows the new checkout on its machine after successful setup");
  assert(!hcCalls.slice(before).some(args => args[0] === "label"), "A checkout without an agent never adopts its temporary setup terminal");
  poll.poll(cx);
  await settle();
  assert.equal(calls.length, 1, "A finished checkout opens its space only once");

  testSpaces.push({ id: "server/topic", machine: "server", folder: "/worktrees/topic", tabs: [] });
  const records = testShared["tasks.records"];
  records["server/reopened"] = { ...records[address], address: "server/reopened" };
  records["server/failed-open"] = { ...records[address], address: "server/failed-open", exit_code: 1 };
  poll.poll(cx);
  await settle();
  assert.equal(calls.length, 2, "Only the successful setup opens a space");
  assert.equal(calls.at(-1).command, "space.select", "Reuse a space opened while setup was finishing");
  assert.equal(calls.at(-1).args.id, "server/topic");
  delete taskFinalStates[address];
}

// Shells: places, the dialog, its reopening when the shown shell ends, and the toggle.
{
  testSpaces = [{ id: "sp-a", name: "a", tabs: [{ id: "tb-1", name: "1" }, { id: "tb-2", name: "2" }] }, { id: "sp-b", name: "b", tabs: [{ id: "tb-3", name: "3" }] }];
  testPanes = [{ pane: "p1", tab: "tb-1", terminal: "agent-1" }, { pane: "p2", tab: "tb-2", terminal: "agent-2" }, { pane: "p3", tab: "tb-3", terminal: "agent-3" }];
  testTerminals = [
    ...["agent-1", "agent-2", "agent-3"].map((address) => ({ address, state: "live", status: "working", labels: {} })),
    { address: "dev", state: "live", parent: "agent-1", argv: ["npm", "run", "dev"], created_ms: 1, labels: {} },
    { address: "helper", state: "live", parent: "agent-2", status: "blocked", program: { agent: true, name: "Claude" }, argv: ["claude", "--model", "opus", "--effort", "high"], created_ms: 2, labels: {} },
    { address: "grandchild", state: "live", parent: "helper", argv: ["cargo", "test"], created_ms: 3, labels: {} },
    { address: "push", state: "live", created_ms: 4, labels: { "task.kind": "worktree-push", "task.title": "Push · main", "shells.space": "sp-a" } },
    { address: "cron", state: "live", created_ms: 5, labels: { "automation.id": "a1" } },
    { address: "elsewhere", state: "live", parent: "agent-3", created_ms: 6, labels: {} },
    { address: "viewer", state: "live", labels: { "shells.session": "ses_1" } },
  ];
  testShared["shells.children"] = [{ id: "ses_9", name: "OpenCode child", status: "working", terminal: "agent-1", dir: "/repo" }];
  delete testShared["tasks.records"];
  const groups = shellSections(shellList(), { space: "sp-a", tab: "tb-1" });
  const keys = (id) => Array.from(groups[id], (s) => s.key).sort();
  assert.deepEqual(keys("tab"), ["dev", "ses_9"], "A process and an OpenCode child belong to the tab of the pane they come from");
  assert.deepEqual(keys("space"), ["grandchild", "helper", "push"], "The space holds its other tabs' shells and the tasks started from it");
  assert.deepEqual(keys("everywhere"), ["cron", "elsewhere"], "The rest is everywhere");
  assert.equal(shellList()[0].key, "helper", "A shell that needs the person comes first");
  assert.equal(shellList().find((s) => s.key === "dev").name, "npm run dev");
  assert.equal(shellList().find((s) => s.key === "helper").tag, "opus · high", "A helper shows the model and effort it was started with");
  assert(!shellKeys().some((k) => k.includes("viewer")), "Viewers are not shells");

  // Old finished records go with their terminals.
  testShared["tasks.records"] = { old: { address: "old", state: "finished", exit_code: 1, created_ms: Date.now() - 2 * shellsData.namespace.KEEP_MS, labels: { "task.kind": "x" } },
    recent: { address: "recent", state: "finished", exit_code: 1, created_ms: Date.now(), labels: { "task.kind": "x" } },
    agent: { address: "agent", state: "finished", exit_code: 1, created_ms: Date.now(), labels: { "task.kind": "worktree", "task.state": "ready" } } };
  assert(!shellKeys().includes("agent"), "A worktree that became its agent is no failed task when it ends");
  assert.deepEqual(Array.from(shellsData.namespace.prune()), ["old"]);
  assert.deepEqual(Object.keys(testShared["tasks.records"]).sort(), ["agent", "recent"]);
  delete testShared["tasks.records"];

  // The dialog: a layout whose right side is the shell's live terminal.
  overlays.length = 0; closedOverlays.length = 0;
  testFocus = { space: "sp-a", tab: "tb-1" };
  delete testShared["shells.overlay"]; delete testShared["shells.selected"];
  const jobs = [];
  const cx = { ...initCx, notify() {}, timer: { every() {}, after() { return { cancel() {} }; } }, spawn(fn) { const j = fn(cx); jobs.push(j); return j; } };
  const settleShells = async () => { while (jobs.length) await Promise.all(jobs.splice(0)); };
  testProps = { overlay: "o-launcher" };
  new shellsMod.namespace.default().init({}, cx);
  await settleShells();
  const blocks = (node) => [node, ...(node.children ?? []).flatMap(blocks)];
  const opened = overlays.at(-1);
  assert.equal(opened.kind, "dialog");
  assert(opened.modal, "A click beside the dialog does not close it: only Esc and its buttons do");
  assert.equal(testShared["shells.selected"], "dev", "The dialog opens on a shell of the shown tab");
  assert.deepEqual(blocks(opened.layout).filter((n) => n.content?.terminal).map((n) => n.content.terminal), ["dev"], "The shell is a live terminal in the dialog");
  assert.deepEqual(blocks(opened.layout).filter((n) => n.content?.mod === "shells").map((n) => n.content.props.part), ["header", "list", "bar", "footer"]);
  assert(closedOverlays.includes("o-launcher"), "The launcher goes once the dialog is open");
  const first = testShared["shells.overlay"];

  // Another shell: a new dialog takes the open one's place.
  await shellsData.namespace.openShells("push");
  assert.deepEqual(blocks(overlays.at(-1).layout).filter((n) => n.content?.terminal).map((n) => n.content.terminal), ["push"]);
  assert(closedOverlays.includes(first));

  // Herdr closes the dialog when its terminal ends: the list opens it again on the output.
  const list = new shellsMod.namespace.default();
  testProps = { part: "list", overlay: testShared["shells.overlay"] };
  list.init({}, cx);
  taskFinalStates.push = { state: "finished", exit_code: 2 };
  await list.close();
  const again = overlays.at(-1);
  assert.deepEqual(blocks(again.layout).filter((n) => n.content?.terminal).length, 0, "An ended shell shows its output, not a terminal");
  assert(blocks(again.layout).some((n) => n.content?.props?.part === "output"));
  testTerminals = testTerminals.filter((t) => t.address !== "push");
  assert.equal(shellList().find((s) => s.key === "push")?.status, "failed", "The ended shell stays until another one is selected");
  assert.equal(shellList().find((s) => s.key === "push").exit, 2);

  // A close by Esc, a layout switch or quit: the dialog stays closed.
  const count = overlays.length;
  testProps = { part: "list", overlay: testShared["shells.overlay"] };
  await shellsData.namespace.openShells("dev");
  testProps = { part: "list", overlay: testShared["shells.overlay"] };
  taskFinalStates.dev = { state: "live" };
  await list.close();
  assert.equal(overlays.length, count + 1, "A live shell's dialog does not open again after Herdr closed it");
  assert.equal(testShared["shells.overlay"], null);
  assert.equal(testShared["shells.ended"], null);

  // mod.open again closes it.
  await shellsData.namespace.openShells("dev");
  const open = testShared["shells.overlay"];
  testProps = { overlay: "o-launcher-2" };
  new shellsMod.namespace.default().init({}, cx);
  await settleShells();
  assert(closedOverlays.includes(open) && testShared["shells.overlay"] === null, "mod.open toggles the dialog");

  // Keys: x stops only when pressed twice.
  await shellsData.namespace.openShells("dev");
  testProps = { part: "list", overlay: testShared["shells.overlay"] };
  calls = [];
  const keyList = new shellsMod.namespace.default();
  keyList.init({}, cx);
  const press = (k) => keyList.key({ key_char: k, keystroke: k, modifiers: {} }, cx);
  press("x");
  assert(!calls.some((c) => c.command === "terminal.kill"), "One x only asks");
  press("x");
  assert.deepEqual(calls.filter((c) => c.command === "terminal.kill").map((c) => c.args.terminal), ["dev"]);
  press("t");
  assert.deepEqual(JSON.parse(JSON.stringify(calls.filter((c) => c.command === "terminal.keep").map((c) => c.args))), [{ terminal: "dev", place: "tab" }]);
  // The filter: every word of it is in the shell; it stays when another shell opens a new dialog; Esc clears it.
  const all = keyList.visible().length;
  keyList.filter.set_value("CARGO process");
  keyList.filter.emit("change", cx);
  assert.deepEqual(JSON.parse(JSON.stringify(keyList.visible().map((s) => s.key))), ["grandchild"], "The filter keeps the shells that have every word, in any case");
  const reopened = new shellsMod.namespace.default();
  reopened.init({}, cx);
  assert.equal(reopened.filter.value(), "CARGO process", "A new dialog keeps the filter");
  keyList.filter.set_value("no such shell");
  keyList.filter.emit("change", cx);
  assert.equal(keyList.visible().length, 0);
  press("escape");
  assert.equal(testShared["shells.filter"], null, "Esc clears the filter before it closes the dialog");
  assert.equal(keyList.visible().length, all);
  // An OpenCode sub-agent: the dialog opens at once, its viewer comes in once Herdr lists it,
  // and the other sub-agents' viewers start too, so that switching to them is instant.
  await settleShells();
  await shellsData.namespace.closeShells();
  delete testShared["shells.starting"];
  testShared["shells.children"] = [
    { id: "ses_9", name: "OpenCode child", status: "working", terminal: "agent-1", dir: "/repo" },
    { id: "ses_8", name: "Other child", status: "done", terminal: "agent-3", dir: "/repo" },
  ];
  hcCalls.length = 0;
  shellsData.namespace.openShells("ses_9");
  const waiting = overlays.at(-1);
  assert.equal(blocks(waiting.layout).filter((n) => n.content?.terminal).length, 0, "The dialog does not wait for the viewer");
  const viewerList = new shellsMod.namespace.default();
  testProps = { part: "list", overlay: testShared["shells.overlay"] };
  const slept = [];
  const viewerCx = { ...cx, async sleep(ms) {
    slept.push(ms);
    if (slept.length === 2) testTerminals.push({ address: "v-ses_9", state: "live", labels: { "shells.session": "ses_9" } });
  }, spawn(fn) { const j = fn(viewerCx); jobs.push(j); return j; } };
  viewerList.init({}, viewerCx);
  await settleShells();
  const started = hcCalls.filter((args) => args[0] === "run").map((args) => args.find((a) => String(a).startsWith("shells.session=")));
  assert.deepEqual(started, ["shells.session=ses_9", "shells.session=ses_8"], "The selected sub-agent's viewer starts first, then the others'");
  assert.deepEqual(blocks(overlays.at(-1).layout).filter((n) => n.content?.terminal).map((n) => n.content.terminal), ["v-ses_9"], "The viewer takes the place of Starting… once listed");
  testTerminals.push({ address: "v-ses_8", state: "live", labels: { "shells.session": "ses_8" } });
  hcCalls.length = 0;
  await shellsData.namespace.closeShells();
  assert.deepEqual(hcCalls.filter((args) => args[0] === "kill").map((args) => args[1]).sort(), ["v-ses_8", "v-ses_9", "viewer"], "Closing the dialog ends every viewer, stale ones too");
  testProps = undefined; testFocus = null; testShared["shells.children"] = [];
  console.log("Shells: tab, space and everywhere, viewers left out, old records pruned, the dialog's live terminal, reopening on an ended shell, toggle, keys, the filter, and viewers that load in the background passed.");
}
