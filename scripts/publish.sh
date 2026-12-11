#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")/.."

python3 scripts/update_catalog.py

git add extension/subtitles extension/articles mobile scripts .github README.md .gitignore extension/manifest.json extension/content.js extension/styles.css extension/popup.html extension/popup.js

if git diff --cached --quiet; then
  echo "沒有需要推送的變更。"
  exit 0
fi

MSG="${1:-Update bilingual subtitles}"
git commit -m "$MSG"
git push origin main
echo "已推送至 GitHub，約 30 秒後 iPhone 網頁版將自動更新！"
