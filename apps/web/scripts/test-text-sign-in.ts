// Signing in by text: who it is offered to, the number as people type it, and the number the
// code went to. Fictional numbers; no text is sent.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
import { click, dom, DomElement, DomEvent, get, getAll, mount, press, type } from "./dom";
import { act, createElement } from "react";
import { SMS_SIGNIN_META, internationalPhone } from "../src/lib/auth-methods";

registerHooks({
  resolve(specifier, context, next) {
    return specifier.endsWith(".css")
      ? { url: "data:text/javascript,export%20default%20{}", shortCircuit: true }
      : next(specifier, context);
  },
});
const { SignInForm, TextCodeForm } = await import("../src/features/agency/hosted-identity");
const labels = (page: DomElement) => getAll(page, "button").map((button) => button.textContent);
const enter = async (page: DomElement, text: string) => {
  const field = get(page, "[type='tel']");
  await act(async () => field.focus());
  while ((field as unknown as HTMLInputElement).value) await press("Backspace");
  await type(text);
  await act(async () => { get(page, "form").dispatchEvent(new DomEvent("submit")); });
};

// Without text sign-in there is one way in.
{
  const { container, unmount } = await mount(createElement(SignInForm, { suggestion: null, signup: "open" }));
  assert.deepEqual(labels(container), ["Email me a sign-in link"]);
  await unmount();
}
// With it, the button says that the number has to be linked already: someone new would be
// texted a code that can't sign them in.
{
  const meta = new DomElement("meta");
  meta.setAttribute("name", SMS_SIGNIN_META);
  meta.setAttribute("content", "1");
  dom.head.appendChild(meta);
  const { container, unmount } = await mount(createElement(SignInForm, { suggestion: null, signup: "open" }));
  assert.deepEqual(labels(container), ["Email me a sign-in link", "Text my linked number", "Add or change text sign-in"]);
  await click(get(container, "button", "Text my linked number"));
  assert.match(container.textContent, /Enter the mobile number linked to your account\. If you haven't linked one yet, use an email link\./);
  assert.deepEqual(labels(container), ["Text me a code", "Use an email link", "Add or change text sign-in"]);
  await enter(container, "555 0123");
  assert.equal(get(container, "[role='alert']").textContent,
    "Enter your 10-digit mobile number. Outside the U.S. and Canada, start with + and the country code.");
  await unmount();
}
// A late edit or clear must not change the number on the code step. Cover both sign-in
// and linking with the shared form and a delayed answer from the provider.
for (const edit of ["2025550199", ""]) {
  const pending = Promise.withResolvers<void>();
  const sent: string[] = [];
  const { container, unmount } = await mount(createElement(TextCodeForm, {
    start: async (number: string) => {
      const destination = internationalPhone(number);
      sent.push(destination);
      await pending.promise;
      return { destination, submit: async () => ({ kind: "done" as const }) };
    },
    onDone: () => {},
  }));
  assert.match(container.textContent, /use \+1/i);
  await enter(container, "202-555-0123");
  assert.deepEqual(sent, ["+12025550123"]);
  const field = get(container, "[type='tel']");
  assert.equal(field.disabled, true);
  // Simulate an input event already on its way when the field was disabled.
  await act(async () => { (field as unknown as { enter: (value: string) => void }).enter(edit); });
  await act(async () => pending.resolve());
  assert.match(container.textContent, /Enter the code texted to \+1 \(202\) 555-0123\./);
  await click(get(container, "button", "Send a new code"));
  assert.equal(get(container, "[type='tel']").disabled, false);
  await enter(container, "+44 20 7946 0018");
  assert.deepEqual(sent, ["+12025550123", "+442079460018"]);
  assert.match(container.textContent, /Enter the code texted to \+442079460018\./);
  await unmount();
}
console.log("Text sign-in checks passed.");
process.exit(0);
