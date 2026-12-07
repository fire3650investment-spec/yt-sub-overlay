(() => {
  "use strict";

  const state = {
    videoId: null,
    zhCues: [],
    enCues: [],
    enabled: true,
    mode: "bilingual", // "bilingual" | "zh" | "en"
    fontSize: 24,
    offsetSec: 0,
    sourceLabel: "尚未載入字幕",
    lastRenderKey: "",
  };

  let videoEl = null;
  let playerEl = null;
  let subContainer = null;
  let subTextEl = null;
  let toastEl = null;
  let toastTimer = null;
  let panelEl = null;
  let statusEl = null;
  let toggleBtn = null;
  let dropHintEl = null;

  function loadSettings() {
    if (!chrome.storage?.local) return;
    chrome.storage.local.get(["agFontSize", "agEnabled", "agMode"], (res) => {
      if (typeof res.agFontSize === "number") {
        state.fontSize = res.agFontSize;
        applyFontSize();
      }
      if (typeof res.agEnabled === "boolean") {
        state.enabled = res.agEnabled;
      }
      if (res.agMode === "bilingual" || res.agMode === "zh" || res.agMode === "en") {
        state.mode = res.agMode;
      }
      updateModeUI();
      updateToggleUI();
      renderCurrentSubtitle();
    });
  }

  function saveSettings() {
    if (!chrome.storage?.local) return;
    chrome.storage.local.set({
      agFontSize: state.fontSize,
      agEnabled: state.enabled,
      agMode: state.mode,
    });
  }

  function getVideoId() {
    const url = new URL(window.location.href);
    if (url.pathname === "/watch") {
      return url.searchParams.get("v");
    }
    const shortsMatch = url.pathname.match(/^\/shorts\/([A-Za-z0-9_-]{11})/);
    if (shortsMatch) return shortsMatch[1];
    return null;
  }

  function parseTimestamp(ts) {
    const parts = ts.trim().replace(",", ".").split(":");
    if (parts.length === 3) {
      return parseInt(parts[0], 10) * 3600 + parseInt(parts[1], 10) * 60 + parseFloat(parts[2]);
    }
    if (parts.length === 2) {
      return parseInt(parts[0], 10) * 60 + parseFloat(parts[1]);
    }
    return parseFloat(parts[0]) || 0;
  }

  function parseSubtitle(text) {
    const normalized = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").replace(/\r/g, "\n");
    const blocks = normalized.split(/\n{2,}/);
    const cues = [];
    const timeRegex = /(\d{1,2}:\d{2}:\d{2}[.,]\d{3}|\d{1,2}:\d{2}[.,]\d{3})\s*-->\s*(\d{1,2}:\d{2}:\d{2}[.,]\d{3}|\d{1,2}:\d{2}[.,]\d{3})/;

    for (const block of blocks) {
      const lines = block.split("\n").map((l) => l.trim()).filter(Boolean);
      if (!lines.length) continue;

      let timeLineIdx = -1;
      for (let i = 0; i < lines.length; i++) {
        if (timeRegex.test(lines[i])) {
          timeLineIdx = i;
          break;
        }
      }
      if (timeLineIdx === -1) continue;

      const m = lines[timeLineIdx].match(timeRegex);
      const start = parseTimestamp(m[1]);
      const end = parseTimestamp(m[2]);
      const content = lines
        .slice(timeLineIdx + 1)
        .join("\n")
        .replace(/<[^>]+>/g, "")
        .trim();

      if (content) {
        cues.push({ start, end, text: content });
      }
    }

    cues.sort((a, b) => a.start - b.start);
    return cues;
  }

  function findActiveText(cues, t) {
    if (!cues.length) return "";
    let lo = 0;
    let hi = cues.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (cues[mid].start <= t) {
        lo = mid + 1;
      } else {
        hi = mid - 1;
      }
    }

    const matched = [];
    for (let i = Math.max(0, hi - 3); i <= Math.min(cues.length - 1, hi + 1); i++) {
      const cue = cues[i];
      if (t >= cue.start && t <= cue.end) {
        matched.push(cue.text);
      }
    }
    return matched.join("\n");
  }

  function hasAnyCues() {
    return state.zhCues.length > 0 || state.enCues.length > 0;
  }

  function showToast(msg) {
    if (!toastEl) return;
    toastEl.textContent = msg;
    toastEl.classList.add("show");
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => {
      toastEl?.classList.remove("show");
    }, 3000);
  }

  function applyFontSize() {
    if (subContainer) {
      subContainer.style.setProperty("--ag-sub-font-size", `${state.fontSize}px`);
    }
    const label = panelEl?.querySelector("#ag-font-val");
    if (label) label.textContent = `${state.fontSize}px`;
  }

  function updateOffsetUI() {
    const label = panelEl?.querySelector("#ag-offset-val");
    if (label) {
      const sign = state.offsetSec > 0 ? "+" : "";
      label.textContent = `${sign}${state.offsetSec.toFixed(1)}s`;
    }
  }

  function updateStatusUI() {
    if (statusEl) {
      statusEl.textContent = state.sourceLabel;
    }
  }

  function updateModeUI() {
    if (!panelEl) return;
    panelEl.querySelectorAll("[data-ag-mode]").forEach((btn) => {
      btn.classList.toggle("ag-selected", btn.dataset.agMode === state.mode);
    });
    if (toggleBtn) {
      toggleBtn.textContent = state.mode === "bilingual" ? "雙" : state.mode === "en" ? "EN" : "中";
    }
  }

  function updateToggleUI() {
    if (toggleBtn) {
      toggleBtn.classList.toggle("ag-active", state.enabled && hasAnyCues());
    }
    if (subContainer) {
      subContainer.style.display = state.enabled ? "block" : "none";
    }
    const switchBtn = panelEl?.querySelector("#ag-toggle-enable");
    if (switchBtn) {
      switchBtn.textContent = state.enabled ? "顯示中" : "已隱藏";
    }
  }

  function renderCurrentSubtitle() {
    if (!subTextEl || !videoEl || !state.enabled || !hasAnyCues()) {
      if (subTextEl && state.lastRenderKey !== "") {
        subTextEl.innerHTML = "";
        state.lastRenderKey = "";
      }
      return;
    }

    const t = videoEl.currentTime + state.offsetSec;
    const showZh = state.mode === "bilingual" || state.mode === "zh";
    const showEn = state.mode === "bilingual" || state.mode === "en";

    const zhText = showZh ? findActiveText(state.zhCues, t) : "";
    const enText = showEn ? findActiveText(state.enCues, t) : "";

    const renderKey = `${state.mode}||${zhText}||${enText}`;
    if (renderKey === state.lastRenderKey) return;
    state.lastRenderKey = renderKey;

    subTextEl.innerHTML = "";
    if (zhText) {
      const zhDiv = document.createElement("div");
      zhDiv.className = "ag-sub-zh";
      zhDiv.textContent = zhText;
      subTextEl.appendChild(zhDiv);
    }
    if (enText) {
      const enDiv = document.createElement("div");
      enDiv.className = "ag-sub-en";
      enDiv.textContent = enText;
      subTextEl.appendChild(enDiv);
    }
  }

  async function fetchFirstAvailable(relPaths) {
    for (const relPath of relPaths) {
      try {
        const url = chrome.runtime.getURL(relPath);
        const resp = await fetch(url);
        if (resp.ok) {
          const text = await resp.text();
          const parsed = parseSubtitle(text);
          if (parsed.length > 0) {
            return { fileName: relPath.split("/").pop(), cues: parsed };
          }
        }
      } catch (_) {
        // 找不到該檔案，嘗試下一個候選名稱
      }
    }
    return null;
  }

  async function tryAutoLoadSubtitle(videoId) {
    state.zhCues = [];
    state.enCues = [];
    state.offsetSec = 0;
    state.lastRenderKey = "";
    if (subTextEl) subTextEl.innerHTML = "";
    updateOffsetUI();

    if (!videoId) {
      state.sourceLabel = "目前不在影片頁面";
      updateStatusUI();
      updateToggleUI();
      return;
    }

    const [zhRes, enRes] = await Promise.all([
      fetchFirstAvailable([
        `subtitles/${videoId}.zh-TW.srt`,
        `subtitles/${videoId}.zh-TW.vtt`,
        `subtitles/${videoId}.srt`,
        `subtitles/${videoId}.vtt`,
      ]),
      fetchFirstAvailable([
        `subtitles/${videoId}.en.srt`,
        `subtitles/${videoId}.en.vtt`,
      ]),
    ]);

    if (zhRes) state.zhCues = zhRes.cues;
    if (enRes) state.enCues = enRes.cues;

    if (zhRes && enRes) {
      state.enabled = true;
      state.sourceLabel = `已自動載入雙語：中(${zhRes.cues.length}) + 英(${enRes.cues.length})`;
      updateStatusUI();
      updateToggleUI();
      renderCurrentSubtitle();
      showToast(`已自動載入中英雙語字幕（${zhRes.cues.length} 句）`);
      return;
    }

    if (zhRes) {
      state.enabled = true;
      state.sourceLabel = `已自動載入：${zhRes.fileName} (${zhRes.cues.length} 句)`;
      updateStatusUI();
      updateToggleUI();
      renderCurrentSubtitle();
      showToast(`已自動載入繁中字幕（${zhRes.cues.length} 句）`);
      return;
    }

    if (enRes) {
      state.enabled = true;
      state.sourceLabel = `已自動載入英文字幕：${enRes.fileName} (${enRes.cues.length} 句)`;
      updateStatusUI();
      updateToggleUI();
      renderCurrentSubtitle();
      showToast(`已自動載入英文字幕（${enRes.cues.length} 句）`);
      return;
    }

    state.sourceLabel = `找不到 ${videoId} 的字幕（可手動載入或拖曳 .srt）`;
    updateStatusUI();
    updateToggleUI();
  }

  function loadSubtitleFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = (e) => {
      const text = String(e.target?.result || "");
      const parsed = parseSubtitle(text);
      if (!parsed.length) {
        showToast("無法解析字幕檔，請確認為 .srt 或 .vtt 格式");
        return;
      }
      const isEnglishFile = /\.en\.(srt|vtt)$/i.test(file.name);
      if (isEnglishFile) {
        state.enCues = parsed;
      } else {
        state.zhCues = parsed;
      }
      state.enabled = true;
      state.offsetSec = 0;
      state.lastRenderKey = "";
      state.sourceLabel = `已手動載入：${file.name} (${parsed.length} 句)`;
      updateOffsetUI();
      updateStatusUI();
      updateToggleUI();
      renderCurrentSubtitle();
      showToast(`已載入字幕：${file.name}（${parsed.length} 句）`);
    };
    reader.readAsText(file, "utf-8");
  }

  function createUI(player) {
    if (player.querySelector("#ag-sub-container")) return;

    subContainer = document.createElement("div");
    subContainer.id = "ag-sub-container";
    subTextEl = document.createElement("div");
    subTextEl.id = "ag-sub-text";
    subContainer.appendChild(subTextEl);
    player.appendChild(subContainer);

    toastEl = document.createElement("div");
    toastEl.id = "ag-sub-toast";
    player.appendChild(toastEl);

    dropHintEl = document.createElement("div");
    dropHintEl.id = "ag-drop-hint";
    dropHintEl.textContent = "放開滑鼠以載入 .srt / .vtt 字幕檔";
    player.appendChild(dropHintEl);

    const fileInput = document.createElement("input");
    fileInput.type = "file";
    fileInput.accept = ".srt,.vtt";
    fileInput.style.display = "none";
    fileInput.addEventListener("change", (e) => {
      const file = e.target.files?.[0];
      if (file) loadSubtitleFile(file);
      fileInput.value = "";
    });
    player.appendChild(fileInput);

    panelEl = document.createElement("div");
    panelEl.id = "ag-sub-panel";
    panelEl.innerHTML = `
      <div class="ag-panel-header">
        <span>Antigravity 雙語字幕</span>
        <button class="ag-mini-btn" id="ag-toggle-enable">顯示中</button>
      </div>
      <div class="ag-panel-status" id="ag-panel-status">尚未載入字幕</div>
      <div class="ag-panel-row">
        <span>顯示模式</span>
        <div class="ag-btn-group">
          <button class="ag-mini-btn" data-ag-mode="bilingual">雙語</button>
          <button class="ag-mini-btn" data-ag-mode="zh">僅中</button>
          <button class="ag-mini-btn" data-ag-mode="en">僅英</button>
        </div>
      </div>
      <div class="ag-panel-row">
        <span>字體大小：<strong id="ag-font-val">${state.fontSize}px</strong></span>
        <div class="ag-btn-group">
          <button class="ag-mini-btn" id="ag-font-dec">A-</button>
          <button class="ag-mini-btn" id="ag-font-inc">A+</button>
        </div>
      </div>
      <div class="ag-panel-row">
        <span>時間微調：<strong id="ag-offset-val">0.0s</strong></span>
        <div class="ag-btn-group">
          <button class="ag-mini-btn" id="ag-off-dec">-0.5s</button>
          <button class="ag-mini-btn" id="ag-off-reset">0</button>
          <button class="ag-mini-btn" id="ag-off-inc">+0.5s</button>
        </div>
      </div>
      <button class="ag-primary-btn" id="ag-pick-file">選擇本機 .srt / .vtt 字幕</button>
    `;
    player.appendChild(panelEl);

    statusEl = panelEl.querySelector("#ag-panel-status");

    panelEl.addEventListener("click", (e) => e.stopPropagation());

    panelEl.querySelector("#ag-toggle-enable").addEventListener("click", () => {
      state.enabled = !state.enabled;
      saveSettings();
      updateToggleUI();
      renderCurrentSubtitle();
    });

    panelEl.querySelectorAll("[data-ag-mode]").forEach((btn) => {
      btn.addEventListener("click", () => {
        state.mode = btn.dataset.agMode;
        state.lastRenderKey = "";
        saveSettings();
        updateModeUI();
        renderCurrentSubtitle();
      });
    });

    panelEl.querySelector("#ag-font-dec").addEventListener("click", () => {
      state.fontSize = Math.max(14, state.fontSize - 2);
      applyFontSize();
      saveSettings();
    });

    panelEl.querySelector("#ag-font-inc").addEventListener("click", () => {
      state.fontSize = Math.min(48, state.fontSize + 2);
      applyFontSize();
      saveSettings();
    });

    panelEl.querySelector("#ag-off-dec").addEventListener("click", () => {
      state.offsetSec = Math.round((state.offsetSec - 0.5) * 10) / 10;
      updateOffsetUI();
      renderCurrentSubtitle();
    });

    panelEl.querySelector("#ag-off-inc").addEventListener("click", () => {
      state.offsetSec = Math.round((state.offsetSec + 0.5) * 10) / 10;
      updateOffsetUI();
      renderCurrentSubtitle();
    });

    panelEl.querySelector("#ag-off-reset").addEventListener("click", () => {
      state.offsetSec = 0;
      updateOffsetUI();
      renderCurrentSubtitle();
    });

    panelEl.querySelector("#ag-pick-file").addEventListener("click", () => {
      fileInput.click();
    });

    let dragCounter = 0;
    player.addEventListener("dragenter", (e) => {
      if (e.dataTransfer?.types?.includes("Files")) {
        e.preventDefault();
        dragCounter++;
        dropHintEl.classList.add("active");
      }
    });
    player.addEventListener("dragover", (e) => {
      if (e.dataTransfer?.types?.includes("Files")) {
        e.preventDefault();
      }
    });
    player.addEventListener("dragleave", () => {
      dragCounter = Math.max(0, dragCounter - 1);
      if (dragCounter === 0) dropHintEl.classList.remove("active");
    });
    player.addEventListener("drop", (e) => {
      dragCounter = 0;
      dropHintEl.classList.remove("active");
      const file = e.dataTransfer?.files?.[0];
      if (file && /\.(srt|vtt)$/i.test(file.name)) {
        e.preventDefault();
        e.stopPropagation();
        loadSubtitleFile(file);
      }
    });

    document.addEventListener("click", (e) => {
      if (panelEl?.classList.contains("open") && !panelEl.contains(e.target) && e.target !== toggleBtn) {
        panelEl.classList.remove("open");
      }
    });

    injectControlButton(player);
    applyFontSize();
    updateModeUI();
    updateToggleUI();
  }

  function injectControlButton(player) {
    const rightControls = player.querySelector(".ytp-right-controls");
    if (!rightControls || rightControls.querySelector(".ag-ytp-btn")) return;

    toggleBtn = document.createElement("button");
    toggleBtn.className = "ytp-button ag-ytp-btn";
    toggleBtn.title = "Antigravity 中英雙語字幕設定";
    toggleBtn.textContent = state.mode === "bilingual" ? "雙" : state.mode === "en" ? "EN" : "中";
    toggleBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      panelEl?.classList.toggle("open");
    });

    rightControls.insertBefore(toggleBtn, rightControls.firstChild);
    updateModeUI();
    updateToggleUI();
  }

  function bindVideo(video) {
    if (videoEl === video) return;
    if (videoEl) {
      videoEl.removeEventListener("timeupdate", renderCurrentSubtitle);
      videoEl.removeEventListener("seeked", renderCurrentSubtitle);
    }
    videoEl = video;
    videoEl.addEventListener("timeupdate", renderCurrentSubtitle);
    videoEl.addEventListener("seeked", renderCurrentSubtitle);
  }

  function checkAndInit() {
    const player = document.querySelector("#movie_player");
    const video = player?.querySelector("video");
    if (player && video) {
      playerEl = player;
      createUI(player);
      injectControlButton(player);
      bindVideo(video);

      const vid = getVideoId();
      if (vid && vid !== state.videoId) {
        state.videoId = vid;
        tryAutoLoadSubtitle(vid);
      }
    }
  }

  loadSettings();
  window.addEventListener("yt-navigate-finish", () => {
    setTimeout(checkAndInit, 300);
  });

  setInterval(checkAndInit, 1000);
  checkAndInit();
})();
