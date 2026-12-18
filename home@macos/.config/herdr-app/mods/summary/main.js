// 右パネルの Summary。アクティブな Pane を見張り、切り替えたときとエージェントのターンが
// 終わったときに summarize.sh（要約役は haiku）を走らせ、書き出された current.json をここで描く。
// 並びは Orca の Activity パネルにならい、まず「いまどうなっているか」と「あなたが決めること」を出す。
//   状態の行（ターミナルの状態から毎回作る）→ 目的 → 決めること（押すとペインに送る）→ いま →
//   待っているもの → 次の一手（押すとペインに送る）→ リンク → サブエージェント（ターミナルから毎回読む）→ 作業の流れ（状態ごと）→ 方針 → 判断
// 要約の中身の組み立ては render/compose.mjs と render/panel.mjs。
// 役割分担: 全ペインの一覧と、エージェントが自分で書いた記録（Agent Board）は agent-tree が持つ。
// この Mod は今のペインの要約だけを持ち、記録は agent-tree の詳細を開いて見せる。

import { View, div, svg } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { agents, exec, hc, run, commands, theme, focused, terminals, panes, home, checking, readTextFile, watchFolder, layout, shared, openOverlay } from "herdr";
import { changes, groupSteps, snapshot, statusLine } from "./render/panel.mjs";

const APP = ".config/herdr-app";
const MIN_SIZE = 11, MAX_SIZE = 24, DEFAULT_SIZE = 15;
// 作業の流れの段の印。要約役の STEP も Agent Board のタスクも、この4つの状態のどれか。
const STEP_MARK = { done: "✅", active: "🏃‍♂️", blocked: "⛔", pending: "⬜" };
const STATUS_WORD = { working: "作業中", blocked: "あなた待ち", done: "完了", idle: "待機", error: "エラー" };

// サブエージェントの状態。ペインを持たない子は done を報告しても親に報告して終わるだけなので、待機として扱う
// （agent-tree の kidStatus と同じ読み方）。
const kidStatus = (s) => (s === "error" ? "blocked" : s === "done" ? "idle" : s ?? "idle");
const procAge = (ms) => {
  const m = Math.floor(Math.max(0, ms) / 60000);
  return m < 1 ? `${Math.floor(Math.max(0, ms) / 1000)}秒` : m < 60 ? `${m}分` : `${Math.floor(m / 60)}時間`;
};

export default class Summary extends View {
  init(_props, cx) {
    this.closed = false;
    this.current = null;   // 表示中の要約の terminal
    this.done = {};        // terminal -> 要約済みの turn
    this.running = {};     // terminal -> 実行中
    this.error = null;
    this.view = null;      // current.json の中身
    this.confirm = null;   // { terminal, turn, text, source }: 送る前に確かめている文（source は option か next）
    this.sent = {};        // terminal -> { turn, text, error }: そのターンに送った文
    this.flowOpen = {};    // "terminal:state" -> 作業の流れのまとまりを開いているか（無ければ既定）
    this.flowMore = {};    // "terminal:state" -> 先頭だけでなく全部出すか
    this.width = 400;
    this.size = Number(localStorage.getItem("fontSize")) || DEFAULT_SIZE;
    if (checking()) return;
    this.user = home();
    this.dir = `${this.user}/.cache/herdr-summary`;
    this.script = `${this.user}/${APP}/mods/summary/summarize.sh`;
    cx.timer.every(1500, (cx) => this.tick(cx));
    this.tick(cx);
    cx.spawn(async (cx) => {
      for (;;) {
        await this.reload();
        if (this.closed) return;
        cx.notify();
        this.watch = watchFolder(this.dir);
        await this.watch;
      }
    });
    // エージェントが Agent Board のタスクを進めたら、haiku を呼ばずに進捗だけ組み直す。
    cx.spawn(async (cx) => {
      for (;;) {
        this.boardWatch = watchFolder(`${this.user}/.agent-board/status`);
        const changed = await this.boardWatch;
        if (this.closed) return;
        const t = this.current;
        if (t && this.shown() && !this.running[t] && changed.some((p) => p.endsWith(`/${t}.json`))) {
          await exec("/bin/bash", [this.script, t, "0", this.title ?? t, "compose"], { timeout: 30000 }).catch(() => null);
        }
      }
    });
  }

  close() { this.closed = true; this.watch?.cancel(); this.boardWatch?.cancel(); }

  async reload() {
    const text = await readTextFile(`${this.dir}/current.json`);
    try { this.view = text ? JSON.parse(text) : null; } catch { this.view = null; }
  }

  target() {
    const f = focused();
    const address = f?.shown ?? f?.terminal;
    if (!address) return null;
    const t = terminals().find((x) => x.address === address);
    if (!t) return null;
    const pane = panes().find((p) => p.terminal === address);
    const title = pane?.name || pane?.title || t.name || address;
    return { address, turn: t.turn ?? 0, status: t.status ?? null, title: `${title} (${address})` };
  }

  // 右パネルが開いていて、その中で Summary が選ばれているか。隠れている間は haiku を呼ばない。
  shown() {
    const find = (n, id) => !n ? null : n.id === id ? n : (n.children ?? []).map((c) => find(c, id)).find(Boolean) ?? null;
    const root = layout(), panel = find(root, "panel"), body = find(root, "panel-body");
    return Boolean(panel && !panel.hidden && body?.active === "summary");
  }

  tick(cx) {
    if (this.closed || !this.shown()) return;
    const t = this.target();
    if (!t) return;
    const switched = t.address !== this.current;
    const finished = !switched && this.done[t.address] !== t.turn && t.status !== "working";
    if (!switched && !finished) return;
    if (switched) { this.current = t.address; this.title = t.title; this.confirm = null; cx.notify(); }
    // 作業中のエージェントは、切り替えた直後に今の時点の要約を1度だけ作る。
    if (!switched && t.status === "working") return;
    this.summarize(cx, t, false);
  }

  summarize(cx, t, force) {
    if (this.running[t.address]) return;
    this.running[t.address] = true;
    this.done[t.address] = t.turn;
    this.error = null;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await exec("/bin/bash", [this.script, t.address, String(t.turn), t.title, force ? "force" : ""], { timeout: 180000 });
        if (r.code !== 0) this.error = (r.stderr || r.stdout).trim().split("\n").at(-1) || `exit ${r.code}`;
      } catch (e) {
        this.error = String(e);
      }
      this.running[t.address] = false;
      if (!this.closed) cx.notify();
    });
  }

  resize(cx, delta) {
    this.size = Math.min(MAX_SIZE, Math.max(MIN_SIZE, this.size + delta));
    localStorage.setItem("fontSize", String(this.size));
    cx.notify();
  }

  openLink(url) {
    if (commands().some((c) => c.name === "url.open")) run("url.open", { url });
    else exec("/usr/bin/open", [url]).catch(() => null);
  }

  // 選んだ選択肢をエージェントのペインに送る（hc send は貼り付けて Enter を押す）。
  send(cx, terminal, turn, text) {
    this.confirm = null;
    this.sent[terminal] = { turn, text, error: null };
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const r = await hc(["send", terminal, text]);
        if (r.code !== 0) this.sent[terminal].error = (r.stderr || r.stdout).trim() || `exit ${r.code}`;
      } catch (e) {
        this.sent[terminal].error = String(e);
      }
      if (!this.closed) cx.notify();
    });
  }

  // ---- サブエージェント ----

  // hc で起動された子（parent が今のターミナル）を深さ優先で並べ、Claude Code の内部のサブエージェント
  // （OSC 7501 の records）、コマンドとして起動された CLI（codex exec、claude -p など）を続ける。
  // 子と records はターミナルから毎回読む。CLI は ps を見ている agent-tree が共有する "agents.procs" を
  // 読み、ここでは ps を走らせない（全ペインを見渡すのは agent-tree、今のペインの要約はこの Mod）。
  subagents(term, all) {
    const tree = (addr, depth) => all
      .filter((k) => k.parent === addr)
      .sort((a, b) => (a.state === "live" ? 0 : 1) - (b.state === "live" ? 0 : 1))
      .flatMap((k) => [{ kind: "terminal", depth, k }, ...tree(k.address, depth + 1)]);
    const records = Object.entries(term?.records ?? {}).map(([id, r]) => ({ kind: "record", depth: 0, id, r }));
    const procs = (shared("agents.procs")?.[term.address] ?? []).map((p) => ({ kind: "proc", depth: p.depth ?? 0, p }));
    return [...tree(term.address, 0), ...records, ...procs];
  }

  // ペインを持つ子は agents() にも載り、そこでの状態（done を含む）を使う（agent-tree と同じ読み方）。
  subagentStatus(row) {
    if (row.kind === "record") return kidStatus(row.r.state);
    if (row.kind === "proc") return "working";
    if (row.k.state && row.k.state !== "live") return "ended";
    return this.listed?.get(row.k.address) ?? kidStatus(row.k.status);
  }

  // ---- 描画の部品 ----

  dot(th, status) {
    if (status === "working") return svg("mods/workspace-chrome/spinner.svg").size(12).flex_none().text_color(th.working ?? th.accent).spin(900);
    const color = { blocked: th.blocked ?? th.ansi3, needs: th.blocked ?? th.ansi3, waiting: th.ansi4 ?? th.accent, done: th.done ?? th.accent }[status];
    if (!color) return div().size(8).flex_none().rounded(4).border(1.5).border_color(th.idle ?? th.dim);
    return div().size(8).flex_none().rounded(4).bg(color);
  }

  heading(th, text, count = "") {
    const s = this.size;
    return h_flex().pt(s * 0.6).pb(2).gap(6).items_baseline().border_b(1).border_color(th.border)
      .child(div().text_size(s * 1.05).font_bold().text_color(th.foreground).child(text))
      .when(Boolean(count), (el) => el.child(div().text_size(s * 0.85).text_color(th.dim).child(count)));
  }

  bullet(th, text, { mark = "•", markColor = th.accent, bold = false, change = null } = {}) {
    const s = this.size;
    return h_flex().items_start().gap(s * 0.5).text_size(s)
      .child(div().flex_none().min_w(s * 1.1).text_color(markColor).when(bold, (el) => el.font_bold()).child(mark))
      .child(div().flex_1().min_w(0).text_color(th.foreground).child(text))
      .when(Boolean(change), (el) => el.child(this.badge(th, change)));
  }

  // 変化の印。new は「新」、changed は「更新」。前に見た要約と比べた結果（render/panel.mjs の changes）。
  badge(th, change) {
    const s = this.size;
    const color = change === "new" ? th.accent : th.ansi3;
    return div().flex_none().px(5).rounded(4).border(1).border_color(color).text_size(s * 0.7).text_color(color)
      .child(change === "new" ? "新" : "更新");
  }

  // この Pane で前に見た要約の表を返す。要約のターンが変わったら、それまで見ていた表を
  // 「前に見たもの」に回す。同じターンの組み直し（Agent Board の進捗など）では回さない。
  // 再起動しても印が消えないように localStorage に置く。
  seenBefore(terminal, summary) {
    const key = `seen:${terminal}`;
    let stored = null;
    try { stored = JSON.parse(localStorage.getItem(key) ?? "null"); } catch { stored = null; }
    const now = snapshot(summary);
    const before = stored && stored.turn !== summary.turn ? stored.snap : stored?.before ?? null;
    const next = { turn: summary.turn, snap: now, before };
    if (JSON.stringify(next) !== JSON.stringify(stored)) localStorage.setItem(key, JSON.stringify(next));
    return before;
  }

  statusStrip(th, line) {
    const s = this.size;
    const color = { needs: th.blocked ?? th.ansi3, working: th.working ?? th.accent, waiting: th.ansi4 ?? th.accent, idle: th.dim }[line.kind];
    return h_flex().flex_none().px(14).py(8).gap(8).items_center().border_b(1).border_color(th.border)
      .when(line.kind === "needs", (el) => el.bg((th.blocked ?? th.ansi3) + "1f"))
      .child(this.dot(th, line.kind === "idle" ? "idle" : line.kind === "needs" ? "needs" : line.kind))
      .child(div().flex_1().min_w(0).text_size(s * 0.95).font_semibold().text_color(color).child(line.text));
  }

  // 決めること。押すと確かめる行が出て、「送る」でペインに送る。エージェントが作業中の時や、
  // 確認の画面が出ている時（その画面はペインで答える）、前のターンの選択肢の時は送れない。
  // 決めることと次の一手で共通の、送ってよいかの判断。
  sendGate({ terminal, turn, status, fresh }, what) {
    const sent = this.sent[terminal]?.turn === turn ? this.sent[terminal] : null;
    const canSend = fresh && !sent && status !== "working" && status !== "blocked";
    const why = !fresh ? `前のターンの${what}です。要約し直すと最新になります。`
      : status === "working" ? "エージェントが作業中です。"
      : status === "blocked" ? "確認の画面が出ています。ペインで答えてください。" : null;
    return { sent, canSend, why };
  }

  smallButton(th, id, label, primary, onClick) {
    const s = this.size;
    return div().id(id).flex_none().px(10).py(3).rounded(5).cursor_pointer().text_size(s * 0.9)
      .when(primary, (el) => el.bg(th.accent).text_color(th.background))
      .when(!primary, (el) => el.border(1).border_color(th.border).text_color(th.foreground))
      .hover((st) => st.opacity(0.85)).on_click(onClick).child(label);
  }

  // カードの下の行。確かめている時は「やめる / 送る」、送った後は結果、送れない時は理由を出す。
  sendFooter(th, gate, ctx, source, idle) {
    const s = this.size;
    const { terminal, turn } = ctx;
    const note = (text, color = th.dim) => div().pt(4).text_size(s * 0.85).text_color(color).child(text);
    if (gate.canSend && this.confirm?.terminal === terminal && this.confirm.source === source) {
      return h_flex().pt(4).gap(8).items_center()
        .child(div().flex_1().min_w(0).text_size(s * 0.85).text_color(th.dim).child("この文をペインに送ります"))
        .child(this.smallButton(th, `${source}-cancel`, "やめる", false, (_e, cx) => { this.confirm = null; cx.notify(); }))
        .child(this.smallButton(th, `${source}-send`, "送る", true, (_e, cx) => this.send(cx, terminal, turn, this.confirm.text)));
    }
    if (gate.sent) return note(gate.sent.error ? `送れませんでした: ${gate.sent.error}` : `送りました: ${gate.sent.text}`, gate.sent.error ? th.ansi1 : th.dim);
    if (gate.why) return note(gate.why);
    return note(idle);
  }

  decisions(th, panel, ctx) {
    const s = this.size;
    const { terminal, turn } = ctx;
    const gate = this.sendGate(ctx, "選択肢");
    const card = v_flex().gap(s * 0.35).p(10).rounded(8).border(1).border_color(th.border).bg(th.hover)
      .children(panel.options.map((one, i) => {
        const picked = this.confirm?.terminal === terminal && this.confirm.source === "option" && this.confirm.text === one.text;
        return h_flex().id(`option-${i}`).items_start().gap(s * 0.5).px(6).py(4).rounded(6).text_size(s)
          .when(gate.canSend, (el) => el.cursor_pointer().hover((st) => st.bg(th.background))
            .on_click((_e, cx) => { this.confirm = { terminal, turn, text: one.text, source: "option" }; cx.notify(); }))
          .when(picked, (el) => el.bg(th.background))
          .child(div().flex_none().min_w(s * 1.1).font_bold().text_color(one.isRecommended ? th.ansi3 : th.accent).child(one.isRecommended ? "★" : `${i + 1}`))
          .child(div().flex_1().min_w(0).text_color(th.foreground).child(one.text));
      }))
      .child(this.sendFooter(th, gate, ctx, "option", "選ぶと、ペインに送る前に確かめます"));
    return [this.heading(th, "決めること"), card];
  }

  // 閉じた提案はターミナルごとに文で覚え、次の要約に同じ文が出ても出さない。
  dismissed(terminal) {
    try { return new Set(JSON.parse(localStorage.getItem(`dismissed:${terminal}`) ?? "[]")); } catch { return new Set(); }
  }

  dismiss(cx, terminal, text) {
    const list = [...this.dismissed(terminal), text].slice(-50);
    localStorage.setItem(`dismissed:${terminal}`, JSON.stringify(list));
    if (this.confirm?.text === text) this.confirm = null;
    cx.notify();
  }

  // 次の一手（Orca の Suggestions にならう）。エージェントが止まった後に、次に頼むとよいことを
  // 理由と一緒に出す。押すと確かめてから「送る」でペインに送り、「閉じる」で以後出さない。
  suggestions(th, items, ctx, marks) {
    const s = this.size;
    const { terminal, turn } = ctx;
    const gate = this.sendGate(ctx, "提案");
    const card = v_flex().gap(s * 0.35).p(10).rounded(8).border(1).border_color(th.border)
      .children(items.map((one, i) => {
        const picked = this.confirm?.terminal === terminal && this.confirm.source === "next" && this.confirm.text === one.text;
        const change = marks[`next:${one.text}`];
        return h_flex().id(`next-${i}`).items_start().gap(s * 0.5).px(6).py(4).rounded(6).text_size(s)
          .when(gate.canSend, (el) => el.cursor_pointer().hover((st) => st.bg(th.hover))
            .on_click((_e, cx) => { this.confirm = { terminal, turn, text: one.text, source: "next" }; cx.notify(); }))
          .when(picked, (el) => el.bg(th.hover))
          .child(div().flex_none().min_w(s * 1.1).text_color(th.accent).child("→"))
          .child(v_flex().flex_1().min_w(0)
            .child(div().text_color(th.foreground).child(one.text))
            .when(Boolean(one.reason), (el) => el.child(div().text_size(s * 0.85).text_color(th.dim).child(one.reason))))
          .when(Boolean(change), (el) => el.child(this.badge(th, change)))
          .child(div().id(`next-dismiss-${i}`).flex_none().px(4).rounded(4).cursor_pointer().text_size(s * 0.85)
            .text_color(th.dim).hover((st) => st.bg(th.hover).text_color(th.foreground)).tooltip("この提案を閉じる")
            .on_click((_e, cx) => { cx.stop_propagation(); this.dismiss(cx, terminal, one.text); }).child("×"));
      }))
      .child(this.sendFooter(th, gate, ctx, "next", "選ぶと、ペインに送る前に確かめます"));
    return [this.heading(th, "次の一手", `${items.length} 件`), card];
  }

  links(th, links, marks) {
    const s = this.size;
    return [this.heading(th, "リンク"), h_flex().flex_wrap().gap(6).children(links.map((link, i) => {
      const change = marks[`link:${link.url}`];
      return h_flex().id(`link-${i}`).max_w_full().gap(6).px(8).py(3).rounded(12).border(1).border_color(th.border)
        .cursor_pointer().hover((st) => st.bg(th.hover)).tooltip(link.url).on_click(() => this.openLink(link.url))
        .text_size(s * 0.85)
        .child(div().min_w(0).truncate().text_color(th.accent).child(link.label))
        .when(Boolean(link.state), (el) => el.child(div().flex_none().text_color(/失敗|closed/.test(link.state) ? th.ansi1 : th.dim).child(link.state)))
        .when(Boolean(change), (el) => el.child(this.badge(th, change)));
    }))];
  }

  subagentRows(th, rows) {
    const s = this.size;
    const working = rows.filter((row) => this.subagentStatus(row) === "working").length;
    return [this.heading(th, "サブエージェント", working ? `${working} 件が作業中` : `${rows.length} 件`),
      ...rows.map((row, i) => {
        const status = this.subagentStatus(row);
        const name = row.kind === "record" ? (row.r.title || row.r.app || row.id)
          : row.kind === "proc" ? row.p.label
          : (row.k.name || row.k.template || row.k.agent || row.k.program?.name || row.k.address);
        const detail = row.kind === "record" ? row.r.msg
          : row.kind === "proc" ? [row.p.model, `${procAge(Date.now() - row.p.started)} 前から`].filter(Boolean).join(" · ")
          : null;
        const word = status === "ended" ? "終了" : STATUS_WORD[status] ?? status;
        const open = row.kind === "terminal" && status !== "ended";
        // 自分のペインを持つ子はそこへ移り、持たない子は覗く（agent-tree と同じ）。
        const own = open && this.listed?.has(row.k.address);
        return h_flex().id(`sub-${i}`).items_center().gap(8).pl(row.depth * s * 1.2 + 2).pr(4).py(3).rounded(6).text_size(s * 0.95)
          .when(open, (el) => el.cursor_pointer().hover((st) => st.bg(th.hover)).tooltip(own ? "ペインへ移る" : "ペインを覗く")
            .on_click(() => run(own ? "pane.focus" : "terminal.peek", { terminal: row.k.address })))
          .when(row.kind === "proc", (el) => el.tooltip(row.p.args))
          .child(this.dot(th, status === "ended" ? "idle" : status))
          .child(v_flex().flex_1().min_w(0)
            .child(div().truncate().text_color(status === "ended" ? th.dim : th.foreground).child(name))
            .when(Boolean(detail), (el) => el.child(div().truncate().text_size(s * 0.8).text_color(th.dim).child(detail))))
          .child(div().flex_none().text_size(s * 0.8).text_color(status === "blocked" ? th.blocked ?? th.ansi3 : th.dim).child(word));
      })];
  }

  // 作業の流れは状態ごとにまとめる。まとまりの見出しを押すと開け閉めでき、長いまとまりは
  // 先頭だけ出して「ほか N 件」で残りを開く。開け閉めはターミナルごとに覚える。
  // 畳んだまとまりの中の変化も見落とさないよう、見出しに変化の件数を出す。
  flowRows(th, flow, terminal, marks) {
    const s = this.size;
    const rows = [];
    const stepRow = (step, number, depth) => {
      const mark = STEP_MARK[step.state] ?? STEP_MARK.pending;
      const change = marks[`step:${step.text}`];
      rows.push(h_flex().items_start().gap(s * 0.4).pl(depth * s * 1.6 + s * 0.4).text_size(s)
        .child(div().flex_none().min_w(s * 1.4).text_color(th.dim).child(`${number}.`))
        .child(div().flex_none().child(mark))
        .child(div().flex_1().min_w(0).text_color(step.state === "pending" ? th.dim : th.foreground)
          .when(step.state === "active", (el) => el.font_bold()).child(step.text))
        .when(Boolean(change), (el) => el.child(this.badge(th, change))));
      (step.children ?? []).forEach((kid, i) => stepRow(kid, i + 1, depth + 1));
    };
    const changedIn = (steps) => steps.reduce((n, step) => n + (marks[`step:${step.text}`] ? 1 : 0) + changedIn(step.children ?? []), 0);
    for (const group of groupSteps(flow.steps)) {
      const key = `${terminal}:${group.state}`;
      const open = this.flowOpen[key] ?? !group.collapsed;
      const more = this.flowMore[key] ?? false;
      const color = { blocked: th.blocked ?? th.ansi3, active: th.working ?? th.accent }[group.state] ?? th.dim;
      const changed = changedIn(group.items.map((x) => x.step));
      rows.push(h_flex().id(`flow-${group.state}`).pt(s * 0.3).gap(6).items_center().cursor_pointer()
        .hover((st) => st.opacity(0.8)).tooltip(open ? "畳む" : "開く")
        .on_click((_e, cx) => { this.flowOpen[key] = !open; cx.notify(); })
        .child(div().flex_none().min_w(s * 0.9).text_size(s * 0.8).text_color(th.dim).child(open ? "▾" : "▸"))
        .child(div().text_size(s * 0.9).font_semibold().text_color(color).child(group.label))
        .child(div().text_size(s * 0.85).text_color(th.dim).child(`${group.items.length} 件`))
        .when(changed > 0, (el) => el.child(div().text_size(s * 0.8).text_color(th.accent).child(`変化 ${changed}`))));
      if (!open) continue;
      const shown = more ? group.items : group.items.slice(0, group.limit);
      shown.forEach(({ index, step }) => stepRow(step, index + 1, 0));
      const rest = group.items.length - shown.length;
      if (rest > 0) {
        rows.push(div().id(`flow-more-${group.state}`).pl(s * 1.8).text_size(s * 0.85).text_color(th.accent)
          .cursor_pointer().hover((st) => st.opacity(0.8))
          .on_click((_e, cx) => { this.flowMore[key] = true; cx.notify(); })
          .child(`ほか ${rest} 件を見る`));
      }
    }
    return [this.heading(th, "作業の流れ", flow.total ? `${flow.done}/${flow.total}` : ""), ...rows];
  }

  body(th, target) {
    const s = this.size;
    const out = [];
    const view = this.view?.terminal === target?.address ? this.view : null;
    if (view?.notice) {
      const isError = view.notice.kind === "error";
      out.push(div().pl(8).border_l(2).border_color(isError ? th.ansi1 : th.border).text_size(s * 0.9)
        .text_color(isError ? th.ansi1 : th.dim).child(view.notice.text));
    }
    const all = terminals();
    const term = target ? all.find((x) => x.address === target.address) : null;
    const subs = term ? this.subagents(term, all) : [];
    const summary = view?.summary;
    if (!summary) {
      if (!view?.notice) out.push(div().text_size(s).text_color(th.dim).child(target ? "要約を待っています" : "Pane を選んでください"));
      if (subs.length) out.push(...this.subagentRows(th, subs));
      return out;
    }
    const panel = summary.panel;
    const marks = changes(this.seenBefore(target.address, summary), summary);
    out.push(h_flex().items_start().gap(8)
      .child(div().flex_1().min_w(0).text_size(s * 1.35).font_bold().text_color(th.accent).child(panel.goal ?? "（目的は読み取れなかった）"))
      .when(Boolean(panel.goal && marks[`goal:${panel.goal}`]), (el) => el.child(this.badge(th, marks[`goal:${panel.goal}`]))));
    if (panel.options?.length) {
      out.push(...this.decisions(th, panel, { terminal: target.address, turn: target.turn, status: target.status, fresh: summary.turn === target.turn }));
    }
    if (panel.now) out.push(this.heading(th, "いま"), this.bullet(th, panel.now, { change: marks[`now:${panel.now}`] }));
    // 待ちは手を止めた時の話なので、エージェントが作業に戻ったら出さない。
    if (panel.wait && target.status !== "working") {
      out.push(this.heading(th, "待っているもの"),
        this.bullet(th, panel.wait.kind ? `${panel.wait.kind}: ${panel.wait.text}` : panel.wait.text,
          { mark: "…", markColor: th.dim, change: marks[`wait:${panel.wait.kind ?? ""}|${panel.wait.text}`] }));
    }
    // 次の一手は止まった後の話なので、作業中は出さない。閉じたものは除く。
    const dismissed = this.dismissed(target.address);
    const next = (panel.next ?? []).filter((one) => !dismissed.has(one.text));
    if (next.length && target.status !== "working") {
      out.push(...this.suggestions(th, next, { terminal: target.address, turn: target.turn, status: target.status, fresh: summary.turn === target.turn }, marks));
    }
    if (summary.links?.length) out.push(...this.links(th, summary.links, marks));
    if (subs.length) out.push(...this.subagentRows(th, subs));
    if (summary.flow?.steps?.length) out.push(...this.flowRows(th, summary.flow, target.address, marks));
    if (panel.approach?.length) out.push(this.heading(th, "方針"), ...panel.approach.map((one) => this.bullet(th, one, { change: marks[`approach:${one}`] })));
    if (panel.decisions?.length) {
      out.push(this.heading(th, "判断"), ...panel.decisions.map((one) => one.by === "AI"
        ? this.bullet(th, one.text, { mark: "AI", markColor: th.ansi3, bold: true, change: marks[`decision:${one.text}`] })
        : this.bullet(th, one.text, { change: marks[`decision:${one.text}`] })));
      if (panel.decisions.some((one) => one.by === "AI")) {
        out.push(div().pl(8).border_l(2).border_color(th.border).text_size(s * 0.85).text_color(th.dim).child("AI の印は、頼まれずに AI が決めたこと"));
      }
    }
    if (Object.keys(marks).length) {
      out.push(div().pl(8).border_l(2).border_color(th.border).text_size(s * 0.85).text_color(th.dim)
        .child("新・更新の印は、この Pane で前に見た要約からの変化"));
    }
    out.push(div().h(1).my(4).bg(th.border), div().text_size(s * 0.8).text_color(th.dim).child(summary.footer ?? ""));
    return out;
  }

  render() {
    const th = theme();
    const busy = this.current && this.running[this.current];
    const target = this.current ? this.target() : null;
    const shownTarget = target?.address === this.current ? target : null;
    this.listed = new Map(agents().map((a) => [a.address, a.status]));
    const button = (id, label, tip, onClick) => div().id(id).flex_none().px(6).py(2).rounded(4).cursor_pointer()
      .text_color(th.dim).hover((s) => s.bg(th.hover).text_color(th.foreground)).tooltip(tip).on_click(onClick).child(label);
    // エージェント自身が書いた記録（Agent Board のタスク、経過、事実）は agent-tree の詳細で見る。ここでは複製しない。
    const recorded = shownTarget && this.listed.has(shownTarget.address);
    const head = h_flex().flex_none().h(32).px(10).gap(6).items_center().border_b(1).border_color(th.border).text_size(12)
      .child(div().flex_none().font_semibold().text_color(th.foreground).child("Summary"))
      .child(div().flex_1().min_w(0).truncate().text_color(th.dim).child(this.title ?? "Pane を選んでください"))
      .when(Boolean(this.error || busy), (el) => el.child(div().flex_none().text_size(11)
        .text_color(this.error ? th.ansi1 : th.accent).child(this.error ? `失敗: ${this.error}` : "要約中…")))
      .when(Boolean(recorded), (el) => el.child(button("summary-detail", "記録", "エージェントの記録（Agent Board）を開く",
        () => openOverlay({ mod: "agent-tree", kind: "dialog", width: 440, height: 640, props: { detail: shownTarget.address } }))))
      .child(button("summary-smaller", "A−", "文字を小さくする", (_e, cx) => this.resize(cx, -1)))
      .child(button("summary-larger", "A+", "文字を大きくする", (_e, cx) => this.resize(cx, 1)))
      .child(button("summary-refresh", "↻", "いまの Pane を要約し直す", (_e, cx) => {
        const t = this.target();
        if (t) { this.current = t.address; this.title = t.title; this.summarize(cx, t, true); }
      }));
    const root = v_flex().size_full().bg(th.background)
      .on_size_change((size, cx) => { if (Math.abs(size.width - this.width) > 1) { this.width = size.width; cx.notify(); } })
      .child(head);
    if (shownTarget) {
      const all = terminals();
      const term = all.find((x) => x.address === shownTarget.address);
      const view = this.view?.terminal === shownTarget.address ? this.view : null;
      const workingSubagents = term ? this.subagents(term, all).filter((row) => this.subagentStatus(row) === "working").length : 0;
      const flow = view?.summary?.flow;
      root.child(this.statusStrip(th, statusLine({
        status: shownTarget.status,
        turn: shownTarget.turn,
        summary: view?.summary ? { turn: view.summary.turn, panel: view.summary.panel } : null,
        progress: flow?.total ? { done: flow.done, total: flow.total } : null,
        workingSubagents,
      })));
    }
    return root.child(v_flex().id("summary-body").flex_1().min_h(0).overflow_y_scroll().px(14).py(12).gap(this.size * 0.45)
      .children(this.body(th, shownTarget)));
  }
}
