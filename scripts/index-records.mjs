// Gives one agency's stored records and change log the fields its indexed lists use
// (docs/large-agencies.md). Run from the built distribution, under a maintenance
// identity, once every API process runs a release that writes those fields.
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { FirestoreAmsRepository } from "../apps/api/dist/firebase/firestore-repository.js";

const [projectId, databaseId, tenantId] = process.argv.slice(2);
if (!projectId || !databaseId || !tenantId)
  throw new Error("Usage: node scripts/index-records.mjs PROJECT DATABASE AGENCY");
const repository = new FirestoreAmsRepository(
  getFirestore(initializeApp({ projectId }), databaseId),
);
let reported = 0;
const total = await repository.reindex(tenantId, (records) => {
  if (records - reported < 5000) return;
  reported = records;
  console.log(`Indexed ${records} documents so far.`);
});
console.log(`Indexed ${total} documents. Lists for this agency now use the indexes.`);
