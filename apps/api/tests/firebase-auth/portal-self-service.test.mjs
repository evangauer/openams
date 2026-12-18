// The same scenario as tests/portal-self-service.test.mjs, against the hosted store:
// Firestore for agency and portal records, with clients who sign in by emailed link.
process.env.OPENAMS_PORTAL_TEST = "hosted";
await import("../portal-self-service.test.mjs");
