#!/usr/bin/env python3
"""
掃描 extension/subtitles/*.zh-TW.srt 並更新 extension/subtitles/catalog.json，
供手機版雙語播放網頁列出所有已翻譯影片。
"""

import json
import re
import subprocess
from datetime import datetime, timezone
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent
SUBS_DIR = BASE_DIR / "extension" / "subtitles"
CATALOG_PATH = SUBS_DIR / "catalog.json"


def count_srt_cues(path: Path) -> int:
    text = path.read_text(encoding="utf-8", errors="replace").strip()
    if not text:
        return 0
    return len(re.split(r"\r?\n\r?\n+", text))


def fetch_video_meta(video_id: str) -> dict:
    url = f"https://www.youtube.com/watch?v={video_id}"
    cmd = [
        "yt-dlp",
        "--no-update",
        "--cookies-from-browser",
        "chrome",
        "--skip-download",
        "--print",
        "%(title)s\t%(channel)s\t%(duration)s",
        url,
    ]
    res = subprocess.run(cmd, capture_output=True, text=True)
    if res.returncode == 0 and res.stdout.strip():
        parts = res.stdout.strip().splitlines()[-1].split("\t")
        if len(parts) >= 3:
            try:
                dur = int(float(parts[2]))
            except ValueError:
                dur = 0
            return {
                "title": parts[0].strip(),
                "channel": parts[1].strip(),
                "duration": dur,
            }
    return {"title": f"YouTube Video ({video_id})", "channel": "", "duration": 0}


def main() -> None:
    existing = {}
    if CATALOG_PATH.exists():
        try:
            data = json.loads(CATALOG_PATH.read_text(encoding="utf-8"))
            for item in data.get("videos", []):
                if "id" in item:
                    existing[item["id"]] = item
        except Exception:
            pass

    videos = []
    zh_files = sorted(SUBS_DIR.glob("*.zh-TW.srt"), key=lambda p: p.stat().st_mtime, reverse=True)

    for zh_path in zh_files:
        video_id = zh_path.name.removesuffix(".zh-TW.srt")
        en_path = SUBS_DIR / f"{video_id}.en.srt"
        has_en = en_path.exists()
        cue_count = count_srt_cues(zh_path)

        if video_id in existing and existing[video_id].get("title"):
            entry = dict(existing[video_id])
            entry["hasEn"] = has_en
            entry["cueCount"] = cue_count
        else:
            print(f"正在取得影片資訊：{video_id} ...")
            meta = fetch_video_meta(video_id)
            mtime = datetime.fromtimestamp(zh_path.stat().st_mtime, tz=timezone.utc).isoformat()
            entry = {
                "id": video_id,
                "title": meta["title"],
                "channel": meta["channel"],
                "duration": meta["duration"],
                "hasEn": has_en,
                "cueCount": cue_count,
                "addedAt": mtime,
            }
        videos.append(entry)

    # 依 addedAt 由新到舊排序
    videos.sort(key=lambda x: x.get("addedAt", ""), reverse=True)

    payload = {
        "updatedAt": datetime.now(timezone.utc).isoformat(),
        "videos": videos,
    }
    CATALOG_PATH.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    print(f"已更新 catalog.json，共 {len(videos)} 部影片：{CATALOG_PATH}")


if __name__ == "__main__":
    main()
