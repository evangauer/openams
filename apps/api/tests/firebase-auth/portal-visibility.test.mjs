// The same scenarios as tests/portal-visibility.test.mjs, against the hosted store.
process.env.OPENAMS_PORTAL_TEST = "hosted";
await import("../portal-visibility.test.mjs");
