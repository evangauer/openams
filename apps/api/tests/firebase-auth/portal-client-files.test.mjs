// The same scenario as the local store's, on Firestore with the hosted scan step.
process.env.OPENAMS_PORTAL_TEST = "hosted";
await import("../portal-client-files.test.mjs");
