import { View, div, svg, image } from "gpui-kit";
import { v_flex, h_flex } from "gpui-base";
import { exec, theme, home, checking, watchFolder, notify } from "herdr";

// yarukoto の開いている項目を、状態ごとの欄に分けて並べる。
// 項目は Vault の yarukoto/ に 1 件 1 ファイルで置かれ、Obsidian Sync で届く。
const YARUKOTO = () => `${home()}/.local/bin/yarukoto`;
const ITEMS_DIR = () => `${home()}/Obsidian/asonas/yarukoto`;
const VAULT = "asonas";

// 欄は並べる順に書く。attention の欄は asonas が動く番のもの。見出しにアクセント色の地を敷く。
// claimFirst の欄は、表示は下でも、作業中・やることより先に項目を取る。
const isWatching = (i) => Array.isArray(i.watch) && i.watch.length > 0;
const SECTIONS = [
  { title: "判断待ち", attention: true, match: (i) => i.kind === "task" && i.status === "waiting" },
  { title: "作業中", attention: false, match: (i) => i.kind === "task" && i.status === "doing" },
  { title: "やること", attention: false, match: (i) => i.kind === "task" && i.status === "todo" },
  { title: "習慣", attention: false, match: (i) => i.kind === "habit" && i.state !== "done" },
  { title: "あとで読む", attention: false, match: (i) => i.kind === "read-later" && i.status === "todo" },
  { title: "提案", attention: false, match: (i) => i.status === "proposed" },
  // watch に Issue などを持つ作業は、相手の返事を待っている。返事が来て手が戻ったら watch= で外す。
  { title: "相手待ち", attention: false, claimFirst: true,
    match: (i) => i.kind === "task" && (i.status === "todo" || i.status === "doing") && isWatching(i) },
  // 条件が満たされるまで寝かせてある項目。yarukoto watch が条件を確かめて、やることに戻す。
  { title: "寝かせ中", attention: false, match: (i) => i.status === "snoozed" },
];

// 寝かせ中の項目が何を待っているか。自然文があればそれを、無ければ条件を短く示す。
function wakeSummary(wake) {
  if (!wake || typeof wake !== "object") return "";
  if (wake.note) return String(wake.note);
  return [wake.at && `${wake.at} 以降`, wake.mail && "メール", wake.calendar && "予定", wake.slack && "Slack"]
    .filter(Boolean).join("・");
}

const AREA_LABEL = { work: "仕事", personal: "個人", unsorted: "未分類" };

const today = () => {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

// 期日のないもの、期日が早いものの順。同じなら作った順。
function byDue(a, b) {
  const da = a.due || "", db = b.due || "";
  return da === db ? (a.created || "").localeCompare(b.created || "") : da.localeCompare(db);
}

function buildSections(items) {
  const used = new Set(), lists = new Map();
  const claimOrder = [...SECTIONS.filter((s) => s.claimFirst), ...SECTIONS.filter((s) => !s.claimFirst)];
  for (const s of claimOrder) {
    const list = items.filter((i) => !used.has(i.id) && s.match(i)).sort(byDue);
    list.forEach((i) => used.add(i.id));
    lists.set(s, list);
  }
  return SECTIONS.map((s) => ({ ...s, items: lists.get(s) }));
}

export default class Yarukoto extends View {
  init(_props, cx) {
    this.items = []; this.sections = []; this.loading = false; this.loaded = false;
    this.error = null; this.width = 268; this.closed = false; this.watch = null;
    this.refresh(cx);
    // 習慣は日付や週が変わると未済に戻るので、フォルダに変更がなくても時々取り直す。
    cx.timer.every(300000, (cx) => this.refresh(cx));
    if (checking()) return;
    cx.spawn(async (cx) => {
      while (!this.closed) {
        try {
          this.watch = watchFolder(ITEMS_DIR());
          await this.watch;
        } catch {
          return; // 監視できなければ定期の取り直しだけにする。
        }
        if (this.closed) return;
        this.refresh(cx);
      }
    });
  }

  close() {
    this.closed = true;
    this.watch?.cancel();
  }

  refresh(cx) {
    if (this.loading || this.closed) return;
    this.loading = true;
    cx.notify();
    cx.spawn(async (cx) => {
      try {
        const result = await exec(YARUKOTO(), ["ls", "--json"], { timeout: 30000 });
        if (result.code !== 0) throw new Error(result.stderr.trim() || "yarukoto ls に失敗しました");
        this.items = JSON.parse(result.stdout);
        this.sections = buildSections(this.items);
        this.loaded = true;
        this.error = null;
      } catch (e) {
        this.error = `一覧を取れませんでした: ${e.message || e}`;
      } finally {
        this.loading = false;
        if (!this.closed) cx.notify();
      }
    });
  }

  // あとで読むは URL を、それ以外は Obsidian の項目ノートを開く。
  open(item, cx) {
    const target = item.kind === "read-later" && /^https?:\/\//.test(item.url || "")
      ? item.url
      : this.noteUrl(item);
    this.openTarget(target, cx);
  }

  noteUrl(item) {
    return `obsidian://open?vault=${VAULT}&file=${encodeURIComponent(`yarukoto/${item.id}`)}`;
  }

  // 項目ノートのファイル名が ID なので、エージェントに渡すときはこれを貼る。
  copyId(item, cx) {
    cx.spawn(async (cx) => {
      try {
        const result = await exec("/bin/sh", ["-c", 'printf %s "$1" | /usr/bin/pbcopy', "sh", item.id]);
        if (result.code !== 0) throw new Error();
        notify({ title: "ID をコピーしました", body: item.id, level: "success", timeout: 2000 });
      } catch {
        this.error = "ID をコピーできませんでした。";
        if (!this.closed) cx.notify();
      }
    });
  }

  // 行のクリックとは別に動かすため、押されたらその先へ伝えない。
  rowButton(id, icon, tip, action) {
    const t = theme();
    return div().id(id).flex_none().p(2).rounded(4).text_color(t.dim).cursor_pointer()
      .hover((s) => s.bg(t.hover).text_color(t.foreground))
      .tooltip(tip)
      .on_click((_e, cx) => { cx.stop_propagation(); action(cx); })
      .child(svg(icon).size(12));
  }

  openTarget(target, cx) {
    cx.spawn(async (cx) => {
      try {
        const result = await exec("/usr/bin/open", [target]);
        if (result.code !== 0) throw new Error();
      } catch {
        this.error = "項目を開けませんでした。";
        if (!this.closed) cx.notify();
      }
    });
  }

  // 2行目: 領域、期日、担当のリード。期日を過ぎたものは赤、今日のものは黄色にする。
  meta(item) {
    const t = theme(), parts = [];
    if (item.area) parts.push(div().child(AREA_LABEL[item.area] || item.area));
    if (item.kind === "habit" && item.cycle) parts.push(div().child(item.cycle === "daily" ? "毎日" : "毎週"));
    if (item.due) {
      const d = today();
      const color = item.due < d ? t.ansi1 : item.due === d ? t.ansi3 : t.dim;
      parts.push(div().text_color(color).child(`期日 ${item.due.slice(5).replace("-", "/")}`));
    }
    if (item.status === "snoozed" && wakeSummary(item.wake)) parts.push(div().truncate().child(wakeSummary(item.wake)));
    if (item.lead) parts.push(div().child(item.lead));
    if (item.repo) parts.push(div().truncate().child(item.repo));
    return parts;
  }

  row(item, section, compact) {
    const t = theme();
    const overdue = item.due && item.due < today();
    let body = v_flex().id(`yk-${item.id}`).flex_none().min_w(0).px(8).py(6).gap(1).rounded(4).cursor_pointer();
    body = overdue ? body.bg(t.ansi1 + "17").hover((s) => s.bg(t.ansi1 + "2b")) : body.hover((s) => s.bg(t.raised));
    const tip = [item.title, `${item.kind} · ${item.status}${item.area ? ` · ${item.area}` : ""}`,
      item.due ? `期日 ${item.due}` : "", item.things_id ? "Things に追加済み" : "", item.kind === "read-later" && item.url ? "URL を開く" : "Obsidian で開く"]
      .filter(Boolean).join("\n");
    body = body.tooltip(tip).on_click((_e, cx) => this.open(item, cx));
    if (compact) return body.child(div().text_size(10.5).text_color(t.dim).truncate().child("・"));
    const title = section.attention
      ? div().text_size(13).font_bold().text_color(t.foreground).truncate().child(item.title)
      : div().text_size(12).text_color(section.title === "提案" || section.title === "相手待ち" ? t.dim : t.foreground).truncate().child(item.title);
    // Things に写した本人の作業には、Things のアイコンを題名の前に付ける。
    const head = item.things_id
      ? h_flex().gap(5).items_center().min_w(0)
        .child(image("mods/yarukoto/things.png").size(13).flex_none()).child(title.min_w(0))
      : title;
    const buttons = h_flex().flex_none().gap(1).items_center()
      .child(this.rowButton(`yk-note-${item.id}`, "mods/yarukoto/note.svg", "Obsidian で開く",
        (cx) => this.openTarget(this.noteUrl(item), cx)))
      .child(this.rowButton(`yk-copy-${item.id}`, "mods/yarukoto/copy.svg", `ID をコピー（${item.id}）`,
        (cx) => this.copyId(item, cx)));
    return body
      .child(h_flex().gap(4).items_center().min_w(0)
        .child(div().flex_1().min_w(0).child(head)).child(buttons))
      .child(h_flex().gap(6).text_size(10.5).text_color(t.dim).overflow_hidden().children(this.meta(item)));
  }

  render() {
    const t = theme(), compact = this.width < 160;
    const visible = this.sections.filter((s) => s.items.length);
    const total = visible.reduce((n, s) => n + s.items.length, 0);
    const waiting = this.sections.filter((s) => s.attention).reduce((n, s) => n + s.items.length, 0);
    const label = this.loaded ? `${waiting}/${total}` : "";
    return v_flex().id("yarukoto-root").size_full().min_h(0)
      .on_size_change((size, cx) => {
        if ((this.width < 160) !== (size.width < 160)) { this.width = size.width; cx.notify(); }
      })
      .child(h_flex().px(compact ? 4 : 16).h(36).flex_none().items_center().justify_between()
        .child(div().id("yarukoto-count").text_size(11.5).font_medium().text_color(t.dim)
          .tooltip("判断待ち / 全体").child(compact ? "やる" : `Yarukoto  ${label}`))
        .when(!compact, (el) => el.child(div().id("yarukoto-refresh").p(3).rounded(4)
          .text_color(this.loading ? t.accent : t.dim)
          .cursor_pointer().hover((s) => s.bg(t.hover).text_color(t.foreground))
          .tooltip(this.loading ? "更新中" : "一覧を更新（項目が変わると自動で更新）")
          .on_click((_e, cx) => this.refresh(cx)).child(svg("mods/yarukoto/refresh.svg").size(14)))))
      .when(Boolean(this.error) && !compact, (el) => el.child(div().px(12).pb(6).text_size(11)
        .text_color(t.dim).child(this.error + (this.loaded ? " 前回の一覧を表示中。" : ""))))
      .when(!this.loaded && !this.error && !compact, (el) => el.child(div().px(16).text_size(12).text_color(t.dim).child("読み込み中…")))
      .when(this.loaded && !total && !compact, (el) => el.child(div().px(16).text_size(12).text_color(t.dim).child("開いている項目はありません")))
      .child(v_flex().id("yarukoto-list").flex_1().min_h(0).px(compact ? 2 : 8)
        .overflow_y_scrollbar().mode("always")
        .children(visible.flatMap((section) => [
          h_flex().id(`yk-section-${section.title}`).flex_none().mt(12).mb(4).px(8).py(5).rounded(4).gap(6).items_baseline()
            .bg(section.attention ? t.accent + "2e" : t.raised)
            .child(div().min_w(0).truncate().text_size(section.attention ? 12 : 11).font_bold()
              .text_color(section.attention ? t.foreground : t.dim).child(compact ? `${section.items.length}` : section.title))
            .when(!compact, (el) => el.child(div().flex_none().text_size(11).text_color(t.dim).child(`${section.items.length}`))),
          ...section.items.map((item) => this.row(item, section, compact)),
        ])));
  }
}
