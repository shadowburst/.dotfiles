import { View, div, svg, image } from "gpui-kit";
import { h_flex } from "gpui-base";
import { spaces, panes, run, openOverlay, theme, window, shared, setShared, layout, settings, terminals, notify, hc } from "herdr";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// A tab's status mark, also used by the panel buttons.
function statusMark(t, status) {
  if (status === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(t.working).spin(900);
  if (status === "blocked" || status === "done") return div().size(6).flex_none().rounded(3).bg(t[status]);
  return null;
}

const QUIET_GRACE_MS = 10000;

export default class Tabs extends View {
  init(_props, cx) {
    this.pressed = null;
    this.taskSeen = JSON.parse(localStorage.getItem("task-notices") || "{}");
    cx.timer.every(1000, (cx) => this.syncTasks(cx));
    this.syncTasks(cx);
  }

  syncTasks(cx) {
    if (this.syncingTasks) return;
    this.syncingTasks = true;
    cx.spawn(async (cx) => {
      try {
        const isActive = (task) => task.state !== "finished" && !["ready", "failed"].includes(task.labels?.["task.state"]);
        const records = { ...(shared("tasks.records") || {}) };
        const live = terminals().filter((task) => task.labels?.["task.kind"]);
        for (const task of live) records[task.address] = { ...records[task.address],
          address: task.address, name: task.name, created_ms: task.created_ms ?? records[task.address]?.created_ms ?? Date.now(),
          state: task.state, exit_code: task.exit_code, labels: task.labels,
        };
        for (const task of Object.values(records)) {
          if (task.state === "finished" || live.some((t) => t.address === task.address)) continue;
          try {
            const result = await hc(["get", task.address, "--json"]);
            if (result.code !== 0) throw new Error(result.stderr || "Cannot read task status.");
            const final = JSON.parse(result.stdout);
            records[task.address] = { ...task, state: final.state, exit_code: final.exit_code, labels: final.labels || task.labels };
          } catch (error) {
            records[task.address] = { ...task, labels: { ...task.labels, "task.warning": `Status unavailable: ${error}` } };
          }
        }
        const next = { ...(shared("tasks.records") || {}), ...records };
        if (JSON.stringify(next) !== JSON.stringify(shared("tasks.records") || {})) setShared("tasks.records", next);
        // The mark on the Shells button shows progress without opening the window.
        for (const task of Object.values(next)) {
          const labels = task.labels || {};
          if (!labels["task.kind"] || this.taskSeen[task.address] || (!["ready", "failed"].includes(labels["task.state"]) && task.state !== "finished")) continue;
          const failed = labels["task.state"] === "failed" || (task.state === "finished" && task.exit_code !== 0);
          // A quiet task (task.quiet, e.g. a Git popup action) has no Tasks entry of its own:
          // no mark on its button, and a notification only if it fails.
          const quiet = Boolean(labels["task.quiet"]);
          this.taskSeen[task.address] = quiet ? Date.now() : true;
          localStorage.setItem("task-notices", JSON.stringify(this.taskSeen));
          if (!quiet && (failed || !shared("tasks.ended"))) setShared("tasks.ended", failed ? "blocked" : "done");
          // A launcher's follow-up commands (e.g. close the removed worktree's spaces) run once, on success.
          if (task.onSuccess) {
            if (!failed) for (const c of task.onSuccess) run(c.name, c.args);
            const { onSuccess: _done, ...rest } = task;
            setShared("tasks.records", { ...(shared("tasks.records") || {}), [task.address]: rest });
          }
          if (quiet && !failed) continue;
          notify({ title: failed ? "Task failed" : "Task ready",
            body: labels["task.error"] || labels["task.warning"] || labels["task.branch"] || labels["task.title"] || task.name || "Task", level: failed ? "error" : "info",
            ...(task.state !== "finished" ? { action: { name: "terminal.peek", args: { terminal: task.address } } } : {}) });
        }
        // A quiet task leaves nothing behind: once a popup that follows it has had time to
        // read how it ended, its finished terminal and its record go.
        for (const task of Object.values(shared("tasks.records") || {})) {
          const seen = this.taskSeen[task.address];
          if (!task.labels?.["task.quiet"] || typeof seen !== "number" || Date.now() - seen < QUIET_GRACE_MS) continue;
          const removed = await hc(["rm", task.address]);
          const { [task.address]: _gone, ...rest } = shared("tasks.records") || {};
          setShared("tasks.records", rest);
          // 3: not found, already gone. Otherwise the terminal comes back as a record and is removed again.
          if (removed.code === 0 || removed.code === 3) {
            delete this.taskSeen[task.address];
            localStorage.setItem("task-notices", JSON.stringify(this.taskSeen));
          }
        }
      } finally {
        this.syncingTasks = false;
      }
    });
  }

  render() {
    const t = theme();
    const space = spaces().find(p => p.active);
    const shown = space?.tabs ?? [];
    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, label, action) => div().id(id).size(26).flex_none().flex().items_center().justify_center().rounded(6).text_color(t.dim).hover(s => s.bg(t.hover).text_color(t.foreground))
      .on_mouse_down("left", stop).on_click(action).child(label);
    const item = (c, i) => {
      const program = panes().find(p => p.tab === c.id && p.program?.agent)?.program ?? panes().find(p => p.tab === c.id)?.program;
      const name = /^tb\d+$/.test(c.name) ? program?.name ?? "Terminal" : c.name;
      return h_flex().id(`tab-${c.id}`).h(29).px(10).gap(7).rounded(7).items_center().flex_none().text_size(12.8)
        .border(1).border_color(c.active ? t.border : t.chrome).bg(c.active ? t.raised : t.chrome).text_color(c.active ? t.foreground : t.muted)
        .hover(s => s.bg(t.hover))
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = i; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (from !== null && from !== i) run("tab.move", { id: shown[from].id, index: space.tabs.findIndex(x => x.id === c.id) + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(program?.icon), el => el.child(program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14)))
        .child(div().max_w(170).truncate().child(c.zoomed ? `${name} Z` : name))
        .when(["working", "blocked", "done"].includes(c.status), el => el.child(statusMark(t, c.status)))
        .when(c.active, el => el.child(div().id(`close-${c.id}`).text_color(t.dim).on_mouse_down("left", stop).on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); }).child(svg("mods/pane/close.svg").size(12))));
    };
    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    // Old saved rails and a dragged-narrow sidebar can be smaller than the window buttons.
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(10, (root.traffic_lights[0] + 64) / settings().zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : 10;
    // What Shells lists as in progress: sub-agents at work (OpenCode's too) and running tasks.
    // A plain program (a dev server) runs all the time: it is no progress.
    const placed = new Set(panes().map((p) => p.terminal));
    const loose = terminals().filter((x) => x.state === "live" && !placed.has(x.address) && !x.labels?.["shells.session"]);
    const children = shared("shells.children") ?? [];
    const running = loose.filter((x) => x.status === "working" || (x.status == null && x.labels?.["task.kind"] && !["ready", "failed"].includes(x.labels["task.state"]))).length
      + children.filter((c) => c.status === "working").length;
    const waiting = loose.filter((x) => ["blocked", "error"].includes(x.status)).length + children.filter((c) => c.status === "blocked").length;
    // A prompt's run has a runner and an agent; the agent can also work after its run ended.
    const automations = terminals().filter((x) => x.state !== "finished" && (x.labels?.["automation.id"]
      || (x.labels?.["automation.agent"] && !x.labels["herdr.space"] && ["working", "blocked"].includes(x.status))));
    const active = new Set(automations.map((x) => `${x.labels["automation.id"] ?? x.labels["automation.agent"]}/${x.labels["automation.run"]}`)).size;
    const asking = automations.filter((x) => x.labels["automation.agent"] && x.status === "blocked").length;
    // Most urgent first, as in Spaces: needs the person, finished, working.
    const state = (id, working, blocked = 0) => {
      const ended = shared(`${id}.ended`);
      const words = [blocked && `${blocked} needs input`, ended && { done: "Finished", blocked: "Failed" }[ended], working && `${working} working`];
      return { status: blocked ? "blocked" : ended ?? (working ? "working" : null), words: words.filter(Boolean).join(" · ") };
    };
    const modButton = (id, label, icon, { status, words }) => h_flex().id(id).h(26).px(8).gap(5).flex_none().items_center().rounded(6)
      .text_size(12).bg(shared(`${id}.overlay`) ? t.selected : t.chrome).text_color(shared(`${id}.overlay`) ? t.foreground : t.muted)
      .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
      .on_click(() => run("mod.open", { name: id }))
      .child(svg(icon).size(14)).child(label)
      .when(Boolean(status), el => el.accessibility_label(`${label}: ${words}`).tooltip(words).child(statusMark(t, status)));
    return h_flex().size_full().min_w(0).px(10).pl(lightsPadding).gap(3).items_center().bg(t.chrome).border_b(1).border_color(t.border)
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel(e => { if (Math.abs(e.delta.y) >= 1) run(e.delta.y > 0 ? "tab.prev" : "tab.next"); })
      .child(h_flex().id("tab-scroll").flex_1().min_w(0).h_full().items_center().gap(3).overflow_x_scrollbar().children(shown.map(item)))
      .child(button("tab-new", "+", () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 })))
      .child(modButton("shells", "Shells", "mods/workspace-chrome/terminal.svg", state("tasks", running, waiting)))
      .child(modButton("automations", "Automations", "mods/automations/timer.svg", state("automations", active - asking, asking)))
      .when(w?.buttons, el => el.child(button("minimize", w.platform === "windows" ? svg("mods/tabs-tasks/win-min.svg").size(16) : "−", () => run("window.minimize")))
        .child(button("maximize", w.platform === "windows" ? svg(`mods/tabs-tasks/${w.maximized ? "win-restore" : "win-max"}.svg`).size(16) : "□", () => run("window.maximize")))
        .child(button("close-window", w.platform === "windows" ? svg("mods/tabs-tasks/win-close.svg").size(16) : svg("mods/pane/close.svg").size(13), () => run("window.close"))));
  }
}
