import { test } from "node:test";
import assert from "node:assert/strict";
import { FirestorePortalOutbox } from "../dist/firebase/portal-outbox.js";
import { FirestorePortalUploads } from "../dist/firebase/portal-uploads.js";

test("a complete idle worker sweep polls each queue once without cursor writes", async () => {
  const tenants = ["fictional-east", "fictional-west"];
  const calls = { queries: 0, cursorReads: 0, writes: 0 };
  const query = {
    collection() {
      return this;
    },
    doc() {
      return this;
    },
    where() {
      return this;
    },
    orderBy() {
      return this;
    },
    limit() {
      return {
        get: async () => {
          calls.queries++;
          return { docs: [] };
        },
      };
    },
    async get() {
      calls.cursorReads++;
      return { get: () => undefined };
    },
    async set() {
      calls.writes++;
    },
  };
  await new FirestorePortalOutbox(query, {}).run(tenants);
  await new FirestorePortalUploads(query, {}).run(tenants);
  assert.deepEqual(calls, { queries: 6, cursorReads: 2, writes: 0 });
});
