# AI Pixel Office 桌面版

這是較早的 WebView2 版本，主要的桌面版在 `native/`。

先在專案根目錄用 PowerShell 執行 `& .\desktop\build.ps1` 建置，再於 Windows x64 雙擊 `PixelOffice.exe`。請保留整個專案目錄和同層 DLL。啟動需要 WebView2 Runtime、Node.js 及已安裝的專案依賴。首次安裝專案時，請在根目錄執行 `npm install`。

程式會檢查本機 3456 埠。若此專案已啟動，就沿用原本的伺服器。若無服務，就在背景啟動 Node.js。關閉視窗後伺服器仍會運作，讓其他 MCP 用戶端保持連線。聊天資料沿用專案的 `data` 目錄。

搬移目錄後請直接使用 EXE 並重建捷徑。若要自行管理伺服器的生命週期，可先在專案根目錄執行 `npm start`，用完在該終端按 Ctrl+C。

## 開發與測試

關閉桌面視窗後，在專案根目錄用 PowerShell 執行 `& .\desktop\build.ps1`。建置使用 .NET Framework 4.x 的 C# 編譯器，並核對 WebView2 SDK 的 SHA-256。

執行 `(Start-Process .\desktop\PixelOffice.exe -ArgumentList '--check' -PassThru -Wait).ExitCode` 可在隱藏視窗測試連線。回傳 0 表示 WebSocket 已連上且已取得辦公室狀態，1 表示連線失敗，2 表示已有桌面視窗。
