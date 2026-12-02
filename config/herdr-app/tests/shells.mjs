// Run: node --experimental-vm-modules config/herdr-app/tests/shells.mjs
// OpenCode's sub-agents and the helpers' model badges (mods/shells/children.js). The dialog
// itself is tested with the Git popup, in git.mjs.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const context = vm.createContext({ console });
const plain = (value) => JSON.parse(JSON.stringify(value));
const herdr = new vm.SyntheticModule(["exec", "setShared", "shared", "terminals"], function () {
  this.setExport("exec", async () => ({ code: 0, stdout: "", stderr: "" }));
  this.setExport("setShared", () => null);
  this.setExport("shared", () => null);
  this.setExport("terminals", () => []);
}, { context });
const children = new vm.SourceTextModule(await readFile(new URL("../mods/shells/children.js", import.meta.url), "utf8"), { context });
await children.link(() => herdr);
await children.evaluate();
const { childSessions, modelOf } = children.namespace;

// The badge: a helper's model and effort from its flags; nothing when it gave none.
assert.equal(modelOf(["claude", "--model", "opus", "--effort", "high", "task"]), "opus · high");
assert.equal(modelOf(["codex", "-m", "gpt-5", "-c", "model_reasoning_effort=\"low\""]), "gpt-5 · low");
assert.equal(modelOf(["opencode", "--model=anthropic/sonnet", "--variant", "default"]), "sonnet");
assert.equal(modelOf(["claude", "do the thing"]), null);
assert.equal(modelOf(undefined), null);

// OpenCode children: by the terminal's session record, else its title; grandchildren go to the same terminal.
const now = 10_000_000;
const term = (address, o = {}) => ({ address, state: "live", parent: null, labels: {}, program: { key: "opencode" }, status: "working", ...o });
const ses = (id, o = {}) => ({ id, title: id, agent: "general", time: { updated: now }, location: { directory: "/repo" }, ...o });
const sessions = [ses("ses_root", { title: "Lead" }), ses("ses_kid", { parentID: "ses_root" }), ses("ses_grandkid", { parentID: "ses_kid" }),
  ses("ses_old", { parentID: "ses_root", time: { updated: 0, idle: 1 } }), ses("ses_orphan", { parentID: "ses_missing" })];
const list = (all, keep = []) => plain(childSessions(sessions, { ses_kid: {}, ses_grandkid: {} }, new Set(["ses_grandkid"]), all, keep, now)).map((c) => [c.id, c.status, c.terminal]);
assert.deepEqual(list([term("t1", { report: { title: "Lead" } })]), [["ses_kid", "working", "t1"], ["ses_grandkid", "blocked", "t1"]]);
assert.deepEqual(list([term("t1", { report: { title: "Lead" } }), term("t9", { records: { ses_root: {} } })])[0][2], "t9", "A record beats an equal title");
assert.deepEqual(list([term("v1", { report: { title: "Lead" }, labels: { "shells.session": "ses_kid" } })]), [], "A viewer reports its parent's session: it owns nothing");
assert.deepEqual(list([term("box/t1", { report: { title: "Lead" } })]), [], "The local service knows nothing of another machine's sessions");
assert.deepEqual(list([term("t1", { report: { title: "Lead" } })], ["ses_old"]).at(-1), ["ses_old", "done", "t1"], "The selected one stays listed");
const models = (model) => plain(childSessions([sessions[0], ses("ses_m", { parentID: "ses_root", model })], { ses_m: {} }, new Set(), [term("t1", { report: { title: "Lead" } })], [], now))[0].model;
assert.equal(models({ id: "opus", variant: "high" }), "opus · high");
assert.equal(models({ id: "gpt-6.2-sol", variant: "default" }), "gpt-6.2-sol");
assert.equal(models(undefined), null);

console.log("Shells children: model badges and OpenCode sub-agent sessions passed.");
