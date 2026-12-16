// 要約の中身（パネル）を扱う。要約役のモデルには決まった行形式で書かせ、ここで読み取って
// Summary の Mod が描く JSON の材料にする。自由な Markdown を書かせると、節の抜けに気付けないため。
// 要約役が何のモデルでも同じ行形式を返せば読めるよう、モデル固有の出力には頼らない。

export const EMPTY = { goal: null, approach: [], decisions: [], now: null, asked: false, options: [], wait: null, links: [], next: [], steps: [] };

const STEP_STATE = { 済: "done", 今: "active", 未: "pending" };
const EMPTY_VALUES = new Set(["", "なし", "none", "-"]);

const values = (text, key) =>
  text
    .split("\n")
    .map((line) => line.trim().replace(/^[-*]\s+/, ""))
    .filter((line) => line.startsWith(`${key}:`))
    .map((line) => line.slice(key.length + 1).trim())
    .filter((value) => !EMPTY_VALUES.has(value.toLowerCase()));

const split = (value) => value.split("|").map((part) => part.trim());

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
  const asked = values(text, "ASKED")[0] ?? "";
  const options = (/^(いいえ|no)/i.test(asked) ? [] : values(text, "OPTION"))
    .map((value) => {
      const parts = split(value);
      const isRecommended = parts.length > 1 && /^(推奨|recommended)$/i.test(parts.at(-1));
      return { text: (isRecommended ? parts.slice(0, -1) : parts).join(" | "), isRecommended };
    })
    .filter((one) => one.text !== "")
    .slice(0, 4);
  // WAIT は「何を待っているか」。種類と相手を分けて書かせ、見出しの状態の行に使う。
  const waitLine = values(text, "WAIT")[0];
  let wait = null;
  if (waitLine) {
    const [kind, ...rest] = split(waitLine);
    wait = rest.length ? { kind, text: rest.join(" | ") } : { kind: null, text: kind };
  }
  // LINK は記録に出てきた PR や Issue の URL。実在するかは verifiedLinks で記録と突き合わせる。
  const links = values(text, "LINK")
    .map((value) => {
      const parts = split(value);
      const url = parts.find((part) => /^https?:\/\/\S+$/.test(part)) ?? null;
      const label = parts.filter((part) => part !== url).join(" | ") || url;
      return url ? { label, url } : null;
    })
    .filter(Boolean)
    .slice(0, 4);
  // NEXT は、エージェントが止まった後にユーザーが次に頼むとよいこと（Orca の Suggestions にならう）。
  // 質問に答える場面（ASKED）と重ねないよう、選択肢がある時は捨てる。
  const next = (/^(はい|yes)/i.test(asked) && options.length ? [] : values(text, "NEXT"))
    .map((value) => {
      const [first, ...rest] = split(value);
      return { text: first ?? "", reason: rest.join(" | ") || null };
    })
    .filter((one) => one.text !== "")
    .slice(0, 3);
  const steps = values(text, "STEP")
    .map((value) => {
      // 状態は末尾に書かせているが、要約役は「済 | 段」と先頭に書くこともある（実際に起きた）。
      const parts = split(value);
      if (STEP_STATE[parts.at(-1)]) return { text: parts.slice(0, -1).join(" | "), state: STEP_STATE[parts.at(-1)] };
      if (parts.length > 1 && STEP_STATE[parts[0]]) return { text: parts.slice(1).join(" | "), state: STEP_STATE[parts[0]] };
      return { text: parts.join(" | "), state: "pending" };
    })
    .filter((one) => one.text !== "")
    .slice(0, 8);
  return {
    goal: goal ?? before.goal ?? null,
    approach: values(text, "APPROACH").slice(0, 4),
    decisions,
    now,
    asked: /^(はい|yes)/i.test(asked) && options.length > 0,
    options,
    wait,
    links,
    next,
    steps: steps.length >= 2 ? steps : [],
  };
}

// 前回のパネルを、要約役に渡す行形式に戻す。渡すのは目的・方針・判断だけにする。
// いま・決めること・待ち・リンク・流れは記録の末尾から毎回読み取れる。前回の分を渡すと、
// 一度書いた誤った選択肢を要約役が次の回にも書き続ける（実際に起きた）。
export function previousLines(panel) {
  return [
    `GOAL: ${panel.goal ?? "なし"}`,
    ...panel.approach.map((one) => `APPROACH: ${one}`),
    ...panel.decisions.map((one) => `DECISION: ${one.by === "User" ? "ユーザー" : "AI"} | ${one.text}`),
  ].join("\n");
}

// 要約役が書いたリンクのうち、要約役に渡した記録に URL がそのまま出てくるものだけを残す。
// 要約役が URL を作り出しても、パネルには出さない。
export function verifiedLinks(links, source) {
  const seen = new Set();
  return links.filter((link) => {
    if (seen.has(link.url) || !source.includes(link.url)) return false;
    seen.add(link.url);
    return true;
  });
}

// 記録された計画のリンクと要約役のリンクを、URL が重ならないようにまとめる。計画の方を先に置く。
export function mergeLinks(planLinks, panelLinks) {
  const out = [];
  for (const link of [...planLinks, ...panelLinks]) {
    if (!link?.url || out.some((one) => one.url === link.url)) continue;
    out.push({ label: link.label || link.url, url: link.url, state: link.state ?? null });
  }
  return out.slice(0, 6);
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

// 見出しに出すエージェントの状態の行。status はターミナルが報告する語
// （working / blocked / done / idle / error）。summary は最新の要約で、turn が今のターンと
// 同じ時だけ質問や待ちの中身を使う（前のターンの選択肢で「あなた待ち」と出さないため）。
// kind は色分けに使う: needs（あなたの番）、working、waiting、idle。
export function statusLine({ status, turn, summary, progress, workingSubagents = 0 }) {
  const fresh = summary && summary.turn === turn ? summary.panel : null;
  const join = (parts) => parts.filter(Boolean).join(" · ");
  const kids = workingSubagents ? `サブエージェント ${workingSubagents} 件が作業中` : "";
  const steps = progress?.total ? `${progress.done}/${progress.total}` : "";
  if (status === "blocked") return { kind: "needs", text: "あなた待ち · 許可や確認の画面が出ています" };
  if (status === "error") return { kind: "needs", text: "エラーで止まっています" };
  if (status === "working") return { kind: "working", text: join(["作業中", steps, kids]) };
  if (fresh?.asked) return { kind: "needs", text: `あなた待ち · 選択肢 ${fresh.options.length} 件` };
  if (kids) return { kind: "working", text: join(["サブエージェントを待っています", steps, kids]) };
  if (fresh?.wait) {
    const { kind, text } = fresh.wait;
    if (/^(ユーザー|user|あなた)/i.test(kind ?? "")) return { kind: "needs", text: join(["あなたの番", text]) };
    return { kind: "waiting", text: join(["待機中", kind ? `${kind}: ${text}` : text]) };
  }
  return { kind: "idle", text: join([status === "done" ? "ひと区切り" : "待機中", steps]) };
}

// 作業の流れの段を状態ごとにまとめる（Orca の Items にならう）。並びは手が要る順で、
// 止まっている → 進行中 → これから → 済み。子の段は親の下に残し、親の状態で振り分ける。
// index は元の並びの番号で、まとめた後も何番目の段かが分かるように出す。
// 済みは最初から畳み、それ以外は先頭の limit 件だけ出して残りを数える。
export const STEP_GROUPS = [
  { state: "blocked", label: "止まっている" },
  { state: "active", label: "進行中" },
  { state: "pending", label: "これから" },
  { state: "done", label: "済み" },
];

export function groupSteps(steps, limit = 5) {
  const known = new Set(STEP_GROUPS.map((g) => g.state));
  const items = steps.map((step, index) => ({ index, step }));
  return STEP_GROUPS
    .map(({ state, label }) => {
      const all = items.filter(({ step }) => (known.has(step.state) ? step.state : "pending") === state);
      return { state, label, items: all, collapsed: state === "done", limit };
    })
    .filter((g) => g.items.length);
}

// 変化の印。要約を「項目の鍵 → 値」の表（snapshot）にし、前に見た要約の表と比べる。
// 鍵が前に無ければ new、値が違えば changed。段は文で見分け、状態が変われば changed になる。
// 要約は Pane を見ている時にしか作らないので、前の要約がそのまま「前に見たもの」になる。
export function snapshot(summary) {
  const out = {};
  if (!summary) return out;
  const panel = summary.panel ?? {};
  if (panel.goal) out[`goal:${panel.goal}`] = "";
  if (panel.now) out[`now:${panel.now}`] = "";
  if (panel.wait) out[`wait:${panel.wait.kind ?? ""}|${panel.wait.text}`] = "";
  for (const one of panel.approach ?? []) out[`approach:${one}`] = "";
  for (const one of panel.decisions ?? []) out[`decision:${one.text}`] = "";
  for (const one of panel.next ?? []) out[`next:${one.text}`] = "";
  for (const one of summary.links ?? []) out[`link:${one.url}`] = one.state ?? "";
  const walk = (steps) => steps.forEach((step) => { out[`step:${step.text}`] = step.state ?? ""; walk(step.children ?? []); });
  walk(summary.flow?.steps ?? []);
  return out;
}

// 前の表が無ければ（初めて見る Pane）、全部が新しくなって目印の意味が無いので何も付けない。
export function changes(before, summary) {
  const marks = {};
  if (!before) return marks;
  for (const [key, value] of Object.entries(snapshot(summary))) {
    if (!(key in before)) marks[key] = "new";
    else if (before[key] !== value) marks[key] = "changed";
  }
  return marks;
}
