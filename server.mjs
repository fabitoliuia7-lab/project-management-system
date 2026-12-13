import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { ProjectStore } from "./src/engine/store.mjs";
import { createApiHandler, sendJson } from "./src/apiHandler.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_ROOT = resolve(__dirname, "public");
const PORT = Number(process.env.PORT) || 3456;
const store = new ProjectStore(join(__dirname, "project.sqlite"));
const handleApiRequest = createApiHandler(store);

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
};

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://localhost:${PORT}`);

    if (await handleApiRequest(req, res, url.pathname)) {
      return;
    }

    if (url.pathname.startsWith("/api/")) {
      return sendJson(res, 404, { error: "API route not found" });
    }

    const relPath = url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname).replace(/^[/\\]+/, "");
    const filePath = resolve(PUBLIC_ROOT, relPath);
    if (filePath !== PUBLIC_ROOT && !filePath.startsWith(PUBLIC_ROOT + sep)) {
      return sendJson(res, 403, { error: "Forbidden" });
    }
    const ext = extname(filePath);
    try {
      const content = await readFile(filePath);
      res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
      return res.end(content);
    } catch (fileErr) {
      if (fileErr?.code === "ENOENT") {
        return sendJson(res, 404, { error: "Not Found" });
      }
      throw fileErr;
    }
  } catch (err) {
    sendJson(res, 500, { error: err.message });
  }
});

server.listen(PORT, () => {
  console.log(`MS Project Clone server running at http://localhost:${PORT}`);
});
