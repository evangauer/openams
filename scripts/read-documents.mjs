// Reads the text inside one agency's filed PDFs for search (docs/large-agencies.md).
// The scheduled run does this by itself; use this after index-records.mjs to finish a
// large backlog sooner. Safe to stop and run again.
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { readWaitingDocuments } from "../apps/api/dist/document-text.js";
import { FirestoreAmsRepository } from "../apps/api/dist/firebase/firestore-repository.js";
import { CloudStorageAmsFiles } from "../apps/api/dist/firebase/storage-files.js";

const [projectId, databaseId, bucket, tenantId] = process.argv.slice(2);
if (!projectId || !databaseId || !bucket || !tenantId)
  throw new Error("Usage: node scripts/read-documents.mjs PROJECT DATABASE BUCKET AGENCY");
const app = initializeApp({ projectId });
const repository = new FirestoreAmsRepository(getFirestore(app, databaseId));
const files = new CloudStorageAmsFiles(getStorage(app).bucket(bucket));
let total = 0;
for (;;) {
  const read = await readWaitingDocuments({ repository, files, tenantId, deadline: Infinity });
  if (!read) break;
  total += read;
  console.log(`Read ${total} files so far.`);
}
console.log(`Done: ${total} files. Any that couldn't be opened are retried by the scheduled run.`);
