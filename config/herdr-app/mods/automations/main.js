// Automations: a window with the list, selected run, and history, or the form (form.js).
// The copy with props.poll floats over the window and draws nothing: it starts the runs
// that are due and notifies when they end. So the schedule needs the Herdr window, but
// a started run lives in herdr-core until it ends (runner.py).
// Keys: h/l switch lists; j/k select; g/G go to the ends; Enter opens the agent.
// Esc closes the dropdown, form, or window; q closes the desk.

import { View, div, svg } from "gpui-kit";
import { Button, ScrollHandle, Switch, TextView, h_flex, v_flex } from "gpui-base";
import { closeOverlay, nextCommand, notify, openOverlay, playSound, props, run, setShared, settings, shared, terminals, theme } from "herdr";
import { describe, matches, parse, upcoming, when } from "./cron.js";
import { HARNESSES, agentSignature, agentStatus, agentTerminal, agentTerminals, busyAgent, changeAutomations, confirmSession, deleteAutomation, liveRuns, loadAutomations, loadOutput, loadRuns, markSeen, removeTerminal, runKey, sessionTerminal, start, stop, terminalKey, tilde } from "./data.js";
import { Form, harnessIcon } from "./form.js";

const ICON = (name) => `mods/workspace-chrome/${name}.svg`;
const OWN = "mods/automations/timer.svg";
const FAILED = ["failed", "timeout", "interrupted"];
const bad = (r) => (r.agent ? ["blocked", "error"].includes(r.agent) : FAILED.includes(r.state));
const sound = (name) => { if (settings().sounds?.enabled !== false) playSound(name); };
const message = (error) => String(error?.message ?? error);
const alpha = (color) => /^#[0-9a-f]{6}$/i.test(color ?? "") ? `${color}29` : color;
let desk; // Only the open window, not the floating scheduler.

function duration(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 60) return `${s} s`;
  const m = Math.floor(s / 60);
  return m < 60 ? `${m} min ${s % 60} s` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

// An agent's words, as in Spaces.
const AGENT_STATES = { blocked: "Needs input", working: "Working", done: "Finished", idle: "Idle", error: "Error", starting: "Starting" };

function stateText(r) {
  if (AGENT_STATES[r.agent]) return AGENT_STATES[r.agent];
  return {
    running: "Running…", done: r.kind === "prompt" ? "Finished" : "Succeeded", stopped: "Stopped", timeout: "Time limit reached", interrupted: "Interrupted",
    skipped: "Skipped: a run was active", failed: r.exit_code ? `Failed (exit ${r.exit_code})` : "Failed",
  }[r.state] ?? r.state;
}

export default class Automations extends View {
  init(_props, cx) {
    const options = props() ?? {};
    if (options.part === "session") {
      this.session = options;
      this.handle = cx.focus_handle();
      return;
    }
    this.polls = Boolean(options.poll);
    if (this.polls) return this.initPoll(cx);
    this.overlay = options.overlay;
    if (this.overlay) {
      desk = this;
      setShared("automations.overlay", this.overlay);
      if (shared("automations.ended")) setShared("automations.ended", null);
    }
    this.page = "desk";
    this.id = options.automation;
    this.name = options.result;
    this.showSession = options.session;
    this.column = "list";
    this.width = 1000;
    this.list = null;
    this.runs = {};
    this.error = "";
    this.form = new Form(cx);
    cx.bind_keys([["tab", "auto_tab"], ["shift-tab", "auto_shift_tab"], ["escape", "auto_escape"], ["ctrl-enter", "auto_save"]]
      .flatMap(([keystroke, action]) => ["Automations", "Automations > Input"].map((context) => ({ keystroke, action, context })))
      .concat(["up", "down", "enter"].map((keystroke) => ({ keystroke, action: `auto_${keystroke}`, context: "AutoChoice > Input" })))
      // In a dropdown's text field, Ctrl-j/n and Ctrl-k/p move the list as ↓ and ↑ do.
      .concat([["ctrl-j", "down"], ["ctrl-n", "down"], ["ctrl-k", "up"], ["ctrl-p", "up"]]
        .map(([keystroke, to]) => ({ keystroke, action: `auto_${to}`, context: "AutoChoice > Input" }))));
    this.handle = cx.focus_handle();
    this.listScroll = ScrollHandle.new();
    this.runScroll = ScrollHandle.new();
    this.handle.focus();
    this.minute = 0;
    this.again = 0;
    cx.timer.every(2000, (cx) => this.follow(cx));
    this.follow(cx);
  }

  close() {
    if (this.session) {
      if (desk?.sessionOverlay === this.session.overlay) {
        desk.sessionOverlay = null;
        desk.handle.focus();
      }
      return;
    }
    if (desk !== this) return;
    desk = null;
    if (this.sessionOverlay) closeOverlay(this.sessionOverlay);
    setShared("automations.overlay", null);
  }

  // ---- the floating copy: schedule and notifications -------------------------------

  initPoll(cx) {
    if (!desk && shared("automations.overlay")) setShared("automations.overlay", null);
    this.minute = 0;
    cx.timer.every(5000, (cx) => {
      this.schedule(cx);
      this.settle(cx);
      this.ask(cx);
    });
    cx.spawn(async () => {
      for (;;) {
        const command = /^(show|session)(?:\/([a-z0-9]+)\/([a-z0-9]+))?$/.exec(await nextCommand());
        if (!command || (desk && (!command[2] || desk.page === "form"))) continue;
        if (desk) closeOverlay(desk.overlay);
        openOverlay({ mod: "automations", kind: "dialog", width: 0.9, height: 0.8,
          props: command[2] ? { automation: command[2], result: command[3], ...(command[1] === "session" ? { session: true } : {}) } : {} });
      }
    });
  }

  // Only the current minute counts: one that passed while the computer slept is skipped.
  schedule(cx) {
    const now = Date.now(), minute = Math.floor(now / 60_000);
    if (minute === this.minute) return;
    this.minute = minute;
    cx.spawn(async () => {
      let due = [];
      try {
        due = (await loadAutomations()).filter((a) => {
          try { return a.active && a.cron && matches(parse(a.cron), new Date(now)); }
          catch { return false; }
        });
      } catch (error) {
        console.log(`automations: ${message(error)}`); // the window shows it
      }
      for (const a of due) {
        try { await start(a, "schedule", now); }
        catch (error) { notify({ title: `Cannot start ${a.name}`, body: message(error), level: "error" }); }
      }
    });
  }

  // Agents that need the person: Herdr itself notifies only for agents in a tab.
  ask(cx) {
    const asking = agentTerminals().filter((t) => t.status === "blocked" && !t.labels["herdr.space"]);
    const fresh = asking.filter((t) => !this.asking?.has(t.address));
    this.asking = new Set(asking.map((t) => t.address));
    if (!fresh.length) return;
    cx.spawn(async () => {
      const list = await loadAutomations().catch(() => []);
      for (const t of fresh) {
        const automation = list.find((a) => a.id === t.labels["automation.agent"]);
        if (!automation || automation.notify === "never") continue;
        notify({ title: `${automation.name}: ${AGENT_STATES.blocked}`, body: t.report?.msg ?? "", level: "warning",
          action: { name: `automations.session/${automation.id}/${t.labels["automation.run"]}` } });
        sound("blocked");
      }
    });
  }

  // Runs that ended: notify as each automation asks, and remove their terminals.
  settle(cx) {
    const pending = Object.entries(shared("automations.pending") ?? {});
    const live = new Set(liveRuns().map(terminalKey));
    const ended = pending.filter(([key]) => !live.has(key));
    if (this.settling || !ended.length) return;
    this.settling = true;
    cx.spawn(async () => {
      try {
        const [list, runs] = await Promise.all([loadAutomations(), loadRuns()]);
        for (const [key, { at, address }] of ended) {
          const [id, name] = key.split("/");
          const automation = list.find((a) => a.id === id);
          const result = runs[id]?.find((r) => r.id === name);
          // The terminal list can be late: keep a run that has no final state yet.
          if (automation && (result ? result.state === "running" : Date.now() - at < 60_000)) continue;
          const { [key]: _done, ...rest } = shared("automations.pending") ?? {};
          setShared("automations.pending", rest);
          await removeTerminal(address);
          if (automation && result) await this.announce(automation, result);
        }
      } catch (error) {
        console.log(`automations: ${message(error)}`);
      } finally {
        this.settling = false;
      }
    });
  }

  async announce(automation, result) {
    const failed = FAILED.includes(result.state);
    if (!failed && result.state !== "done") return;
    // The top bar's mark (tabs-tasks), until the window opens.
    if (!desk && (failed || !shared("automations.ended"))) setShared("automations.ended", failed ? "blocked" : "done");
    if (automation.notify === "never" || (automation.notify === "failure" && !failed)) return;
    const { answer, log } = await loadOutput(automation.id, result.id);
    const body = result.error || (!failed && answer) || log.split("\n").at(-1) || `Run time: ${duration(result.finished - result.started)}`;
    notify({ title: `${automation.name}: ${stateText(result)}`, body: body.slice(0, 200), level: failed ? "error" : "success",
      action: { name: `automations.show/${automation.id}/${result.id}` } });
    if (automation.kind === "prompt") sound(failed ? "blocked" : "done");
  }

  // ---- the desk: data ----------------------------------------------------------------

  // Reads the files again when a run started or ended, and each minute (the next runs change).
  follow(cx) {
    const minute = Math.floor(Date.now() / 60_000);
    const signature = JSON.stringify([liveRuns().map(terminalKey).sort(), agentSignature(), Object.keys(shared("automations.pending") ?? {}).sort()]);
    if (signature !== this.signature) this.again = 2; // a run's files come just after its terminal
    if (this.again > 0 || minute !== this.minute) this.reload(cx);
    this.again = Math.max(0, this.again - 1);
    Object.assign(this, { signature, minute });
    this.ticks = (this.ticks ?? 0) + 1;
    this.readOutput(cx, this.ticks % 2 === 0);
  }

  reload(cx) {
    cx.spawn(async (cx) => {
      try {
        [this.list, this.runs] = await Promise.all([loadAutomations(), loadRuns()]);
        if (!this.automation()) this.chooseDefault();
        this.error = "";
        this.readOutput(cx);
        if (this.showSession) {
          this.showSession = false;
          if (this.result()?.id === this.name) this.openSession(cx);
        }
      } catch (error) {
        this.list ??= [];
        this.error = message(error);
      }
      cx.notify();
    });
  }

  chooseDefault() {
    let best = -Infinity;
    this.id = this.list[0]?.id;
    this.name = null;
    // On open, pick the newest run across the list, not the first automation created.
    for (const a of this.list) {
      const last = this.runs[a.id]?.find((r) => r.state !== "skipped");
      if (!last || last.started <= best) continue;
      [this.id, best] = [a.id, last.started];
    }
  }

  readOutput(cx, pulse = false) {
    if (this.page !== "desk") return;
    const { id } = this, result = this.result();
    const key = result && runKey(id, result.id);
    if (key !== this.outputFor) {
      Object.assign(this, { outputFor: key, outputOf: "", output: null, outputError: "", sessionNotice: "" });
    }
    if (!result) return;
    const version = JSON.stringify([key, result.state, result.agent, result.turn]);
    if (result.agent === "done" && version !== this.markedSeen) {
      this.markedSeen = version;
      const terminal = agentTerminal(id, result.id);
      if (terminal) markSeen(terminal);
    }
    const moving = result.state === "running" || result.agent === "working";
    if (this.reading?.key === key || (this.outputOf === version && !(pulse && (moving || this.outputError)))) return;
    const request = this.reading = { key };
    cx.spawn(async (cx) => {
      try {
        const output = await loadOutput(id, result.id);
        if (this.reading === request && this.outputFor === key) [this.output, this.outputError] = [output, ""];
      } catch (error) {
        if (this.reading === request && this.outputFor === key) this.outputError = message(error);
      } finally {
        if (this.reading === request) {
          this.reading = null;
          if (this.outputFor === key) this.outputOf = version;
          cx.notify();
        }
      }
    });
  }

  automation() { return this.list?.find((a) => a.id === this.id); }
  // A run with its agent's live status, if its agent is there.
  seen(id, r) {
    const terminal = r.kind === "prompt" && agentTerminal(id, r.id);
    return terminal ? { ...r, agent: agentStatus(terminal), turn: terminal.turn, ask: terminal.status === "blocked" ? terminal.report?.msg : "" } : r;
  }
  results(id) { return (this.runs[id] ?? []).map((r) => this.seen(id, r)); }
  result() {
    const rows = this.results(this.id);
    return rows.find((r) => r.id === this.name && r.state !== "skipped") ?? rows.find((r) => r.state !== "skipped");
  }
  active(id) { return liveRuns().some((t) => t.labels["automation.id"] === id) || Boolean(busyAgent(id)) || this.runs[id]?.some((r) => r.state === "running"); }

  openSession(cx, confirm = false) {
    const a = this.automation(), r = this.result();
    if (!a || r?.kind !== "prompt" || !(r.agent || r.session) || this.sessionAction) return;
    this.sessionAction = confirm ? "confirm" : "open";
    this.sessionNotice = "";
    this.error = "";
    cx.spawn(async (cx) => {
      try {
        const terminal = await sessionTerminal(a, r);
        // A terminal started by hc can be listed after its address is returned.
        const find = () => terminals().find((t) => t.address === terminal && t.state === "live");
        let current;
        for (let attempt = 0; attempt < 40; attempt++) {
          current = find();
          if (current && (!confirm || ["idle", "done", "blocked", "error"].includes(current.status))) break;
          await cx.sleep(confirm ? 250 : 50);
        }
        if (!current) throw new Error("The agent terminal did not stay open.");
        if (confirm) {
          if (!["idle", "done"].includes(current.status)) throw new Error("The agent is not ready for a chat message. Open the session to continue.");
          await confirmSession(terminal);
          if (this.id === a.id && this.result()?.id === r.id) this.sessionNotice = "Sent “confirm”.";
          return;
        }
        if (this.id !== a.id || this.result()?.id !== r.id || this.page !== "desk") return;
        this.sessionOverlay = openOverlay({ kind: "dialog", modal: true, width: 0.9, height: 0.8, layout: {
          type: "column", background: "popover", children: [
            { type: "block", size: { px: 60 }, content: { mod: "automations", props: { part: "session", terminal, title: a.name, harness: HARNESSES[r.harness] } } },
            { type: "block", padding: [12, 16], background: "background", content: { terminal } },
          ],
        } });
      } catch (error) {
        this.error = message(error);
      } finally {
        this.sessionAction = null;
        cx.notify();
      }
    });
    cx.notify();
  }

  // An action that changes something: shows its error in the window.
  act(cx, action) {
    this.error = "";
    cx.spawn(async (cx) => {
      try { await action(cx); }
      catch (error) { this.error = message(error); }
      cx.notify();
    });
    cx.notify();
  }

  select(id, name, column, cx) {
    Object.assign(this, { id, name, column });
    this.error = "";
    this.handle.focus();
    this.readOutput(cx);
    cx.notify();
  }

  key(e, cx) {
    if (this.page !== "desk" || !this.handle.is_focused()) return;
    const m = e.modifiers;
    if (m.control || m.alt || m.platform) return;
    const key = e.key_char?.length === 1 ? e.key_char : e.keystroke;
    if (["h", "l", "left", "right"].includes(key)) {
      this.column = ["h", "left"].includes(key) ? "list" : "history";
      cx.stop_propagation();
      return cx.notify();
    }
    if (["enter", "n", "q"].includes(key)) {
      cx.stop_propagation();
      if (key === "enter") return this.openSession(cx);
      if (key === "n") return this.openForm(null, cx);
      return this.escape(cx);
    }
    const history = this.column === "history";
    const rows = history ? this.results(this.id).filter((r) => r.state !== "skipped") : this.list ?? [];
    if (!rows.length) return;
    const at = Math.max(0, rows.findIndex((r) => r.id === (history ? this.result()?.id : this.id)));
    const to = ["j", "down"].includes(key) ? at + 1 : ["k", "up"].includes(key) ? at - 1
      : ["g", "home"].includes(key) ? 0 : ["G", "end"].includes(key) ? rows.length - 1 : null;
    if (to === null) return;
    const next = Math.max(0, Math.min(rows.length - 1, to));
    const row = rows[next];
    if (history) {
      this.select(this.id, next === 0 ? null : row.id, "history", cx);
      this.runScroll.scroll_to_item(this.results(this.id).findIndex((r) => r.id === row.id));
    } else {
      this.select(row.id, null, "list", cx);
      this.listScroll.scroll_to_item(next);
    }
    cx.stop_propagation();
  }

  openForm(automation, cx) {
    this.page = "form";
    this.error = "";
    this.form.open(automation, cx);
    cx.notify();
  }

  closeForm(cx) {
    this.page = "desk";
    this.select(this.id, this.name, this.column, cx);
  }

  save(cx) {
    if (this.page !== "form" || this.saving) return;
    let values;
    try {
      values = this.form.result();
    } catch (error) {
      this.form.error = message(error);
      return cx.notify();
    }
    const old = this.form.automation;
    const id = old?.id ?? `a${Date.now().toString(36)}`;
    this.saving = true;
    cx.spawn(async (cx) => {
      try {
        this.list = await changeAutomations((list) => old
          ? list.map((a) => (a.id === id ? { id, active: a.active, ...values } : a))
          : [...list, { id, active: true, ...values }]);
        if (!old) Object.assign(this, { id, name: null, column: "list" });
        this.closeForm(cx);
      } catch (error) {
        this.form.error = message(error);
      } finally {
        this.saving = false;
      }
      cx.notify();
    });
  }

  remove(cx) {
    if (!this.form.deleting) {
      this.form.deleting = true;
      return cx.notify();
    }
    this.form.deleting = false;
    cx.spawn(async (cx) => {
      try {
        this.list = await deleteAutomation(this.form.automation.id);
        this.chooseDefault();
        this.closeForm(cx);
      } catch (error) {
        this.form.error = message(error);
      }
      cx.notify();
    });
  }

  setActive(automation, active, cx) {
    this.act(cx, async () => {
      this.list = await changeAutomations((list) => list.map((a) => (a.id === automation.id ? { ...a, active } : a)));
    });
  }

  runNow(automation, cx) {
    this.act(cx, async () => {
      await start(automation, "manual");
      if (this.id === automation.id) this.name = null;
      this.again = 2;
      this.reload(cx);
    });
  }

  stopRun(id, cx) {
    this.act(cx, async () => {
      // Until the list has the new run, its terminal is the only sign of it.
      const terminal = liveRuns().find((t) => t.labels["automation.id"] === id) ?? busyAgent(id);
      const name = this.runs[id]?.find((r) => r.state === "running")?.id ?? terminal?.labels["automation.run"];
      if (name) await stop(id, name);
    });
  }

  escape(cx) {
    if (this.page === "form") { if (!this.form.escape(cx)) this.closeForm(cx); }
    else if (this.overlay) closeOverlay(this.overlay);
  }

  // ---- the desk: view ------------------------------------------------------------------

  // Match the Git and Shells window buttons.
  button(t, id, text, click, { kind = "", disabled = false } = {}) {
    const [bg, fg, border] = { primary: [t.solid, t.solid_foreground, t.solid], danger: [t.blocked, t.background, t.blocked] }[kind] ?? [t.raised, t.foreground, t.border];
    return Button.new(id).h(32).px(12).flex().flex_none().items_center().rounded(8).border(1).border_color(border)
      .bg(bg).text_size(12.5).font_medium().text_color(fg).disabled(disabled)
      .when(disabled, (el) => el.opacity(0.45))
      .when(!disabled, (el) => el.cursor_pointer().hover((s) => s.opacity(0.88)).on_click((_e, cx) => click(cx)))
      .child(text);
  }

  toggle(t, automation) {
    const on = automation.active;
    const label = on ? "Active: select to pause" : "Paused: select to resume";
    return div().flex_none().id(`tip-${automation.id}`).tooltip(label)
      .child(Switch.new(`active-${automation.id}`).checked(on).accessibility_label(`${automation.name}: ${on ? "active" : "paused"}`)
        .w(30).h(17).rounded(9).p(2).flex().cursor_pointer().bg(on ? t.accent : t.hover).when(on, (el) => el.justify_end())
        .on_change((active, cx) => this.setActive(automation, active, cx))
        .child(div().size(13).rounded(7).bg(on ? t.accent_foreground : t.muted)));
  }

  kindIcon(automation, size, t) {
    return automation.kind === "script" ? svg(ICON("terminal")).size(size).flex_none().text_color(t.muted) : harnessIcon(automation.harness).size(size);
  }

  stateIcon(r, size, t) {
    const agent = { working: [ICON("spinner"), t.working], starting: [ICON("spinner"), t.dim], blocked: ["mods/spaces-pr/circle-alert.svg", t.blocked],
      error: [ICON("x"), t.blocked], done: [ICON("circle-check"), t.done], idle: [ICON("circle-check"), t.dim] }[r.agent];
    if (agent) return svg(agent[0]).size(size).flex_none().text_color(agent[1]).when(["working", "starting"].includes(r.agent), (el) => el.spin(900));
    const [icon, color] = r.state === "running" ? ["spinner", t.working] : r.state === "done" ? ["circle-check", t.ansi2]
      : FAILED.includes(r.state) ? ["x", t.blocked] : r.state === "stopped" ? ["square", t.muted] : ["minus", t.dim];
    return svg(ICON(icon)).size(size).flex_none().text_color(color).when(r.state === "running", (el) => el.spin(900));
  }

  nextText(automation) {
    if (!automation.cron) return "";
    if (!automation.active) return "Paused";
    try {
      const [next] = upcoming(parse(automation.cron), new Date());
      return next ? `Next: ${when(next)}` : "";
    } catch {
      return "Invalid schedule";
    }
  }

  runOrStop(automation, t) {
    return this.active(automation.id)
      ? this.button(t, `stop-${automation.id}`, "Stop", (cx) => this.stopRun(automation.id, cx))
      : this.button(t, `run-${automation.id}`, "Run now", (cx) => this.runNow(automation, cx));
  }

  header(t) {
    const form = this.page === "form";
    const title = form ? (this.form.automation ? "Edit automation" : "New automation") : "Automations";
    return h_flex().flex_none().h(60).px(20).gap(12).items_center().border_b(1).border_color(t.border)
      .child(div().size(34).flex_none().rounded(9).bg(alpha(t.accent)).flex().items_center().justify_center()
        .child(svg(OWN).size(17).text_color(t.accent)))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().font_semibold().text_size(14.5).child(title))
        .child(div().truncate().text_size(12).text_color(t.muted).child("Schedules and run history")))
      .when(!form, (el) => el.child(this.button(t, "auto-new", "New automation", (cx) => this.openForm(null, cx), { kind: "primary" })))
      .child(Button.new("auto-escape").size(28).flex_none().flex().items_center().justify_center().rounded(6).cursor_pointer()
        .text_size(11).text_color(t.dim).hover((s) => s.bg(t.hover).text_color(t.foreground))
        .accessibility_label(form ? "Back (Esc)" : "Close (Esc)").tooltip(form ? "Back (Esc)" : "Close (Esc)")
        .on_click((_e, cx) => this.escape(cx)).child("Esc"));
  }

  automationRow(a, t) {
    const runs = this.results(a.id);
    const latest = runs.find((r) => r.state !== "skipped");
    const status = runs.find((r) => r.agent === "blocked") ?? latest;
    const selected = a.id === this.id;
    return h_flex().id(`automation-${a.id}`).flex_none().min_h(44).px(9).py(6).gap(8).items_center().rounded(8).cursor_pointer()
      .role("list_box_option").aria_selected(selected).accessibility_label(`${a.name}; ${status ? stateText(status) : "No runs"}`)
      .when(selected, (el) => el.bg(t.selected))
      .when(!selected, (el) => el.hover((s) => s.bg(t.hover)))
      .on_click((_e, cx) => this.select(a.id, null, "list", cx))
      .child(div().flex_none().size(26).rounded(7).bg(t.raised).flex().items_center().justify_center()
        .child(this.kindIcon(a, 14, t)))
      .child(v_flex().flex_1().min_w(0).gap(3)
        .child(div().truncate().text_size(13).font_medium().child(a.name))
        .child(h_flex().gap(4).items_center().text_size(11).text_color(status && bad(status) ? t.blocked : t.dim)
          .when(Boolean(status), (el) => el.child(this.stateIcon(status, 11, t)))
          .child(div().truncate().child([status ? stateText(status) : "No runs", status !== latest ? "older run" : "", a.cron && !a.active ? "Paused" : ""].filter(Boolean).join(" · ")))));
  }

  empty(t, title, icon = OWN) {
    return v_flex().flex_1().items_center().justify_center().gap(10).text_color(t.muted)
      .child(svg(icon).size(40).text_color(t.dim)).child(div().text_size(12).child(title));
  }

  columnTitle(t, title, column) {
    return div().flex_none().px(9).pb(8).text_size(11).font_semibold()
      .text_color(this.column === column ? t.foreground : t.dim).child(title);
  }

  history(t, current, wide) {
    const runs = this.results(this.id);
    const latest = runs.find((r) => r.state !== "skipped")?.id;
    return v_flex().flex_none().p(12)
      .when(wide, (el) => el.w(232).h_full().bg(t.chrome).border_l(1).border_color(t.border))
      .child(this.columnTitle(t, "Run history", "history"))
      .when(!runs.length, (el) => el.child(div().px(9).text_size(12).text_color(t.dim).child("No runs yet.")))
      .child(v_flex().id("auto-history").gap(3).role("list_box").accessibility_label("Run history")
        .when(wide, (el) => el.flex_1().min_h(0).overflow_y_scrollbar().track_scroll(this.runScroll))
        .children(runs.map((r) => {
          const selectable = r.state !== "skipped", selected = r.id === current?.id;
          const at = when(new Date(r.started));
          return h_flex().id(`result-${r.id}`).flex_none().gap(8).px(9).py(8).items_center().rounded(8)
            .role("list_box_option").aria_selected(selected).accessibility_label(`${at}; ${stateText(r)}`)
            .when(selected, (el) => el.bg(t.selected))
            .when(selectable, (el) => el.cursor_pointer().hover((s) => s.bg(selected ? t.selected : t.hover))
              .on_click((_e, cx) => this.select(this.id, r.id === latest ? null : r.id, "history", cx)))
            .child(this.stateIcon(r, 13, t))
            .child(v_flex().flex_1().min_w(0).gap(3)
              .child(div().truncate().text_size(12).font_medium().child(at))
              .child(div().truncate().text_size(11).text_color(bad(r) ? t.blocked : t.muted).tooltip(stateText(r)).child(stateText(r))));
        })));
  }

  runOutput(t, automation, r) {
    if (!r) return this.empty(t, "No runs yet.");
    const prompt = r.kind === "prompt", output = this.output;
    const markdown = prompt && output?.answer;
    const details = [when(new Date(r.started)), r.finished ? duration(r.finished - r.started) : "", r.trigger === "manual" ? "Manual" : "Schedule",
      prompt ? HARNESSES[r.harness] : "", Number.isInteger(r.exit_code) ? `Exit ${r.exit_code}` : ""].filter(Boolean).join(" · ");
    const text = output ? (prompt ? markdown || "No answer yet." : output.log || "No output.")
      : this.outputError ? (prompt ? "Answer unavailable." : "Output unavailable.") : prompt ? "Reading answer…" : "Loading output…";
    const canOpen = prompt && Boolean(r.agent || r.session);
    const blocked = ["blocked", "working", "error", "starting"].includes(r.agent);
    return v_flex().flex_none().gap(10)
      .child(h_flex().flex_wrap().gap(10).items_center()
        .child(h_flex().gap(5).items_center().child(this.stateIcon(r, 13, t))
          .child(div().text_size(12).font_medium().text_color(bad(r) ? t.blocked : t.foreground).child(stateText(r))))
        .child(div().text_size(12).text_color(t.muted).child(details)))
      .children([r.ask, r.error, this.outputError].filter(Boolean).map((text) => div().text_size(12).text_color(t.blocked).child(text)))
      .child(v_flex().rounded(8).border(1).border_color(t.border).bg(t.surface)
        .child(h_flex().flex_wrap().items_center().gap(6).p(8).border_b(1).border_color(t.border)
          .child(div().px(5).text_size(12).font_medium().text_color(t.muted).child(prompt ? "Answer" : "Output"))
          .when(Boolean(this.sessionNotice), (el) => el.child(div().text_size(12).text_color(t.muted).child(this.sessionNotice)))
          .child(div().flex_1())
          .when(canOpen, (el) => el.child(this.button(t, "run-confirm", this.sessionAction === "confirm" ? "Sending…" : "Confirm",
            (cx) => this.openSession(cx, true), { kind: blocked ? "" : "primary", disabled: Boolean(this.sessionAction || blocked) })
            .tooltip(blocked ? "Open the session to interact with this agent." : "Send “confirm” as a chat message"))
            .child(this.button(t, "run-open", this.sessionAction === "open" ? "Opening session…" : r.agent === "blocked" ? "Answer in agent" : "Open agent session",
              (cx) => this.openSession(cx), { kind: r.agent === "blocked" ? "primary" : "", disabled: Boolean(this.sessionAction) }))))
        .child(div().id(`run-output-${runKey(automation.id, r.id)}`).p(14)
          .when(Boolean(markdown), (el) => el.text_size(13).child(TextView.markdown(`answer-${r.id}`, text).selectable()))
          .when(!markdown, (el) => el.text_size(11.5).font_family(settings().font_family ?? "JetBrains Mono").child(text))));
  }

  deskView(t) {
    if (!this.list) return this.empty(t, "Reading automations…", ICON("spinner"));
    const a = this.automation();
    if (!a) return this.empty(t, this.error ? "Could not read the automations." : "No automations yet.");
    const current = this.result(), wide = this.width >= 880;
    return h_flex().flex_1().min_h(0).items_stretch()
      .child(v_flex().flex_none().w(wide ? 244 : 170).p(12).bg(t.chrome).border_r(1).border_color(t.border)
        .child(this.columnTitle(t, "Automations", "list"))
        .child(v_flex().id("auto-list").flex_1().min_h(0).gap(3).overflow_y_scrollbar().track_scroll(this.listScroll)
          .role("list_box").accessibility_label("Automations").children(this.list.map((item) => this.automationRow(item, t)))))
      .child(v_flex().id(`auto-reader-${a.id}-${current?.id ?? "empty"}`).flex_1().min_w(0).min_h(0).overflow_y_scrollbar().px(wide ? 24 : 14).py(20)
        .child(v_flex().w_full().max_w(860).mx_auto().gap(15)
          .child(h_flex().flex_wrap().gap(8).items_center()
            .child(div().flex_1().min_w(0).text_size(22).font_semibold().child(a.name))
            .when(Boolean(a.cron), (el) => el.child(this.toggle(t, a)))
            .child(this.runOrStop(a, t))
            .child(this.button(t, `edit-${a.id}`, "Edit", (cx) => this.openForm(a, cx))))
          .child(v_flex().gap(3).text_size(12).text_color(t.muted)
            .child(div().child([describe(a.cron), this.nextText(a)].filter(Boolean).join(" · ")))
            .child(div().truncate().tooltip(a.folder).child(tilde(a.folder))))
          .child(div().h(1).bg(t.border))
          .child(this.runOutput(t, a, current))
          .when(!wide, (el) => el.child(this.history(t, current, false)))))
      .when(wide, (el) => el.child(this.history(t, current, true)));
  }

  formFooter(t) {
    const old = this.form.automation;
    const running = old && this.active(old.id);
    return v_flex().flex_none().px(20).py(10).gap(8).border_t(1).border_color(t.border)
      .when(Boolean(this.form.error), (el) => el.child(div().text_size(11).text_color(t.blocked).child(this.form.error)))
      .child(h_flex().gap(6)
        .when(Boolean(old), (el) => el.child(this.button(t, "auto-delete", this.form.deleting ? "Delete permanently" : "Delete", (cx) => this.remove(cx),
          { kind: this.form.deleting ? "danger" : "", disabled: running })))
        .child(div().flex_1())
        .child(this.button(t, "auto-cancel", "Cancel", (cx) => this.closeForm(cx)))
        .child(this.button(t, "auto-save", "Save", (cx) => this.save(cx), { kind: "primary", disabled: this.saving })));
  }

  sessionHeader(t, cx) {
    const { terminal, title, harness, overlay } = this.session;
    if (!this.focusedSession) {
      this.focusedSession = true;
      cx.timer.after(50, () => run("pane.focus", { terminal }));
    }
    const back = () => closeOverlay(overlay);
    return h_flex().id("auto-session").track_focus(this.handle).size_full().px(20).gap(12).items_center().bg(t.popover)
      .border_b(1).border_color(t.border)
      .on_key_down((e, cx) => {
        if (!this.handle.is_focused() || !["escape", "q"].includes(e.keystroke)) return;
        cx.stop_propagation();
        back();
      })
      .on_mouse_down("left", () => this.handle.focus())
      .child(div().size(34).flex_none().rounded(9).bg(alpha(t.accent)).flex().items_center().justify_center()
        .child(svg(ICON("terminal")).size(17).text_color(t.accent)))
      .child(v_flex().flex_1().min_w(0).gap(1)
        .child(div().truncate().font_semibold().text_size(14.5).child(title))
        .child(div().truncate().text_size(12).text_color(t.muted).child(harness ? `Agent session · ${harness}` : "Agent session")))
      .child(this.button(t, "auto-session-back", "Back to result", back));
  }

  render(cx) {
    if (this.polls) return div();
    const t = theme();
    if (this.session) return this.sessionHeader(t, cx);
    const form = this.page === "form";
    return v_flex().id("automations").key_context("Automations").track_focus(this.handle).size_full().min_h(0)
      .bg(t.popover).text_color(t.foreground).text_size(13)
      .on_size_change(({ width }, cx) => {
        if (width === this.width) return;
        this.width = width;
        cx.notify();
      })
      .on_key_down((e, cx) => this.key(e, cx))
      .on_action("auto_tab", (_e, cx) => { if (this.page === "form") this.form.tab(1, cx); })
      .on_action("auto_shift_tab", (_e, cx) => { if (this.page === "form") this.form.tab(-1, cx); })
      .on_action("auto_escape", (_e, cx) => this.escape(cx))
      .on_action("auto_save", (_e, cx) => this.save(cx))
      .on_action("auto_up", (_e, cx) => this.form.key("up", cx))
      .on_action("auto_down", (_e, cx) => this.form.key("down", cx))
      .on_action("auto_enter", (_e, cx) => this.form.key("enter", cx))
      .child(this.header(t))
      .when(Boolean(this.error), (el) => el.child(div().flex_none().px(20).py(8).text_size(12).text_color(t.blocked).child(this.error)))
      .child(form
        ? v_flex().id("auto-form").flex_1().min_h(0).overflow_y_scrollbar().p(20)
          .child(v_flex().w_full().max_w(740).mx_auto().child(this.form.view(t)))
        : this.deskView(t))
      .when(form, (el) => el.child(this.formFooter(t)));
  }
}
