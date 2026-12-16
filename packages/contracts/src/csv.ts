export function readCsvRows(text: string): string[][] {
  if (text.length > 200_000)
    throw new Error(
      "Use a CSV under 200 KB and at most 250 rows per reviewed batch.",
    );
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  let closed = false;
  const source = text.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n");
  const pushCell = () => {
    row.push(cell.trim());
    cell = "";
    closed = false;
  };
  for (let index = 0; index < source.length; index++) {
    const ch = source[index];
    if (quoted) {
      if (ch === '"') {
        if (source[index + 1] === '"') {
          cell += '"';
          index++;
        } else {
          quoted = false;
          closed = true;
        }
      } else cell += ch;
      continue;
    }
    if (ch === "," || ch === "\n") {
      pushCell();
      if (ch === "\n") {
        if (row.some(Boolean)) rows.push(row);
        row = [];
      }
      continue;
    }
    if (ch === '"' && !cell && !closed) {
      quoted = true;
      continue;
    }
    if (ch === '"' || (closed && !/\s/.test(ch)))
      throw new Error(
        "Invalid CSV quoting. Use the template and quote fields containing commas.",
      );
    if (!closed) cell += ch;
  }
  if (quoted) throw new Error("The CSV contains an unclosed quoted field.");
  pushCell();
  if (row.some(Boolean)) rows.push(row);
  return rows;
}
