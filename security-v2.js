"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");

/**
 * GuardFolder Pro v2.0 Security Module
 * - HMAC-SHA256 baseline signing & tamper verification
 * - Real-time recursive folder watcher (fs.watch)
 * - Telegram Bot API alert webhook integration
 */

async function getOrCreateHmacKey(dataDir) {
  const keyFile = path.join(dataDir, "hmac.key");
  try {
    const existing = (await fsp.readFile(keyFile, "utf8")).trim();
    if (/^[a-f0-9]{64}$/i.test(existing)) return existing;
  } catch (err) {
    if (err.code !== "ENOENT") throw err;
  }
  await fsp.mkdir(dataDir, { recursive: true });
  const key = crypto.randomBytes(32).toString("hex");
  await fsp.writeFile(keyFile, key + "\n", { mode: 0o600 });
  return key;
}

function canonicalBaselineString(baseline) {
  const sortedFiles = {};
  for (const k of Object.keys(baseline.files || {}).sort()) {
    sortedFiles[k] = baseline.files[k];
  }
  return JSON.stringify({
    version: baseline.version,
    root: baseline.root,
    createdAt: baseline.createdAt,
    files: sortedFiles,
  });
}

function signBaselinePayload(baseline, keyHex) {
  return crypto
    .createHmac("sha256", Buffer.from(keyHex, "hex"))
    .update(canonicalBaselineString(baseline))
    .digest("hex");
}

function verifyBaselineSignature(baseline, keyHex) {
  if (!baseline || typeof baseline.hmacSha256 !== "string" || !/^[a-f0-9]{64}$/i.test(baseline.hmacSha256)) {
    return { signed: false, valid: false };
  }
  const expected = signBaselinePayload(baseline, keyHex);
  const a = Buffer.from(baseline.hmacSha256, "hex");
  const b = Buffer.from(expected, "hex");
  const valid = a.length === b.length && crypto.timingSafeEqual(a, b);
  return { signed: true, valid };
}

function formatTelegramMessage({ title, folder, details = [], timestamp = new Date().toISOString() }) {
  const lines = [
    `[GuardFolder Pro v2.0] ${title}`,
    `Folder: ${folder}`,
    `Time: ${timestamp}`,
  ];
  if (details.length) {
    lines.push("Details:");
    for (const d of details.slice(0, 12)) lines.push(`- ${d}`);
    if (details.length > 12) lines.push(`... (+${details.length - 12} more)`);
  }
  return lines.join("\n");
}

async function sendTelegramAlert({ botToken, chatId, text, fetchImpl = fetch }) {
  if (!botToken || !chatId) {
    return { sent: false, reason: "Chưa cấu hình Bot Token hoặc Chat ID." };
  }
  const url = `https://api.telegram.org/bot${encodeURIComponent(botToken)}/sendMessage`;
  const res = await fetchImpl(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: String(chatId), text }),
  });
  if (!res.ok) {
    const errBody = await res.text().catch(() => "");
    throw new Error(`Telegram API trả về HTTP ${res.status}: ${errBody.slice(0, 160)}`);
  }
  return { sent: true };
}

class FolderWatcher {
  constructor() {
    this.watcher = null;
    this.folder = null;
    this.startedAt = null;
    this.events = [];
    this.lastEventMap = new Map();
  }

  start(folderPath, onEvent) {
    this.stop();
    this.folder = folderPath;
    this.startedAt = new Date().toISOString();
    this.events = [];
    this.lastEventMap.clear();

    this.watcher = fs.watch(folderPath, { recursive: true }, (eventType, filename) => {
      const rel = filename ? String(filename).split(path.sep).join("/") : "(unknown)";
      const now = Date.now();
      const dedupKey = `${eventType}:${rel}`;
      if (now - (this.lastEventMap.get(dedupKey) || 0) < 400) return;
      this.lastEventMap.set(dedupKey, now);

      const ev = {
        timestamp: new Date(now).toISOString(),
        eventType,
        filename: rel,
      };
      this.events.unshift(ev);
      if (this.events.length > 50) this.events.length = 50;
      if (typeof onEvent === "function") onEvent(ev);
    });

    this.watcher.on("error", (err) => {
      this.events.unshift({
        timestamp: new Date().toISOString(),
        eventType: "error",
        filename: err.message,
      });
    });

    return this.status();
  }

  stop() {
    if (this.watcher) {
      try { this.watcher.close(); } catch {}
      this.watcher = null;
    }
    this.folder = null;
    this.startedAt = null;
    return this.status();
  }

  status() {
    return {
      active: Boolean(this.watcher),
      folder: this.folder,
      startedAt: this.startedAt,
      eventCount: this.events.length,
      events: this.events.slice(0, 25),
    };
  }
}

module.exports = {
  getOrCreateHmacKey,
  signBaselinePayload,
  verifyBaselineSignature,
  formatTelegramMessage,
  sendTelegramAlert,
  FolderWatcher,
};
