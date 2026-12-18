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
// t keeps it as a tab, x stops it (twice), d dismisses a finished one, / filters, ? shows every key, Esc closes.
// In the filter: arrows (or Ctrl-j/k, Ctrl-n/p) select, ↵ goes back to the list, Esc clears it.

import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, ScrollHandle } from "gpui-base";
import { closeOverlay, focused, hc, notify, props, run, setShared, shared, spaces, terminals, settings, theme } from "herdr";
import {
  SECTIONS, ago, closeShells, dismiss, folder, openShells, output, placeTask, prune, sections, selected, shells, startViewer, terminalOf, tidyViewers, where,
} from "./data.js";
import { pollChildren } from "./children.js";
import { ICON, STATES, alpha, badge, button, card, cardBar, empty, footer, header, keyList, loading, search } from "./ui.js";

const WORD = { ...STATES, failed: "Failed", running: "Running", ready: "Ready", finished: "Done" };
const HELP = [{ id: "list", title: "Shells", rows: [
  ["j k ↓ ↑", "Select the next or previous shell"],
  ["g G", "Select the first or last shell"],
  ["↵", "Type in the shell (click the list to come back)"],
  ["t", "Keep the shell as a tab"],
  ["x x", "Stop the shell"],
  ["d", "Dismiss a finished shell"],
  ["/", "Filter the shells"],
  ["?", "Show or hide every key"],
  ["Esc", "Clear the filter, else close"],
] }, { id: "filter", title: "Filter", rows: [
  ["↓ ↑", "Select the next or previous shell"],
  ["Ctrl-j Ctrl-k", "Select the next or previous shell"],
  ["↵", "Go back to the list"],
  ["Esc", "Clear the filter"],
] }];
const help = () => Boolean(shared("shells.help"));
const showHelp = (on) => setShared("shells.help", on);
function typingIn(terminal) {
  const f = focused();
  return !!terminal && !f?.pane && f?.terminal === terminal;
}

const tone = (t, s) => ({ blocked: t.blocked, failed: t.blocked, working: t.working, running: t.working, ready: t.done, done: t.done })[s.status]
  ?? (s.kind === "agent" ? t.accent : t.dim);

function icon(s, size, color) {
  const p = s?.program;
  if (p?.icon && s.kind === "agent") return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
  return svg(ICON(s?.kind === "task" ? "layers" : "terminal")).size(size).flex_none().text_color(color);
}

// The filter is shared state: showing another shell opens a new dialog, with a new list.
const query = () => (shared("shells.filter") ?? "").trim().toLowerCase();
// Each word of the query is in the shell's name, kind, model, branch, folder or address.
function matches(s, q) {
  if (!q) return true;
  const text = [s.name, s.kind, s.tag, s.program?.name, s.labels?.["task.branch"], folder(s.cwd), s.address].filter(Boolean).join(" ").toLowerCase();
  return q.split(/\s+/).every((word) => text.includes(word));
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
      this.filter = InputState.new({ placeholder: "Filter shells", value: shared("shells.filter") ?? "" });
      this.filter.on("change", (_e, cx) => {
        setShared("shells.filter", this.filter.value());
        this.scroll.scroll_to_item(0);
        cx.notify();
      });
      this.filter.on("focus", (_e, cx) => { this.filtering(true); cx.notify(); });
      cx.bind_keys([
        ...["down", "ctrl-j", "ctrl-n"].map((keystroke) => ({ keystroke, action: "shells_down", context: "ShellsFilter > Input" })),
        ...["up", "ctrl-k", "ctrl-p"].map((keystroke) => ({ keystroke, action: "shells_up", context: "ShellsFilter > Input" })),
        { keystroke: "enter", action: "shells_enter", context: "ShellsFilter > Input" },
        { keystroke: "escape", action: "shells_escape", context: "ShellsFilter > Input" },
      ]);
      // Herdr gives the terminal focus on open. Only take it back for list navigation.
      if (!props().typing) cx.timer.after(50, () => (shared("shells.filtering") ? this.filter.focus() : this.handle.focus()));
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

  // Place each worktree once. A plain checkout gets a shell after its setup terminal exits.
  poll(cx) {
    if (!shared("shells.overlay")) tidyViewers();
    // Their finished terminals go with the old records.
    const old = prune();
    if (old.length) cx.spawn(async () => { for (const address of old) await hc(["rm", address]); });
    const live = new Map(terminals().filter((t) => t.state !== "finished").map((t) => [t.address, t]));
    const unplaced = (t) => t.labels?.["task.kind"] === "worktree" && t.labels["task.state"] === "ready"
      && !t.labels["herdr.space"] && !this.placed[t.address];
    const ready = Object.values(shared("tasks.records") ?? {}).filter((t) => {
      if (!unplaced(t)) return false;
      if (!t.labels["task.open-space"]) return live.has(t.address);
      return t.state === "finished" && t.exit_code === 0 && Boolean(t.labels["task.path"]);
    });
    const fresh = [...live.values()].filter((t) => unplaced(t) && !t.labels["task.open-space"]
      && !ready.some((r) => r.address === t.address));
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
    const q = query();
    const groups = sections(shells().filter((s) => matches(s, q)), where()), collapsed = shared("shells.collapsed") ?? {};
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

  // ---------------------------------------------------------------- the filter

  filtering(on) {
    if (Boolean(shared("shells.filtering")) !== on) setShared("shells.filtering", on);
  }

  startFilter() {
    this.filtering(true);
    this.filter.focus();
  }

  // ↵ keeps the filter, Esc clears it. Either way the list gets the keyboard, on a shell it shows.
  stopFilter(clear, cx) {
    this.filtering(false);
    if (clear) { this.filter.set_value(""); setShared("shells.filter", null); }
    this.handle.focus();
    const list = this.visible();
    if (list.length && !list.some((s) => s.key === shared("shells.selected"))) this.select(list[0].key, cx);
    cx.notify();
  }

  // ---------------------------------------------------------------- actions

  type() {
    if (shared("shells.shown")) openShells(shared("shells.selected"), { typing: true });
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
    if (key === "?") return showHelp(!help());
    if (key === "/" && !help()) return this.startFilter();
    if (key === "escape") return help() ? showHelp(false) : query() ? this.stopFilter(true, cx) : closeShells();
    if (key === "t") return this.keep();
    if (key === "x") return this.stop(cx);
    if (key === "d") return this.dismiss(cx);
  }

  // ---------------------------------------------------------------- view

  render(cx) {
    const t = theme();
    if (!this.part || this.part === "launcher" || this.part === "poll") return div();
    const box = v_flex().size_full().min_w(0).text_size(13).text_color(t.foreground);
    if (props().terminal) {
      const color = typingIn(props().terminal) ? t.accent : t.border;
      if (this.part === "side") return box.bg(color);
      box.border_x(1).border_color(color);
      if (this.part === "bottom") return box.rounded_b(10).border_b(1);
      box.rounded_t(10).border_t(1);
      return this.part === "bar" ? box.child(cardBar(t).px(0).child(this.bar(t))) : box;
    }
    if (this.part === "header") return box.bg(t.popover).child(this.header(t));
    if (this.part === "list") return box.child(this.list(t));
    if (this.part === "output") return box.child(card(t).size_full().child(cardBar(t).px(0).child(this.bar(t)))
      .child(div().flex_1().min_h(0).child(this.output(t))));
    return box.bg(t.popover).child(this.footer(t));
  }

  header(t) {
    const w = where(), space = spaces().find((s) => s.id === w?.space);
    const tab = space?.tabs.find((x) => x.id === w?.tab);
    const n = shells().length;
    const place = space ? [svg(ICON("folder")).size(12), div().truncate().child(space.name), div().text_color(t.dim).child("·"),
      div().truncate().child(`Tab ${tab?.name ?? ""}`), div().text_color(t.dim).child("·")] : [];
    return header(t, { id: "shells", icon: ICON("terminal"), title: help() ? "Keys" : "Shells", close: () => closeShells(),
      subtitle: h_flex().min_w(0).gap(6).items_center().children(place).child(div().flex_none().child(`${n} ${n === 1 ? "shell" : "shells"}`)) });
  }

  list(t) {
    const q = query();
    const groups = sections(shells().filter((s) => matches(s, q)), where()), collapsed = shared("shells.collapsed") ?? {};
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
      if (!items.length) rows.push(div().flex_none().h(28).pl(30).text_size(12).text_color(t.dim).child(q ? "No shell matches." : "Nothing runs here."));
      for (const s of items) {
        this.index.set(s.key, rows.length);
        rows.push(this.row(s, s.key === sel, t, id === "everywhere", now));
      }
    }
    const keys = v_flex().id("shells-list").key_context("Shells").track_focus(this.handle)
      .on_key_down((e, cx) => this.key(e, cx))
      .on_mouse_down("left", () => { this.filtering(false); this.handle.focus(); })
      .flex_1().min_h(0).p(6);
    // The search box sits in the card's bar as a row sits in the list: 6 px from the card's
    // edges, 10 px inner padding, 8 px corners. 32 px high, so the bar is 44 px like the shell's.
    const filter = search(t, Input.new(this.filter).flex_1().h(30).text_color(t.foreground), { on: Boolean(shared("shells.filtering")), hint: "/" })
      .key_context("ShellsFilter").flex_1().h(32);
    return card(t, !typingIn(shared("shells.shown"))).size_full()
      .on_action("shells_down", (_e, cx) => this.move(1, cx))
      .on_action("shells_up", (_e, cx) => this.move(-1, cx))
      .on_action("shells_enter", (_e, cx) => this.stopFilter(false, cx))
      .on_action("shells_escape", (_e, cx) => this.stopFilter(true, cx))
      .child(cardBar(t).px(6).child(filter))
      .child(help() ? keys.child(keyList(t, "shells-keys", HELP, "list"))
        : keys.gap(2).overflow_y_scrollbar().track_scroll(this.scroll).children(rows));
  }

  row(s, on, t, elsewhere, now) {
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
      .when(!["working", "running", "idle"].includes(s.status), (el) => el.child(badge(t, WORD[s.status] ?? s.status, c)));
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
    if (!s) return empty(t, shells().length ? "Select a shell." : "No shells run.", ICON("terminal"));
    if (s.live && s.session) return loading(t, `Starting the view of ${s.name}…`);
    if (this.text == null) return loading(t);
    return div().id("shells-output").size_full().p(12).overflow_y_scrollbar()
      .font_family(settings().font_family ?? "JetBrains Mono").text_size(11.5).text_color(t.muted)
      .children(this.text.split("\n").map((line) => div().min_h(16).child(line || " ")));
  }

  footer(t) {
    const s = selected(), m = message();
    const actions = [];
    if (s?.live && !s.session) actions.push(button(t, "btn-stop", "Stop", (cx) => this.stop(cx), { kind: "danger", key: "x" }), button(t, "btn-keep", "Keep as tab", () => this.keep(), { key: "t" }));
    if (s && !s.live) actions.push(button(t, "btn-dismiss", "Dismiss", (cx) => this.dismiss(cx), { key: "d" }));
    if (s?.live && shared("shells.shown")) actions.push(button(t, "btn-type", "Type", () => this.type(), { kind: "primary", key: "↵" }));
    return footer(t, { id: "shells", status: m?.text ?? "", error: Boolean(m) && !m.ok, actions: help() ? [] : actions,
      help: { open: help(), toggle: () => showHelp(!help()) } });
  }
}
