// Run: node config/herdr-app/tests/ui.mjs
// Herdr loads no file from outside a mod's folder, so each mod has its own copy of
// the dialog kit (ui.js). The copies must stay the same: edit one, copy it to all.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";

const MODS = ["git", "review", "automations", "history", "shells", "usage", "inbox"];
const read = (mod) => readFile(new URL(`../mods/${mod}/ui.js`, import.meta.url), "utf8");
const source = await read(MODS[0]);
for (const mod of MODS.slice(1)) {
  assert.equal(await read(mod), source, `mods/${mod}/ui.js differs from mods/${MODS[0]}/ui.js: copy it again`);
}
console.log(`ui.js is the same in ${MODS.length} mods`);
