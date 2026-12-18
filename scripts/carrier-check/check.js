// Built with the same AL3 reader as the inbox. Keep only counts in UI state.
const byId = (id) => document.getElementById(id);
const picker = byId("file");
const size = byId("size");
const count = byId("count");
let totals;
let generation = 0;

function status(title, detail, state = "") {
  byId("title").textContent = title;
  byId("detail").textContent = detail;
  document.querySelector("aside").dataset.state = state;
}

function compareCounts() {
  if (!totals) return;
  const values = [size.value.trim(), count.value.trim()];
  if (values.some((v) => v && !/^[1-9][0-9]*$/.test(v)))
    return status(
      "Check the source totals",
      "Use positive whole numbers without commas, units or spaces.",
      "hold",
    );
  const different = [];
  if (values[0] && Number(values[0]) !== totals.bytes)
    different.push("byte size");
  if (values[1] && Number(values[1]) !== totals.transactions)
    different.push("transaction count");
  if (different.length)
    return status(
      "Totals differ",
      "Check the " +
        different.join(" and ") +
        " against the same delivery. Stop here and ask the operator to investigate.",
      "hold",
    );
  if (!values[0] || !values[1])
    return status(
      "Comparison incomplete",
      "The reader found transaction boundaries. Both independent totals are needed to compare this copy.",
    );
  status(
    "Both totals agree",
    "This checks counts only. " +
      (totals.unresolved
        ? "Review transactions without a usable hint with the operator."
        : "Confirm the contents and outcome with the operator."),
    totals.unresolved ? "hold" : "same",
  );
}

function reset() {
  generation++;
  totals = null;
  picker.value = size.value = count.value = "";
  size.disabled = count.disabled = true;
  byId("origin").textContent = "No file selected";
  for (const item of document.querySelectorAll("dd")) item.textContent = "—";
  status(
    "Ready for one file",
    "The fictional example has three transactions. One lacks a policy number hint.",
  );
}

function show(bytes) {
  totals = summarizeAl3(bytes);
  for (const [key, value] of Object.entries(totals))
    byId(key).textContent = String(value);
  size.disabled = count.disabled = false;
  compareCounts();
}

function example() {
  reset();
  byId("origin").textContent = "Fictional example";
  const tx = "2TRG212".padEnd(212);
  const policy = (n) => ("5BPI285   F100015BISB10001    TEST-" + n).padEnd(285);
  const sample =
    "1MHG176".padEnd(176) +
    tx +
    policy(1) +
    tx +
    policy(2) +
    tx +
    "3MTG060".padEnd(60);
  size.value = "1442";
  count.value = "3";
  show(new TextEncoder().encode(sample));
}

async function selected() {
  const file = picker.files[0];
  reset();
  if (!file) return;
  const current = generation;
  byId("origin").textContent = "Local copy";
  if (!file.size || file.size > 20 * 1024 * 1024)
    return status(
      "File outside size limits",
      "Choose a nonempty file up to 20 MiB.",
      "hold",
    );
  status("Reading locally…", "Checking the complete file.");
  try {
    const bytes = new Uint8Array(await file.arrayBuffer());
    if (generation !== current) return;
    if (bytes.length !== file.size) throw new Error("Incomplete read");
    show(bytes);
  } catch (error) {
    if (generation !== current) return;
    if (error instanceof Al3Error)
      status(
        "Incomplete or unsupported layout",
        "No partial totals shown. Confirm the format and completion with the operator. Keep the original unchanged.",
        "hold",
      );
    else
      status(
        "Could not read this copy",
        "Check local access and confirm the copy is complete.",
        "hold",
      );
  }
}

if (location.protocol === "file:" && window.top === window) {
  reset();
  for (const id of ["choose", "demo", "clear"]) byId(id).disabled = false;
  byId("demo").onclick = example;
  byId("clear").onclick = reset;
  byId("choose").onclick = () => {
    reset();
    picker.click();
  };
  picker.onchange = selected;
  size.oninput = count.oninput = compareCounts;
  window.addEventListener("pagehide", reset);
  window.addEventListener("pageshow", reset);
} else
  status(
    "Open the saved file locally",
    "File selection is disabled in hosted pages and embedded previews.",
    "hold",
  );
