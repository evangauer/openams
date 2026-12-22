// iPhone photos: filed as taken, searched, and downloaded as a JPEG on request.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import express from "express";
import { AmsListSchema } from "@openams/contracts";
import { pictureSize, readWaitingDocuments } from "../dist/document-text.js";
import { verifiedFile } from "../dist/files.js";
import { heicToJpeg, isHeic } from "../dist/heic.js";
import { createAmsRouter } from "../dist/routes.js";
import { recognizeWaitingScans } from "../dist/scan-reader.js";
import { openFiles, openRepository } from "./support/backend.mjs";

// The letter in photo-letter.jpg, taken with the phone on its side.
const letter = await readFile(new URL("./fixtures/photo-letter.heic", import.meta.url));
const jpeg = await readFile(new URL("./fixtures/photo-letter.jpg", import.meta.url));

test("only HEIC photos are filed as HEIC", () => {
  assert.equal(verifiedFile("IMG_2041.HEIC", letter).mediaType, "image/heic");
  assert.equal(verifiedFile("IMG_2041.heif", letter).mediaType, "image/heic");
  const film = Buffer.from("\0\0\0\x18ftypmp42\0\0\0\0mp42isom");
  const avif = Buffer.from("\0\0\0\x1cftypavif\0\0\0\0avifmif1miaf");
  for (const bytes of [jpeg, film, avif, Buffer.from("ftypheic"), letter.subarray(0, 12)]) {
    assert.equal(isHeic(bytes), false);
    assert.throws(() => verifiedFile("photo.heic", bytes), { code: "invalid_image" });
  }
  assert.equal(isHeic(Buffer.from("\0\0\0\x1cftypmif1\0\0\0\0mif1heic")), true);
});

test("a copy is upright, and bad photos end their reader, not the server", async () => {
  const { jpeg: copy } = await heicToJpeg(letter);
  const { width, height } = pictureSize(copy);
  assert.ok(height > width, "turned the way the camera was held");
  assert.equal(copy.includes("Exif"), false, "no hidden details");
  assert.deepEqual(await heicToJpeg(letter.subarray(0, 900)), { failed: "photo" });
  assert.deepEqual(await heicToJpeg(Buffer.concat([letter.subarray(0, 24), Buffer.alloc(5000, 7)])), { failed: "photo" });
  assert.deepEqual(await heicToJpeg(letter, { timeoutMs: 1 }), { failed: "stopped" });
  const { jpeg: small } = await heicToJpeg(letter, { maxSide: 600 });
  assert.equal(pictureSize(small).height, 600);
  assert.ok(Math.abs(pictureSize(small).width / 600 - width / height) < 0.01, "the same shape");
  const both = await Promise.all([heicToJpeg(letter), heicToJpeg(letter)]);
  assert.ok(both.every((result) => result.jpeg.equals(copy)));
});

test("a HEIC photo is kept as it was, found by its words and downloaded either way", async (t) => {
  const folder = await mkdtemp(join(tmpdir(), "openams-heic-"));
  const repository = openRepository(":memory:");
  const files = openFiles(folder);
  const tenantId = "fictional-agency";
  const app = express();
  app.use(express.json());
  app.use(
    createAmsRouter({
      authenticate: (_request, _response, next) => next(),
      actor: () => ({ tenantId, userId: "admin", name: "Fictional admin", role: "admin" }),
      enabled: async () => true,
      repository: () => repository,
      files,
      members: async () => [],
      workspaceName: async () => "Fictional agency",
      timeZone: async () => "America/Chicago",
    }),
  );
  const server = app.listen(0, "127.0.0.1");
  await new Promise((resolve) => server.once("listening", resolve));
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    repository.close?.();
    await rm(folder, { recursive: true, force: true });
  });
  const url = `http://127.0.0.1:${server.address().port}/ams`;
  const created = await fetch(`${url}/commands`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ id: randomUUID(), kind: "accounts", action: "create", data: { name: "Fictional hangar" }, reason: "Fictional test" }),
  });
  const [account] = (await created.json()).records;
  const upload = async (name, bytes) => {
    const response = await fetch(`${url}/accounts/${account.id}/documents?commandId=${randomUUID()}`, {
      method: "POST",
      headers: { "Content-Type": "application/octet-stream", "X-File-Name": name },
      body: bytes,
    });
    assert.equal(response.status, 201);
    return (await response.json()).records.find((record) => record.kind === "documents");
  };
  const photo = await upload("IMG 2041.HEIC", letter);
  const torn = await upload("torn.heic", letter.subarray(0, 900));
  const plain = await upload("photo.jpg", jpeg);

  const original = await fetch(`${url}/documents/${photo.id}/content`);
  assert.equal(original.headers.get("content-type"), "image/heic");
  assert.ok(Buffer.from(await original.arrayBuffer()).equals(letter));
  const copy = await fetch(`${url}/documents/${photo.id}/content?as=jpeg`);
  assert.equal(copy.headers.get("content-type"), "image/jpeg");
  assert.match(copy.headers.get("content-disposition"), /IMG%202041\.jpg$/);
  assert.ok(pictureSize(Buffer.from(await copy.arrayBuffer())));
  assert.equal((await fetch(`${url}/documents/${torn.id}/content?as=jpeg`)).status, 422);
  const same = await fetch(`${url}/documents/${plain.id}/content?as=jpeg`);
  assert.ok(Buffer.from(await same.arrayBuffer()).equals(jpeg), "other files are never changed");

  const input = { repository, files, tenantId, deadline: Date.now() + 90_000 };
  assert.equal(await readWaitingDocuments(input), 3);
  await recognizeWaitingScans(input);
  await recognizeWaitingScans(input);
  const search = (text) =>
    repository.list(tenantId, "documents", AmsListSchema.parse({ order: "recent", search: text }));
  const found = await search("sprinkler lakeshore");
  assert.deepEqual(new Set(found.items.map((item) => item.id)), new Set([photo.id, plain.id]));
  assert.equal(found.texts[photo.id].passage.recognized, true);
  assert.equal((await search("torn")).texts[torn.id].state, "failed");
});
