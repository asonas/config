-- Rex の設定。herdr-app の keys.json と legacy-prefix mod から移した。
-- Rex の既定と同じ割り当て（cmd+t、cmd+d、cmd+1〜9、alt+cmd+矢印 など）は書いていない。
-- 変更後は `rex config check` で確かめ、`rex config reload` で反映する。

-- タブとペインを閉じる
-- Rex の既定では shift+cmd+w がウィンドウを閉じるので、Herdr と同じ「ペインを閉じる」に替える。
rex.bind("cmd+w", "client.tab.close")
rex.bind("shift+cmd+w", "pane.close")

-- セッション（Herdr の Space）
rex.bind("alt+cmd+]", "session.next")
rex.bind("alt+cmd+[", "session.previous")
rex.bind("shift+cmd+n", "session.new")
rex.bind("shift+f2", "session.rename")

-- ctrl+1〜9 で N 番目のセッションへ移る。
-- session.select は session_id を要求するので、一覧から引いて渡す。
-- rex.client.perform は Remote Control が無効だと拒否されるため、queue で頼む。
for i = 1, 9 do
  rex.action{
    name  = "go_to_session_" .. i,
    title = "Go to Session " .. i,
    run   = function(ctx, args)
      local res, err = rex.call("session.list")
      if not res then
        rex.log("warn", "session.list failed: " .. tostring(err))
        return
      end
      local s = res.sessions and res.sessions[i]
      if s then
        rex.client.queue("session.select", { session_id = s.session_id })
      end
    end,
  }
  rex.bind("ctrl+" .. i, "go_to_session_" .. i)
end

-- タブ
rex.bind("shift+cmd+j", "client.tab.next")
rex.bind("shift+cmd+k", "client.tab.previous")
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

-- tmux（~/.tmux.conf）から移した、2 打目が素のキーの割り当て
rex.bind("ctrl+j>a", "pane.send_key", { key = "ctrl+j" })
rex.bind("ctrl+j>c", "client.tab.new")
rex.bind("ctrl+j>n", "client.tab.next")
rex.bind("ctrl+j>shift+a", "client.tab.rename")
rex.bind("ctrl+j>shift+\\", "pane.split", { direction = "down" })
rex.bind("ctrl+j>s", "pane.split", { direction = "down" })
rex.bind("ctrl+j>v", "pane.split", { direction = "right" })
rex.bind("ctrl+j>h", "pane.focus", { direction = "left" })
rex.bind("ctrl+j>j", "pane.focus", { direction = "down" })
rex.bind("ctrl+j>k", "pane.focus", { direction = "up" })
rex.bind("ctrl+j>l", "pane.focus", { direction = "right" })
rex.bind("ctrl+j>m", "pane.resize", { amount = 10, direction = "left" })
rex.bind("ctrl+j>/", "pane.resize", { amount = 10, direction = "right" })
rex.bind("ctrl+j>,", "pane.resize", { amount = 10, direction = "down" })
rex.bind("ctrl+j>.", "pane.resize", { amount = 10, direction = "up" })
rex.bind("ctrl+j>r", "client.config.reload")

-- Build the native IME helper on this Mac. Never sync its executable or state.
local ime = os.getenv("HOME") .. "/.config/rex/ime/start.sh"
local script = io.open(ime, "r")
if script then
  script:close()
  rex.exec.start({"/bin/sh", ime}, {detach = true})
end
