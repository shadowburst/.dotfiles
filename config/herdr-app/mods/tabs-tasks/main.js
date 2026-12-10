import { View, div, svg, image, Background, PathBuilder } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { spaces, panes, run, openOverlay, closeOverlay, checking, props, theme, window, shared, setShared, layout, settings, terminals, notify, hc } from "herdr";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// Status marks for the overflow menu and panel buttons.
function statusMark(t, status) {
  if (status === "working") return svg("mods/workspace-chrome/spinner.svg").size(TAB_MARK_SIZE).flex_none().text_color(t.working).spin(900);
  if (status === "blocked" || status === "done") return div().size(6).flex_none().rounded(3).bg(t[status]);
  return null;
}

function tabLead(tab, allPanes) {
  return allPanes.find(p => p.tab === tab.id && p.program?.agent) ?? allPanes.find(p => p.tab === tab.id);
}

function tabName(tab, lead) {
  const program = lead?.program;
  const fallback = tab.named ? tab.name : program?.name ?? "Terminal";
  if (!program?.agent || (tab.named && tab.name !== program.name)) return fallback;
  const raw = lead.title ?? "";
  const title = raw.replace(/^[^\p{L}\p{N}\p{Ps}\p{Pi}]+/u, "").replace(/^\[ [!.] \] /, "").trim();
  const path = /^[~/]|^[A-Za-z]:\\/.test(raw.replace(/^[^\p{L}\p{N}~/]+/u, ""));
  return !path && title && title !== lead.terminal && title !== program.name && !title.includes("@")
    && title.toLowerCase() !== program.key ? title : fallback;
}

function programInk(background) {
  const rgb = [1, 3, 5].map(i => parseInt(background.slice(i, i + 2), 16));
  const linear = channel => {
    const srgb = channel / 255;
    return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
  };
  const light = 0.2126 * linear(rgb[0]) + 0.7152 * linear(rgb[1]) + 0.0722 * linear(rgb[2]);
  return (light + 0.05) / 0.05 >= 1.05 / (light + 0.05) ? "#000000" : "#ffffff";
}

const TAB_HEIGHT = 35;
const TAB_RADIUS = 9;
const MIN_TAB_WIDTH = 180;
const TAB_PADDING = 13;
const TAB_CLOSE_SIZE = 20;
const TAB_GAP = 7;
const TAB_MARK_SIZE = 12;
const TAB_STATUS_LABELS = { working: "Working", blocked: "Needs you", done: "Done", idle: "Idle" };
const QUIET_GRACE_MS = 10000;

export default class Tabs extends View {
  init(_props, cx) {
    this.scroll = ScrollHandle.new();
    this.hiddenTabs = props()?.hiddenTabs;
    if (this.hiddenTabs) {
      this.menuIndex = 0;
      this.menuFocus = cx.focus_handle();
      this.menuFocus.focus();
      return;
    }
    this.pressed = null;
    this.overflow = [[], []];
    if (checking()) return;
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

  measureTabs(cx) {
    // ScrollHandle reports the last layout. Measure after a scroll request has run.
    if (!this.shownTabs.length || this.measurement) return;
    this.measurement = cx.timer.after(30, cx => {
      this.measurement = null;
      const offset = this.scroll.offset().x;
      const view = this.scroll.viewport_size().width;
      if (view <= 0) return;
      const left = [], right = [];
      const width = Math.max(MIN_TAB_WIDTH, view / this.shownTabs.length);
      for (const [i, { id }] of this.shownTabs.entries()) {
        const x = i * width;
        if (x + 1 < offset) left.push(id);
        else if (x + width > offset + view + 1) right.push(id);
      }
      if (String(left) === String(this.overflow[0]) && String(right) === String(this.overflow[1])) return;
      this.overflow = [left, right];
      cx.notify();
    });
  }

  renderHiddenTabs(t, shown, allPanes) {
    const tabs = shown.filter(tab => this.hiddenTabs.includes(tab.id));
    const pick = tab => {
      closeOverlay(props().overlay);
      if (tab) run("tab.select", { id: tab.id });
    };
    return v_flex().id("hidden-tabs").track_focus(this.menuFocus).w_full().min_h(0).p(5).bg(t.popover).text_size(12.8)
      .when(tabs.length > 9, el => el.h(300).overflow_y_scrollbar().mode("hover").track_scroll(this.scroll))
      .on_key_down((e, cx) => {
        if (e.key === "escape") pick();
        else if (e.key === "enter") pick(tabs[this.menuIndex]);
        else if ((e.key === "up" || e.key === "down") && tabs.length) {
          this.menuIndex = (this.menuIndex + (e.key === "down" ? 1 : -1) + tabs.length) % tabs.length;
          if (tabs.length > 9) this.scroll.scroll_to_item(this.menuIndex);
        } else return;
        cx.stop_propagation();
        cx.notify();
      })
      .children(tabs.map((tab, i) => {
        const lead = tabLead(tab, allPanes);
        const program = lead?.program;
        const mark = statusMark(t, tab.status);
        return h_flex().id(`hidden-${tab.id}`).h(31).px(8).gap(9).rounded(7).items_center().flex_none()
          .text_color(t.foreground).when(i === this.menuIndex, el => el.bg(t.selected)).hover(s => s.bg(t.hover)).cursor_pointer()
          .on_click(() => pick(tab))
          .child(div().size(14).flex_none().when(Boolean(program?.icon), el => el.child(
            program.tint ? svg(program.icon).size(14).text_color(t.muted) : image(program.icon).size(14))))
          .child(div().flex_1().min_w(0).truncate().child(tabName(tab, lead)))
          .when(Boolean(mark), el => el.child(mark));
      }));
  }

  render(cx) {
    const t = theme();
    const space = spaces().find(p => p.active);
    const shown = space?.tabs ?? [];
    const allPanes = panes();
    if (this.hiddenTabs) return this.renderHiddenTabs(t, shown, allPanes);

    this.shownTabs = shown;
    const active = shown.findIndex(tab => tab.active);
    const selected = shown[active]?.id;
    const ids = new Set(shown.map(tab => tab.id));
    const order = String([...ids]);
    if (this.selected !== selected || this.order !== order) {
      this.selected = selected;
      this.order = order;
      if (active >= 0) this.scroll.scroll_to_item(active);
      this.measureTabs(cx);
    }
    // The zero-height header in Inbox opts into program colors without adding a row.
    const visiblePanes = allPanes.filter(p => p.tab === selected);
    const sheetColor = (visiblePanes.find(p => p.zoomed) ?? (visiblePanes.length === 1 ? visiblePanes[0] : null))?.program_background;
    const foot = side => svg(`mods/sheet-tabs/foot-${side}.svg`).size(9).absolute().bottom(0).text_color(sheetColor ?? t.background);
    const stop = (_e, cx) => cx.stop_propagation();
    const button = (id, icon, label, action, size = 28, round = false) => div().id(id).size(size).flex_none().flex().items_center().justify_center()
      .rounded(round ? size / 2 : 6).when(round, el => el.bg(t.raised)).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
      .accessibility_label(label).tooltip(label).on_mouse_down("left", stop).on_click(action).child(icon);
    const zoom = settings().zoom || 1;
    const compact = (this.rowWidth ?? Infinity) / zoom < 490;
    const item = (c, i) => {
      const lead = tabLead(c, allPanes);
      const program = lead?.program, name = tabName(c, lead);
      const status = c.status;
      const statusLabel = TAB_STATUS_LABELS[status];
      const label = statusLabel ? `${name} · ${statusLabel}` : name;
      const joined = c.active && sheetColor;
      const ink = joined ? programInk(sheetColor) : c.active ? t.foreground : t.muted;
      const hovered = this.hoveredTab === c.id;
      const tab = h_flex().id(`tab-${c.id}`).relative().size_full().px(TAB_PADDING + (hovered ? TAB_CLOSE_SIZE : 0))
        .rounded_t(TAB_RADIUS).items_center().justify_center().text_size(12.5)
        .when(c.active, el => el.bg(sheetColor ?? t.background).font_medium())
        .when(hovered && !c.active, el => el.bg(t.hover)).text_color(ink)
        .role("tab").selected(c.active).accessibility_label(label).tooltip(label)
        .on_hover((over, cx) => {
          if (!over && this.hoveredTab !== c.id) return;
          this.hoveredTab = over ? c.id : null;
          cx.notify();
        })
        .on_mouse_down("left", (e, cx) => { cx.stop_propagation(); this.pressed = c.id; if (e.click_count === 2) run("tab.rename", { id: c.id }); })
        .on_mouse_up("left", () => {
          const from = this.pressed; this.pressed = null;
          if (!from) return;
          if (from !== c.id && ids.has(from)) run("tab.move", { id: from, index: i + 1 });
          else run("tab.select", { id: c.id });
        })
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); openOverlay({ mod: "menu", kind: "popup", width: 200, props: { tab: "tab", target: { id: c.id, space: space.id } } }); })
        .when(Boolean(statusLabel) && status !== "idle", el => el.child(div().id(`tab-outline-${c.id}`).absolute().inset(0).rounded_t(TAB_RADIUS)
          .border_t(2).border_color(t[status])
          .when(status === "working", outline => outline.loop("opacity", { from: 0.38, to: 1, period: 1500 }))))
        .child(h_flex().min_w(0).gap(TAB_GAP).items_center()
          .when(Boolean(program?.icon), el => el.child(div().flex_none().opacity(c.active ? 1 : 0.6)
            .child(program.tint ? svg(program.icon).size(14).text_color(ink) : image(program.icon).size(14))))
          .child(div().min_w(0).truncate().child(name))
          .when(c.zoomed, el => el.child(svg("mods/pane/unzoom.svg").size(12).flex_none().text_color(t.accent))))
        .when(hovered, el => el.child(div().id(`close-${c.id}`).absolute().right(9).top((TAB_HEIGHT - TAB_CLOSE_SIZE) / 2).size(TAB_CLOSE_SIZE)
          .flex().items_center().justify_center().text_color(joined ? ink : t.dim)
          .when(!c.active, close => close.hover(s => s.text_color(ink))).cursor_pointer()
          .role("button").accessibility_label("Close tab").tooltip("Close tab")
          .on_mouse_down("left", stop)
          .on_click((_e, cx) => { cx.stop_propagation(); run("tab.close", { id: c.id }); })
          .child(svg("mods/pane/close.svg").size(12))));
      return h_flex().id(`tab-slot-${c.id}`).relative().flex_1().min_w(MIN_TAB_WIDTH).h(TAB_HEIGHT).px(9)
        .when(c.active, el => el.child(foot("left").left(0)).child(foot("right").right(0)))
        .child(tab);
    };
    const root = layout(), sidebar = find(root, "sidebar"), w = window();
    const inset = compact ? 4 : 11;
    const lightsPadding = w?.platform === "macos" && w.titlebar === "none" && !w.fullscreen && root?.traffic_lights
      ? Math.max(inset, (root.traffic_lights[0] + 64) / zoom - (sidebar?.hidden ? 0 : sidebar?.size?.px ?? 0))
      : inset;
    // What Shells lists as in progress: sub-agents at work (OpenCode's too) and running tasks.
    // A plain program (a dev server) runs all the time: it is no progress.
    const placed = new Set(allPanes.map(p => p.terminal));
    const loose = terminals().filter((x) => x.state === "live" && !placed.has(x.address) && !x.labels?.["shells.session"]);
    const children = shared("shells.children") ?? [];
    const running = loose.filter((x) => x.status === "working" || (x.status == null && x.labels?.["task.kind"] && !["ready", "failed"].includes(x.labels["task.state"]))).length
      + children.filter((c) => c.status === "working").length;
    const waiting = loose.filter((x) => ["blocked", "error"].includes(x.status)).length + children.filter((c) => c.status === "blocked").length;
    // A prompt's run has a runner and an agent; the agent can also work after its run ended.
    const automations = terminals().filter((x) => x.state !== "finished" && (x.labels?.["automation.id"]
      || (x.labels?.["automation.agent"] && !x.labels["herdr.space"] && ["working", "blocked"].includes(x.status))));
    const activeRuns = new Set(automations.map((x) => `${x.labels["automation.id"] ?? x.labels["automation.agent"]}/${x.labels["automation.run"]}`)).size;
    const asking = automations.filter((x) => x.labels["automation.agent"] && x.status === "blocked").length;
    // Most urgent first, as in Spaces: needs the person, finished, working.
    const state = (id, working, blocked = 0) => {
      const ended = shared(`${id}.ended`);
      const words = [blocked && `${blocked} needs you`, ended && { done: "Done", blocked: "Failed" }[ended], working && `${working} working`];
      return { status: blocked ? "blocked" : ended ?? (working ? "working" : null), words: words.filter(Boolean).join(" · ") };
    };
    const modButton = (id, label, icon, { status, words }) => h_flex().id(id).h(28).px(compact ? 5 : 9).gap(6).flex_none().items_center().rounded(7)
      .text_size(12.5).bg(shared(`${id}.overlay`) ? t.selected : t.chrome).text_color(shared(`${id}.overlay`) ? t.foreground : t.muted)
      .hover(s => s.bg(t.hover)).on_mouse_down("left", stop)
      .on_click(() => run("mod.open", { name: id }))
      .accessibility_label(words ? `${label}: ${words}` : label)
      .when(compact || Boolean(words), el => el.tooltip(words ? `${label}: ${words}` : label))
      .child(svg(icon).size(14)).when(!compact, el => el.child(label))
      .when(Boolean(status), el => el.child(statusMark(t, status)));
    // Measure outside the scroll area so overflow buttons cannot keep themselves visible.
    const [left, right] = (this.stripWidth ?? Infinity) / zoom < shown.length * MIN_TAB_WIDTH
      ? this.overflow.map(side => side.filter(id => ids.has(id))) : [[], []];
    const more = (side, hidden) => h_flex().id(`more-${side}`).self_end().h(TAB_HEIGHT).px(4).flex_none().items_center()
      .child(h_flex().id(`more-${side}-button`).h(22).px(7).items_center().rounded(11).text_size(11.5).font_medium()
        .bg(t.raised).text_color(t.muted).hover(s => s.bg(t.hover).text_color(t.foreground))
        .accessibility_label(`${hidden.length} more tabs`).tooltip(`${hidden.length} more`)
        .on_mouse_down("left", stop).on_click(() => openOverlay({ mod: "tabs-tasks", kind: "popup", width: 220,
          height: Math.min(310, hidden.length * 31 + 10), props: { hiddenTabs: hidden } }))
        .child(side === "left" ? `‹ ${hidden.length}` : `${hidden.length} ›`));
    const fade = side => {
      const rect = PathBuilder.fill().move_to("0%", "0%").line_to("100%", "0%").line_to("100%", "100%").line_to("0%", "100%").close().build();
      const gradient = Background.linear_gradient(side === "left" ? 270 : 90, `${t.chrome}00`, t.chrome);
      return div().absolute().top(0).h_full().w(36).when(side === "left", el => el.left(0)).when(side === "right", el => el.right(0))
        .child(globalThis.window.paint_path(rect, gradient).absolute().top(0).left(0).size_full());
    };
    const windows = w?.platform === "windows";
    const windowIcon = name => svg(`mods/tabs-tasks/win-${name}.svg`).size(windows && !compact ? 16 : 14);
    const captionSize = compact ? 20 : windows ? 28 : 22;
    return h_flex().id("tabs-row").size_full().min_w(0).pl(lightsPadding).pr(compact ? 4 : 12).bg(t.chrome)
      .on_size_change(({ width }, cx) => {
        if (this.rowWidth === width) return;
        this.rowWidth = width;
        cx.notify();
      })
      .on_window_mouse_move(e => { if (e.pressed_button !== "left") this.pressed = null; })
      .on_mouse_up("left", () => { this.pressed = null; })
      .on_scroll_wheel((e, cx) => {
        if (Math.abs(e.delta.y) >= 1) run(e.delta.y > 0 ? "tab.prev" : "tab.next");
        this.measureTabs(cx);
      })
      .when(shown.length > 0, el => el.child(h_flex().id("tab-strip").flex_1().min_w(0).h_full()
        .on_size_change(({ width }, cx) => {
          this.stripWidth = width;
          cx.notify();
        })
        .when(left.length > 0, strip => strip.child(more("left", left)))
        .child(div().relative().flex_1().min_w(0).h_full()
          .child(h_flex().id("tab-scroll").size_full().items_end().overflow_x_scroll().track_scroll(this.scroll)
            .on_size_change((_size, cx) => {
              if (active >= 0) {
                this.scroll.scroll_to_item(active);
                cx.notify();
              }
              this.measureTabs(cx);
            }).children(shown.map(item)))
          .when(left.length > 0, scroll => scroll.child(fade("left")))
          .when(right.length > 0, scroll => scroll.child(fade("right"))))
        .when(right.length > 0, strip => strip.child(more("right", right)))))
      .child(h_flex().self_end().h(TAB_HEIGHT).flex_none().items_center()
        .child(button("tab-new", svg("mods/workspace-chrome/plus.svg").size(15), "New tab",
          () => openOverlay({ mod: "new-menu", kind: "popup", width: 250, height: 512 }))))
      .when(shown.length === 0, el => el.child(div().flex_1()))
      .child(h_flex().self_end().h(TAB_HEIGHT).flex_none().items_center()
        .child(modButton("shells", "Shells", "mods/workspace-chrome/terminal.svg", state("tasks", running, waiting)))
        .child(modButton("automations", "Automations", "mods/automations/timer.svg", state("automations", activeRuns - asking, asking)))
        .when(w?.buttons, el => el.child(h_flex().ml(compact ? 4 : 16).gap(compact ? 4 : 8).flex_none()
          .child(button("minimize", windowIcon("min"), "Minimize", () => run("window.minimize"), captionSize, !windows))
          .child(button("maximize", windowIcon(w.maximized ? "restore" : "max"), w.maximized ? "Restore" : "Maximize", () => run("window.maximize"), captionSize, !windows))
          .child(button("close-window", windowIcon("close"), "Close window", () => run("window.close"), captionSize, !windows)))));
  }
}
