// Shells: every terminal that runs without a pane of its own (sub-agents, processes that an
// agent or a shell started with `hc run`, the Git popup's tasks, automation runs), the
// OpenCode sub-agent sessions (children.js), and finished tasks still on record.
// Each one belongs to the tab its parent chain reaches, else to the space a launcher named
// (label `shells.space`), else to no place ("Everywhere"). No UI here.

import { closeOverlay, exec, hc, home, openOverlay, panes, run, setShared, shared, spaces, terminals } from "herdr";
import { modelOf } from "./children.js";

export const MOD = "shells";
// `opencode --session` terminals started to show an OpenCode sub-agent.
const VIEWER = "shells.session";
const RANK = { blocked: 0, failed: 1, working: 2, running: 2, ready: 3, idle: 4, done: 5, finished: 6 };

const live = (t) => t?.state === "live";

// What a terminal is called: a launcher's title, its name, else its command.
function nameOf(t) {
  if (t.labels?.["task.title"]) return t.labels["task.title"];
  if (t.name && !/^[a-z-]+-[a-z0-9]{6,}(-[a-z0-9]+)?$/.test(t.name)) return t.name;
  if (t.template) return t.template;
  if (t.program?.agent) return t.program.name;
  const argv = t.argv ?? [];
  return argv.length ? [argv[0].split("/").pop(), ...argv.slice(1, 4)].join(" ") : t.program?.name ?? t.address;
}

function statusOf(t) {
  const task = t.labels?.["task.state"];
  if (task === "failed") return "failed";
  if (task === "ready") return "ready";
  if (t.status === "error") return "blocked";
  if (t.status) return t.status;
  return "running";
}

// The pane that a parent chain reaches first, as its tab and space.
function placer() {
  const ps = panes(), all = terminals();
  const paneOf = new Map(ps.filter((p) => p.terminal).map((p) => [p.terminal, p]));
  const byAddress = new Map(all.map((t) => [t.address, t]));
  const tabSpace = new Map(spaces().flatMap((s) => s.tabs.map((tab) => [tab.id, s.id])));
  const place = (address) => {
    for (const seen = new Set(); address && !seen.has(address); address = byAddress.get(address)?.parent) {
      const p = paneOf.get(address);
      if (p) return { pane: p.pane, tab: p.tab, space: tabSpace.get(p.tab) ?? null };
      seen.add(address);
    }
    return null;
  };
  return { all, paneOf, byAddress, place };
}

const named = (labels) => (labels?.["shells.space"] ? { space: labels["shells.space"] } : null);

// Every shell, most urgent first, then the newest.
export function shells() {
  const { all, paneOf, byAddress, place } = placer();
  const out = [];
  for (const t of all) {
    if (!live(t) || paneOf.has(t.address) || t.labels?.[VIEWER]) continue;
    const agent = t.status != null || Boolean(t.program?.agent);
    out.push({ key: t.address, address: t.address, kind: agent ? "agent" : t.labels?.["task.kind"] ? "task" : "process",
      tag: agent ? modelOf(t.argv) ?? t.program?.name ?? null : null,
      name: nameOf(t), status: statusOf(t), program: t.program, cwd: t.cwd, created: t.created_ms ?? 0,
      place: place(t.parent) ?? named(t.labels), labels: t.labels ?? {}, live: true });
  }
  for (const c of shared("shells.children") ?? []) {
    out.push({ key: c.id, session: c.id, kind: "agent", name: c.name, status: c.status, tag: c.model ?? c.agent ?? "OpenCode",
      program: byAddress.get(c.terminal)?.program, cwd: c.dir, created: 0, place: place(c.terminal), labels: {}, live: true });
  }
  // A finished task leaves the live list; its record keeps it here until it is dismissed or
  // old (see prune). A worktree that was ready had become its agent: it is no task any more.
  for (const r of Object.values(shared("tasks.records") ?? {})) {
    if (r.state !== "finished" || live(byAddress.get(r.address)) || r.labels?.["task.state"] === "ready") continue;
    const failed = r.labels?.["task.state"] === "failed" || r.exit_code !== 0;
    if (!failed && !r.labels?.["task.quiet"]) continue;
    out.push({ key: r.address, address: r.address, kind: "task", name: r.labels?.["task.title"] || r.name || r.address,
      status: failed ? "failed" : "finished", exit: r.exit_code, created: r.created_ms ?? 0, cwd: r.labels?.["task.path"] ?? null,
      place: named(r.labels), labels: r.labels ?? {}, live: false });
  }
  // The shell that just ended in the dialog stays until another one is selected.
  const ended = shared("shells.ended");
  if (ended && !out.some((s) => s.key === ended.key)) out.push(ended);
  return out.sort((a, b) => (RANK[a.status] ?? 9) - (RANK[b.status] ?? 9) || b.created - a.created);
}

// The shells by section, for the tab and space shown in the window.
export const SECTIONS = [["tab", "This tab"], ["space", "This space"], ["everywhere", "Everywhere"]];
export function sections(list, where) {
  const of = (s) => (where?.tab && s.place?.tab === where.tab ? "tab" : where?.space && s.place?.space === where.space ? "space" : "everywhere");
  return Object.fromEntries(SECTIONS.map(([id]) => [id, list.filter((s) => of(s) === id)]));
}

export const folder = (cwd) => {
  if (!cwd) return "";
  const h = home();
  return cwd === h ? "~" : cwd.startsWith(h + "/") ? "~" + cwd.slice(h.length) : cwd;
};

export function ago(ms, now = Date.now()) {
  if (!ms) return "";
  const s = Math.max(0, Math.round((now - ms) / 1000));
  return s < 60 ? `${s} s` : s < 3600 ? `${Math.round(s / 60)} min` : s < 86400 ? `${Math.round(s / 3600)} h` : `${Math.round(s / 86400)} d`;
}

// ---------------------------------------------------------------- the dialog

// The window context the dialog was opened from: it decides "This tab" and "This space".
export const where = () => shared("shells.where") ?? null;
export const selected = () => shells().find((s) => s.key === shared("shells.selected")) ?? null;

// Header, list, the shell's bar and footer are copies of this mod (props.part); the shell
// itself is a terminal block, so it takes the keyboard and the mouse as in a pane.
export function dialogLayout(terminal) {
  const part = (name, size) => ({ type: "block", ...(size ? { size: { px: size } } : {}), content: { mod: MOD, props: { part: name } } });
  // Each column is a card (as ui.js card()), with its 44 px bar: the list draws its own (the filter).
  const card = { type: "column", radius: 10, border: { width: 1, color: "border" }, background: "background" };
  return { type: "column", background: "popover", children: [
    part("header", 60),
    { type: "row", padding: [16, 20], gap: 12, children: [
      { ...card, size: { px: 390 }, min: 250, children: [part("list")] },
      { ...card, children: [
        part("bar", 44),
        terminal ? { id: "shells-shell", type: "block", padding: [6, 10], content: { terminal } } : part("output"),
      ] },
    ] },
    part("footer", 52),
  ] };
}

const listed = (address) => terminals().some((t) => live(t) && t.address === address);
const viewerOf = (session) => terminals().find((t) => live(t) && t.labels?.[VIEWER] === session)?.address ?? null;

// The terminal that shows a shell now: its own, the viewer of an OpenCode sub-agent once Herdr
// lists it, else null (a viewer still starting, or a shell that is not live).
export function terminalOf(s) {
  if (!s?.live) return null;
  return s.session ? viewerOf(s.session) : s.address;
}

// Starts the viewer of an OpenCode sub-agent, once, and resolves with its address at once.
// Herdr lists it a moment later; until then, `shells.starting` keeps it from starting twice.
export async function startViewer(s) {
  const known = viewerOf(s.session) ?? shared("shells.starting")?.[s.session];
  if (known) return known;
  const r = await hc(["run", "--bg", "--json", "--rm", "--no-notify", "--no-parent", "--label", `${VIEWER}=${s.session}`,
    ...(s.cwd ? ["--cwd", s.cwd] : []), "--", "opencode", "--session", s.session]);
  if (r.code !== 0) throw new Error(r.stderr || r.stdout || "Cannot open the sub-agent.");
  const { address } = JSON.parse(r.stdout);
  setShared("shells.starting", { ...(shared("shells.starting") ?? {}), [s.session]: address });
  return address;
}

// While the dialog is open, every listed sub-agent keeps its viewer, so showing one is instant.
// The others end, and all of them when the dialog closes.
export function tidyViewers() {
  const wanted = new Set(shared("shells.overlay") ? shells().filter((s) => s.session).map((s) => s.session) : []);
  const ending = terminals().filter((t) => live(t) && t.labels?.[VIEWER] && !wanted.has(t.labels[VIEWER])).map((t) => t.address);
  const starting = shared("shells.starting") ?? {}, still = {};
  for (const [session, address] of Object.entries(starting)) {
    if (!wanted.has(session)) ending.push(address);
    else if (!listed(address)) still[session] = address;
  }
  if (JSON.stringify(still) !== JSON.stringify(starting)) setShared("shells.starting", still);
  return Promise.all([...new Set(ending)].map((address) => hc(["kill", address]).catch(() => null)));
}

// Opens the dialog on a shell (the selected one by default), or shows another shell in it:
// a new dialog takes the open one's place. It never waits: a sub-agent whose viewer is still
// starting shows "Starting…", and the list puts the viewer in once Herdr lists it.
// `ended`: show that shell's output, not the terminal.
export function openShells(key = shared("shells.selected"), { ended = null } = {}) {
  const list = shells();
  const s = list.find((x) => x.key === key) ?? list.find((x) => x.place?.tab === where()?.tab) ?? list[0] ?? null;
  setShared("shells.selected", s?.key ?? null);
  if (ended && s) setShared("shells.ended", { ...s, live: false, status: ended.code ? "failed" : "finished", exit: ended.code });
  else if (shared("shells.ended")?.key !== s?.key) setShared("shells.ended", null);
  const terminal = ended ? null : terminalOf(s);
  const old = shared("shells.overlay");
  setShared("shells.shown", terminal);
  setShared("shells.overlay", openOverlay({ kind: "dialog", modal: true, width: 0.9, height: 0.8, layout: dialogLayout(terminal) }));
  if (old) closeOverlay(old);
  tidyViewers();
}

export function closeShells() {
  const id = shared("shells.overlay");
  setShared("shells.overlay", null);
  setShared("shells.shown", null);
  setShared("shells.ended", null);
  setShared("shells.help", null);
  setShared("shells.filter", null);
  setShared("shells.filtering", null);
  if (id) closeOverlay(id);
  return tidyViewers();
}

// The last output of a shell that is not live (a finished task, or one that just ended).
export async function output(s) {
  if (!s) return "";
  const on = s.address?.includes("/") ? s.address.split("/")[0] : null;
  const r = s.labels?.["task.log"]
    ? await exec("tail", ["-n", "300", "--", s.labels["task.log"]], { on })
    : await hc(["read", s.address, "--lines", "300"]);
  if (r.code !== 0) throw new Error(r.stderr || "The output is gone.");
  return r.stdout.replace(/\s+$/, "") || "No output.";
}

// Finished task records go after a day: their failure was notified, and Shells is for now.
export const KEEP_MS = 24 * 3600 * 1000;
export function prune(now = Date.now()) {
  const records = shared("tasks.records") ?? {};
  const old = Object.values(records).filter((r) => r.state === "finished" && now - (r.created_ms ?? 0) >= KEEP_MS);
  if (!old.length) return [];
  const gone = new Set(old.map((r) => r.address));
  setShared("tasks.records", Object.fromEntries(Object.entries(records).filter(([address]) => !gone.has(address))));
  return old.map((r) => r.address);
}

// Finished: the record and the terminal go.
export async function dismiss(s) {
  const { [s.address]: _gone, ...rest } = shared("tasks.records") ?? {};
  setShared("tasks.records", rest);
  if (shared("shells.ended")?.key === s.key) setShared("shells.ended", null);
  await hc(["rm", s.address]);
}

// An agent gets a tab in its worktree's space. A plain checkout opens that space directly.
export async function placeTask(task) {
  const machine = task.address.includes("/") ? task.address.split("/")[0] : null;
  const path = task.labels["task.path"];
  const existing = path && spaces().find((s) => {
    if ((s.machine ?? null) !== machine) return false;
    const tabs = new Set(s.tabs.map((t) => t.id));
    const cwd = panes().find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s.folder;
    return cwd === path || cwd?.startsWith(`${path}/`);
  });
  if (task.labels["task.open-space"]) {
    if (existing) run("space.select", { id: existing.id });
    else run("space.new", { folder: path, machine: machine ?? "" });
    return;
  }
  // Herdr adopts a live terminal with these labels.
  const id = `${task.address.replaceAll("/", "-")}-${task.created_ms ?? task.created}`;
  const space = existing?.id.split("/").at(-1) ?? `sp-task-${id}`;
  const result = await hc(["label", task.address, `herdr.space=${space}`, `herdr.tab=tb-task-${id}`]);
  if (result.code !== 0) throw new Error(result.stderr || "Cannot place the task terminal.");
}
