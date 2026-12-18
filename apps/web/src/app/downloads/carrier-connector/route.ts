import { readFile } from "node:fs/promises";
import { join } from "node:path";

// Ship the exact standalone source from this build, never a user config.
export const dynamic = "force-static";

export async function GET() {
  const script = await readFile(
    join(process.cwd(), "../../scripts/carrier-connector.mjs"),
  );
  return new Response(script, {
    headers: {
      "Content-Type": "application/octet-stream",
      "Content-Disposition": 'attachment; filename="carrier-connector.mjs"',
      "X-Content-Type-Options": "nosniff",
    },
  });
}
