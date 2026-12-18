// Git: branches, worktrees, and history. R opens Review for the selected row.
// The list of worktrees and branches is the home view; n, m, a and x open the New, Merge, Adopt and
// Remove views for the selected row (on a remote row, x deletes that remote branch). The views have
// no action buttons: ? shows every key (HELP), and the footer shows only the status.
// Adopt is for a finished task: the worktree goes, and the main checkout switches to its
// branch, with its uncommitted changes.
// / filters both panes, z shows one graph line per branch, p pulls the selected branch,
// P pushes it (a rejected push asks for a force push with lease), c opens the
// Commit view (all changes; its Generate button writes the message with `textgen`),
// and Tab moves keyboard focus.
//
// New queues setup and naming in herdr-core; the ready agent opens in a space of its own.
// Every other action (fetch, pull, push, commit, merge, remove, adopt) is a quiet herdr-core
// task (job.js): it goes on when the popup or the window closes, Shells lists it under this
// space, and only a failure posts a notification. Esc closes the popup while one runs.
// Remove and Adopt go back to the list at once; Merge shows wt's output here.
// props.action (the space menu): "new" and "remove" start in that view.
//
// In the New form, Tab and Shift+Tab go to the next or previous control.
// Without a task, Start sets up the branch's worktree and starts no agent.
// Choices open with Enter, Space or an arrow; Up/Down select, Enter confirms.

import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex, Button, Combobox, Input, InputState, Popup, Scrollbar, Textarea, TextareaState, VirtualListScrollHandle, v_virtual_list } from "gpui-base";
import { checking, closeOverlay, focused, openOverlay, panes, props, run, settings, spaces, theme } from "herdr";
import { placeOf, projectMark } from "./project.js";
import {
  AGENT_KINDS, attach, detectRepo, loadBranches,
  commit, commitSummary, fetchRemotes, generateCommit, lastFetch, loadConfig, loadOpencodeModels, loadRows, mergeBase, prColor, pull, push, rowKey, rowName, rowRef, uniqueName,
} from "./data.js";
import { Job } from "./job.js";
import { Graph } from "./graph.js";
import { startCreation } from "./create.js";
import { startAdoption, startRemoval } from "./remove.js";
import { alpha, badge, button, card, cardBar, empty, footer, header, iconButton, kbd, keyList, loading, refreshIcon, search } from "./ui.js";

const CHOICES = ["workspace", "agent", "model", "effort", "branch", "base"];
const CHOICE_KEYS = ["up", "down", "enter", "escape", "tab", "shift-tab"];
const LABELS = { workspace: "Workspace", prompt: "Task", agent: "Harness", model: "Model", effort: "Effort", branch: "Branch", base: "Base" };
const AGENT_NAMES = { claude: "Claude Code", codex: "Codex", opencode: "OpenCode" };
const ICON = (name) => `mods/workspace-chrome/${name}.svg`;
const OWN = (name) => `mods/git/${name}.svg`;

// The key list that ? shows. Keys are split on spaces, one chip each; keep it in step with key().
const HELP = [
  { id: "list", title: "Branches", rows: [
    ["j k ↓ ↑", "Select the next or previous branch"],
    ["g G", "Select the first or last branch"],
    ["↵", "Open the worktree, or check out the branch"],
    ["/", "Filter the branches"],
    ["n", "New worktree"],
    ["c", "Commit every change"],
    ["R", "Review the selected branch or worktree"],
    ["p", "Pull"],
    ["P", "Push"],
    ["f", "Fetch all remotes"],
    ["m", "Merge"],
    ["a", "Adopt into the main checkout"],
    ["x d", "Remove the worktree (on a remote branch: delete it there)"],
    ["X", "Remove the worktree and its branch"],
    ["q Esc", "Close"],
  ] },
  { id: "preview", title: "Commits", rows: [
    ["z", "One line per branch, or every commit"],
    ["Tab ⇧Tab", "Move between branches, commits and details"],
    ["j k g G", "Select a commit"],
    ["↵", "Show the commit's details"],
    ["r", "Go back to the selected branch"],
    ["Esc", "Close the details"],
  ] },
  { id: "filter", title: "Filter", rows: [
    ["↓ ↑ Ctrl-j Ctrl-k", "Select the next or previous branch"],
    ["↵", "Keep the filter and go back to the list"],
    ["Esc", "Clear the filter"],
  ] },
  { id: "new", title: "New worktree", rows: [
    ["Tab ⇧Tab", "Next or previous field"],
    ["↵ Space ↓ ↑", "Open a choice"],
    ["Ctrl-↵", "Start"],
    ["Esc", "Back to the list"],
  ] },
  { id: "commit", title: "Commit", rows: [
    ["Ctrl-↵", "Commit"],
    ["Ctrl-g", "Generate the message"],
    ["Tab", "Move between the message and the changes"],
    ["Esc", "Back to the list"],
  ] },
  { id: "confirm", title: "Merge, Remove, Adopt, Push", rows: [
    ["↵ y", "Confirm (Merge: ↵ only)"],
    ["n Esc", "Cancel (Merge: Esc only)"],
    ["Esc", "While it runs: close the popup, the task goes on"],
    ["↵", "After a failure: back to the list"],
  ] },
  { id: "help", title: "This list", rows: [
    ["?", "Show or close"],
  ] },
];

const store = (key, fallback) => {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null") ?? fallback;
  } catch {
    return fallback;
  }
};

// The rows come from Git's refs; wt's status and the forge's PRs are slower. The last ones
// seen are kept per repository and shown on the first draw, until the real ones replace them.
const STATUS = ["dirty", "pr", "review"], DIVERGENCE = ["merged", "ahead", "behind"];
const statusKey = (repo) => `status:${JSON.stringify([repo.machine ?? null, repo.root])}`;

function cachedStatus(repo, list) {
  const cache = store(statusKey(repo), null);
  if (!cache) return list;
  for (const r of list.rows) {
    const old = cache.rows?.[rowKey(r)];
    if (!old) continue;
    for (const k of STATUS) r[k] = old[k];
    // Ahead and behind belong to a commit: a moved branch waits for wt.
    if (old.sha === r.sha) for (const k of DIVERGENCE) r[k] = old[k];
  }
  return { ...list, def: list.def || cache.def || "" };
}

function saveStatus(repo, def, rows) {
  const text = JSON.stringify({ def, rows: Object.fromEntries(rows.filter((r) => !r.pending).map((r) =>
    [rowKey(r), Object.fromEntries(["sha", ...STATUS, ...DIVERGENCE].map((k) => [k, r[k]]))])) });
  if (localStorage.getItem(statusKey(repo)) !== text) localStorage.setItem(statusKey(repo), text);
}

// The open popup fetches again only when the last fetch is older than this.
const FETCH_AGE = 60_000;

// The last lines of a command's output: a failed task's reason, for the status line.
const brief = (text) => text.split("\n").map((l) => l.trim()).filter(Boolean).slice(-3).join(" ");

// Where the popup was asked from: the focused terminal's folder, else the shown space's.
function callerFolder(space) {
  if (!space && props()?.folder) return props().folder;
  const f = focused();
  const s = spaces().find((s) => space ? s.id === space : s.active);
  if ((!space || f?.space === space) && f?.cwd) return f.cwd;
  const tabs = new Set((s?.tabs ?? []).map((t) => t.id));
  return panes().find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s?.folder || null;
}

// Fuzzy: the query's letters in order.
function fuzzy(s, q) {
  s = s.toLowerCase();
  let i = 0;
  for (const c of s) if (i < q.length && q[i] === c) i++;
  return i === q.length;
}

// Why the row cannot be merged, removed, pushed or committed, or "".
function refusal(r, view) {
  if (r.pending) return "Worktree status is still loading.";
  if (view === "push" || view === "commit") {
    if (r.remote) return `This branch is only on ${r.remote}.`;
    if (view === "commit" && !r.path) return "This branch has no worktree.";
    if (view === "push" && !r.branch) return "This worktree has no branch.";
    return "";
  }
  if (r.main) return "This is the main checkout.";
  // Remove on a remote row deletes that branch on the remote, and nothing else.
  if (r.remote) return view === "remove" ? "" : `This branch is only on ${r.remote}.`;
  if ((view === "merge" || view === "adopt") && !r.path) return "This branch has no worktree.";
  if (!r.branch) return "This worktree has no branch.";
  if (r.busy) return "An agent is working here.";
  return "";
}

export default class Worktrees extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.view = "list";
    this.rows = [];
    this.def = "";
    this.cursor = 0;
    this.summary = [];
    this.message = "";
    this.ok = false;
    this.progress = null; // a background task's "Removing x…": a key press does not clear it
    this.cfg = { naming_command: [], agents: {}, opencodeProviders: [] };
    this.names = { local: new Set(), remote: new Set(), names: [] };
    this.repo = undefined; // undefined: looking; null: not a repo
    this.workspace = props()?.space ?? focused()?.space ?? spaces().find((s) => s.active)?.id;
    this.machine = spaces().find((s) => s.id === this.workspace)?.machine ?? null;
    // OpenCode's providers and models: the last list at once, then the service's.
    this.opencode = this.cachedModels();
    this.opencodeError = "";
    this.listScroll = VirtualListScrollHandle.new();
    this.previewScroll = VirtualListScrollHandle.new();
    this.previewHandle = cx.focus_handle();
    this.graph = new Graph(cx, (key, cx) => this.selectRef(key, cx));
    this.choiceScroll = VirtualListScrollHandle.new();
    this.choiceHandles = Object.fromEntries([...CHOICES, "launch"].map((f) => [f, cx.focus_handle()]));
    this.choiceSearch = InputState.new({ placeholder: "Type to search…" });
    this.choiceSearch.on("change", (_e, cx) => this.filterChoices(cx));
    this.choiceQuery = "";
    this.choiceWidths = {};
    this.dropdown = null;
    this.help = false; // the key list (?) shows in place of the view

    this.filter = InputState.new({ placeholder: "Filter branches" });
    this.filter.on("change", (_e, cx) => {
      this.cursor = 0;
      this.searchTimer?.cancel();
      this.searchTimer = cx.timer.after(120, (cx) => {
        this.listScroll.scroll_to_item(0);
        this.loadPreview(cx, true);
        cx.notify();
      });
      cx.notify();
    });
    this.filter.on("focus", (_e, cx) => {
      this.filtering = true;
      cx.notify();
    });
    this.filter.on("blur", (_e, cx) => { this.filtering = false; cx.notify(); });
    this.filtering = false;

    this.prompt = TextareaState.new({ placeholder: "What should the agent do? Leave empty to only set up the branch's worktree." });
    this.prompt.on("submit", (event, cx) => {
      if (event.secondary && !event.shift && this.view === "new") this.submitNew(cx);
    });
    this.promptEmpty = true;
    this.branchEmpty = true;
    this.prompt.on("change", (_e, cx) => {
      this.draftSave?.cancel();
      this.draftSave = cx.timer.after(200, () => this.saveDraft());
      const empty = !this.prompt.value().trim();
      if (empty === this.promptEmpty) return;
      this.promptEmpty = empty;
      cx.notify();
    });
    // The Commit view's message; it stays while the same row is committed again.
    this.commitMsg = TextareaState.new({ placeholder: "type(scope): summary\n\nWhy this change" });
    this.commitMsg.on("change", (_e, cx) => cx.notify());
    this.commitMsg.on("focus", (_e, cx) => cx.notify());
    this.commitFor = null;
    this.generating = false;
    this.branch = InputState.new({ placeholder: "Named from the task" });
    this.base = InputState.new({});
    this.target = InputState.new({});
    this.base.on("change", (_e, cx) => { this.saveDraft(); cx.notify(); });
    this.branch.on("change", (_e, cx) => {
      this.syncBranch();
      this.saveDraft();
      if (this.view === "new" && !this.busy && this.fields()[this.field] === "branch" && this.branch.value() !== this.branchPicked) {
        return this.showChoice("branch", true, cx);
      }
      cx.notify();
    });
    // A click in a text field selects its row in the form.
    for (const [name, s] of [["prompt", this.prompt], ["branch", this.branch]]) {
      s.on("focus", (_e, cx) => {
        if (this.view !== "new") return;
        const i = this.fields().indexOf(name);
        if (i >= 0 && i !== this.field) { this.field = i; cx.notify(); }
      });
    }
    this.field = 0;

    // The text fields keep tab, enter and escape for themselves; these win inside this popup.
    // Tab is also bound outside the text fields, so that GPUI does not move the focus by itself.
    cx.bind_keys([
      ...["tab", "shift-tab", "enter", "escape"].map((keystroke) => ({
        keystroke, action: `wt_${keystroke.replace("-", "_")}`, context: "Worktrees > Input",
      })),
      ...["tab", "shift-tab", "escape"].map((keystroke) => ({
        keystroke, action: `wt_${keystroke.replace("-", "_")}`, context: "Worktrees",
      })),
      { keystroke: "ctrl-enter", action: "wt_launch", context: "Worktrees" },
      { keystroke: "ctrl-enter", action: "wt_launch", context: "WtPrompt > Input" },
      { keystroke: "ctrl-shift-v", action: "wt_prompt_paste", context: "WtPrompt > Input" },
      { keystroke: "ctrl-g", action: "wt_generate", context: "Worktrees" },
      { keystroke: "ctrl-g", action: "wt_generate", context: "WtPrompt > Input" },
      ...["enter", "shift-enter"].map((keystroke) => ({ keystroke, action: "wt_newline", context: "WtPrompt > Input" })),
      ...["up", "down", "enter"].map((keystroke) => ({
        keystroke, action: `wt_branch_${keystroke}`, context: "WtBranch > Input",
      })),
      ...["down", "ctrl-n", "ctrl-j"].map((keystroke) => ({ keystroke, action: "wt_down", context: "WtFilter > Input" })),
      ...["up", "ctrl-p", "ctrl-k"].map((keystroke) => ({ keystroke, action: "wt_up", context: "WtFilter > Input" })),
      ...CHOICE_KEYS.map((keystroke) => ({
        keystroke, action: `wt_choice_${keystroke.replace("-", "_")}`, context: "WtChoice > Input",
      })),
      // In a text field, Ctrl-j/n and Ctrl-k/p move the list as ↓ and ↑ do.
      ...[["ctrl-n", "down"], ["ctrl-j", "down"], ["ctrl-p", "up"], ["ctrl-k", "up"]].flatMap(([keystroke, to]) => [
        { keystroke, action: `wt_branch_${to}`, context: "WtBranch > Input" },
        { keystroke, action: `wt_choice_${to}`, context: "WtChoice > Input" },
      ]),
    ]);

    this.handle.focus();
    cx.timer.after(600, () => this.view === "list" && !this.filtering && !this.graph.focused && this.handle.focus());
    cx.timer.every(5000, (cx) => {
      if (this.repo && this.view === "list" && !this.busy && !this.reloading && !this.fetching) cx.spawn((cx) => this.reload(cx));
    });
    if (checking()) return;
    cx.spawn(async (cx) => {
      this.cfg = await loadConfig();
      this.repo = await detectRepo(props()?.folder ?? callerFolder(this.workspace), this.machine);
      if (!this.repo) return cx.notify();
      const repo = this.repo;
      await this.reload(cx, true);
      if (this.repo !== repo) return;
      this.restoreForm();
      this.refreshOpencode(cx);
      if (props()?.action === "new" && this.view === "list") this.openNew(cx);
      await this.reload(cx);
      if (this.repo !== repo) return;
      if (props()?.action === "remove" && this.view === "list") this.openRemove(cx);
      // The network, after the first draw: the remotes' new refs, and the PR numbers.
      this.autoFetch(cx);
      const full = await loadRows(repo.root, true, repo.machine);
      if (this.repo !== repo) return;
      const locals = new Map(this.rows.filter((r) => !r.remote).map((r) => [r.branch, r]));
      for (const r of full.rows ?? []) {
        const mine = !r.remote && locals.get(r.branch);
        if (mine) Object.assign(mine, { pr: r.pr, review: r.review });
      }
      saveStatus(repo, this.def, this.rows);
      cx.notify();
    });
  }

  // Fetches every remote (with prune, as Fetch all) in the background, then reloads once.
  // The list shows Git's refs from the last fetch meanwhile. A recent fetch is enough.
  autoFetch(cx) {
    const repo = this.repo;
    if (!repo || this.fetching || (this.fetched && Date.now() - this.fetched < FETCH_AGE)) return;
    this.fetching = "auto";
    cx.notify();
    const fetch = this.fetchDone = fetchRemotes(repo.root, repo.machine);
    cx.spawn(async (cx) => {
      const r = await fetch;
      if (this.fetching === "auto") this.fetching = false;
      if (this.repo !== repo) return;
      if (!r.ok) this.setMessage(`Fetch failed: ${brief(r.err)}`, false);
      await this.reload(cx);
    });
  }

  modelCacheKey() {
    return this.machine ? `opencode-models:${this.machine}` : "opencode-models";
  }

  // An empty list is not a list: older builds cached one from a service that was starting.
  cachedModels() {
    const list = store(this.modelCacheKey(), null);
    return list?.length ? list : null;
  }

  refreshOpencode(cx) {
    const repo = this.repo;
    cx.spawn(async (cx) => {
      try {
        const models = await loadOpencodeModels(repo.root, this.cfg.opencodeProviders, repo.machine);
        if (this.repo !== repo) return;
        this.opencode = models;
        this.opencodeError = "";
        localStorage.setItem(this.modelCacheKey(), JSON.stringify(this.opencode));
      } catch (e) {
        if (this.repo !== repo) return;
        this.opencodeError = String(e.message ?? e);
      }
      // The saved choice wins: it may name a model that the cached list did not have.
      if (this.selections) this.selections.opencode = this.validSelection(store("prefs", {}).agents?.opencode ?? this.selections.opencode, "opencode");
      cx.notify();
    });
  }

  // Reads the rows again and swaps them in at once: no loading state, so a reload that
  // finds the same data changes nothing on screen. `fast`: Git's refs only, with the
  // cached status (the first draw). A reload asked during another one runs after it.
  async reload(cx, fast = false) {
    if (this.reloading === this.repo) { this.reloadAgain = true; return; }
    const repo = this.repo;
    this.reloading = repo;
    this.reloadAgain = false;
    const [r, names, fetched] = await Promise.all([loadRows(repo.root, false, repo.machine, !fast), loadBranches(repo.root, repo.machine), lastFetch(repo.root, repo.machine)]);
    if (this.repo !== repo) return;
    this.reloading = false;
    const before = this.current() && rowKey(this.current());
    if (r.error) this.setMessage(r.error, false);
    else {
      const list = fast ? cachedStatus(repo, r) : r;
      this.setRows(list.def, attach(list.rows, repo.machine));
      this.names = names;
      if (!fast) saveStatus(repo, this.def, this.rows);
    }
    this.fetched = fetched;
    this.loadPreview(cx, !before || before !== (this.current() && rowKey(this.current())));
    cx.notify();
    if (this.reloadAgain) return this.reload(cx);
  }

  fetchAll(cx) {
    if (this.fetching) return;
    this.fetching = "manual";
    const repo = this.repo;
    const fetch = this.fetchDone = this.task(repo, { kind: "worktree-fetch", title: `Fetch · ${repo.name}`, argv: ["git", "fetch", "--all", "--prune"] });
    cx.spawn(async (cx) => {
      const r = await fetch;
      if (this.repo !== repo) { this.fetching = false; return; }
      this.fetching = false;
      this.setMessage(r.ok ? "Fetched all remotes." : `Fetch failed: ${brief(r.err)}`, r.ok);
      await this.reload(cx);
    });
    cx.notify();
  }

  // Updates the selected branch from its upstream, then reloads the list.
  pullCurrent(cx) {
    const r = this.current();
    if (!r || this.busy) return;
    if (r.pending) return this.fail("Worktree status is still loading.", cx);
    if (r.remote) return this.fail(`This branch is only on ${r.remote}. Fetch updates it.`, cx);
    if (!r.branch) return this.fail("This worktree has no branch.", cx);
    const repo = this.repo;
    this.busy = `Pulling ${rowName(r)}…`;
    cx.notify();
    cx.spawn(async (cx) => {
      // `git fetch --all` and the pull's own fetch both write FETCH_HEAD: together, the
      // upstream shows twice and a rebase pull stops ("Cannot rebase onto multiple branches").
      if (this.fetching) await this.fetchDone?.catch(() => {});
      const res = await pull(repo.root, r, repo.machine, this.runner(repo, "worktree-pull", `Pull · ${rowName(r)}`));
      this.busy = null;
      if (this.repo !== repo) return;
      this.setMessage(res.ok ? `Pulled ${rowName(r)}.` : `Pull failed: ${brief(res.err)}`, res.ok);
      await this.reload(cx);
    });
  }

  // Sends the selected branch to its upstream (or makes origin its upstream).
  // A rejected push opens the Push view, which offers a force push with lease.
  pushCurrent(cx) {
    const r = this.current();
    if (!r || this.busy) return;
    const why = refusal(r, "push");
    if (why) return this.fail(why, cx);
    this.runPush(r, false, cx);
  }

  runPush(r, force, cx) {
    const repo = this.repo;
    this.busy = `${force ? "Force pushing" : "Pushing"} ${rowName(r)}…`;
    cx.notify();
    cx.spawn(async (cx) => {
      const res = await push(repo.root, r, repo.machine, force, this.runner(repo, "worktree-push", `${force ? "Force push" : "Push"} · ${rowName(r)}`));
      this.busy = null;
      if (this.repo !== repo) return;
      if (res.rejected && !force) {
        Object.assign(this, { view: "push", sel: r, out: res.err.split("\n"), running: false, failed: false });
        this.setMessage("The remote rejected the push.", false);
        this.handle.focus();
        return cx.notify();
      }
      if (this.view === "push") this.back(cx);
      this.setMessage(res.ok ? `Pushed ${rowName(r)}.` : `${force ? "Force push" : "Push"} failed: ${brief(res.err)}`, res.ok);
      await this.reload(cx);
    });
  }

  // The Commit view: every change of the selected worktree goes into the commit.
  openCommit(cx) {
    const r = this.current();
    if (!r || r.pending || this.busy) return;
    if (this.commitFor !== rowKey(r)) {
      this.commitMsg.set_value("");
      this.commitFor = rowKey(r);
    }
    Object.assign(this, { view: "commit", sel: r, out: [], running: false, failed: false, fileCursor: 0 });
    this.setMessage("", false);
    this.summary = [];
    this.previewScroll.scroll_to_item(0);
    if (!refusal(r, "commit")) cx.spawn(async (cx) => {
      const result = await commitSummary(r.path, this.repo.machine);
      if (this.view !== "commit" || this.sel !== r) return;
      this.summary = result.ok ? result.out.trimEnd().split("\n") : [];
      if (!result.ok) this.setMessage(result.err || "Cannot read changes.", false);
      cx.notify();
    });
    if (refusal(r, "commit")) this.handle.focus();
    else this.commitMsg.focus();
    cx.notify();
  }

  // Writes the message from the worktree's changes with `textgen`.
  generateMessage(cx) {
    const r = this.sel, repo = this.repo;
    if (this.view !== "commit" || this.generating || this.busy || refusal(r, "commit")) return;
    this.generating = true;
    this.setMessage("", false);
    cx.notify();
    cx.spawn(async (cx) => {
      const res = await generateCommit(r.path, repo.machine);
      this.generating = false;
      if (this.repo !== repo || this.sel !== r || this.view !== "commit") return cx.notify();
      if (res.ok) {
        this.commitMsg.set_value(res.message);
        this.commitMsg.focus();
      } else this.setMessage(`Generate failed: ${res.err}`, false);
      cx.notify();
    });
  }

  submitCommit(cx) {
    const r = this.sel, repo = this.repo;
    if (this.view !== "commit" || this.busy || this.generating || refusal(r, "commit")) return;
    const message = this.commitMsg.value().trim();
    if (!message) return this.fail("The commit message is empty.", cx);
    this.busy = `Committing ${rowName(r)}…`;
    this.out = [];
    cx.notify();
    cx.spawn(async (cx) => {
      const res = await commit(r.path, message, repo.machine, this.runner(repo, "worktree-commit", `Commit · ${rowName(r)}`));
      this.busy = null;
      if (this.repo !== repo) return;
      if (!res.ok) {
        this.out = res.err.split("\n");
        return this.fail("Commit failed.", cx);
      }
      this.commitMsg.set_value("");
      this.commitFor = null;
      this.back(cx);
      this.setMessage(`Committed ${rowName(r)}: ${message.split("\n")[0]}`, true);
      cx.notify();
    });
  }

  // Keeps the selected row when it is still there, else selects the caller's checkout.
  setRows(def, rows) {
    const current = this.current();
    const prs = new Map(this.rows.map((r) => [rowKey(r), r]));
    for (const r of rows) {
      const old = prs.get(rowKey(r));
      if (!r.pr && old?.pr) Object.assign(r, { pr: old.pr, review: old.review });
    }
    this.def = def;
    this.rows = rows;
    this.rowsLoaded = true;
    const at = this.visible().findIndex((r) =>
      current ? rowKey(r) === rowKey(current) : r.path && r.path === this.repo.top);
    this.cursor = Math.max(at, 0);
  }

  setMessage(text, ok) {
    this.message = text;
    this.ok = ok;
  }

  // Runs an action as a quiet task (job.js) and follows it until it ends: { ok, out, err },
  // as git() gives, with the task's output in out and err. Esc closes the popup meanwhile.
  async task(repo, spec, onLines) {
    let lines = [], code = 1;
    this.watching = true;
    try {
      code = await Job.watch(await Job.start({ repo, space: this.workspace, ...spec }), (l) => { lines = l; onLines?.(l); });
    } catch (e) {
      lines = [...lines, String(e.message ?? e)];
    } finally {
      this.watching = false;
    }
    const text = lines.join("\n").trim();
    return { ok: code === 0, code, out: text, err: text };
  }

  // A runner for pull, push and commit (data.js) that makes each command a task.
  runner(repo, kind, title) {
    return (argv, cwd) => this.task(repo, { kind, title, argv, cwd });
  }

  visible() {
    const q = this.filter.value().trim().toLowerCase();
    return q ? this.rows.filter((r) => fuzzy(rowName(r), q)) : this.rows;
  }

  current() {
    const v = this.visible();
    return v.length ? v[Math.min(this.cursor, v.length - 1)] : null;
  }

  close() {
    this.saveDraft();
    closeOverlay(props().overlay);
  }

  // ---------------------------------------------------------------- list

  move(d, cx) {
    const n = this.visible().length;
    this.cursor = Math.min(Math.max(this.cursor + d, 0), Math.max(n - 1, 0));
    this.listScroll.scroll_to_item(this.cursor);
    this.loadPreview(cx, true);
    cx.notify();
  }

  loadPreview(cx, reveal = false) {
    this.graph.configure(this.repo.root, this.visible(), this.current(), cx, reveal, this.repo.machine);
  }

  review() {
    const r = this.current();
    if (!r) return;
    openOverlay({ mod: "review", kind: "dialog", width: 0.94, height: 0.9,
      props: { folder: r.path || this.repo.top, machine: this.repo.machine, target: rowRef(r), def: this.def } });
    this.close();
  }

  selectRef(key, cx) {
    const at = this.visible().findIndex((r) => rowKey(r) === key);
    if (at < 0) return;
    this.move(at - this.cursor, cx);
  }

  startFilter(cx) {
    this.filtering = true;
    this.filter.focus();
    cx.notify();
  }

  stopFilter(clear, cx) {
    this.filtering = false;
    if (clear) this.filter.set_value("");
    this.handle.focus();
    cx.notify();
  }

  listKey(key, cx) {
    if (!this.repo) return ["escape", "q"].includes(key) && this.close();
    switch (key) {
      case "j": case "down": return this.move(1, cx);
      case "k": case "up": return this.move(-1, cx);
      case "g": case "home": return this.move(-this.rows.length, cx);
      case "G": case "end": return this.move(this.rows.length, cx);
      case "R": return this.review();
      case "p": return this.pullCurrent(cx);
      case "P": return this.pushCurrent(cx);
      case "c": return this.openCommit(cx);
      case "f": return this.fetchAll(cx);
      case "z": return this.toggleCompact(cx);
      case "/": return this.startFilter(cx);
      case "enter": return this.open(cx);
      case "n": return this.openNew(cx);
      case "m": return this.openAction("merge", cx);
      case "a": return this.openAction("adopt", cx);
      case "x": case "d": case "X":
        this.removeBranch = key === "X";
        return this.openAction("remove", cx);
      case "q": return this.close();
    }
  }

  toggleCompact(cx) {
    this.graph.toggleCompact(cx);
    cx.notify();
  }

  showHelp(on, cx) {
    this.help = on;
    if (!on && this.view === "new") this.setField(this.field);
    else this.handle.focus();
    cx.notify();
  }

  // The local branch that tracks a remote row: opening the remote row opens it.
  tracker(r) {
    return r?.remote ? this.rows.find((l) => !l.remote && l.branch === r.branch && l.upstream === rowName(r)) : null;
  }

  open(cx) {
    const r = this.tracker(this.current()) ?? this.current();
    if (!r) return;
    if (r.path) {
      this.showCheckout(r);
      return this.close();
    }
    if (r.remote && this.names.local.has(r.branch)) return this.openNew(cx, true);
    this.launch({ branch: r.branch, base: r.remote ? rowRef(r) : this.def, remote: r.remote, prompt: "" }, cx);
  }

  // Shows the space of a checkout, or opens one.
  showCheckout(r) {
    const c = this.checkoutCommand(r);
    run(c.name, c.args);
  }

  checkoutCommand(r) {
    return r.spaces.length ? { name: "space.select", args: { id: r.spaces[0] } }
      : { name: "space.new", args: { folder: r.path, machine: this.repo.machine ?? "" } };
  }

  // ---------------------------------------------------------------- new

  restoreForm() {
    const prefs = store("prefs", { agent: "", agents: {} });
    this.agent = AGENT_KINDS.includes(prefs.agent) ? prefs.agent : AGENT_KINDS[0];
    this.selections = Object.fromEntries(AGENT_KINDS.map((k) => [k, this.validSelection(prefs.agents?.[k] ?? {}, k)]));
    this.base.set_value(this.names.names.includes(this.repo.base) ? this.repo.base : this.names.names[0] ?? "");
    const d = store("draft", null);
    if (!d?.prompt) return;
    const sameRepo = d.repo === this.repo.root && (d.machine ?? null) === (this.repo.machine ?? null);
    this.createFromBase = sameRepo && Boolean(d.createFromBase);
    this.prompt.set_value(d.prompt);
    this.branch.set_value(d.branch ?? "");
    if (AGENT_KINDS.includes(d.agent)) {
      this.agent = d.agent;
      this.selections[d.agent] = this.validSelection(d, d.agent);
    }
    if (d.base && sameRepo && this.names.names.includes(d.base)) this.base.set_value(d.base);
  }

  // Model option keys include the provider; saved selections keep the native IDs.
  options(field, kind = this.agent, sel = this.selections?.[kind] ?? {}) {
    if (field === "base" || field === "branch") return (field === "branch" ? [...this.names.local] : this.names.names)
      .map((name) => ({ value: name, label: name.replace(/^refs\/remotes\//, "") }));
    if (field === "workspace") {
      return spaces().map((s) => ({ value: s.id, label: s.machine ? `${s.name} · ${s.machine}` : s.name, space: s }));
    }
    if (field === "agent") return AGENT_KINDS.map((k) => ({ value: k, label: AGENT_NAMES[k] ?? k }));
    if (kind === "opencode") {
      const providers = this.opencode ?? [];
      if (field === "model") return providers.flatMap((p) => p.models.map((m) => ({
        value: JSON.stringify([p.id, m.id]), label: m.name, provider: p.id, model: m.id,
        group: providers.length > 1 ? p.name : "",
      })));
      const models = providers.find((p) => p.id === sel.provider)?.models ?? [];
      const variants = models.find((m) => m.id === sel.model)?.variants ?? [];
      return field === "effort" && variants.length ? [{ value: "", label: "Default" }, ...variants.map((v) => ({ value: v, label: v }))] : [];
    }
    const opts = this.cfg.agents[kind] ?? {};
    const list = field === "model" ? opts.models : field === "effort" ? opts.efforts : null;
    return (list ?? []).map((v) => ({ value: v, label: v }));
  }

  choiceValue(field) {
    if (field === "base") return this.base.value().trim();
    if (field === "branch") return this.branch.value().trim();
    if (field === "workspace") return this.workspace;
    if (field === "agent") return this.agent;
    const sel = this.selections[this.agent];
    return field === "model" && this.agent === "opencode" ? JSON.stringify([sel.provider, sel.model]) : sel[field];
  }

  choiceRows(field) {
    const opts = this.choiceOptions(field);
    return opts.flatMap((o, n) => o.group && o.provider !== opts[n - 1]?.provider
      ? [{ value: `group:${o.provider}`, label: o.group, heading: true }, o] : [o]);
  }

  scrollChoice(field) {
    const value = this.choiceOptions(field)[this.choiceAt]?.value;
    this.choiceScroll.scroll_to_item(Math.max(0, this.choiceRows(field).findIndex((o) => !o.heading && o.value === value)));
  }

  choiceOptions(field) {
    const query = this.dropdown === field ? (field === "branch" ? this.branch.value().trim().toLowerCase() : this.choiceQuery) : "";
    return this.options(field).filter((o) => !query || fuzzy(`${o.label} ${o.group ?? ""} ${o.value}`, query));
  }

  filterChoices(cx) {
    this.choiceQuery = this.choiceSearch.value().trim().toLowerCase();
    this.choiceAt = 0;
    if (this.dropdown) this.scrollChoice(this.dropdown);
    cx.notify();
  }

  // Keep a valid provider/model pair and reset effort only if it is not offered.
  validSelection(s, kind) {
    const out = { provider: "" };
    if (kind === "opencode") {
      const models = this.options("model", kind);
      const model = models.find((m) => m.provider === s?.provider && m.model === s?.model)
        ?? models.find((m) => m.provider === s?.provider) ?? models[0];
      out.provider = model?.provider ?? "";
      out.model = model?.model ?? "";
    }
    for (const f of kind === "opencode" ? ["effort"] : ["model", "effort"]) {
      const values = this.options(f, kind, out).map((o) => o.value);
      out[f] = values.includes(s?.[f]) ? s[f] : values[0] ?? "";
    }
    return out;
  }

  // The last agent, and each agent's provider, model and effort: the next form starts there.
  savePrefs() {
    if (!this.selections) return;
    const agents = { ...this.selections };
    // Before OpenCode's list loads, its choice is not known yet: keep the saved one.
    if (!this.opencode) agents.opencode = store("prefs", {}).agents?.opencode ?? agents.opencode;
    localStorage.setItem("prefs", JSON.stringify({ agent: this.agent, agents }));
  }

  saveDraft() {
    if (!this.repo || !this.selections) return;
    const prompt = this.prompt.value();
    if (!prompt.trim()) return localStorage.removeItem("draft");
    const base = this.base.value().trim();
    localStorage.setItem("draft", JSON.stringify({
      agent: this.agent, ...this.selections[this.agent], prompt, branch: this.branch.value().trim(),
      base: base !== this.repo.base ? base : "", repo: this.repo.root, machine: this.repo.machine,
      createFromBase: Boolean(this.createFromBase),
    }));
  }

  openNew(cx, fromRemote = false) {
    if (!this.selections) return;
    const r = this.current();
    this.createFromBase = fromRemote || (Boolean(this.createFromBase) && Boolean(this.prompt.value().trim()));
    if (r?.branch && (fromRemote || !this.prompt.value().trim())) this.base.set_value(r.remote ? rowRef(r) : r.branch);
    if (fromRemote) this.branch.set_value(uniqueName(r.branch, (name) => this.names.local.has(name) || this.names.remote.has(name)));
    this.view = "new";
    this.setMessage("", false);
    this.setField(this.fields().indexOf("prompt"));
    cx.notify();
  }

  // Tab follows the composer, then the branch settings below it.
  fields() {
    const shown = (f) => f === "agent" || (this.agent === "opencode" && f === "model") || this.options(f).length > 0;
    return ["workspace", "prompt", ...CHOICES.filter((f) => !["workspace", "branch", "base"].includes(f) && shown(f)), ...(this.canStart() ? ["launch"] : []), "branch", "base"];
  }

  setField(i) {
    this.dropdown = null;
    const fields = this.fields();
    this.field = (i + fields.length) % fields.length;
    const f = fields[this.field];
    if (f === "prompt") this.prompt.focus();
    else if (f === "branch") this.branch.focus();
    else this.choiceHandles[f].focus();
  }

  selectWorkspace(value, cx) {
    if (this.busy) return;
    if (value === this.workspace) return this.showChoice("workspace", false, cx);
    this.dropdown = null;
    this.busy = "Loading workspace…";
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const machine = spaces().find((s) => s.id === value)?.machine ?? null;
        const repo = await detectRepo(callerFolder(value), machine);
        if (!repo) throw new Error("Cannot read this workspace's Git repository. Check its folder and machine connection.");
        const [names, fast] = await Promise.all([loadBranches(repo.root, machine), loadRows(repo.root, false, machine, false)]);
        if (fast.error) throw new Error(fast.error);
        const list = cachedStatus(repo, fast);
        this.repo = repo;
        this.machine = machine;
        this.opencode = this.cachedModels();
        this.opencodeError = "";
        this.names = names;
        this.workspace = value;
        if (!this.selections) this.restoreForm();
        this.view = "new";
        this.rows = [];
        this.filter.set_value("");
        this.setRows(list.def, attach(list.rows, machine));
        this.base.set_value(names.names.includes(repo.base) ? repo.base : names.names[0] ?? "");
        this.saveDraft();
        this.setMessage("", false);
        this.setField(this.fields().indexOf("workspace"));
        this.refreshOpencode(cx);
        cx.spawn(async (cx) => {
          await this.reload(cx);
          if (this.repo === repo) this.autoFetch(cx);
        });
      } catch (e) {
        this.setMessage(String(e.message ?? e), false);
      }
      this.busy = null;
      cx.notify();
    });
  }

  pickChoice(field, value, cx) {
    if (this.busy) return;
    const option = this.options(field).find((o) => o.value === value);
    if (!option) return;
    if (field === "workspace") return this.selectWorkspace(value, cx);
    if (field === "agent") this.agent = value;
    else if (field === "base") this.base.set_value(value);
    else if (field === "branch") {
      this.branchPicked = value;
      this.branch.set_value(value);
    } else {
      const sel = this.selections[this.agent];
      if (field === "model" && this.agent === "opencode") Object.assign(sel, { provider: option.provider, model: option.model });
      else sel[field] = value;
      this.selections[this.agent] = this.validSelection(sel, this.agent);
    }
    // The fields may change with the agent: keep the cursor on this one.
    this.field = Math.max(this.fields().indexOf(field), 0);
    this.savePrefs();
    this.saveDraft();
    this.dropdown = null;
    (field === "branch" ? this.branch : this.choiceHandles[field]).focus();
  }

  showChoice(field, open, cx) {
    this.field = this.fields().indexOf(field);
    if (field === "branch") {
      this.dropdown = open ? field : null;
      this.choiceAt = -1;
      if (open) this.choiceScroll.scroll_to_item(0);
      this.branch.focus();
      return cx.notify();
    }
    this.dropdown = open && this.options(field).length ? field : null;
    this.choiceQuery = "";
    this.choiceSearch.set_value("");
    const value = this.choiceValue(field);
    this.choiceAt = Math.max(0, this.options(field).findIndex((o) => o.value === value));
    if (this.dropdown) this.scrollChoice(field);
    (this.dropdown ? this.choiceSearch : this.choiceHandles[field]).focus();
    cx.notify();
  }

  choiceKey(key, cx) {
    const field = this.dropdown;
    if (!field) return;
    const opts = this.choiceOptions(field);
    if (key === "escape") this.showChoice(field, false, cx);
    else if (key === "tab" || key === "shift-tab") {
      this.tab(key === "tab" ? 1 : -1, cx);
    }
    else if (key === "enter" || key === "space") this.pickChoice(field, opts[this.choiceAt]?.value, cx);
    else {
      this.choiceAt = key === "home" ? 0 : key === "end" || (key === "up" && this.choiceAt < 0) ? opts.length - 1
        : Math.max(0, Math.min(opts.length - 1, this.choiceAt + (key === "down" ? 1 : -1)));
      this.scrollChoice(field);
    }
    cx.notify();
  }

  tab(step, cx) {
    const focused = this.fields().findIndex((f) => this.choiceHandles[f]?.is_focused());
    this.setField((focused >= 0 ? focused : this.field) + step);
    cx.notify();
  }

  branchKey(key, cx) {
    if (this.busy) return;
    if (this.dropdown !== "branch") {
      if (key === "enter") return;
      this.showChoice("branch", true, cx);
    }
    this.choiceKey(key, cx);
  }

  newKey(key, cx) {
    const f = this.fields()[this.field];
    const choice = CHOICES.includes(f);
    switch (key) {
      case "down": case "up": case "space": case "enter":
        if (choice) return this.showChoice(f, true, cx);
    }
  }

  // Without a task, the branch alone makes a worktree without an agent.
  canStart() {
    return !this.promptEmpty || !this.branchEmpty;
  }

  // Start comes before Branch in fields(): keep the cursor on its field when Start comes or goes.
  syncBranch() {
    const empty = !this.branch.value().trim();
    if (empty === this.branchEmpty) return;
    const name = this.fields()[this.field];
    this.branchEmpty = empty;
    this.field = Math.max(this.fields().indexOf(name), 0);
  }

  submitNew(cx) {
    if (this.busy) return;
    const prompt = this.prompt.value().trim() ? this.prompt.value() : "";
    const base = this.base.value().trim();
    if (!prompt && !this.branch.value().trim()) return this.fail("Enter a task or a branch.", cx);
    if (!base) return this.fail("The base is empty.", cx);
    if (!this.names.names.includes(base)) return this.fail("Select an existing base branch.", cx);
    if (this.createFromBase && this.names.local.has(this.branch.value().trim())) return this.fail("Choose an unused local branch name.", cx);
    const sel = this.selections[this.agent];
    this.savePrefs();
    this.launch({ prompt, base, branch: this.branch.value().trim(), createFromBase: this.createFromBase, agent: this.agent, sel }, cx);
  }

  fail(text, cx) {
    this.setMessage(text, false);
    cx.notify();
  }

  // The core owns creation, even when checking out a branch without an agent task.
  launch(spec, cx) {
    if (this.busy) return;
    this.busy = "Queuing the worktree…";
    const repo = this.repo;
    const mergeBase = this.rows.find((r) => r.remote && rowRef(r) === spec.base)?.branch ?? spec.base;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        await startCreation({ ...spec, mergeBase }, repo, this.cfg, this.workspace);
        if (spec.prompt) {
          this.draftSave?.cancel();
          this.prompt.set_value("");
          this.branch.set_value("");
          localStorage.removeItem("draft");
        }
        this.busy = null;
        this.close();
      } catch (error) {
        this.busy = null;
        this.fail(String(error.message ?? error), cx);
      }
    });
  }

  // ---------------------------------------------------------------- merge, remove

  openAction(view, cx) {
    const r = this.current();
    if (!r || r.pending) return;
    Object.assign(this, { view, sel: r, out: [], running: false, failed: false });
    this.setMessage("", false);
    if (view === "merge" && !refusal(r, view)) {
      this.target.set_value("");
      cx.spawn(async (cx) => {
        this.target.set_value((await mergeBase(this.repo.root, r.branch, this.repo.machine)) || this.def);
        this.target.focus();
        cx.notify();
      });
    } else this.handle.focus();
    cx.notify();
  }

  // The Remove view of the checkout that the popup was asked from.
  openRemove(cx) {
    const at = this.visible().findIndex((r) => r.path === this.repo.top);
    if (at < 0) return;
    this.cursor = at;
    this.openAction("remove", cx);
  }

  confirm(cx) {
    const r = this.sel;
    if (this.running || this.busy || refusal(r, this.view)) return;
    if (this.view === "remove" || this.view === "adopt") return this.remove(cx);
    if (this.view === "push") return this.runPush(r, true, cx);
    const target = this.target.value().trim();
    if (!target) return this.fail("The target is empty.", cx);
    this.running = true;
    this.handle.focus();
    cx.notify();
    // After a merge the main checkout is shown and the merged checkout's spaces close.
    // The tabs mod runs these when the task succeeds, also once the popup is closed.
    const repo = this.repo;
    const after = [this.checkoutCommand(this.rows.find((m) => m.main) ?? { path: repo.root, spaces: [] }),
      ...r.spaces.map((id) => ({ name: "space.close", args: { id, confirmed: true } }))];
    cx.spawn(async (cx) => {
      const res = await this.task(repo, { kind: "worktree-merge", title: `Merge · ${rowName(r)} into ${target}`,
        argv: ["wt", "-C", r.path, "merge", target, "--yes"], cwd: r.path, after }, (lines) => { this.out = lines; cx.notify(); });
      this.running = false;
      if (!res.ok) {
        this.failed = true;
        if (!this.out.length) this.out = res.err.split("\n");
        return this.fail(`wt failed with exit code ${res.code}.`, cx);
      }
      this.close();
    });
  }

  // The popup goes back to the list once the removal (or adoption) starts. After it
  // succeeds, the removed checkout's spaces close; the main checkout is shown first if
  // the popup came from the removed checkout, or always for an adoption.
  remove(cx) {
    const r = this.sel, repo = this.repo, adopt = this.view === "adopt";
    const main = this.rows.find((m) => m.main);
    const after = [];
    if (adopt || (r.path && r.path === repo.top)) after.push(this.checkoutCommand(main ?? { path: repo.root, spaces: [] }));
    for (const id of r.spaces) after.push({ name: "space.close", args: { id, confirmed: true } });
    const [doing, done, verb] = adopt ? ["Adopting", "Adopted", "adopt"] : ["Removing", "Removed", "remove"];
    this.running = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const task = await (adopt ? startAdoption(r, repo, main?.path ?? repo.root, after, this.workspace) : startRemoval(r, repo, this.removeBranch, after, this.workspace));
        this.running = false;
        this.back(cx);
        const progress = this.progress = `${doing} ${rowName(r)}…`;
        cx.notify();
        let lines = [];
        const code = await Job.watch(task, (l) => { lines = l; }).catch(() => 1);
        if (this.progress === progress) this.progress = null;
        if (this.repo !== repo) return cx.notify();
        const why = brief(lines.join("\n"));
        this.setMessage(code === 0 ? `${done} ${rowName(r)}.` : `Cannot ${verb} ${rowName(r)} (exit code ${code})${why ? `: ${why}` : "."}`, code === 0);
        await this.reload(cx);
        cx.notify();
      } catch (e) {
        this.running = false;
        this.failed = true;
        this.fail(String(e.message ?? e), cx);
      }
    });
  }

  back(cx) {
    if (this.busy || this.running) return;
    if (this.view === "new") this.saveDraft();
    this.view = "list";
    this.failed = false;
    this.setMessage("", false);
    this.handle.focus();
    cx.spawn(async (cx) => this.reload(cx));
    cx.notify();
  }

  // ---------------------------------------------------------------- keys

  // Keys while no text field has the keyboard. Tab comes as an action.
  key(e, cx) {
    const graphFocus = this.view === "list" && this.graph.focused;
    const previewFocus = this.view === "commit" && this.previewHandle.is_focused();
    if (!this.handle.is_focused() && !graphFocus && !previewFocus && !Object.values(this.choiceHandles).some((h) => h.is_focused())) return;
    // A printable key by its character, so G, X and / work on every keyboard layout.
    const m = e.modifiers;
    const typed = e.key_char?.length === 1 && e.key_char > " " && !m.control && !m.alt && !m.platform;
    const key = typed ? e.key_char : e.keystroke;
    if (key === "?" || (this.help && key === "q")) return this.showHelp(!this.help, cx);
    if (this.help || this.busy || key === "tab" || key === "shift-tab" || key === "escape") return;
    // A focused pane keeps its navigation keys; every other key acts as in the list.
    if (graphFocus && this.graph.key(key, cx)) return;
    if (previewFocus) {
      const step = { j: 1, down: 1, k: -1, up: -1, g: -Infinity, G: Infinity, "ctrl-d": 10, "ctrl-u": -10 }[key];
      if (step) {
        this.fileCursor = Math.max(0, Math.min(this.summary.length - 1, this.fileCursor + step));
        this.previewScroll.scroll_to_item(this.fileCursor);
        cx.notify();
      }
      return;
    }
    if (graphFocus && ["enter", "g", "G", "home", "end"].includes(key)) return;
    if (this.message && !this.failed) this.message = "";
    const field = this.fields()[this.field];
    if (this.view === "new" && CHOICES.includes(field) && typed && !this.dropdown) {
      this.showChoice(field, true, cx);
      this.choiceSearch.set_value(e.key_char);
      return this.filterChoices(cx);
    }
    if (!this.repo && this.choiceHandles.workspace.is_focused()) return this.newKey(key, cx);
    if (this.view === "list") this.listKey(key, cx);
    else if (this.view === "new") this.newKey(key, cx);
    else if (this.failed) { if (key === "enter") this.back(cx); }
    else if (this.running) return;
    else if (this.view === "remove" && ["enter", "y", "x", "d", "X"].includes(key)) this.confirm(cx);
    else if (this.view === "adopt" && ["enter", "y", "a"].includes(key)) this.confirm(cx);
    else if (this.view === "push" && ["enter", "y"].includes(key)) this.confirm(cx);
    else if (["remove", "adopt", "push"].includes(this.view) && key === "n") this.back(cx);
    cx.notify();
  }

  tabKey(step, cx) {
    if (this.busy || this.help) return;
    if (this.view === "new") return this.tab(step, cx);
    if (this.view === "commit" && !refusal(this.sel, "commit")) {
      if (this.previewHandle.is_focused()) this.commitMsg.focus();
      else this.previewHandle.focus();
      return cx.notify();
    }
    if (this.view === "list") {
      if (this.filtering) this.stopFilter(false, cx);
      const handles = [this.handle, this.graph.handle, ...(this.graph.details ? [this.graph.detailsHandle] : [])];
      const at = Math.max(0, handles.findIndex((h) => h.is_focused()));
      handles[(at + step + handles.length) % handles.length].focus();
      cx.notify();
    }
  }

  escape(cx) {
    if (this.help) return this.showHelp(false, cx);
    // A running action goes on without the popup.
    if (this.watching) return this.close();
    if (this.busy || this.running) return;
    if (this.dropdown) return this.showChoice(this.dropdown, false, cx);
    if (this.view === "list" && this.filtering) return this.stopFilter(true, cx);
    if (this.view === "list" && this.graph.details) { this.graph.details = null; this.graph.handle.focus(); return cx.notify(); }
    if (this.view === "list") return this.close();
    this.back(cx);
  }

  enter(cx) {
    if (this.help) return;
    if (this.view === "list" && this.filtering) return this.stopFilter(false, cx);
    if (this.view === "merge") return this.failed ? this.back(cx) : this.confirm(cx);
  }

  // ---------------------------------------------------------------- view

  render() {
    this.graph.enabled = this.view === "list";
    const t = theme();
    const ui = this.ui(t);
    let body;
    if (this.help) body = this.helpView(t, ui);
    else if (this.repo === undefined) body = this.emptyView(t, "Looking for the repository…", true);
    else if (!this.repo) body = v_flex().size_full().gap(16)
      .child(div().w(240).child(this.choiceView("workspace", true, t)))
      .child(this.emptyView(t, `Not a Git repository: ${callerFolder(this.workspace) ?? "no folder"}`));
    else if (this.view === "new") body = this.formView(t, ui);
    else if (this.view === "commit") body = this.commitView(t, ui);
    else if (this.view !== "list") body = this.actionView(t, ui);
    else body = this.listView(t, ui);

    return v_flex()
      .id("worktrees")
      .key_context("Worktrees")
      .track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .on_action("wt_escape", (_e, cx) => this.escape(cx))
      .on_action("wt_enter", (_e, cx) => this.enter(cx))
      .on_action("wt_launch", (_e, cx) => {
        if (this.help) return;
        if (this.view === "new") this.submitNew(cx);
        else if (this.view === "commit") this.submitCommit(cx);
      })
      .on_action("wt_generate", (_e, cx) => this.generateMessage(cx))
      .on_action("wt_prompt_paste", (_e, cx) => {
        const text = cx.read_from_clipboard();
        if (text !== undefined) (this.view === "commit" ? this.commitMsg : this.prompt).replace(text);
      })
      .on_action("wt_newline", () => (this.view === "commit" ? this.commitMsg : this.prompt).replace("\n"))
      .on_action("wt_tab", (_e, cx) => this.tabKey(1, cx))
      .on_action("wt_shift_tab", (_e, cx) => this.tabKey(-1, cx))
      .on_action("wt_down", (_e, cx) => this.move(1, cx))
      .on_action("wt_up", (_e, cx) => this.move(-1, cx))
      .when(true, (el) => {
        for (const key of ["up", "down", "enter"]) {
          el = el.on_action(`wt_branch_${key}`, (_e, cx) => this.branchKey(key, cx));
        }
        for (const key of CHOICE_KEYS) {
          el = el.on_action(`wt_choice_${key.replace("-", "_")}`, (_e, cx) => this.choiceKey(key, cx));
        }
        return el;
      })
      .size_full()
      .bg(t.popover)
      .text_size(13)
      .text_color(t.foreground)
      .child(this.header(t, ui))
      .child(v_flex().flex_1().min_h(0).px(20).py(16).child(body))
      .child(this.footer(t, ui));
  }

  // Small parts that every view draws the same way (ui.js, as in the other dialogs).
  ui(t) {
    // kind: "primary", "danger" or "" (a plain button).
    const btn = (id, label, key, click, kind = "", disabled = false) => {
      const action = this.view === "new" && id === "launch";
      return button(t, `btn-${id}`, label, click, { kind, key, disabled, focus: action ? this.choiceHandles[id] : null });
    };
    return { kbd: (text, color, bg) => kbd(t, text, color, bg), button: btn, badge: (text, color, icon) => badge(t, text, color, icon) };
  }

  header(t, ui) {
    const title = this.help ? "Keys" : { list: "Git", new: "New worktree", merge: "Merge worktree", adopt: "Adopt worktree", remove: "Remove worktree", commit: "Commit", push: "Push rejected" }[this.view] ?? "Git";
    const icon = this.help ? OWN("keyboard") : { new: ICON("plus"), merge: ICON("git-compare"), adopt: ICON("circle-check"), remove: ICON("archive"), commit: OWN("git-commit"), push: OWN("upload") }[this.view] ?? ICON("git-branch");
    const where = this.repo ? [svg(ICON("folder")).size(12), div().truncate().child(this.repo.machine ? `${this.repo.name} · ${this.repo.machine}` : this.repo.name),
      div().text_color(t.dim).child("·"), svg(ICON("branch")).size(12), div().truncate().child(this.repo.base)] : [];
    const fetch = [];
    if (this.repo && this.view === "list" && !this.help) {
      if (this.fetched) fetch.push(div().text_size(11.5).text_color(t.dim).child(`Fetched ${new Date(this.fetched).toLocaleString()}`));
      fetch.push(iconButton(t, "wt-fetch", refreshIcon(Boolean(this.fetching)), "Fetch all remotes", (_e, cx) => this.fetchAll(cx), { disabled: Boolean(this.fetching) }));
    }
    return header(t, { id: "wt", icon, title, subtitle: h_flex().min_w(0).gap(6).items_center().children(where), actions: fetch,
      close: (cx) => this.escape(cx), closeTip: "Back or close (Esc)", closeDisabled: Boolean((this.busy || this.running) && !this.watching) });
  }

  // The status on the left; on the right, the key that lists every key.
  footer(t, ui) {
    // The fetch on open shows only on the Fetch button: the list is already usable.
    // Work in progress: muted with a spinner. Done: muted. Failed: red with an x.
    const loading = this.progress || (this.fetching === "manual" ? "Fetching remotes…" : "");
    const error = this.message && !this.ok;
    const text = this.busy || (error ? this.message : loading || this.message);
    const spinning = Boolean(this.busy || (!error && loading));
    return footer(t, { id: "wt", status: text || "", busy: spinning, error: Boolean(text) && !spinning && Boolean(error),
      help: { open: this.help, toggle: (cx) => this.showHelp(!this.help, cx) } });
  }

  // Every key, by place: the current view's section first.
  helpView(t, ui) {
    const here = this.view === "list" ? "list" : this.view === "new" ? "new" : this.view === "commit" ? "commit" : "confirm";
    return keyList(t, "wt-help-list", HELP, here);
  }

  emptyView(t, text, busy = false) {
    return busy ? loading(t, text) : empty(t, text, ICON("git-branch"));
  }

  // ---------------------------------------------------------------- list view

  listView(t, ui) {
    const rows = this.visible();
    const filter = search(t, Input.new(this.filter).flex_1().h(30).text_color(t.foreground), { on: this.filtering }).key_context("WtFilter");
    const list = v_flex().flex_1().min_h(0).relative()
      .child(v_virtual_list("wt-rows", rows.length, 40, (i) => rowKey(rows[i]),
        (range) => rows.slice(range.start, range.end).map((r, i) => this.rowView(r, range.start + i === this.cursor, t, ui)))
        .track_scroll(this.listScroll)
        .role("list_box").accessibility_label("Worktrees and branches")
        .on_item_click((key, cx) => {
          const i = rows.findIndex((r) => rowKey(r) === key);
          if (i < 0) return;
          if (this.filtering) this.stopFilter(false, cx);
          this.handle.focus();
          this.move(i - this.cursor, cx);
        })
        .size_full())
      .child(Scrollbar.vertical("wt-rows").absolute().inset_0());
    // Two cards side by side. Not h_resizable: its drag handle draws a line between them.
    const listBody = rows.length ? list : v_flex().flex_1().min_h(0)
      .child(this.rows.length ? empty(t, "No branch matches.", ICON("search")) : this.rowsLoaded ? empty(t, "No branches yet.", ICON("git-branch")) : loading(t, "Reading the branches…"));
    // The search box sits in the card's bar as a row sits in the list: 6 px from the card's
    // edges, 10 px inner padding, 8 px corners.
    const graphFocus = this.graph.focused;
    const left = card(t, !graphFocus).flex_none().w(390).h_full()
      .child(cardBar(t).px(6).child(filter.flex_1().h(32)))
      .child(v_flex().flex_1().min_h(0).p(6).child(listBody));

    const preview = card(t, graphFocus).flex_1().min_w(0).h_full().py(6).child(this.graph.render(t));
    return h_flex().size_full().min_h(0).gap(12).child(left).child(preview);
  }

  rowView(r, selected, t, ui) {
    const [icon, tone] = r.main ? ["monitor", t.accent] : r.remote ? ["server", t.dim] : !r.path ? ["branch", t.dim] : ["git-branch", t.accent];
    const sub = (r.main ? "main checkout" : r.remote ? `remote · ${r.remote}` : !r.path ? "branch, no worktree" : r.spaces.length ? "worktree · open" : "worktree") + (r.upstream ? ` · ${r.upstream}` : "");
    return h_flex().h(40).px(10).gap(10).items_center().rounded(8)
      .role("list_box_option").aria_selected(selected).accessibility_label(`${rowName(r)}; ${sub}${r.dirty ? "; uncommitted changes" : ""}`)
      .when(selected, (el) => el.bg(t.selected))
      .when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
      .child(div().flex_none().size(26).rounded(7).bg(alpha(tone, 0.14)).flex().items_center().justify_center()
        .child(svg(ICON(icon)).size(14).text_color(tone)))
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().text_size(13).text_color(r.path || selected ? t.foreground : t.muted).when(selected, (el) => el.font_medium()).child(rowName(r)))
        .child(div().truncate().text_size(11).text_color(t.dim).child(sub)))
      .when(r.ahead > 0, (el) => el.child(ui.badge(`↑${r.ahead}`, t.ansi2)))
      .when(r.behind > 0, (el) => el.child(ui.badge(`↓${r.behind}`, t.ansi1)))
      .when(r.dirty, (el) => el.child(svg("mods/git/pencil.svg").size(14).flex_none().text_color(t.ansi3).accessibility_label("Uncommitted changes")))
      .when(r.pr > 0, (el) => el.child(ui.badge(`#${r.pr}`, prColor(r, t), "git-compare")));
  }

  // ---------------------------------------------------------------- new view

  // The kit owns dropdown semantics and focus; the list owns its highlight.
  choiceView(f, on, t) {
    const editable = f === "branch";
    const opts = this.options(f);
    const matches = this.dropdown === f ? this.choiceOptions(f) : [];
    const value = this.choiceValue(f);
    const i = opts.findIndex((o) => o.value === value);
    const loading = this.agent === "opencode" && ["model", "effort"].includes(f) && !this.opencode;
    const label = opts[i]?.label ?? (loading ? (this.opencodeError ? "Unavailable" : "Loading…") : "Default");
    const rows = this.dropdown === f ? this.choiceRows(f) : [];
    const sizes = rows.map((o) => o.heading ? 24 : 32);
    const height = Math.max(32, Math.min(sizes.reduce((sum, h) => sum + h, 0), 256));
    const harnessIcon = (kind) => (kind === "opencode" ? svg(`icons/${kind}.svg`) : image(`icons/${kind}.svg`)).size(15).flex_none();
    const ps = f === "workspace" ? panes() : [];
    const workspaceIcon = (option) => projectMark(option?.space, 18, t, placeOf(option?.space, ps));
    const trigger = h_flex().id(`wt-${f}-value`).w_full().h(32).px(8).gap(6).items_center().rounded(7).border(1)
      .when(editable, (el) => el.key_context("WtBranch"))
      .when(!editable && this.dropdown === f, (el) => el.key_context("WtChoice"))
      .border_color(on ? t.accent : t.border).bg(on ? t.raised : t.background)
      .when(f === "workspace" && !on, (el) => el.border_color("#00000000").bg("#00000000"))
      .on_size_change((size) => { this.choiceWidths[f] = size.width / (settings().zoom || 1); })
      .on_hover((hovered) => { this.choiceOver = hovered ? f : null; })
      .cursor_pointer().hover((s) => s.border_color(t.accent))
      .on_click((_e, cx) => { if (this.dropdown !== f) this.showChoice(f, true, cx); })
      .accessibility_label(`${LABELS[f]}: ${label}`)
      .tooltip(`${LABELS[f]}: ${label}${opts[i]?.group ? ` · ${opts[i].group}` : ""}`)
      .when(f === "agent", (el) => el.child(harnessIcon(value)))
      .when(f === "workspace", (el) => el.child(workspaceIcon(opts[i])))
      .when(editable || this.dropdown === f, (el) => el.child(Input.new(editable ? this.branch : this.choiceSearch).flex_1().min_w(0).h(28).accessibility_label(LABELS[f]).text_color(t.foreground)))
      .when(!editable && this.dropdown !== f, (el) => el.child(div().flex_1().min_w(0).truncate().text_color(t.foreground).child(label)))
      .when(editable && i >= 0, (el) => el.child(div().text_size(11).text_color(t.ansi3).child("exists")))
      .when(this.dropdown !== f && Boolean(opts[i]?.group), (el) => el.child(div().max_w(100).truncate().text_size(11).text_color(t.muted).child(opts[i].group)))
      .child(svg(ICON("chevron-down")).size(14).flex_none().text_color(t.muted));
    const list = v_flex().id(`wt-${f}-options`)
      .w(Math.max(this.choiceWidths[f] ?? 300, f === "model" ? 320 : 180)).h(height + 8).mt(4).p(4).rounded(8)
      .bg(t.popover).border(1).border_color(t.border).shadow_lg().role("list_box")
      .on_mouse_down_out((_e, cx) => { if (this.choiceOver !== f) this.showChoice(f, false, cx); })
      .when(!rows.length, (el) => el.child(div().h(32).px(8).py(7).text_color(t.muted).child(editable ? "New branch name" : "No matches")))
      .when(Boolean(rows.length), (el) => el.child(v_virtual_list(`wt-${f}-list`, rows.length, sizes, (n) => rows[n].value, (range) => rows.slice(range.start, range.end).map((o, n) => {
        const at = range.start + n;
        if (o.heading) return div().h(24).px(8).pt(5).text_size(11).font_medium().text_color(t.muted).child(o.label);
        return h_flex().id(`wt-${f}-option-${at}`).h(32).px(8).gap(8).items_center().rounded(4).cursor_pointer()
          .role("list_box_option").aria_selected(o.value === value).accessibility_label(o.group ? `${o.group}: ${o.label}` : o.label)
          .when(o.value === matches[this.choiceAt]?.value, (el) => el.bg(t.selected).aria_active_descendant())
          .hover((s) => s.bg(t.hover))
          .when(f === "agent", (el) => el.child(harnessIcon(o.value)))
          .when(f === "workspace", (el) => el.child(workspaceIcon(o)))
          .child(div().flex_1().truncate().child(o.label))
          .when(o.value === value, (el) => el.child(svg(ICON("check")).size(14).text_color(t.accent)));
      })).on_item_click((value, cx) => { this.pickChoice(f, value, cx); cx.notify(); })
        .track_scroll(this.choiceScroll).w_full().h(height)));
    return Combobox.new(`wt-${f}`).flex_1().min_w(0)
      .open(this.dropdown === f).track_focus(this.choiceHandles[f])
      .on_open_change((open, cx) => this.showChoice(f, open, cx))
      .child(Popup.new(`wt-${f}-popup`, trigger).w_full().when(this.dropdown === f, (el) => el.content(list)));
  }

  formView(t, ui) {
    this.promptEmpty = !this.prompt.value().trim();
    this.syncBranch();
    const fields = this.fields();
    const on = (f) => fields[this.field] === f;
    const row = (f, control) => v_flex().flex_1().min_w(0).gap(6)
      .child(div().text_size(11.5).text_color(on(f) ? t.foreground : t.muted).child(LABELS[f]))
      .child(control);
    const choices = fields.filter((f) => CHOICES.includes(f) && !["workspace", "branch", "base"].includes(f));
    const opencodeNote = this.agent === "opencode" && this.opencodeError ? this.opencodeError : "";
    return v_flex().size_full().max_w(900).mx_auto().justify_center().gap(16)
      .child(v_flex().flex_1().min_h(160).max_h(320).rounded(10).border(1).border_color(on("prompt") ? t.accent : t.input).bg(t.background)
        .child(h_flex().flex_none().px(10).pt(10)
          .child(div().w(240).child(this.choiceView("workspace", on("workspace"), t))))
        .child(div().key_context("WtPrompt").flex_1().min_h(0).px(16).py(14)
          .child(Textarea.new(this.prompt).size_full().accessibility_label(LABELS.prompt).text_color(t.foreground)))
        .child(h_flex().flex_none().p(10).gap(8).items_center().children(choices.map((f) =>
          div().flex_1().min_w(0).when(f !== "model", (el) => el.flex_none().w(f === "agent" ? 160 : 120))
            .child(this.choiceView(f, on(f), t))))
          .child(ui.button("launch", "Start", "Ctrl ↵", (cx) => this.submitNew(cx), "primary", Boolean(this.busy) || !this.canStart()))))
      .when(Boolean(opencodeNote), (el) => el.child(div().text_size(11.5).text_color(t.blocked).child(opencodeNote)))
      .child(h_flex().flex_none().gap(16)
        .child(row("branch", this.choiceView("branch", on("branch"), t)))
        .child(row("base", this.choiceView("base", on("base"), t))));
  }

  // ---------------------------------------------------------------- merge, remove, push view

  // The selected row as a card: name, folder, ahead/behind, changes and PR.
  rowCard(t, ui, r) {
    return card(t).flex_row().flex_none().gap(12).items_center().p(14)
      .child(div().flex_none().size(34).rounded(9).bg(alpha(t.accent, 0.14)).flex().items_center().justify_center()
        .child(svg(ICON(r.path ? "git-branch" : "branch")).size(17).text_color(t.accent)))
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().font_semibold().child(rowName(r)))
        .child(div().truncate().text_size(11.5).text_color(t.dim).child(r.path || (r.remote ? `on ${r.remote}` : "no worktree"))))
      .when(r.ahead > 0, (el) => el.child(ui.badge(`↑${r.ahead}`, t.ansi2)))
      .when(r.behind > 0, (el) => el.child(ui.badge(`↓${r.behind}`, t.ansi1)))
      .when(r.dirty, (el) => el.child(ui.badge("uncommitted", t.ansi3, "square-pen")))
      .when(r.pr > 0, (el) => el.child(ui.badge(`#${r.pr}`, prColor(r, t), "git-compare")));
  }

  note(t, [text, color]) {
    return h_flex().flex_none().gap(10).items_center().px(12).py(9).rounded(8).bg(alpha(color, 0.1)).text_color(color)
      .child(svg(ICON(color === t.blocked ? "x" : "circle-check")).size(14).flex_none())
      .child(div().flex_1().child(text));
  }

  // Git's or wt's output, below the view.
  outView(t) {
    return card(t).id("wt-out").flex_1().min_h(0).p(12).overflow_y_scroll()
      .font_family(settings().font_family ?? "JetBrains Mono").text_size(11.5).text_color(t.muted)
      .children(this.out.slice(-300).map((l) => div().truncate().child(l || " ")));
  }

  actionView(t, ui) {
    const r = this.sel;
    const why = refusal(r, this.view);
    const notes = [];
    if (why) notes.push([why, t.blocked]);
    else if (this.view === "remove" && r.remote) {
      notes.push([`The branch ${r.branch} will be deleted from ${r.remote}, for everyone. Local branches and worktrees stay.`, t.blocked]);
    } else if (this.view === "remove") {
      notes.push([this.removeBranch ? `The worktree and the local branch will be removed. The branch on the remote stays.` : "The worktree will be removed. The branch stays.", t.muted]);
      if (r.dirty) notes.push(["Uncommitted changes will be lost.", t.blocked]);
      if ((!r.path && !r.remote && !r.merged) || (this.removeBranch && !r.merged)) notes.push(["Unmerged commits will be lost.", t.blocked]);
    } else if (this.view === "adopt") {
      const main = this.rows.find((m) => m.main);
      const from = main?.branch && main.branch !== r.branch ? `, which leaves ${main.branch}` : "";
      notes.push([`The worktree will be removed. The main checkout (${main?.path ?? this.repo.root}) will switch to ${r.branch}${from}.`, t.muted]);
      if (r.dirty) notes.push(["Uncommitted changes go with the branch: they are stashed, then applied in the main checkout.", t.muted]);
      if (main?.dirty) notes.push(["The main checkout has uncommitted changes. Git switches only if they do not conflict.", t.ansi3]);
      if (main?.busy) notes.push(["An agent is working in the main checkout.", t.ansi3]);
    } else if (this.view === "push") {
      notes.push([`The remote has commits that ${rowName(r)} does not have.`, t.blocked]);
      notes.push(["A force push with lease replaces them, but only if the remote did not change since your last fetch.", t.muted]);
    }
    return v_flex().size_full().gap(12)
      .child(this.rowCard(t, ui, r))
      .children(notes.map((n) => this.note(t, n)))
      .when(this.view === "merge" && !why, (el) => el.child(h_flex().flex_none().gap(14).items_center()
        .child(div().flex_none().w(76).text_size(12.5).text_color(t.muted).child("Into"))
        .child(h_flex().flex_1().h(36).px(10).items_center().rounded(8).border(1).border_color(t.accent).bg(t.background)
          .child(Input.new(this.target).flex_1().h(32).text_color(t.foreground)))))
      .when(this.out.length > 0, (el) => el.child(this.outView(t)));
  }

  // ---------------------------------------------------------------- commit view

  // The Generate button: an accent pill with a sparkles icon, a spinner while textgen runs.
  aiButton(t, ui) {
    const off = Boolean(this.busy || this.generating);
    return h_flex().id("btn-ai").flex_none().h(30).px(10).gap(7).items_center().rounded_full()
      .border(1).border_color(alpha(t.accent, 0.45)).bg(alpha(t.accent, 0.12)).text_color(t.accent).font_medium().text_size(12)
      .accessibility_label("Generate the commit message").tooltip("Write the message from the changes with textgen (Ctrl+G)")
      .when(off, (el) => el.opacity(this.generating ? 1 : 0.45))
      .when(!off, (el) => el.cursor_pointer().hover((s) => s.bg(alpha(t.accent, 0.2))).on_click((_e, cx) => this.generateMessage(cx)))
      .child(this.generating ? svg(ICON("spinner")).size(14).spin(900) : svg(OWN("sparkles")).size(14))
      .child(this.generating ? "Generating…" : "Generate")
      .when(!this.generating, (el) => el.child(ui.kbd("Ctrl G", t.accent, alpha(t.accent, 0.14))));
  }

  commitView(t, ui) {
    const r = this.sel;
    const why = refusal(r, "commit");
    const previewFocus = this.previewHandle.is_focused();
    const box = v_flex().flex_1().min_h(160).rounded(10).border(1).border_color(t.input).bg(t.background)
      .child(div().key_context("WtPrompt").flex_1().min_h(0).px(16).py(14)
        .child(Textarea.new(this.commitMsg).size_full().accessibility_label("Commit message").text_color(t.foreground)))
      .child(h_flex().flex_none().p(10).justify_end().child(this.aiButton(t, ui)));
    if (why) return v_flex().size_full().max_w(900).mx_auto().gap(12)
      .child(this.rowCard(t, ui, r))
      .child(this.note(t, [why, t.blocked]));
    const lines = this.summary;
    const files = card(t, previewFocus).flex_1().min_w(0).h_full()
      .on_mouse_down("left", (_e, cx) => { this.previewHandle.focus(); cx.notify(); })
      .child(cardBar(t).child(div().flex_1().font_medium().text_size(12.5).child("Changes to commit")))
      .child(v_flex().flex_1().min_h(0).track_focus(this.previewHandle).py(6)
        .child(v_virtual_list("wt-preview", lines.length, 24, String, (range) =>
          lines.slice(range.start, range.end).map((line, i) => div().h(24).px(12).truncate()
            .font_family(settings().font_family).text_size(12)
            .when(this.previewHandle.is_focused() && range.start + i === this.fileCursor, (el) => el.bg(t.selected))
            .child(line || "Nothing to commit.")))
          .track_scroll(this.previewScroll).size_full()));
    const left = card(t, !previewFocus).flex_none().w(420).h_full().gap(12).p(10)
      .child(this.rowCard(t, ui, r))
      .child(box)
      .when(this.out.length > 0, (el) => el.child(div().flex_none().h(140).child(this.outView(t))));
    return h_flex().size_full().min_h(0).gap(12).child(left).child(files);
  }
}
