// Use the project's favicon first, then the Spaces sidebar's mark.
// Herdr isolates mod imports. Keep this file identical in spaces-pr, t3-inbox and git.
import { image, svg } from "gpui-kit";
import { h_flex } from "gpui-base";
import { exec, readTextFile, appHome, shared, setShared, spaces, panes } from "herdr";
import { Buffer } from "buffer";
import { createHash } from "crypto";
import * as fs from "fs/promises";

const ICONS = "spaces-pr.project-icons";
const BRANCH = "mods/workspace-chrome/branch.svg";
const MARK = { ansi6: "#22a99a", ansi3: "#e3814f", ansi4: "#5b8def", ansi5: "#8b7cf6", ansi2: "#3fae6a", ansi1: "#d9649a" };

export function spaceMark(space, tree, t) {
  if (!space) return { icon: "mods/workspace-chrome/folder.svg" };
  if (tree) return { icon: BRANCH };
  const color = shared("space.colors")?.[space.id] ?? "ansi6";
  return { color: color.startsWith("#") ? color : (MARK[color] ?? t[color]), text: [...space.name][0]?.toUpperCase() ?? "?" };
}

export function projectMark(s, size, t, folder, tree = shared("spaces-pr.marks")?.[s?.id]?.icon === BRANCH) {
  const icon = s && folder && projectIcon(s.machine ?? null, folder);
  if (icon) return image(icon).size(size).flex_none().rounded(size * 5 / 18);
  const mark = spaceMark(s, tree, t);
  if (mark.icon) return svg(mark.icon).size(size).flex_none().text_color(t.dim);
  return h_flex().size(size).flex_none().rounded(size * 5 / 18).bg(mark.color).items_center().justify_center()
    .text_size(size * 10.5 / 18).font_bold().text_color("#ffffff").child(mark.text);
}

// T3's well-known places (ProjectFaviconResolver), less the .icns ones an image here can't be.
const PLACES = ["favicon.svg", "favicon.ico", "favicon.png", "public/favicon.svg", "public/favicon.ico", "public/favicon.png",
  "app/favicon.ico", "app/favicon.png", "app/icon.svg", "app/icon.png", "app/icon.ico", "src/favicon.ico", "src/favicon.svg",
  "src/app/favicon.ico", "src/app/icon.svg", "src/app/icon.png", "assets/icon.svg", "assets/icon.png", "assets/logo.svg",
  "assets/logo.png", ".idea/icon.svg"];
// Then the pages that may link one.
const PAGES = ["index.html", "public/index.html", "app/routes/__root.tsx", "src/routes/__root.tsx", "app/root.tsx", "src/root.tsx", "src/index.html"];

// As T3: an HTML <link rel="icon" href>, else a route's { rel: "icon", href }.
function linkedIcon(source) {
  const html = /<link\b(?=[^>]*\brel=["'](?:icon|shortcut icon)["'])(?=[^>]*\bhref=["']([^"'?]+))[^>]*>/i.exec(source);
  if (html) return html[1];
  for (const run of source.split("}")) {
    if (!/\brel\s*:\s*["'](?:icon|shortcut icon)["']/i.test(run)) continue;
    const href = /\bhref\s*:\s*["']([^"'?]+)/i.exec(run);
    if (href) return href[1];
  }
  return null;
}

// The icon of the project a folder is in (its repo's top, as T3's project root), copied under the app's
// folder (images show only from there); null if it has none. All through exec and readTextFile, so another
// machine's space works the same.
async function lookUp(on, dir) {
  const top = await exec("git", ["rev-parse", "--show-toplevel"], { cwd: dir, on });
  const root = (top.code === 0 && top.stdout.trim()) || dir;
  const first = async (paths) => (await exec("sh", ["-c", 'for f; do [ -f "$f" ] && [ -s "$f" ] && { printf %s "$f"; exit; }; done', "sh", ...paths], { cwd: root, on })).stdout || null;
  let hit = await first(PLACES);
  for (const page of PAGES) {
    if (hit) break;
    const href = linkedIcon((await readTextFile(`${root}/${page}`, { on })) ?? "")?.replace(/^\//, "");
    // Inside the folder only, as T3 keeps it.
    if (href && !/[:\\]/.test(href) && !href.startsWith("/") && !href.split("/").includes("..")
        && /\.(svg|ico|png|webp|gif|jpe?g)$/i.test(href)) hit = await first([`public/${href}`, href]);
  }
  if (!hit) return null;
  const r = await exec("sh", ["-c", '[ "$(wc -c < "$1")" -le 1048576 ] && base64 < "$1"', "sh", hit], { cwd: root, on });
  if (r.code !== 0) return null;
  const bytes = Buffer.from(r.stdout.replace(/\s+/g, ""), "base64");
  if (!bytes.length) return null;
  return thumbnail(bytes, hit.split(".").at(-1).toLowerCase());
}

async function thumbnail(bytes, ext) {
  const dir = "cache/project-icons";
  const hash = createHash("sha256").update(bytes).digest("hex").slice(0, 16);
  const name = `${dir}/${hash}.png`, home = appHome();
  if (await fs.exists(`${home}/${name}`)) return name;
  const source = `${home}/${dir}/${hash}.${ext}.source`;
  await fs.mkdir(`${home}/${dir}`, { recursive: true });
  await fs.writeFile(source, bytes);
  // GPUI shrinks full-size images without enough filtering for thin favicon strokes.
  const format = ext === "svg" ? "RSVG" : ext.toUpperCase();
  const result = await exec("sh", ["-c", `
    out=$(mktemp "$3.XXXXXX") || exit 1
    trap 'rm -f -- "$out"' EXIT
    "$1" -limit thread 1 -limit memory 32MiB -limit map 32MiB -limit disk 0 -limit width 2048 -limit height 2048 \\
      -background none "$2" -filter Lanczos -resize 24x24 -gravity center -extent 24x24 "PNG32:$out" &&
      mv -f -- "$out" "$3"
  `, "sh", `${home}/bin/magick`, `${format}:${source}[${ext === "ico" ? -1 : 0}]`, `${home}/${name}`], { timeout: 5000 });
  return result.code === 0 ? name : null;
}

// Where a space is now: its first terminal's live folder, else where it was made.
export function placeOf(s, ps) {
  const tabs = new Set((s?.tabs ?? []).map((c) => c.id));
  return ps.find((p) => tabs.has(p.tab) && p.cwd)?.cwd || s?.folder;
}

// Share the result by machine and folder so every mod shows what one found.
// shortcut: folders with an icon that no space uses any more stay listed; prune them if the list ever grows noticeably.
const looked = new Map(); // [machine, folder] -> when this copy last looked
function projectIcon(on, folder) {
  const key = JSON.stringify([on, folder]), known = shared(ICONS)?.[key] ?? null;
  // As T3's cache: a found icon is looked for again after 10 minutes, a missing one after a minute.
  const stale = !looked.has(key) || Date.now() - looked.get(key) > (known ? 600000 : 60000);
  if (stale) {
    looked.set(key, Date.now());
    lookUp(on, folder).then((found) => {
      const all = shared(ICONS) ?? {};
      if (all[key] === found) return;
      // Each folder a terminal passes through would otherwise stay listed as having none.
      const ps = panes(), used = new Set(spaces().map((s) => JSON.stringify([s.machine ?? null, placeOf(s, ps)])));
      setShared(ICONS, { ...Object.fromEntries(Object.entries(all).filter(([k, icon]) => icon || used.has(k))), [key]: found });
    }, () => {}); // a machine away, no sh: the next look tries again
  }
  return known;
}
