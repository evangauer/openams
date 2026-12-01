// A temporary, capability-protected gateway for a fictional local client portal.
// The upstream is always loopback. No staff, administrative, or development APIs
// are forwarded. Keep the configuration file in a private, ignored directory.
import http from "node:http";
import { createHash, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";

const ACCESS_COOKIE = "__Host-openams_preview";
const PORTAL_COOKIE = "openams_portal_local";
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
const securityHeaders = {
  // no-transform: the HTTPS proxy in front must pass pages through unaltered. Some
  // rewrite addresses in a page and add a script the content policy then refuses.
  "cache-control": "private, no-store, no-transform",
  "referrer-policy": "no-referrer",
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "x-robots-tag": "noindex, nofollow, noarchive",
};

function equalToken(candidate, expected) {
  if (!candidate || !TOKEN.test(candidate)) return false;
  const hash = (value) => createHash("sha256").update(value).digest();
  return timingSafeEqual(hash(candidate), hash(expected));
}
function cookies(header = "") {
  return Object.fromEntries(
    header.split(";").flatMap((part) => {
      const match = part.trim().match(/^([^=]+)=([^;]*)$/);
      return match ? [[match[1], match[2]]] : [];
    }),
  );
}
function allowed(method, path) {
  if (method === "GET" || method === "HEAD") {
    return (
      path === "/portal" ||
      path === "/icon.svg" ||
      path === "/favicon.ico" ||
      /^\/_next\/static\/[A-Za-z0-9_./%\[\]()+,@~-]+\.(js|css|woff2?|ttf|png|svg)$/.test(
        path,
      ) ||
      /^\/api\/portal\/(snapshot|export|(documents\/[A-Za-z0-9_-]{1,128}\/content)|(id-cards\/[A-Za-z0-9_-]{1,128}))$/.test(
        path,
      )
    );
  }
  return (
    method === "POST" &&
    /^\/api\/portal\/(demo|session|logout|requests|requests\/[A-Za-z0-9_-]{1,128}\/reply|certificates\/[A-Za-z0-9_-]{1,128}\/copy|documents)$/.test(
      path,
    )
  );
}

export function createPortalPreviewGateway(config) {
  const upstream = new URL(config.upstream);
  const uiUpstream = new URL(config.uiUpstream || config.upstream);
  for (const target of [upstream, uiUpstream])
    if (
      target.protocol !== "http:" ||
      target.hostname !== "127.0.0.1" ||
      target.pathname !== "/" ||
      target.search ||
      target.username ||
      target.password
    )
      throw new Error("The preview upstream must be an HTTP loopback origin.");
  if (
    !TOKEN.test(config.entryToken) ||
    !TOKEN.test(config.cookieToken) ||
    !Number.isFinite(config.expiresAt)
  )
    throw new Error("Invalid preview configuration.");
  let activeUploads = 0;
  const server = http.createServer(async (request, response) => {
    const finish = (status, message = "Not found.") => {
      response.writeHead(status, {
        ...securityHeaders,
        "content-type": "text/plain; charset=utf-8",
      });
      response.end(message);
    };
    try {
      const origin =
        typeof config.publicOrigin === "function"
          ? await config.publicOrigin()
          : config.publicOrigin;
      if (
        !origin ||
        new URL(origin).protocol !== "https:" ||
        request.headers.host !== new URL(origin).host ||
        Date.now() >= config.expiresAt
      )
        return finish(404);
      if (!request.url?.startsWith("/") || request.url.startsWith("//"))
        return finish(404);
      const url = new URL(request.url, origin);
      const entry = url.pathname.match(/^\/preview\/([A-Za-z0-9_-]{43})$/);
      if (
        request.method === "GET" &&
        entry &&
        equalToken(entry[1], config.entryToken)
      ) {
        const maxAge = Math.floor((config.expiresAt - Date.now()) / 1000);
        response.writeHead(303, {
          ...securityHeaders,
          location: "/portal",
          "set-cookie": `${ACCESS_COOKIE}=${config.cookieToken}; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=${maxAge}`,
        });
        return response.end();
      }
      const jar = cookies(request.headers.cookie);
      if (
        !equalToken(jar[ACCESS_COOKIE], config.cookieToken) ||
        !allowed(request.method, url.pathname)
      )
        return finish(404);
      if (request.headers["sec-fetch-site"] === "cross-site")
        return finish(403, "Request refused.");
      // Validate the public browser origin before adapting it to the local API.
      if (request.method === "POST" && request.headers.origin !== origin)
        return finish(403, "Request refused.");

      const headers = { "accept-encoding": "identity" };
      for (const name of [
        "accept",
        "accept-language",
        "content-type",
        "x-file-name",
        "user-agent",
      ])
        if (request.headers[name]) headers[name] = request.headers[name];
      if (TOKEN.test(jar[PORTAL_COOKIE] || ""))
        headers.cookie = `${PORTAL_COOKIE}=${jar[PORTAL_COOKIE]}`;
      let body;
      if (request.method === "POST") {
        const limit =
          url.pathname === "/api/portal/documents"
            ? 20 * 1024 * 1024
            : 300 * 1024;
        if (Number(request.headers["content-length"] || 0) > limit)
          return finish(413, "File is too large.");
        if (url.pathname === "/api/portal/documents") {
          if (activeUploads >= 2)
            return finish(503, "Uploads are busy. Retry shortly.");
          activeUploads++;
          response.once("close", () => {
            activeUploads--;
          });
        }
        const chunks = [];
        let size = 0;
        for await (const chunk of request) {
          size += chunk.length;
          if (size > limit) return finish(413, "File is too large.");
          chunks.push(chunk);
        }
        body = Buffer.concat(chunks);
        headers["content-length"] = body.length;
        headers.origin = upstream.origin;
        headers["sec-fetch-site"] = "same-origin";
      }
      const target = url.pathname.startsWith("/api/portal/")
        ? upstream
        : uiUpstream;
      const proxy = http.request(
        new URL(url.pathname + url.search, target),
        {
          method: request.method,
          headers,
          timeout: 60000,
        },
        (result) => {
          const output = { ...securityHeaders };
          for (const name of [
            "content-type",
            "content-disposition",
            "content-security-policy",
            "permissions-policy",
            "retry-after",
          ])
            if (result.headers[name]) output[name] = result.headers[name];
          const portalCookies = (result.headers["set-cookie"] || [])
            .filter((cookie) => cookie.startsWith(`${PORTAL_COOKIE}=`))
            .map((cookie) =>
              /;\s*Secure(?:;|$)/i.test(cookie) ? cookie : `${cookie}; Secure`,
            );
          if (portalCookies.length) output["set-cookie"] = portalCookies;
          response.writeHead(result.statusCode || 502, output);
          result.on("error", () => response.destroy());
          result.pipe(response);
        },
      );
      proxy.on("timeout", () => proxy.destroy(new Error("Upstream timeout")));
      proxy.on("error", () =>
        response.headersSent
          ? response.destroy()
          : finish(502, "The preview is reconnecting. Please try again."),
      );
      response.on("close", () => proxy.destroy());
      proxy.end(body);
    } catch {
      if (!response.headersSent) finish(503, "The preview is unavailable.");
      else response.destroy();
    }
  });
  // A full-size photo can take minutes to arrive on a mobile uplink.
  // Allow an active transfer to finish, and close a connection that stops moving.
  // The loopback upstream's 60-second deadline still applies after the upload.
  server.requestTimeout = 5 * 60_000;
  server.setTimeout(75_000);
  server.headersTimeout = 15000;
  server.on("upgrade", (_request, socket) => socket.destroy());
  return server;
}

if (
  process.argv[1] &&
  import.meta.url === pathToFileURL(process.argv[1]).href
) {
  const file = process.argv[2];
  if (!file)
    throw new Error("Pass the path to a private preview configuration file.");
  const config = JSON.parse(await readFile(file, "utf8"));
  // The externally assigned origin can be saved after the gateway starts.
  const server = createPortalPreviewGateway({
    ...config,
    publicOrigin: async () =>
      JSON.parse(await readFile(file, "utf8")).publicOrigin,
  });
  server.listen(config.port || 4640, "127.0.0.1", () => {
    console.log(
      `Client preview gateway listening on 127.0.0.1:${server.address().port}`,
    );
  });
  for (const signal of ["SIGINT", "SIGTERM"])
    process.on(signal, () => server.close());
}
