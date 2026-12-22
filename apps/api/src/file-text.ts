import { parentPort, workerData } from "node:worker_threads";
import { Inflate } from "fflate";
import { Parser } from "htmlparser2";
import { simpleParser } from "mailparser";
import { emailText } from "./email-preview.js";

/*
 * Reads the text of a Word, Excel, text, CSV or email file in a worker thread
 * (document-text.ts sets its time and memory limits). These have no pages, so the text is
 * posted in parts. The file is untrusted: nothing in it is run, no link in it is
 * followed, and what it unpacks to is counted while it is unpacked.
 */
export type FileTextMessage =
  /** sheet: the parts from here on are from this Excel sheet. */
  | { sheet: string }
  | { part: string }
  /** pictures: it holds pictures, whose words are not read. cut: there was more text. */
  | { done: true; pictures: boolean; cut: boolean }
  | { error: "invalid" };

const PART = 4_000;
/** More than is kept of any file, so reading stops there. */
const MAX_TEXT = 1_500_000;
/** Most a file may unpack to in all, and most of an Excel file's list of strings. */
const MAX_UNPACKED = 200_000_000;
const MAX_STRINGS = 25_000_000;

class Full extends Error {}
const post = (message: FileTextMessage) => parentPort!.postMessage(message);
let waiting = "";
let sent = 0;
function flush() {
  if (waiting.trim()) post({ part: waiting });
  waiting = "";
}
function add(text: string) {
  waiting += text;
  while (waiting.length >= PART) {
    // Never inside a word, unless the "word" is longer than a part.
    const space = waiting.slice(0, PART).search(/\s\S*$/);
    const at = space > 0 ? space : PART;
    if (waiting.slice(0, at).trim()) post({ part: waiting.slice(0, at) });
    waiting = waiting.slice(at);
    sent += at;
    if (sent > MAX_TEXT) throw new Full();
  }
}

/** The files in a ZIP, from the directory at its end. */
function unzip(zip: Buffer) {
  const end = zip.lastIndexOf(Buffer.from("PK\x05\x06"));
  if (end < 0) throw new Error("Not a ZIP file.");
  const entries = new Map<string, { stored: boolean; at: number; size: number }>();
  let at = zip.readUInt32LE(end + 16);
  for (let left = zip.readUInt16LE(end + 10); left > 0; left--) {
    if (zip.readUInt32LE(at) !== 0x02014b50) throw new Error("A damaged ZIP file.");
    const name = zip.readUInt16LE(at + 28);
    entries.set(zip.toString("utf8", at + 46, at + 46 + name).replace(/\\/g, "/").replace(/^\//, ""), {
      stored: zip.readUInt16LE(at + 10) === 0,
      size: zip.readUInt32LE(at + 20),
      at: zip.readUInt32LE(at + 42),
    });
    at += 46 + name + zip.readUInt16LE(at + 30) + zip.readUInt16LE(at + 32);
  }
  let unpacked = 0;
  /** Reads one XML file as it is unpacked, so a large sheet is never held whole. */
  const xml = (path: string, on: Handlers) => {
    const entry = entries.get(path);
    if (!entry) return false;
    const start =
      entry.at + 30 + zip.readUInt16LE(entry.at + 26) + zip.readUInt16LE(entry.at + 28);
    const packed = zip.subarray(start, start + entry.size);
    // Writers choose their own prefixes, so names are compared without them.
    const local = (name: string) => name.slice(name.indexOf(":") + 1);
    const parser = new Parser(
      {
        onopentag: (name, attributes) => on.open?.(local(name), attributes),
        onclosetag: (name) => on.close?.(local(name)),
        ontext: (text) => on.text?.(text),
      },
      { xmlMode: true, decodeEntities: true },
    );
    let decoder: TextDecoder | undefined;
    const write = (chunk: Uint8Array) => {
      unpacked += chunk.length;
      if (unpacked > MAX_UNPACKED) throw new Full();
      decoder ??= new TextDecoder(
        chunk[0] === 0xff && chunk[1] === 0xfe ? "utf-16le" : "utf-8",
      );
      parser.write(decoder.decode(chunk, { stream: true }));
    };
    if (entry.stored) write(packed);
    else {
      const inflate = new Inflate(write);
      // In small steps: one step can't unpack to more than about 1,000 times its size.
      for (let from = 0; from < packed.length; from += 8192)
        inflate.push(packed.subarray(from, from + 8192), from + 8192 >= packed.length);
    }
    parser.end();
    return true;
  };
  return { names: [...entries.keys()], xml };
}
type Zip = ReturnType<typeof unzip>;
type Handlers = {
  open?: (name: string, attributes: Record<string, string>) => void;
  close?: (name: string) => void;
  text?: (text: string) => void;
};

/** What a part of an Office file points to: by id, and by the end of its type. */
function links(zip: Zip, from: string) {
  const slash = from.lastIndexOf("/") + 1;
  const folder = from.slice(0, slash);
  const found: { id: string; type: string; path: string }[] = [];
  zip.xml(`${folder}_rels/${from.slice(slash)}.rels`, {
    open: (name, { Id = "", Type = "", Target = "", TargetMode }) => {
      if (name !== "Relationship" || TargetMode === "External") return;
      const path = new URL(Target, `file:///${folder}`).pathname.slice(1);
      found.push({ id: Id, type: Type.slice(Type.lastIndexOf("/") + 1), path: decodeURIComponent(path) });
    },
  });
  return found;
}
function mainPart(zip: Zip) {
  const main = links(zip, "").find(({ type }) => type === "officeDocument")?.path;
  if (!main || !zip.names.includes(main)) throw new Error("Not an Office file.");
  return main;
}

/** The words people see in a part: not deleted text, field codes or a second rendering. */
function words(zip: Zip, path: string) {
  const SKIPPED = new Set(["Fallback", "moveFrom", "rPh"]);
  let skipping = 0;
  let inText = false;
  zip.xml(path, {
    open: (name) => {
      if (SKIPPED.has(name)) skipping += 1;
      else if (name === "t") inText = true;
      else if (name === "noBreakHyphen") add("-");
      else if (name === "tab" || name === "br" || name === "cr") add(" ");
    },
    close: (name) => {
      if (SKIPPED.has(name)) skipping -= 1;
      else if (name === "t") inText = false;
      else if (name === "p" || name === "tc" || name === "comment") add("\n");
    },
    text: (text) => {
      if (inText && !skipping) add(text);
    },
  });
}
function readWord(zip: Zip) {
  const main = mainPart(zip);
  words(zip, main);
  add("\n");
  for (const { type, path } of links(zip, main))
    if (["header", "footer", "footnotes", "endnotes", "comments"].includes(type)) {
      words(zip, path);
      add("\n");
    }
}

type Shown =
  | { as: "date" }
  | { as: "time" }
  | { as: "number"; before: string; whole: number; places: number; commas: boolean; percent: boolean };
/** Formats Excel files refer to by number alone. The rest are plain numbers or text. */
const BUILT_IN: Record<number, string> = {
  1: "0", 2: "0.00", 3: "#,##0", 4: "#,##0.00", 9: "0%", 10: "0.00%",
  5: "$#,##0", 6: "$#,##0", 7: "$#,##0.00", 8: "$#,##0.00",
  37: "#,##0", 38: "#,##0", 39: "#,##0.00", 40: "#,##0.00",
  41: "#,##0", 42: "$#,##0", 43: "#,##0.00", 44: "$#,##0.00",
  18: "h:mm", 19: "h:mm", 20: "h:mm", 21: "h:mm", 45: "h:mm", 46: "h:mm", 47: "h:mm",
};
for (const id of [14, 15, 16, 17, 22, 27, 28, 29, 30, 31, 34, 35, 36, 50, 51, 52, 53, 54, 57, 58])
  BUILT_IN[id] = "m/d/yyyy";
/** Near enough to what the cell shows to be found by it. null: the stored value. */
function shownAs(format: string | undefined): Shown | null {
  if (!format) return null;
  const dollar = /\$/.test(format.split(";")[0]!.replace(/\[\$-[^\]]*\]/g, ""));
  const code = format
    .split(";")[0]!
    .replace(/"[^"]*"|\\.|[_*].|\[[^\]]*\]/g, "")
    .toLowerCase();
  if (/general|e[+-]|@|\?/.test(code)) return null;
  if (/[dy]/.test(code)) return { as: "date" };
  if (/[hs]/.test(code)) return { as: "time" };
  if (/m/.test(code)) return { as: "date" };
  const digits = /([#0,]*)(?:\.([#0]*))?/.exec(code.replace(/^[^#0.]*/, ""))!;
  if (!digits[0]) return null;
  return {
    as: "number",
    before: dollar ? "$" : "",
    whole: digits[1]!.replace(/[^0]/g, "").length,
    places: digits[2]?.length ?? 0,
    commas: digits[1]!.includes(","),
    percent: code.includes("%"),
  };
}
function shownValue(raw: string, shown: Shown | null, since1904: boolean) {
  const value = Number(raw);
  if (!raw.trim() || !Number.isFinite(value)) return raw;
  if (shown?.as === "date" && value >= 1 && value < 2_958_466) {
    // Days since the end of 1899, counting a February 29, 1900 that never was.
    const days = since1904 ? value + 1462 : value < 60 ? value + 1 : value;
    const date = new Date(Math.round((days - 25_569) * 86_400_000));
    return `${date.getUTCMonth() + 1}/${date.getUTCDate()}/${date.getUTCFullYear()}`;
  }
  if (shown?.as === "time" || shown?.as === "date") {
    const minutes = Math.round(value * 1440);
    return `${Math.floor(minutes / 60)}:${String(minutes % 60).padStart(2, "0")}`;
  }
  // Stored values carry rounding noise: 0.30000000000000004.
  if (!shown) return String(Number(value.toPrecision(15)));
  const text = new Intl.NumberFormat("en-US", {
    useGrouping: shown.commas,
    minimumIntegerDigits: Math.max(1, Math.min(21, shown.whole)),
    minimumFractionDigits: Math.min(20, shown.places),
    maximumFractionDigits: Math.min(20, shown.places),
  }).format(Math.abs(value) * (shown.percent ? 100 : 1));
  return `${value < 0 ? "-" : ""}${shown.before}${text}${shown.percent ? "%" : ""}`;
}
/** Excel writes characters XML can't hold as _x000D_. */
const unescaped = (text: string) =>
  text.replace(/_x([0-9A-Fa-f]{4})_/g, (_, code) => String.fromCharCode(parseInt(code, 16)));

function readExcel(zip: Zip) {
  const main = mainPart(zip);
  const parts = links(zip, main);
  const part = (type: string) => parts.find((link) => link.type === type)?.path ?? "";
  let since1904 = false;
  const sheets: { name: string; path: string }[] = [];
  zip.xml(main, {
    open: (name, attributes) => {
      if (name === "workbookPr") since1904 = /^(1|true)$/.test(attributes.date1904 ?? "");
      if (name !== "sheet") return;
      const id = Object.entries(attributes).find(([key]) => key.endsWith(":id"))?.[1];
      const link = parts.find((found) => found.id === id);
      if (link?.type === "worksheet") sheets.push({ name: attributes.name ?? "", path: link.path });
    },
  });

  const strings: string[] = [];
  let size = 0;
  let text = "";
  let inText = false;
  let phonetic = false;
  let cut = false;
  const collect: Handlers = {
    open: (name) => {
      if (name === "si") text = "";
      else if (name === "rPh") phonetic = true;
      else if (name === "t") inText = !phonetic;
    },
    close: (name) => {
      if (name === "t") inText = false;
      else if (name === "rPh") phonetic = false;
      else if (name === "si") {
        size += text.length + 16;
        if (size > MAX_STRINGS) throw new Full();
        strings.push(unescaped(text));
      }
    },
    text: (value) => {
      if (inText) text += value;
    },
  };
  try {
    zip.xml(part("sharedStrings"), collect);
  } catch (error) {
    if (!(error instanceof Full)) throw error;
    cut = true;
  }

  const formats: Record<string, string> = { ...BUILT_IN };
  const styles: (Shown | null)[] = [];
  let inCells = false;
  zip.xml(part("styles"), {
    open: (name, attributes) => {
      if (name === "numFmt") formats[attributes.numFmtId ?? ""] = attributes.formatCode ?? "";
      else if (name === "cellXfs") inCells = true;
      else if (name === "xf" && inCells) styles.push(shownAs(formats[attributes.numFmtId ?? ""]));
    },
    close: (name) => {
      if (name === "cellXfs") inCells = false;
    },
  });

  for (const { name, path } of sheets) {
    flush();
    post({ sheet: name });
    let cell: Record<string, string> = {};
    let value = "";
    let reading = false;
    let skipping = false;
    zip.xml(path, {
      open: (tag, attributes) => {
        if (tag === "c") {
          cell = attributes;
          value = "";
        } else if (tag === "rPh") skipping = true;
        else if (tag === "v" || tag === "t") reading = !skipping;
      },
      close: (tag) => {
        if (tag === "v" || tag === "t") reading = false;
        else if (tag === "rPh") skipping = false;
        else if (tag === "c" && value) {
          const shown =
            cell.t === "s"
              ? (strings[Number(value)] ?? "")
              : cell.t === "b"
                ? value === "1" ? "TRUE" : "FALSE"
                : cell.t === "e"
                  ? ""
                  : cell.t === "d"
                    ? value.replace(/^(\d+)-(\d+)-(\d+).*/, (_, y, m, d) => `${Number(m)}/${Number(d)}/${y}`)
                    : cell.t === "str" || cell.t === "inlineStr"
                      ? unescaped(value)
                      : shownValue(value, styles[Number(cell.s ?? 0)] ?? null, since1904);
          if (shown.trim()) add(`${shown} · `);
        } else if (tag === "row") add("\n");
      },
      text: (found) => {
        if (reading) value += found;
      },
    });
    // Notes on cells, and words in text boxes, are on the same sheet.
    for (const link of links(zip, path))
      if (["comments", "drawing"].includes(link.type)) words(zip, link.path);
  }
  return cut;
}

function readPlain(bytes: Buffer) {
  const decode = (encoding: string, fatal = false) =>
    new TextDecoder(encoding, { fatal }).decode(bytes.subarray(0, MAX_TEXT * 2), { stream: true });
  const [first, second] = bytes;
  if (first === 0xff && second === 0xfe) return decode("utf-16le");
  if (first === 0xfe && second === 0xff) return decode("utf-16be");
  try {
    return decode("utf-8", true);
  } catch {
    // Older Windows programs, Excel's plain "CSV" among them.
    return decode("windows-1252");
  }
}
async function readEmail(bytes: Buffer) {
  const mail = await simpleParser(bytes, {
    skipHtmlToText: true,
    skipTextToHtml: true,
    skipImageLinks: true,
  });
  const people = [mail.from, mail.to, mail.cc].flat().map((found) => found?.text);
  const files = mail.attachments.flatMap((file) => file.filename ?? []);
  const { text, shortened } = emailText(mail);
  for (const line of [mail.subject, ...people, text]) if (line) add(`${line}\n`);
  if (files.length) add(`Attachments: ${files.join(", ")}\n`);
  return shortened;
}

async function read() {
  const { bytes: raw, mediaType } = workerData as { bytes: Uint8Array; mediaType: string };
  const bytes = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength);
  let cut = false;
  let pictures = false;
  try {
    if (mediaType === "message/rfc822") cut = await readEmail(bytes);
    else if (mediaType.startsWith("text/")) {
      add(readPlain(bytes));
      cut = bytes.length > MAX_TEXT * 2;
    } else {
      const zip = unzip(bytes);
      pictures = zip.names.some((name) => /\/media\/./.test(name));
      if (mediaType.endsWith("wordprocessingml.document")) readWord(zip);
      else cut = readExcel(zip);
    }
  } catch (error) {
    // What was read before the damage is still worth finding.
    if (!(error instanceof Full) && !sent && !waiting.trim()) return post({ error: "invalid" });
    cut = true;
  }
  flush();
  post({ done: true, pictures, cut });
}
if (parentPort) await read();
