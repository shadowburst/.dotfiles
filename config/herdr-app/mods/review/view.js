import { div, svg } from "gpui-kit";
import { h_flex, v_flex, Input, Scrollbar, Textarea, TextView, v_virtual_list } from "gpui-base";
import { settings, theme } from "herdr";
import { label } from "./data.js";
import { ICON, alpha, badge, card, cardBar, empty, footer, header, iconButton, keyList, loading, refreshIcon, search } from "./ui.js";

const HELP = [
  { id: "scope", title: "Compare", rows: [
    ["a u i", "All local edits, unstaged, or staged"],
    ["b", "Branch commits since the common ancestor"],
    ["B T", "Choose the base or target branch"],
    ["↓ ↑ Ctrl-j Ctrl-k", "Move through search results · Enter selects"],
    ["r", "Refresh the snapshot and check reviewed files"],
  ] },
  { id: "files", title: "Files", rows: [
    ["/", "Find a changed file"],
    ["h l Tab", "Files / diff · Tab switches focus"],
    ["J K", "Next or previous file from either card"],
    ["m", "Mark reviewed and advance, or unmark"],
    ["j k g G", "Down, up, first or last item"],
    ["Ctrl-d Ctrl-u", "Half a page down or up"],
  ] },
  { id: "diff", title: "Diff", rows: [
    ["[ ] Ctrl-k Ctrl-j", "Previous or next change"],
    ["← → 0", "Scroll sideways or return to column one"],
    ["o", "Switch between the old and new sides"],
    ["v V", "Select lines on this side · j/k extends"],
    ["c ↵", "Comment on the line or selection"],
    ["s", "Suggest replacement code"],
    ["Click Drag", "Comment on a line or range"],
    ["Ctrl-s", "Insert the selection as a suggestion in a note"],
    ["Ctrl-↵", "Save · Enter adds a line"],
  ] },
  { id: "notes", title: "Comments and handoff", rows: [
    ["n", "Show all notes, including resolved and outdated"],
    ["e", "Edit the selected note"],
    ["x", "Resolve or reopen the selected note"],
    ["D", "Delete a resolved note"],
    ["y", "Copy open notes as Markdown"],
    ["S", "Paste open notes at the terminal cursor, without Enter"],
    ["?", "Toggle this key list"],
    ["Esc q", "Back or close · Esc cancels an edit"],
  ] },
];

const lineRange = (c) => `${c.side === "left" ? "Old" : "New"} ${c.start}${c.end === c.start ? "" : `–${c.end}`}`;
const counts = (t, f) => h_flex().flex_none().gap(6).text_size(11)
  .when(f.add === null, (el) => el.child("binary"))
  .when(f.add > 0, (el) => el.child(div().text_color(t.ansi2).child(`+${f.add}`)))
  .when(f.del > 0, (el) => el.child(div().text_color(t.ansi1).child(`−${f.del}`)));

function sidebar(v, t, active) {
  const notes = v.panel === "notes" && !v.picker;
  const items = v.items;
  const bar = v.picker ? cardBar(t).px(6).child(search(t, Input.new(v.filter).flex_1().h(30).accessibility_label(`Find ${v.picker}`),
    { on: true, trailing: badge(t, v.picker, t.accent) }).key_context("ReviewFind").flex_1().h(32))
    : cardBar(t).child(div().flex_1().font_medium().text_size(12.5).child(notes ? "Notes" : "Files"))
      .child(div().text_size(11.5).text_color(t.dim).child(String(items.length)));
  const row = (item, i) => {
    const sel = i === v.at;
    const el = h_flex().h(40).gap(10).px(10).items_center().rounded(8).cursor_pointer().text_size(13)
      .when(sel, (e) => e.bg(t.selected).when(active, (e) => e.font_medium().text_color(t.accent)))
      .when(!sel, (e) => e.hover((s) => s.bg(t.hover)))
      .role("list_box_option").aria_selected(sel);
    if (typeof item === "string") return el.child(svg(ICON("branch")).size(13).text_color(t.dim))
      .child(div().flex_1().truncate().child(label(item)))
      .when(item.startsWith("refs/remotes/"), (e) => e.child(badge(t, "remote", t.muted)));
    if (notes) return el.child(v_flex().flex_1().min_w(0).gap(2)
      .child(div().truncate().text_color(item.resolved ? t.dim : t.foreground).child(item.body.split("\n")[0]))
      .child(div().truncate().text_size(11).text_color(t.muted).child(`${lineRange(item)} · ${item.file}`)))
      .when(item.resolved, (e) => e.child(svg(ICON("check")).size(14).text_color(t.ansi2)));
    const status = v.markState(item), count = v.counts.get(item.path);
    const tone = { A: t.ansi2, D: t.ansi1, R: t.ansi4 }[item.status] ?? t.ansi3;
    const slash = item.path.lastIndexOf("/");
    return el.tooltip(item.path)
      .child(div().flex_none().w(14).text_color(tone).font_medium().child(item.status))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().truncate().child(item.path.slice(slash + 1)))
        .when(slash >= 0, (e) => e.child(div().truncate().text_color(t.dim).text_size(11).child(item.path.slice(0, slash)))))
      .when(Boolean(count), (e) => e.child(badge(t, String(count), t.accent, "square-pen")))
      .child(counts(t, item))
      .when(status === "reviewed", (e) => e.child(svg(ICON("circle-check")).size(14).text_color(t.ansi2)))
      .when(status === "changed", (e) => e.child(badge(t, "Changed", t.ansi3)));
  };
  const id = "review-list";
  const list = v_virtual_list(id, items.length, 40, (i) => String(i), ({ start, end }) =>
    items.slice(start, end).map((item, i) => row(item, start + i)))
    .track_scroll(v.sideScroll).size_full().role("list_box").accessibility_label(v.picker ?? (notes ? "Comments" : "Changed files"))
    .on_item_click((key, cx) => {
      if (v.busy || v.editor) return;
      v.at = Number(key);
      if (v.picker) return v.choose(cx);
      v.panel = notes ? "notes" : "diff";
      v.handle.focus();
      v.select(cx);
    });
  return card(t, active).flex_none().w(320).h_full()
    .child(bar)
    .child(v_flex().flex_1().min_h(0).m(6).relative().child(items.length ? list :
      empty(t, v.picker ? "No matches" : notes ? "No comments yet" : "No files changed"))
      .when(items.length > 0, (e) => e.child(Scrollbar.vertical(id).absolute().inset_0())));
}

const HEIGHT = 20;
function codeRow(v, t, row, i) {
  if (row.gap) return h_flex().h(HEIGHT).w_full().items_center().justify_center().text_color(t.dim).bg(alpha(t.foreground, 0.035))
    .child(`⋯  ${row.gap} unchanged ${row.gap === 1 ? "line" : "lines"}`);
  const cursor = i === v.line;
  const selected = v.editor ?? v.selection;
  const note = v.byRow.get(i);
  const side = (name, tone) => {
    const s = row[name];
    const el = h_flex().h_full().flex_1().min_w(0).overflow_hidden().items_center()
      .when(name === "right", (e) => e.border_l(1).border_color(t.border));
    if (!s) return el.bg(alpha(t.foreground, 0.03));
    const chosen = cursor && name === v.side && v.panel === "diff" && !v.picker;
    const marked = note && (note.side ?? "right") === name;
    const picked = selected?.side === name && (v.editor
      ? s.n >= selected.start && s.n <= selected.end
      : i >= Math.min(v.line, selected.line) && i <= Math.max(v.line, selected.line));
    let skip = v.column;
    const parts = [];
    for (const [part, changed] of s.parts) {
      const text = part.slice(skip);
      skip = Math.max(0, skip - part.length);
      if (text) parts.push(div().flex_none().whitespace_nowrap().when(changed && row.change, (e) => e.bg(alpha(tone, 0.32))).child(text));
    }
    return el.bg(picked || chosen ? alpha(t.accent, 0.19) : row.change ? alpha(tone, 0.11) : t.background)
      .child(div().flex_none().w(3).h_full().when(chosen || marked, (e) => e.bg(t.accent)))
      .child(div().w(15).flex_none().text_center().text_color(t.accent).child(marked ? "●" : chosen ? "›" : ""))
      .child(div().w(46).flex_none().pr(10).text_right().text_color(chosen ? t.accent : row.change ? tone : t.dim).child(String(s.n)))
      .children(parts);
  };
  return h_flex().h(HEIGHT).w_full().cursor_pointer().child(side("left", t.ansi1)).child(side("right", t.ansi2));
}

function code(v, t) {
  if (!v.file) return empty(t, v.note ? "File no longer in this diff" : "No changes in this comparison", ICON("git-compare"));
  const diff = v.diff;
  if (!diff) return loading(t, "Comparing files…");
  if (diff.err) return empty(t, diff.err, null, { error: true });
  if (!diff.rows?.length) return empty(t, diff.info || (v.file.before !== v.file.after
    ? `Mode ${v.file.before} → ${v.file.after}` : v.file.status === "R" ? "Renamed without edits" : "No text changes"));
  const id = "review-lines", rows = diff.rows, zoom = settings().zoom || 1;
  const hit = (e) => Math.floor((v.codeScroll.offset().y + e.local_position.y / zoom) / HEIGHT);
  // Virtual rows cannot register mouse handlers. Hit-test the uniform list instead.
  return div().relative().flex_1().min_h(0).id("review-code").font_family(settings().font_family ?? "JetBrains Mono").text_size(12)
    .on_mouse_down("left", (e, cx) => {
      const line = hit(e);
      if (v.editor || v.busy || v.picker || !rows[line] || rows[line].gap) return;
      const x = e.local_position.x / zoom, width = v.codeScroll.viewport_size().width;
      if (x >= width - 10) return;
      const side = x < width / 2 ? "left" : "right";
      if (!rows[line][side]) return;
      v.panel = "diff";
      v.at = v.files.indexOf(v.file);
      v.line = line;
      v.drag = v.selection = { line, side };
      v.handle.focus();
      cx.notify();
    })
    .when(Boolean(v.drag), (el) => el.on_window_mouse_move((e, cx) => {
      if (!v.drag) return;
      if (e.pressed_button !== "left") { v.drag = v.selection = null; return cx.notify(); }
      const i = hit(e);
      if (i !== v.line && rows[i]?.[v.drag.side]) { v.line = i; cx.notify(); }
    }).on_window_mouse_up("left", (_e, cx) => {
      if (!v.drag) return;
      v.drag = null;
      v.compose(cx);
    }))
    .child(v_virtual_list(id, rows.length, HEIGHT, (i) => String(i), ({ start, end }) =>
      rows.slice(start, end).map((row, i) => codeRow(v, t, row, start + i)))
      .track_scroll(v.codeScroll).size_full().accessibility_label("Old and new lines"))
    .child(Scrollbar.vertical(id).absolute().inset_0());
}

function detail(v, t) {
  const c = v.editor || v.note;
  const loc = v.locations.get(c.id);
  const status = !c.id ? "" : !loc?.start ? " · Outdated" : loc.row < 0 ? " · Outside diff" : loc.start !== c.start ? ` · Now ${loc.start}` : "";
  const el = v_flex().flex_none().border_t(1).border_color(t.border).p(12).gap(8).bg(t.surface);
  const bar = h_flex().items_center().gap(8).text_size(12)
    .child(div().flex_1().truncate().font_medium().text_color(status ? t.ansi3 : t.accent)
      .child(`${c.resolved ? "Resolved" : v.editor ? "Comment" : "Open"} · ${lineRange(c)}${status} · ${c.file}`));
  el.child(bar);
  if (v.editor) return el
    .child(div().key_context("ReviewNote").h(112).p(8).rounded(8).border(1).border_color(t.input).bg(t.background)
      .child(Textarea.new(v.box).size_full().accessibility_label("Review comment").font_family(settings().font_family).text_color(t.foreground)));
  return el
    .child(div().id(`review-body-${c.id}`).max_h(150).overflow_y_scrollbar()
      .when(Boolean(status), (e) => e.child(div().font_family(settings().font_family).text_color(t.muted).child(c.lines.join("\n"))))
      .child(TextView.markdown(`review-text-${c.id}`, c.body).raw_html(false).selectable(true)));
}

function workspace(v, t) {
  const left = !v.editor && (v.panel !== "diff" || !!v.picker);
  const f = v.file;
  const path = f ? f.old !== f.path ? `${f.old} → ${f.path}` : f.path : "Diff";
  const bar = cardBar(t).child(div().flex_1().min_w(0).truncate().tooltip(path).font_medium().text_size(12.5).child(path))
    .when(Boolean(f), (el) => el.child(counts(t, f)))
    .when(v.column > 0, (el) => el.child(badge(t, `Col ${v.column + 1}`, t.muted)));
  return h_flex().size_full().min_h(0).gap(12).child(sidebar(v, t, left))
    .child(card(t, !left).flex_1().min_w(0).h_full()
      .child(bar).child(v_flex().flex_1().min_h(0).child(code(v, t)))
      .when(Boolean(v.editor || v.note), (e) => e.child(detail(v, t))));
}

export function renderReview(v) {
  const t = theme();
  const locked = Boolean(v.picker || v.editor || v.busy);
  const ready = v.repo && !v.help;
  const subtitle = v.repo ? h_flex().min_w(0).gap(6).items_center()
    .child(svg(ICON("folder")).size(12)).child(div().truncate().child(v.project))
    .child(div().text_color(t.dim).child("·")).child(svg(ICON("branch")).size(12))
    .child(div().truncate().child(v.comparison)) : null;
  const actions = ready ? [iconButton(t, "review-refresh", refreshIcon(!!v.busy), "Refresh", (_e, cx) => v.refresh(cx), { disabled: locked })] : [];
  const body = v.help ? keyList(t, "review-help", HELP, v.panel) : v.repo ? workspace(v, t)
    : v.error ? empty(t, v.error, ICON("git-branch"), { error: true }) : loading(t, "Looking for the repository…");
  const progress = v.files.filter((f) => v.markState(f) === "reviewed").length;
  const notes = v.open?.length ? ` · ${v.open.length} open ${v.open.length === 1 ? "note" : "notes"}` : "";
  const status = v.busy || v.error || v.message || (ready ? `${progress}/${v.files.length} reviewed${notes}` : "");
  return v_flex().size_full().id("review").key_context("Review").track_focus(v.handle).bg(t.popover).text_color(t.foreground).text_size(13)
    .on_key_down((e, cx) => {
      const m = e.modifiers;
      const typed = e.key_char?.length === 1 && e.key_char > " " && !m.control && !m.alt && !m.platform;
      v.key(typed ? e.key_char : e.keystroke, cx);
    })
    .on_action("review_back", (_e, cx) => v.back(cx))
    .on_action("review_tab", (_e, cx) => { if (!v.help) v.show(v.panel === "diff" ? "files" : "diff", cx); })
    .on_action("review_up", (_e, cx) => v.moveList(-1, cx))
    .on_action("review_down", (_e, cx) => v.moveList(1, cx))
    .on_action("review_choose", (_e, cx) => v.choose(cx))
    .on_action("review_save", (_e, cx) => v.save(cx))
    .on_action("review_suggest", () => v.suggest())
    .on_action("review_paste", (_e, cx) => v.box.replace(cx.read_from_clipboard() ?? ""))
    .on_action("review_newline", () => v.box.replace("\n"))
    .child(header(t, { id: "review", title: v.help ? "Keys" : "Review", subtitle, actions,
      icon: v.help ? "mods/git/keyboard.svg" : ICON("git-compare"), close: (cx) => v.back(cx) }))
    .child(v_flex().flex_1().min_h(0).px(20).py(16).child(body))
    .child(footer(t, { id: "review", status, busy: !!v.busy, error: !!v.error,
      help: !locked && { open: v.help, toggle: (cx) => v.key("?", cx) } }));
}
