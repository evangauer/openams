// Non-secret runtime policy, shared by the layout and the sign-in UI.
export const SMS_SIGNIN_META = "openams-sms-signin";
export function runtimeSmsSignin(env: Record<string, string | undefined> = process.env): boolean {
  const yes = ["1", "true", "yes"];
  return yes.includes(env.AMS_SMS_SIGNIN?.trim().toLowerCase() ?? "") &&
    !env.AMS_AUTH_TENANT_ID?.trim() &&
    ![...yes, "required"].includes(env.AMS_REQUIRE_MFA?.trim().toLowerCase() ?? "");
}
export function documentSmsSignin(doc: Pick<Document, "querySelector"> | undefined = typeof document === "undefined" ? undefined : document): boolean {
  return doc?.querySelector(`meta[name="${SMS_SIGNIN_META}"]`)?.getAttribute("content") === "1";
}
/**
 * A typed mobile number with its country code, as Firebase needs it. Without a "+" it is a
 * U.S. or Canadian number: 10 digits, or 11 with the leading 1.
 */
export function internationalPhone(value: string): string {
  // Spaces, brackets, dots, any dash, and the invisible marks a copied contact carries.
  const typed = value.replace(/[\s().\p{Pd}\p{Cf}]/gu, "");
  const phone = typed.startsWith("+") ? typed : `+1${typed.replace(/^1/, "")}`;
  if (!(phone.startsWith("+1") ? /^\+1[2-9]\d{9}$/ : /^\+[2-9]\d{7,14}$/).test(phone))
    throw new Error("Enter your 10-digit mobile number. Outside the U.S. and Canada, start with + and the country code.");
  return phone;
}
/** The same number as people read it: +1 (202) 555-0123. Another country's stays as it is. */
export const shownPhone = (phone: string) => phone.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, "+1 ($1) $2-$3");

/** Firebase may retain the requested destination inside continueUrl. Accept only this origin's finish path. */
export function phoneSetupRequested(href: string): boolean {
  const url = new URL(href);
  if (url.searchParams.get("phone") === "add") return true;
  const nested = url.searchParams.get("continueUrl");
  if (!nested) return false;
  try {
    const destination = new URL(nested);
    return destination.origin === url.origin && destination.pathname === "/sign-in/finish" && destination.searchParams.get("phone") === "add";
  } catch { return false; }
}
