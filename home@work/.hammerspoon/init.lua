-- 起動しているアプリだけで、決めた列を分け合って並べる。
-- ctrl + alt + cmd + L で並べ直す。5K2K のディスプレイをつないでいる時だけ動く。
require("hs.ipc") -- ターミナルの hs コマンドから操作できるようにする

-- ディスプレイの中心が座る位置より右にずれているので、よく使うものを左の広い面に置く。
-- main は全部を同じ位置に、縦いっぱいで重ねる。残りは右側の middle と right の2列に置く
-- middle と right は上から並べたい順に書く。{ } にまとめたアプリは、1段を共有して同じ位置に重ねる
local main = {
  "com.superlogical.rex", -- Rex
  "com.anthropic.claudefordesktop", -- Claude
  "com.google.Chrome", -- Chrome
  "org.mozilla.firefox", -- Firefox
}
local middle = {
  "com.tinyspeck.slackmacgap", -- Slack
  "com.hnc.Discord", -- Discord
}
local right = {
  "com.google.Chrome.app.kjgfgldnnfoeklkmfkjfagphfepbbdan", -- Google Meet（PWA）
  "md.obsidian", -- Obsidian
  {
    "com.apple.iCal", -- カレンダー
    "jp.timelab.Calico", -- Calico
    "as.ason.Kikimimi", -- Kikimimi
    "com.culturedcode.ThingsMac", -- Things
    "com.meta.endo", -- Muse
    "as.ason.syncstr.ios", -- Syncstr
  },
}

-- 右側の2列の幅（ポイント）。残りが main の幅になる
local MIDDLE_WIDTH = 1320
local RIGHT_WIDTH = 1280

-- 5K2K のディスプレイを返す。つないでいなければ nil。
-- 列の幅は 5120x2160 で表示している時に合わせてあるので、機種名ではなく表示の大きさで見分ける
local function wideScreen()
  for _, screen in ipairs(hs.screen.allScreens()) do
    local frame = screen:fullFrame()
    if frame.w == 5120 and frame.h == 2160 then return screen end
  end
end

local function windows(bundleIDs)
  local found = {}
  for _, id in ipairs(bundleIDs) do
    local app = hs.application.applicationsForBundleID(id)[1]
    local win = app and not app:isHidden() and app:mainWindow()
    if win and win:isStandard() and not win:isMinimized() and not win:isFullScreen() then
      table.insert(found, win)
    end
  end
  return found
end

-- 列を段に分ける。起動しているアプリが無い段は数えない
local function rows(column)
  local found = {}
  for _, entry in ipairs(column) do
    local wins = windows(type(entry) == "table" and entry or { entry })
    if #wins > 0 then table.insert(found, wins) end
  end
  return found
end

local function stack(screen, column, x, w)
  for i, wins in ipairs(column) do
    for _, win in ipairs(wins) do
      win:move({ x = x, y = (i - 1) / #column, w = w, h = 1 / #column }, screen, true, 0)
    end
  end
end

-- 全部を同じ位置に、縦いっぱいで重ねる
local function overlap(screen, wins, x, w)
  for _, win in ipairs(wins) do
    win:move({ x = x, y = 0, w = w, h = 1 }, screen, true, 0)
  end
end

-- hs コマンドからも呼べるように global にする
function arrange()
  local screen = wideScreen()
  if not screen then
    hs.alert.show("5K2K のディスプレイが無いので並べません")
    return
  end
  local ma, mi, r = windows(main), rows(middle), rows(right)
  local screenWidth = screen:frame().w
  -- 右側の列にアプリが無ければ、その幅を main に回す
  local mw = #mi > 0 and MIDDLE_WIDTH / screenWidth or 0
  local rw = #r > 0 and RIGHT_WIDTH / screenWidth or 0
  overlap(screen, ma, 0, 1 - mw - rw)
  stack(screen, mi, 1 - mw - rw, mw)
  stack(screen, r, 1 - rw, rw)
end

hs.hotkey.bind({ "ctrl", "alt", "cmd" }, "L", arrange)
