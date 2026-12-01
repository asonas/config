// 要約役の返事（行形式）を読み取って保存し、Agent Board に記録されたタスクの進捗の図を足して、
// Summary に出す Markdown を作る。今の計画が無ければ、要約役が書いた STEP から流れの図を作る。
// usage:
//   node compose.mjs plan <terminal>     要約役に渡す <plan> の中身（今の計画が無ければ何も出さない）
//   node compose.mjs issues <terminal>   本文を取る GitHub の Issue と PR の URL
//   node compose.mjs previous <state.json> <turn>
//                                        要約役に渡す前回のパネル（使えなければ何も出さない）
//   node compose.mjs parse <reply> <previous-state.json|""> <state.json> <title> <turn> <model>
//                                        返事を読み取って state.json に書く。行形式でなければ exit 1
//   node compose.mjs compose <terminal> <state.json|""> <out.md> <image-prefix> [notice.md]
//                                        notice.md は要約の上に出す知らせ（要約中、失敗）
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { renderMarkdown } from "./render-mermaid.mjs";
import { EMPTY, STYLE, parse, previousLines, spendText, stepsDiagram, toMarkdown } from "./panel.mjs";

// エージェントがこれより長く Agent Board を更新せずに働いていたら、記録は前の作業の計画とみなす。
// 実測では、今の作業の記録は差が1時間未満、前の作業のまま残った記録は17時間以上だった。
const STALE_MS = 3 * 60 * 60 * 1000;

function lastActivity(address) {
  try {
    return JSON.parse(execFileSync("hc", ["get", address, "--json"], { encoding: "utf8" })).status_ms ?? 0;
  } catch {
    return 0;
  }
}

// そのターミナルの今の計画。記録が無い、タスクが無い、記録が古い時は null。
function currentPlan(address) {
  const file = `${homedir()}/.agent-board/status/${address}.json`;
  if (!existsSync(file)) return null;
  let board;
  try { board = JSON.parse(readFileSync(file, "utf8")); } catch { return null; }
  const tasks = (board.tasks ?? []).filter((t) => t.status !== "dropped");
  if (!tasks.length) return null;
  if (lastActivity(address) - (board.updated_at ?? 0) > STALE_MS) return null;
  return { task: board.task ?? "", tasks, links: board.links ?? [] };
}

// 親タスクの記録上の状態は更新されないことがあるので、haiku には子の状態だけを渡す。
function planText(plan) {
  const parents = new Set(plan.tasks.map((t) => t.parent).filter(Boolean));
  return [
    `作業: ${plan.task}`,
    ...plan.tasks.map((t) => `- ${parents.has(t.id) ? "" : `[${t.status}] `}${t.parent ? "  " : ""}${t.title}${t.note ? `（${t.note}）` : ""}`),
    ...plan.links.map((l) => `リンク: ${l.label} ${l.url} ${l.state ?? ""}`),
  ].join("\n");
}

// 子を持つタスクの状態は子から決める（agent-board の決まりと同じ）。
function statusOf(task, children) {
  const kids = children.get(task.id) ?? [];
  if (!kids.length) return task.status;
  const states = kids.map((k) => statusOf(k, children));
  if (states.includes("blocked")) return "blocked";
  if (states.includes("active")) return "active";
  if (states.every((s) => s === "done")) return "done";
  return states.includes("done") ? "active" : "pending";
}

function progressDiagram(tasks) {
  const byCreated = [...tasks].sort((a, b) => a.created_at - b.created_at);
  const ids = new Set(byCreated.map((t) => t.id));
  const children = new Map();
  for (const t of byCreated) {
    if (t.parent && ids.has(t.parent)) children.set(t.parent, [...(children.get(t.parent) ?? []), t]);
  }
  const label = (t) => `"${t.title.replace(/"/g, "”")}"`;
  const lines = ["flowchart TD"];
  const node = (t, n) => `n${n}`;
  let n = 0;
  const top = [];
  let leaves = 0, done = 0;
  for (const t of byCreated.filter((t) => !t.parent || !ids.has(t.parent))) {
    const kids = children.get(t.id) ?? [];
    if (kids.length) {
      const g = `g${n++}`;
      lines.push(`  subgraph ${g}[${label(t)}]`, "    direction TB");
      const kidIds = kids.map((k) => {
        const id = node(k, n++);
        const s = statusOf(k, children);
        leaves++; if (s === "done") done++;
        lines.push(`    ${id}[${label(k)}]:::${s}`);
        return id;
      });
      if (kidIds.length > 1) lines.push(`    ${kidIds.join(" --> ")}`);
      lines.push("  end");
      const s = statusOf(t, children);
      lines.push(`  style ${g} ${s === "pending" ? "fill:#1a1b26,stroke:#3b4261" : `fill:#1f2335,stroke:${STYLE[s].match(/stroke:([^,]+)/)[1]}`}`);
      top.push(g);
    } else {
      const id = node(t, n++);
      const s = statusOf(t, children);
      leaves++; if (s === "done") done++;
      lines.push(`  ${id}[${label(t)}]:::${s}`);
      top.push(id);
    }
  }
  if (top.length > 1) lines.push(`  ${top.join(" --> ")}`);
  for (const [name, style] of Object.entries(STYLE)) lines.push(`  classDef ${name} ${style}`);
  return { mermaid: lines.join("\n"), done, total: leaves };
}

function readState(file) {
  if (!file || !existsSync(file)) return null;
  try {
    const state = JSON.parse(readFileSync(file, "utf8"));
    return state?.panel ? state : null;
  } catch {
    return null;
  }
}

// 前回の要約が今より後のターンのものなら、そのターミナルで別の会話が始まっているので使わない。
function previousState(file, turn) {
  const state = readState(file);
  return state && state.turn <= Number(turn) ? state : null;
}

// 要約役の出力から本文と費用を取り出す。Claude Code の JSON 出力なら費用も取れる。
// それ以外の出力は全体を本文として扱い、費用は出さない。
function readReply(raw, model) {
  try {
    const json = JSON.parse(raw);
    if (typeof json?.result === "string") {
      const u = json.usage ?? {};
      return {
        text: json.result,
        spend: {
          model,
          input: (u.input_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0) + (u.cache_read_input_tokens ?? 0),
          output: u.output_tokens ?? 0,
          cost: typeof json.total_cost_usd === "number" ? json.total_cost_usd : null,
        },
      };
    }
  } catch {}
  return { text: raw, spend: { model } };
}

const [command, ...args] = process.argv.slice(2);

if (command === "plan") {
  const plan = currentPlan(args[0]);
  if (plan) process.stdout.write(planText(plan) + "\n");
} else if (command === "issues") {
  for (const { url } of currentPlan(args[0])?.links ?? []) {
    if (/^https:\/\/github\.com\/[^/]+\/[^/]+\/(issues|pull)\/\d+$/.test(url)) console.log(url);
  }
} else if (command === "previous") {
  const state = previousState(args[0], args[1]);
  if (state) process.stdout.write(previousLines(state.panel) + "\n");
} else if (command === "parse") {
  const [replyFile, previousFile, stateFile, title, turn, model] = args;
  const before = previousState(previousFile, turn);
  const { text, spend } = readReply(readFileSync(replyFile, "utf8"), model);
  const panel = parse(text, before?.panel ?? EMPTY);
  if (!panel) {
    process.stderr.write("要約役の返事が行形式になっていない（GOAL も NOW も無い）\n");
    process.exit(1);
  }
  if (spend.cost != null) {
    spend.total = (before?.spend?.total ?? 0) + spend.cost;
    spend.count = (before?.spend?.count ?? 0) + 1;
  }
  const time = new Date().toLocaleTimeString("ja-JP", { hour: "2-digit", minute: "2-digit", hour12: false });
  writeFileSync(stateFile, JSON.stringify({ panel, title, turn: Number(turn), time, spend }, null, 2) + "\n");
} else if (command === "compose") {
  const [terminal, stateFile, output, prefix, noticeFile] = args;
  const state = readState(stateFile);
  const notice = noticeFile && existsSync(noticeFile) ? readFileSync(noticeFile, "utf8").trim() + "\n\n" : "";
  let body = "";
  if (state) {
    // 記録された計画がある時は、要約役が書いた流れは使わず、記録された進捗を出す。
    const plan = currentPlan(terminal);
    let flow = "";
    if (plan) {
      const { mermaid, done, total } = progressDiagram(plan.tasks);
      flow = `## 作業の流れ（${done}/${total}）\n\`\`\`mermaid\n${mermaid}\n\`\`\``;
    } else if (state.panel.steps.length) {
      flow = `## 作業の流れ\n\`\`\`mermaid\n${stepsDiagram(state.panel.steps)}\n\`\`\``;
    }
    const footer = [state.title, `turn ${state.turn}`, state.time, spendText(state.spend)].filter(Boolean).join(" · ");
    body = toMarkdown(state.panel, { flow, footer });
  }
  writeFileSync(output, renderMarkdown(notice + body, prefix));
} else {
  process.stderr.write("usage: compose.mjs plan|issues|previous|parse|compose ...\n");
  process.exit(2);
}
