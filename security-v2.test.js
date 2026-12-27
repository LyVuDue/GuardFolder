"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");
const { scan } = require("./guardfolder");
const {
  deployCanaryFile,
  appendAuditEvent,
  verifyAuditChain,
  getOrCreateHmacKey,
  signBaselinePayload,
  verifyBaselineSignature,
  formatTelegramMessage,
  sendTelegramAlert,
} = require("./security-v2");

test("Hash-chained audit trail verifies intact chain and detects deleted/tampered log lines", async () => {
  const temp = await fs.mkdtemp(path.join(__dirname, "test-chain-"));
  try {
    const canary = await deployCanaryFile(temp);
    assert.ok(canary.filename.includes(".canary.txt"));

    // Fire 3 concurrent audit writes to verify Promise queue serialization preserves hash chain
    await Promise.all([
      appendAuditEvent(temp, { action: "BASELINE_CREATED", folder: "D:\\App", summary: "10 files" }),
      appendAuditEvent(temp, { action: "FIM_CHECK_CLEAN", folder: "D:\\App", summary: "0 changes" }),
      appendAuditEvent(temp, { action: "FIM_CHANGES_DETECTED", folder: "D:\\App", summary: "1 modified" }),
    ]);

    const ok = await verifyAuditChain(temp);
    assert.equal(ok.valid, true);
    assert.equal(ok.count, 3);

    // Simulate attacker deleting middle line (#2) to clear tracks (CEH Clearing Logs)
    const logPath = path.join(temp, "audit-chain.jsonl");
    const lines = (await fs.readFile(logPath, "utf8")).trim().split(/\r?\n/);
    await fs.writeFile(logPath, [lines[0], lines[2]].join("\n") + "\n", "utf8");

    const tampered = await verifyAuditChain(temp);
    assert.equal(tampered.valid, false);
    assert.equal(tampered.brokenAtSeq, 2);
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
});

test(".guardignore excludes matching files and folders during scan", async () => {
  const temp = await fs.mkdtemp(path.join(__dirname, "test-ignore-"));
  try {
    await fs.writeFile(path.join(temp, ".guardignore"), "*.tmp\ncache/\n");
    await fs.writeFile(path.join(temp, "app.js"), "console.log(1);");
    await fs.writeFile(path.join(temp, "debug.tmp"), "temp");
    await fs.mkdir(path.join(temp, "cache"));
    await fs.writeFile(path.join(temp, "cache", "data.bin"), "cached");
    const res = await scan(temp);
    assert.ok("app.js" in res.files);
    assert.ok(!("debug.tmp" in res.files));
    assert.ok(!("cache/data.bin" in res.files));
    assert.ok(res.skipped.includes("cache (.guardignore)"), "Trailing-slash folder in .guardignore must skip directory directly");
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
});

test("HMAC-SHA256 signs baseline and detects tampering", async () => {
  const temp = await fs.mkdtemp(path.join(__dirname, "test-v2-"));
  try {
    const key = await getOrCreateHmacKey(temp);
    assert.match(key, /^[a-f0-9]{64}$/);
    const sameKey = await getOrCreateHmacKey(temp);
    assert.equal(sameKey, key);

    const baseline = {
      version: 1,
      root: "D:\\Demo",
      createdAt: "2026-12-27T00:00:00.000Z",
      files: { "a.txt": { size: 5, sha256: "a".repeat(64) } },
    };
    baseline.hmacSha256 = signBaselinePayload(baseline, key);

    const ok = verifyBaselineSignature(baseline, key);
    assert.deepEqual(ok, { signed: true, valid: true });

    // Tamper with a hash in the baseline file
    baseline.files["a.txt"].sha256 = "b".repeat(64);
    const tampered = verifyBaselineSignature(baseline, key);
    assert.deepEqual(tampered, { signed: true, valid: false });
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
});

test("formats and sends Telegram alert using mock fetch", async () => {
  const msg = formatTelegramMessage({
    title: "Phát hiện thay đổi file",
    folder: "D:\\SecretProject",
    details: ["SỬA: config.json", "THÊM: shell.php"],
  });
  assert.ok(msg.includes("GuardFolder v2.0"));
  assert.ok(msg.includes("shell.php"));

  let calledUrl = "";
  const mockFetch = async (url) => {
    calledUrl = url;
    return { ok: true, status: 200 };
  };
  const res = await sendTelegramAlert({
    botToken: "12345:FAKE_TOKEN",
    chatId: "99999",
    text: msg,
    fetchImpl: mockFetch,
  });
  assert.equal(res.sent, true);
  assert.ok(calledUrl.includes("api.telegram.org/bot"));
});
