#!/usr/bin/env node
// Checks a connected-app list (docs/connected-apps.md) with the same rules OpenAMS applies
// at startup and to PUT /api/internal/access/v1/apps, before you deploy it or send it.
//
//   npm run check:apps -- apps.json --app-url https://app.example.org [--development]
//   AMS_APPS='[...]' AMS_APP_URL=https://app.example.org npm run check:apps
//
// The list comes from the file named (or "-" for standard input), else AMS_APPS. On success
// it prints the list as OpenAMS will store and report it (earlier option names read under
// their current ones) and exits 0; otherwise it prints the problem and exits 1.
import { readFileSync } from "node:fs";
import { checkConnectedApps, connectedAppEntry } from "@openams/contracts/connected-apps";

const args = process.argv.slice(2);
const flag = (name) => {
  const index = args.indexOf(name);
  return index === -1 ? undefined : args[index + 1];
};
const appUrl = flag("--app-url") ?? process.env.AMS_APP_URL;
const development = args.includes("--development");
const source = args.find((arg, index) => !arg.startsWith("--") && args[index - 1] !== "--app-url");

let text;
try {
  text = source === "-" ? readFileSync(0, "utf8") : source ? readFileSync(source, "utf8") : process.env.AMS_APPS;
} catch (error) {
  console.error(`Could not read ${source}: ${error.message}`);
  process.exit(2);
}
if (!text?.trim()) {
  console.error("Usage: npm run check:apps -- <apps.json | -> --app-url <https://workspace-url> [--development]\n" +
    "       (or set AMS_APPS and AMS_APP_URL)");
  process.exit(2);
}

try {
  const apps = checkConnectedApps(JSON.parse(text), appUrl, development);
  console.log(JSON.stringify(apps.map(connectedAppEntry), null, 2));
} catch (error) {
  const issues = Array.isArray(error?.issues)
    ? error.issues.map((issue) => `${issue.path.length ? issue.path.join(".") : "list"}: ${issue.message}`)
    : [error instanceof Error ? error.message : String(error)];
  console.error(`The connected-app list would be refused:\n${issues.map((issue) => `- ${issue}`).join("\n")}`);
  process.exit(1);
}
