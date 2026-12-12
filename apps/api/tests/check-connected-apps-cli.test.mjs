// scripts/check-connected-apps.mjs: the pre-deploy check applies the startup rules.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("../../../scripts/check-connected-apps.mjs", import.meta.url));
const run = (list, ...args) => spawnSync(process.execPath, [script, "-", "--app-url", "https://workspace.example", ...args], {
  input: JSON.stringify(list), encoding: "utf8",
});
const app = { id: "sample-app", label: "Sample app", url: "https://tool.example/work" };

test("a valid list is printed as OpenAMS stores it, earlier option names under current ones", () => {
  const result = run([{ ...app, availableWithoutPlan: true, entryLinks: true }]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout), [{
    ...app, roles: ["admin", "manager", "member", "accountant"], agencies: "all", entryLinks: true, openWhilePending: true,
  }]);
});

test("a preview is printed exactly as sent, and a bad preview link is refused", () => {
  const preview = {
    description: "A sample description.", tagline: "Sample tagline", highlights: ["One sample point."],
    embedUrl: "https://media.example/walkthrough", action: { label: "Turn on Sample app", url: "https://tool.example/start" },
  };
  const result = run([{ ...app, preview }]);
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout)[0].preview, preview);
  for (const [refused, reason] of [
    [{ embedUrl: "https://media.example/walkthrough#t=1" }, /preview embed/],
    [{ embedUrl: "https://workspace.example/demo" }, /preview embed/],
    [{ action: { label: "Go", url: "http://tool.example/" } }, /preview action/],
    [{ tagline: "x".repeat(41) }, /preview\.tagline/],
  ]) {
    const failed = run([{ ...app, preview: { ...preview, ...refused } }]);
    assert.equal(failed.status, 1, JSON.stringify(refused));
    assert.match(failed.stderr, reason);
  }
  const loopback = [{ ...app, preview: { ...preview, embedUrl: "http://127.0.0.1:4600/demo" } }];
  assert.equal(run(loopback).status, 1);
  assert.equal(run(loopback, "--development").status, 0);
});

test("a list OpenAMS would refuse fails with the reason", () => {
  for (const [list, reason] of [
    [[{ ...app, url: "https://workspace.example/app" }], /separate origin/],
    [[{ ...app, unknown: true }], /Unrecognized key/],
    [[{ ...app, openWhilePending: true, availableWithoutPlan: false }], /disagree/],
    [[app, app], /unique/],
  ]) {
    const result = run(list);
    assert.equal(result.status, 1, JSON.stringify(list));
    assert.match(result.stderr, reason);
  }
  const loopback = [{ ...app, url: "http://localhost:4100/" }];
  assert.equal(run(loopback).status, 1);
  assert.equal(run(loopback, "--development").status, 0);
});
