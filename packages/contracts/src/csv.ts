const utf8Encoder = new TextEncoder();

export function utf8ByteLength(value: string): number {
  return utf8Encoder.encode(value).byteLength;
}

export function readCsvRows(
  text: string,
  options?: {
    maxBytes?: number;
    separator?: string;
    /** Original 1-based spreadsheet row of each nonempty result, including the header. */
    onRowNumber?: (number: number) => void;
  },
): string[][] {
  const separator = options?.separator ?? ",";
  const maxBytes = options?.maxBytes ?? 200_000;
  if (utf8ByteLength(text) > maxBytes) {
    const label =
      maxBytes >= 1024 * 1024
        ? `${Math.round(maxBytes / (1024 * 1024))} MB`
        : `${Math.round(maxBytes / 1000)} KB`;
    throw new Error(
      options?.maxBytes === undefined
        ? "Use a CSV under 200 KB and at most 250 rows per reviewed batch."
        : `CSV exceeds the ${label} offline check limit.`,
    );
  }
  const rows: string[][] = [];
  let row: string[] = [];
  let rowNumber = 1;
  const pushRow = () => {
    if (row.some(Boolean)) {
      rows.push(row);
      options?.onRowNumber?.(rowNumber);
    }
    row = [];
    rowNumber++;
  };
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
    if (ch === separator || ch === "\n") {
      pushCell();
      if (ch === "\n") pushRow();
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
  pushRow();
  return rows;
}

export function formatCsvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replaceAll('"', '""')}"` : value;
}

export function formatCsvRow(cells: readonly string[]): string {
  return cells.map(formatCsvCell).join(",");
}
