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
  mkdtemp,
  open,
  opendir,
  readFile,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { setTimeout as wait } from "node:timers/promises";
import { parseArgs } from "node:util";

const sha = (bytes) => createHash("sha256").update(bytes).digest("hex");
const maxBytes = (name) =>
  /\.changes\.csv$/i.test(name) ? 200_000 : 20 * 1024 * 1024;
const formats = /\.(al3|dat|xml|pdf|changes\.csv|[0-9]{3})$/i;
const safeName =
  /^[^\u202a-\u202e\u2066-\u2069\x00-\x1f\x7f\\/:*?"<>|]{1,200}$/u;

function destination({ server, key }, direct = false) {
  const url = new URL(server);
  if (
    !(direct ? /^oacd_[a-f0-9]{64}$/ : /^oacf_[a-f0-9]{64}$/).test(key) ||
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

// Stability detects concurrent writes. Only the producer knows when a file is complete.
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
        info.size > maxBytes(name) ||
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

// A paused writer can appear stable for minutes. For unattended intake, the
// producer must publish the digest of the closed file in a sibling marker.
async function completionDigest(path) {
  const marker = path + ".ready";
  try {
    const info = await lstat(marker, { bigint: true });
    if (
      !info.isFile() ||
      info.nlink !== 1n ||
      info.size < 64n ||
      info.size > 66n
    )
      return;
    const data = await readStable(marker, stamp(info));
    return (
      data && /^([a-f0-9]{64})(?:\r?\n)?$/.exec(data.toString("latin1"))?.[1]
    );
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
}

// Called only after the exporting process reports completion. Create a new
// copy first and publish its digest last. Never replace another delivery.
export async function stageCompleted(source, folder) {
  const name = basename(source);
  const info = await lstat(source, { bigint: true });
  if (
    !formats.test(name) ||
    !safeName.test(name) ||
    name.startsWith(".") ||
    name.trim() !== name ||
    !info.isFile() ||
    info.nlink !== 1n ||
    info.size === 0n ||
    info.size > maxBytes(name) ||
    !(await lstat(resolve(folder))).isDirectory()
  )
    throw new Error(
      "Choose a completed regular file and a dedicated pickup folder.",
    );
  const bytes = await readStable(source, stamp(info));
  if (!bytes) throw new Error("The source changed during staging.");
  const target = join(await realpath(folder), name);
  const marker = target + ".ready";
  // A stale marker must never authorize a partial write to a reused path.
  try {
    await lstat(marker);
    throw new Error("A completion marker already exists.");
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
  }
  const options = { flag: "wx", mode: 0o600, flush: true };
  await writeFile(target, bytes, options);
  await writeFile(marker, sha(bytes), options);
}

// Keep pending copies even if the producer later reuses a filename. After
// confirmation only the digest and receipt time are needed for deduplication.
export async function connector({
  folder,
  config,
  requireReady = true,
  state = join(homedir(), ".openams", "connector"),
}) {
  const url = destination(config);
  const root = await realpath(folder);
  const original = await lstat(resolve(folder), { bigint: true });
  if (!original.isDirectory()) throw new Error("Choose a regular directory");
  await mkdir(state, { recursive: true, mode: 0o700 });
  const key = createHash("sha256")
    .update("queue-v1:" + config.key)
    .digest();
  const db = new DatabaseSync(
    join(
      state,
      sha(JSON.stringify([root, url.origin, config.key])) +
        (requireReady ? ".ready.sqlite" : ".sqlite"),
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
  // A disconnected share may briefly expose another directory at the same
  // path. Resume pickup only from the directory opened for this session.
  async function checkSource() {
    const info = await lstat(root, { bigint: true });
    if (
      !info.isDirectory() ||
      info.dev !== original.dev ||
      info.ino !== original.ino ||
      (await realpath(folder)) !== root
    )
      throw new Error("The export folder changed.");
  }

  const staged = new Map();
  return {
    close: () => db.close(),
    async scan(settleMs = 5000) {
      const result = {
        confirmed: 0,
        known: 0,
        deferred: 0,
        errors: 0,
        pending: 0,
        status: 0,
      };
      // Keep delivery of previously staged copies independent of source I/O.
      let first, second;
      try {
        await checkSource();
        first = await inspect(root);
        await wait(settleMs);
        await checkSource();
        second = await inspect(root);
        await checkSource();
        result.errors = second.errors;
      } catch {
        result.sourceUnavailable = true;
        result.errors++;
        staged.clear();
        second = { seen: new Map() };
      }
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
          const path = join(root, name);
          const expected = requireReady ? await completionDigest(path) : null;
          if (requireReady && !expected) {
            result.deferred++;
            continue;
          }
          const bytes = await readStable(path, version);
          if (!bytes) {
            result.deferred++;
            continue;
          }
          const hash = sha(bytes);
          if (
            requireReady &&
            (hash !== expected || hash !== (await completionDigest(path)))
          ) {
            result.deferred++;
            continue;
          }
          if (known.get(hash)) {
            staged.set(name, version);
            result.known++;
            continue;
          }
          if (size + bytes.length > 256 * 1024 * 1024) {
            result.deferred++;
            continue;
          }
          await checkSource();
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

// Exercise normal staging, marked pickup and receipt verification with
// a disposable queue. Never scan the working directory or a supplied folder.
// Identical test bytes per key keep repeated runs to one inbox entry.
async function testDelivery(config, pairing) {
  const temp = await mkdtemp(join(tmpdir(), "openams-test-"));
  try {
    const folder = join(temp, "pickup");
    await mkdir(folder, { mode: 0o700 });
    const source = join(temp, "openams-test-" + pairing + ".dat");
    const bytes = Buffer.from("OpenAMS fictional delivery " + pairing + "\n");
    await writeFile(source, bytes, { flag: "wx", mode: 0o600 });
    await stageCompleted(source, folder);
    const client = await connector({
      folder,
      config,
      state: join(temp, "state"),
    });
    try {
      const receipt = await client.scan(1);
      if (
        receipt.confirmed !== 1 ||
        receipt.errors ||
        receipt.pending ||
        receipt.deferred
      ) {
        console.error(
          receipt.status === 401 || receipt.status === 403
            ? "Upload refused. Check key expiry, revocation and issuer access."
            : "No matching receipt. Check the inbox, connection and server before retrying.",
          receipt.status ? "HTTP " + receipt.status : "",
        );
        process.exitCode = 1;
        return;
      }
      const replay = await client.scan(1);
      if (
        replay.confirmed ||
        replay.errors ||
        replay.pending ||
        replay.deferred ||
        replay.known !== 1
      )
        throw new Error("Repeat scan failed.");
      console.log(
        "Fictional receipt " +
          sha(bytes).slice(0, 12) +
          " confirmed. Repeat scan skipped the file. Check the receipt in OpenAMS.",
      );
    } finally {
      client.close();
    }
  } finally {
    await rm(temp, { recursive: true, force: true, maxRetries: 3 });
  }
}

// One completed delivery per invocation. The sending system owns retries.
// Never fetch from, acknowledge or modify the sender's mailbox.
export async function sendDirect(config, options) {
  const url = destination(config, true);
  const { pairing, server, file, test, delivery, checksum, transactions } =
    options;
  if (
    server !== config.server ||
    pairing !== config.pairing ||
    !/^[a-f0-9-]{36}$/.test(pairing) ||
    (test &&
      [file, delivery, checksum, transactions].some((v) => v !== undefined))
  )
    throw new Error("Check the server, pairing and delivery options.");
  const id = test ? "fictional-" + pairing : delivery;
  let name, bytes;
  if (test) {
    name = "openams-test-" + pairing + ".al3";
    bytes = Buffer.from(
      ("1MHG176   OpenAMS fictional delivery " + pairing).padEnd(176) +
        "2TRG212   ".padEnd(212) +
        ("5BPI285   F100015BISB10001    " + "TEST-ONLY".padEnd(25)).padEnd(
          285,
          "?",
        ) +
        "3MTG060   ".padEnd(60),
      "ascii",
    );
  } else {
    if (
      !file ||
      !id ||
      !/^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(id) ||
      !checksum ||
      !/^[a-f0-9]{64}$/.test(checksum)
    )
      throw new Error("Check the delivery ID and checksum.");
    name = basename(file);
    const stat = await lstat(file, { bigint: true });
    if (
      !formats.test(name) ||
      !safeName.test(name) ||
      name.startsWith(".") ||
      name.trim() !== name ||
      !stat.isFile() ||
      stat.size > maxBytes(name) ||
      (transactions !== undefined &&
        (!/^[1-9][0-9]{0,6}$/.test(transactions) ||
          !/\.(al3|dat|[0-9]{3})$/i.test(name)))
    )
      throw new Error("Check the completed file and count.");
    bytes = await readStable(file, stamp(stat));
    if (!bytes || sha(bytes) !== checksum)
      throw new Error("Check the completed file against the source checksum.");
  }
  const hash = sha(bytes);
  const count = test ? "1" : transactions;
  const response = await fetch(url, {
    method: "POST",
    redirect: "error",
    signal: AbortSignal.timeout(60000),
    headers: {
      authorization: "Bearer " + config.key,
      "content-type": "application/octet-stream",
      "x-file-name": encodeURIComponent(name),
      "x-file-sha256": hash,
      "x-openams-pairing": pairing,
      "x-delivery-id": id,
      ...(count ? { "x-transaction-count": count } : {}),
    },
    body: bytes,
  });
  if (![200, 201].includes(response.status)) {
    await response.body?.cancel();
    throw new Error("Delivery refused. HTTP " + response.status);
  }
  const result = await response.json();
  if (
    result.deliveryId !== id ||
    result.sha256 !== hash ||
    result.bytes !== bytes.length ||
    typeof result.receivedAt !== "string" ||
    !Number.isFinite(Date.parse(result.receivedAt)) ||
    result.replayed !== (response.status === 200)
  )
    throw new Error("Invalid delivery receipt.");
  return {
    sha256: hash,
    bytes: bytes.length,
    receivedAt: result.receivedAt,
    replayed: result.replayed,
  };
}

async function main() {
  try {
    const { values } = parseArgs({
      options: {
        config: { type: "string" },
        stage: { type: "string" },
        direct: { type: "boolean" },
        file: { type: "string" },
        delivery: { type: "string" },
        checksum: { type: "string" },
        transactions: { type: "string" },
        test: { type: "boolean" },
        pairing: { type: "string" },
        server: { type: "string" },
        folder: { type: "string" },
        once: { type: "boolean" },
        "require-ready": { type: "boolean" },
      },
    });
    if (values.direct) {
      if (
        values.folder !== undefined ||
        values.stage !== undefined ||
        values.once ||
        values["require-ready"]
      )
        throw new Error("Use one mode.");
      try {
        const result = await sendDirect(
          JSON.parse(await readFile(values.config, "utf8")),
          values,
        );
        console.log(JSON.stringify(result));
      } catch (error) {
        const status = /^Delivery refused. HTTP (\d{3})$/.exec(
          error.message,
        )?.[1];
        console.error(
          "Direct delivery unconfirmed. Check the configuration, source file and receipt history before retrying the same ID.",
          status ? "HTTP " + status : "",
        );
        process.exitCode = 1;
      }
      return;
    }
    if (
      [values.file, values.delivery, values.checksum, values.transactions].some(
        (v) => v !== undefined,
      )
    )
      throw new Error("Direct delivery options require --direct.");
    const pinned = values.pairing !== undefined || values.server !== undefined;
    if (
      values.test &&
      (values.folder !== undefined ||
        values.stage !== undefined ||
        values.once ||
        values["require-ready"])
    )
      throw new Error("Test separately.");
    if (values.stage !== undefined) {
      if (
        pinned ||
        values.config !== undefined ||
        values.once ||
        values["require-ready"]
      )
        throw new Error("Stage and upload separately.");
      await stageCompleted(values.stage, values.folder);
      console.log("Staged a completed copy and checksum. No upload requested.");
    } else {
      const config = JSON.parse(await readFile(values.config, "utf8"));
      if (values.test || pinned) {
        destination(config);
        if (
          config.server !== values.server ||
          sha("pairing-v1:" + sha(config.key)).slice(0, 24) !== values.pairing
        ) {
          console.error(
            "Configuration does not match this server and pairing. Check the workspace and key. Nothing sent.",
          );
          process.exitCode = 1;
          return;
        }
      }
      if (values.test) return await testDelivery(config, values.pairing);
      const client = await connector({
        folder: values.folder,
        config,
        requireReady: !values.once || Boolean(values["require-ready"]),
      });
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
    }
  } catch {
    console.error(
      "Check the paths, permissions and configuration. Staging requires unused filenames. Usage: node carrier-connector.mjs --stage <completed-file> --folder <directory> OR node carrier-connector.mjs --config <file.json> --folder <directory> [--once [--require-ready]] OR use the test command from Folder connector.",
    );
    process.exitCode = 1;
  }
}

if (import.meta.main) await main();
