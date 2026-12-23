import assert from "node:assert/strict";
import { AmsCommandSchema } from "@openams/contracts";
import { eventLabel } from "../src/features/agency/fields";

// A history says what happened. A button's words ("Post invoice") would read as an instruction.
const instruction =
  /^(?!Record (added|updated|archived|restored)$)(Accept|Add|Apply|Approve|Archive|Assign|Change|Close|Complete|Consolidate|Correct|Create|Match|Open|Post|Prepare|Reconcile|Record|Reopen|Restore|Reverse|Review|Set|Start|Undo|Void|Withdraw)\b/;
for (const action of [...AmsCommandSchema.shape.action.options, "accessKey.create", "accessKey.revoke"]) {
  assert.doesNotMatch(eventLabel(action), /\./, `${action} has no name for the history`);
  assert.doesNotMatch(eventLabel(action), instruction, `${action} reads as an instruction in the history`);
}
assert.equal(eventLabel("create"), "Record added");
assert.equal(eventLabel("invoice.post"), "Invoice posted");
console.log("Every recorded action says in the history what happened.");
