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

  // 在已注入 Mozilla Readability.js 的分頁中執行：完整比照瀏覽器閱讀模式抽取正文
  function extractWithReadability() {
    const getMeta = (selectors) => {
      for (const sel of selectors) {
        const el = document.querySelector(sel);
        const val = el?.getAttribute("content") || el?.textContent;
        if (val && val.trim()) return val.trim();
      }
      return "";
    };

    const NOISE_RE =
      /^(Sign up|Subscribe|Advertisement|Sponsored|Reporting by|Editing by|Our Standards:|Read more:|Follow us|Share this|Copyright|All rights reserved|Get the latest|The Reuters Daily Briefing|Purchase Licensing Rights)/i;

    const cleanParagraphs = (list) => {
      const seen = new Set();
      const out = [];
      for (const raw of list) {
        const text = String(raw || "").replace(/\s+/g, " ").trim();
        if (!text || text.length < 12) continue;
        if (NOISE_RE.test(text)) continue;
        if (seen.has(text)) continue;
        seen.add(text);
        out.push(text);
      }
      return out;
    };

    // 策略 A：Mozilla Readability（與瀏覽器閱讀模式相同核心演算法）
    let readabilityParas = [];
    let readTitle = "";
    let readSiteName = "";
    try {
      if (typeof Readability === "function") {
        const docClone = document.cloneNode(true);
        const parsed = new Readability(docClone, { charThreshold: 120 }).parse();
        if (parsed?.content) {
          readTitle = (parsed.title || "").trim();
          readSiteName = (parsed.siteName || "").trim();
          const tmp = document.createElement("div");
          tmp.innerHTML = parsed.content;
          const blocks = tmp.querySelectorAll("p, h2, h3, h4, blockquote, li");
          const rawList = [];
          for (const el of blocks) {
            // 若父元素已在 blocks 內（如 blockquote 裡的 p），避免重複抓
            if (el.tagName === "BLOCKQUOTE" && el.querySelector("p")) continue;
            const t = (el.textContent || "").replace(/\s+/g, " ").trim();
            if (t) rawList.push(t);
          }
          readabilityParas = cleanParagraphs(rawList);
        }
      }
    } catch (_) {}

    // 策略 B：專門補捉現代新聞網站（如 Reuters 使用 div[data-testid^="paragraph-"]）
    let testIdParas = [];
    try {
      const nodes = document.querySelectorAll(
        '[data-testid^="paragraph-"], [data-testid="ArticleBody"] p, [data-testid="ArticleBody"] h2, [data-testid="ArticleBody"] h3, article [data-testid^="Heading"], article p, article h2, article h3'
      );
      const rawList = [];
      for (const node of nodes) {
        if (node.closest("nav, footer, aside, header, form, [role='navigation'], [aria-hidden='true']")) {
          continue;
        }
        const t = (node.innerText || node.textContent || "").replace(/\s+/g, " ").trim();
        if (t.length >= 20) rawList.push(t);
      }
      testIdParas = cleanParagraphs(rawList);
    } catch (_) {}

    // 比較兩種策略的總字數，取較完整的正文版本
    const rLen = readabilityParas.join(" ").length;
    const tLen = testIdParas.join(" ").length;
    const bestParagraphs = rLen >= tLen ? readabilityParas : testIdParas;
    const methodUsed = rLen >= tLen ? "Readability 閱讀模式" : "DOM 結構正文";

    const title =
      readTitle ||
      getMeta(['meta[property="og:title"]', 'meta[name="twitter:title"]', "article h1", "main h1", "h1"]) ||
      document.title.trim();

    let source =
      readSiteName || getMeta(['meta[property="og:site_name"]', 'meta[name="application-name"]']);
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

    const wordCount = bestParagraphs.join(" ").split(/\s+/).filter(Boolean).length;

    return {
      title,
      source,
      publishedAt,
      url: canonical,
      paragraphs: bestParagraphs,
      wordCount,
      methodUsed,
    };
  }

  function buildPromptText(art) {
    const body = art.paragraphs.map((p, i) => `${i + 1}. ${p}`).join("\n\n");
    return [
      "請將以下英文文章翻譯成繁體中文雙語精讀文章（含 30 秒重點摘要與逐段中英對照），加入 yt-sub-overlay 加密文章庫並同步上線：",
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
    setStatus("正在以閱讀模式擷取本頁完整文章...");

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

      // 先注入 Mozilla Readability.js，再執行閱讀模式正文萃取
      await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        files: ["Readability.js"],
      });

      const results = await chrome.scripting.executeScript({
        target: { tabId: tab.id },
        func: extractWithReadability,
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
        `✅ 已擷取並複製到剪貼簿！（${art.methodUsed}）\n來源：${art.source}｜${art.paragraphs.length} 段（約 ${art.wordCount} 字）\n請直接切回 Antigravity 按 Cmd+V 貼上送出即可。`,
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
