"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs/promises");
const os = require("node:os");
const path = require("node:path");
const { run, EXIT } = require("./guardfolder");

test("detects added, modified and deleted files, then reports clean state", async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "guardfolder-"));
  try {
    const watched = path.join(temp, "watched");
    const baseline = path.join(temp, "baseline.json");
    await fs.mkdir(path.join(watched, "nested"), { recursive: true });
    await fs.writeFile(path.join(watched, "a.txt"), "original");
    await fs.writeFile(path.join(watched, "nested", "b.txt"), "remove me");
    const messages = [];
    const errors = [];
    assert.equal(await run(["init", watched, baseline], x => messages.push(x), x => errors.push(x)), EXIT.OK);
    assert.equal(await run(["check", watched, baseline], x => messages.push(x), x => errors.push(x)), EXIT.OK);
    assert.match(messages.at(-1), /Không phát hiện thay đổi/);
    await fs.writeFile(path.join(watched, "a.txt"), "changed!");
    await fs.rm(path.join(watched, "nested", "b.txt"));
    await fs.writeFile(path.join(watched, "new.txt"), "new");
    messages.length = 0;
    assert.equal(await run(["check", watched, baseline, "--json"], x => messages.push(x), x => errors.push(x)), EXIT.CHANGED);
    const report = JSON.parse(messages[0]);
    assert.deepEqual(report.added, ["new.txt"]);
    assert.deepEqual(report.modified, ["a.txt"]);
    assert.deepEqual(report.deleted, ["nested/b.txt"]);
    assert.deepEqual(errors, []);
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
});

test("refuses a baseline inside the watched tree and never overwrites a baseline", async () => {
  const temp = await fs.mkdtemp(path.join(os.tmpdir(), "guardfolder-"));
  try {
    const watched = path.join(temp, "watched");
    const baseline = path.join(temp, "baseline.json");
    await fs.mkdir(watched);
    const errors = [];
    assert.equal(await run(["init", watched, path.join(watched, "baseline.json")], () => {}, x => errors.push(x)), EXIT.ERROR);
    assert.match(errors[0], /bên ngoài/);
    assert.equal(await run(["init", watched, baseline], () => {}, x => errors.push(x)), EXIT.OK);
    const before = await fs.readFile(baseline, "utf8");
    assert.equal(await run(["init", watched, baseline], () => {}, x => errors.push(x)), EXIT.ERROR);
    assert.equal(await fs.readFile(baseline, "utf8"), before);
  } finally {
    await fs.rm(temp, { recursive: true, force: true });
  }
});
