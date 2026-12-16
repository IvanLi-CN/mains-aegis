import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer } from "node:http";
import { extname, join, normalize } from "node:path";
import { fileURLToPath } from "node:url";

// Serves the demo build at its deployment root with history fallback, so
// shared deep links survive a reload without a deployment-side rewrite rule.
const root = fileURLToPath(new URL("../dist-demo/", import.meta.url));
const port = Number(process.env.DEMO_PREVIEW_PORT ?? 4174);

// The demo build writes asset URLs under DEMO_BASE, so this server must treat
// that prefix as its root; the default build has base "/".
const base = normalizeBasePath(process.env.DEMO_BASE);

const contentTypes = new Map([
  [".html", "text/html; charset=utf-8"],
  [".js", "text/javascript; charset=utf-8"],
  [".css", "text/css; charset=utf-8"],
  [".json", "application/json; charset=utf-8"],
  [".svg", "image/svg+xml"],
  [".png", "image/png"],
  [".webp", "image/webp"],
  [".woff2", "font/woff2"],
  [".webmanifest", "application/manifest+json"],
]);

function normalizeBasePath(raw) {
  const trimmed = (raw ?? "/").trim();
  if (trimmed === "" || trimmed === "/") return "/";
  const withLeading = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
  return withLeading.endsWith("/") ? withLeading : `${withLeading}/`;
}

// Null means the request fell outside the configured base.
function stripBase(pathname) {
  if (base === "/") return pathname;
  return pathname.startsWith(base) ? `/${pathname.slice(base.length)}` : null;
}

async function existingFile(pathname) {
  let relative;
  try {
    relative = decodeURIComponent(pathname);
  } catch {
    // A malformed escape is a bad request, not a reason to kill the process.
    return null;
  }
  const candidate = join(root, normalize(relative.endsWith("/") ? `${relative}index.html` : relative));
  if (!candidate.startsWith(root)) return null;
  try {
    const info = await stat(candidate);
    if (info.isFile()) return candidate;
    if (info.isDirectory()) {
      const index = join(candidate, "index.html");
      return (await stat(index)).isFile() ? index : null;
    }
  } catch {
    return null;
  }
  return null;
}

// App routes carry no file extension; a missing asset must stay a 404 instead
// of being answered with the app shell.
function isAppRoute(pathname) {
  return extname(pathname) === "";
}

const server = createServer(async (request, response) => {
  const { pathname, search } = new URL(request.url ?? "/", "http://127.0.0.1");
  // The bare base without its trailing slash would fall outside the prefix and
  // 404, so send it to the canonical form before anything else looks at it.
  if (base !== "/" && pathname === base.slice(0, -1)) {
    response.writeHead(301, { location: `${base}${search}` });
    response.end();
    return;
  }
  const relative = stripBase(pathname);
  if (relative === null) {
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    response.end("not found");
    return;
  }
  const file =
    (await existingFile(relative)) ?? (isAppRoute(relative) ? join(root, "index.html") : null);
  if (!file) {
    response.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
    response.end("not found");
    return;
  }
  response.writeHead(200, {
    "content-type": contentTypes.get(extname(file)) ?? "application/octet-stream",
    "cache-control": "no-store",
  });
  if (request.method === "HEAD") {
    response.end();
    return;
  }
  const stream = createReadStream(file);
  // The file can vanish between stat and open; a broken pipe is not a reason
  // to take the preview server down.
  stream.on("error", () => response.destroy());
  stream.pipe(response);
});

server.listen(port, "127.0.0.1", () => {
  process.stdout.write(`demo preview listening on http://127.0.0.1:${port}/\n`);
});
