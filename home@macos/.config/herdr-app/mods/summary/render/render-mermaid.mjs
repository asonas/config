// 要約の Markdown にある ```mermaid ブロックを pele で SVG にし、rsvg-convert で PNG にして
// 画像リンクに置き換える。Summary の Mod はその PNG を本文の文字の大きさに合わせて描く。
// usage: node render-mermaid.mjs <in.md> <out.md> <image-prefix>
import { createHash } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { render } from "pele";

// Herdr の tokyo-night に合わせた配色。rsvg-convert が CSS 変数を解決しきれない場合に備え、値を埋め込む。
export const THEME = {
  bg: "#1a1b26", fg: "#c0caf5", muted: "#565f89", line: "#7aa2f7",
  surface: "#24283b", "surface-alt": "#292e42", border: "#3b4261", accent: "#bb9af7",
  radius: "6px", font: "Hiragino Sans", "font-mono": "Menlo",
};
export const PELE_FONT_SIZE = 15;

function resolveColors(svg) {
  svg = svg.replace(/var\(--pele-([a-z-]+),([^)]*)\)/g, (_, name, fallback) => THEME[name] ?? fallback);
  const locals = {};
  for (const [, name, value] of svg.matchAll(/--(_[a-z]+):([^;"]+)/g)) locals[name] = value;
  svg = svg.replace(/var\(--(_[a-z]+)\)/g, (_, name) => locals[name] ?? THEME.line);
  // pele は角丸を style="rx:..." で書き、classDef の色を同じ style に続けて書く。rx だけ属性に移す。
  return svg.replace(/style="rx:([^;"]+);?([^"]*)"/g, (_, rx, rest) => (rest ? `rx="${rx}" style="${rest}"` : `rx="${rx}"`));
}

// 分岐も合流もない一本道の flowchart なら、ノードのラベルを順に並べて返す。それ以外は null。
function linearSteps(source) {
  const lines = source.split("\n").map((l) => l.trim()).filter(Boolean);
  if (!/^(flowchart|graph)\b/.test(lines[0] ?? "")) return null;
  const labels = new Map(), next = new Map(), incoming = new Map();
  const node = (s) => {
    const m = s.trim().match(/^([\w-]+)\s*(?:[\[({]+"?(.*?)"?[\])}]+)?$/);
    if (!m) return null;
    if (m[2] && !labels.has(m[1])) labels.set(m[1], m[2]);
    return m[1];
  };
  for (const line of lines.slice(1)) {
    const parts = line.split(/\s*-->\s*/);
    if (parts.length < 2) { if (!node(line)) return null; continue; }
    const ids = parts.map(node);
    if (ids.includes(null)) return null;
    for (let i = 0; i + 1 < ids.length; i++) {
      const [a, b] = [ids[i], ids[i + 1]];
      if (next.has(a) || incoming.has(b)) return null;
      next.set(a, b); incoming.set(b, a);
    }
  }
  const all = new Set([...labels.keys(), ...next.keys(), ...incoming.keys()]);
  const starts = [...all].filter((id) => !incoming.has(id));
  if (starts.length !== 1) return null;
  const order = [];
  for (let id = starts[0]; id && order.length <= all.size; id = next.get(id)) order.push(id);
  if (order.length !== all.size) return null;
  return order.map((id) => labels.get(id) ?? id);
}

// 画像の名前には図の中身のハッシュを入れる。同じ名前で中身だけ変えると、Herdr が古い画像を出し続けるため。
export function renderMarkdown(md, prefix) {
  const rsvg = process.env.RSVG ?? "/opt/homebrew/bin/rsvg-convert";
  return md.replace(/```mermaid\n([\s\S]*?)```/g, (block, source) => {
    // 進捗の図（classDef で色分けしたもの）は一本道でも図のまま出す。
    const steps = /classDef/.test(source) ? null : linearSteps(source);
    if (steps) return steps.map((s, i) => `${i + 1}. ${s}`).join("\n") + "\n";
    try {
      const { svg, width, height } = render(source, { fontFamily: THEME.font, fontSize: PELE_FONT_SIZE, padding: 12 });
      const base = `${prefix}-${createHash("sha1").update(source).digest("hex").slice(0, 12)}`;
      if (!existsSync(`${base}.png`)) {
        writeFileSync(`${base}.svg`, resolveColors(svg));
        execFileSync(rsvg, ["-z", "2", "-o", `${base}.png`, `${base}.svg`]);
      }
      return `![作業の流れ|${Math.round(width)}x${Math.round(height)}](${base}.png)\n`;
    } catch (e) {
      // 描けない図は、元の mermaid をそのまま残す（Summary はコードとして出す）。
      process.stderr.write(`pele: ${e.message}\n`);
      return block;
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [input, output, prefix] = process.argv.slice(2);
  writeFileSync(output, renderMarkdown(readFileSync(input, "utf8"), prefix));
}
