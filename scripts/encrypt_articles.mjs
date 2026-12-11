#!/usr/bin/env node
/**
 * 將 raw/articles/*.json 的明文雙語文章使用 AES-256-GCM + PBKDF2-SHA256 加密，
 * 輸出單一密文檔 extension/articles/vault.enc.json 供 GitHub Pages 安全託管。
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const BASE_DIR = path.resolve(__dirname, "..");
const RAW_ARTICLES_DIR = path.join(BASE_DIR, "raw", "articles");
const OUT_VAULT = path.join(BASE_DIR, "extension", "articles", "vault.enc.json");

const PASSCODE = process.env.ARTICLES_PASSCODE || "0331";
const ITERATIONS = 200000;

fs.mkdirSync(RAW_ARTICLES_DIR, { recursive: true });
fs.mkdirSync(path.dirname(OUT_VAULT), { recursive: true });

const files = fs
  .readdirSync(RAW_ARTICLES_DIR)
  .filter((f) => f.endsWith(".json") && !f.startsWith("."))
  .sort();

const articles = [];
for (const file of files) {
  const fullPath = path.join(RAW_ARTICLES_DIR, file);
  const data = JSON.parse(fs.readFileSync(fullPath, "utf8"));
  if (!data.id) data.id = file.replace(/\.json$/, "");
  if (!data.paragraphCount && Array.isArray(data.paragraphs)) {
    data.paragraphCount = data.paragraphs.length;
  }
  if (!data.readMinutes && Array.isArray(data.paragraphs)) {
    const words = data.paragraphs.map((p) => p.en || "").join(" ").split(/\s+/).filter(Boolean).length;
    data.readMinutes = Math.max(1, Math.round(words / 180));
  }
  if (!data.addedAt) {
    data.addedAt = fs.statSync(fullPath).mtime.toISOString();
  }
  articles.push(data);
}

articles.sort((a, b) => String(b.addedAt || b.publishedAt || "").localeCompare(String(a.addedAt || a.publishedAt || "")));

const payload = JSON.stringify({
  updatedAt: new Date().toISOString(),
  articles,
});

const salt = crypto.randomBytes(16);
const iv = crypto.randomBytes(12);
const key = crypto.pbkdf2Sync(PASSCODE, salt, ITERATIONS, 32, "sha256");

const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
const enc = Buffer.concat([cipher.update(payload, "utf8"), cipher.final()]);
const tag = cipher.getAuthTag();
// Web Crypto API 的 AES-GCM 預期 ciphertext 與 16-byte authTag 串接
const combined = Buffer.concat([enc, tag]);

const vault = {
  v: 1,
  alg: "AES-256-GCM",
  kdf: "PBKDF2-SHA256",
  iter: ITERATIONS,
  salt: salt.toString("base64"),
  iv: iv.toString("base64"),
  data: combined.toString("base64"),
};

fs.writeFileSync(OUT_VAULT, JSON.stringify(vault, null, 2) + "\n", "utf8");
console.log(`已加密 ${articles.length} 篇雙語文章 -> ${OUT_VAULT} (${fs.statSync(OUT_VAULT).size} bytes)`);
