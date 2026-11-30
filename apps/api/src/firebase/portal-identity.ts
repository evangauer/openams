import type { BaseAuth } from "firebase-admin/auth";
import type { AppCheck } from "firebase-admin/app-check";
import { AmsError } from "../repository.js";
import type { PortalPrincipal } from "../portal-persistence.js";

const refused = () =>
  new AmsError(
    401,
    "portal_session_ended",
    "Sign in with a new email link to continue.",
  );

/** Identity proof only. Client authorization lives in explicit account grants. */
export function firebasePortalIdentity(
  auth: BaseAuth,
  appCheck?: AppCheck,
  requireMfa = false,
) {
  return {
    async verify(idToken: string, check?: string): Promise<PortalPrincipal> {
      if (appCheck) {
        if (!check || check.length > 4096) throw refused();
        try {
          await appCheck.verifyToken(check);
        } catch {
          throw refused();
        }
      }
      let decoded;
      try {
        decoded = await auth.verifyIdToken(idToken, true);
      } catch {
        throw refused();
      }
      const age = Date.now() / 1000 - decoded.auth_time;
      if (
        !decoded.email ||
        decoded.email_verified !== true ||
        !(age >= -60 && age <= 300)
      )
        throw refused();
      const secondFactor = Boolean(decoded.firebase?.sign_in_second_factor);
      if (requireMfa && !secondFactor) {
        const user = await auth.getUser(decoded.uid);
        const enrolled = Boolean(user.multiFactor?.enrolledFactors.length);
        throw new AmsError(
          enrolled ? 401 : 403,
          enrolled ? "mfa_required" : "mfa_enrollment_required",
          enrolled
            ? "Enter your authenticator code to sign in."
            : "Set up an authenticator app to protect your account.",
        );
      }
      return {
        subject: decoded.uid,
        issuer: `${decoded.iss}/${decoded.firebase?.tenant || ""}`,
        email: decoded.email.toLowerCase(),
        authTime: decoded.auth_time,
        secondFactor,
      };
    },
    async active(principal: PortalPrincipal) {
      try {
        const user = await auth.getUser(principal.subject);
        if (
          user.disabled ||
          !user.emailVerified ||
          user.email?.toLowerCase() !== principal.email ||
          (user.tokensValidAfterTime &&
            principal.authTime * 1000 <
              Date.parse(user.tokensValidAfterTime)) ||
          (requireMfa && !principal.secondFactor)
        )
          throw refused();
      } catch {
        throw refused();
      }
    },
  };
}
