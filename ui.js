"use strict";

const $ = id => document.getElementById(id);
const state = { projects: [], report: null, busy: false, pickerCurrent: null, pickerParent: null };

function samePath(a, b) {
  return a && b && a.replace(/[\\/]+$/, "").toLowerCase() === b.replace(/[\\/]+$/, "").toLowerCase();
}

function selectedProject() {
  return state.projects.find(project => samePath(project.root, $("folder-path").value.trim()));
}

function dateText(iso) {
  return new Intl.DateTimeFormat("vi-VN", { dateStyle: "short", timeStyle: "short" }).format(new Date(iso));
}

async function api(endpoint, options = {}) {
  const response = await fetch(endpoint, options);
  let data;
  try { data = await response.json(); }
  catch { throw new Error("Không đọc được phản hồi từ chương trình."); }
  if (!response.ok) {
    const extra = data.details?.length ? "\n" + data.details.slice(0, 4).join("\n") : "";
    throw new Error((data.error || "Có lỗi xảy ra.") + extra);
  }
  return data;
}

function post(endpoint, data) {
  return api(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-GuardFolder-UI": "1" },
    body: JSON.stringify(data)
  });
}

function notify(message, error = false) {
  const box = error ? $("warning") : $("toast");
  const other = error ? $("toast") : $("warning");
  other.hidden = true;
  box.textContent = message;
  box.hidden = false;
}

function setBusy(value) {
  state.busy = value;
  $("folder-path").disabled = value;
  $("browse-button").disabled = value;
  $("baseline-button").disabled = value;
  $("check-button").disabled = value;
  $("canary-button").disabled = value;
  if (value) $("action-note").textContent = "Đang xử lý, vui lòng chờ...";
  else renderActions();
}

function renderActions() {
  if (state.busy) return;
  const folder = $("folder-path").value.trim();
  const project = selectedProject();
  $("baseline-button").textContent = project ? "Cập nhật bản chuẩn" : "Tạo bản chuẩn";
  $("baseline-button").disabled = !folder;
  $("check-button").disabled = !project;
  $("canary-button").disabled = !folder;
  $("action-note").textContent = !folder ? "Chưa chọn thư mục" : project
    ? `Bản chuẩn: ${dateText(project.baselineAt)} · ${project.fileCount} file`
    : "Chưa có bản chuẩn cho thư mục này";
}

function renderProjects() {
  $("project-count").textContent = state.projects.length;
  const list = $("project-list");
  list.replaceChildren();
  if (!state.projects.length) {
    const empty = document.createElement("div");
    empty.className = "sidebar-empty";
    empty.textContent = "Chưa có thư mục. Hãy tạo bản chuẩn đầu tiên.";
    list.append(empty);
    return;
  }
  for (const project of state.projects) {
    const button = document.createElement("button");
    button.type = "button";
    button.className = "project-item" + (samePath(project.root, $("folder-path").value.trim()) ? " active" : "");
    button.title = project.root;
    const name = document.createElement("span");
    name.className = "project-name";
    name.textContent = project.root.split(/[\\/]/).filter(Boolean).at(-1) || project.root;
    const location = document.createElement("span");
    location.className = "project-path";
    location.textContent = project.root;
    button.append(name, location);
    button.addEventListener("click", () => { if (!state.busy) setPath(project.root); });
    list.append(button);
  }
}

function setPath(value) {
  $("folder-path").value = value;
  state.report = null;
  resetReport();
  renderProjects();
  renderActions();
  loadHistory();
}

function resetReport() {
  for (const id of ["added-count", "modified-count", "deleted-count"]) $(id).textContent = "—";
  $("scan-meta").textContent = selectedProject()
    ? "Bản chuẩn đã có. Bấm Quét thay đổi để kiểm tra."
    : "Tạo bản chuẩn, sau đó quét để xem thay đổi.";
  $("table-subtitle").textContent = "Chưa có kết quả quét.";
  $("html-button").disabled = true;
  $("json-button").disabled = true;
  $("csv-button").disabled = true;
  $("filter").value = "all";
  $("search").value = "";
  renderTable();
}

function rows() {
  if (!state.report) return [];
  return [
    ...state.report.added.map(file => ({ file, type: "added", label: "File mới" })),
    ...state.report.modified.map(file => ({ file, type: "modified", label: "Đã sửa" })),
    ...state.report.deleted.map(file => ({ file, type: "deleted", label: "Đã xóa" }))
  ];
}

function renderTable() {
  const body = $("changes-body");
  body.replaceChildren();
  const filter = $("filter").value;
  const search = $("search").value.trim().toLowerCase();
  const visible = rows().filter(row => (filter === "all" || row.type === filter) && row.file.toLowerCase().includes(search));
  if (!visible.length) {
    const tr = document.createElement("tr");
    const cell = document.createElement("td");
    cell.colSpan = 2;
    cell.className = "empty-cell";
    const icon = document.createElement("span"); icon.className = "empty-icon"; icon.textContent = state.report ? "✓" : "◎";
    const title = document.createElement("strong"); title.textContent = state.report ? "Không có file phù hợp" : "Chưa có dữ liệu";
    const detail = document.createElement("span"); detail.textContent = state.report
      ? (rows().length ? "Thử bỏ bộ lọc hoặc từ khóa tìm kiếm." : "Không phát hiện thay đổi so với bản chuẩn.")
      : "Chọn thư mục, tạo bản chuẩn rồi quét thay đổi.";
    cell.append(icon, title, detail); tr.append(cell); body.append(tr);
    return;
  }
  for (const row of visible) {
    const tr = document.createElement("tr");
    const fileCell = document.createElement("td"); fileCell.className = "file-name"; fileCell.textContent = row.file;
    const statusCell = document.createElement("td");
    const badge = document.createElement("span"); badge.className = `badge badge-${row.type}`; badge.textContent = row.label;
    statusCell.append(badge); tr.append(fileCell, statusCell); body.append(tr);
  }
}

function showReport(report) {
  state.report = report;
  $("added-count").textContent = report.added.length;
  $("modified-count").textContent = report.modified.length;
  $("deleted-count").textContent = report.deleted.length;
  $("scan-meta").textContent = `Quét lúc ${dateText(report.scannedAt)} · ${report.scannedCount} file · Bản chuẩn ${dateText(report.project.baselineAt)}`;
  const total = rows().length;
  $("table-subtitle").textContent = total ? `${total} thay đổi được phát hiện.` : "Không phát hiện thay đổi.";
  $("html-button").disabled = false;
  $("json-button").disabled = false;
  $("csv-button").disabled = false;
  $("warning").hidden = true;
  if (report.canaryTriggered) notify("CẢNH BÁO ĐỎ (RANSOMWARE / XÂM NHẬP): Tệp bẫy Canary Honeypot đã bị sửa hoặc xóa!", true);
  else if (report.errors.length) notify(`Có ${report.errors.length} lỗi khi đọc file. Kết quả có thể chưa đầy đủ: ${report.errors.slice(0, 3).join("; ")}`, true);
  else if (report.skipped.length) notify(`Đã bỏ qua ${report.skipped.length} liên kết hoặc file đặc biệt.`, true);
  else if (!total) notify("Quét xong: không phát hiện thay đổi.");
  else notify(`Quét xong: phát hiện ${total} thay đổi.`);
  renderTable();
}

async function refreshProjects() {
  state.projects = (await api("/api/projects")).projects;
  renderProjects();
  renderActions();
}

async function baseline() {
  const folder = $("folder-path").value.trim();
  if (!folder) return;
  const existing = selectedProject();
  if (existing && !confirm("Cập nhật bản chuẩn sẽ chấp nhận trạng thái hiện tại của thư mục. Bản chuẩn cũ vẫn được lưu. Tiếp tục?")) return;
  setBusy(true);
  $("toast").hidden = true; $("warning").hidden = true;
  try {
    const result = await post("/api/baseline", { path: folder, replace: !!existing });
    await refreshProjects();
    setPath(result.project.root);
    notify(`Đã lưu bản chuẩn cho ${result.project.fileCount} file. Bấm Quét thay đổi để kiểm tra.`);
    if (result.skipped.length) $("action-note").textContent += ` · Bỏ qua ${result.skipped.length} mục`;
  } catch (error) { notify(error.message, true); }
  finally { setBusy(false); }
}

async function check() {
  const folder = $("folder-path").value.trim();
  if (!folder) return;
  state.report = null;
  resetReport();
  setBusy(true);
  $("toast").hidden = true; $("warning").hidden = true;
  try { showReport(await post("/api/check", { path: folder })); }
  catch (error) { notify(error.message, true); }
  finally { setBusy(false); }
}

function download(name, content, type) {
  const blob = new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url; anchor.download = name; document.body.append(anchor); anchor.click(); anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function csvCell(value) {
  const safe = /^[=+\-@\t\r]/.test(String(value)) ? "'" + value : String(value);
  return '"' + safe.replaceAll('"', '""') + '"';
}

function exportReport(format) {
  if (!state.report) return;
  const stamp = new Date(state.report.scannedAt).toISOString().replace(/[:.]/g, "-");
  if (format === "json") return download(`GuardFolder-${stamp}.json`, JSON.stringify(state.report, null, 2), "application/json");
  if (format === "html") {
    const esc = s => String(s || "").replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;");
    const list = rows().map(r => `<tr><td><code>${esc(r.file)}</code></td><td><strong>${esc(r.label)}</strong></td></tr>`).join("");
    const hmacBadge = state.report.baselineSigned ? (state.report.signatureValid ? "HMAC-SHA256 Verified" : "HMAC INVALID") : "Unsigned";
    const doc = `<!doctype html><html lang="vi"><head><meta charset="utf-8"><title>GuardFolder Audit Report</title><style>body{font-family:Segoe UI,Arial,sans-serif;max-width:960px;margin:24px auto;padding:0 16px;color:#0f172a}table{width:100%;border-collapse:collapse;margin-top:14px;font-size:13px}th,td{border:1px solid #cbd5e1;padding:8px;text-align:left}th{background:#0f172a;color:#fff}</style></head><body><h1>GuardFolder — Báo Cáo Toàn Vẹn Tệp Tin (FIM)</h1><p>Thư mục: <code>${esc(state.report.project.root)}</code> | Thời điểm quét: ${esc(state.report.scannedAt)} | Chữ ký bản chuẩn: <strong>${hmacBadge}</strong> | Tổng tệp: ${state.report.scannedCount}</p><p>Thêm: <strong>${state.report.added.length}</strong> · Sửa: <strong>${state.report.modified.length}</strong> · Xóa: <strong>${state.report.deleted.length}</strong></p><table><thead><tr><th>Tệp tin</th><th>Trạng thái</th></tr></thead><tbody>${list || '<tr><td colspan="2">Không phát hiện thay đổi.</td></tr>'}</tbody></table></body></html>`;
    return download(`GuardFolder-${stamp}.html`, doc, "text/html;charset=utf-8");
  }
  const lines = [["Đường dẫn gốc", "File", "Trạng thái", "Thời điểm quét"],
    ...rows().map(row => [state.report.project.root, row.file, row.label, state.report.scannedAt])];
  download(`GuardFolder-${stamp}.csv`, "\uFEFF" + lines.map(line => line.map(csvCell).join(",")).join("\r\n"), "text/csv;charset=utf-8");
}

async function browseTo(folder) {
  try {
    const data = await api("/api/browse" + (folder ? "?path=" + encodeURIComponent(folder) : ""));
    state.pickerCurrent = data.current;
    state.pickerParent = data.parent;
    $("picker-path").textContent = data.current || "Các ổ đĩa";
    $("picker-up").disabled = !data.current;
    $("picker-select").disabled = !data.current;
    const list = $("picker-list"); list.replaceChildren();
    if (!data.entries.length) {
      const empty = document.createElement("div"); empty.className = "picker-empty"; empty.textContent = "Không có thư mục con."; list.append(empty);
    }
    for (const entry of data.entries) {
      const button = document.createElement("button"); button.type = "button"; button.className = "picker-entry";
      button.textContent = "▸  " + entry.name;
      button.addEventListener("click", () => browseTo(entry.path));
      list.append(button);
    }
  } catch (error) { notify(error.message, true); return false; }
}

function closePicker() { $("picker").hidden = true; }

let watchTimer = null;
async function refreshWatchStatus() {
  try {
    const st = await api("/api/watch/status");
    $("watch-pill").textContent = st.active ? "ĐANG GIÁM SÁT" : "TẮT";
    $("watch-button").textContent = st.active ? "Tắt giám sát Real-time" : "Bật giám sát Real-time";
    if (!st.active) {
      if (watchTimer) { clearInterval(watchTimer); watchTimer = null; }
      $("watch-feed").textContent = "Chưa bật giám sát thời gian thực.";
      return;
    }
    if (!watchTimer) watchTimer = setInterval(refreshWatchStatus, 2500);
    if (!st.events.length) {
      $("watch-feed").textContent = `Đang theo dõi ${st.folder} — Chưa có sự kiện mới.`;
    } else {
      $("watch-feed").textContent = st.events.slice(0, 6).map(e => `[${dateText(e.timestamp)}] ${e.eventType.toUpperCase()} -> ${e.filename}`).join("  |  ");
    }
  } catch {}
}

async function toggleWatch() {
  const folder = $("folder-path").value.trim();
  try {
    const st = await api("/api/watch/status");
    if (st.active) {
      await post("/api/watch/stop", {});
      if (watchTimer) { clearInterval(watchTimer); watchTimer = null; }
      notify("Đã dừng giám sát thời gian thực.");
    } else {
      if (!folder) return notify("Hãy chọn thư mục trước khi bật giám sát.", true);
      await post("/api/watch/start", { path: folder });
      if (!watchTimer) watchTimer = setInterval(refreshWatchStatus, 2500);
      notify(`Đang giám sát thời gian thực: ${folder}`);
    }
    await refreshWatchStatus();
  } catch (error) { notify(error.message, true); }
}

async function saveTelegram() {
  try {
    const res = await post("/api/alerts/config", {
      enabled: true,
      botToken: $("tg-token").value.trim(),
      chatId: $("tg-chat").value.trim(),
    });
    notify(res.hasToken && res.chatId ? "Đã lưu cấu hình cảnh báo Telegram (Bật)." : "Đã lưu cấu hình (cần đủ Token và Chat ID để gửi).");
  } catch (error) { notify(error.message, true); }
}

async function testTelegram() {
  try {
    const res = await post("/api/alerts/test", {
      botToken: $("tg-token").value.trim(),
      chatId: $("tg-chat").value.trim(),
      path: $("folder-path").value.trim(),
    });
    notify(res.sent ? "Đã gửi tin nhắn kiểm thử tới Telegram thành công!" : (res.reason || "Không thể gửi."), !res.sent);
  } catch (error) { notify(error.message, true); }
}

$("watch-button").addEventListener("click", toggleWatch);
$("tg-save").addEventListener("click", saveTelegram);
$("tg-test").addEventListener("click", testTelegram);
api("/api/alerts/config").then(cfg => { if (cfg.chatId) $("tg-chat").value = cfg.chatId; }).catch(() => {});
refreshWatchStatus();

$("folder-path").addEventListener("input", () => {
  state.report = null;
  resetReport();
  renderProjects();
  renderActions();
  if (selectedProject()) loadHistory();
  else $("history-box").textContent = "Lịch sử bản chuẩn: Chọn thư mục đã lưu để xem các snapshot đã ký HMAC-SHA256.";
});
$("baseline-button").addEventListener("click", baseline);
$("check-button").addEventListener("click", check);
$("filter").addEventListener("change", renderTable);
$("search").addEventListener("input", renderTable);
async function loadHistory() {
  const folder = $("folder-path").value.trim();
  if (!folder) {
    $("history-box").textContent = "Lịch sử bản chuẩn: Chọn thư mục để xem các snapshot đã ký HMAC-SHA256.";
    return;
  }
  try {
    const data = await api("/api/history?path=" + encodeURIComponent(folder));
    if (!data.snapshots.length) {
      $("history-box").textContent = "Lịch sử bản chuẩn: Chưa có snapshot nào cho thư mục này.";
      return;
    }
    $("history-box").textContent = "Snapshot HMAC-SHA256 (" + data.snapshots.length + "): " +
      data.snapshots.slice(0, 4).map(s => `${dateText(s.createdAt)} (${s.fileCount} file · ${s.signed ? (s.valid ? "HMAC OK" : "GIẢ MẠO!") : "v1"})`).join("  |  ");
  } catch {}
}

async function loadAuditChain() {
  try {
    const ch = await api("/api/audit-chain");
    if (!ch.valid) {
      $("audit-box").textContent = `CẢNH BÁO DFIR: Chuỗi băm nhật ký bị đứt tại dòng #${ch.brokenAtSeq} (${ch.reason})!`;
      return;
    }
    if (!ch.count) {
      $("audit-box").textContent = "Nhật ký Hash-Chain: Chưa có sự kiện nào được ghi.";
      return;
    }
    const latest = ch.entries[0];
    $("audit-box").textContent = `Nhật ký Hash-Chain: HỢP LỆ (${ch.count} sự kiện nối chuỗi SHA-256) · Mới nhất: [${latest.action}] ${latest.summary} (hash ${latest.entryHash.slice(0, 10)}…)`;
  } catch {}
}

async function deployCanary() {
  const folder = $("folder-path").value.trim();
  if (!folder) return notify("Hãy chọn thư mục trước khi đặt bẫy Canary.", true);
  setBusy(true);
  try {
    const d = await post("/api/canary", { path: folder });
    await refreshProjects();
    setPath(d.project.root);
    notify(`Đã đặt bẫy Canary (${d.filename}) và tự động ký khóa bản chuẩn HMAC-SHA256 (${d.project.fileCount} file)!`);
    loadAuditChain();
  } catch (error) { notify(error.message, true); }
  finally { setBusy(false); }
}

$("canary-button").addEventListener("click", deployCanary);
$("html-button").addEventListener("click", () => exportReport("html"));
$("json-button").addEventListener("click", () => exportReport("json"));
$("csv-button").addEventListener("click", () => exportReport("csv"));
$("folder-path").addEventListener("change", loadHistory);
$("baseline-button").addEventListener("click", () => setTimeout(() => { loadHistory(); loadAuditChain(); }, 700));
$("check-button").addEventListener("click", () => setTimeout(loadAuditChain, 700));
loadAuditChain();
$("browse-button").addEventListener("click", async () => {
  $("picker").hidden = false;
  const current = $("folder-path").value.trim();
  if (!current || await browseTo(current) === false) await browseTo(null);
});
$("picker-close").addEventListener("click", closePicker);
$("picker").addEventListener("click", event => { if (event.target === $("picker")) closePicker(); });
$("picker-up").addEventListener("click", () => browseTo(state.pickerParent));
$("picker-select").addEventListener("click", () => { if (state.pickerCurrent) setPath(state.pickerCurrent); closePicker(); });
document.addEventListener("keydown", event => { if (event.key === "Escape" && !$("picker").hidden) closePicker(); });

refreshProjects().then(() => {
  if (state.projects.length) setPath(state.projects[0].root);
  else resetReport();
}).catch(error => notify(error.message, true));
