/** Runs in a process of its own: forms are untrusted agency uploads. */
import {
  PDFButton,
  PDFDocument,
  PDFTextField,
  PDFCheckBox,
  PDFDict,
  PDFName,
  PDFNumber,
  PDFArray,
  PDFRawStream,
  PDFRef,
  PDFSignature,
  PDFStream,
  PDFWidgetAnnotation,
  StandardFonts,
  concatTransformationMatrix,
  decodePDFRawStream,
  defaultTextFieldAppearanceProvider,
  drawObject,
  layoutMultilineText,
  popGraphicsState,
  pushGraphicsState,
  type PDFContext,
  type PDFFont,
  type PDFPage,
} from "pdf-lib";
import streams from "pdf-lib/cjs/core/streams/DecodeStream.js";

/**
 * How much one part of a PDF may unpack to. A file of one megabyte can unpack to
 * gigabytes, which the limit on this process's memory doesn't count.
 */
const MOST_UNPACKED = 32 * 1024 * 1024;
const unpacking = streams.default.prototype;
const ensureBuffer = unpacking["ensureBuffer"];
unpacking["ensureBuffer"] = function (this: typeof unpacking, size: number) {
  if (size > MOST_UNPACKED) throw new Error("This PDF is too complex.");
  return ensureBuffer.call(this, size);
};

const open = (bytes: Uint8Array) => {
  if (!bytes.length || bytes.length > 5 * 1024 * 1024)
    throw new Error("Use a PDF under 5 MB.");
  return PDFDocument.load(bytes, {
    updateMetadata: false,
    throwOnInvalidObject: true,
  }).catch((error: unknown) => {
    if (error instanceof Error && /encrypted/i.test(error.message))
      throw new Error(
        "This PDF is locked against changes. Upload an unlocked copy of the form.",
      );
    throw new Error(
      "This file can't be read as a PDF. Open it, save it again as a PDF, and upload that copy.",
    );
  });
};

/* ------------------------------------------------- what a form may not carry */

const FORBIDDEN = new Set([
  "AA",
  "OpenAction",
  "OnInstantiate",
  "JS",
  "JavaScript",
  "EmbeddedFiles",
  "EF",
  "AF",
  "RichMediaContent",
  "XFA",
]);
const ACTIONS = new Set([
  "JavaScript",
  "Launch",
  "SubmitForm",
  "ImportData",
  "GoToR",
  "URI",
  "GoToE",
  "Rendition",
  "Sound",
  "Movie",
]);
const nameOf = (value: unknown) =>
  value instanceof PDFName ? value.decodeText() : "";
/**
 * Whether what is kept under "A" does something. The same name can also be a tick's
 * look, a font or an accessible PDF's layout notes, none of which say what to do ("S").
 */
const isAction = (value: unknown, context: PDFContext) =>
  (value instanceof PDFArray ? value.asArray() : [value]).some((entry) => {
    const found = entry instanceof PDFRef ? context.lookup(entry) : entry;
    return found instanceof PDFDict && found.has(PDFName.of("S"));
  });
function unsafe(key: string, child: unknown, context: PDFContext) {
  const value = child instanceof PDFRef ? context.lookup(child) : child;
  const kind =
    value instanceof PDFStream ? value.dict.get(PDFName.of("Type")) : value;
  return (
    FORBIDDEN.has(key) ||
    (key === "A" && isAction(value, context)) ||
    ["EmbeddedFile", "FileAttachment"].includes(nameOf(kind)) ||
    (key === "S" && ACTIONS.has(nameOf(value)))
  );
}
/** Every dictionary in the file, wherever it is kept. */
function* dictionaries(context: PDFContext) {
  const seen = new Set<unknown>();
  const waiting: unknown[] = context
    .enumerateIndirectObjects()
    .map(([, object]) => object);
  if (waiting.length > 10000) throw new Error("This PDF is too complex.");
  while (waiting.length) {
    const value = waiting.pop();
    if (seen.has(value)) continue;
    seen.add(value);
    if (value instanceof PDFArray)
      for (const child of value.asArray()) waiting.push(child);
    if (value instanceof PDFStream) waiting.push(value.dict);
    if (value instanceof PDFDict) {
      yield value;
      for (const child of value.values()) waiting.push(child);
    }
  }
}

/** Takes out what nothing points to any more, which would be saved with the rest. */
function dropUnused(context: PDFContext) {
  const reached = new Set<unknown>();
  const waiting: unknown[] = [
    context.trailerInfo.Root,
    context.trailerInfo.Info,
  ];
  while (waiting.length) {
    const next = waiting.pop();
    const value = next instanceof PDFRef ? context.lookup(next) : next;
    if (!value || reached.has(value)) continue;
    reached.add(value);
    if (value instanceof PDFArray)
      for (const child of value.asArray()) waiting.push(child);
    if (value instanceof PDFStream) waiting.push(value.dict);
    if (value instanceof PDFDict)
      for (const child of value.values()) waiting.push(child);
  }
  for (const [ref, object] of context.enumerateIndirectObjects())
    if (!reached.has(object)) context.delete(ref);
}

/** What a page prints besides its text: form fields, and what was typed or drawn on it. */
const PRINTED = new Set([
  "Widget",
  "FreeText",
  "Stamp",
  "Ink",
  "Line",
  "Square",
  "Circle",
  "Polygon",
  "PolyLine",
  "Highlight",
  "Underline",
  "Squiggly",
  "StrikeOut",
  "Caret",
  "Watermark",
  "Redact",
]);
/**
 * A copy of an uploaded form without what a certificate never needs: scripts, actions,
 * links, attachments, buttons, signature boxes, and the second form some editors keep
 * inside the first (XFA). Everything it prints stays. The copy still has to pass every
 * check an upload does.
 */
async function cleanedPdf(bytes: Uint8Array) {
  const pdf = await open(bytes);
  const { catalog, context } = pdf;
  const xfa = PDFName.of("XFA");
  const acroForm = catalog.lookupMaybe(PDFName.of("AcroForm"), PDFDict);
  const dynamic = Boolean(acroForm?.has(xfa));
  acroForm?.delete(xfa);
  acroForm?.delete(PDFName.of("SigFlags"));
  // Editing rights an Adobe product signed for no longer hold for a changed file.
  catalog.delete(PDFName.of("Perms"));
  const form = pdf.getForm();
  const fields = form.getFields();
  if (dynamic && !fields.length)
    throw new Error(
      "Only Adobe software can fill this kind of PDF (XFA). Ask for the standard fillable version of the form.",
    );
  const gone = new Set<unknown>();
  for (const field of fields)
    if (field instanceof PDFButton || field instanceof PDFSignature) {
      for (const widget of field.acroField.getWidgets()) gone.add(widget.dict);
      form.acroForm.removeField(field.acroField);
    } else if (field instanceof PDFTextField) {
      if (field.isRichFormatted()) field.disableRichFormatting();
      if (field.isCombed()) field.disableCombing();
    }
  for (const page of pdf.getPages()) {
    const notes = page.node.Annots();
    for (let index = (notes?.size() ?? 0) - 1; index >= 0; index--) {
      const dict = context.lookup(notes!.get(index));
      if (
        !(dict instanceof PDFDict) ||
        gone.has(dict) ||
        !PRINTED.has(nameOf(dict.lookup(PDFName.of("Subtype"))))
      )
        notes!.remove(index);
      else dict.delete(PDFName.of("Popup"));
    }
  }
  // Found first and removed after: what one names can be known by what is in another.
  const found = [...dictionaries(context)].flatMap((dict) =>
    dict
      .entries()
      .filter(([key, child]) => unsafe(key.decodeText(), child, context))
      .map(([key]) => [dict, key] as const),
  );
  for (const [dict, key] of found) dict.delete(key);
  dropUnused(context);
  return pdf.save({ updateFieldAppearances: false });
}
/** Checks an uploaded form, and keeps a cleaned copy when the original can't be used. */
export async function certificateUpload(
  bytes: Uint8Array,
  maxFields: number,
): ReturnType<typeof certificatePdf> {
  try {
    return await certificatePdf({ bytes, maxFields });
  } catch {
    const cleaned = await cleanedPdf(bytes);
    const { fields } = await certificatePdf({ bytes: cleaned, maxFields });
    return { fields, bytes: cleaned };
  }
}

/* ------------------------------------------------------------ filling a form */

/** The standard PDF fonts cover Western European text only. */
const printable = (font: PDFFont, character: string) => {
  try {
    font.encodeText(character);
    return true;
  } catch {
    return false;
  }
};
/** "F[0].P1[0].Holder_FullName_A[0]" reads "Holder full name A". */
export function readable(key: string) {
  const words = key
    .replace(/\[\d+\]/g, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z])([A-Z][a-z])/g, "$1 $2")
    .split(/[\s_.]+/)
    .filter(Boolean)
    .map((word, index) =>
      index && /^[A-Z][a-z]+$/.test(word) ? word.toLowerCase() : word,
    )
    .join(" ");
  return (words && words[0].toUpperCase() + words.slice(1)) || key;
}
const lastPart = (key: string) => key.split(".").at(-1) || key;
/** The sizes a certificate's text may print at, the one it should first. */
const SIZES = [8, 7.5, 7, 6.5, 6] as const;
/**
 * Pasted text without what nobody can see, and with plain hyphens and spaces. A phone
 * number copied from an address book, for one, comes with marks for its direction.
 */
const plain = (text: string, multiline: boolean) =>
  text
    .normalize("NFC")
    .replace(/[\v\f\u0085\u2028\u2029]/g, multiline ? "\n" : " ")
    .replace(/(?![\t\r\n])[\p{Cc}\p{Cf}]/gu, "")
    .replace(/[\u2010\u2011\u2212]/g, "-")
    .replace(/[\t\u2000-\u200a\u202f\u205f\u3000]/g, " ");

/** How far a box is turned on its page, counted up from zero however the form says it. */
const turned = (widget: PDFWidgetAnnotation) => {
  const degrees = widget.getAppearanceCharacteristics()?.getRotation() ?? 0;
  return ((degrees % 360) + 360) % 360;
};
/** The room a field has for text in one of the places it is printed. */
function room(widget: PDFWidgetAnnotation) {
  const padding = (widget.getBorderStyle()?.getWidth() ?? 0) + 1;
  const { width, height } = widget.getRectangle();
  // On a form that lies on its side, a line of text runs up the box.
  const sideways = [90, 270].includes(turned(widget));
  const [along, down] = sideways ? [height, width] : [width, height];
  return { width: along - 2 * padding, height: down - 2 * padding };
}
/**
 * The text with a line break wherever a line is full. pdf-lib breaks it in the same
 * places, but looks for each from the end of the text: seconds of work on a long one.
 */
function wrapped(text: string, font: PDFFont, size: number, width: number) {
  const lines: string[] = [];
  for (let rest of text.split(/\r\n|[\r\n]/))
    do {
      let end = 0;
      for (const { index } of rest.matchAll(/(?<=\S)(?!\S)/g)) {
        if (end && font.widthOfTextAtSize(rest.slice(0, index), size) >= width)
          break;
        end = index;
      }
      lines.push(rest.slice(0, end));
      rest = rest.slice(end).trim();
    } while (rest);
  return lines.join("\n");
}
/**
 * The first of these sizes at which the text fits every printed place of its field,
 * laid out as the renderer will draw it.
 */
function fittingSize(
  field: PDFTextField,
  text: string,
  font: PDFFont,
  sizes: readonly number[],
) {
  for (const fontSize of sizes) {
    const fits = field.acroField.getWidgets().every((widget) => {
      const { width, height } = room(widget);
      if (width <= 0 || height < font.heightAtSize(fontSize)) return false;
      if (!field.isMultiline())
        return font.widthOfTextAtSize(text, fontSize) <= width;
      const layout = layoutMultilineText(wrapped(text, font, fontSize, width), {
        fontSize,
        font,
        alignment: field.getAlignment(),
        bounds: { x: 0, y: 0, width, height },
      });
      return (
        layout.lines.length * layout.lineHeight <= height &&
        layout.lines.every((l) => l.width <= width)
      );
    });
    if (fits) return fontSize;
  }
}
/** A word too long for its line, such as a policy number, over as many as it needs. */
function broken(word: string, font: PDFFont, size: number, width: number) {
  const parts: string[] = [];
  for (let rest = word; rest; ) {
    let end = 1;
    while (
      end < rest.length &&
      font.widthOfTextAtSize(rest.slice(0, end + 1), size) <= width
    )
      end++;
    // After its last hyphen, unless that leaves much of the line empty.
    const hyphen = end < rest.length ? rest.lastIndexOf("-", end - 1) + 1 : 0;
    const cut = hyphen > end / 2 ? hyphen : end;
    parts.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  return parts.join("\n");
}
/**
 * The text as a certificate can print it, and its size. In a box with several lines, a
 * long word may break and a list may run on before anything has to be shortened.
 */
function fitted(field: PDFTextField, text: string, font: PDFFont) {
  const size = fittingSize(field, text, font, SIZES);
  if (size) return { text, size };
  if (!field.isMultiline()) return;
  const width = Math.min(
    ...field.acroField.getWidgets().map((widget) => room(widget).width),
  );
  const list = text
    .split(/[\r\n]+/)
    .map((line) => line.trim())
    .filter(Boolean)
    .join("; ");
  for (const way of [text, list])
    for (const fontSize of SIZES) {
      const whole = way.replace(/\S+/g, (word) =>
        broken(word, font, fontSize, width),
      );
      if (
        whole.length <= (field.getMaxLength() ?? 4000) &&
        fittingSize(field, whole, font, [fontSize])
      )
        return { text: whole, size: fontSize };
    }
}

/** What one of a page's drawings says, or undefined when it can't be read to its end. */
function drawing(stream: unknown) {
  if (!(stream instanceof PDFRawStream)) return "";
  const most = Math.min(64 * stream.contents.length, 4 * 1024 * 1024);
  try {
    const bytes = decodePDFRawStream(stream).getBytes(most);
    if (!most || bytes.length < most) return Buffer.from(bytes).toString("latin1");
  } catch {
    /* Viewers skip it. */
  }
}
/**
 * Where a drawing saves how it draws ("q") and goes back to that ("Q"). Comments, names,
 * strings and pictures inside it can hold the same letters.
 */
function* states(drawn: string) {
  const parts = /%[^\r\n]*|\/[^\s()<>[\]{}/%]*|<<|<[^<>]*>|[^\s()<>[\]{}/%]+|\(/g;
  for (let part; (part = parts.exec(drawn)); ) {
    const { 0: word, index } = part;
    if (word === "q" || word === "Q") yield { word, index };
    else if (word === "BI") {
      const end = /\sEI(?!\S)/g;
      end.lastIndex = parts.lastIndex;
      parts.lastIndex = end.test(drawn) ? end.lastIndex : drawn.length;
    } else if (word === "(")
      for (let depth = 1; depth && parts.lastIndex < drawn.length; ) {
        const letter = drawn[parts.lastIndex++];
        if (letter === "\\") parts.lastIndex++;
        else if (letter === "(") depth++;
        else if (letter === ")") depth--;
      }
  }
}
/**
 * Keeps what gets printed on a page apart from the page's own drawing. One that saves and
 * never goes back would move and scale the fields too. Going back once too often is what
 * viewers ignore, but it would undo what pdf-lib saves before the drawing starts. And two
 * pages can share one list of drawings.
 */
function setApart(page: PDFPage) {
  const { context } = page.doc;
  const contents = page.node.get(PDFName.of("Contents"));
  const list = context.lookup(contents);
  let drawings =
    list instanceof PDFArray ? list.asArray() : contents ? [contents] : [];
  const all = drawings.map((ref) => drawing(context.lookup(ref)));
  const drawn = all.includes(undefined) ? "" : all.join("\n");
  const kept = Buffer.from(drawn, "latin1");
  let [saved, surplus] = [0, 0];
  for (const { word, index } of states(drawn))
    if (word === "q") saved++;
    else if (saved) saved--;
    else surplus += kept.write(" ", index);
  const add = (contents: string | Uint8Array) =>
    context.register(context.flateStream(contents));
  if (surplus) drawings = [add(kept)];
  if (saved) drawings.push(add("Q ".repeat(saved)));
  page.node.set(PDFName.of("Contents"), context.obj(drawings));
}
/** The upright box around these corners, whichever way round they come. */
function around(corners: number[][]) {
  const [xs, ys] = [0, 1].map((axis) => corners.map((corner) => corner[axis]));
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}
/** Draws one field on its page as it looks now, where a viewer would show it. */
function printField(page: PDFPage, widget: PDFWidgetAnnotation, shared: unknown) {
  const { context } = page.doc;
  const flags = widget.getFlags();
  // Hidden, or neither for the screen nor for print.
  if (flags & 2 || (flags & 32 && !(flags & 4))) return;
  let ref = widget.AP()?.get(PDFName.of("N"));
  const states = context.lookup(ref);
  if (states instanceof PDFDict)
    ref = states.get(widget.getAppearanceState() ?? PDFName.of("Off"));
  const look = context.lookup(ref);
  if (!(ref instanceof PDFRef) || !(look instanceof PDFStream)) return;
  const numbers = (key: string) => {
    const list = look.dict.lookupMaybe(PDFName.of(key), PDFArray);
    return list?.asArray().map((_, i) => list.lookup(i, PDFNumber).asNumber());
  };
  const { x, y, width, height } = widget.getRectangle();
  const place = around([
    [x, y],
    [x + width, y + height],
  ]);
  const [left, bottom, right, top] = numbers("BBox") ?? [0, 0, width, height];
  const [a, b, c, d, e, f] = numbers("Matrix") ?? [1, 0, 0, 1, 0, 0];
  const drawn = around(
    [
      [left, bottom],
      [right, bottom],
      [left, top],
      [right, top],
    ].map(([x, y]) => [a * x + c * y + e, b * x + d * y + f]),
  );
  if (!drawn.width || !drawn.height) return;
  const [across, up] = [place.width / drawn.width, place.height / drawn.height];
  // What a field's look may leave out, and a drawing on a page may not.
  look.dict.set(PDFName.of("Subtype"), PDFName.of("Form"));
  if (shared instanceof PDFDict && !look.dict.has(PDFName.of("Resources")))
    look.dict.set(PDFName.of("Resources"), shared);
  // On a layer of the form that can be switched off, it stays on that layer. Another
  // field can share its look and not the layer.
  const layer = widget.dict.get(PDFName.of("OC"));
  let shown = ref;
  if (layer) {
    const own = look.clone(context);
    own.dict.set(PDFName.of("OC"), layer);
    shown = context.register(own);
  }
  page.pushOperators(
    pushGraphicsState(),
    concatTransformationMatrix(
      across,
      0,
      0,
      up,
      place.x - drawn.x * across,
      place.y - drawn.y * up,
    ),
    drawObject(page.node.newXObject("Field", shown)),
    popGraphicsState(),
  );
}
/**
 * Makes what every field says part of its page, and leaves no form behind. Viewers draw a
 * form's fields in their own way: Apple's use larger letters, and cut off a policy number
 * that fitted. A finished PDF has to say the same everywhere.
 */
function printFields(pdf: PDFDocument) {
  const { catalog, context } = pdf;
  const shared = catalog
    .lookup(PDFName.of("AcroForm"), PDFDict)
    .lookup(PDFName.of("DR"));
  for (const page of pdf.getPages()) {
    setApart(page);
    const others = [];
    for (const note of page.node.Annots()?.asArray() ?? []) {
      const dict = context.lookup(note);
      if (
        dict instanceof PDFDict &&
        nameOf(dict.lookup(PDFName.of("Subtype"))) === "Widget"
      )
        printField(page, PDFWidgetAnnotation.fromDict(dict), shared);
      else others.push(note);
    }
    page.node.set(PDFName.of("Annots"), context.obj(others));
  }
  // An accessible form's outline knows its fields and not what is printed there now, so
  // a screen reader would pass over it. Without the outline it reads the page.
  for (const key of ["AcroForm", "StructTreeRoot", "MarkInfo", "Perms"])
    catalog.delete(PDFName.of(key));
  dropUnused(context);
}

export async function certificatePdf(input: {
  bytes: Uint8Array;
  application?: boolean;
  maxFields: number;
  fields?: Record<string, string | boolean>;
  /** Prints each text field's place in the list instead, to find it on the page. */
  numbered?: boolean;
}) {
  const pdf = await open(input.bytes);
  if (pdf.getPageCount() > 10)
    throw new Error("Use a template with at most ten pages.");
  for (const dict of dictionaries(pdf.context))
    for (const [key, child] of dict.entries())
      if (unsafe(key.decodeText(), child, pdf.context))
        throw new Error(
          "Remove scripts, external actions and attachments from the template.",
        );
  const form = pdf.getForm();
  if (form.hasXFA())
    throw new Error(
      "XFA forms are unsupported. Supply a standard fillable PDF.",
    );
  const fields = form.getFields();
  const { maxFields } = input;
  if (!fields.length || fields.length > maxFields)
    throw new Error(
      `Use a template with 1 to ${maxFields} text or checkbox fields.`,
    );
  const widgets = new Map<PDFDict, number>();
  if (input.application) {
    for (const [index, page] of pdf.getPages().entries()) {
      for (const ref of page.node.Annots()?.asArray() || []) {
        const dict = pdf.context.lookup(ref, PDFDict);
        if (dict.get(PDFName.of("Subtype")) !== PDFName.of("Widget")) continue;
        if (widgets.has(dict))
          throw new Error("A field widget appears more than once.");
        widgets.set(dict, index + 1);
      }
    }
  }
  const names = new Set<string>();
  /** A form with one "Policy number" per section needs the whole name to tell them apart. */
  const short = fields.map((field) => readable(lastPart(field.getName())));
  const label = (key: string) => {
    const name = readable(lastPart(key));
    return short.filter((other) => other === name).length > 1
      ? readable(key)
      : name;
  };
  const descriptions = fields.map((field) => {
    const pdfKey = field.getName();
    if (!pdfKey || pdfKey.length > 250 || names.has(pdfKey))
      throw new Error(
        "Template field names must be unique and under 250 characters.",
      );
    names.add(pdfKey);
    if (!(field instanceof PDFTextField) && !(field instanceof PDFCheckBox))
      throw new Error(
        "Only text and checkbox fields are supported; remove signatures, dropdowns, radio buttons and buttons.",
      );
    if (
      field instanceof PDFTextField &&
      (field.isRichFormatted() ||
        field.isFileSelector() ||
        field.isPassword() ||
        field.isCombed())
    )
      throw new Error(
        "Use plain text fields without rich text, passwords, file selectors or combing.",
      );
    let page: number | undefined;
    if (input.application) {
      if (
        (field instanceof PDFTextField ? field.getText() : field.isChecked()) ||
        field.acroField.dict
          .get(PDFName.of("DV"))
          ?.toString()
          .replace(/^(?:\(\)|<>|\/Off)$/, "")
      )
        throw new Error("Use a blank PDF with no saved answers or defaults.");
      for (const widget of field.acroField.getWidgets()) {
        const location = widgets.get(widget.dict);
        const rect = widget.getRectangle();
        const crop = location && pdf.getPage(location - 1).getCropBox();
        if (
          !location ||
          !crop ||
          rect.height <= 0 ||
          rect.width <= 0 ||
          rect.x < crop.x - 1 ||
          rect.y < crop.y - 1 ||
          rect.x + rect.width > crop.x + crop.width + 1 ||
          rect.y + rect.height > crop.y + crop.height + 1 ||
          widget.getAppearanceCharacteristics()?.getRotation() ||
          widget.getFlags() & (1 | 2 | 32) ||
          (widget.dict !== field.acroField.dict &&
            (widget.dict.get(PDFName.of("Parent")) !== field.ref ||
              widget.dict.has(PDFName.of("V"))))
        )
          throw new Error(
            "Use visible form fields linked to their printed pages.",
          );
        widgets.delete(widget.dict);
        page ??= location;
      }
      if (!page) throw new Error("Every field must appear on a printed page.");
    }
    return {
      ...(input.application && {
        page,
        required: field.isRequired(),
        protected:
          field.isReadOnly() ||
          /signature|signedby|(?:^|[_. ])sign(?:$|[_. ])/i.test(pdfKey),
      }),
      pdfKey,
      label: (input.application ? pdfKey : label(pdfKey)).slice(0, 200),
      section: "Form fields",
      type:
        field instanceof PDFCheckBox
          ? ("checkbox" as const)
          : ("text" as const),
      maxLength:
        field instanceof PDFTextField
          ? Math.min(field.getMaxLength() ?? 4000, 4000)
          : 1,
      multiline: field instanceof PDFTextField && field.isMultiline(),
    };
  });
  if (widgets.size)
    throw new Error("Some printed fields have no matching form entry.");
  const font = await pdf.embedFont(StandardFonts.Helvetica);
  if (input.numbered)
    input.fields = Object.fromEntries(
      fields.flatMap((field, index) => {
        const number = String(index + 1);
        return field instanceof PDFTextField &&
          number.length <= (field.getMaxLength() ?? 4000) &&
          fittingSize(field, number, font, SIZES)
          ? [[field.getName(), number]]
          : [];
      }),
    );
  if (!input.fields) return { fields: descriptions };
  for (const key of Object.keys(input.fields))
    if (!names.has(key)) throw new Error(`Unknown form field: ${key}`);
  /** What an error calls a field: the PDF's own name on applications, as people read it here. */
  const called = (key: string) => (input.application ? key : label(key));
  for (const field of fields) {
    const value = Object.hasOwn(input.fields, field.getName())
      ? input.fields[field.getName()]
      : undefined;
    const places = field.acroField.getWidgets();
    // pdf-lib draws a box upright when the form counts its turn down, as in -90.
    for (const place of places)
      place.getAppearanceCharacteristics()?.setRotation(turned(place));
    if (field instanceof PDFCheckBox) {
      if (value !== undefined && typeof value !== "boolean")
        throw new Error(`Use a checkbox value for ${called(field.getName())}.`);
      const own = places.every((place) => place.getOnValue());
      if (value === true) field.check();
      else field.uncheck();
      // The form's own tick, or one drawn here for a form that has none.
      if (value === true && !own) {
        field.defaultUpdateAppearances();
        for (const place of places)
          place.setAppearanceState(place.getOnValue()!);
      }
    } else if (field instanceof PDFTextField) {
      const name = called(field.getName());
      if (value !== undefined && typeof value !== "string")
        throw new Error(`Use text for ${name}.`);
      const text = plain(String(value ?? ""), field.isMultiline());
      if (text.length > Math.min(field.getMaxLength() ?? 4000, 4000))
        throw new Error(`Shorten ${name} to the field's character limit.`);
      if (!field.isMultiline() && /[\r\n]/.test(text))
        throw new Error(`${name} is a single-line field.`);
      const unprintable = [...new Set(text.replace(/[\r\n]/g, ""))].filter(
        (character) => !printable(font, character),
      );
      if (unprintable.length)
        throw new Error(
          `${name} has characters a PDF form can't print: ${unprintable.slice(0, 5).join(" ")}`,
        );
      let [printed, size]: [string, number | undefined] = [text, 8];
      if (input.application) {
        size = text ? fittingSize(field, text, font, [11, 10, 9, 8]) : 10;
        if (!size)
          throw new Error(
            `Shorten ${name}. The answer does not fit at a readable size.`,
          );
      } else if (text) {
        const fit = fitted(field, text, font);
        if (!fit)
          throw new Error(
            `Shorten ${name}; the text will not fit at a readable size.`,
          );
        ({ text: printed, size } = fit);
      }
      // One size for every place it is printed, whatever each asked for itself.
      field.acroField.setDefaultAppearance(`/Helv ${size} Tf 0 g`);
      for (const { dict } of places) {
        if (dict !== field.acroField.dict) dict.delete(PDFName.of("DA"));
        // A look two fields share would show in both what the last one says.
        dict.delete(PDFName.of("AP"));
      }
      field.setText(printed);
      field.setFontSize(size);
      field.updateAppearances(font, (_, place) => {
        if (field.isMultiline())
          field.setText(wrapped(printed, font, size, room(place).width));
        return defaultTextFieldAppearanceProvider(field, place, font);
      });
    }
  }
  printFields(pdf);
  return {
    fields: descriptions,
    bytes: await pdf.save({ updateFieldAppearances: false }),
  };
}
export type PdfWork = Parameters<typeof certificatePdf>[0] & { upload: boolean };
export type PdfAnswer =
  | { result: Awaited<ReturnType<typeof certificatePdf>> }
  | { error: string };
if (process.send) {
  process.once("disconnect", () => process.exit(0));
  process.once("message", (work: PdfWork) => {
    const answer = (message: PdfAnswer) => process.send!(message);
    (work.upload
      ? certificateUpload(work.bytes, work.maxFields)
      : certificatePdf(work)
    ).then(
      (result) => answer({ result }),
      (error: unknown) =>
        answer({
          error:
            error instanceof Error
              ? error.message
              : "Cannot process this template.",
        }),
    );
  });
}
