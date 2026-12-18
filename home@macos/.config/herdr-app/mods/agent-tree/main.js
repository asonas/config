// Agents in grouped or priority views; parents take their most urgent sub-agent's place.
// Split with the Summary mod: this one lists every agent and shows each one's own Agent Board record;
// Summary digests the focused pane. The CLI processes found here are shared as "agents.procs" for it.

import { View, div, image, svg } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { agents, terminals, panes, focused, spaces, run, theme, shared, setShared, setAgentOrder, openOverlay, closeOverlay, props, window, layout, exec, hc, readTextFile, machines, home, checking, commands } from "herdr";
import { normalizeStatus, agentTerminal, rowModel, detailModel, parseEventLines, machineTabs, keepAgent, clock } from "./board-rules.js";

function find(node, id) {
  if (node?.id === id) return node;
  for (const child of node?.children ?? []) {
    const found = find(child, id);
    if (found) return found;
  }
  return null;
}

// The sidebar's rail goes by its width, not a flag: dragging its edge narrows it too.
const narrow = () => (find(layout(), "sidebar")?.size?.px ?? Infinity) < 160;

// To the rail (on macOS wide enough for the traffic lights), or back to the width it had.
function toggleSidebar() {
  const width = find(layout(), "sidebar")?.size?.px;
  if (!narrow()) setShared("sidebar.width", width);
  // Mods edited before the rail went by width still read the flag.
  setShared("sidebar.collapsed", !narrow());
  run("layout.resize", { id: "sidebar", px: narrow() ? (shared("sidebar.width") ?? 268) : window()?.platform === "macos" ? 76 : 44 });
}

// Drops what an agent puts before its title: a status glyph or spinner and the separator
// after it ("✦  Working", "⠋ - Thinking"), and Codex's blinking "[ ! ] " / "[ . ] " mark.
// Stops at an opening bracket or quote, so a title that starts with one ("[web] login") keeps it,
// and at an emoji ("🔴 login", "❤️ deploy"), except for known status marks.
const clean = (s) => (s ?? "").replace(/^(?:\[ [!.] \] |[✋⏳]\uFE0F?(?=\s)|(?!(?:\p{Emoji}\uFE0F|[#*]\u20E3))[^\p{L}\p{N}\p{Ps}\p{Pi}\p{Emoji_Presentation}])+/u, "").trim();

function leadPanes(all) {
  const leads = new Map();
  for (const p of all) {
    if (!p.terminal) continue;
    const current = leads.get(p.tab);
    // First agent, else first focused terminal, else first terminal in the tab.
    if (!current || (!current.program?.agent && (p.program?.agent || (!current.focused && p.focused)))) leads.set(p.tab, p);
  }
  return leads;
}

function title(tab, l) {
  const prog = l?.program?.name;
  const live = clean(l?.title);
  // clean() would strip a path's leading ~ or /: test the title with only its status glyph gone.
  const path = /^[~/]|^[A-Za-z]:\\/.test((l?.title ?? "").replace(/^[^\p{L}\p{N}~/]+/u, ""));
  const telling = live && live !== (l?.terminal ?? l?.address) && live !== prog && !path && !live.includes("@") && live.toLowerCase() !== l?.program?.key;
  return (tab.name === prog || !tab.named) && telling ? live : tab.name;
}
const RANK = { blocked: 4, done: 3, working: 2, idle: 1 };
// A sub-agent without a pane isn't in agents(): its raw word, error counting as
// blocked. It's never done: it reports to its parent, and the parent's done is the news.
// A kept sub-agent (one with a pane) is in agents() too: it keeps its own status, done included.
const kidStatus = (k, listed) => {
  if (listed.has(k.address)) return listed.get(k.address);
  const s = k.status;
  return s === "error" ? "blocked" : s === "done" ? "idle" : s;
};
// An OSC 7501 record (see recRows) read the same way: like a sub-agent without a pane, it reports to its parent
const recStatus = (r) => (r.state === "error" ? "blocked" : r.state === "done" ? "idle" : r.state);
const SORTS = [
  { id: "priority", label: "Priority", icon: "clock" },
  { id: "grouped", label: "Grouped by space", icon: "layers" },
];
const sortOf = () => SORTS.find((s) => s.id === shared("agents.sort")) ?? SORTS[0];
const SECTION = { 4: "Needs you", 3: "Done", 2: "Working", 1: "Idle" };
const SECTION_STATUS = { 4: "blocked", 3: "done", 2: "working" };

function duration(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return "<1m";
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  return h < 24 ? `${h}h` : `${Math.floor(h / 24)}d`;
}

// Agent CLIs that an agent runs as plain processes (e.g. `codex exec` from a Bash tool), not as hc terminals.
// The terminal's own agent must be listed too: the first CLI under a terminal's shell is taken as that agent.
const AGENT_CLIS = new Set(["codex", "claude", "pi", "gemini", "opencode", "cursor-agent"]);
// A runtime names the script it runs as its first non-flag argument
const RUNTIMES = /^(node|bun|deno|python[\d.]*)$/i;
// Icons that are one-color glyphs; the others carry their own colors
const TINTED = new Set(["gemini", "opencode", "cursor-agent"]);
const ICON = { "cursor-agent": "cursor" };
const basename = (path) => (path ?? "").split("/").pop();

// { name, rest } for an agent CLI's command line, else null. Splits on whitespace, so a path with spaces is not matched
function agentCli(args) {
  const words = args.trim().split(/\s+/);
  const at = RUNTIMES.test(basename(words[0])) ? words.findIndex((w, i) => i > 0 && !w.startsWith("-")) : 0;
  const name = at >= 0 ? basename(words[at]) : null;
  return AGENT_CLIS.has(name) ? { name, rest: words.slice(at + 1) } : null;
}

// "codex exec", "claude -p": the subcommand or, failing that, the first flag. A free-text prompt is not a subcommand
function cliLabel({ name, rest }) {
  const first = rest[0];
  if (first && /^[a-z][a-z-]{0,15}$/.test(first)) return `${name} ${first}`;
  if (first && /^--?[a-z][a-z-]*$/.test(first)) return `${name} ${first}`;
  return name;
}

function cliModel({ rest }) {
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === "-m" || rest[i] === "--model") return rest[i + 1] ?? null;
    if (rest[i].startsWith("--model=")) return rest[i].slice(8);
  }
  return null;
}

// ps's etime is [[dd-]hh:]mm:ss. macOS prints a negative one such as "00:-1" when the clock goes back
function etimeMs(etime) {
  const m = etime.match(/^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/);
  if (!m) return 0;
  const [days, hours, minutes, seconds] = m.slice(1).map((v) => Number(v ?? 0));
  return (((days * 24 + hours) * 60 + minutes) * 60 + seconds) * 1000;
}

// Reads `LC_ALL=C TZ=UTC0 ps -o pid=,ppid=,lstart=,etime=,args=`. lstart ("Fri Nov  7 21:53:12 2026") is kept as text: with pid it
// tells a reused pid apart. `started` is only for showing an age
function parsePs(stdout, now) {
  const procs = new Map();
  const kids = new Map();
  for (const line of stdout.split("\n")) {
    const m = line.match(/^\s*(\d+)\s+(\d+)\s+(\S+\s+\S+\s+\d+\s+[\d:]+\s+\d+)\s+(\S+)\s+(.*)$/);
    if (!m) continue;
    const p = { pid: Number(m[1]), ppid: Number(m[2]), since: m[3].replace(/\s+/g, " "), started: now - etimeMs(m[4]), args: m[5] };
    procs.set(p.pid, p);
    if (!kids.has(p.ppid)) kids.set(p.ppid, []);
    kids.get(p.ppid).push(p.pid);
  }
  return { procs, kids };
}

// The CLI's name when a runtime runs it: such a launcher (npm's codex) starts the native binary of the same name
function launcherOf(proc) {
  const cli = agentCli(proc.args);
  return cli && RUNTIMES.test(basename(proc.args.trim().split(/\s+/)[0])) ? cli.name : null;
}

// Agent CLIs below `pid`, nested by which CLI started which, skipping the processes in between.
// `ownerSeen` is decided per branch: a shell with a second branch beside its agent shows that branch's first CLI as the agent.
// `path` stops a cycle, which a ps snapshot can hold while pids are reused. `launched` merges a launcher and its binary into one row
function cliNodes(ps, pid, ownerSeen, path = new Set([pid]), launched = null) {
  return (ps.kids.get(pid) ?? []).flatMap((child) => {
    if (path.has(child) || path.size > 64) return [];
    const below = new Set(path).add(child);
    const proc = ps.procs.get(child);
    const cli = agentCli(proc.args);
    if (!cli) return cliNodes(ps, child, ownerSeen, below, launched);
    if (cli.name === launched) return cliNodes(ps, child, ownerSeen, below, null);
    if (!ownerSeen) return cliNodes(ps, child, true, below, launcherOf(proc));
    return [{ proc, cli, children: cliNodes(ps, child, true, below, launcherOf(proc)) }];
  });
}

const procAge = (ms) => (ms < 60000 ? `${Math.max(0, Math.floor(ms / 1000))}s` : duration(ms));

// The agent's icon from the app's program table: a one-color glyph or a picture.
function icon(p, size, color) {
  if (!p?.icon) return null;
  return p.tint ? svg(p.icon).size(size).flex_none().text_color(color) : image(p.icon).w(size).h(size).flex_none();
}

export default class Agents extends View {
  init(_props, cx) {
    if (props()?.sortMenu) return;
    this.statuses = new Map();
    this.events = [];
    if (props()?.detail) {
      if (!checking()) {
        cx.timer.every(3000, cx => this.pollBoard(cx, true));
        this.pollBoard(cx, true);
      }
      return;
    }
    this.folded = new Set();
    // Each agent's last state and when it changed (ms), kept across restarts.
    try { this.changed = JSON.parse(localStorage.getItem("changed") ?? "{}"); } catch { this.changed = {}; }
    if (!this.changed || typeof this.changed !== "object" || Array.isArray(this.changed)) this.changed = {};
    try { this.pendingPins = JSON.parse(localStorage.getItem("pins") ?? "[]"); } catch { this.pendingPins = []; }
    if (!Array.isArray(this.pendingPins)) this.pendingPins = [];
    if (!this.pendingPins.length) localStorage.removeItem("pins");
    this.migratingPins = new Set();
    // Terminal address → { pid, since, checked } of the program it started, and → the agent CLIs running below it
    this.roots = new Map();
    this.procs = new Map();
    if (checking()) return;
    setShared("agents.procs", {});
    cx.timer.every(5000, cx => this.pollBoard(cx));
    this.pollBoard(cx);
    cx.timer.every(30000, (cx) => cx.notify());
    cx.timer.every(3000, (cx) => this.pollProcs(cx));
  }

  // Status files are local; remote agents keep their Herdr-only rows.
  pollBoard(cx, detail = false) {
    if (checking() || this.boardPolling || (!detail && !window()?.visible)) return;
    this.boardPolling = true;
    cx.spawn(async cx => {
      try {
        const addresses = detail ? [props().detail] : agents().map(a => a.address);
        const next = new Map();
        for (const address of addresses) {
          let status = null;
          if (/^[A-Za-z0-9_-]{1,64}$/.test(address)) {
            try {
              const text = await readTextFile(`${home()}/.agent-board/status/${address}.json`);
              if (text !== null) status = normalizeStatus(JSON.parse(text), address);
            } catch { /* Missing or broken status files have no row data. */ }
          }
          next.set(address, status);
        }
        let events = this.events;
        if (detail && /^[A-Za-z0-9_-]{1,64}$/.test(props().detail)) {
          try {
            const address = props().detail;
            const r = await exec("/bin/sh", ["-c", 'grep -F -- "$1" "$2" | tail -n 300', "sh", `"agent":"${address}"`, `${home()}/.agent-board/events.jsonl`], { timeout: 5000 });
            if ((r.code === 0 || r.code === 1) && !r.stderr) events = parseEventLines(r.stdout, address);
          } catch { /* Keep the last good timeline. */ }
        }
        const key = JSON.stringify([[...next], events]);
        this.statuses = next;
        this.events = events;
        if (key !== this.boardKey) {
          this.boardKey = key;
          cx.notify();
        }
      } finally { this.boardPolling = false; }
    });
  }

  details(address) {
    openOverlay({ mod: "agent-tree", kind: "dialog", width: 440, height: 640, props: { detail: address } });
  }

  openLink(url, cx) {
    if (commands().some(c => c.name === "url.open")) run("url.open", { url });
    else cx.spawn(async () => { try { await exec("/usr/bin/open", [url]); } catch { /* The link remains available to retry. */ } });
  }

  detail(t) {
    const address = props().detail;
    const agent = agents().find(a => a.address === address) ?? { address };
    const term = agentTerminal(agent, terminals().find(a => a.address === address));
    const status = this.statuses.get(address) ?? null;
    const m = detailModel({ status, term, events: this.events, now: Date.now(), home: home() });
    const heading = text => div().text_size(11).text_color(t.dim).child(text);
    const section = () => v_flex().flex_none().px(22).py(18).gap(12).border_t(1).border_color(t.border);
    const tone = word => t[{ ok: "done", bad: "blocked", you: "blocked", run: "working", wait: "working" }[word]] ?? t.dim;
    return v_flex().size_full().min_h(0).bg(t.surface).text_color(t.foreground).text_size(13)
      .child(h_flex().flex_none().px(22).py(16).gap(8).items_center()
        .child(div().size(7).rounded(4).bg(t[term.status.state] ?? t.dim))
        .child(div().flex_1().min_w(0).truncate().child(`${m.name || agent.title || address}${term.cwd ? ` · ${basename(term.cwd)}` : ""}`))
        .child(div().text_size(11).text_color(t.dim).child(m.stateWord || ""))
        // The digest of the agent (what to decide, what it waits on, next steps) is the Summary mod's
        // job; this dialog keeps the Agent Board record. The button moves to the pane and opens Summary.
        .child(div().id("detail-summary").px(6).py(2).rounded(4).text_size(11).text_color(t.dim).cursor_pointer()
          .hover(el => el.bg(t.hover).text_color(t.foreground)).tooltip("Focus the pane and open Summary")
          .on_click(() => {
            run("pane.focus", { terminal: address });
            run("layout.select", { stack: "panel-body", child: "summary" });
            run("layout.show", { id: "panel" });
            closeOverlay(props().overlay);
          })
          .child("Summary"))
        .child(div().id("detail-close").p(3).cursor_pointer().on_click(() => closeOverlay(props().overlay)).child(svg("mods/workspace-chrome/x.svg").size(14).text_color(t.dim))))
      .child(v_flex().id("board-detail-scroll").flex_1().min_h(0).overflow_y_scrollbar()
        .when(Boolean(status), el => el.child(section()
          .child(div().text_size(18).font_semibold().child(m.task || m.name || agent.title || address))
          .when(Boolean(m.line), el => el.child(div().text_color(t.muted).child(m.line)))))
        .when(!status, el => el.child(section().child(div().text_color(t.muted).child("No status file yet"))))
        .when(Boolean(status), el => el.child(section()
          .child(h_flex().gap(10).items_center().child(heading("TASKS"))
            .child(div().flex_1().h(4).rounded(2).bg(t.border).child(div().h(4).w(`${m.percent ?? 0}%`).rounded(2).bg(t.done)))
            .child(div().text_size(11).text_color(t.dim).child(`${m.progress.done}/${m.progress.total}${m.percent !== null ? ` · ${m.percent}%` : ""}`)))
          .children(m.tasks.map(task => h_flex().flex_none().gap(10).pl(task.depth * 16)
            .child(div().w(14).text_color(task.status === "active" ? t.working : t[task.status] ?? t.dim).child(task.mark))
            .child(v_flex().flex_1().min_w(0).child(div().child(task.title))
              .when(Boolean(task.note) && ["active", "blocked"].includes(task.status), el => el.child(div().text_size(12).text_color(t.dim).child(task.note))))))))
        .when(Boolean(m.ask), el => el.child(section().child(heading("ASKS YOU")).child(div().text_color(t.blocked).child(m.ask))))
        .when(Boolean(m.waiting), el => el.child(section().child(heading("WAITING ON")).child(div().text_color(t.working).child(`${m.waiting?.who ?? "someone"} · ${m.waiting?.what}`))))
        .when(m.links.length > 0, el => el.child(section().child(heading("ISSUES & LINKS"))
          .children(m.links.map((link, i) => div().id(`detail-link-${i}`).text_color(t.accent).cursor_pointer().on_click((_e, cx) => this.openLink(link.url, cx)).child(`${link.label}${link.state ? ` · ${link.state}` : ""}`)))))
        .child(section().child(heading("FACTS")).children(m.facts.map(f => h_flex().gap(12).items_start()
          .child(div().w(84).flex_none().text_color(t.dim).child(f.label))
          .child(div().flex_1().min_w(0).child(f.value || "—")))))
        .when(m.timeline.length > 0, el => el.child(section().child(heading("TIMELINE"))
          .children(m.timeline.slice(0, 15).map(line => h_flex().gap(10).items_start()
            .child(div().flex_none().text_size(11).text_color(t.dim).child(clock(line.at)))
            .child(v_flex().flex_1().min_w(0)
              .child(div().text_color(tone(line.tone)).child([line.label, line.text].filter(Boolean).join(" ")))
              .when(Boolean(line.note), el => el.child(div().text_size(12).text_color(t.dim).child(line.note)))))))));
  }

  pollProcs(cx) {
    if (this.polling || !window()?.visible) return;
    this.polling = true;
    cx.spawn(async (cx) => {
      try {
        // ps sees this computer only
        const local = agents().filter((a) => !a.address.includes("/")).map((a) => a.address);
        for (const address of local) {
          const known = this.roots.get(address);
          // hc gives no process identity: a pid reused before the first ps is caught only by this periodic recheck
          if (known && Date.now() - known.checked < 60000) continue;
          try {
            const r = await hc(["get", address, "--json"]);
            const pid = r.code === 0 ? JSON.parse(r.stdout).pid : null;
            if (pid) this.roots.set(address, { pid, since: pid === known?.pid ? known.since : null, checked: Date.now() });
          } catch {
            // Asked again on the next poll; the other terminals go on
          }
        }
        for (const address of [...this.roots.keys()]) if (!local.includes(address)) this.roots.delete(address);
        // TZ keeps lstart the same text for one process when the system time zone changes
        const r = await exec("/usr/bin/env", ["LC_ALL=C", "TZ=UTC0", "/bin/ps", "-A", "-o", "pid=,ppid=,lstart=,etime=,args="], { timeout: 5000 });
        if (r.code !== 0) return;
        const now = Date.now();
        const ps = parsePs(r.stdout, now);
        const next = new Map();
        for (const [address, known] of this.roots) {
          // A pairing hc has not confirmed for a while may point at another process: show nothing until hc answers again
          if (now - known.checked > 70000) continue;
          const root = ps.procs.get(known.pid);
          // A kept terminal can come back with a new process under the same address, and its old pid can go to another
          // process. `since` stays, so a pid that hc still reports is not taken again while another process holds it
          if (!root || (known.since != null && root.since !== known.since)) {
            known.checked = 0;
            continue;
          }
          known.since ??= root.since;
          // The started program is a shell, or the agent itself when the terminal runs it directly
          const nodes = cliNodes(ps, known.pid, Boolean(agentCli(root.args)), undefined, launcherOf(root));
          if (nodes.length) next.set(address, nodes);
        }
        // Every redraw repaints the whole window: redraw only when what the rows read changes
        const shown = (nodes) => nodes.map((n) => [n.proc.pid, cliLabel(n.cli), cliModel(n.cli), procAge(now - n.proc.started), n.proc.args.slice(0, 120), shown(n.children)]);
        const key = JSON.stringify([...next].map(([address, nodes]) => [address, shown(nodes)]));
        this.procs = next;
        if (key !== this.procKey) {
          this.procKey = key;
          this.publishProcs(next);
          cx.notify();
        }
      } catch {
        // Keep the last good list; the next poll tries again
      } finally {
        this.polling = false;
      }
    });
  }

  // Shares the CLI processes found under each terminal ("agents.procs"), so the Summary mod can list a
  // pane's `codex exec` / `claude -p` helpers without running ps itself. Written only when the list
  // changes; init() clears it, because shared values persist across a restart.
  publishProcs(next) {
    const flat = (nodes, depth = 0) => nodes.flatMap((n) => [
      { pid: n.proc.pid, label: cliLabel(n.cli), model: cliModel(n.cli), started: n.proc.started, args: n.proc.args.slice(0, 120), depth },
      ...flat(n.children, depth + 1),
    ]);
    setShared("agents.procs", Object.fromEntries([...next].map(([address, nodes]) => [address, flat(nodes)])));
  }

  // An agent's CLI processes as rows with tree lines, like tree() does for hc terminals
  procRows(nodes, lead = []) {
    return nodes.flatMap((n, i) => {
      const last = i === nodes.length - 1;
      return [{ p: n, lines: [...lead, last ? "└" : "├"] }, ...this.procRows(n.children, [...lead, last ? "" : "│"])];
    });
  }

  // OSC 7501 records other than the terminal's own status, e.g. Claude Code's in-process sub-agents. Claude Code drops a record when the sub-agent ends
  recRows(term) {
    const recs = Object.entries(term?.records ?? {});
    return recs.map(([id, r], i) => ({ r: { id, ...r }, addr: term.address, lines: [i === recs.length - 1 ? "└" : "├"] }));
  }

  recRow(t, s) {
    const { id, app, title, msg } = s.r;
    const name = app === "claude-code" ? "claude" : app;
    // An app without a bundled icon gets the generic one
    const pic = AGENT_CLIS.has(name)
      ? (TINTED.has(name) ? svg(`icons/${ICON[name] ?? name}.svg`).size(14).flex_none().text_color(t.foreground) : image(`icons/${ICON[name] ?? name}.svg`).w(14).h(14).flex_none())
      : svg("icons/agent.svg").size(14).flex_none().text_color(t.foreground);
    return h_flex()
      .id(`rec-${s.addr}-${id}`)
      .pl(39)
      .pr(8)
      .rounded(8)
      .h(26)
      .flex_none()
      .gap(0)
      .items_center()
      .text_size(12.5)
      .hover((el) => el.bg(t.hover))
      .when(Boolean(msg), (el) => el.tooltip(msg))
      .children(s.lines.map(l => div().self_start().mt(-4).w(9).h(17).mr(4).flex_none()
        .when(Boolean(l), el => el.border_l(1.5).border_color(t.input))
        .when(l === "└" || l === "├", el => el.border_b(1.5).rounded_bl(6))))
      .child(div().mr(8).child(pic))
      .child(div().flex_1().min_w(0).truncate().text_color(t.muted).child(title?.trim() || id))
      .child(this.status(t, { status: recStatus(s.r) }, true));
  }

  procRow(t, s, now) {
    const { proc, cli } = s.p;
    const model = cliModel(cli);
    const path = `icons/${ICON[cli.name] ?? cli.name}.svg`;
    const pic = TINTED.has(cli.name) ? svg(path).size(14).flex_none().text_color(t.foreground) : image(path).w(14).h(14).flex_none();
    return h_flex()
      .id(`proc-${proc.pid}`)
      .pl(39)
      .pr(8)
      .rounded(8)
      .h(26)
      .flex_none()
      .gap(0)
      .items_center()
      .text_size(12.5)
      .hover((el) => el.bg(t.hover))
      .tooltip(proc.args.slice(0, 120))
      .children(s.lines.map(l => div().self_start().mt(-4).w(9).h(17).mr(4).flex_none()
        .when(Boolean(l), el => el.border_l(1.5).border_color(t.input))
        .when(l === "└" || l === "├", el => el.border_b(1.5).rounded_bl(6))))
      .child(div().mr(8).child(pic))
      .child(div().flex_none().text_color(t.muted).child(cliLabel(cli)))
      .child(div().flex_1().min_w(0).truncate().ml(6).text_size(11).text_color(t.dim).child(model ?? ""))
      .child(div().flex_none().mx(6).text_size(11).text_color(t.dim).child(procAge(now - proc.started)))
      .child(this.status(t, { status: "working" }, true));
  }

  // Stamps agents whose state changed. Done and idle count as one: looking at a
  // finished agent turns done into idle, and looking isn't the agent doing anything.
  track(list, now) {
    let dirty = false;
    for (const a of list) {
      const s = a.status === "done" ? "idle" : a.status;
      if (this.changed[a.address]?.s === s) continue;
      this.changed[a.address] = { s, at: now };
      dirty = true;
    }
    if (!dirty) return;
    // Gone and old: the list alone is empty right after a start.
    const listed = new Set(list.map((a) => a.address));
    for (const [k, c] of Object.entries(this.changed)) if (!listed.has(k) && now - c.at > 30 * 86400000) delete this.changed[k];
    localStorage.setItem("changed", JSON.stringify(this.changed));
  }

  // Keep offline pins until their terminal returns, and keep each pending until
  // core echoes the label so a failed write doesn't erase the old pin.
  migratePins(all) {
    const listed = new Map(all.filter((t) => t.state === "live").map((t) => [t.address, t]));
    const pending = this.pendingPins.filter((address) => {
      const terminal = listed.get(address);
      if (!terminal) return true;
      if (terminal.labels?.["herdr.pinned"]) return false;
      if (!this.migratingPins.has(address)) {
        this.migratingPins.add(address);
        run("terminal.pin", { terminal: address, pinned: true });
      }
      return true;
    });
    if (pending.length === this.pendingPins.length) return;
    this.pendingPins = pending;
    if (pending.length) localStorage.setItem("pins", JSON.stringify(pending));
    else localStorage.removeItem("pins");
  }

  since(a) {
    return this.changed[a.address]?.at ?? 0;
  }

  rank(a) {
    return RANK[a.status] ?? 0;
  }

  sortMenu(t) {
    const on = sortOf().id;
    return v_flex()
      .w_full()
      .p(5)
      .bg(t.popover)
      .text_size(12.8)
      .child(div().px(8).pt(4).pb(6).text_size(11).text_color(t.dim).child("Sort agents"))
      .children(SORTS.map((s) => h_flex()
        .id(`sort-${s.id}`)
        .h(31)
        .px(8)
        .gap(9)
        .rounded(7)
        .items_center()
        .text_color(t.foreground)
        .hover((el) => el.bg(t.hover))
        .on_click(() => {
          setShared("agents.sort", s.id);
          closeOverlay(props().overlay);
        })
        .child(svg(`mods/workspace-chrome/${s.icon}.svg`).size(14).flex_none().text_color(t.muted))
        .child(div().flex_1().child(s.label))
        .when(s.id === on, (el) => el.child(svg("mods/workspace-chrome/check.svg").size(14).flex_none().text_color(t.foreground)))));
  }

  peek(addr) {
    run("terminal.peek", { terminal: addr });
  }

  // Live sub-agents of `addr`, depth first, each with the tree lines in front of it.
  tree(all, addr, lead = []) {
    const kids = all.filter((k) => k.parent === addr && k.state === "live");
    return kids.flatMap((k, i) => {
      const last = i === kids.length - 1;
      return [
        { t: k, lines: [...lead, last ? "└" : "├"] },
        ...this.tree(all, k.address, [...lead, last ? "" : "│"]),
      ];
    });
  }

  subRow(t, s, shown, compact) {
    const k = s.t;
    const st = kidStatus(k, this.listed);
    const pic = icon(k.program, 14, t.foreground);
    const on = k.address === shown;
    return h_flex()
      .id(`sub-${k.address}`)
      .pl(39)
      .pr(8)
      .rounded(8)
      .h(26)
      .flex_none()
      .gap(0)
      .items_center()
      .text_size(12.5)
      .when(on, (el) => el.bg(t.raised))
      .hover((s) => s.bg(t.hover))
      .on_click(() => (this.listed.has(k.address) ? run("pane.focus", { terminal: k.address }) : this.peek(k.address)))
      .children(s.lines.map(l => div().self_start().mt(-4).w(9).h(17).mr(4).flex_none()
        .when(Boolean(l), el => el.border_l(1.5).border_color(t.input))
        .when(l === "└" || l === "├", el => el.border_b(1.5).rounded_bl(6))))
      .when(Boolean(pic), el => el.child(div().mr(8).child(pic)))
      .child(div().flex_1().truncate().text_color(on ? t.foreground : t.muted).child(k.name || k.template || k.program?.name || k.address))
      .child(this.status(t, { status: st }, compact));
  }

  // compact: a ! for blocked where a header already says "Needs you".
  status(t, a, compact = false) {
    const color = t[a.status] ?? t.dim;
    if (a.status === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).mx(1).flex_none().text_color(t.working).spin(900);
    if (a.status === "blocked" && compact) return div().size(14).flex_none().rounded(4).bg(t.blocked + "26").text_size(10.5).font_bold().text_color(t.blocked).flex().items_center().justify_center().child("!");
    if (a.status === "blocked") return div().flex_none().px(6).h(18).rounded(5).bg(t.blocked + "26").text_size(10.5).font_semibold().text_color(t.blocked).flex().items_center().child("Needs you");
    // Idle: a ring; done: a dot.
    if (a.status === "idle") return div().size(7).mx(3).flex_none().rounded(4).border(1.5).border_color(t.idle ?? t.dim);
    return div().size(7).mx(3).flex_none().rounded(4).bg(a.status === "done" ? color : t.dim + "00");
  }

  render(cx) {
    const t = theme();
    if (props()?.sortMenu) return this.sortMenu(t);
    if (props()?.detail) return this.detail(t);
    const collapsed = narrow();
    const sort = sortOf();
    const tabsForMachines = machineTabs(machines(), window()?.platform);
    const selectedMachine = shared("agents.machine") ?? "all";
    let list = agents().filter(a => !tabsForMachines.length || keepAgent(a.address, selectedMachine));
    this.listed = new Map(list.map((a) => [a.address, a.status]));
    const all = terminals();
    this.migratePins(all);
    const shown = focused()?.agent;
    const now = Date.now();
    this.track(list, now);
    // A kept sub-agent (one with a pane) is in agents() too: where a tree shows
    // it, it gets no row of its own, unless it's pinned.
    const nested = new Set(collapsed ? [] : list.flatMap((a) => this.tree(all, a.address).map((s) => s.t.address)));
    list = list.filter((a) => a.pinned || !nested.has(a.address));
    const tabCounts = new Map();
    for (const a of list) tabCounts.set(a.tab, (tabCounts.get(a.tab) ?? 0) + 1);
    const byPriority = sort.id === "priority";
    // A helper's done is its own row's news: it doesn't pull a working parent out of Working.
    const kidRank = (k) => { const s = kidStatus(k, this.listed); return RANK[s === "done" ? "idle" : s] ?? 0; };
    const recRank = (a) => Object.values(all.find((x) => x.address === a.address)?.records ?? {}).map((r) => RANK[recStatus(r)] ?? 0);
    const urgency = new Map(list.map((a) => [a.address, Math.max(this.rank(a), ...this.tree(all, a.address).map((s) => kidRank(s.t)), ...recRank(a))]));
    const rankOf = (a) => urgency.get(a.address);
    if (byPriority) list = [...list].sort((x, y) => rankOf(y) - rankOf(x) || this.since(y) - this.since(x) || y.seq - x.seq);
    const pinned = list.filter((a) => a.pinned);
    const rest = list.filter((a) => !a.pinned);
    list = [...pinned, ...rest];
    setAgentOrder(list.map((a) => a.address));

    const withKids = (a, i) => {
      const subs = collapsed ? [] : this.tree(all, a.address);
      const recs = collapsed ? [] : this.recRows(all.find((x) => x.address === a.address));
      const procs = collapsed ? [] : this.procRows(this.procs.get(a.address) ?? []);
      // Groups follow one another, so the last branch of an earlier group continues past it
      const cont = (group) => { for (const s of group) s.lines[0] = s.lines[0] === "└" ? "├" : s.lines[0] === "" ? "│" : s.lines[0]; };
      if (recs.length || procs.length) cont(subs);
      if (procs.length) cont(recs);
      const r = row(a, i, [...subs, ...recs, ...procs]);
      if (this.folded.has(a.address)) return [r];
      return [r, ...subs.map((s) => this.subRow(t, s, shown, byPriority)), ...recs.map((s) => this.recRow(t, s)), ...procs.map((s) => this.procRow(t, s, now))];
    };

    // The fold chevron; folded, the count too, colored by the most urgent one.
    const fold = (a, subs) => {
      const sts = subs.map((s) => (s.p ? "working" : s.r ? recStatus(s.r) : kidStatus(s.t, this.listed)));
      const top = sts.reduce((m, s) => ((RANK[s] ?? 0) > (RANK[m] ?? 0) ? s : m), null);
      const open = !this.folded.has(a.address);
      return div()
        .id(`fold-${a.address}`)
        .h(18)
        .px(3)
        .gap(3)
        .flex()
        .items_center()
        .rounded(4)
        .text_size(11)
        .text_color(open ? t.dim : (t[top] ?? t.dim))
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => {
          cx.stop_propagation();
          open ? this.folded.add(a.address) : this.folded.delete(a.address);
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/chevron-${open ? "down" : "right"}.svg`).size(11).flex_none())
        .when(!open, (el) => el.child(String(subs.length)));
    };

    // A row reads "space \u00b7 detail": the detail is a tab someone named or the
    // agent's own title, never an automatic tab number unless two rows would
    // otherwise read the same.
    // Read the pane snapshot once: every host read copies the whole list into JS.
    const leads = leadPanes(panes());
    const tabs = new Map(spaces().flatMap(s => s.tabs).map(tab => [tab.id, tab]));
    const labels = new Map(list.map(a => {
      const tab = tabs.get(a.tab);
      const many = tabCounts.get(a.tab) > 1;
      return [a.address, tab ? title(many ? { ...tab, named: false } : tab, many ? a : leads.get(a.tab)) : (a.title || a.program?.name || "")];
    }));
    const label = (a) => labels.get(a.address);
    const detail = new Map(list.map(a => [a.address, /^\d+$/.test(label(a)) ? null : label(a)]));
    const seen = {};
    for (const a of list) { const k = `${a.space_name}\u0000${detail.get(a.address) ?? ""}`; seen[k] = (seen[k] ?? 0) + 1; }
    for (const a of list) {
      if (detail.get(a.address) == null && seen[`${a.space_name}\u0000`] > 1) detail.set(a.address, label(a));
    }

    const row = (a, i, subs = []) => {
      const pic = icon(a.program, 16, t.foreground);
      const more = detail.get(a.address);
      // An agent on another machine (`vps/t7`) says which.
      const machine = a.address.includes("/") ? a.address.split("/")[0] : null;
      if (collapsed) {
        return h_flex()
          .id(`ag-${a.address}`)
          .h(26)
          .mx(6)
          .px(2)
          .rounded(6)
          .flex_none()
          .items_center()
          .gap(4)
          .when(a.focused, (el) => el.bg(t.selected))
          .hover((s) => s.bg(t.hover))
          .on_click(() => run("pane.focus", { pane: a.pane }))
          .child(div().flex_1().min_w(0).whitespace_nowrap().text_right().text_color(a.focused ? t.foreground : t.muted).child(String(i + 1)))
          .child(h_flex().w(14).flex_none().items_center().justify_center().child(this.status(t, a, true)));
      }
      const when = this.since(a);
      const idle = a.status === "idle" && !a.focused;
      const isPinned = a.pinned;
      const pin = div()
        .id(`pin-${a.address}`)
        .flex_none()
        .p(2)
        .rounded(4)
        .text_color(t.dim)
        .cursor_pointer()
        .hover((s) => s.bg(t.hover).text_color(t.foreground))
        .tooltip(isPinned ? "Unpin" : "Pin to the top")
        .on_click((_e, cx) => {
          cx.stop_propagation();
          run("terminal.pin", { terminal: a.address, pinned: !isPinned });
          // The row moves away from under the pointer, and no hover-out comes.
          this.hovered = null;
          cx.notify();
        })
        .child(svg(`mods/workspace-chrome/${isPinned ? "pin-off" : "pin"}.svg`).size(13));
      // Under a space header the space goes without saying; an automatic tab number says nothing.
      // Without a space header above (priority, pinned) the row names its space.
      const full = byPriority || isPinned;
      const name = full ? a.space_name || label(a) : more ?? (/^\d+$/.test(label(a)) ? a.program?.name || label(a) : label(a));
      const raw = all.find(x => x.address === a.address);
      const term = { ...agentTerminal(a, raw), argv: raw?.argv };
      const model = rowModel({ agent: a, term, status: this.statuses.get(a.address), spaceName: a.space_name, now });
      const colors = { lane: t.accent, dim: t.dim, progress: t.done, blocked: t.blocked, waiting: t.working };
      const details = div().id(`details-${a.address}`).p(2).rounded(4).text_color(t.dim).cursor_pointer()
        .tooltip("Details").hover(el => el.bg(t.hover).text_color(t.foreground))
        .on_click((_e, cx) => { cx.stop_propagation(); this.details(a.address); })
        .child(svg("mods/workspace-chrome/file-text.svg").size(13));
      return h_flex()
        .id(`ag-${a.address}`)
        .px(8)
        .h(46)
        .flex_none()
        .rounded(8)
        .items_center()
        .gap(9)
        .when(a.focused, (el) => el.bg(t.selected))
        .cursor_pointer()
        .hover((s) => s.bg(t.hover))
        .on_hover((on, cx) => {
          if (on) this.hovered = a.address;
          else if (this.hovered === a.address) this.hovered = null;
          cx.notify();
        })
        .on_click(() => run("pane.focus", { pane: a.pane }))
        .on_mouse_down("right", (_e, cx) => { cx.stop_propagation(); this.details(a.address); })
        .when(Boolean(pic), el => el.child(div().id(`agent-fold-${a.address}`)
          .when(subs.length > 0, el => el.on_click((_e, cx) => {
            cx.stop_propagation();
            this.folded.has(a.address) ? this.folded.delete(a.address) : this.folded.add(a.address);
            cx.notify();
          })).child(pic)))
        .child(v_flex().flex_1().min_w(0).gap(3)
          .child(h_flex().min_w(0).gap(5).items_center()
            .child(div().min_w(0).max_w(full && more ? 120 : 200).truncate().text_color(idle ? t.muted : t.foreground).child(model.title || name))
            .when(full && Boolean(more), el => el.child(div().flex_1().min_w(0).truncate().text_color(t.dim).child(`\u00b7 ${more}`))))
          .child(h_flex().min_w(0).overflow_hidden().text_size(11.5).children(model.meta.flatMap((item, i) => [
            ...(i ? [div().flex_none().text_color(t.dim).child(" · ")] : []),
            div().flex_none().text_color(colors[item.tone]).child(item.text),
          ]))))
        .when(Boolean(machine), el => el.child(div().text_size(10).text_color(t.dim).child(machine)))
        .when(subs.length > 0, el => el.child(fold(a, subs)))
        .when(this.hovered === a.address, el => el.child(details).child(pin))
        .when(this.hovered !== a.address && Boolean(when), el => el.child(div().flex_none().text_size(11).text_color(t.dim).child(duration(now - when))))
        .child(this.status(t, a, byPriority && !isPinned));
    };

    // Groups in list order: spaces (grouped) or priority sections. Agents of a
    // space are next to each other in agents(), so neighbours make a group.
    const groups = pinned.length ? [{ id: "pinned", label: "Pinned", status: null, members: pinned }] : [];
    for (const a of rest) {
      const r = rankOf(a) || RANK.idle;
      const id = byPriority ? `sec-${r}` : `sp-${a.space}`;
      if (groups.at(-1)?.id === id) groups.at(-1).members.push(a);
      else groups.push({ id, label: byPriority ? SECTION[r] : a.space_name || "", status: byPriority ? SECTION_STATUS[r] : null, members: [a] });
    }

    // A group's header; it folds the group. Folded, it says how many and the most urgent state.
    const header = (g) => {
      const open = !this.folded.has(g.id);
      const top = g.members.reduce((m, a) => ((RANK[a.status] ?? 0) > (RANK[m] ?? 0) ? a.status : m), null);
      return h_flex()
        .id(g.id)
        .px(8)
        .pt(8)
        .h(30)
        .flex_none()
        .gap(6)
        .items_center()
        .text_size(11)
        .font_medium()
        .cursor_pointer()
        .hover((s) => s.text_color(t.foreground))
        .on_click((_e, cx) => {
          open ? this.folded.add(g.id) : this.folded.delete(g.id);
          cx.notify();
        })
        .child(div().truncate().text_color(t[g.status] ?? t.dim).child(g.label))
        .when(byPriority || !open, (el) => el.child(div().text_color(t.dim).child(String(g.members.length))))
        .child(div().flex_1())
        .when(!open, (el) => el
          .when(!byPriority && top && top !== "idle", (el) => el.child(this.status(t, { status: top }, true)))
          .child(svg("mods/workspace-chrome/chevron-right.svg").size(11).flex_none().text_color(t.dim)));
    };
    const rows = collapsed
      ? list.flatMap(withKids)
      : groups.flatMap((g) => [header(g), ...(this.folded.has(g.id) ? [] : g.members.flatMap(withKids))]);

    return v_flex()
      .size_full()
      .min_h(0)
      .bg(t.chrome)
      .border_t(1)
      .border_color(t.border)
      .text_size(13)
      .when(!collapsed, (el) =>
        el.child(
          h_flex()
            .px(16)
            .h(41)
            .pt(14)
            .pb(5)
            .flex_none()
            .items_center()
            .justify_between()
            .child(div().text_size(11.5).font_medium().text_color(t.dim).child("Agents"))
            .when(tabsForMachines.length > 0, el => el.child(h_flex().gap(1).p(2).rounded(7).border(1).border_color(t.border)
              .children(tabsForMachines.map(tab => div().id(`machine-${tab.id}`).px(6).py(3).rounded(5).text_size(10.5)
                .text_color(selectedMachine === tab.id ? t.foreground : t.dim)
                .when(selectedMachine === tab.id, el => el.bg(t.raised))
                .cursor_pointer().on_click(() => setShared("agents.machine", tab.id)).child(tab.label)))))
            .child(
              div()
                .id("ag-sort")
                .text_size(11)
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .on_click(() => openOverlay({ mod: "agent-tree", kind: "popup", width: 200, height: 140, props: { sortMenu: true } }))
                .tooltip(`Sort agents: ${sort.label}`)
                .child(svg(`mods/workspace-chrome/${sort.icon}.svg`).size(14)),
            ),
        ),
      )
      .when(list.length === 0 && !collapsed, (el) =>
        el.child(div().px(12).text_size(12).text_color(t.dim).child("No agent status yet. Agents show up here when they report their status. Older versions and agents inside tmux may not.")),
      )
      .child(v_flex().id("ag-list").flex_1().min_h(0).px(collapsed ? 0 : 8).overflow_y_scrollbar().mode("always").children(rows))
      .when(collapsed, (el) =>
        el.child(
          h_flex()
            .h(28)
            .items_center()
            .justify_center()
            .child(
              div()
                .id("collapse")
                .text_size(13)
                .text_color(t.dim)
                .hover((s) => s.text_color(t.foreground))
                .on_click(toggleSidebar)
                .child("»"),
            ),
        ),
      );
  }
}
