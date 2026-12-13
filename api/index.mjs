import { join } from "node:path";
import { ProjectStore } from "../src/engine/store.mjs";
import { createApiHandler, sendJson } from "../src/apiHandler.mjs";

const dbPath = process.env.VERCEL ? "/tmp/project.sqlite" : join(process.cwd(), "project.sqlite");
const store = new ProjectStore(dbPath);
const handleApiRequest = createApiHandler(store);

export default async function handler(req, res) {
  try {
    const baseUrl = `http://${req.headers?.host || "localhost"}`;
    const parsed = new URL(req.url || "/api/project", baseUrl);
    const pathname = parsed.searchParams.get("__apiPath") || parsed.pathname;
    const handled = await handleApiRequest(req, res, pathname);
    if (!handled) {
      return sendJson(res, 404, { error: "API route not found" });
    }
  } catch (err) {
    return sendJson(res, 500, { error: err?.message || "Internal Server Error" });
  }
}
