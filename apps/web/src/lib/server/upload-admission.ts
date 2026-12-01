import { NextResponse } from "next/server";

// Route modules can be bundled separately within a single web server.
const processState = globalThis as typeof globalThis & { openamsActiveUploads?: number };
export async function withUploadCapacity<T extends Response>(run: () => Promise<T>) {
  const active = processState.openamsActiveUploads ?? 0;
  if (active >= 2)
    return NextResponse.json({ message: "Uploads are busy. Retry shortly." }, {
      status: 503, headers: { "Retry-After": "2" },
    });
  processState.openamsActiveUploads = active + 1;
  try {
    return await run();
  } finally {
    processState.openamsActiveUploads = (processState.openamsActiveUploads ?? 1) - 1;
  }
}
