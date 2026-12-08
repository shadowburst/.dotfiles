// Review comments on the Diff and Changes tabs: a note on lines of a file's new side,
// kept in data/git-comments.json, so they stay when the popup or the window closes.
// A comment belongs to a worktree (scope: machine, repository, row key), not to a tab
// or a base. It keeps the text of its lines: anchor() finds them again when the code
// moves, else the comment is outdated. S in the popup pastes them as one prompt
// (reviewPrompt) and deletes them.
import { appHome, readTextFile, writeTextFile } from "herdr";

const file = () => `${appHome()}/data/git-comments.json`;

export const scopeOf = (machine, root, key) => JSON.stringify([machine ?? null, root, key]);

export class Comments {
  constructor() {
    this.list = [];
    this.raw = null;
    this.ready = this.load();
  }

  async load() {
    this.raw = await readTextFile(file()).catch(() => null);
    try {
      const all = JSON.parse(this.raw ?? "null")?.comments;
      this.list = Array.isArray(all) ? all : [];
    } catch {
      this.list = [];
    }
  }

  of(scope, path) {
    return this.list.filter((c) => c.scope === scope && (path === undefined || c.file === path))
      .sort((a, b) => a.file.localeCompare(b.file) || a.start - b.start || a.created - b.created);
  }

  // Changes the list after the first read, then writes the file. Another copy may have
  // written since the last read: read it again and apply the change to its list.
  async update(change) {
    await this.ready;
    this.list = change(this.list);
    for (let i = 0; i < 3; i++) {
      const text = JSON.stringify({ version: 1, comments: this.list }, null, 1);
      try {
        await writeTextFile(file(), text, this.raw);
        this.raw = text;
        return;
      } catch {
        await this.load();
        this.list = change(this.list);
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

// Where the comment's lines are now in `lines` (the file's new side): the first line's
// number, nearest to where they were, or null when they are gone (outdated).
export function anchor(c, lines) {
  const at = (s) => s >= 1 && s - 1 + c.lines.length <= lines.length && c.lines.every((l, k) => lines[s - 1 + k] === l);
  for (let d = 0; d <= lines.length; d++) {
    if (at(c.start - d)) return c.start - d;
    if (d && at(c.start + d)) return c.start + d;
  }
  return null;
}

// A fence longer than any run of backticks in the text.
const fence = (text) => "`".repeat(Math.max(3, ...[...text.matchAll(/`+/g)].map((m) => m[0].length + 1)));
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
    return `${i + 1}. ${c.file}:${c.start}${c.end !== c.start ? `-${c.end}` : ""}\n${f}\n${code}\n${f}\n${body(c)}`;
  });
  return `Please address these review comments on ${where}. Line numbers are on the new side of the diff; each comment shows its lines as they were when it was written.\n\n${parts.join("\n\n")}\n`;
}
