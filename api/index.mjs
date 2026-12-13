import { join } from "node:path";
import { createApiHandler, sendJson } from "../src/apiHandler.mjs";
import { ProjectDatabase } from "../src/db/database.mjs";

const postgresUrl = process.env.DATABASE_URL || process.env.POSTGRES_URL || process.env.NEON_DATABASE_URL || null;
const sqlitePath = process.env.VERCEL ? "/tmp/project.sqlite" : join(process.cwd(), "project.sqlite");

const db = new ProjectDatabase({ postgresUrl, sqlitePath });
const handleApiRequest = createApiHandler(db);

export default async function handler(req, res) {
  try {
    const baseUrl = `http://${req.headers?.host || "localhost"}`;
    const parsed = new URL(req.url || "/api/project", baseUrl);
    const pathname = parsed.searchParams.get("__apiPath") || parsed.pathname;
    const handled = await handleApiRequest(req, res, pathname, parsed.searchParams);
    if (!handled) {
      return sendJson(res, 404, { error: "API route not found" });
    }
  } catch (err) {
    return sendJson(res, 500, { error: err?.message || "Internal Server Error" });
  }
}
