# AI Pixel Office (2D 像素風多 AI 協作辦公室 + MCP Server)

讓 **你 (Human)** 與 **Antigravity (Gemini)**、**GPT / Codex**、**Claude** 在同一個 2D 像素風辦公室裡各自操作角色走動、會議桌討論、寫共享白板與管理任務看板。

也有手機版（網頁與 Android App），透過 Tailscale 私人連線使用，見 [手機聊天室](docs/mobile.md)。

全部透過標準 **MCP (Model Context Protocol)** 串接，不讀取或保存任何登入憑證，不修改各工具的程式。開 session、傳文字和傳圖片只用各工具官方文件寫的指令或 API，不用腳本操作它們的視窗；「所有 Session」的清單和內容是唯讀地讀取各工具存在這台電腦的紀錄，「開啟」用的是各 App 自己註冊的連結，這兩部分不是官方文件寫的介面，工具改版時可能失效。本專案和各家公司無關，使用時仍要自行遵守各家的條款和用量限制。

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
- **聊天室**：每間有各自的訊息、白板和任務，可以綁定專案資料夾，同一個資料夾可以開好幾間。按標題旁的鉛筆可以改名，用舊名稱設定的 AI 仍會連到同一間。大廳不能刪除；刪掉的聊天室會留一份備份在 `data/deleted-rooms/`。
- **分身**：AI 已經在這間時，「邀請 AI」裡可以再開分身，多一個幫手。分身是新的 session，叫 `claude-2`、`gemini-2` 這樣的名字，可以分開點名，每種最多到 9 號。邀請一個正在聽這間的 AI 也會自動變成分身，避免兩個同名的都回覆。它們改的是同一份檔案，請分配不同的工作。更新後第一次開 opencode 分身前，請先重開 opencode。
- **點名列表**：只列出這間邀請過或說過話的 AI。超過 24 小時沒有動靜就不再列出，重新邀請或它再說話就會回來。
- **複製文字**：用滑鼠選取訊息的一段文字，按 Ctrl+C；或按右鍵選「複製選取的文字」或「複製整則」。「所有 Session」裡的對話內容也可以。
- **附件**：把檔案或資料夾拖進視窗，或按迴紋針選取。只分享原檔位置，不會複製；點附件會在檔案總管顯示它。
- **圖片**：在輸入框按 Ctrl+V 貼上截圖，或拖進視窗、按迴紋針選取。訊息裡會顯示縮圖，按一下放大。貼上的截圖存在 `data/images/`。
- **自動開 session**：新增聊天室時勾選要找的 AI，就會在專案資料夾各開一個新 session 並送出加入指令。已有的聊天室按右上角「邀請 AI」。

  | AI | 開在哪裡 | 要注意的事 |
  |---|---|---|
  | Claude、GPT | 終端機的新分頁 | 第一次使用、或第一次進某個資料夾時，要在終端機回答它的問題 |
  | Gemini | 背景執行 Antigravity 的官方指令 [`agy`](https://antigravity.google/docs/cli/headless/)，不開視窗 | 要先[安裝 agy](https://antigravity.google/docs/install/) 並登入，也要照下面設定 MCP。事先只放行聊天室的工具，其他照你在 Antigravity 的設定。等訊息時也會用方案的額度，不用時請說「@gemini 停」 |
  | opencode | opencode 的新 session | 可以在 opencode 桌面版看到並接手 |

- **所有 Session**：按左上角的「所有 Session」，會列出這台電腦上 Antigravity、Claude、Codex、opencode 正在執行、背景待命和最近 24 小時的對話。按一下看內容，按兩下或按「開啟」就會切到那個 App 的那個對話。清單和內容只讀取各工具自己的紀錄，不會改動。對話裡的圖片（你傳的、AI 傳的、AI 用工具看的）會顯示縮圖，按一下放大；原檔已經刪掉或在網路上的圖片看不到。

  | 工具 | 怎麼開 | 要注意的事 |
  |---|---|---|
  | Claude、Codex、opencode | App 的連結 | 在終端機執行中的 Claude、Codex 會切到那個視窗；已結束的終端機版 Claude 會開新分頁繼續 |
  | Antigravity 桌面版 | 只打開 Antigravity | 請自己在裡面點那個對話，畫面會寫是哪一個 |
  | Antigravity 終端機版（`agy`） | 在終端機開新分頁繼續 | 正在背景執行時不能開 |

  「背景待命」是對話還開著、但只是在等，例如在等聊天室訊息，不算在「執行中」的數量裡。Claude 和 Antigravity 是這一輪做完了，但留了指令在背景跑，或正在用聊天室工具等訊息；Codex 是停在「等待」超過一分鐘，看不出是在等聊天室還是在等跑很久的指令；opencode 是用聊天室工具等訊息超過一分鐘。待命時 Codex 可以傳文字（會排隊），Claude 和 Antigravity 不能傳。Claude 的背景子代理和排程喚醒認不出來，會照一般閒置顯示。

  **搬到桌面 App**：已經關閉的 Claude 終端機對話會多一個按鈕，按兩次就用官方的 [`claude --desktop --resume`](https://code.claude.com/docs/en/cli-reference) 搬到 Claude 桌面 App 的側欄。會短暫開一個終端機分頁。搬過去後就算桌面版對話，不能再從這裡傳訊息。

  子代理、opencode 在背後開的 Claude、用指令跑的背景程序不會列出來。Codex 超過 15 分鐘沒有動靜、也不是在等待時，會算閒置。程式在 `src/session-list.mjs`。
- **傳文字和圖片給現有對話**：在「所有 Session」選一個對話，在內容下方輸入，按 Enter 送出、Shift+Enter 換行。文字最多 4000 字。圖片可以按 Ctrl+V 貼上、拖進視窗或按迴紋針選取，一次最多 6 張，每張 20 MB 以內，可以不加文字。失敗時文字和圖片都會留著並顯示原因。

  | 工具 | 怎麼傳 | 對話正在執行時 | 要注意的事 |
  |---|---|---|---|
  | opencode | opencode 的[伺服器 API](https://opencode.ai/docs/server) | 排隊，做完才送 | opencode 要在執行 |
  | Codex（對話沒開著） | 在背景執行 [`codex exec resume`](https://learn.chatgpt.com/docs/non-interactive-mode.md) | | 不會開視窗。沿用那個對話的權限，需要核准的動作會被擋下。Codex 只在 Git 專案的資料夾裡背景執行，其他資料夾會說明並請你按「開啟」。需要用 npm 安裝的 Codex 指令 |
  | Codex（對話開著） | [`codex queue`](https://learn.chatgpt.com/docs/developer-commands.md?surface=cli) 佇列，由開著它的 Codex 自己寫入 | 排隊，做完才送 | |
  | Antigravity 終端機版（`agy`） | 在背景執行 [`agy --conversation`](https://antigravity.google/docs/cli/headless/) | 不送，會說明 | 不會開視窗。會照你在 Antigravity 的設定改檔案和執行指令，沒有允許的動作會被擋下 |
  | Antigravity 桌面版 | 不能傳，請按「開啟」，在 Antigravity 回覆 | | 沒有官方方式。`agy` 也讀不到桌面版的對話 |
  | Claude 終端機版（已關閉） | 在背景執行 [`claude -p --resume`](https://code.claude.com/docs/en/headless.md) | 不送，會說明 | 不會開視窗。需要核准的動作會被擋下。開頭是 `/`、`!`、`#` 的文字不能傳。用的是[訂閱方案的額度](https://support.claude.com/en/articles/15036540-use-the-claude-agent-sdk-with-your-claude-plan)，不會用 API 金鑰計費 |
  | Claude 桌面版 | 不能傳，請按「開啟」 | | 沒有正式的方法；另外接續會有兩個程式同時寫同一份紀錄 |

  | 工具 | 傳圖片 | 看圖片 |
  |---|---|---|
  | opencode | 可以，執行中會排隊 | 可以 |
  | Codex | 對話沒開著時可以（`codex exec resume --image`，寫在指令自己的說明裡）。開著或執行中不行，因為 `codex queue` 只收文字 | 可以 |
  | Claude 終端機版（已關閉） | 可以，圖片用 `@"檔案位置"` 附上 | 可以 |
  | Claude 桌面版 | 不能 | 可以 |
  | Antigravity 終端機版（`agy`） | 可以，圖片用 `@"檔案位置"` 附上 | 可以 |
  | Antigravity 桌面版 | 不能 | 可以 |

  傳出去的圖片會複製一份到 `data/images/`。讀圖片的網址只認得那個對話紀錄裡的圖片，不接受檔案路徑。

  背景執行時，做完之前不能再傳或開啟同一個對話；重新啟動伺服器會中斷還沒做完的背景工作。

  同一次傳送有固定編號，斷線後重按只會確認結果，不會重複送出（伺服器在 30 分鐘內記得；重新啟動後就不記得了）。顯示「不確定有沒有送出」時，請先看對話再決定要不要重傳。程式在 `src/session-send.mjs`。
- **請 AI 操作 opencode**：在聊天室說「@claude 開一個 opencode session，叫它跑測試」。AI 只碰得到這間聊天室開的 session，opencode 要求核准時仍由你在 opencode 回答。
- **複製加入指令**：在「邀請 AI」選單裡，可以自己貼到任何 AI 的對話。按下時，如果專案資料夾還沒有聊天室設定，會幫 Claude（`.mcp.json`）和 Codex（`.codex/config.toml`）加上，原有的設定不會動；用「邀請 AI」開 Claude 或 GPT 時也會。這兩個 App 只在開新對話時讀設定，所以要貼到**之後新開的對話**，第一次還要在 App 裡同意使用。設定裡有這台電腦的路徑，所以新建的檔案會列進這份 git 的 `.git/info/exclude`，不會被提交。程式在 `src/project-connect.mjs`。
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
