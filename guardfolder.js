#!/usr/bin/env node
"use strict";

const fs = require("node:fs/promises");
const { createReadStream } = require("node:fs");
const crypto = require("node:crypto");
const path = require("node:path");

const EXIT = { OK: 0, CHANGED: 2, ERROR: 3 };

function usage() {
  return `GuardFolder — kiểm tra file bị thêm, sửa hoặc xóa

Cách dùng:
  node guardfolder.js init <thư_mục> [file_baseline.json]
  node guardfolder.js check <thư_mục> [file_baseline.json]
  node guardfolder.js check <thư_mục> [file_baseline.json] --json

Ví dụ:
  node guardfolder.js init "C:\\Users\\TênBạn\\Documents\\DuAn" baseline.json
  node guardfolder.js check "C:\\Users\\TênBạn\\Documents\\DuAn" baseline.json

Mã thoát: 0 = không thay đổi; 2 = có thay đổi; 3 = lỗi.
Baseline mặc định: baseline.json trong thư mục chứa chương trình.`;
}

function normalizedRelative(root, fullPath) {
  return path.relative(root, fullPath).split(path.sep).join("/");
}

function isWithin(parent, child) {
  const relative = path.relative(parent, child);
  return relative === "" || (!relative.startsWith(".." + path.sep) && relative !== ".." && !path.isAbsolute(relative));
}

async function sha256(file) {
  const hash = crypto.createHash("sha256");
  for await (const chunk of createReadStream(file)) hash.update(chunk);
  return hash.digest("hex");
}

async function loadGuardIgnore(root) {
  try {
    const raw = await fs.readFile(path.join(root, ".guardignore"), "utf8");
    return raw.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith("#"));
  } catch {
    return [];
  }
}

function isIgnored(relative, name, patterns) {
  for (const raw of patterns) {
    const p = raw.replace(/\\/g, "/").replace(/\/+$/, "");
    if (!p) continue;
    if (p.startsWith("*.")) {
      if (name.toLowerCase().endsWith(p.slice(1).toLowerCase())) return true;
    } else if (relative === p || name === p || relative.startsWith(p + "/")) {
      return true;
    }
  }
  return false;
}

async function scan(root) {
  const files = Object.create(null);
  const skipped = [];
  const errors = [];
  const ignorePatterns = await loadGuardIgnore(root);
  const pending = [root];

  while (pending.length) {
    const dir = pending.pop();
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch (error) {
      errors.push(`${normalizedRelative(root, dir) || "."}: ${error.message}`);
      continue;
    }
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      const fullPath = path.join(dir, entry.name);
      const relative = normalizedRelative(root, fullPath);
      if (isIgnored(relative, entry.name, ignorePatterns)) {
        skipped.push(relative + " (.guardignore)");
        continue;
      }
      try {
        if (entry.isSymbolicLink()) {
          skipped.push(relative + " (liên kết)");
        } else if (entry.isDirectory()) {
          pending.push(fullPath);
        } else if (entry.isFile()) {
          const before = await fs.stat(fullPath);
          const hash = await sha256(fullPath);
          const after = await fs.stat(fullPath);
          if (before.size !== after.size || before.mtimeMs !== after.mtimeMs) {
            throw new Error("file thay đổi trong lúc quét; hãy thử lại");
          }
          files[relative] = { size: after.size, sha256: hash };
        } else {
          skipped.push(relative + " (không phải file thông thường)");
        }
      } catch (error) {
        errors.push(`${relative}: ${error.message}`);
      }
    }
  }
  return { files, skipped: skipped.sort(), errors: errors.sort() };
}

function compare(baseline, current) {
  const added = [];
  const modified = [];
  const deleted = [];
  for (const file of Object.keys(current)) {
    if (!Object.hasOwn(baseline, file)) added.push(file);
    else if (current[file].sha256 !== baseline[file].sha256) modified.push(file);
  }
  for (const file of Object.keys(baseline)) {
    if (!Object.hasOwn(current, file)) deleted.push(file);
  }
  return { added: added.sort(), modified: modified.sort(), deleted: deleted.sort() };
}

async function rootPath(folder) {
  const root = path.resolve(folder);
  const info = await fs.lstat(root);
  if (!info.isDirectory() || info.isSymbolicLink()) throw new Error("Đường dẫn cần là thư mục thật.");
  return root;
}

async function baselinePath(root, supplied) {
  const file = path.resolve(supplied || path.join(__dirname, "baseline.json"));
  if (isWithin(root, file)) throw new Error("Hãy lưu baseline bên ngoài thư mục được theo dõi.");
  return file;
}

function validateBaseline(data, root) {
  if (!data || data.version !== 1 || data.root !== root || !data.files || typeof data.files !== "object" || Array.isArray(data.files)) {
    throw new Error("Baseline không hợp lệ hoặc không thuộc thư mục này.");
  }
  for (const [name, item] of Object.entries(data.files)) {
    if (!name || !item || !Number.isSafeInteger(item.size) || item.size < 0 || !/^[a-f0-9]{64}$/.test(item.sha256)) {
      throw new Error("Baseline chứa dữ liệu file không hợp lệ.");
    }
  }
  return data;
}

async function run(argv, out = console.log, err = console.error) {
  const [command, folder, baselineArg, ...rest] = argv;
  const json = argv.includes("--json");
  if (!["init", "check"].includes(command) || !folder || rest.some(x => x !== "--json") || (baselineArg === "--json" && rest.length)) {
    out(usage());
    return EXIT.ERROR;
  }
  if (command === "init" && json) {
    err("--json chỉ dùng với check.");
    return EXIT.ERROR;
  }
  try {
    const root = await rootPath(folder);
    const baselineFile = await baselinePath(root, baselineArg === "--json" ? undefined : baselineArg);
    if (command === "init") {
      try {
        await fs.access(baselineFile);
        throw new Error(`Baseline đã tồn tại: ${baselineFile}. Hãy dùng tên file khác để tránh ghi đè.`);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }
      const result = await scan(root);
      if (result.errors.length) throw new Error("Không thể tạo baseline vì có lỗi quét:\n" + result.errors.join("\n"));
      const data = { version: 1, root, createdAt: new Date().toISOString(), files: result.files };
      await fs.writeFile(baselineFile, JSON.stringify(data, null, 2) + "\n", { flag: "wx" });
      out(`Đã tạo baseline cho ${Object.keys(result.files).length} file: ${baselineFile}`);
      if (result.skipped.length) out(`Đã bỏ qua ${result.skipped.length} mục (liên kết/file đặc biệt).`);
      return EXIT.OK;
    }
    const data = validateBaseline(JSON.parse(await fs.readFile(baselineFile, "utf8")), root);
    const result = await scan(root);
    const changes = compare(data.files, result.files);
    const report = { root, baseline: baselineFile, scannedAt: new Date().toISOString(), ...changes, skipped: result.skipped, errors: result.errors };
    if (json) out(JSON.stringify(report, null, 2));
    else {
      for (const [label, key] of [["THÊM", "added"], ["SỬA", "modified"], ["XÓA", "deleted"]]) {
        for (const file of report[key]) out(`${label}  ${file}`);
      }
      if (!changes.added.length && !changes.modified.length && !changes.deleted.length && !result.errors.length) out("Không phát hiện thay đổi.");
      if (result.skipped.length) out(`Đã bỏ qua ${result.skipped.length} mục (liên kết/file đặc biệt).`);
      for (const error of result.errors) err(`LỖI  ${error}`);
    }
    if (result.errors.length) return EXIT.ERROR;
    return changes.added.length || changes.modified.length || changes.deleted.length ? EXIT.CHANGED : EXIT.OK;
  } catch (error) {
    err(`Lỗi: ${error.message}`);
    return EXIT.ERROR;
  }
}

if (require.main === module) run(process.argv.slice(2)).then(code => { process.exitCode = code; });

module.exports = { run, scan, compare, isWithin, EXIT };
