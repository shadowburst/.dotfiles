// History: the newest agent sessions on this computer (OpenCode, Claude Code, Codex), read
// from each agent's own storage by sessions.py, to open one again. One that a terminal shows
// now has a dot, and opening it goes to that terminal; any other opens in a new tab of the
// space that shows its folder, else in a new space.
// A dialog. Key command: "mod.open:history" (toggles). Type to filter, ↑/↓ (or Ctrl+J/K, Ctrl+N/P) and Enter to open,
// ctrl+d to hide a session, ctrl+r to read again, Esc to close.
// A scope shows only the sessions of one worktree, of one repository (all its worktrees), or all.
// It starts on the worktree of the focused terminal; Tab / Shift+Tab widen and narrow it, and
// Alt+↓ or a click on it lists every repository and worktree.

import { View, div, image, svg } from "gpui-kit";
import { h_flex, v_flex, Input, InputState, Popup, ScrollHandle } from "gpui-base";
import { agents, appHome, closeOverlay, exec, focused, home, panes, props, run, setShared, shared, spaces, theme } from "herdr";

const LIMIT = 200; // the scope filters these, so read more than one screen
const HIDDEN = "history.hidden"; // shared: the session ids hidden with ctrl+d or ×, newest last
const KEEP_HIDDEN = 500;
const ICON = (name) => `mods/workspace-chrome/${name}.svg`;
const AGENTS = { opencode: "OpenCode", claude: "Claude Code", codex: "Codex" };
const DAY = 86_400_000;

// A theme color with an alpha (0..1); theme colors are #rrggbb.
function alpha(color, a) {
  if (!/^#[0-9a-f]{6}$/i.test(color ?? "")) return color;
  return color + Math.round(a * 255).toString(16).padStart(2, "0");
}

function age(ms, now) {
  const m = Math.max(0, Math.round((now - ms) / 60_000));
  if (m < 1) return "now";
  if (m < 60) return `${m}m`;
  if (m < 1440) return `${Math.round(m / 60)}h`;
  if (m < 10080) return `${Math.round(m / 1440)}d`;
  return `${Math.round(m / 10080)}w`;
}

function group(ms, now) {
  const today = new Date(now).setHours(0, 0, 0, 0);
  if (ms >= today) return "Today";
  if (ms >= today - DAY) return "Yesterday";
  if (ms >= today - 6 * DAY) return "This week";
  return "Older";
}

const short = (folder) => (folder ?? "").replace(home(), "~");
const base = (folder) => (folder ?? "").split("/").filter(Boolean).pop() ?? "";
const repoName = (repo) => base(repo).replace(/\.git$/, "");

// A scope: "all", "repo:<main checkout>" or "tree:<worktree>" (sessions.py gives each session both).
function inScope(s, scope) {
  if (!scope || scope === "all") return true;
  return scope.startsWith("repo:") ? s.repo === scope.slice(5) : s.tree === scope.slice(5);
}

// The local folder of the focused terminal, else of the shown space; "" on another machine.
function callerFolder() {
  const f = focused();
  const sp = spaces().find((s) => s.id === f?.space) ?? spaces().find((s) => s.active);
  if (sp?.machine) return "";
  if (f?.cwd) return f.cwd;
  const tabs = new Set((sp?.tabs ?? []).map((t) => t.id));
  return panes().find((p) => tabs.has(p.tab) && p.cwd)?.cwd || sp?.folder || "";
}

// The command that continues a session, in its own folder.
function argv(s) {
  if (s.agent === "claude") return ["claude", "--resume", s.id];
  if (s.agent === "codex") return ["codex", "--no-daemon", "-c", `projects={${JSON.stringify(s.folder)}={trust_level="trusted"}}`, "resume", s.id];
  return ["opencode", "--session", s.id];
}

// A local space whose terminals are in the folder (or under it), else the space's own folder.
function spaceOf(folder) {
  return spaces().find((sp) => {
    if (sp.machine) return false;
    const tabs = new Set(sp.tabs.map((t) => t.id));
    const cwd = panes().find((p) => tabs.has(p.tab) && p.cwd)?.cwd || sp.folder;
    return cwd === folder || cwd?.startsWith(`${folder}/`);
  });
}

export default class History extends View {
  init(_props, cx) {
    this.sessions = null; // from sessions.py; null while the first read runs
    this.error = "";
    this.loading = false;
    this.filter = "";
    this.at = 0;
    this.hover = null;
    this.now = Date.now();
    this.folder = callerFolder();
    this.here = null; // {repo, tree, branch} of this.folder, from sessions.py
    this.scope = null; // set on the first read: the caller's worktree
    this.scopesOpen = false;
    this.scopeAt = 0;
    this.scopeOver = false;
    this.handle = cx.focus_handle();
    this.scroll = ScrollHandle.new();
    this.scopeScroll = ScrollHandle.new();
    this.input = InputState.new({ placeholder: "Filter by title or folder" });
    this.input.on("change", (_e, cx) => {
      this.filter = this.input.value();
      this.at = 0;
      this.scroll.scroll_to_item(0);
      cx.notify();
    });
    this.input.on("submit", (_e, cx) => {
      if (this.scopesOpen) return this.pickScope(this.scopes()[this.scopeAt]?.key, cx);
      this.open(this.rows()[this.at]);
    });
    // The text field keeps Tab and Escape for itself; these win inside this dialog.
    cx.bind_keys(["History", "History > Input"].flatMap((context) => [
      { keystroke: "tab", action: "history_wider", context },
      { keystroke: "shift-tab", action: "history_narrower", context },
      { keystroke: "alt-down", action: "history_scopes", context },
      { keystroke: "escape", action: "history_escape", context },
      // The search field keeps the letters: Ctrl-j/n and Ctrl-k/p move the list.
      ...["ctrl-j", "ctrl-n"].map((keystroke) => ({ keystroke, action: "history_down", context })),
      ...["ctrl-k", "ctrl-p"].map((keystroke) => ({ keystroke, action: "history_up", context })),
    ]));
    this.input.focus();
    cx.timer.after(600, () => this.input.focus());
    this.refresh(cx);
  }

  refresh(cx) {
    if (this.loading) return;
    this.loading = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await exec("python3", ["-I", `${appHome()}/mods/history/sessions.py`, String(LIMIT), this.folder, ...(shared(HIDDEN) ?? [])], { timeout: 30_000 });
        if (r.code !== 0) throw new Error(r.stderr.trim().split("\n").at(-1) || `sessions.py exited ${r.code}`);
        const { here, sessions } = JSON.parse(r.stdout);
        this.sessions = sessions;
        this.here = here;
        this.scope ??= this.levels()[0];
        this.error = "";
      } catch (error) {
        this.error = error instanceof Error ? error.message : String(error);
      }
      this.loading = false;
      this.now = Date.now();
      cx.notify();
    });
  }

  close() {
    closeOverlay(props().overlay);
  }

  visible() {
    const hidden = new Set(shared(HIDDEN) ?? []);
    return (this.sessions ?? []).filter((s) => !hidden.has(s.id));
  }

  rows() {
    const f = this.filter.trim().toLowerCase();
    return this.visible().filter((s) => inScope(s, this.scope) && (!f || `${s.title} ${short(s.folder)}`.toLowerCase().includes(f)));
  }

  // Every scope: all, then each repository (the caller's first, then the newest) with its worktrees.
  // A repository with one checkout and no worktree is one row.
  scopes() {
    const visible = this.visible();
    const repos = new Map(); // repo -> Map(tree -> {branch, count})
    const add = (p, n) => {
      if (!repos.has(p.repo)) repos.set(p.repo, new Map());
      const trees = repos.get(p.repo);
      const tree = trees.get(p.tree) ?? { branch: p.branch, count: 0 };
      tree.count += n;
      trees.set(p.tree, tree);
    };
    if (this.here) add(this.here, 0);
    for (const s of visible) add(s, 1);
    const out = [{ key: "all", label: "All folders", title: "All folders", hint: "", count: visible.length, icon: "layers" }];
    for (const [repo, trees] of repos) {
      const name = repoName(repo);
      if (trees.size === 1 && trees.has(repo)) {
        const { branch, count } = trees.get(repo);
        out.push({ key: `tree:${repo}`, label: name, title: name, hint: branch, tip: short(repo), count, icon: "folder" });
        continue;
      }
      const total = [...trees.values()].reduce((sum, t) => sum + t.count, 0);
      out.push({ key: `repo:${repo}`, label: name, title: `${name} · all worktrees`, hint: "all worktrees", tip: short(repo), count: total, icon: "folder" });
      for (const [tree, { branch, count }] of trees) {
        const label = branch || base(tree);
        out.push({ key: `tree:${tree}`, label, title: `${name} › ${label}`, hint: "", tip: short(tree), count, icon: "git-branch", nested: true });
      }
    }
    return out;
  }

  // What Tab steps through: the caller's worktree, its repository, then all.
  levels() {
    if (!this.here) return ["all"];
    const { repo, tree } = this.here;
    const others = repo !== tree || this.visible().some((s) => s.repo === repo && s.tree !== tree);
    return [`tree:${tree}`, ...(others ? [`repo:${repo}`] : []), "all"];
  }

  setScope(scope, cx) {
    this.scope = scope;
    this.at = 0;
    this.scroll.scroll_to_item(0);
    cx.notify();
  }

  // Tab: one level wider (by: 1) or narrower (by: -1); from a scope picked in the list, the first.
  stepScope(by, cx) {
    if (this.scopesOpen) return;
    const levels = this.levels();
    const i = levels.indexOf(this.scope);
    this.setScope(i < 0 ? levels[0] : levels[(i + by + levels.length) % levels.length], cx);
  }

  showScopes(open, cx) {
    this.scopesOpen = open;
    if (open) {
      this.scopeAt = Math.max(0, this.scopes().findIndex((o) => o.key === this.scope));
      this.scopeScroll.scroll_to_item(this.scopeAt);
    }
    this.input.focus();
    cx.notify();
  }

  pickScope(scope, cx) {
    this.scopesOpen = false;
    if (scope) this.setScope(scope, cx);
    cx.notify();
  }

  escape(cx) {
    if (this.scopesOpen) this.showScopes(false, cx);
    else this.close();
  }

  open(s) {
    if (!s) return;
    this.close();
    // A live one: its tab if Herdr shows it, else a peek over the tab.
    if (s.live) return run(agents().some((a) => a.address === s.live) ? "agent.focus" : "terminal.peek", { terminal: s.live });
    const space = spaceOf(s.folder);
    if (space) run("tab.new", { space: space.id, folder: s.folder, argv: argv(s) });
    else run("space.new", { folder: s.folder, argv: argv(s), machine: "" });
  }

  hide(s) {
    if (!s) return;
    setShared(HIDDEN, [...(shared(HIDDEN) ?? []).filter((id) => id !== s.id), s.id].slice(-KEEP_HIDDEN));
  }

  iconButton(id, icon, tip, action) {
    const t = theme();
    return div().id(id).size(28).flex_none().flex().items_center().justify_center().rounded(6)
      .text_color(t.muted).cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
      .role("button").accessibility_label(tip).tooltip(tip).on_click(action).child(icon);
  }

  // The scope button in the filter bar, and its list of every scope.
  scopeView(t) {
    const options = this.scopes();
    const current = options.find((o) => o.key === this.scope) ?? options[0];
    const trigger = h_flex().id("history-scope").flex_none().max_w(320).h(26).px(8).gap(6).items_center().rounded(5)
      .cursor_pointer().bg(this.scopesOpen ? t.selected : alpha(t.foreground, 0.06)).hover((s) => s.bg(t.hover))
      .role("button").accessibility_label(`Scope: ${current.title}`)
      .tooltip(`Scope: ${current.tip ?? current.title} (Tab, Alt+↓)`)
      .on_hover((hovered) => { this.scopeOver = hovered; })
      .on_click((_e, cx) => this.showScopes(!this.scopesOpen, cx))
      .child(svg(ICON(current.icon)).size(13).flex_none().text_color(this.scope === "all" ? t.dim : t.accent))
      .child(div().min_w(0).truncate().text_size(12).text_color(t.foreground).child(current.title))
      .child(svg(ICON("chevron-down")).size(13).flex_none().text_color(t.muted));
    const list = v_flex().id("history-scopes").w(380).max_h(360).mt(6).p(4).rounded(8).overflow_y_scrollbar()
      .track_scroll(this.scopeScroll).bg(t.popover).border(1).border_color(t.border).shadow_lg()
      .role("list_box").accessibility_label("Scopes")
      .on_mouse_down_out((_e, cx) => { if (!this.scopeOver) this.showScopes(false, cx); })
      .children(options.map((o, i) => h_flex().id(`scope-${i}`).flex_none().h(30).pl(o.nested ? 28 : 8).pr(8).gap(8).items_center()
        .rounded(5).cursor_pointer().role("list_box_option").aria_selected(o.key === this.scope)
        .accessibility_label(`${o.title}; ${o.count} sessions`)
        .when(i === this.scopeAt, (el) => el.bg(t.selected).aria_active_descendant())
        .when(i !== this.scopeAt, (el) => el.hover((s) => s.bg(t.hover)))
        .when(Boolean(o.tip), (el) => el.tooltip(o.tip))
        .on_click((_e, cx) => this.pickScope(o.key, cx))
        .child(svg(ICON(o.icon)).size(13).flex_none().text_color(o.key === this.scope ? t.accent : t.dim))
        .child(div().min_w(0).truncate().text_size(12.5).text_color(t.foreground).when(!o.nested, (el) => el.font_medium()).child(o.label))
        .child(div().flex_1().min_w(0).truncate().text_size(11).text_color(t.dim).child(o.hint))
        .when(o.key === this.scope, (el) => el.child(svg(ICON("check")).size(13).flex_none().text_color(t.accent)))
        .child(div().flex_none().min_w(20).text_right().text_size(11).text_color(t.dim).child(String(o.count)))));
    return Popup.new("history-scope-popup", trigger).anchor("top_right").when(this.scopesOpen, (el) => el.content(list));
  }

  kbd(text, t) {
    return h_flex().flex_none().px(5).h(18).min_w(18).items_center().justify_center().rounded(4)
      .bg(alpha(t.foreground, 0.07)).text_size(10.5).text_color(t.dim).child(text);
  }

  rowView(s, selected, t) {
    const icon = (s.agent === "opencode" ? svg(`icons/${s.agent}.svg`) : image(`icons/${s.agent}.svg`)).size(15);
    const shown = selected || this.hover === s.id;
    return h_flex().id(`h-${s.id}`).h(40).px(10).gap(10).items_center().rounded(8).cursor_pointer()
      .role("list_box_option").aria_selected(selected).accessibility_label(`${s.title}; ${AGENTS[s.agent]}; ${short(s.folder)}${s.live ? "; open now" : ""}`)
      .when(selected, (el) => el.bg(t.selected))
      .when(!selected, (el) => el.hover((st) => st.bg(t.hover)))
      .on_hover((hovered, cx) => {
        this.hover = hovered ? s.id : this.hover === s.id ? null : this.hover;
        cx.notify();
      })
      .on_click(() => this.open(s))
      .child(div().flex_none().size(26).rounded(7).bg(alpha(t.foreground, 0.06)).flex().items_center().justify_center().child(icon))
      .child(v_flex().flex_1().min_w(0)
        .child(div().truncate().text_size(13).text_color(t.foreground).when(selected, (el) => el.font_medium()).child(s.title))
        .child(div().truncate().text_size(11).text_color(t.dim).child(`${short(s.folder)} · ${AGENTS[s.agent]}`)))
      .when(Boolean(s.live), (el) => el.child(h_flex().flex_none().h(20).px(7).gap(5).items_center().rounded_full()
        .bg(alpha(t.working, 0.14)).text_color(t.working).text_size(11).font_medium()
        .child(div().size(6).rounded_full().bg(t.working)).child("open")))
      .child(div().flex_none().w(30).text_size(11.5).text_color(t.dim).text_right().child(age(s.updated, this.now)))
      .child(div().id(`hide-${s.id}`).flex_none().size(22).flex().items_center().justify_center().rounded(5)
        .text_color(t.dim).when(!shown, (el) => el.invisible())
        .hover((st) => st.bg(t.hover).text_color(t.foreground)).tooltip("Hide (Ctrl+D)")
        .on_click((_e, cx) => {
          cx.stop_propagation();
          this.hide(s);
        })
        .child(svg(ICON("x")).size(13)));
  }

  render() {
    const t = theme();
    const rows = this.rows();
    this.at = Math.max(0, Math.min(this.at, rows.length - 1));
    // The list's children: a title for each date group, then its sessions.
    const items = [];
    let last = null;
    rows.forEach((s, i) => {
      const g = group(s.updated, this.now);
      if (g !== last) items.push(div().px(10).pt(items.length ? 14 : 2).pb(4).text_size(11).font_semibold().text_color(t.dim).child(g));
      last = g;
      if (i === this.at) this.atItem = items.length;
      items.push(this.rowView(s, i === this.at, t));
    });
    const refreshIcon = svg("mods/usage/refresh.svg").size(15);
    const empty = this.error
      ? div().text_color(t.blocked).child(this.error)
      : !this.sessions
        ? h_flex().gap(8).items_center().text_color(t.muted).child(svg(ICON("spinner")).size(14).spin(900)).child("Reading sessions…")
        : !this.sessions.length
          ? div().text_color(t.dim).child("No sessions yet.")
          : this.scope && this.scope !== "all" && !this.filter.trim()
            ? v_flex().items_center().gap(6).text_color(t.dim)
              .child(`No session in ${this.scopes().find((o) => o.key === this.scope)?.title ?? "this folder"}.`)
              .child(h_flex().gap(6).items_center().child(this.kbd("Tab", t)).child("widen the scope"))
            : div().text_color(t.dim).child("No session matches.");
    // Only the arrows bring the selection into view, so the wheel can scroll freely.
    if (this.reveal) this.scroll.scroll_to_item(this.atItem);
    this.reveal = false;
    const step = (by, cx) => {
      if (!rows.length) return;
      this.at = Math.max(0, Math.min(rows.length - 1, this.at + by));
      this.reveal = true;
      cx.notify();
    };
    const scopeStep = (by, cx) => {
      const n = this.scopes().length;
      this.scopeAt = Math.max(0, Math.min(n - 1, this.scopeAt + by));
      this.scopeScroll.scroll_to_item(this.scopeAt);
      cx.notify();
    };
    return v_flex().id("history").size_full().bg(t.popover).text_color(t.foreground).text_size(13)
      .key_context("History")
      .track_focus(this.handle)
      .on_action("history_wider", (_e, cx) => this.stepScope(1, cx))
      .on_action("history_narrower", (_e, cx) => this.stepScope(-1, cx))
      .on_action("history_scopes", (_e, cx) => this.showScopes(!this.scopesOpen, cx))
      .on_action("history_escape", (_e, cx) => this.escape(cx))
      .on_action("history_down", (_e, cx) => (this.scopesOpen ? scopeStep : step)(1, cx))
      .on_action("history_up", (_e, cx) => (this.scopesOpen ? scopeStep : step)(-1, cx))
      .on_key_down((e, cx) => {
        const k = e.key;
        if (this.scopesOpen && (k === "down" || k === "up")) scopeStep(k === "down" ? 1 : -1, cx);
        else if (k === "down") step(1, cx);
        else if (k === "up") step(-1, cx);
        else if (k === "d" && e.modifiers.control) this.hide(rows[this.at]);
        else if (k === "r" && e.modifiers.control) this.refresh(cx);
        else return;
        cx.stop_propagation();
      })
      .child(h_flex().flex_none().h(60).px(20).gap(12).items_center().border_b(1).border_color(t.border)
        .child(div().flex_none().size(34).rounded(9).bg(alpha(t.accent, 0.16)).flex().items_center().justify_center()
          .child(svg(ICON("clock")).size(17).text_color(t.accent)))
        .child(v_flex().flex_1().min_w(0).gap(1)
          .child(div().text_size(14.5).font_semibold().child("History"))
          .child(div().text_size(12).text_color(t.muted).truncate().child("Recent agent sessions on this computer")))
        .child(this.iconButton("history-refresh", this.loading ? refreshIcon.spin(900) : refreshIcon, "Read again (Ctrl+R)", (_e, cx) => this.refresh(cx)))
        .child(this.iconButton("history-close", div().text_size(11).text_color(t.dim).child("Esc"), "Close (Esc)", () => this.close())))
      .child(v_flex().flex_1().min_h(0).px(20).pt(16).gap(10)
        .child(h_flex().flex_none().h(34).pl(10).pr(3).gap(8).items_center().rounded(8).border(1).border_color(t.accent).bg(t.background)
          .child(svg(ICON("search")).size(14).text_color(t.dim))
          .child(Input.new(this.input).flex_1().h(30).text_color(t.foreground))
          .child(this.scopeView(t)))
        .child(rows.length
          ? v_flex().id("history-list").flex_1().min_h(0).pb(12).overflow_y_scrollbar().track_scroll(this.scroll)
            .role("list_box").accessibility_label("Agent sessions").children(items)
          : v_flex().flex_1().items_center().justify_center().text_size(12.5).child(empty)))
      .child(h_flex().flex_none().h(40).px(20).gap(14).items_center().border_t(1).border_color(t.border).text_size(11.5).text_color(t.dim)
        .child(h_flex().gap(6).items_center().child(this.kbd("↑↓ Ctrl J/K", t)).child("select"))
        .child(h_flex().gap(6).items_center().child(this.kbd("↵", t)).child("open"))
        .child(h_flex().gap(6).items_center().child(this.kbd("Tab", t)).child("scope"))
        .child(h_flex().gap(6).items_center().child(this.kbd("Ctrl D", t)).child("hide"))
        .child(div().flex_1())
        .when(Boolean(this.error) && rows.length > 0, (el) => el.child(div().truncate().text_color(t.blocked).child(this.error))));
  }
}
