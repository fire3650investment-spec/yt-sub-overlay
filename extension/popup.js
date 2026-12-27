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

    const IMG_SKIP_RE = /(favicon|sprite|pixel|spacer|blank\.gif|1x1|doubleclick|gravatar|avatar|emoji|icon[-_]?|logo[-_]?small)/i;

    const pickFromSrcset = (srcset) => {
      if (!srcset) return "";
      let bestUrl = "";
      let bestScore = -1;
      for (const part of srcset.split(",")) {
        const segs = part.trim().split(/\s+/);
        const u = segs[0];
        if (!u || u.startsWith("data:")) continue;
        const desc = segs[1] || "";
        const m = desc.match(/^(\d+(?:\.\d+)?)(w|x)$/i);
        const score = m ? parseFloat(m[1]) * (m[2].toLowerCase() === "x" ? 1000 : 1) : 100;
        if (score >= bestScore) {
          bestScore = score;
          bestUrl = u;
        }
      }
      return bestUrl;
    };

    const resolveImgUrl = (img) => {
      if (!img) return "";
      const candidates = [
        pickFromSrcset(img.getAttribute("data-srcset")),
        pickFromSrcset(img.getAttribute("srcset")),
        img.getAttribute("data-src"),
        img.getAttribute("data-lazy-src"),
        img.getAttribute("data-original"),
        img.getAttribute("data-url"),
        img.currentSrc,
        img.getAttribute("src"),
      ];
      for (const raw of candidates) {
        const s = String(raw || "").trim();
        if (!s || s.startsWith("data:") || s.startsWith("blob:")) continue;
        try {
          const abs = new URL(s, location.href).href;
          if (!/^https?:\/\//i.test(abs)) continue;
          if (/\.svg(\?|$)/i.test(abs)) continue;
          if (IMG_SKIP_RE.test(abs)) continue;
          const wAttr = Number(img.getAttribute("width")) || img.naturalWidth || 0;
          const hAttr = Number(img.getAttribute("height")) || img.naturalHeight || 0;
          if ((wAttr > 0 && wAttr < 100) || (hAttr > 0 && hAttr < 80)) continue;
          return abs;
        } catch (_) {}
      }
      return "";
    };

    const formatImgMarker = (img, figCaptionText = "") => {
      const url = resolveImgUrl(img);
      if (!url) return "";
      const cap = (figCaptionText || img.getAttribute("alt") || "").replace(/\s+/g, " ").replace(/\|/g, "/").trim();
      const usefulCap = cap && cap.length >= 3 && !/\.(jpe?g|png|webp|gif)$/i.test(cap) ? cap : "";
      return usefulCap ? `[IMG] ${url} | ${usefulCap}` : `[IMG] ${url}`;
    };

    const cleanParagraphs = (list) => {
      const seen = new Set();
      const seenImgs = new Set();
      const out = [];
      for (const raw of list) {
        const text = String(raw || "").replace(/\s+/g, " ").trim();
        if (!text) continue;
        if (text.startsWith("[IMG] ")) {
          const urlKey = text.slice(6).split(" | ")[0].trim();
          if (!urlKey || seenImgs.has(urlKey)) continue;
          seenImgs.add(urlKey);
          out.push(text);
          continue;
        }
        if (text.length < 12) continue;
        if (NOISE_RE.test(text)) continue;
        if (seen.has(text)) continue;
        seen.add(text);
        out.push(text);
      }
      return out;
    };

    // 策略 A：Mozilla Readability（與瀏覽器閱讀模式相同核心演算法，保留正文圖片位置）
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
          const blocks = tmp.querySelectorAll("p, h2, h3, h4, blockquote, li, figure, img");
          const rawList = [];
          for (const el of blocks) {
            if (el.tagName === "BLOCKQUOTE" && el.querySelector("p")) continue;
            if (el.tagName === "FIGURE") {
              const figCap = (el.querySelector("figcaption")?.textContent || "").replace(/\s+/g, " ").trim();
              const imgs = el.querySelectorAll("img");
              for (const im of imgs) {
                const marker = formatImgMarker(im, figCap);
                if (marker) rawList.push(marker);
              }
              continue;
            }
            if (el.tagName === "IMG") {
              if (el.closest("figure")) continue;
              const marker = formatImgMarker(el);
              if (marker) rawList.push(marker);
              continue;
            }
            if (el.closest("figcaption")) continue;
            const t = (el.textContent || "").replace(/\s+/g, " ").trim();
            if (t) rawList.push(t);
          }
          readabilityParas = cleanParagraphs(rawList);
        }
      }
    } catch (_) {}

    // 策略 B：專門補捉現代新聞與評測網站（保留正文圖片與段落順序）
    let testIdParas = [];
    try {
      const nodes = document.querySelectorAll(
        '[data-testid^="paragraph-"], [data-testid="ArticleBody"] p, [data-testid="ArticleBody"] h2, [data-testid="ArticleBody"] h3, [data-testid="ArticleBody"] figure, [data-testid="ArticleBody"] img, article [data-testid^="Heading"], article p, article h2, article h3, article figure, article img'
      );
      const rawList = [];
      for (const node of nodes) {
        if (node.closest("nav, footer, aside, header, form, [role='navigation'], [aria-hidden='true']")) {
          continue;
        }
        if (node.tagName === "FIGURE") {
          const figCap = (node.querySelector("figcaption")?.textContent || "").replace(/\s+/g, " ").trim();
          for (const im of node.querySelectorAll("img")) {
            const marker = formatImgMarker(im, figCap);
            if (marker) rawList.push(marker);
          }
          continue;
        }
        if (node.tagName === "IMG") {
          if (node.closest("figure")) continue;
          const marker = formatImgMarker(node);
          if (marker) rawList.push(marker);
          continue;
        }
        if (node.closest("figcaption")) continue;
        const t = (node.innerText || node.textContent || "").replace(/\s+/g, " ").trim();
        if (t.length >= 20) rawList.push(t);
      }
      testIdParas = cleanParagraphs(rawList);
    } catch (_) {}

    // 比較兩種策略的純文字總字數，取較完整的正文版本
    const textOnlyLen = (arr) => arr.filter((x) => !x.startsWith("[IMG] ")).join(" ").length;
    const rLen = textOnlyLen(readabilityParas);
    const tLen = textOnlyLen(testIdParas);
    const bestParagraphs = rLen >= tLen ? readabilityParas : testIdParas;
    const methodUsed = rLen >= tLen ? "Readability 閱讀模式" : "DOM 結構正文";
    const imageCount = bestParagraphs.filter((x) => x.startsWith("[IMG] ")).length;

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

    const wordCount = bestParagraphs
      .filter((x) => !x.startsWith("[IMG] "))
      .join(" ")
      .split(/\s+/)
      .filter(Boolean).length;

    return {
      title,
      source,
      publishedAt,
      url: canonical,
      paragraphs: bestParagraphs,
      wordCount,
      imageCount,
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
      const imgNote = art.imageCount ? `｜含 ${art.imageCount} 張圖片` : "";
      setStatus(
        `已擷取並複製到剪貼簿（${art.methodUsed}）\n來源：${art.source}｜${art.paragraphs.length} 段（約 ${art.wordCount} 字${imgNote}）\n請直接切回 Antigravity 按 Cmd+V 貼上送出即可。`,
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
