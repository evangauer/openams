// Standalone Node 24 connector. Reads completed exports only. No mailbox access.
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
} from "node:crypto";
import { constants } from "node:fs";
import {
  lstat,
  mkdir,
  open,
  opendir,
  readFile,
  realpath,
} from "node:fs/promises";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const maxBytes = 20 * 1024 * 1024;
const formats = /\.(al3|dat|xml|pdf|[0-9]{3})$/i;
const safeName = /^[^\x00-\x1f\x7f\\/:*?"<>|]{1,200}$/u;

function destination({ server, key }) {
  const url = new URL(server);
  if (
    !/^oacf_[a-f0-9]{64}$/.test(key) ||
    url.origin !== server ||
    !(
      url.protocol === "https:" ||
      (url.protocol === "http:" &&
        ["127.0.0.1", "localhost"].includes(url.hostname))
    )
  )
    throw new Error("Invalid connector configuration");
  return new URL("/api/carrier-files", url);
}

// The producer should rename a completed file into the folder. For older
// exporters, require an unchanged regular file across two scans and the read.
function stamp(info) {
  return [info.dev, info.ino, info.size, info.mtimeNs, info.ctimeNs].join("/");
}
async function inspect(folder) {
  const seen = new Map();
  let errors = 0;
  for await (const entry of await opendir(folder)) {
    const name = entry.name;
    if (name.startsWith(".") || !formats.test(name) || !entry.isFile())
      continue;
    try {
      const info = await lstat(join(folder, name), { bigint: true });
      if (
        !info.isFile() ||
        info.nlink !== 1n ||
        info.size > maxBytes ||
        !safeName.test(name) ||
        name !== name.trim()
      ) {
        errors++;
        continue;
      }
      seen.set(name, stamp(info));
    } catch {
      errors++;
    }
  }
  return { seen, errors };
}
async function readStable(path, expected) {
  const file = await open(
    path,
    constants.O_RDONLY |
      (constants.O_NOFOLLOW ?? 0) |
      (constants.O_NONBLOCK ?? 0),
  );
  try {
    const info = await file.stat({ bigint: true });
    if (
      !info.isFile() ||
      info.nlink !== 1n ||
      info.size === 0n ||
      stamp(info) !== expected
    )
      return;
    const data = Buffer.alloc(Number(info.size));
    let offset = 0;
    while (offset < data.length) {
      const { bytesRead } = await file.read(
        data,
        offset,
        data.length - offset,
        offset,
      );
      if (!bytesRead) return;
      offset += bytesRead;
    }
    if (
      stamp(await file.stat({ bigint: true })) === expected &&
      stamp(await lstat(path, { bigint: true })) === expected
    )
      return data;
  } finally {
    await file.close();
  }
}

// Keep pending copies even if the producer later reuses a filename. After
// confirmation only the digest and receipt time are needed for deduplication.
export async function connector({
  folder,
  config,
  state = join(homedir(), ".openams", "connector"),
}) {
  const url = destination(config);
  const root = await realpath(folder);
  if (!(await lstat(resolve(folder))).isDirectory())
    throw new Error("Choose a regular directory");
  await mkdir(state, { recursive: true, mode: 0o700 });
  const key = createHash("sha256")
    .update("queue-v1:" + config.key)
    .digest();
  const db = new DatabaseSync(
    join(
      state,
      sha(JSON.stringify([root, url.origin, config.key])) + ".sqlite",
    ),
  );
  db.exec(
    "PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS files(hash TEXT PRIMARY KEY, pending BLOB, received TEXT)",
  );
  const known = db.prepare("SELECT 1 FROM files WHERE hash=?");
  const insert = db.prepare(
    "INSERT OR IGNORE INTO files(hash,pending) VALUES (?,?)",
  );
  const done = db.prepare(
    "UPDATE files SET pending=NULL, received=? WHERE hash=?",
  );
  const pending = db.prepare("SELECT pending FROM files WHERE hash=?");
  const queue = db.prepare(
    "SELECT hash FROM files WHERE pending IS NOT NULL ORDER BY rowid",
  );
  const queuedBytes = db.prepare(
    "SELECT coalesce(sum(length(pending)),0) AS total FROM files",
  );

  function stage(name, bytes, hash) {
    const nonce = randomBytes(12);
    const cipher = createCipheriv("aes-256-gcm", key, nonce);
    cipher.setAAD(Buffer.from(hash));
    const data = Buffer.concat([
      cipher.update(name + "\0", "utf8"),
      cipher.update(bytes),
      cipher.final(),
    ]);
    insert.run(hash, Buffer.concat([nonce, cipher.getAuthTag(), data]));
  }
  async function deliver(hash) {
    const row = pending.get(hash);
    if (!row?.pending) return 0;
    const raw = Buffer.from(row.pending);
    const decipher = createDecipheriv("aes-256-gcm", key, raw.subarray(0, 12));
    decipher.setAuthTag(raw.subarray(12, 28));
    decipher.setAAD(Buffer.from(hash));
    const data = Buffer.concat([
      decipher.update(raw.subarray(28)),
      decipher.final(),
    ]);
    const split = data.indexOf(0);
    const response = await fetch(url, {
      method: "POST",
      redirect: "manual",
      signal: AbortSignal.timeout(60000),
      headers: {
        authorization: "Bearer " + config.key,
        "content-type": "application/octet-stream",
        "x-file-name": encodeURIComponent(data.subarray(0, split).toString()),
        "x-file-sha256": hash,
      },
      body: data.subarray(split + 1),
    });
    if (response.status !== 200 && response.status !== 201) {
      await response.body?.cancel();
      return response.status || 502;
    }
    const receipt = await response.json();
    if (receipt?.sha256 !== hash || receipt.bytes !== data.length - split - 1)
      return 502;
    done.run(new Date().toISOString(), hash);
    return 0;
  }
  const staged = new Map();
  return {
    close: () => db.close(),
    async scan(settleMs = 5000) {
      if ((await realpath(root)) !== root || !(await lstat(root)).isDirectory())
        throw new Error("The export folder changed.");
      const first = await inspect(root);
      await wait(settleMs);
      const second = await inspect(root);
      const result = {
        confirmed: 0,
        known: 0,
        deferred: 0,
        errors: second.errors,
        pending: 0,
        status: 0,
      };
      for (const name of staged.keys()) {
        if (!second.seen.has(name)) staged.delete(name);
      }
      let size = queuedBytes.get().total;
      for (const [name, version] of second.seen) {
        if (first.seen.get(name) !== version) {
          result.deferred++;
          continue;
        }
        if (staged.get(name) === version) {
          result.known++;
          continue;
        }
        try {
          const bytes = await readStable(join(root, name), version);
          if (!bytes) {
            result.deferred++;
            continue;
          }
          const hash = sha(bytes);
          if (known.get(hash)) {
            staged.set(name, version);
            result.known++;
            continue;
          }
          if (size + bytes.length > 256 * 1024 * 1024) {
            result.deferred++;
            continue;
          }
          stage(name, bytes, hash);
          staged.set(name, version);
          size += bytes.length + Buffer.byteLength(name) + 29;
        } catch {
          result.errors++;
        }
      }
      for (const { hash } of queue.all()) {
        try {
          const status = await deliver(hash);
          if (status) {
            result.status = status;
            if (![400, 413, 415, 422].includes(status)) break;
          } else result.confirmed++;
        } catch {
          result.errors++;
          break;
        }
      }
      result.pending = queue.all().length;
      return result;
    },
  };
}

if (import.meta.main) {
  try {
    const { values } = parseArgs({
      options: {
        config: { type: "string" },
        folder: { type: "string" },
        once: { type: "boolean" },
      },
    });
    const config = JSON.parse(await readFile(values.config, "utf8"));
    const client = await connector({ folder: values.folder, config });
    try {
      do {
        const result = await client.scan();
        console.log(new Date().toISOString(), JSON.stringify(result));
        if (values.once || result.status === 401 || result.status === 403) {
          if (result.errors || result.pending || result.deferred)
            process.exitCode = 1;
          break;
        }
        await wait(result.status || result.errors ? 60000 : 25000);
      } while (true);
    } finally {
      client.close();
    }
  } catch {
    console.error(
      "Check the configuration, folder and local storage. Usage: node carrier-connector.mjs --config <file.json> --folder <directory> [--once]",
    );
    process.exitCode = 1;
  }
}
