// node --test render/panel.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { EMPTY, parse, previousLines, spendText, stepsList, toMarkdown } from "./panel.mjs";

const REPLY = [
  "GOAL: アップロードに再試行を足す",
  "APPROACH: HTTP 呼び出しを包む",
  "DECISION: ユーザー | 最大 3 回まで再試行する",
  "DECISION: AI | 待ち時間は 200ms から倍にする",
  "NOW: ユーザーの返事を待っている",
  "OPTION: 回数を設定で変えられるようにする | 推奨",
  "OPTION: 3 回で固定する",
  "STEP: 再現する | 済",
  "STEP: 再試行を実装する | 今",
  "STEP: PR を出す | 未",
].join("\n");

test("行形式の返事を項目ごとに読み取る", () => {
  const got = parse(REPLY);
  assert.equal(got.goal, "アップロードに再試行を足す");
  assert.deepEqual(got.decisions, [
    { by: "User", text: "最大 3 回まで再試行する" },
    { by: "AI", text: "待ち時間は 200ms から倍にする" },
  ]);
  assert.deepEqual(got.options, [
    { text: "回数を設定で変えられるようにする", isRecommended: true },
    { text: "3 回で固定する", isRecommended: false },
  ]);
  assert.deepEqual(got.steps.map((s) => s.state), ["done", "active", "pending"]);
});

test("誰が決めたか分からない判断は AI の判断として印を付ける", () => {
  assert.equal(parse("NOW: 作業中\nDECISION: 不明 | 名前は foo にする").decisions[0].by, "AI");
});

test("質問して止まっていないと要約役が答えた時は、選択肢を出さない", () => {
  assert.deepEqual(parse("NOW: 完了を報告済み\nASKED: いいえ\nOPTION: 全文を照合する | 推奨").options, []);
  assert.equal(parse("NOW: 返事待ち\nASKED: はい\nOPTION: 全文を照合する | 推奨").options.length, 1);
});

test("箇条書きの記号が付いた行も読む", () => {
  assert.equal(parse("- GOAL: 目的\n* NOW: いま").now, "いま");
});

test("形式が守られていない返事は null にして、失敗として扱えるようにする", () => {
  assert.equal(parse("# 要約\n\n## やったこと\n- いろいろ"), null);
});

test("GOAL が抜けた時は前回の目的を引き継ぎ、ほかの項目は引き継がない", () => {
  const before = { ...EMPTY, goal: "前の目的", options: [{ text: "古い選択肢", isRecommended: false }] };
  const got = parse("GOAL: なし\nNOW: テストを書いている", before);
  assert.equal(got.goal, "前の目的");
  assert.deepEqual(got.options, []);
});

test("行数の上限を超えた分は捨て、STEP が1行だけなら流れにしない", () => {
  const many = Array.from({ length: 9 }, (_, i) => `DECISION: AI | 判断${i}`).join("\n");
  const got = parse(`NOW: いま\n${many}\nSTEP: 1つだけ | 今`);
  assert.equal(got.decisions.length, 6);
  assert.deepEqual(got.steps, []);
});

test("前回のパネルからは目的・方針・判断だけを渡し、読み直しても同じ中身になる", () => {
  const panel = parse(REPLY);
  const lines = previousLines(panel);
  assert.doesNotMatch(lines, /^(NOW|OPTION|STEP):/m);
  const again = parse(`${lines}\nNOW: いま`);
  assert.equal(again.goal, panel.goal);
  assert.deepEqual(again.approach, panel.approach);
  assert.deepEqual(again.decisions, panel.decisions);
});

test("Markdown は決めることを目的のすぐ下に置き、推奨と AI の判断に印を付ける", () => {
  const md = toMarkdown(parse(REPLY), { footer: "pane · turn 3 · 12:00" });
  assert.ok(md.indexOf("## 決めること") < md.indexOf("## いま"));
  assert.match(md, /- ★ 回数を設定で変えられるようにする/);
  assert.match(md, /- \[AI\] 待ち時間は 200ms から倍にする/);
  assert.match(md, /- 最大 3 回まで再試行する/);
  assert.match(md, /---\npane · turn 3 · 12:00\n$/);
});

test("選択肢も判断も無ければ、その節と凡例を出さない", () => {
  const md = toMarkdown(parse("GOAL: 目的\nNOW: いま"));
  assert.doesNotMatch(md, /決めること|判断|AI/);
});

test("流れは番号付きリストにし、段ごとに状態の印を付ける", () => {
  assert.equal(stepsList(parse(REPLY).steps), ["1. ✅ 再現する", "2. 🏃‍♂️ 再試行を実装する", "3. ⬜ PR を出す"].join("\n"));
});

test("子を持つ段は、その下に子を1段下げて番号を振り直す", () => {
  const got = stepsList([
    { text: "親", state: "active", children: [{ text: "子1", state: "done" }, { text: "子2", state: "blocked" }] },
    { text: "次", state: "pending", children: [] },
  ]);
  assert.equal(got, ["1. 🏃‍♂️ 親", "   1. ✅ 子1", "   2. ⛔ 子2", "2. ⬜ 次"].join("\n"));
});

test("費用は取れた項目だけを出す", () => {
  assert.equal(spendText(null), "");
  assert.equal(spendText({ model: "haiku", input: 12345, output: 400, cost: 0.0123, total: 0.05, count: 4 }),
    "haiku 入力 12.3k 出力 400 $0.0123 累計 $0.0500（4回）");
  assert.equal(spendText({ model: "codex" }), "codex");
});
