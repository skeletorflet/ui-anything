/**
 * Minimal static server for the fixture app. The gate needs a real URL;
 * `npm run dev` in the fixture starts this.
 */

import http from "node:http";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const port = Number(process.env.PORT ?? 4173);

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".svg": "image/svg+xml",
};

http
  .createServer((request, response) => {
    const url = new URL(request.url ?? "/", `http://localhost:${port}`);
    if (url.pathname === "/favicon.ico") {
      response.writeHead(204);
      response.end();
      return;
    }
    const file = url.pathname === "/" ? "index.html" : url.pathname.replace(/^\//, "");
    const full = path.join(here, file);
    if (!full.startsWith(here) || !fs.existsSync(full)) {
      response.writeHead(404, { "content-type": "text/plain" });
      response.end("not found");
      return;
    }
    response.writeHead(200, { "content-type": TYPES[path.extname(full)] ?? "application/octet-stream" });
    fs.createReadStream(full).pipe(response);
  })
  .listen(port, () => {
    process.stdout.write(`Local: http://localhost:${port}\n`);
  });
