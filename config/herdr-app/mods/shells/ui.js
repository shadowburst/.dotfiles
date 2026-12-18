// The parts that every dialog draws the same way: header, footer, buttons, keys,
// badges, search box, loading and empty states, the key list, and the agent words.
// Herdr loads no file from outside a mod's folder, so each mod has a copy of this
// file. tests/ui.mjs makes sure that all copies stay the same: edit one, copy it.

import { div, svg } from "gpui-kit";
import { Button, h_flex, v_flex } from "gpui-base";

export const ICON = (name) => `mods/workspace-chrome/${name}.svg`;

// A theme color with an alpha (0..1). Other values (a name, rgba) stay as they are.
export function alpha(color, a) {
  if (!/^#[0-9a-f]{6}$/i.test(color ?? "")) return color;
  return color + Math.round(a * 255).toString(16).padStart(2, "0");
}

// The words for an agent's state, in every mod.
export const STATES = { blocked: "Needs you", done: "Done", working: "Working", idle: "Idle", unknown: "Unknown" };

// A key, as a small chip.
export function kbd(t, text, color = t.dim, bg = alpha(t.foreground, 0.07)) {
  return h_flex().flex_none().px(5).h(18).min_w(18).items_center().justify_center().rounded(4).bg(bg)
    .text_size(10.5).text_color(color).child(text);
}

// A 32 px button. kind: "primary", "danger" or "" (plain). key: the key that does the
// same, shown on the button. focus: a focus handle; the button shows it with an accent border.
export function button(t, id, label, click, { kind = "", key = "", disabled = false, focus = null } = {}) {
  const [bg, fg, border] = kind === "primary" ? [t.solid, t.solid_foreground, t.solid]
    : kind === "danger" ? [t.blocked, t.background, t.blocked] : [t.raised, t.foreground, t.border];
  return Button.new(id).flex().flex_none().h(32).px(12).gap(8).items_center().rounded(8)
    .border(1).border_color(border).bg(bg).text_color(fg).font_medium().text_size(12.5).disabled(disabled)
    .when(Boolean(focus), (el) => el.track_focus(focus).when(focus.is_focused(), (el) => el.border_color(t.accent)))
    .when(disabled, (el) => el.opacity(0.45))
    .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.opacity(0.88)).on_click((_e, cx) => click(cx)))
    .child(label)
    .when(Boolean(key), (el) => el.child(kbd(t, key, kind ? fg : t.dim, kind ? alpha(t.background, 0.18) : alpha(t.foreground, 0.07))));
}

// A 28 px square button with an icon (an element) or a short text such as "Esc".
export function iconButton(t, id, icon, tip, click, { disabled = false } = {}) {
  return Button.new(id).size(28).flex_none().flex().items_center().justify_center().rounded(6)
    .text_size(11).text_color(t.dim).disabled(disabled)
    .accessibility_label(tip).tooltip(tip)
    .when(disabled, (el) => el.opacity(0.45))
    .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground)).on_click((e, cx) => click(e, cx)))
    .child(typeof icon === "string" && icon.endsWith(".svg") ? svg(icon).size(15) : icon);
}

// The refresh icon, turning while busy.
export function refreshIcon(busy) {
  const icon = svg("mods/usage/refresh.svg").size(15);
  return busy ? icon.spin(900) : icon;
}

// A small pill: a count, a state.
export function badge(t, text, color, icon = null) {
  return h_flex().flex_none().h(20).px(7).gap(4).items_center().rounded_full()
    .bg(alpha(color, 0.14)).text_color(color).text_size(11).font_medium()
    .when(Boolean(icon), (el) => el.child(svg(ICON(icon)).size(11)))
    .child(text);
}

// The 60 px header: the icon tile, the title, a line below it (a text or an element),
// then the actions and the Esc button.
export function header(t, { id = "dialog", icon, title, subtitle = null, actions = [], close, closeTip = "Close (Esc)", closeDisabled = false }) {
  return h_flex().flex_none().h(60).px(20).gap(12).items_center().border_b(1).border_color(t.border)
    .child(div().flex_none().size(34).rounded(9).bg(alpha(t.accent, 0.16)).flex().items_center().justify_center()
      .child(svg(icon).size(17).text_color(t.accent)))
    .child(v_flex().flex_1().min_w(0).gap(1)
      .child(div().truncate().font_semibold().text_size(14.5).child(title))
      .when(subtitle != null, (el) => el.child(typeof subtitle === "string"
        ? div().truncate().text_size(12).text_color(t.muted).child(subtitle)
        : h_flex().min_w(0).gap(6).items_center().text_size(12).text_color(t.muted).child(subtitle))))
    .children(actions)
    .child(iconButton(t, `${id}-close`, "Esc", closeTip, (_e, cx) => close(cx), { disabled: closeDisabled }));
}

// The 52 px footer: the status on the left (a spinner while busy, an x on an error),
// then the actions, then the button that shows every key (help: { open, toggle, key? }).
export function footer(t, { id = "dialog", status = "", busy = false, error = false, actions = [], help = null }) {
  return h_flex().flex_none().size_full().h(52).px(20).gap(8).items_center().border_t(1).border_color(t.border).bg(alpha(t.background, 0.35))
    .child(h_flex().flex_1().min_w(0).gap(8).items_center().text_size(12.5).text_color(error ? t.blocked : t.muted)
      .when(busy && !error, (el) => el.child(svg(ICON("spinner")).size(14).flex_none().spin(900)))
      .when(error && Boolean(status), (el) => el.child(svg(ICON("x")).size(14).flex_none()))
      .child(div().truncate().when(Boolean(status), (el) => el.tooltip(status)).child(status || "")))
    .children(actions)
    .when(Boolean(help), (el) => el.child(keysButton(t, `${id}-help`, help.open, help.toggle, help.key)));
}

// "? Keys": shows or hides the list of every key. key: the key that does the same,
// when "?" types text (a dialog where a text field keeps the keyboard).
export function keysButton(t, id, open, toggle, key = "?") {
  return h_flex().id(id).flex_none().gap(6).items_center().px(6).py(3).rounded(5).cursor_pointer()
    .text_size(11.5).text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
    .accessibility_label(open ? "Close the key list" : "Show every key")
    .on_click((_e, cx) => toggle(cx))
    .child(kbd(t, key)).child(open ? "Close" : "Keys");
}

// Every key, by section, in two columns of about the same height. here: the id of
// the section that comes first, in the accent color. sections: [{ id, title, rows: [[keys, what]] }].
export function keyList(t, id, sections, here = null) {
  const sorted = [...sections].sort((a, b) => (b.id === here) - (a.id === here));
  const section = ({ id, title, rows }) => v_flex().flex_none().gap(2)
    .child(div().pb(6).text_size(11.5).font_semibold().text_color(id === here ? t.accent : t.muted).child(title))
    .children(rows.map(([keys, what]) => h_flex().min_h(24).gap(12).items_center()
      .child(h_flex().flex_none().w(150).gap(4).items_center().flex_wrap()
        .children(keys.split(" ").map((k) => kbd(t, k, t.foreground))))
      .child(div().flex_1().min_w(0).text_size(12.5).text_color(t.foreground).child(what))));
  // A section counts its rows and its title.
  const size = (s) => s.rows.length + 2;
  const total = sorted.reduce((n, s) => n + size(s), 0);
  let left = 0, half = 0;
  while (half < sorted.length && left + size(sorted[half]) / 2 < total / 2) left += size(sorted[half++]);
  const column = (list) => v_flex().flex_1().min_w(0).gap(20).children(list.map(section));
  const columns = half > 0 && half < sorted.length ? [sorted.slice(0, half), sorted.slice(half)] : [sorted];
  return div().id(id).size_full().overflow_y_scrollbar()
    .child(h_flex().w_full().max_w(columns.length > 1 ? 980 : 560).mx_auto().gap(40).items_start().children(columns.map(column)));
}

// The 34 px search box. input: the Input element. on: it has the keyboard.
// hint: the key that gives it the keyboard, shown while it has not. trailing: more at the right.
export function search(t, input, { on = false, hint = "", trailing = null } = {}) {
  return h_flex().flex_none().h(34).pl(10).pr(trailing ? 3 : 10).gap(8).items_center().rounded(8)
    .border(1).border_color(on ? t.accent : t.input).bg(t.background)
    .child(svg(ICON("search")).size(14).flex_none().text_color(t.dim))
    .child(input)
    .when(!on && Boolean(hint), (el) => el.child(kbd(t, hint)))
    .when(Boolean(trailing), (el) => el.child(trailing));
}

// Something is on its way: a spinner and a muted text, centered.
export function loading(t, text = "") {
  return v_flex().size_full().items_center().justify_center().gap(10).text_size(12.5).text_color(t.muted)
    .child(svg(ICON("spinner")).size(18).spin(900))
    .when(Boolean(text), (el) => el.child(div().child(text)));
}

// Nothing to show: a dim icon and a muted text, centered. error: the text is red.
export function empty(t, text, icon = null, { error = false } = {}) {
  return v_flex().size_full().items_center().justify_center().gap(10).text_size(12.5).text_color(error ? t.blocked : t.muted)
    .when(Boolean(icon), (el) => el.child(svg(icon).size(22).text_color(error ? t.blocked : t.dim)))
    .child(div().child(text));
}

// A card: what a dialog shows in a frame (a list, a preview, an output, a terminal).
export function card(t, focused = false) {
  return v_flex().rounded(10).border(1).border_color(focused ? t.accent : t.border).bg(t.background).overflow_hidden();
}

// Herdr ignores layout focus borders in overlays. Shells draws the edges around the native terminal.
export function terminalCard(terminal, bar = false) {
  const edge = (part, px) => ({ type: "block", size: { px }, content: { mod: "shells", props: { part, terminal } } });
  return { type: "column", resizable: false, radius: 10, background: "background", children: [
    bar ? edge("bar", 45) : edge("top", 10),
    { type: "row", resizable: false, children: [
      edge("side", 1), { type: "block", padding: [0, 10], content: { terminal } }, edge("side", 1),
    ] },
    edge("bottom", 10),
  ] };
}

// The 44 px bar at the top of a card, with its separator.
export function cardBar(t) {
  return h_flex().flex_none().h(44).px(10).gap(10).items_center().border_b(1).border_color(t.border);
}

// A segmented choice: the track, then segment(t, element, on) for each choice in it.
export function segments(t) {
  return h_flex().flex_none().p(3).gap(2).rounded(8).bg(alpha(t.foreground, 0.05));
}

export function segment(t, el, on) {
  return el.h(24).px(12).gap(6).items_center().justify_center().rounded(6).text_size(12).cursor_pointer()
    .text_color(on ? t.foreground : t.muted)
    .when(on, (el) => el.bg(t.raised).font_medium())
    .when(!on, (el) => el.hover((s) => s.text_color(t.foreground)));
}
