export function csvText(rows: unknown[][]) {
  const escape = (value: unknown) => {
    let text =
      typeof value === "object" ? JSON.stringify(value) : String(value ?? "");
    // A spreadsheet would run text that starts like a formula. A number is only a number.
    if (typeof value !== "number" && /^(?:[\t\r\n]|\s*[=+@-])/.test(text))
      text = `'${text}`;
    return `"${text.replaceAll('"', '""')}"`;
  };
  return "\uFEFF" + rows.map((row) => row.map(escape).join(",")).join("\r\n");
}

export const exportRows = (rows: unknown[][], filename: string) =>
  download(csvText(rows), filename, "text/csv;charset=utf-8");

export function download(text: string, filename: string, type: string) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = filename;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
