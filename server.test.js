"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const path = require("node:path");

test("local UI API creates, checks, and updates a baseline", async () => {
  const temp = await fs.mkdtemp(path.join(__dirname, "test-temp-"));
  process.env.GUARDFOLDER_DATA_DIR = path.join(temp, "data");
  const { startServer } = require("./server");
  const watched = path.join(temp, "watched");
  await fs.mkdir(watched);
  await fs.writeFile(path.join(watched, "keep.txt"), "before");
  await fs.writeFile(path.join(watched, "delete.txt"), "remove");
  const { server, url } = await startServer({ launchBrowser: false });
  const post = (route, body, headers = {}) => fetch(new URL(route, url), {
    method: "POST",
    headers: { "Content-Type": "application/json", "X-GuardFolder-UI": "1", Origin: url.slice(0, -1), ...headers },
    body: JSON.stringify(body)
  });
  try {
    const page = await fetch(url);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Theo dõi tính toàn vẹn file/);
    const script = await fetch(new URL("/ui.js", url));
    assert.equal(script.status, 200);
    assert.match(await script.text(), /Quét thay đổi/);
    const directory = await fetch(new URL("/api/browse?path=" + encodeURIComponent(temp), url));
    const listing = await directory.json();
    assert.equal(listing.current, temp);
    assert.ok(listing.entries.some(x => x.name === "watched"));
    const empty = await fetch(new URL("/api/projects", url));
    assert.deepEqual((await empty.json()).projects, []);
    const unauthorized = await post("/api/baseline", { path: watched }, { Origin: "https://example.invalid" });
    assert.equal(unauthorized.status, 403);
    const created = await post("/api/baseline", { path: watched });
    assert.equal(created.status, 200);
    assert.equal((await created.json()).project.fileCount, 2);
    const clean = await post("/api/check", { path: watched });
    assert.deepEqual((await clean.json()).added, []);
    await fs.writeFile(path.join(watched, "keep.txt"), "after!");
    await fs.rm(path.join(watched, "delete.txt"));
    await fs.writeFile(path.join(watched, "new.txt"), "new");
    const changed = await post("/api/check", { path: watched });
    const report = await changed.json();
    assert.deepEqual(report.added, ["new.txt"]);
    assert.deepEqual(report.modified, ["keep.txt"]);
    assert.deepEqual(report.deleted, ["delete.txt"]);
    const updated = await post("/api/baseline", { path: watched, replace: true });
    assert.equal(updated.status, 200);
    const fresh = await post("/api/check", { path: watched });
    const freshReport = await fresh.json();
    assert.deepEqual(freshReport.added, []);
    assert.deepEqual(freshReport.modified, []);
    assert.deepEqual(freshReport.deleted, []);
    const snapshots = await fs.readdir(path.join(temp, "data", "baselines"));
    assert.equal(snapshots.length, 2);
    const inside = await post("/api/baseline", { path: temp });
    assert.equal(inside.status, 400);
  } finally {
    await new Promise(resolve => server.close(resolve));
    await fs.rm(temp, { recursive: true, force: true });
  }
});

test("all referenced UI element ids exist in the page", async () => {
  const html = await fs.readFile(path.join(__dirname, "index.html"), "utf8");
  const script = await fs.readFile(path.join(__dirname, "ui.js"), "utf8");
  const ids = [...script.matchAll(/\$\("([\w-]+)"\)/g)].map(match => match[1]);
  for (const id of new Set(ids)) assert.match(html, new RegExp(`id="${id}"`), `Missing element: ${id}`);
});
