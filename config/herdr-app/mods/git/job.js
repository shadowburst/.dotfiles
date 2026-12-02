// Every action of the popup runs as a quiet herdr-core task: it outlives the popup and
// the window, and its output shows in the popup while it runs. Shells lists it under the
// space it was started from (`shells.space`). `task.quiet`: the tabs mod notifies only a
// failure, runs `after` once on success, then removes the finished terminal.

import { hc, setShared, shared } from "herdr";

const json = (r) => {
  try {
    return JSON.parse(r.stdout);
  } catch {
    return null;
  }
};

// Nobody sees these terminals: Git takes its default messages and never asks for a password.
export const NO_PROMPTS = ["env", "GIT_EDITOR=true", "GIT_TERMINAL_PROMPT=0"];

export class Job {
  // Starts argv in cwd (default: the repository) and resolves with the task's address.
  // `after` holds app commands for the tabs mod to run if the task succeeds.
  static async start({ kind, title, argv, repo, space, cwd = repo.root, after }) {
    const labels = { "task.kind": kind, "task.title": title, "task.state": "running", "task.quiet": "1", ...(space ? { "shells.space": space } : {}) };
    const result = await hc(["run", ...(repo.machine ? ["--on", repo.machine] : []), "--bg", "--json", "--outlive-parent", "--no-notify",
      "--name", `${kind}-${Date.now().toString(36)}`, "--cwd", cwd,
      ...Object.entries(labels).flatMap(([k, v]) => ["--label", `${k}=${v}`]), "--", ...NO_PROMPTS, ...argv]);
    if (result.code !== 0) throw new Error(result.stderr || result.stdout || "Cannot start the task.");
    const started = json(result);
    if (!started?.address) throw new Error("Cannot start the task.");
    const address = repo.machine && !started.address.startsWith(`${repo.machine}/`) ? `${repo.machine}/${started.address}` : started.address;
    setShared("tasks.records", { ...(shared("tasks.records") || {}), [address]: {
      address, created_ms: Date.now(), state: "live", labels, ...(after?.length ? { onSuccess: after } : {}),
    } });
    return address;
  }

  // Follows a running task until it ends. onLines(lines) gets the output so far;
  // resolves with the exit code.
  static async watch(t, onLines) {
    let state = null;
    for (;;) {
      await hc(["wait", t, "--timeout", "1", "--json"]);
      state = json(await hc(["get", t, "--json"]));
      const screen = (await hc(["read", t, "--lines", "500"])).stdout ?? "";
      onLines(screen.replace(/\s+$/, "").split("\n"));
      if (!state || state.state === "finished") break;
    }
    return state?.exit_code ?? 1;
  }
}
