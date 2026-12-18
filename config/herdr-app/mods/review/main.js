// One snapshot at a time: an agent editing a file must not move the cursor mid-review.
import { View } from "gpui-kit";
import { InputState, TextareaState, VirtualListScrollHandle } from "gpui-base";
import { appHome, checking, closeOverlay, exec, focused, panes, props, run, setShared, shared, spaces } from "herdr";
import * as fs from "fs/promises";
import { defaultBase, filesFor, label, loadFileDiff, MODES, repository } from "./data.js";
import { anchor, Comments, fence, reviewPrompt, scopeOf } from "./comments.js";
import { renderReview } from "./view.js";

const clamp = (n, length) => Math.max(0, Math.min(n, length - 1));
const stamp = (f) => [f.before, f.after, f.left, f.right, f.old].join(":");
const modeKeys = { a: "all", u: "unstaged", i: "staged", b: "branch" };
const steps = { j: 1, down: 1, k: -1, up: -1, g: -Infinity, home: -Infinity, G: Infinity, end: Infinity };

export default class Review extends View {
  init(_props, cx) {
    this.handle = cx.focus_handle();
    this.sideScroll = VirtualListScrollHandle.new();
    this.codeScroll = VirtualListScrollHandle.new();
    this.comments = new Comments();
    this.files = [];
    this.notes = [];
    this.marks = {};
    this.mode = "all";
    this.panel = "diff";
    this.at = this.line = this.column = 0;
    this.filter = InputState.new({ placeholder: "Type to search…" });
    this.filter.on("change", (_e, cx) => {
      if (!this.picker) return;
      this.at = 0;
      this.sideScroll.scroll_to_item(0);
      cx.notify();
    });
    this.box = TextareaState.new({ placeholder: "Leave a comment…" });
    cx.bind_keys([
      ...["Review", "Review > Input"].flatMap((context) => ["escape", "tab", "shift-tab"].map((keystroke) => ({
        context, keystroke, action: keystroke === "escape" ? "review_back" : "review_tab",
      }))),
      ...Object.entries({ enter: "newline", "shift-enter": "newline", "ctrl-enter": "save", "ctrl-s": "suggest", "ctrl-shift-v": "paste" })
        .map(([keystroke, action]) => ({ context: "ReviewNote > Input", keystroke, action: `review_${action}` })),
      ...Object.entries({ up: "up", "ctrl-k": "up", "ctrl-p": "up", down: "down", "ctrl-j": "down", "ctrl-n": "down", enter: "choose" })
        .map(([keystroke, action]) => ({ context: "ReviewFind > Input", keystroke, action: `review_${action}` })),
    ]);
    this.handle.focus();
    if (checking()) return;
    const p = props() ?? {}, focus = focused();
    const space = spaces().find((s) => s.id === focus?.space) ?? spaces().find((s) => s.active);
    this.folder = p.folder ?? focus?.cwd ?? panes().find((pane) => pane.tab === focus?.tab && pane.cwd)?.cwd ?? space?.folder;
    this.on = p.folder ? p.machine : space?.machine;
    this.refresh(cx, true);
  }

  // Only one snapshot change or write at a time. File reads can overlap (see select).
  task(cx, message, work) {
    if (this.busy) return;
    this.busy = message;
    this.message = this.error = "";
    cx.notify();
    cx.spawn(async (cx) => {
      try { await work(cx); }
      catch (e) { this.error = String(e.message ?? e); }
      this.busy = "";
      cx.notify();
    });
  }

  refresh(cx, first = false) {
    this.task(cx, "Reading changes…", async (cx) => {
      const repo = await repository(this.folder, this.on, props()?.def);
      await this.comments.load();
      const reset = first || this.repo?.head !== repo.head;
      this.repo = repo;
      if (reset) {
        this.target = props()?.target || repo.head;
        this.base = await defaultBase(repo, this.target);
        this.mode = props()?.target && (this.target !== repo.head || this.base !== this.target) ? "branch" : "all";
      }
      await this.snapshot(cx, reset);
    });
  }

  async snapshot(cx, auto = false) {
    const path = this.file?.path;
    this.files = [];
    this.file = this.diff = this.selection = this.drag = null;
    this.panel = "diff";
    this.scope = scopeOf(this.repo, this.mode, this.base, this.target);
    this.marks = shared(`review:${this.scope}`) ?? {};
    this.readNotes();
    this.files = await filesFor(this.repo, this.mode, this.base, this.target);
    if (auto && this.mode === "all" && !this.files.length && !this.notes.some((n) => !n.resolved) && this.base && this.base !== this.target) {
      this.mode = "branch";
      return this.snapshot(cx);
    }
    this.at = Math.max(0, this.files.findIndex((f) => f.path === path));
    if (!this.files.length && this.notes.length) this.panel = "notes";
    this.select(cx);
  }

  compare(mode, cx) {
    if (!this.repo || this.editor || this.busy || this.picker) return;
    this.task(cx, "Reading changes…", (cx) => {
      this.mode = mode;
      return this.snapshot(cx);
    });
  }

  get project() { return `${this.repo.root.split("/").pop()}${this.on ? ` @ ${this.on}` : ""}`; }
  get comparison() {
    return this.mode === "branch" ? `${label(this.base)}...${label(this.target)}` : `${label(this.repo.head)} · ${MODES[this.mode]}`;
  }
  get where() { return `${this.project} · ${this.comparison}`; }

  readNotes() {
    this.notes = this.comments.of(this.scope);
    this.open = this.notes.filter((c) => !c.resolved);
    this.counts = new Map();
    for (const c of this.open) this.counts.set(c.file, (this.counts.get(c.file) ?? 0) + 1);
    this.locate();
  }

  locate() {
    this.locations = new Map();
    this.byRow = new Map();
    if (!this.diff?.rows) return;
    for (const c of this.notes) {
      if (c.file !== this.file.path) continue;
      const side = c.side ?? "right";
      const start = anchor(c, this.diff[side]);
      const row = start === null ? -1 : this.diff.rows.findIndex((r) => r[side]?.n === start + c.end - c.start);
      this.locations.set(c.id, { start, row });
      if (row >= 0 && !c.resolved) this.byRow.set(row, c);
    }
  }

  get note() {
    return this.panel === "notes" ? this.notes[this.at] : this.byRow?.get(this.line);
  }

  get items() {
    if (!this.picker) return this.panel === "notes" ? this.notes : this.files;
    const choices = this.picker === "file" ? this.files : this.repo.refs;
    const q = this.filter.value().trim().toLowerCase();
    return q ? choices.filter((item) => (item.path ?? label(item)).toLowerCase().includes(q)) : choices;
  }

  select(cx) {
    const note = this.panel === "notes" ? this.note : null;
    const file = note ? this.files.find((f) => f.path === note.file) : this.files[this.at];
    this.sideScroll.scroll_to_item(this.at);
    this.selection = this.drag = null;
    if (file !== this.file) {
      this.file = file;
      this.line = this.column = 0;
      this.diff = null;
      this.locate();
      this.codeScroll.scroll_to_item(0);
      if (file) cx.spawn(async (cx) => {
        const diff = await loadFileDiff(this.repo.cwd, file, this.repo.on);
        if (file !== this.file) return;
        this.diff = diff;
        this.locate();
        if (this.panel === "notes") this.jumpNote();
        else this.moveLine(Math.max(0, diff.rows?.findIndex((r) => r.change) ?? 0));
        cx.notify();
      });
    } else if (note) this.jumpNote();
    cx.notify();
  }

  jumpNote() {
    const row = this.locations.get(this.note?.id)?.row;
    if (row >= 0) this.moveLine(row);
  }

  show(panel, cx) {
    if (this.picker || this.editor || this.busy) return;
    this.at = panel === "notes" ? Math.max(0, this.notes.indexOf(this.note)) : Math.max(0, this.files.indexOf(this.file));
    this.panel = panel;
    this.select(cx);
    this.handle.focus();
  }

  moveList(step, cx) {
    this.at = clamp(this.at + step, this.items.length);
    if (!this.picker) return this.select(cx);
    this.sideScroll.scroll_to_item(this.at);
    cx.notify();
  }

  pick(kind, cx) {
    if (!this.repo || this.busy || this.editor || this.picker) return;
    this.selection = null;
    this.filter.set_value("");
    this.picker = kind;
    this.at = Math.max(0, this.items.indexOf(kind === "file" ? this.file : this[kind]));
    this.sideScroll.scroll_to_item(this.at);
    this.filter.focus();
    cx.notify();
  }

  choose(cx, cancel = false) {
    const kind = this.picker, item = this.items[this.at];
    if (!kind || (!item && !cancel)) return;
    this.picker = null;
    this.handle.focus();
    this.at = Math.max(0, this.files.indexOf(this.file));
    this.panel = "diff";
    if (!cancel && kind !== "file") {
      this[kind] = item;
      return this.compare("branch", cx);
    }
    if (!cancel) this.at = this.files.indexOf(item);
    this.select(cx);
  }

  moveLine(index) {
    const rows = this.diff?.rows;
    if (!rows?.length) return;
    let next = clamp(index, rows.length);
    if (rows[next].gap) next += next === 0 || (next > this.line && next + 1 < rows.length) ? 1 : -1;
    this.line = next;
    this.codeScroll.scroll_to_item(next);
  }

  hunk(step) {
    const rows = this.diff?.rows;
    for (let i = this.line + step; rows?.[i]; i += step) {
      if (rows[i].change && !rows[i - 1]?.change) return this.moveLine(i);
    }
  }

  markState(f) {
    const was = this.marks[f.path];
    return was === stamp(f) ? "reviewed" : typeof was === "string" ? "changed" : "";
  }

  mark(cx) {
    if (!this.file || this.panel === "notes" || !this.diff || this.diff.err) return;
    const f = this.file, key = `review:${this.scope}`;
    const previous = shared(key);
    this.marks = { ...previous, [f.path]: stamp(f) };
    if (previous?.[f.path] === stamp(f)) delete this.marks[f.path];
    else this.moveList(1, cx);
    setShared(key, this.marks);
    cx.notify();
  }

  get side() {
    const row = this.diff?.rows?.[this.line];
    return this.selection?.side ?? (row?.[this.preferred] ? this.preferred : row?.right ? "right" : "left");
  }

  compose(cx, existing, suggest = false) {
    if (this.busy || this.editor || this.picker) return;
    if (existing) this.editor = existing;
    else {
      const side = this.side, rows = this.diff?.rows;
      if (!rows?.[this.line]?.[side]) { this.error = "Select a line on the same side."; return cx.notify(); }
      const from = this.selection?.line ?? this.line;
      const start = rows[Math.min(from, this.line)][side].n, end = rows[Math.max(from, this.line)][side].n;
      if (rows.slice(Math.min(from, this.line), Math.max(from, this.line) + 1).some((r) => r.gap)) {
        this.error = "Select a range without hidden lines.";
        return cx.notify();
      }
      this.editor = { scope: this.scope, file: this.file.path, oldFile: side === "left" ? this.file.old : undefined,
        side, start, end, lines: this.diff[side].slice(start - 1, end) };
    }
    this.box.set_value(this.editor.body ?? "");
    this.box.focus();
    this.codeScroll.scroll_to_item(this.line, "center");
    if (suggest) this.suggest();
    cx.notify();
  }

  suggest() {
    const code = this.editor.lines.join("\n"), ticks = fence(code);
    const prefix = `${this.box.value() ? "\n" : ""}${ticks}suggestion\n`;
    const start = this.box.selected_range().start + prefix.length;
    this.box.replace(`${prefix}${code}\n${ticks}\n`);
    this.box.set_selected_range({ start, end: start + code.length });
  }

  save(cx) {
    const body = this.box.value().trim();
    if (!body) { this.error = "The comment is empty."; return cx.notify(); }
    this.write({ ...this.editor, body, resolved: false }, cx);
  }

  write(note, cx, remove = false) {
    this.task(cx, "Saving…", async (cx) => {
      if (remove) await this.comments.remove([note.id]);
      else await this.comments.save(note);
      this.editor = this.selection = null;
      this.handle.focus();
      this.readNotes();
      if (this.panel === "notes") this.moveList(0, cx);
    });
  }

  handoff(paste, cx) {
    if (!this.open?.length) { this.error = "No open comments in this review."; return cx.notify(); }
    const text = reviewPrompt(this.where, this.open);
    if (!paste) {
      cx.write_to_clipboard(text);
      this.message = `Copied ${this.open.length} open ${this.open.length === 1 ? "comment" : "comments"}.`;
      return cx.notify();
    }
    const target = focused()?.terminal;
    if (!target) { this.error = "No terminal has focus."; return cx.notify(); }
    const dir = `${appHome()}/cache/git-clip`, script = `${appHome()}/mods/review/clip.sh`;
    this.task(cx, "Pasting…", async (cx) => {
      await fs.mkdir(dir, { recursive: true });
      await fs.writeFile(`${dir}/text`, text);
      await exec("sh", [script, "save", dir]);
      if (focused()?.terminal !== target) throw new Error("Terminal focus changed. Review not pasted.");
      cx.write_to_clipboard(text);
      try { run("terminal.paste"); }
      finally { await exec("setsid", ["-f", "sh", script, "restore", dir]); }
      closeOverlay(props().overlay);
    });
  }

  back(cx) {
    if (this.busy === "Saving…" || this.busy === "Pasting…") return;
    this.error = this.message = "";
    if (this.picker) return this.choose(cx, true);
    if (this.editor) { this.editor = null; this.handle.focus(); }
    else if (this.help) this.help = false;
    else if (!this.selection && this.panel === "notes") return this.show("diff", cx);
    else if (!this.selection) return closeOverlay(props().overlay);
    this.selection = this.drag = null;
    cx.notify();
  }

  key(key, cx) {
    if (this.editor || this.picker) return;
    if (key === "q") return this.back(cx);
    if (this.busy) return;
    this.message = this.error = "";
    if (key === "?") { this.help = !this.help; return cx.notify(); }
    if (this.help) return;
    if (key === "r") return this.refresh(cx);
    if (!this.repo) return;
    if (key in modeKeys) return this.compare(modeKeys[key], cx);
    if (key === "B" || key === "T" || key === "/") return this.pick(key === "/" ? "file" : key === "B" ? "base" : "target", cx);
    if (key === "S" || key === "y") return this.handoff(key === "S", cx);
    if (key === "n") return this.show(this.panel === "notes" ? "diff" : "notes", cx);
    if (key === "h") return this.show("files", cx);
    if (key === "l" || key === "enter" && this.panel !== "diff") return this.show("diff", cx);
    if (key === "J" || key === "K") {
      if (this.panel === "notes") this.show("diff", cx);
      return this.moveList(key === "J" ? 1 : -1, cx);
    }
    if (key === "m") return this.mark(cx);
    const note = this.note;
    if (key === "e" && note) return this.compose(cx, note);
    if (key === "x" && note) return this.write({ ...note, resolved: !note.resolved }, cx);
    if (key === "D" && note?.resolved) return this.write(note, cx, true);
    const page = Math.max(1, Math.floor((this.codeScroll.viewport_size().height || 400) / 40));
    const step = key === "ctrl-d" ? page : key === "ctrl-u" ? -page : steps[key];
    if (step && this.panel !== "diff") return this.moveList(step, cx);
    if (this.panel !== "diff" || !this.diff?.rows?.length) return;
    if (step) this.moveLine(this.line + step);
    if (key === "]" || key === "ctrl-j") this.hunk(1);
    if (key === "[" || key === "ctrl-k") this.hunk(-1);
    if (key === "v" || key === "V") this.selection = this.selection ? null : { line: this.line, side: this.side };
    if (key === "o" && !this.selection) this.preferred = this.side === "left" ? "right" : "left";
    if (key === "c" || key === "s" || key === "enter") return this.compose(cx, null, key === "s");
    if (key === "right") this.column += 24;
    if (key === "left") this.column = Math.max(0, this.column - 24);
    if (key === "0") this.column = 0;
    cx.notify();
  }

  render() { return renderReview(this); }
}
