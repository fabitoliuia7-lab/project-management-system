import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import { dirname, extname, join, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { exportToMspdiXml } from "./src/engine/scheduler.mjs";
import { ProjectStore } from "./src/engine/store.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));
const PUBLIC_ROOT = resolve(__dirname, "public");
const PORT = Number(process.env.PORT) || 3456;
const store = new ProjectStore(join(__dirname, "project.sqlite"));

const MIME_TYPES = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
};

async function readJsonBody(req) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

const server = createServer(async (req, res) => {
  try {
    const url = new URL(req.url, `http://localhost:${PORT}`);

    if (url.pathname === "/api/project" && req.method === "GET") {
      return sendJson(res, 200, {
        ...store.getResponseState(),
        savedProjects: store.listSavedProjects(),
      });
    }

    if (url.pathname === "/api/project" && req.method === "PATCH") {
      const body = await readJsonBody(req);
      const next = store.updateProjectInfo(body);
      return sendJson(res, 200, { ...next, savedProjects: store.listSavedProjects() });
    }

    if (url.pathname === "/api/tasks/recurring" && req.method === "POST") {
      const body = await readJsonBody(req);
      const next = store.addRecurringTask(body);
      return sendJson(res, 200, next);
    }

    if (url.pathname === "/api/undo" && req.method === "POST") {
      const next = store.undo();
      return sendJson(res, 200, { ...next, savedProjects: store.listSavedProjects() });
    }

    if (url.pathname === "/api/redo" && req.method === "POST") {
      const next = store.redo();
      return sendJson(res, 200, { ...next, savedProjects: store.listSavedProjects() });
    }

    if (url.pathname === "/api/columns" && req.method === "POST") {
      const body = await readJsonBody(req);
      const next = store.addColumn(body);
      return sendJson(res, 200, next);
    }

    if (url.pathname.startsWith("/api/columns/") && req.method === "DELETE") {
      const colId = decodeURIComponent(url.pathname.split("/").pop());
      const next = store.removeColumn(colId);
      return sendJson(res, 200, next);
    }

    if (url.pathname === "/api/projects" && req.method === "GET") {
      return sendJson(res, 200, store.listSavedProjects());
    }

    if (url.pathname === "/api/projects/new" && req.method === "POST") {
      const body = await readJsonBody(req);
      const next = store.createNewProject(body);
      return sendJson(res, 200, { ...next, savedProjects: store.listSavedProjects() });
    }

    if (url.pathname === "/api/projects/load" && req.method === "POST") {
      const body = await readJsonBody(req);
      const next = store.loadSavedProject(body.projUid);
      return sendJson(res, 200, { ...next, savedProjects: store.listSavedProjects() });
    }

    if (url.pathname === "/api/projects/import" && req.method === "POST") {
      const body = await readJsonBody(req);
      const next = store.importProjectContent(body);
      return sendJson(res, 200, { ...next, savedProjects: store.listSavedProjects() });
    }

    if (url.pathname === "/api/tasks" && req.method === "POST") {
      const body = await readJsonBody(req);
      const next = store.addTask(body);
      return sendJson(res, 200, next);
    }

    if (url.pathname.startsWith("/api/tasks/") && req.method === "POST" && url.pathname.endsWith("/move")) {
      const parts = url.pathname.split("/");
      const uid = Number(parts[parts.length - 2]);
      const body = await readJsonBody(req);
      const next = store.moveTask(uid, body.direction || "up");
      return sendJson(res, 200, next);
    }

    if (url.pathname.startsWith("/api/tasks/") && req.method === "PATCH") {
      const uid = Number(url.pathname.split("/").pop());
      const body = await readJsonBody(req);
      const next = store.updateTask(uid, body);
      return sendJson(res, 200, next);
    }

    if (url.pathname.startsWith("/api/tasks/") && req.method === "DELETE") {
      const uid = Number(url.pathname.split("/").pop());
      const next = store.deleteTask(uid);
      return sendJson(res, 200, next);
    }

    if (url.pathname === "/api/resources" && req.method === "POST") {
      const body = await readJsonBody(req);
      const next = store.addResource(body);
      return sendJson(res, 200, next);
    }

    if (url.pathname.startsWith("/api/resources/") && req.method === "PATCH") {
      const uid = Number(url.pathname.split("/").pop());
      const body = await readJsonBody(req);
      const next = store.updateResource(uid, body);
      return sendJson(res, 200, next);
    }

    if (url.pathname.startsWith("/api/assignments/") && req.method === "PATCH") {
      const uid = Number(url.pathname.split("/").pop());
      const body = await readJsonBody(req);
      const next = store.updateAssignment(uid, body);
      return sendJson(res, 200, next);
    }

    if (url.pathname === "/api/links" && req.method === "POST") {
      const body = await readJsonBody(req);
      const next = store.addOrRemoveLink(body);
      return sendJson(res, 200, next);
    }

    if (url.pathname === "/api/baseline" && req.method === "POST") {
      const body = await readJsonBody(req);
      let next;
      if (body.selectOnly) {
        next = store.setActiveBaseline(Number(body.index ?? 0));
      } else if (body.clear) {
        next = store.clearBaseline(Number(body.index ?? 0));
      } else {
        next = store.setBaseline(Number(body.index ?? 0));
      }
      return sendJson(res, 200, next);
    }

    if (url.pathname === "/api/calendar" && req.method === "PATCH") {
      const body = await readJsonBody(req);
      const next = store.updateCalendar(body);
      return sendJson(res, 200, next);
    }

    if (url.pathname === "/api/level" && req.method === "POST") {
      const body = await readJsonBody(req);
      const next = store.levelAllResources(body);
      return sendJson(res, 200, next);
    }

    if (url.pathname === "/api/level/clear" && req.method === "POST") {
      const next = store.clearLeveling();
      return sendJson(res, 200, next);
    }

    if (url.pathname === "/api/pert/apply" && req.method === "POST") {
      const body = await readJsonBody(req);
      const next = store.applyPertDurations(body);
      return sendJson(res, 200, next);
    }

    if (url.pathname === "/api/reset" && req.method === "POST") {
      const next = store.resetSeed();
      return sendJson(res, 200, { ...next, savedProjects: store.listSavedProjects() });
    }

    if (url.pathname === "/api/export/xml" && req.method === "GET") {
      const xml = exportToMspdiXml(store.state);
      res.writeHead(200, {
        "Content-Type": "application/xml; charset=utf-8",
        "Content-Disposition": 'attachment; filename="Project.xml"',
      });
      return res.end(xml);
    }

    if (url.pathname === "/api/export/json" && req.method === "GET") {
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": 'attachment; filename="Project.json"',
      });
      return res.end(JSON.stringify(store.state, null, 2));
    }

    if (url.pathname === "/api/export/csv" && req.method === "GET") {
      const rows = ["ID,WBS,Name,DurationDays,Start,Finish,Predecessors,PercentComplete,Resources,Cost"];
      for (const t of store.state.tasks) {
        const preds = store.state.links
          .filter((l) => l.succUid === t.uid)
          .map((l) => {
            const p = store.state.tasks.find((x) => x.uid === l.predUid);
            return p ? p.id : l.predUid;
          })
          .join(";");
        rows.push(
          `${t.id},"${t.wbs}","${(t.name || "").replaceAll('"', '""')}",${(t.durationMins || 0) / 480},${(t.startDate || "").slice(0, 10)},${(t.finishDate || "").slice(0, 10)},"${preds}",${t.percentComplete || 0},"${(t.resourceNames || "").replaceAll('"', '""')}",${t.cost || 0}`
        );
      }
      res.writeHead(200, {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": 'attachment; filename="Project.csv"',
      });
      return res.end(rows.join("\n"));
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
