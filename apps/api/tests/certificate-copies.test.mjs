// When an issued certificate may be copied for someone else. Everything a person reviewed
// is reused, so what is wrong for another holder has to be caught here.
import assert from "node:assert/strict";
import { test } from "node:test";
import { copyFields, copyPlan, holderMatches } from "../dist/certificate-copies.js";

const holder = {
  holderName: "Riverbend Commons LLC",
  holderAddress: {
    line1: "400 Example Plaza",
    line2: "",
    city: "Albany",
    state: "NY",
    postalCode: "12207",
    country: "US",
  },
  holderEmail: "",
};
const BLOCK = "Riverbend Commons LLC\n400 Example Plaza\nAlbany, NY 12207";
/** A form with these boxes: the PDF's name for each, and what fills it. */
const form = (boxes, mapped = true) => ({
  fields: Object.entries(boxes).map(([pdfKey, source]) => ({
    pdfKey,
    label: pdfKey,
    section: "Form fields",
    type: source === "tick" ? "checkbox" : "text",
    maxLength: 4000,
    multiline: ["Holder", "Description"].includes(pdfKey),
  })),
  mapping: mapped
    ? Object.values(boxes).map((source) => (source === "tick" ? "manual" : source))
    : undefined,
});
const usual = { Insured: "insured", Holder: "cert.holder", Description: "cert.description" };
const answers = {
  Insured: "Example Roofing, 1 Example Road, Albany, NY 12207",
  Holder: BLOCK,
  Description: "Roof repair at the site.",
};
const plan = (boxes, more, { insured = ["Example Roofing"], of = holder, mapped } = {}) =>
  copyPlan(form(boxes, mapped), of, { ...answers, ...more }, insured);
const refused = (result, message, why) => {
  assert.equal(typeof result, "string", why);
  assert.match(result, message, why);
};

test("wording or a box that gives the holder a status of their own rules a copy out", () => {
  const status = /status of their own/;
  for (const Description of [
    "Certificate holder is an additional insured.",
    "Holder is addl insd per CG 20 10",
    "Cert holder named as add'l insured",
    "The owner is an Additional-Insured",
    "Additional named insured applies.",
    "Lienholder: loan 1234",
    "Shown as loss-payee",
    "Lender's loss payable applies",
    "Waiver of subrogation applies",
    "Blanket WOS as required by written contract",
    "Coverage is primary and noncontributory",
    "The owner is included as an insured",
    "Per CG 20 37 04 13",
  ])
    refused(plan(usual, { Description }), status, Description);
  for (const Description of [
    "Roof repair at the site.",
    "Operations of the named insured at its job sites in New York State.",
    "Policyholder services and equipment installation, contract 2026-17.",
    "Address of the insured location: 1 Example Road.",
  ])
    assert.deepEqual(plan(usual, { Description }), { holderKeys: ["Holder"], suite: true }, Description);
  // The insured's own name is not wording about the holder, whatever is in it.
  assert.equal(
    typeof plan(
      usual,
      { Insured: "Holder Lending Lenders Inc", Description: "Work by Holder Lending Lenders Inc." },
      { insured: ["Holder Lending Lenders Inc"] },
    ),
    "object",
  );

  for (const name of ["GL ADDL INSD", "GeneralLiability_AdditionalInsuredCode_A", "GL SUBR WVD", "Loss Payee"]) {
    const boxes = { ...usual, [name]: "manual" };
    for (const answer of ["Y", "Yes.", "(Y)", "Y/Y", "X", "1", "Blanket", "Incl.", "Per CG 20 10"])
      refused(plan(boxes, { [name]: answer }), status, `${name}: ${answer}`);
    for (const answer of ["", "N", "No", "n/a", "N/A", "None", "-", "–", "0", "N / N"])
      assert.equal(typeof plan(boxes, { [name]: answer }), "object", `${name}: ${answer}`);
    refused(plan({ ...usual, [name]: "tick" }, { [name]: true }), status, `${name} ticked`);
    assert.equal(typeof plan({ ...usual, [name]: "tick" }, { [name]: false }), "object");
  }
  // A box that merely sounds like one can hold ordinary words.
  const remarks = { ...usual, "Additional remarks": "manual" };
  assert.equal(typeof plan(remarks, { "Additional remarks": "See the attached list." }), "object");
  refused(plan(remarks, { "Additional remarks": "Y" }), status);
});

test("a copy replaces everything the form says about the holder, or isn't offered", () => {
  const split = {
    Insured: "insured",
    Name: "cert.holderName",
    Street: "cert.holder.line1",
    City: "cert.holder.city",
    State: "cert.holder.state",
    ZIP: "cert.holder.postalCode",
  };
  const said = {
    Insured: answers.Insured,
    Name: holder.holderName,
    Street: "400 Example Plaza",
    City: "Albany",
    State: "NY",
    ZIP: "12207",
  };
  const planned = copyPlan(form(split), holder, said, []);
  assert.deepEqual(planned, { holderKeys: ["Name", "Street", "City", "State", "ZIP"], suite: false });
  const other = {
    holderName: "Lakeside Tower LLC",
    holderAddress: { ...holder.holderAddress, line1: "9 Sample Street", city: "Buffalo", postalCode: "14201" },
    holderEmail: "",
  };
  assert.deepEqual(copyFields(form(split), planned, said, other, "2026-12-30"), {
    Insured: answers.Insured,
    Name: "Lakeside Tower LLC",
    Street: "9 Sample Street",
    City: "Buffalo",
    State: "NY",
    ZIP: "14201",
  });
  // The original's suite has no box, so it is somewhere a copy wouldn't reach.
  const upstairs = { ...holder, holderAddress: { ...holder.holderAddress, line2: "Suite 9" } };
  refused(copyPlan(form(split), upstairs, said, []), /can match the form's fields/);
  // One of the parts was left for a person to fill in, so nothing would replace it.
  for (const part of ["Name", "Street", "City", "State", "ZIP"])
    refused(copyPlan(form({ ...split, [part]: "manual" }), holder, said, []), /can match the form's fields/, part);
  // The town again, typed into a box of its own.
  refused(
    copyPlan(form({ ...split, Town: "manual" }), holder, { ...said, Town: "Albany NY 12207" }, []),
    /names the original holder/,
  );
  // The insured can be in the same town.
  assert.equal(
    typeof copyPlan(
      form({ ...split, Town: "insured.cityLine" }),
      holder,
      { ...said, Town: "Albany, NY 12207" },
      [],
    ),
    "object",
  );

  // A form nobody matched: one field with the holder and nothing else.
  assert.deepEqual(plan(usual, {}, { mapped: false }), { holderKeys: ["Holder"], suite: true });
  refused(plan(usual, { Description: BLOCK }, { mapped: false }), /can match the form's fields/);
});

test("the original holder is recognized however their name is shortened", () => {
  const names = /names the original holder/;
  for (const Description of [
    "Work for Riverbend Commons, L.L.C.",
    "Work at riverbend commons",
    "Deliver to 400 Example Plaza, rear entrance",
  ])
    refused(plan(usual, { Description }), names, Description);
  const emailed = { ...holder, holderEmail: "proof@example.test" };
  refused(plan(usual, { Description: "Send to PROOF@example.test" }, { of: emailed }), names);
  // One word is too little to go by: the insured may be on Riverside Drive.
  const riverside = { ...holder, holderName: "Riverside LLC" };
  const Holder = BLOCK.replace("Riverbend Commons LLC", "Riverside LLC");
  assert.equal(
    typeof plan(usual, { Holder, Insured: "Example Roofing, 8 Riverside Drive" }, { of: riverside }),
    "object",
  );
  refused(plan(usual, { Holder, Description: "For Riverside LLC" }, { of: riverside }), names);
});

test("the form and the record are held to the same holder", () => {
  const { Holder, ...rest } = answers;
  const boxes = form(usual);
  assert.equal(holderMatches(boxes, holder, answers), true);
  assert.equal(holderMatches(boxes, holder, { ...rest, Holder: Holder.replace(/\n/g, ", ") }), true);
  assert.equal(holderMatches(boxes, holder, { ...rest, Holder: Holder.replace("400", "40") }), false);
  assert.equal(holderMatches(boxes, holder, rest), false, "an empty box names nobody");
  assert.equal(holderMatches(form(usual, false), holder, rest), true, "nobody said which box it is");
});
