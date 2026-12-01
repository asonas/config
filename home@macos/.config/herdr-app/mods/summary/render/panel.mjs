// 要約の中身（パネル）を扱う。要約役のモデルには決まった行形式で書かせ、ここで読み取って
// Markdown に組み立てる。自由な Markdown を書かせると、節の抜けや図の崩れに気付けないため。
// 要約役が何のモデルでも同じ行形式を返せば読めるよう、モデル固有の出力には頼らない。

export const EMPTY = { goal: null, approach: [], decisions: [], now: null, options: [], steps: [] };

export const STYLE = {
  done: "fill:#1e2a22,stroke:#9ece6a,color:#c0caf5",
  active: "fill:#2d2640,stroke:#bb9af7,stroke-width:3px,color:#c0caf5",
  blocked: "fill:#3a2030,stroke:#f7768e,stroke-width:2px,color:#c0caf5",
  pending: "fill:#1a1b26,stroke:#3b4261,color:#565f89",
};

// main.js は、この印で始まる箇条書きを色付きの印として描く。
export const AI_MARK = "[AI]";
export const RECOMMENDED_MARK = "★";

const STEP_STATE = { 済: "done", 今: "active", 未: "pending" };
const EMPTY_VALUES = new Set(["", "なし", "none", "-"]);

const values = (text, key) =>
  text
    .split("\n")
    .map((line) => line.trim().replace(/^[-*]\s+/, ""))
    .filter((line) => line.startsWith(`${key}:`))
    .map((line) => line.slice(key.length + 1).trim())
    .filter((value) => !EMPTY_VALUES.has(value.toLowerCase()));

// 要約役の返事を読む。GOAL も NOW も無い返事は形式が守られていないので null を返す。
// GOAL だけが抜けた時は前回の目的を引き継ぐ。ほかの項目は毎回書き直させる。
export function parse(text, before = EMPTY) {
  const goal = values(text, "GOAL")[0] ?? null;
  const now = values(text, "NOW")[0] ?? null;
  if (!goal && !now) return null;
  const decisions = values(text, "DECISION")
    .map((value) => {
      const [by, ...rest] = value.split("|");
      return { by: /^(ユーザー|user)$/i.test(by.trim()) ? "User" : "AI", text: rest.join("|").trim() };
    })
    .filter((one) => one.text !== "")
    .slice(0, 6);
  // ASKED は、エージェントが質問して止まっているかを要約役に先に答えさせる行。「いいえ」なら選択肢を捨てる。
  // これが無いと、要約役は完了報告の注意書きを選択肢に作り変えることがある（実際に起きた）。
  const isAsked = !/^(いいえ|no)/i.test(values(text, "ASKED")[0] ?? "");
  const options = (isAsked ? values(text, "OPTION") : [])
    .map((value) => {
      const parts = value.split("|").map((part) => part.trim());
      const isRecommended = parts.length > 1 && /^(推奨|recommended)$/i.test(parts.at(-1));
      return { text: (isRecommended ? parts.slice(0, -1) : parts).join(" | "), isRecommended };
    })
    .filter((one) => one.text !== "")
    .slice(0, 4);
  const steps = values(text, "STEP")
    .map((value) => {
      const parts = value.split("|").map((part) => part.trim());
      const state = STEP_STATE[parts.at(-1)];
      return { text: (state ? parts.slice(0, -1) : parts).join(" | "), state: state ?? "pending" };
    })
    .filter((one) => one.text !== "")
    .slice(0, 8);
  return {
    goal: goal ?? before.goal ?? null,
    approach: values(text, "APPROACH").slice(0, 4),
    decisions,
    now,
    options,
    steps: steps.length >= 2 ? steps : [],
  };
}

// 前回のパネルを、要約役に渡す行形式に戻す。渡すのは目的・方針・判断だけにする。
// いま・決めること・流れは記録の末尾から毎回読み取れる。前回の分を渡すと、
// 一度書いた誤った選択肢を要約役が次の回にも書き続ける（実際に起きた）。
export function previousLines(panel) {
  return [
    `GOAL: ${panel.goal ?? "なし"}`,
    ...panel.approach.map((one) => `APPROACH: ${one}`),
    ...panel.decisions.map((one) => `DECISION: ${one.by === "User" ? "ユーザー" : "AI"} | ${one.text}`),
  ].join("\n");
}

export function stepsDiagram(steps) {
  const lines = ["flowchart TD"];
  steps.forEach((step, i) => lines.push(`  n${i}["${step.text.replace(/"/g, "”")}"]:::${step.state}`));
  lines.push(`  ${steps.map((_, i) => `n${i}`).join(" --> ")}`);
  for (const [name, style] of Object.entries(STYLE)) lines.push(`  classDef ${name} ${style}`);
  return lines.join("\n");
}

const kilo = (count) => (count >= 1000 ? `${(count / 1000).toFixed(1)}k` : String(count));

// 費用は取れた時だけ出す。要約役によっては取れない。
export function spendText(spend) {
  if (!spend) return "";
  const parts = [];
  if (spend.model) parts.push(spend.model);
  if (spend.input != null) parts.push(`入力 ${kilo(spend.input)}`);
  if (spend.output != null) parts.push(`出力 ${kilo(spend.output)}`);
  if (spend.cost != null) parts.push(`$${spend.cost.toFixed(4)}`);
  if (spend.total != null && spend.count > 1) parts.push(`累計 $${spend.total.toFixed(4)}（${spend.count}回）`);
  return parts.join(" ");
}

// 戻ってきた人が最初に知りたい「自分が決めること」を目的のすぐ下に置く。
// flow は「作業の流れ」の節（見出しと mermaid）。呼び出し側が、記録された計画か steps から作る。
export function toMarkdown(panel, { flow = "", footer = "" } = {}) {
  const out = [`# ${panel.goal ?? "（目的は読み取れなかった）"}`];
  const section = (title, items) => {
    if (items.length) out.push("", `## ${title}`, ...items.map((item) => `- ${item}`));
  };
  section("決めること", panel.options.map((one) => (one.isRecommended ? `${RECOMMENDED_MARK} ${one.text}` : one.text)));
  section("いま", panel.now ? [panel.now] : []);
  section("方針", panel.approach);
  section("判断", panel.decisions.map((one) => (one.by === "AI" ? `${AI_MARK} ${one.text}` : one.text)));
  if (panel.decisions.some((one) => one.by === "AI")) out.push("", "> AI の印は、頼まれずに AI が決めたこと");
  if (flow) out.push("", flow.trim());
  if (footer) out.push("", "---", footer);
  return out.join("\n") + "\n";
}
