import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";

const read = (path) => readFile(new URL(path, import.meta.url), "utf8");
export async function buildCarrierCheck() {
  const [template, reader, app] = await Promise.all([
    read("./carrier-check/index.html"),
    read("../packages/contracts/dist/al3-reader.js"),
    read("./carrier-check/check.js"),
  ]);
  // An inline module lets a local file run without a server or other assets.
  const script = [reader, app].join("\n").replaceAll("\r\n", "\n");
  if (/<\/script/i.test(script)) throw new Error("Unexpected script boundary");
  const hash = createHash("sha256").update(script).digest("base64");
  return template
    .replace("SCRIPT_HASH", hash)
    .replace(
      "<!-- INLINE_MODULE -->",
      () => '<script type="module">' + script + "</script>",
    );
}

if (import.meta.main) {
  const output = process.argv[2];
  if (!output || !output.endsWith(".html") || process.argv.length !== 3)
    throw new Error("Provide a new output path ending in .html");
  await writeFile(output, await buildCarrierCheck(), {
    flag: "wx",
    mode: 0o600,
  });
}
