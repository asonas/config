// node --test render/panel.test.mjs
import { test } from "node:test";
import assert from "node:assert/strict";
import { EMPTY, changes, groupSteps, mergeLinks, parse, previousLines, spendText, snapshot, statusLine, verifiedLinks } from "./panel.mjs";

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

test("費用は取れた項目だけを出す", () => {
  assert.equal(spendText(null), "");
  assert.equal(spendText({ model: "haiku", input: 12345, output: 400, cost: 0.0123, total: 0.05, count: 4 }),
    "haiku 入力 12.3k 出力 400 $0.0123 累計 $0.0500（4回）");
  assert.equal(spendText({ model: "codex" }), "codex");
});

test("ASKED が「はい」で選択肢がある時だけ、質問して止まっているとみなす", () => {
  assert.equal(parse("NOW: 返事待ち\nASKED: はい\nOPTION: A にする").asked, true);
  // 選択肢が1つも無い質問は、パネルからは答えられないので「選択肢 0 件」と出さない。
  assert.equal(parse("NOW: 返事待ち\nASKED: はい").asked, false);
  assert.equal(parse("NOW: 返事待ち\nOPTION: A にする").asked, false);
});

test("WAIT は種類と中身に分け、種類が無ければ中身だけにする", () => {
  assert.deepEqual(parse("NOW: 待ち\nWAIT: CI | PR #12 のテスト").wait, { kind: "CI", text: "PR #12 のテスト" });
  assert.deepEqual(parse("NOW: 待ち\nWAIT: レビューの返事").wait, { kind: null, text: "レビューの返事" });
  assert.equal(parse("NOW: 作業中").wait, null);
});

test("LINK は URL とラベルを分け、URL の無い行は捨てる", () => {
  const got = parse("NOW: いま\nLINK: PR #12 再試行 | https://github.com/a/b/pull/12\nLINK: URL が無い行");
  assert.deepEqual(got.links, [{ label: "PR #12 再試行", url: "https://github.com/a/b/pull/12" }]);
});

test("要約役が作った URL は、記録に出てこなければパネルに出さない", () => {
  const links = [
    { label: "本物", url: "https://github.com/a/b/pull/12" },
    { label: "作り物", url: "https://github.com/a/b/pull/99" },
    { label: "重複", url: "https://github.com/a/b/pull/12" },
  ];
  assert.deepEqual(verifiedLinks(links, "見て https://github.com/a/b/pull/12 を"), [links[0]]);
});

test("計画のリンクを先に置き、同じ URL は1つにまとめる", () => {
  const got = mergeLinks(
    [{ label: "計画の PR", url: "https://x/1", state: "merged" }],
    [{ label: "要約の PR", url: "https://x/1", state: "open" }, { label: "Issue", url: "https://x/2" }],
  );
  assert.deepEqual(got, [
    { label: "計画の PR", url: "https://x/1", state: "merged" },
    { label: "Issue", url: "https://x/2", state: null },
  ]);
});

const summaryOf = (turn, text) => ({ turn, panel: parse(text) });

test("状態の行は、確認の画面と作業中をターミナルの状態から出す", () => {
  assert.equal(statusLine({ status: "blocked", turn: 3 }).kind, "needs");
  const working = statusLine({ status: "working", turn: 3, progress: { done: 2, total: 5 }, workingSubagents: 2 });
  assert.deepEqual(working, { kind: "working", text: "作業中 · 2/5 · サブエージェント 2 件が作業中" });
});

test("選択肢で止まっている時は「あなた待ち」と件数を出す。ただし前のターンの要約なら出さない", () => {
  const asked = summaryOf(3, "NOW: 返事待ち\nASKED: はい\nOPTION: A\nOPTION: B");
  assert.deepEqual(statusLine({ status: "done", turn: 3, summary: asked }), { kind: "needs", text: "あなた待ち · 選択肢 2 件" });
  assert.equal(statusLine({ status: "done", turn: 4, summary: asked }).kind, "idle");
});

test("親が止まっていてもサブエージェントが作業中なら、作業中として出す", () => {
  assert.equal(statusLine({ status: "idle", turn: 1, workingSubagents: 1 }).kind, "working");
});

test("待っているものがあれば種類と中身を出し、相手がユーザーなら「あなたの番」にする", () => {
  assert.deepEqual(statusLine({ status: "done", turn: 2, summary: summaryOf(2, "NOW: 待ち\nWAIT: CI | PR #12") }),
    { kind: "waiting", text: "待機中 · CI: PR #12" });
  assert.deepEqual(statusLine({ status: "done", turn: 2, summary: summaryOf(2, "NOW: 待ち\nWAIT: ユーザー | 方針の確認") }),
    { kind: "needs", text: "あなたの番 · 方針の確認" });
});

test("作業の流れは止まっている・進行中・これから・済みの順にまとめ、元の番号を残す", () => {
  const steps = [
    { text: "調べる", state: "done" },
    { text: "直す", state: "active", children: [{ text: "テスト", state: "pending" }] },
    { text: "出す", state: "pending" },
    { text: "承認", state: "blocked" },
    { text: "謎", state: "unknown" },
  ];
  const groups = groupSteps(steps);
  assert.deepEqual(groups.map((g) => [g.state, g.items.map((x) => x.index)]),
    [["blocked", [3]], ["active", [1]], ["pending", [2, 4]], ["done", [0]]]);
  assert.equal(groups[1].items[0].step.children.length, 1);
  assert.deepEqual(groups.map((g) => g.collapsed), [false, false, false, true]);
});

test("段の無い状態のまとまりは出さない", () => {
  assert.deepEqual(groupSteps([{ text: "a", state: "done" }]).map((g) => g.state), ["done"]);
  assert.deepEqual(groupSteps([]), []);
});

const viewOf = ({ now, steps = [], links = [], decisions = [] }) =>
  ({ panel: { ...EMPTY, goal: "G", now, decisions }, flow: { steps }, links });

test("前に見た要約に無い項目は new、段の状態やリンクの状態が変わった項目は changed にする", () => {
  const before = snapshot(viewOf({
    now: "調べている",
    steps: [{ text: "調べる", state: "active" }, { text: "直す", state: "pending" }],
    links: [{ url: "https://example.com/pr/1", state: "open" }],
  }));
  const marks = changes(before, viewOf({
    now: "直している",
    steps: [{ text: "調べる", state: "done" }, { text: "直す", state: "pending", children: [{ text: "テスト", state: "pending" }] }],
    links: [{ url: "https://example.com/pr/1", state: "merged" }],
    decisions: [{ text: "A にする", by: "ユーザー" }],
  }));
  assert.deepEqual(marks, {
    "now:直している": "new",
    "decision:A にする": "new",
    "link:https://example.com/pr/1": "changed",
    "step:調べる": "changed",
    "step:テスト": "new",
  });
});

test("前に見た要約が無ければ印を付けない", () => {
  assert.deepEqual(changes(null, viewOf({ now: "x", steps: [{ text: "a", state: "done" }] })), {});
});

test("STEP の状態が先頭に書かれていても読む", () => {
  const panel = parse("NOW: x\nSTEP: 済 | 調べる\nSTEP: 今 | 直す\nSTEP: 出す | 未");
  assert.deepEqual(panel.steps, [
    { text: "調べる", state: "done" },
    { text: "直す", state: "active" },
    { text: "出す", state: "pending" },
  ]);
});

test("NEXT は頼み方と理由に分け、最大 3 件にする", () => {
  const panel = parse([
    "NOW: 終えた",
    "ASKED: いいえ",
    "NEXT: 実機で確かめてください | クリックは未確認",
    "NEXT: 使っていないファイルを消してください",
    "NEXT: c | x",
    "NEXT: d | x",
  ].join("\n"));
  assert.deepEqual(panel.next.slice(0, 2), [
    { text: "実機で確かめてください", reason: "クリックは未確認" },
    { text: "使っていないファイルを消してください", reason: null },
  ]);
  assert.equal(panel.next.length, 3);
});

test("選択肢で止まっている時は NEXT を捨てる（答える場面と重ねない）", () => {
  const panel = parse("NOW: 返事待ち\nASKED: はい\nOPTION: A\nNEXT: 別のことをしてください | 理由");
  assert.deepEqual(panel.next, []);
});
