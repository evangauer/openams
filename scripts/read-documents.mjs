// Reads the text inside one agency's filed PDFs and pictures for search (docs/large-agencies.md).
// The scheduled run does this by itself; use this after index-records.mjs to finish a
// large backlog sooner. Safe to stop and run again. Add --scans to recognize the text in
// scanned pages and photos too: about two seconds and 600 MB of memory a page, on this computer.
import { initializeApp } from "firebase-admin/app";
import { getFirestore } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";
import { readWaitingDocuments } from "../apps/api/dist/document-text.js";
import { recognizeWaitingScans } from "../apps/api/dist/scan-reader.js";
import { FirestoreAmsRepository } from "../apps/api/dist/firebase/firestore-repository.js";
import { CloudStorageAmsFiles } from "../apps/api/dist/firebase/storage-files.js";

const [projectId, databaseId, bucket, tenantId] = process.argv
  .slice(2)
  .filter((argument) => argument !== "--scans");
const scans = process.argv.includes("--scans");
if (!projectId || !databaseId || !bucket || !tenantId)
  throw new Error("Usage: node scripts/read-documents.mjs PROJECT DATABASE BUCKET AGENCY [--scans]");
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
if (scans) {
  let pages = 0;
  for (;;) {
    const found = await recognizeWaitingScans({ repository, files, tenantId, deadline: Infinity });
    if (!found) break;
    pages += found;
    console.log(`Recognized ${pages} pages and photos so far.`);
  }
  console.log(`Done: ${pages} pages and photos.`);
}
