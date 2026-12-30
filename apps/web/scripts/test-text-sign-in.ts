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
// A number typed the usual way goes out with its country code, and is shown back in full.
{
  const sent: string[] = [];
  const { container, unmount } = await mount(createElement(TextCodeForm, {
    start: async (number: string) => { sent.push(internationalPhone(number)); return { submit: async () => ({ kind: "done" as const }) }; },
    onDone: () => {},
  }));
  await enter(container, "202-555-0123");
  assert.deepEqual(sent, ["+12025550123"]);
  assert.match(container.textContent, /Enter the code texted to \+1 \(202\) 555-0123\./);
  await unmount();
}
console.log("Text sign-in checks passed.");
process.exit(0);
