import assert from "node:assert/strict";
import { unsavedText } from "../src/components/ui/typed";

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
console.log("Dialogs ask before typed text is lost, and only then.");
