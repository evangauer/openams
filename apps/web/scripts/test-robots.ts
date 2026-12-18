import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { NextRequest } from "next/server";
import nextConfig from "../next.config";
import { GET as getRobotsTxt } from "../src/app/robots.txt/route";
import {
  DISALLOWED_AI_ROBOT_AGENTS,
  ROBOTS_HEADER,
  ROBOTS_TXT,
  WORKSPACE_ROBOTS_METADATA,
} from "../src/lib/robots";
import { proxy } from "../src/proxy";

function parseRobots(text: string) {
  const groups = new Map<string, { allow: boolean; path: string }[]>();
  let current: string[] = [];
  let lastWasAgent = false;
  for (const raw of text.split("\n")) {
    const line = raw.split("#", 1)[0].trim();
    const colon = line.indexOf(":");
    if (colon === -1) continue;
    const key = line.slice(0, colon).trim().toLowerCase();
    const val = line.slice(colon + 1).trim();
    if (key === "user-agent") {
      if (!lastWasAgent) current = [];
      current.push(val.toLowerCase());
      if (!groups.has(val.toLowerCase())) groups.set(val.toLowerCase(), []);
      lastWasAgent = true;
    } else if (key === "allow" || key === "disallow") {
      lastWasAgent = false;
      for (const agent of current) {
        groups.get(agent)!.push({ allow: key === "allow", path: val });
      }
    } else {
      lastWasAgent = false;
    }
  }
  return groups;
}

function isDisallowed(groups: Map<string, { allow: boolean; path: string }[]>, token: string, path: string) {
  const rules = groups.get(token.toLowerCase()) ?? groups.get("*") ?? [];
  let best: { allow: boolean; path: string } | null = null;
  for (const rule of rules) {
    if (!rule.path) continue;
    if (path.startsWith(rule.path)) {
      if (!best || rule.path.length > best.path.length || (rule.path.length === best.path.length && rule.allow)) {
        best = rule;
      }
    }
  }
  return Boolean(best && !best.allow);
}

// 1. Root HTML metadata prevents indexing and caching of the workspace sign-in and shell.
assert.deepEqual(WORKSPACE_ROBOTS_METADATA, { index: false, follow: false, noarchive: true });
const layoutSource = readFileSync(new URL("../src/app/layout.tsx", import.meta.url), "utf8");
assert.match(layoutSource, /robots:\s*WORKSPACE_ROBOTS_METADATA/);

// 2. Next.js static headers attach X-Robots-Tag to all routes, including routes excluded from proxy buffering.
const headerRules = await nextConfig.headers!();
const globalHeaders = headerRules.find((rule) => rule.source === "/:path*");
assert.ok(globalHeaders, "missing /:path* header rule");
assert.equal(
  globalHeaders.headers.find((h) => h.key === "X-Robots-Tag")?.value,
  ROBOTS_HEADER,
);

// 3. The request proxy sets X-Robots-Tag across every mode (not only AMS_PREVIEW=public).
const priorPreview = process.env.AMS_PREVIEW;
try {
  for (const preview of [undefined, "public", "iap"]) {
    if (preview === undefined) delete process.env.AMS_PREVIEW;
    else process.env.AMS_PREVIEW = preview;
    for (const path of ["/", "/f/sample-intake", "/join", "/sign-in/finish", "/api/forms/sample-intake", "/robots.txt"]) {
      const res = await proxy(new NextRequest(`https://ams.example.test${path}`));
      assert.equal(res.headers.get("X-Robots-Tag"), ROBOTS_HEADER, `mode=${preview} path=${path}`);
    }
  }
} finally {
  if (priorPreview === undefined) delete process.env.AMS_PREVIEW;
  else process.env.AMS_PREVIEW = priorPreview;
}

// 4. /robots.txt blocks AI search/grounding/training bots on "/" while letting search crawlers fetch
//    page headers ("/", "/f/...") so X-Robots-Tag: noindex, nofollow, noarchive drops externally linked URLs.
const robotsRes = getRobotsTxt();
assert.equal(robotsRes.status, 200);
assert.equal(robotsRes.headers.get("Content-Type"), "text/plain; charset=utf-8");
assert.equal(robotsRes.headers.get("X-Robots-Tag"), ROBOTS_HEADER);
assert.equal(await robotsRes.text(), ROBOTS_TXT);

const parsed = parseRobots(ROBOTS_TXT);
for (const aiAgent of DISALLOWED_AI_ROBOT_AGENTS) {
  for (const path of ["/", "/f/client-intake", "/join", "/sign-in/finish", "/api/agency/session"]) {
    assert.equal(isDisallowed(parsed, aiAgent, path), true, `${aiAgent} should be disallowed on ${path}`);
  }
}
for (const searchBot of ["Googlebot", "Bingbot", "Applebot"]) {
  assert.equal(isDisallowed(parsed, searchBot, "/api/agency/session"), true);
  assert.equal(isDisallowed(parsed, searchBot, "/api/forms/client-intake/submissions"), true);
  assert.equal(isDisallowed(parsed, searchBot, "/f/client-intake"), false, `${searchBot} must see X-Robots-Tag on /f/`);
  assert.equal(isDisallowed(parsed, searchBot, "/"), false, `${searchBot} must see X-Robots-Tag on /`);
}

console.log("PASS Workspace and hosted-form crawler isolation (X-Robots-Tag, /robots.txt AI vs search bot rules, root metadata).");
