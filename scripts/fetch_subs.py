#!/usr/bin/env python3
"""
從 YouTube 擷取英文字幕並清理滾動重複行，產出乾淨的 SRT 檔供 Antigravity 翻譯。

用法：
  python3 scripts/fetch_subs.py "https://www.youtube.com/watch?v=JofHdERwbYM"
"""

import argparse
import html
import os
import re
import subprocess
import sys
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
RAW_DIR = BASE_DIR / "raw"
SUBS_DIR = BASE_DIR / "extension" / "subtitles"


def extract_video_id(url_or_id: str) -> str:
    url_or_id = url_or_id.strip()
    if re.fullmatch(r"[A-Za-z0-9_-]{11}", url_or_id):
        return url_or_id
    patterns = [
        r"(?:v=|/v/|youtu\.be/|/embed/|/shorts/)([A-Za-z0-9_-]{11})",
    ]
    for pat in patterns:
        m = re.search(pat, url_or_id)
        if m:
            return m.group(1)
    raise ValueError(f"無法從輸入解析 YouTube 影片 ID: {url_or_id}")


def parse_timestamp(ts: str) -> float:
    ts = ts.strip().replace(",", ".")
    parts = ts.split(":")
    if len(parts) == 3:
        h, m, s = parts
        return int(h) * 3600 + int(m) * 60 + float(s)
    if len(parts) == 2:
        m, s = parts
        return int(m) * 60 + float(s)
    return float(parts[0])


def format_timestamp(seconds: float) -> str:
    if seconds < 0:
        seconds = 0.0
    ms = int(round((seconds - int(seconds)) * 1000))
    total = int(seconds)
    if ms == 1000:
        total += 1
        ms = 0
    h = total // 3600
    m = (total % 3600) // 60
    s = total % 60
    return f"{h:02d}:{m:02d}:{s:02d},{ms:03d}"


def clean_text(text: str) -> str:
    # 移除 VTT 時間標籤、HTML 標籤與自動字幕雜訊（如 >>、[music]）
    text = re.sub(r"<[^>]+>", "", text)
    text = html.unescape(text)
    text = re.sub(r"\[(?:music|applause|laughter|snorts|clears throat|cheering)\]", "", text, flags=re.IGNORECASE)
    text = re.sub(r"^\s*>>\s*", "", text)
    text = re.sub(r"\s*>>\s*", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def parse_vtt_or_srt(content: str) -> list[dict]:
    blocks = re.split(r"\r?\n\r?\n+", content.strip())
    cues = []
    time_re = re.compile(
        r"(\d{1,2}:\d{2}:\d{2}[.,]\d{3}|\d{1,2}:\d{2}[.,]\d{3})\s*-->\s*"
        r"(\d{1,2}:\d{2}:\d{2}[.,]\d{3}|\d{1,2}:\d{2}[.,]\d{3})"
    )
    for block in blocks:
        lines = [line.strip() for line in block.splitlines() if line.strip()]
        if not lines:
            continue
        time_idx = -1
        for i, line in enumerate(lines):
            if time_re.search(line):
                time_idx = i
                break
        if time_idx == -1:
            continue
        m = time_re.search(lines[time_idx])
        start = parse_timestamp(m.group(1))
        end = parse_timestamp(m.group(2))
        text_lines = [clean_text(l) for l in lines[time_idx + 1 :]]
        text_lines = [l for l in text_lines if l]
        if not text_lines:
            continue
        cues.append({"start": start, "end": end, "lines": text_lines})
    return cues


def deduplicate_rolling_cues(cues: list[dict]) -> list[dict]:
    """
    清理 YouTube 自動字幕常見的滾動重複（rolling captions）：
    - 移除極短的過渡 cue（<= 0.05s）
    - 去除與前一段重複的前綴行或重疊片段
    - 合併過短且連續的碎片，讓每條字幕長度適中（約 2.5~6 秒、不超過 ~110 字元）
    """
    deduped = []
    prev_full = ""
    for cue in cues:
        if cue["end"] - cue["start"] <= 0.05:
            continue

        # 過濾掉與上一條尾端完全相同的行
        lines = cue["lines"]
        if deduped and len(lines) >= 2 and lines[0] == deduped[-1]["raw_last_line"]:
            new_text = " ".join(lines[1:]).strip()
        else:
            new_text = " ".join(lines).strip()

        if not new_text or new_text == prev_full:
            continue

        # 檢查前綴重疊（自動字幕常把上一句整段重複加上新字）
        if prev_full and new_text.startswith(prev_full):
            diff = new_text[len(prev_full) :].strip()
            if not diff:
                continue
            new_text = diff

        # 檢查部分尾首重疊（word-level）
        if deduped:
            prev_words = deduped[-1]["text"].split()
            curr_words = new_text.split()
            max_overlap = min(len(prev_words), len(curr_words), 12)
            overlap = 0
            for k in range(max_overlap, 0, -1):
                if prev_words[-k:] == curr_words[:k]:
                    overlap = k
                    break
            if overlap > 0:
                curr_words = curr_words[overlap:]
                new_text = " ".join(curr_words).strip()
                if not new_text:
                    deduped[-1]["end"] = max(deduped[-1]["end"], cue["end"])
                    deduped[-1]["raw_last_line"] = lines[-1]
                    continue

        deduped.append(
            {
                "start": cue["start"],
                "end": cue["end"],
                "text": new_text,
                "raw_last_line": lines[-1],
            }
        )
        prev_full = " ".join(lines).strip()

    # 合併過短的相鄰字幕，提升閱讀與翻譯品質
    merged = []
    for item in deduped:
        if not merged:
            merged.append(item)
            continue
        prev = merged[-1]
        gap = item["start"] - prev["end"]
        combined_len = len(prev["text"]) + 1 + len(item["text"])
        combined_dur = item["end"] - prev["start"]

        # 若間隔小、總字數與時長在合理範圍內，且前一句還沒遇到句尾標點，則合併
        ends_sentence = bool(re.search(r"[.!?]$", prev["text"]))
        if gap <= 0.8 and combined_len <= 95 and combined_dur <= 6.0 and not ends_sentence:
            prev["text"] = f"{prev['text']} {item['text']}"
            prev["end"] = max(prev["end"], item["end"])
        else:
            # 避免時間軸重疊
            if item["start"] < prev["end"]:
                prev["end"] = max(prev["start"] + 0.2, item["start"] - 0.02)
            merged.append(item)

    return merged


def write_srt(cues: list[dict], out_path: Path) -> None:
    out_path.parent.mkdir(parents=True, exist_ok=True)
    lines = []
    for idx, cue in enumerate(cues, start=1):
        start_str = format_timestamp(cue["start"])
        end_str = format_timestamp(cue["end"])
        lines.append(f"{idx}\n{start_str} --> {end_str}\n{cue['text']}\n")
    out_path.write_text("\n".join(lines), encoding="utf-8")


def download_english_sub(url: str, video_id: str) -> Path:
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    for old in RAW_DIR.glob(f"{video_id}.raw.*"):
        old.unlink()

    out_template = str(RAW_DIR / f"{video_id}.raw.%(ext)s")
    # 依序嘗試單一字幕軌，避免一次請求多個語系觸發 YouTube HTTP 429
    attempts = [
        ("手動英文字幕 (en)", ["--write-subs", "--sub-langs", "en"]),
        ("自動英文字幕 (en-orig)", ["--write-auto-subs", "--sub-langs", "en-orig"]),
        ("自動英文字幕 (en)", ["--write-auto-subs", "--sub-langs", "en"]),
    ]

    for label, extra_args in attempts:
        print(f"正在嘗試下載 {label}：{url}")
        cmd = [
            "yt-dlp",
            "--no-update",
            "--cookies-from-browser",
            "chrome",
            "--skip-download",
            "--sub-format",
            "vtt/srt/best",
            "--sleep-subtitles",
            "2",
            *extra_args,
            "-o",
            out_template,
            url,
        ]
        result = subprocess.run(cmd, capture_output=True, text=True)
        candidates = sorted(RAW_DIR.glob(f"{video_id}.raw.*.vtt")) + sorted(
            RAW_DIR.glob(f"{video_id}.raw.*.srt")
        )
        if result.returncode == 0 and candidates:
            return candidates[0]

    raise RuntimeError("找不到或無法下載英文字幕（en / en-orig），請稍後再試。")


def main() -> None:
    parser = argparse.ArgumentParser(description="下載並清理 YouTube 英文字幕")
    parser.add_argument("url", help="YouTube 影片網址或 11 碼影片 ID")
    args = parser.parse_args()

    video_id = extract_video_id(args.url)
    url = f"https://www.youtube.com/watch?v={video_id}"

    raw_file = download_english_sub(url, video_id)
    raw_content = raw_file.read_text(encoding="utf-8", errors="replace")

    cues = parse_vtt_or_srt(raw_content)
    cleaned = deduplicate_rolling_cues(cues)

    out_srt = RAW_DIR / f"{video_id}.en.srt"
    ext_en_srt = SUBS_DIR / f"{video_id}.en.srt"
    write_srt(cleaned, out_srt)
    write_srt(cleaned, ext_en_srt)

    # 刪除原始暫存檔保持整潔
    for tmp in RAW_DIR.glob(f"{video_id}.raw.*"):
        tmp.unlink()

    print(f"完成！原始 cue 數：{len(cues)} -> 清理後句數：{len(cleaned)}")
    print(f"英文字幕已儲存至：{out_srt} 及 {ext_en_srt}")
    print(f"翻譯完成後請存至：{SUBS_DIR / f'{video_id}.zh-TW.srt'}")


if __name__ == "__main__":
    main()
