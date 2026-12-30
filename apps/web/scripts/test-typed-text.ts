import assert from "node:assert/strict";
import type { Answers } from "../src/components/ui/question";
import { leavePage, openDialogs, typedIn, typing, unsavedText } from "../src/components/ui/typed";

const field = (value: string, state: { gone?: boolean; locked?: boolean } = {}) => ({
  value,
  isConnected: !state.gone,
  matches: (selector: string) => selector === ":disabled" && !!state.locked,
});
const typed = (...fields: [ReturnType<typeof field>, string][]) => unsavedText(new Map(fields));

assert.equal(typed(), false);
assert.equal(typed([field("Birch Street LLC"), ""]), true);
assert.equal(typed([field(""), ""], [field("Changed"), "Before"]), true, "any one field is enough");
assert.equal(typed([field(""), "Before"]), true, "clearing a field is a change too");
assert.equal(typed([field("Before"), "Before"]), false, "typed and put back");
assert.equal(typed([field("Saved note", { gone: true }), ""]), false, "a save took the field away");
assert.equal(typed([field("Saving", { locked: true }), ""]), false, "a save is under way");

// What one dialog hands to the next: only what someone typed, not what they chose or searched.
const input = (type: string, value: string, defaultValue = "", role: string | null = null) =>
  ({ type, value, defaultValue, getAttribute: () => role });
const untouched = [input("radio", "on"), input("fieldset", ""), input("text", "Birch Street LLC", "Birch Street LLC")];
assert.equal(typedIn({ elements: untouched }), false, "a choice is not typed text");
assert.equal(typedIn({ elements: [input("text", "Birch", "", "combobox")] }), false, "a search is not either");
assert.equal(typedIn({ elements: [...untouched, input("text", "Suite 2")] }), true);

// The browser's Back changes the page, which closes the dialog on it.
const did: string[] = [];
const back = () => leavePage(() => did.push("left"), () => did.push("stayed"));
const open = (typedIn: boolean, busy = false) => {
  const dialog = { busy, unsaved: () => typedIn, ask: (answers: Answers) => { did.push("asked"); asked = answers; } };
  openDialogs.add(dialog);
  return dialog;
};
let asked: Answers = {};
back();
open(false);
back();
assert.deepEqual(did, ["left", "left"], "no dialog, and one with nothing typed in it");
assert.equal(typing(), false);
open(true);
assert.equal(typing(), true);
back();
asked.keep?.();
back();
asked.discard?.();
assert.deepEqual(did.slice(2), ["asked", "stayed", "asked", "left"], "typed text holds the page until they say");
openDialogs.clear();
open(false, true);
back();
assert.deepEqual(did.slice(6), ["stayed"], "what is being sent holds it until the answer, and there is nothing to ask");
assert.equal(typing(), true);
console.log("Dialogs ask before typed text is lost, and only then.");
