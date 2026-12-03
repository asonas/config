// 右パネルの Summary。アクティブな Pane を見張り、切り替えたときとエージェントのターンが
// 終わったときに summarize.sh（要約役は haiku）を走らせ、書き出された current.md をここで描く。
// 出るのは目的、決めること、いま、方針、判断、作業の流れ。組み立ては render/panel.mjs。
// 文字の大きさを列ごとに変えられるよう、ターミナルではなく Mod 自身が Markdown を描く。

import { View, div, image } from "gpui-kit";
import { h_flex, v_flex } from "gpui-base";
import { exec, theme, focused, terminals, panes, home, checking, readTextFile, watchFolder, layout } from "herdr";

const APP = ".config/herdr-app";
const MIN_SIZE = 11, MAX_SIZE = 24, DEFAULT_SIZE = 15;
const PELE_FONT_SIZE = 15; // render-mermaid.mjs が pele に渡す文字の大きさ
// render/panel.mjs の STEP_MARK と同じ印。Mod は render/ の Node のモジュールを読み込めないので写しを持つ。
const STEP_MARK = { done: "✅", active: "🏃‍♂️", blocked: "⛔", pending: "⬜" };
const STEP_RE = new RegExp(`^(${Object.values(STEP_MARK).join("|")})\\s+(.*)`, "u");

export default class Summary extends View {
  init(_props, cx) {
    this.closed = false;
    this.current = null;   // 表示中の要約の terminal
    this.done = {};        // terminal -> 要約済みの turn
    this.running = {};     // terminal -> 実行中
    this.error = null;
    this.markdown = "";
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
    // エージェントが Agent Board のタスクを進めたら、haiku を呼ばずに進捗の図だけ描き直す。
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
    this.markdown = (await readTextFile(`${this.dir}/current.md`)) ?? "";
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
    if (switched) { this.current = t.address; this.title = t.title; cx.notify(); }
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

  // ---- Markdown ----

  // 強調やコードの記号を外して文字だけにする。行内で色を変えると和文の折り返しが崩れるため。
  plain(s) {
    return s.replace(/\*\*(.+?)\*\*/g, "$1").replace(/`([^`]+)`/g, "$1").replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
  }

  picture(alt, path, key) {
    const m = alt.match(/\|(\d+)x(\d+)$/);
    const prefix = `${this.user}/${APP}/`;
    if (!m || !path.startsWith(prefix)) return null;
    // pele は PELE_FONT_SIZE で描いているので、本文と同じ文字の大きさになるよう縮める。
    const scale = this.size / PELE_FONT_SIZE;
    let w = Number(m[1]) * scale, h = Number(m[2]) * scale;
    const room = this.width - 28;
    if (w > room) { h = h * room / w; w = room; }
    return image(path.slice(prefix.length)).id(key).w(w).h(h).flex_none().rounded(6);
  }

  blocks(th) {
    const s = this.size;
    const out = [];
    const lines = this.markdown.split("\n");
    let para = [];
    const flush = () => {
      if (para.length) out.push(div().text_size(s).text_color(th.foreground).child(this.plain(para.join(" "))));
      para = [];
    };
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      const key = `md-${i}`;
      let m;
      if (/^```/.test(line)) {
        flush();
        const code = [];
        for (i++; i < lines.length && !/^```/.test(lines[i]); i++) code.push(lines[i]);
        out.push(div().p(8).rounded(6).bg(th.hover).text_size(s * 0.85).text_color(th.dim).child(code.join("\n")));
      } else if ((m = line.match(/^(#{1,3})\s+(.*)/))) {
        flush();
        const level = m[1].length;
        const size = level === 1 ? s * 1.35 : level === 2 ? s * 1.1 : s;
        out.push(div().pt(level === 1 ? 0 : s * 0.6).pb(2).text_size(size).font_bold()
          .text_color(level === 1 ? th.accent : th.foreground)
          .when(level === 2, (el) => el.border_b(1).border_color(th.border))
          .child(this.plain(m[2])));
      } else if ((m = line.match(/^(\s*)([-*]|\d+\.)\s+(.*)/))) {
        flush();
        const indent = Math.floor(m[1].length / 3) * s * 1.6;
        // 作業の流れの段は、番号の後に状態の印を並べ、まだの段は文字を薄くする（render/panel.mjs の STEP_MARK）。
        const step = /\d/.test(m[2]) && m[3].match(STEP_RE);
        if (step) {
          out.push(h_flex().items_start().gap(s * 0.4).pl(indent).text_size(s)
            .child(div().flex_none().min_w(s * 1.4).text_color(th.dim).child(m[2]))
            .child(div().flex_none().child(step[1]))
            .child(div().flex_1().min_w(0).text_color(step[1] === STEP_MARK.pending ? th.dim : th.foreground)
              .when(step[1] === STEP_MARK.active, (el) => el.font_bold()).child(this.plain(step[2]))));
          continue;
        }
        // 「★ 」は推奨の選択肢、「[AI] 」は頼まれずに AI が決めた判断（render/panel.mjs が付ける）。
        const flag = m[3].match(/^(★|\[AI\])\s+(.*)/);
        const mark = flag ? flag[1].replace(/[\[\]]/g, "") : /\d/.test(m[2]) ? m[2] : "•";
        out.push(h_flex().items_start().gap(s * 0.5).pl(indent).text_size(s)
          .child(div().flex_none().min_w(s * 1.1).text_color(flag ? th.ansi3 : th.accent).when(Boolean(flag), (el) => el.font_bold()).child(mark))
          .child(div().flex_1().min_w(0).text_color(th.foreground).child(this.plain(flag ? flag[2] : m[3]))));
      } else if ((m = line.match(/^!\[([^\]]*)\]\(([^)]+)\)/))) {
        flush();
        const pic = this.picture(m[1], m[2], key);
        if (pic) out.push(pic);
      } else if ((m = line.match(/^>\s?(.*)/))) {
        flush();
        out.push(div().pl(8).border_l(2).border_color(th.border).text_size(s * 0.9).text_color(th.dim).child(this.plain(m[1])));
      } else if (/^-{3,}\s*$/.test(line)) {
        flush();
        out.push(div().h(1).my(4).bg(th.border));
      } else if (line.trim() === "") {
        flush();
      } else if (/^-{3,}\s*$/.test(lines[i - 1] ?? "")) {
        // 末尾の「Pane · turn · 時刻」の行は小さく出す。
        flush();
        out.push(div().text_size(s * 0.8).text_color(th.dim).child(line));
      } else {
        para.push(line.trim());
      }
    }
    flush();
    return out;
  }

  render() {
    const th = theme();
    const busy = this.current && this.running[this.current];
    const state = this.error ? `失敗: ${this.error}` : busy ? "要約中…" : "haiku";
    const button = (id, label, tip, onClick) => div().id(id).flex_none().px(6).py(2).rounded(4).cursor_pointer()
      .text_color(th.dim).hover((s) => s.bg(th.hover).text_color(th.foreground)).tooltip(tip).on_click(onClick).child(label);
    const head = h_flex().flex_none().h(32).px(10).gap(6).items_center().border_b(1).border_color(th.border).text_size(12)
      .child(div().flex_none().font_semibold().text_color(th.foreground).child("Summary"))
      .child(div().flex_1().min_w(0).truncate().text_color(th.dim).child(this.title ?? "Pane を選んでください"))
      .child(div().flex_none().text_size(11).text_color(this.error ? th.ansi1 : busy ? th.accent : th.dim).child(state))
      .child(button("summary-smaller", "A−", "文字を小さくする", (_e, cx) => this.resize(cx, -1)))
      .child(button("summary-larger", "A+", "文字を大きくする", (_e, cx) => this.resize(cx, 1)))
      .child(button("summary-refresh", "↻", "いまの Pane を要約し直す", (_e, cx) => {
        const t = this.target();
        if (t) { this.current = t.address; this.title = t.title; this.summarize(cx, t, true); }
      }));
    const body = v_flex().id("summary-body").flex_1().min_h(0).overflow_y_scroll().px(14).py(12).gap(this.size * 0.45)
      .children(this.blocks(th));
    return v_flex().size_full().bg(th.background)
      .on_size_change((size, cx) => { if (Math.abs(size.width - this.width) > 1) { this.width = size.width; cx.notify(); } })
      .child(head)
      .child(body);
  }
}
