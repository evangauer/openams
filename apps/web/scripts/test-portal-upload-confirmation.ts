import assert from "node:assert/strict";
import { clientUploadOutcome } from "../src/features/portal/api";

const uploadId = "fixture-upload";
const replay = (state: string) =>
  clientUploadOutcome(202, { upload: { id: uploadId, state } }, uploadId);

assert.equal(
  clientUploadOutcome(200, { id: "fixture-document" }, uploadId),
  "sent",
);
assert.equal(replay("published"), "sent");
for (const state of ["queued", "processing"])
  assert.equal(replay(state), "checking");
assert.throws(() => replay("rejected"), /different file/);
for (const state of ["cancelled", "failed", "recovering"])
  assert.throws(() => replay(state), /start a new upload/);
for (const state of ["uploading", "unknown"])
  assert.throws(() => replay(state), /unconfirmed/i);
assert.throws(
  () =>
    clientUploadOutcome(
      202,
      { upload: { id: "another", state: "published" } },
      uploadId,
    ),
  /unconfirmed/i,
);
assert.throws(() => clientUploadOutcome(200, null, uploadId), /unconfirmed/i);
assert.throws(
  () => clientUploadOutcome(413, { message: "File too large" }, uploadId),
  /File too large/,
);
console.log(
  "Portal upload confirmations distinguish accepted, published, refused, and unconfirmed transfers.",
);
