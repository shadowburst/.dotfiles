// OpenCode's sub-agents run inside its own process, not in terminals of their own: they are
// sessions of OpenCode's service. The poll copy asks the service and keeps them in
// shared "shells.children"; a viewer (`opencode --session`) shows one in the dialog.

import { exec, setShared, shared, terminals } from "herdr";

const RECENT = 30 * 60000; // a finished child stays listed this long
const VIEWER = "shells.session";
const live = (t) => t.state === "live";
const local = (t) => !t.address.includes("/");

// "model · effort" for a badge; "default" is no effort of its own.
export const runsOn = (model, effort) => [model, effort !== "default" && effort].filter(Boolean).join(" · ") || null;

// A helper's model and effort, from the flags it was started with
// (claude --model/--effort, codex -m/-c model_reasoning_effort=, opencode --variant).
export function modelOf(argv = []) {
  let model = null, effort = null;
  argv.forEach((arg, i) => {
    const [flag, inline] = arg.split(/=(.*)/s);
    const value = inline ?? argv[i + 1];
    if (["--model", "-m"].includes(flag)) model = value?.split("/").pop();
    else if (["--effort", "--reasoning-effort", "--variant"].includes(flag)) effort = value;
    else if (["-c", "--config"].includes(arg)) effort = argv[i + 1]?.match(/^model_reasoning_effort=["']?(\w+)/)?.[1] ?? effort;
  });
  return runsOn(model, effort);
}

// The OpenCode sessions under each OpenCode terminal. `sessions`, `active`: the service's answers;
// `waiting`: the ids with a question or permission request open; `keep`: ids listed even when old.
export function childSessions(sessions, active, waiting, all, keep, now) {
  const byId = new Map(sessions.map((s) => [s.id, s]));
  const root = (s) => {
    for (const seen = new Set(); s?.parentID && !seen.has(s.id); s = byId.get(s.parentID)) seen.add(s.id);
    return s;
  };
  const agents = all.filter((t) => live(t) && local(t) && t.program?.key === "opencode" && !t.labels?.[VIEWER]);
  return sessions.flatMap((s) => {
    const running = Boolean(active[s.id]);
    if (!s.parentID || (!running && !keep.includes(s.id) && now - (s.time.idle ?? s.time.updated) > RECENT)) return [];
    const top = root(s);
    if (!top) return [];
    // The terminal's own record names its session; an idle one has only the title.
    const owner = agents.find((t) => t.records?.[top.id]) ?? agents.find((t) => t.report?.title === top.title);
    if (!owner) return [];
    return [{ id: s.id, name: s.title, agent: s.agent, model: runsOn(s.model?.id, s.model?.variant), status: waiting.has(s.id) ? "blocked" : running ? "working" : "done", terminal: owner.address, dir: s.location?.directory ?? null }];
  });
}

async function api(script, args = []) {
  const r = await exec("sh", ["-c", script, "sh", ...args], { timeout: 10000 });
  if (r.code !== 0) throw new Error(r.stderr || "OpenCode's service didn't answer.");
  return r.stdout.split("\x1e").filter((s) => s.trim()).map((s) => JSON.parse(s).data);
}

function put(value) {
  if (JSON.stringify(shared("shells.children") ?? null) !== JSON.stringify(value)) setShared("shells.children", value);
}

export async function pollChildren() {
  // Without an OpenCode terminal there is no service to ask (asking would start one).
  if (!terminals().some((t) => live(t) && local(t) && t.program?.key === "opencode")) return put([]);
  const [active, sessions] = await api('opencode api get /api/session/active && printf "\\036" && opencode api get "/api/session?limit=100"');
  const running = sessions.filter((s) => s.parentID && active[s.id]).map((s) => s.id);
  const open = running.length
    ? await api('for s; do opencode api get "/api/session/$s/form" && printf "\\036" && opencode api get "/api/session/$s/permission" && printf "\\036" || exit 1; done', running)
    : [];
  const waiting = new Set(running.filter((_id, i) => open[2 * i]?.length || open[2 * i + 1]?.length));
  const keep = [shared("shells.selected")].filter(Boolean);
  put(childSessions(sessions, active, waiting, terminals(), keep, Date.now()));
}
