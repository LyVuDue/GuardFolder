"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const fsp = require("node:fs/promises");
const path = require("node:path");

/**
 * GuardFolder v2.0 Security Module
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
    `[GuardFolder v2.0] ${title}`,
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
      if (rel === ".git" || rel.startsWith(".git/")) return;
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

const CANARY_FILENAME = "!00-Confidential-Payroll-2026.canary.txt";

async function deployCanaryFile(folderPath) {
  const full = path.join(folderPath, CANARY_FILENAME);
  const content = [
    "CONFIDENTIAL INTERNAL RECORD — DO NOT MODIFY OR DELETE",
    `Canary Token ID: ${crypto.randomUUID()}`,
    `Deployed At: ${new Date().toISOString()}`,
    "Managed by GuardFolder Ransomware & Intrusion Tripwire.",
    "",
  ].join("\n");
  await fsp.writeFile(full, content, "utf8");
  return { filename: CANARY_FILENAME, fullPath: full };
}

function computeAuditEntryHash({ seq, timestamp, action, folder, summary, prevHash }) {
  return crypto
    .createHash("sha256")
    .update(`${seq}|${timestamp}|${action}|${folder}|${summary}|${prevHash}`)
    .digest("hex");
}

let auditWriteQueue = Promise.resolve();

async function appendAuditEvent(dataDir, { action, folder, summary }) {
  const task = auditWriteQueue.then(async () => {
    await fsp.mkdir(dataDir, { recursive: true });
    const logFile = path.join(dataDir, "audit-chain.jsonl");
    let prevHash = "0".repeat(64);
    let seq = 1;
    try {
      const raw = (await fsp.readFile(logFile, "utf8")).trim();
      if (raw) {
        const lines = raw.split(/\r?\n/);
        const last = JSON.parse(lines[lines.length - 1]);
        prevHash = last.entryHash;
        seq = Number(last.seq || lines.length) + 1;
      }
    } catch (err) {
      if (err.code !== "ENOENT") throw err;
    }
    const entry = {
      seq,
      timestamp: new Date().toISOString(),
      action: String(action),
      folder: String(folder || ""),
      summary: String(summary || ""),
      prevHash,
    };
    entry.entryHash = computeAuditEntryHash(entry);
    await fsp.appendFile(logFile, JSON.stringify(entry) + "\n", "utf8");
    return entry;
  });
  auditWriteQueue = task.catch(() => {});
  return task;
}

async function verifyAuditChain(dataDir) {
  const logFile = path.join(dataDir, "audit-chain.jsonl");
  let raw = "";
  try {
    raw = (await fsp.readFile(logFile, "utf8")).trim();
  } catch (err) {
    if (err.code === "ENOENT") return { valid: true, count: 0, entries: [] };
    throw err;
  }
  if (!raw) return { valid: true, count: 0, entries: [] };

  const lines = raw.split(/\r?\n/);
  let expectedPrev = "0".repeat(64);
  const entries = [];
  for (let i = 0; i < lines.length; i++) {
    let parsed;
    try { parsed = JSON.parse(lines[i]); }
    catch { return { valid: false, brokenAtSeq: i + 1, reason: "Malformed JSON log line", count: lines.length, entries }; }
    const expectedHash = computeAuditEntryHash(parsed);
    if (parsed.seq !== i + 1 || parsed.prevHash !== expectedPrev || parsed.entryHash !== expectedHash) {
      return { valid: false, brokenAtSeq: i + 1, reason: "Hash-chain link broken (log tampering or line deletion detected)", count: lines.length, entries };
    }
    expectedPrev = parsed.entryHash;
    entries.push(parsed);
  }
  return { valid: true, count: entries.length, entries: entries.slice(-10).reverse() };
}

module.exports = {
  CANARY_FILENAME,
  deployCanaryFile,
  appendAuditEvent,
  verifyAuditChain,
  getOrCreateHmacKey,
  signBaselinePayload,
  verifyBaselineSignature,
  formatTelegramMessage,
  sendTelegramAlert,
  FolderWatcher,
};
