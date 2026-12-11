(() => {
  "use strict";

  const clipBtn = document.getElementById("clip-btn");
  const downloadBtn = document.getElementById("download-btn");
  const statusEl = document.getElementById("status");
  let lastExtracted = null;

  function setStatus(msg, cls = "") {
    statusEl.textContent = msg;
    statusEl.className = cls;
  }

  // 此函式會被注入至使用者目前瀏覽的分頁中執行
  function extractPageArticle() {
    const getMeta = (selectors) => {
      for (const sel of selectors) {
        const el = document.querySelector(sel);
        const val = el?.getAttribute("content") || el?.textContent;
        if (val && val.trim()) return val.trim();
      }
      return "";
    };

    const title =
      getMeta(['meta[property="og:title"]', 'meta[name="twitter:title"]', "article h1", "main h1", "h1"]) ||
      document.title.trim();

    let source = getMeta(['meta[property="og:site_name"]', 'meta[name="application-name"]']);
    if (!source) {
      const host = location.hostname.replace(/^www\./, "");
      source = host.split(".")[0];
      source = source.charAt(0).toUpperCase() + source.slice(1);
    }

    let publishedAt = getMeta([
      'meta[property="article:published_time"]',
      'meta[name="pubdate"]',
      'meta[name="publishdate"]',
      'meta[name="DC.date.issued"]',
      "time[datetime]",
    ]);
    if (publishedAt) {
      const m = publishedAt.match(/\d{4}-\d{2}-\d{2}/);
      publishedAt = m ? m[0] : publishedAt.slice(0, 10);
    } else {
      const urlDate = location.href.match(/(\d{4}-\d{2}-\d{2})/);
      publishedAt = urlDate ? urlDate[1] : new Date().toISOString().slice(0, 10);
    }

    const canonical =
      document.querySelector('link[rel="canonical"]')?.getAttribute("href") || location.href;

    // 找出最可能包含正文的主容器
    const candidates = [
      document.querySelector('[data-testid="ArticleBody"]'),
      document.querySelector("article"),
      document.querySelector('[role="main"]'),
      document.querySelector("main"),
      document.body,
    ].filter(Boolean);

    const NOISE_RE =
      /^(Sign up|Subscribe|Advertisement|Sponsored|Reporting by|Editing by|Our Standards:|Read more:|Follow us|Share this|Copyright|All rights reserved|Get the latest)/i;

    let bestParagraphs = [];

    for (const root of candidates) {
      const nodes = root.querySelectorAll("p, h2, h3, blockquote");
      const seen = new Set();
      const paras = [];

      for (const node of nodes) {
        // 排除位於 nav / footer / aside / header / form 內的雜訊
        if (node.closest("nav, footer, aside, header, form, [role='navigation'], [aria-hidden='true']")) {
          continue;
        }
        const text = (node.innerText || node.textContent || "").replace(/\s+/g, " ").trim();
        if (!text) continue;

        const tag = node.tagName.toLowerCase();
        const minLen = tag === "h2" || tag === "h3" ? 12 : 35;
        if (text.length < minLen) continue;
        if (NOISE_RE.test(text)) continue;
        if (seen.has(text)) continue;

        seen.add(text);
        paras.push(text);
      }

      if (paras.length > bestParagraphs.length) {
        bestParagraphs = paras;
      }
      // 若已在 article 或 ArticleBody 找到足夠正文，直接採用
      if (bestParagraphs.length >= 4 && root !== document.body) {
        break;
      }
    }

    const wordCount = bestParagraphs.join(" ").split(/\s+/).filter(Boolean).length;

    return {
      title,
      source,
      publishedAt,
      url: canonical,
      paragraphs: bestParagraphs,
      wordCount,
    };
  }

  function buildPromptText(art) {
    const body = art.paragraphs.map((p, i) => `${i + 1}. ${p}`).join("\n\n");
    return [
      "請將以下英文文章翻譯成繁體中文雙語精讀文章（含 30 秒重點摘要與逐段中英對照），加入 yt-sub-overlay 文章庫並同步上線：",
      "",
      `標題：${art.title}`,
      `來源：${art.source}`,
      `日期：${art.publishedAt}`,
      `網址：${art.url}`,
      "",
      "---",
      body,
    ].join("\n");
  }

  clipBtn.addEventListener("click", async () => {
    clipBtn.disabled = true;
    setStatus("正在擷取本頁文章內文...");

    try {
      const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
      if (!tab?.id) {
        setStatus("找不到目前的分頁。", "err");
        clipBtn.disabled = false;
        return;
      }
      if (!/^https?:\/\//i.test(tab.url || "")) {
        setStatus("此頁面不是一般網頁（需為 http/https 網頁）。", "err");
        clipBtn.disabled = false;
        return;
      }

      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: extractPageArticle,
      });

      const art = results?.[0]?.result;
      if (!art || !art.paragraphs?.length) {
        setStatus("未能從本頁擷取到文章正文（可能尚未載入完成或為特殊版面）。", "err");
        clipBtn.disabled = false;
        return;
      }

      lastExtracted = art;
      const promptText = buildPromptText(art);
      await navigator.clipboard.writeText(promptText);

      downloadBtn.style.display = "block";
      setStatus(
        `✅ 已擷取並複製到剪貼簿！\n來源：${art.source}｜${art.paragraphs.length} 段（約 ${art.wordCount} 字）\n請直接切回 Antigravity 按 Cmd+V 貼上送出即可。`,
        "ok"
      );
    } catch (err) {
      setStatus(`擷取失敗：${err?.message || err}`, "err");
    } finally {
      clipBtn.disabled = false;
    }
  });

  downloadBtn.addEventListener("click", () => {
    if (!lastExtracted) return;
    const slug = (lastExtracted.title || "article")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-|-$/g, "")
      .slice(0, 48);
    const filename = `${lastExtracted.publishedAt}-${slug || "clip"}.raw.json`;
    const blob = new Blob([JSON.stringify(lastExtracted, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
})();
