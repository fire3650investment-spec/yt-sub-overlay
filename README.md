# YouTube 自訂中文字幕（Antigravity 工作流）

這套專案讓你可以在 YouTube 網頁播放器中，**自動掛載 Antigravity 翻譯的繁體中文字幕**（也支援隨時拖曳任何 `.srt` / `.vtt` 字幕檔）。

## 專案結構

- `extension/`：Chrome 擴充功能本體
  - `manifest.json`、`content.js`、`styles.css`、`popup.html`
  - `subtitles/`：存放翻譯完成的字幕（檔名格式：`<VIDEO_ID>.zh-TW.srt`）
- `scripts/fetch_subs.py`：自動從 YouTube 下載並清理滾動重複行的英文字幕腳本
- `raw/`：暫存清理後的英文原版字幕（`<VIDEO_ID>.en.srt`）

## 一次性安裝 Chrome 擴充功能

1. 在 Chrome 網址列輸入 `chrome://extensions/` 並按 Enter。
2. 開啟右上角的「**開發人員模式**」。
3. 點擊左上角的「**載入未封裝項目**」。
4. 選擇資料夾：`/Users/ycchen/yt-sub-overlay/extension`。

## 日常使用方式

### 1. 觀看已翻譯好的影片
直接打開 YouTube 影片頁面（例如 `https://www.youtube.com/watch?v=JofHdERwbYM`）：
- 擴充功能會自動偵測影片 ID，讀取 `extension/subtitles/<VIDEO_ID>.zh-TW.srt` 並顯示繁體中文字幕。
- 點擊 YouTube 播放器右下角的「**中**」按鈕，可以：
  - 開關字幕顯示
  - 調整字體大小（`A-` / `A+`）
  - 微調時間軸（`-0.5s` / `+0.5s`）
  - 手動選擇其他 `.srt` / `.vtt` 檔案（也可直接把字幕檔拖曳進影片畫面）

### 2. 之後想翻譯同一頻道的新影片
只要直接把新的 YouTube 網址貼給 Antigravity 並說：「幫我翻譯這部影片的字幕到 `yt-sub-overlay`」，Antigravity 就會自動：
1. 執行 `python3 /Users/ycchen/yt-sub-overlay/scripts/fetch_subs.py "<URL>"`
2. 翻譯成繁體中文並存入 `/Users/ycchen/yt-sub-overlay/extension/subtitles/<VIDEO_ID>.zh-TW.srt`
3. 你只需重新整理 YouTube 頁面，字幕就會自動出現（**不需要重新安裝擴充功能**）。
