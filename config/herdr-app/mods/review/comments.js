// Keep the original file and worktree key for notes made in Git before the split.
import { appHome, readTextFile, writeTextFile } from "herdr";

const file = () => `${appHome()}/data/git-comments.json`;

export function scopeOf({ on, root, cwd, head }, mode, base, target) {
  const key = head === "HEAD" ? cwd : JSON.stringify([head, cwd]);
  return JSON.stringify([on ?? null, root, mode === "branch" ? [base, target] : mode === "all" ? key : [mode, key]]);
}

export class Comments {
  constructor() {
    this.list = [];
    this.raw = null;
  }

  async load() {
    const raw = await readTextFile(file());
    const all = raw === null ? [] : JSON.parse(raw).comments;
    if (!Array.isArray(all)) throw new Error("Cannot read git-comments.json.");
    this.raw = raw;
    this.list = all;
  }

  of(scope, path) {
    return this.list.filter((c) => c.scope === scope && (path === undefined || c.file === path))
      .sort((a, b) => a.file.localeCompare(b.file) || a.start - b.start || a.created - b.created);
  }

  // Changes the list after the first read, then writes the file. Another copy may have
  // written since the last read: read it again and apply the change to its list.
  async update(change) {
    for (let i = 0; i < 3; i++) {
      const next = change(this.list);
      const text = JSON.stringify({ version: 1, comments: next }, null, 1);
      if (encodeURIComponent(text).replace(/%../g, ".").length > 1048576) throw new Error("Review storage is full. Delete resolved notes first.");
      try {
        await writeTextFile(file(), text, this.raw);
        this.list = next;
        this.raw = text;
        return;
      } catch (e) {
        if (i === 2) throw e;
        await this.load();
      }
    }
  }

  save(c) {
    const now = Date.now();
    const id = c.id ?? `c${now.toString(36)}${Math.random().toString(36).slice(2, 6)}`;
    return this.update((list) => {
      const old = list.find((o) => o.id === id);
      const next = { ...old, ...c, id, created: old?.created ?? now, updated: now };
      return old ? list.map((o) => (o.id === id ? next : o)) : [...list, next];
    });
  }

  remove(ids) {
    const gone = new Set(ids);
    return this.update((list) => list.filter((c) => !gone.has(c.id)));
  }
}

// Prefer the original location. Do not silently relocate to one of several matches.
export function anchor(c, lines) {
  const at = (s) => c.lines.every((l, k) => lines[s - 1 + k] === l);
  if (at(c.start)) return c.start;
  let match = null;
  for (let i = 1; i <= lines.length; i++) {
    if (!at(i)) continue;
    if (match) return null;
    match = i;
  }
  return match;
}

// A fence longer than any run of backticks in the text.
export const fence = (text) => "`".repeat((text.match(/`+/g) ?? []).reduce((n, m) => Math.max(n, m.length + 1), 3));
const range = (c) => (c.start === c.end ? `line ${c.start}` : `lines ${c.start}-${c.end}`);

// GitHub's ```suggestion block in a body, as words an agent reads without GitHub.
function body(c) {
  return c.body.trim().replace(/^(`{3,})suggestion[^\n]*\n([\s\S]*?)^\1[ \t]*$/gm, (_m, _f, code) => {
    const f = fence(code);
    return `Suggested change: replace ${range(c)} with:\n${f}\n${code.replace(/\n$/, "")}\n${f}`;
  });
}

// The comments as one prompt, in plain Markdown.
export function reviewPrompt(where, comments) {
  const parts = comments.map((c, i) => {
    const code = c.lines.join("\n");
    const f = fence(code);
    const side = c.side === "left" ? "old" : "new";
    return `${i + 1}. ${c.oldFile || c.file}:${c.start}${c.end !== c.start ? `-${c.end}` : ""} (${side} side)\n${f}\n${code}\n${f}\n${body(c)}`;
  });
  return `Please address these review comments on ${where}. Locations and quoted lines refer to the reviewed snapshot. Check the current code before editing.\n\n${parts.join("\n\n")}`;
}
