"use strict";

const http = require("node:http");
const fs = require("node:fs/promises");
const path = require("node:path");
const crypto = require("node:crypto");
const { spawn } = require("node:child_process");
const { scan, compare, isWithin } = require("./guardfolder");
const {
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
} = require("./security-v2");

const DATA_DIR = process.env.GUARDFOLDER_DATA_DIR ? path.resolve(process.env.GUARDFOLDER_DATA_DIR) : path.join(__dirname, "data");
const INDEX_FILE = path.join(DATA_DIR, "projects.json");
const ALERTS_FILE = path.join(DATA_DIR, "alerts-config.json");
const liveWatcher = new FolderWatcher();
const MAX_BODY = 16 * 1024;
const STATIC = new Map([
  ["/", ["index.html", "text/html; charset=utf-8"]],
  ["/ui.css", ["ui.css", "text/css; charset=utf-8"]],
  ["/ui.js", ["ui.js", "text/javascript; charset=utf-8"]]
]);

class UserError extends Error {
  constructor(message, status = 400, details) {
    super(message);
    this.status = status;
    this.details = details;
  }
}

function json(res, status, value) {
  const body = JSON.stringify(value);
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff"
  });
  res.end(body);
}

async function readIndex() {
  try {
    const data = JSON.parse(await fs.readFile(INDEX_FILE, "utf8"));
    if (!Array.isArray(data)) throw new Error("Dữ liệu dự án không hợp lệ.");
    return data;
  } catch (error) {
    if (error.code === "ENOENT") return [];
    throw error;
  }
}

async function writeJSON(file, data) {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const temp = file + "." + crypto.randomUUID() + ".tmp";
  try {
    await fs.writeFile(temp, JSON.stringify(data, null, 2) + "\n", { flag: "wx" });
    await fs.rename(temp, file);
  } finally {
    await fs.rm(temp, { force: true }).catch(() => {});
  }
}

async function resolveRoot(input) {
  if (typeof input !== "string" || !input.trim()) throw new UserError("Hãy chọn một thư mục.");
  const cleaned = input.trim().replace(/^["']|["']$/g, "");
  if (!cleaned) throw new UserError("Hãy chọn một thư mục.");
  const root = path.resolve(cleaned);
  let info;
  try { info = await fs.lstat(root); }
  catch { throw new UserError("Không tìm thấy thư mục hoặc không có quyền truy cập."); }
  if (!info.isDirectory() || info.isSymbolicLink()) throw new UserError("Hãy chọn thư mục thật, không phải liên kết.");
  if (isWithin(root, DATA_DIR) || isWithin(DATA_DIR, root)) {
    throw new UserError("Không thể theo dõi thư mục chứa dữ liệu của GuardFolder. Hãy chọn thư mục khác.");
  }
  return root;
}

function projectId(root) {
  return crypto.createHash("sha256").update(process.platform === "win32" ? root.toLowerCase() : root).digest("hex").slice(0, 24);
}

function sameRoot(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  return process.platform === "win32" ? a.toLowerCase() === b.toLowerCase() : a === b;
}

async function createBaseline(folder, replace = false) {
  const root = await resolveRoot(folder);
  const projects = await readIndex();
  const id = projectId(root);
  const existing = projects.find(x => x.id === id);
  if (existing && !replace) throw new UserError("Thư mục này đã có bản chuẩn. Hãy quét hoặc chọn cập nhật bản chuẩn.", 409);
  const result = await scan(root);
  if (result.errors.length) throw new UserError("Không thể tạo bản chuẩn vì một số file không đọc được.", 422, result.errors);
  const createdAt = new Date().toISOString();
  const baselineFile = path.join(DATA_DIR, "baselines", `${id}-${Date.now()}-${crypto.randomBytes(3).toString("hex")}.json`);
  const baseline = { version: 1, root, createdAt, files: result.files };
  const hmacKey = await getOrCreateHmacKey(DATA_DIR);
  baseline.hmacSha256 = signBaselinePayload(baseline, hmacKey);
  await writeJSON(baselineFile, baseline);
  const project = { id, root, baselineFile: path.basename(baselineFile), baselineAt: createdAt, fileCount: Object.keys(result.files).length, signed: true };
  const updated = [project, ...projects.filter(x => x.id !== id)];
  await writeJSON(INDEX_FILE, updated);
  await appendAuditEvent(DATA_DIR, { action: replace ? "BASELINE_UPDATED" : "BASELINE_CREATED", folder: root, summary: `${project.fileCount} files signed with HMAC-SHA256` });
  return { project, skipped: result.skipped, previousBaselineAt: existing?.baselineAt || null };
}

async function checkFolder(folder) {
  const root = await resolveRoot(folder);
  const project = (await readIndex()).find(x => x.id === projectId(root));
  if (!project) throw new UserError("Thư mục này chưa có bản chuẩn. Hãy tạo bản chuẩn trước.", 404);
  const baseline = JSON.parse(await fs.readFile(path.join(DATA_DIR, "baselines", project.baselineFile), "utf8"));
  if (baseline.version !== 1 || !sameRoot(baseline.root, root) || !baseline.files || typeof baseline.files !== "object") {
    throw new Error("Bản chuẩn bị lỗi hoặc không khớp thư mục.");
  }
  const hmacKey = await getOrCreateHmacKey(DATA_DIR);
  const sigCheck = verifyBaselineSignature(baseline, hmacKey);
  if (sigCheck.signed && !sigCheck.valid) {
    await appendAuditEvent(DATA_DIR, {
      action: "BASELINE_HMAC_TAMPERED",
      folder: root,
      summary: `CRITICAL: Baseline ${project.baselineFile} failed HMAC-SHA256 verification!`,
    });
    throw new UserError("CẢNH BÁO NGHIÊM TRỌNG: Chữ ký HMAC-SHA256 của tệp bản chuẩn không khớp! Bản chuẩn có thể đã bị chỉnh sửa trái phép.", 409);
  }
  const result = await scan(root);
  if (result.errors.length) throw new UserError("Không thể hoàn tất quét; sẽ không báo thiếu file khi còn lỗi đọc.", 422, result.errors);
  const changes = compare(baseline.files, result.files);
  const totalChanges = changes.added.length + changes.modified.length + changes.deleted.length;
  const canaryTriggered = changes.modified.includes(CANARY_FILENAME) || changes.deleted.includes(CANARY_FILENAME);
  await appendAuditEvent(DATA_DIR, {
    action: canaryTriggered ? "CANARY_TRIPWIRE_CRITICAL" : (totalChanges > 0 ? "FIM_CHANGES_DETECTED" : "FIM_CHECK_CLEAN"),
    folder: root,
    summary: canaryTriggered ? `CRITICAL: Canary honeypot ${CANARY_FILENAME} touched!` : `Added=${changes.added.length}, Modified=${changes.modified.length}, Deleted=${changes.deleted.length}`,
  });
  if (totalChanges > 0) {
    const cfg = await readAlertConfig();
    if (cfg.enabled && cfg.botToken && cfg.chatId) {
      const details = [
        ...(canaryTriggered ? [`CRITICAL TRIPWIRE: Bẫy Canary (${CANARY_FILENAME}) bị tác động!`] : []),
        ...changes.added.map((f) => `THÊM: ${f}`),
        ...changes.modified.map((f) => `SỬA: ${f}`),
        ...changes.deleted.map((f) => `XÓA: ${f}`),
      ];
      sendTelegramAlert({
        botToken: cfg.botToken,
        chatId: cfg.chatId,
        text: formatTelegramMessage({ title: canaryTriggered ? "KHẨN CẤP: BẪY CANARY RANSOMWARE BỊ KÍCH HOẠT!" : `Phát hiện ${totalChanges} thay đổi khi quét FIM`, folder: root, details }),
      }).catch(() => {});
    }
  }
  return {
    project,
    scannedAt: new Date().toISOString(),
    scannedCount: Object.keys(result.files).length,
    baselineSigned: sigCheck.signed,
    signatureValid: sigCheck.valid,
    canaryTriggered,
    ...changes,
    skipped: result.skipped,
    errors: result.errors
  };
}

async function readAlertConfig() {
  try {
    return JSON.parse(await fs.readFile(ALERTS_FILE, "utf8"));
  } catch (err) {
    if (err.code === "ENOENT") return { enabled: false, botToken: "", chatId: "" };
    return { enabled: false, botToken: "", chatId: "" };
  }
}

async function browse(folder) {
  if (!folder) {
    if (process.platform === "win32") {
      const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZ".split("");
      const drives = await Promise.all(letters.map(async letter => {
        const drive = `${letter}:\\`;
        try { return (await fs.stat(drive)).isDirectory() ? { name: drive, path: drive } : null; }
        catch { return null; }
      }));
      return { current: null, parent: null, entries: drives.filter(Boolean) };
    }
    return { current: null, parent: null, entries: [{ name: "/", path: "/" }] };
  }
  const current = path.resolve(folder);
  let info;
  try { info = await fs.lstat(current); }
  catch { throw new UserError("Không tìm thấy thư mục này."); }
  if (!info.isDirectory() || info.isSymbolicLink()) throw new UserError("Không thể mở thư mục này.");
  let entries;
  try { entries = await fs.readdir(current, { withFileTypes: true }); }
  catch { throw new UserError("Không thể mở thư mục này."); }
  const folders = entries.filter(x => x.isDirectory() && !x.isSymbolicLink())
    .map(x => ({ name: x.name, path: path.join(current, x.name) }))
    .sort((a, b) => a.name.localeCompare(b.name, "vi"));
  const upper = path.dirname(current);
  return { current, parent: upper === current ? null : upper, entries: folders };
}

async function readBody(req) {
  if (!String(req.headers["content-type"] || "").startsWith("application/json")) throw new UserError("Yêu cầu cần dữ liệu JSON.");
  let body = "";
  for await (const chunk of req) {
    body += chunk;
    if (Buffer.byteLength(body) > MAX_BODY) throw new UserError("Yêu cầu quá lớn.", 413);
  }
  try { return JSON.parse(body || "{}"); }
  catch { throw new UserError("JSON không hợp lệ."); }
}

function securityHeaders(res) {
  res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'");
  res.setHeader("Referrer-Policy", "no-referrer");
  res.setHeader("X-Frame-Options", "DENY");
  res.setHeader("X-Content-Type-Options", "nosniff");
}

async function handle(req, res) {
  securityHeaders(res);
  const host = req.headers.host || "";
  if (!/^127\.0\.0\.1:\d+$/.test(host)) return json(res, 403, { error: "Chỉ cho phép truy cập cục bộ." });
  const url = new URL(req.url, `http://${host}`);
  try {
    if (req.method === "GET" && STATIC.has(url.pathname)) {
      const [name, type] = STATIC.get(url.pathname);
      const body = await fs.readFile(path.join(__dirname, name));
      res.writeHead(200, { "Content-Type": type, "Content-Length": body.length, "Cache-Control": "no-store" });
      return res.end(body);
    }
    if (req.method === "GET" && url.pathname === "/api/projects") return json(res, 200, { projects: await readIndex() });
    if (req.method === "GET" && url.pathname === "/api/history") {
      const folder = url.searchParams.get("path");
      if (!folder) return json(res, 200, { snapshots: [] });
      const root = await resolveRoot(folder);
      const id = projectId(root);
      const baseDir = path.join(DATA_DIR, "baselines");
      let names = [];
      try { names = (await fs.readdir(baseDir)).filter((n) => n.startsWith(id + "-") && n.endsWith(".json")).sort().reverse(); }
      catch { names = []; }
      const hmacKey = await getOrCreateHmacKey(DATA_DIR);
      const snapshots = [];
      for (const name of names.slice(0, 15)) {
        try {
          const data = JSON.parse(await fs.readFile(path.join(baseDir, name), "utf8"));
          const sig = verifyBaselineSignature(data, hmacKey);
          snapshots.push({
            file: name,
            createdAt: data.createdAt,
            fileCount: Object.keys(data.files || {}).length,
            signed: sig.signed,
            valid: sig.valid,
          });
        } catch {}
      }
      return json(res, 200, { snapshots });
    }
    if (req.method === "GET" && url.pathname === "/api/browse") return json(res, 200, await browse(url.searchParams.get("path")));
    if (req.method === "GET" && url.pathname === "/api/watch/status") return json(res, 200, liveWatcher.status());
    if (req.method === "GET" && url.pathname === "/api/audit-chain") return json(res, 200, await verifyAuditChain(DATA_DIR));
    if (req.method === "GET" && url.pathname === "/api/alerts/config") {
      const cfg = await readAlertConfig();
      return json(res, 200, { enabled: Boolean(cfg.enabled), chatId: cfg.chatId || "", hasToken: Boolean(cfg.botToken) });
    }
    if (req.method === "POST" && ["/api/baseline", "/api/check", "/api/canary", "/api/watch/start", "/api/watch/stop", "/api/alerts/config", "/api/alerts/test"].includes(url.pathname)) {
      if (req.headers.origin !== `http://${host}` || req.headers["x-guardfolder-ui"] !== "1") {
        throw new UserError("Yêu cầu không đến từ giao diện cục bộ.", 403);
      }
      const body = await readBody(req);
      if (url.pathname === "/api/baseline") return json(res, 200, await createBaseline(body.path, body.replace === true));
      if (url.pathname === "/api/check") return json(res, 200, await checkFolder(body.path));
      if (url.pathname === "/api/canary") {
        const root = await resolveRoot(body.path);
        const deployed = await deployCanaryFile(root);
        await appendAuditEvent(DATA_DIR, { action: "CANARY_DEPLOYED", folder: root, summary: `Deployed ${deployed.filename}` });
        const sealed = await createBaseline(root, true);
        return json(res, 200, { ...deployed, project: sealed.project });
      }
      if (url.pathname === "/api/watch/start") {
        const root = await resolveRoot(body.path);
        const status = liveWatcher.start(root, async (ev) => {
          const isCanary = ev.filename === CANARY_FILENAME || ev.filename.endsWith("/" + CANARY_FILENAME);
          if (isCanary) {
            appendAuditEvent(DATA_DIR, { action: "CANARY_TRIPWIRE_CRITICAL", folder: root, summary: `Real-time watcher caught ${ev.eventType} on ${ev.filename}` }).catch(() => {});
          }
          const cfg = await readAlertConfig();
          if (cfg.enabled && cfg.botToken && cfg.chatId) {
            sendTelegramAlert({
              botToken: cfg.botToken,
              chatId: cfg.chatId,
              text: formatTelegramMessage({
                title: isCanary ? "KHẨN CẤP: BẪY CANARY RANSOMWARE BỊ KÍCH HOẠT (REAL-TIME)!" : "Cảnh báo Real-Time Watcher",
                folder: root,
                details: [`${ev.eventType.toUpperCase()}: ${ev.filename}`],
              }),
            }).catch(() => {});
          }
        });
        return json(res, 200, status);
      }
      if (url.pathname === "/api/watch/stop") return json(res, 200, liveWatcher.stop());
      if (url.pathname === "/api/alerts/config") {
        const prev = await readAlertConfig();
        const next = {
          enabled: Boolean(body.enabled),
          botToken: typeof body.botToken === "string" && body.botToken.trim() ? body.botToken.trim() : prev.botToken || "",
          chatId: typeof body.chatId === "string" ? body.chatId.trim() : prev.chatId || "",
        };
        await writeJSON(ALERTS_FILE, next);
        return json(res, 200, { enabled: next.enabled, chatId: next.chatId, hasToken: Boolean(next.botToken) });
      }
      if (url.pathname === "/api/alerts/test") {
        const cfg = await readAlertConfig();
        const botToken = (body.botToken && body.botToken.trim()) || cfg.botToken;
        const chatId = (body.chatId && body.chatId.trim()) || cfg.chatId;
        const result = await sendTelegramAlert({
          botToken,
          chatId,
          text: formatTelegramMessage({ title: "Kiểm thử kết nối Telegram thành công", folder: body.path || "(Test)", details: ["GuardFolder v2.0 sẵn sàng gửi cảnh báo."] }),
        });
        return json(res, 200, result);
      }
    }
    return json(res, 404, { error: "Không tìm thấy trang." });
  } catch (error) {
    if (!error.status) console.error(error);
    return json(res, error.status || 500, {
      error: error.status ? error.message : "Có lỗi khi xử lý. Kiểm tra cửa sổ chương trình để xem chi tiết.",
      details: error.details || []
    });
  }
}

function openBrowser(url) {
  if (process.platform === "win32") {
    const child = spawn("powershell.exe", ["-NoProfile", "-Command", `Start-Process -FilePath '${url}'`], { detached: true, stdio: "ignore", windowsHide: true });
    child.on("error", () => {});
    child.unref();
  }
}

function startServer({ port = 0, launchBrowser = true } = {}) {
  const server = http.createServer((req, res) => {
    handle(req, res).catch(error => {
      console.error(error);
      if (!res.headersSent) json(res, 500, { error: "Lỗi máy chủ." });
      else res.end();
    });
  });
  server.on("close", () => liveWatcher.stop());
  return new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(port, "127.0.0.1", () => {
      const url = `http://127.0.0.1:${server.address().port}/`;
      console.log(`GuardFolder đang chạy tại ${url}`);
      if (launchBrowser) openBrowser(url);
      resolve({ server, url });
    });
  });
}

if (require.main === module) {
  const cliPort = Number(process.env.PORT || 4105);
  startServer({ port: cliPort, launchBrowser: true }).catch(error => {
    if (error && error.code === "EADDRINUSE") {
      const url = `http://127.0.0.1:${cliPort}/`;
      console.log(`GuardFolder đã đang chạy tại ${url}`);
      openBrowser(url);
      process.exit(0);
    }
    console.error(error);
    process.exitCode = 1;
  });
}

module.exports = { startServer, createBaseline, checkFolder, browse, resolveRoot };
