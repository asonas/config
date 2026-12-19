-- Rex の設定。herdr-app の keys.json と legacy-prefix mod から移した。
-- Rex の既定と同じ割り当て（cmd+t、cmd+d、cmd+1〜9、alt+cmd+矢印 など）は書いていない。
-- 変更後は `rex config check` で確かめ、`rex config reload` で反映する。

-- タブとペインを閉じる
-- Rex の既定では shift+cmd+w がウィンドウを閉じるので、Herdr と同じ「ペインを閉じる」に替える。
rex.bind("cmd+w", "client.tab.close")
rex.bind("shift+cmd+w", "pane.close")

-- セッション（Herdr の Space）
rex.bind("shift+cmd+j", "session.next")
rex.bind("shift+cmd+k", "session.previous")
rex.bind("alt+cmd+]", "session.next")
rex.bind("alt+cmd+[", "session.previous")
rex.bind("shift+cmd+n", "session.new")
rex.bind("shift+f2", "session.rename")

-- ctrl+1〜9 で N 番目のセッションへ移る。
-- session.select は session_id を要求するので、一覧から引いて渡す。
for i = 1, 9 do
  rex.bind("ctrl+" .. i, function(ctx, ev)
    local res, err = rex.session.list{}
    if not res then
      rex.log("warn", "session.list failed: " .. tostring(err))
      return true
    end
    local s = res.sessions and res.sessions[i]
    if s then
      rex.client.perform{
        action = "session.select",
        args   = { session_id = s.session_id },
      }
    end
    return true
  end)
end

-- タブ
rex.bind("f2", "client.tab.rename")

-- 表示
rex.bind("cmd+b", "client.sidebar.toggle")

-- Herdr の focus-attention（確認待ちのエージェントへ移る）の代わりに、
-- Activity を優先度順で開く。Rex の既定では shift+cmd+u が更新のインストール。
rex.bind("shift+cmd+u", "client.sidebar.activity.by_priority")

-- ターミナルへ送るキー
-- cmd+左右、cmd+backspace、alt+左右 は Rex の既定にある。
rex.bind("alt+backspace", "pane.send_key", { key = "ctrl+w" })

-- prefix（ctrl+j）
-- karukan IME が素の英字をローマ字として吸うので、2 打目も ctrl 付きにしている。
rex.bind("ctrl+j>ctrl+c", "client.tab.new")
rex.bind("ctrl+j>ctrl+n", "client.tab.next")
rex.bind("ctrl+j>ctrl+p", "client.tab.previous")
rex.bind("ctrl+j>ctrl+v", "pane.split", { direction = "right" })
rex.bind("ctrl+j>ctrl+s", "pane.split", { direction = "down" })
rex.bind("ctrl+j>ctrl+i", "pane.focus_next")
-- ctrl+j を 2 回押すと、ターミナルへ ctrl+j を 1 回送る。
rex.bind("ctrl+j>ctrl+j", "pane.send_key", { key = "ctrl+j" })

-- Start once per Mac user. The helper exits if another instance holds its lock.
local router = os.getenv("HOME") .. "/.local/bin/rex-input-source-router"
local binary = io.open(router, "rb")
if binary then
  binary:close()
  rex.exec.start({router, "https://nas-rex.tailbaac02.ts.net", "http://komachi.tailbaac02.ts.net:7297"}, {detach = true})
end
