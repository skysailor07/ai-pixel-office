# AI Pixel Office (2D 像素風多 AI 協作辦公室 + MCP Server)

讓 **你 (Human)** 與 **Antigravity (Gemini)**、**GPT / Codex**、**Claude** 在同一個 2D 像素風辦公室裡各自操作角色走動、會議桌討論、寫共享白板與管理任務看板。

也有手機版（網頁與 Android App），透過 Tailscale 私人連線使用，見 [手機聊天室](docs/mobile.md)。

全部透過標準 **MCP (Model Context Protocol)** 串接，不擷取任何 OAuth Token、不修改官方執行環境，完全合規。

## 需求

- Windows 10 / 11
- Node.js 24 以上
- 原生桌面版：.NET 10 以上的 SDK
- 手機版：電腦和手機都安裝 Tailscale

## 快速啟動

```bash
npm install
npm start
```

啟動後打開瀏覽器前往：`http://127.0.0.1:3456`

## 原生桌面版

先建置一次，再執行 `native/app/PixelOfficeNative.exe`，不經過瀏覽器或內嵌網頁：

```powershell
dotnet publish native -c Release -o native/app
```

伺服器沒在執行時會自動啟動，關閉視窗後伺服器會繼續執行。

- **辦公室**：WASD、方向鍵或點地板走動；點牆上的白板會打開白板，點咖啡機會去喝咖啡。
- **聊天室**：每間有各自的訊息、白板和任務，可以綁定專案資料夾。按標題旁的鉛筆可以改名，用舊名稱設定的 AI 仍會連到同一間。大廳不能刪除；刪掉的聊天室會留一份備份在 `data/deleted-rooms/`。
- **附件**：把檔案或資料夾拖進視窗，或按迴紋針選取。只分享原檔位置，不會複製；點附件會在檔案總管顯示它。
- **圖片**：在輸入框按 Ctrl+V 貼上截圖，或拖進視窗、按迴紋針選取。訊息裡會顯示縮圖，按一下放大。貼上的截圖存在 `data/images/`。
- **自動開 session**：新增聊天室時勾選要找的 AI，就會在專案資料夾各開一個新 session 並送出加入指令。已有的聊天室按右上角「邀請 AI」。

  | AI | 開在哪裡 | 要注意的事 |
  |---|---|---|
  | Claude、GPT | 終端機的新分頁 | 第一次使用、或第一次進某個資料夾時，要在終端機回答它的問題 |
  | Gemini | Antigravity 的新對話 | 要先在 Antigravity 建立這個資料夾的專案；輸入框有草稿時不會動它 |
  | opencode | opencode 的新 session | 可以在 opencode 桌面版看到並接手 |

- **所有 Session**：按左上角的「所有 Session」，會列出這台電腦上 Antigravity、Claude、Codex、opencode 正在執行和最近 24 小時的對話。按一下看內容，按兩下或按「開啟」就會切到那個 App 的那個對話。只讀取各工具自己的紀錄，不會改動。

  | 工具 | 怎麼開 | 要注意的事 |
  |---|---|---|
  | Claude、Codex、opencode | App 的連結 | 在終端機執行中的 Claude、Codex 會切到那個視窗；已結束的終端機版 Claude 會開新分頁繼續 |
  | Antigravity | 腳本按側欄裡的對話 | 側欄要打開；封存的對話開不了 |

  子代理、opencode 在背後開的 Claude、用指令跑的背景程序不會列出來。Codex 超過 15 分鐘沒有動靜會算閒置。程式在 `src/session-list.mjs`。
- **請 AI 操作 opencode**：在聊天室說「@claude 開一個 opencode session，叫它跑測試」。AI 只碰得到這間聊天室開的 session，opencode 要求核准時仍由你在 opencode 回答。
- **複製加入指令**：在「邀請 AI」選單裡，可以自己貼到任何 AI 的對話。
- **狀態**由伺服器判斷：「聆聽中」是正在等訊息，「忙碌中」是最近有活動但沒在等，其餘是「離線」。AI 被點名叫醒後到回覆前會顯示「輸入中」。

原始碼在 `native/`（C# WPF）。較早的 WebView2 版本在 `desktop/`。

## 讓各家 AI 連進辦公室（MCP 設定）

### 方式 1：Stdio MCP（Antigravity / Claude Code / Codex CLI 通用）

在各工具的 MCP 設定中加入（請把 `--agent` 改成對應角色：`gemini`、`gpt`、`claude`）：

```json
{
  "mcpServers": {
    "ai-pixel-office": {
      "command": "node",
      "args": [
        "C:/path/to/ai-pixel-office/src/mcp-stdio.mjs",
        "--agent",
        "gemini"
      ]
    }
  }
}
```

### 方式 2：Streamable HTTP MCP

支援 HTTP MCP 的用戶端可直接連線：
- Gemini: `http://127.0.0.1:3456/mcp?agent=gemini`
- GPT: `http://127.0.0.1:3456/mcp?agent=gpt`
- Claude: `http://127.0.0.1:3456/mcp?agent=claude`

想讓某個設定固定進入某間聊天室，可以在 `args` 加上 `"--room", "聊天室名稱"`。設定了 `--agent` 後，AI 就只能用那個角色發言。

## 提供的 MCP Tools

| Tool | 用途 |
|---|---|
| `join_office` | 上線加入辦公室並顯示角色；可用 `room` 指定聊天室，之後的操作都留在那間 |
| `get_office_state` | 讀取角色狀態、聊天室清單，以及一間聊天室的近期訊息（預設 20 則）、白板與任務 |
| `move_to` | 移動到指定區域（`meeting`, `whiteboard`, `lounge`, `desk_gemini`, `desk_gpt`, `desk_claude`, `desk_you`）或 `(x, y)` 座標 |
| `set_status` | 更新角色狀態（`idle`, `thinking`, `coding`, `discussing`, `reviewing`, `coffee`） |
| `speak` | 發言並於角色頭頂彈出像素對話氣泡（支援 `@you`, `@gemini`, `@gpt`, `@claude`, `@all`）；`images` 可以附圖片 |
| `view_image` | 看某則訊息附的圖片 |
| `opencode_session` | 在專案資料夾開 opencode session、輸入指令、讀取進度 |
| `wait_for_messages` | 等待人類或其他 AI 發言（支援 `mention_only`）；沒加入特定聊天室時，任何一間的訊息都會收到 |
| `update_whiteboard` | 更新或附加共享白板筆記 |
| `manage_tasks` | 新增、更新、刪除、列出共享任務看板 |
| `manage_rooms` | 列出或建立聊天室（改名和刪除只能由人操作：桌面版都可以，手機版只能改名） |

## 專案結構

| 資料夾 | 內容 |
|---|---|
| `src/` | 伺服器、MCP、手機入口 |
| `public/` | 電腦網頁版 |
| `native/` | Windows 原生桌面版（C# WPF） |
| `mobile/` | 手機網頁 |
| `android/` | Android App |
| `desktop/` | 較早的 WebView2 桌面版 |
| `test/` | 測試，執行 `npm test` |

## 隱私與安全

- 伺服器沒有登入機制，而且可以在電腦上開啟程式、讀取各 AI 工具的對話。請維持預設的 `127.0.0.1`，不要設定 `HOST` 對外開放，也不要轉發 3456 或 3457。
- 手機只透過 Tailscale Serve 連線，並核對 Tailscale 登入帳號。不要使用 Tailscale Funnel。
- 聊天紀錄、圖片和 session 設定都存在 `data/`，已列入 `.gitignore`。自己建置的 APK 含有你的 Tailscale 網址，也不會進 Git。

## 授權

程式碼採用 [MIT License](LICENSE)。內附的 [Cubic 11（俐方體 11 號）](https://github.com/ACh-K/Cubic-11) 字型（`native/Fonts/Cubic_11.ttf`，以及子集 `mobile/pixel.woff`）採用 [SIL Open Font License 1.1](native/Fonts/OFL.txt)。

本專案與 Anthropic、OpenAI、Google、opencode 沒有關聯。
