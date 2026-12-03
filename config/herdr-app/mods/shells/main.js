// Shells: everything that runs without a pane of its own, in a dialog. On the left, the list
// in three folding sections (this tab, this space, everywhere); on the right, the selected
// shell's live terminal, to watch it or type in it. A finished one shows its last output.
//
// The dialog is a layout (data.js dialogLayout): its header, list, bar and footer are copies
// of this mod (props.part), the shell is a terminal block. Showing another shell opens a new
// dialog in its place, at once: an OpenCode sub-agent's viewer starts in the background (the
// list puts it in once Herdr lists it), and the other sub-agents' viewers start too, so that
// switching to them is instant. Herdr closes the dialog when its terminal ends: the list then
// opens it again on that shell's output.
//
// Other copies: mod.open (the keys, the tabs bar) starts a launcher that opens or closes the
// dialog; the layout's float (props.poll) finds OpenCode's sub-agents (children.js), places
// ready worktrees and ends unused viewers.
//
// Keys in the list: j/k or arrows select, g/G or Home/End go to the ends, ↵ types in the shell (click the list to come back),
// t keeps it as a tab, x stops it (twice), d dismisses a finished one, Esc closes.

import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex, ScrollHandle } from "gpui-base";
import { closeOverlay, focused, hc, notify, props, run, setShared, shared, spaces, terminals, settings, theme } from "herdr";
import {
  SECTIONS, ago, closeShells, dismiss, folder, openShells, output, placeTask, prune, sections, selected, shells, startViewer, terminalOf, tidyViewers, where,
} from "./data.js";
import { pollChildren } from "./children.js";

const ICON = (name) => `mods/workspace-chrome/${name}.svg`;
const WORD = { blocked: "needs you", failed: "failed", working: "working", running: "running", ready: "ready", idle: "idle", done: "done", finished: "finished" };

function alpha(color, a) {
  if (!/^#[0-9a-f]{6}$/i.test(color ?? "")) return color;
  return color + Math.round(a * 255).toString(16).padStart(2, "0");
}

const tone = (t, s) => ({ blocked: t.blocked, failed: t.blocked, working: t.working, running: t.working, ready: t.done, done: t.done })[s.status]
  ?? (s.kind === "agent" ? t.accent : t.dim);

function icon(s, size, color) {
  const p = s?.program;
  if (p?.icon && s.kind === "agent") return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
  return svg(ICON(s?.kind === "task" ? "layers" : "terminal")).size(size).flex_none().text_color(color);
}

const message = () => shared("shells.message") ?? null;
const say = (text, ok = true) => setShared("shells.message", text ? { text, ok } : null);

export default class Shells extends View {
  init(_props, cx) {
    this.part = props()?.part ?? (props()?.poll ? "poll" : props()?.overlay ? "launcher" : null);
    if (this.part === "launcher") return this.launch(cx);
    if (this.part === "poll") {
      this.placed = JSON.parse(localStorage.getItem("placed") || "{}");
      cx.timer.every(2000, (cx) => this.poll(cx));
      const children = (cx) => {
        if (this.asking) return;
        this.asking = true;
        cx.spawn(async () => {
          // A missed answer keeps the last list; the next poll asks again.
          try { await pollChildren(); } catch (error) { console.log(`shells: ${error?.message ?? error}`); } finally { this.asking = false; }
        });
      };
      cx.timer.every(4000, children);
      children(cx);
      return;
    }
    if (this.part === "list") {
      this.handle = cx.focus_handle();
      this.scroll = ScrollHandle.new();
      this.armed = null; // the shell that a second x stops
      setShared("shells.overlay", props().overlay);
      cx.timer.after(50, () => this.handle.focus());
      this.warm(cx);
    }
    if (this.part === "output") this.load(cx);
  }

  // mod.open: the dialog opens, or closes when it is open.
  launch(cx) {
    const own = props().overlay;
    if (shared("shells.overlay")) {
      closeShells();
      return closeOverlay(own);
    }
    const f = focused();
    setShared("shells.where", f ? { space: f.space, tab: f.tab } : null);
    setShared("tasks.ended", null);
    say(null);
    openShells();
    closeOverlay(own);
  }

  // The selected sub-agent's viewer first, then the others'. Once Herdr lists the selected
  // one, it takes the place of "Starting…" (if it is still the one selected).
  warm(cx) {
    const sel = selected();
    const sessions = [sel, ...shells().filter((s) => s !== sel)].filter((s) => s?.session && s.live).slice(0, 8);
    if (!sessions.length) return;
    cx.spawn(async (cx) => {
      for (const s of sessions) {
        try { await startViewer(s); }
        catch (error) { if (s === sel) say(String(error?.message ?? error), false); }
      }
      if (!sel?.session || shared("shells.shown")) return;
      for (let n = 0; n < 100; n++) {
        if (shared("shells.selected") !== sel.key || shared("shells.overlay") !== props().overlay) return;
        if (terminalOf(sel)) return openShells(sel.key);
        await cx.sleep(100);
      }
      say(`The view of ${sel.name} did not start.`, false);
    });
  }

  // A ready worktree's agent goes into a tab by itself, once: closing that tab later is the person's choice.
  poll(cx) {
    if (!shared("shells.overlay")) tidyViewers();
    // Their finished terminals go with the old records.
    const old = prune();
    if (old.length) cx.spawn(async () => { for (const address of old) await hc(["rm", address]); });
    const live = new Set(terminals().filter((t) => t.state !== "finished").map((t) => t.address));
    const ready = Object.values(shared("tasks.records") ?? {}).filter((t) => t.labels?.["task.kind"] === "worktree" && live.has(t.address)
      && t.labels["task.state"] === "ready" && !t.labels["herdr.space"] && !this.placed[t.address]);
    const fresh = terminals().filter((t) => t.labels?.["task.kind"] === "worktree" && live.has(t.address)
      && t.labels["task.state"] === "ready" && !t.labels["herdr.space"] && !this.placed[t.address] && !ready.some((r) => r.address === t.address));
    const todo = [...ready, ...fresh];
    if (!todo.length) return;
    for (const task of todo) this.placed[task.address] = true;
    localStorage.setItem("placed", JSON.stringify(this.placed));
    cx.spawn(async () => {
      for (const task of todo) {
        try { await placeTask(task); }
        catch (error) { notify({ title: "Cannot open the worktree's space", body: String(error), level: "error" }); }
      }
    });
  }

  // Herdr closes the dialog by itself on Esc in a terminal-less part, a layout switch, quit,
  // or when the shown terminal ends. Only the last one opens it again, on that shell's output.
  async close() {
    if (this.part !== "list" || shared("shells.overlay") !== props().overlay) return;
    const shown = shared("shells.shown");
    let ended = null;
    if (shown) {
      const r = await hc(["get", shown, "--json"]);
      try {
        const got = JSON.parse(r.stdout);
        if (got.state === "finished") ended = { code: got.exit_code ?? null };
      } catch { ended = { code: null }; }
    }
    // An OpenCode sub-agent's viewer ending is no news: the session goes on.
    if (ended && !shared("shells.selected")?.startsWith?.("ses_")) return openShells(shared("shells.selected"), { ended });
    await closeShells();
  }

  load(cx) {
    const s = selected();
    // A live shell without a terminal here is a sub-agent whose viewer is starting.
    if (!s || (s.live && (shared("shells.shown") || s.session))) return;
    this.text = null;
    cx.spawn(async (cx) => {
      try { this.text = await output(s); } catch (error) { this.text = String(error?.message ?? error); }
      cx.notify();
    });
  }

  // ---------------------------------------------------------------- the list

  visible() {
    const groups = sections(shells(), where()), collapsed = shared("shells.collapsed") ?? {};
    return SECTIONS.flatMap(([id]) => (collapsed[id] ? [] : groups[id]));
  }

  // A click shows the shell at once. Held arrow keys go fast: the dialog follows once they stop.
  select(key, cx, wait = 0) {
    if (key === shared("shells.selected")) return;
    setShared("shells.selected", key);
    this.armed = null;
    say(null);
    this.pending?.cancel();
    if (wait) this.pending = cx.timer.after(wait, () => openShells(key));
    else openShells(key);
    cx.notify();
  }

  move(d, cx) {
    const list = this.visible();
    if (!list.length) return;
    const at = list.findIndex((s) => s.key === shared("shells.selected"));
    const next = Math.min(Math.max((at < 0 && Math.abs(d) === 1 ? 0 : at + d), 0), list.length - 1);
    this.scroll.scroll_to_item(this.index?.get(list[next].key) ?? 0);
    this.select(list[next].key, cx, 100);
  }

  toggle(id, cx) {
    const collapsed = { ...(shared("shells.collapsed") ?? {}) };
    collapsed[id] = !collapsed[id];
    setShared("shells.collapsed", collapsed);
    cx.notify();
  }

  // ---------------------------------------------------------------- actions

  type() {
    const shown = shared("shells.shown");
    if (shown) run("pane.focus", { terminal: shown });
  }

  keep() {
    const s = selected();
    if (!s?.live || s.session) return;
    run("terminal.keep", { terminal: s.address, place: "tab" });
    closeShells();
  }

  stop(cx) {
    const s = selected();
    if (!s?.live || s.session) return;
    if (this.armed !== s.key) {
      this.armed = s.key;
      say(`Press x again to stop ${s.name}.`, false);
      return cx.notify();
    }
    this.armed = null;
    say(`Stopped ${s.name}.`);
    run("terminal.kill", { terminal: s.address });
  }

  dismiss(cx) {
    const s = selected();
    if (!s || s.live) return;
    cx.spawn(async () => {
      await dismiss(s);
      say(`Dismissed ${s.name}.`);
      openShells(null);
    });
  }

  key(e, cx) {
    const key = e.key_char?.length === 1 && !e.modifiers.control && !e.modifiers.alt ? e.key_char : e.keystroke;
    if (["j", "down"].includes(key)) return this.move(1, cx);
    if (["k", "up"].includes(key)) return this.move(-1, cx);
    if (["g", "home"].includes(key)) return this.move(-Infinity, cx);
    if (["G", "end"].includes(key)) return this.move(Infinity, cx);
    if (key === "enter") return this.type();
    if (key === "escape") return closeShells();
    if (key === "t") return this.keep();
    if (key === "x") return this.stop(cx);
    if (key === "d") return this.dismiss(cx);
  }

  // ---------------------------------------------------------------- view

  render(cx) {
    const t = theme();
    if (!["header", "list", "bar", "output", "footer"].includes(this.part)) return div();
    const box = v_flex().size_full().min_w(0).text_size(13).text_color(t.foreground);
    if (this.part === "header") return box.bg(t.popover).child(this.header(t));
    if (this.part === "list") return box.bg(t.popover).child(this.list(t));
    if (this.part === "bar") return box.child(this.bar(t));
    if (this.part === "output") return box.child(this.output(t));
    return box.bg(t.popover).child(this.footer(t));
  }

  ui(t) {
    const kbd = (text, color = t.dim, bg = alpha(t.foreground, 0.07)) =>
      h_flex().flex_none().px(5).h(18).min_w(18).items_center().justify_center().rounded(4).bg(bg).text_size(10.5).text_color(color).child(text);
    const button = (id, label, key, click, kind = "") => {
      const [bg, fg, border] = kind === "primary" ? [t.solid, t.solid_foreground, t.solid]
        : kind === "danger" ? [t.blocked, t.background, t.blocked] : [t.raised, t.foreground, t.border];
      return h_flex().id(`btn-${id}`).flex_none().h(32).px(12).gap(8).items_center().rounded(8).cursor_pointer()
        .border(1).border_color(border).bg(bg).text_color(fg).font_medium().text_size(12.5)
        .hover((s) => s.opacity(0.88)).on_click((_e, cx) => click(cx))
        .child(label)
        .when(Boolean(key), (el) => el.child(kbd(key, kind ? fg : t.dim, kind ? alpha(t.background, 0.18) : alpha(t.foreground, 0.07))));
    };
    const badge = (text, color) => h_flex().flex_none().h(20).px(7).items_center().rounded_full()
      .bg(alpha(color, 0.14)).text_color(color).text_size(11).font_medium().child(text);
    return { kbd, button, badge };
  }

  header(t) {
    const w = where(), space = spaces().find((s) => s.id === w?.space);
    const tab = space?.tabs.find((x) => x.id === w?.tab);
    const n = shells().length;
    return h_flex().size_full().px(20).gap(12).items_center().border_b(1).border_color(t.border)
      .child(div().flex_none().size(34).rounded(9).bg(alpha(t.accent, 0.16)).flex().items_center().justify_center()
        .child(svg(ICON("terminal")).size(17).text_color(t.accent)))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().font_semibold().text_size(14.5).child("Shells"))
        .child(h_flex().gap(6).items_center().text_size(12).text_color(t.muted)
          .when(Boolean(space), (el) => el.child(svg(ICON("folder")).size(12)).child(div().truncate().child(space.name))
            .child(div().text_color(t.dim).child("·")).child(div().truncate().child(`Tab ${tab?.name ?? ""}`))
            .child(div().text_color(t.dim).child("·")))
          .child(div().flex_none().child(`${n} ${n === 1 ? "shell" : "shells"}`))))
      .child(div().id("shells-close").flex_none().size(28).rounded(6).flex().items_center().justify_center().cursor_pointer()
        .text_size(11).text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip("Close (Esc)").on_click(() => closeShells()).child("Esc"));
  }

  list(t) {
    const ui = this.ui(t);
    const groups = sections(shells(), where()), collapsed = shared("shells.collapsed") ?? {};
    const sel = shared("shells.selected"), now = Date.now();
    const rows = [];
    this.index = new Map(); // a shell's place among the rows, section headings included
    for (const [id, label] of SECTIONS) {
      const items = groups[id];
      rows.push(h_flex().id(`sec-${id}`).flex_none().h(30).px(6).gap(6).items_center().rounded(6).cursor_pointer()
        .text_size(11.5).font_semibold().text_color(t.muted).hover((s) => s.bg(t.hover))
        .on_click((_e, cx) => this.toggle(id, cx))
        .child(svg(ICON(collapsed[id] ? "chevron-right" : "chevron-down")).size(13).text_color(t.dim))
        .child(div().flex_1().child(label))
        .child(div().text_color(t.dim).font_normal().child(String(items.length))));
      if (collapsed[id]) continue;
      if (!items.length) rows.push(div().flex_none().h(28).pl(30).text_size(12).text_color(t.dim).child("Nothing runs here."));
      for (const s of items) {
        this.index.set(s.key, rows.length);
        rows.push(this.row(s, s.key === sel, t, ui, id === "everywhere", now));
      }
    }
    return v_flex().id("shells-list").key_context("Shells").track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .on_mouse_down("left", () => this.handle.focus())
      .size_full().pr(8).gap(2).overflow_y_scrollbar().track_scroll(this.scroll)
      .children(rows);
  }

  row(s, on, t, ui, elsewhere, now) {
    const c = tone(t, s);
    const where = elsewhere && s.place?.space ? spaces().find((x) => x.id === s.place.space)?.name : null;
    const kind = s.kind === "agent" ? s.tag ?? s.program?.name ?? "agent" : s.labels["task.kind"] === "worktree" ? s.labels["task.branch"] ?? (s.status === "running" ? "naming the branch" : "worktree") : s.kind;
    const sub = [kind, where, folder(s.cwd), ago(s.created, now)].filter(Boolean).join(" · ");
    return h_flex().id(`shell-${s.key}`).flex_none().h(40).px(10).gap(10).items_center().rounded(8).cursor_pointer()
      .when(on, (el) => el.bg(t.selected)).when(!on, (el) => el.hover((x) => x.bg(t.hover)))
      .on_click((_e, cx) => { this.handle.focus(); this.select(s.key, cx); })
      .child(div().flex_none().size(26).rounded(7).bg(alpha(c, 0.14)).flex().items_center().justify_center().child(icon(s, 14, c)))
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().text_size(13).when(on, (el) => el.font_medium()).child(s.name))
        .child(div().truncate().text_size(11).text_color(t.dim).child(sub)))
      .when(["working", "running"].includes(s.status), (el) => el.child(svg(ICON("spinner")).size(13).flex_none().text_color(c).spin(900)))
      .when(!["working", "running", "idle"].includes(s.status), (el) => el.child(ui.badge(WORD[s.status] ?? s.status, c)));
  }

  bar(t) {
    const s = selected();
    if (!s) return h_flex().size_full().px(12).items_center().text_color(t.dim).text_size(12).child("No shell selected.");
    const c = tone(t, s);
    const ended = s.live && !shared("shells.shown");
    const detail = [WORD[s.status] ?? s.status, ended && "ended", s.exit != null && `exit ${s.exit}`, folder(s.cwd), s.address].filter(Boolean).join(" · ");
    return h_flex().size_full().px(12).gap(10).items_center()
      .child(icon(s, 15, c))
      .child(div().flex_none().max_w(320).truncate().font_medium().child(s.name))
      .child(div().flex_1().truncate().text_size(11.5).text_color(t.dim).child(detail));
  }

  output(t) {
    const s = selected();
    if (!s) return v_flex().size_full().items_center().justify_center().gap(10).text_color(t.dim)
      .child(svg(ICON("terminal")).size(22)).child(shells().length ? "Select a shell." : "No shells run.");
    if (s.live && s.session) return v_flex().size_full().items_center().justify_center().gap(10).text_color(t.dim)
      .child(svg(ICON("spinner")).size(18).spin(900)).child(`Starting the view of ${s.name}…`);
    if (this.text == null) return v_flex().size_full().items_center().justify_center().child(svg(ICON("spinner")).size(18).text_color(t.dim).spin(900));
    return div().id("shells-output").size_full().p(12).overflow_y_scrollbar()
      .font_family(settings().font_family ?? "JetBrains Mono").text_size(11.5).text_color(t.muted)
      .children(this.text.split("\n").map((line) => div().min_h(16).child(line || " ")));
  }

  footer(t) {
    const ui = this.ui(t), s = selected(), m = message();
    // Done: muted. Failed: red with an x.
    const color = m && !m.ok ? t.blocked : t.muted;
    const actions = [];
    if (s?.live && !s.session) actions.push(ui.button("stop", "Stop", "x", (cx) => this.stop(cx), "danger"), ui.button("keep", "Keep as tab", "t", () => this.keep()));
    if (s && !s.live) actions.push(ui.button("dismiss", "Dismiss", "d", (cx) => this.dismiss(cx)));
    if (s?.live && shared("shells.shown")) actions.push(ui.button("type", "Type", "↵", () => this.type(), "primary"));
    actions.push(ui.button("close", "Close", "Esc", () => closeShells()));
    return h_flex().size_full().px(20).gap(8).items_center().border_t(1).border_color(t.border).bg(alpha(t.background, 0.35))
      .child(h_flex().flex_1().min_w(0).gap(8).items_center().text_size(12.5).text_color(color)
        .when(Boolean(m) && !m.ok, (el) => el.child(svg(ICON("x")).size(14)))
        .child(div().truncate().child(m?.text ?? "")))
      .children(actions);
  }
}
