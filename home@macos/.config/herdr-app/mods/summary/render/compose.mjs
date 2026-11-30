// haiku の要約に、Agent Board に記録されたタスクの進捗の図を足して、Summary に出す Markdown を作る。
// 今の計画が無ければ、haiku が推測した流れの図をそのまま使う。
// usage:
//   node compose.mjs compose <terminal> <body.md> <out.md> <image-prefix>
//   node compose.mjs plan <terminal>     haiku に渡す <plan> の中身（今の計画が無ければ何も出さない）
//   node compose.mjs issues <terminal>   本文を取る GitHub の Issue と PR の URL
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { homedir } from "node:os";
import { renderMarkdown } from "./render-mermaid.mjs";

// エージェントがこれより長く Agent Board を更新せずに働いていたら、記録は前の作業の計画とみなす。
// 実測では、今の作業の記録は差が1時間未満、前の作業のまま残った記録は17時間以上だった。
const STALE_MS = 3 * 60 * 60 * 1000;

const STYLE = {
  done: "fill:#1e2a22,stroke:#9ece6a,color:#c0caf5",
  active: "fill:#2d2640,stroke:#bb9af7,stroke-width:3px,color:#c0caf5",
  blocked: "fill:#3a2030,stroke:#f7768e,stroke-width:2px,color:#c0caf5",
  pending: "fill:#1a1b26,stroke:#3b4261,color:#565f89",
};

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

const [command, terminal, bodyFile, output, prefix] = process.argv.slice(2);
const plan = currentPlan(terminal);

if (command === "plan") {
  if (plan) process.stdout.write(planText(plan) + "\n");
} else if (command === "issues") {
  for (const { url } of plan?.links ?? []) {
    if (/^https:\/\/github\.com\/[^/]+\/[^/]+\/(issues|pull)\/\d+$/.test(url)) console.log(url);
  }
} else if (command === "compose") {
  let body = readFileSync(bodyFile, "utf8");
  if (plan) {
    // haiku の推測した流れは使わず、記録された進捗に置き換える。
    body = body.replace(/\n## 作業の流れ[\s\S]*?(?=\n## |\n---\n|$)/, "\n");
    const { mermaid, done, total } = progressDiagram(plan.tasks);
    const section = `\n## 作業の流れ（${done}/${total}）\n\`\`\`mermaid\n${mermaid}\n\`\`\`\n`;
    const footer = body.lastIndexOf("\n---\n");
    body = footer >= 0 ? body.slice(0, footer) + section + body.slice(footer) : body + section;
  }
  writeFileSync(output, renderMarkdown(body, prefix));
} else {
  process.stderr.write("usage: compose.mjs compose|plan|issues <terminal> ...\n");
  process.exit(2);
}
