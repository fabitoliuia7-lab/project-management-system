import { exportToMspdiXml } from "./engine/scheduler.mjs";

export async function readJsonBody(req) {
  if (req.body !== undefined && req.body !== null) {
    if (typeof req.body === "string") return req.body ? JSON.parse(req.body) : {};
    if (Buffer.isBuffer(req.body)) {
      const raw = req.body.toString("utf8");
      return raw ? JSON.parse(raw) : {};
    }
    if (typeof req.body === "object") return req.body;
  }
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

export function sendJson(res, status, data) {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

export function createApiHandler(store) {
  return async function handleApiRequest(req, res, pathname) {
    if (pathname === "/api/project" && req.method === "GET") {
      sendJson(res, 200, {
        ...store.getResponseState(),
        savedProjects: store.listSavedProjects(),
      });
      return true;
    }

    if (pathname === "/api/project" && req.method === "PATCH") {
      const body = await readJsonBody(req);
      const next = store.updateProjectInfo(body);
      sendJson(res, 200, { ...next, savedProjects: store.listSavedProjects() });
      return true;
    }

    if (pathname === "/api/tasks/recurring" && req.method === "POST") {
      const body = await readJsonBody(req);
      const next = store.addRecurringTask(body);
      sendJson(res, 200, next);
      return true;
    }

    if (pathname === "/api/undo" && req.method === "POST") {
      const next = store.undo();
      sendJson(res, 200, { ...next, savedProjects: store.listSavedProjects() });
      return true;
    }

    if (pathname === "/api/redo" && req.method === "POST") {
      const next = store.redo();
      sendJson(res, 200, { ...next, savedProjects: store.listSavedProjects() });
      return true;
    }

    if (pathname === "/api/columns" && req.method === "POST") {
      const body = await readJsonBody(req);
      const next = store.addColumn(body);
      sendJson(res, 200, next);
      return true;
    }

    if (pathname.startsWith("/api/columns/") && req.method === "DELETE") {
      const colId = decodeURIComponent(pathname.split("/").pop());
      const next = store.removeColumn(colId);
      sendJson(res, 200, next);
      return true;
    }

    if (pathname === "/api/projects" && req.method === "GET") {
      sendJson(res, 200, store.listSavedProjects());
      return true;
    }

    if (pathname === "/api/projects/new" && req.method === "POST") {
      const body = await readJsonBody(req);
      const next = store.createNewProject(body);
      sendJson(res, 200, { ...next, savedProjects: store.listSavedProjects() });
      return true;
    }

    if (pathname === "/api/projects/load" && req.method === "POST") {
      const body = await readJsonBody(req);
      const next = store.loadSavedProject(body.projUid);
      sendJson(res, 200, { ...next, savedProjects: store.listSavedProjects() });
      return true;
    }

    if (pathname === "/api/projects/import" && req.method === "POST") {
      const body = await readJsonBody(req);
      const next = store.importProjectContent(body);
      sendJson(res, 200, { ...next, savedProjects: store.listSavedProjects() });
      return true;
    }

    if (pathname === "/api/tasks" && req.method === "POST") {
      const body = await readJsonBody(req);
      const next = store.addTask(body);
      sendJson(res, 200, next);
      return true;
    }

    if (pathname.startsWith("/api/tasks/") && req.method === "POST" && pathname.endsWith("/move")) {
      const parts = pathname.split("/");
      const uid = Number(parts[parts.length - 2]);
      const body = await readJsonBody(req);
      const next = store.moveTask(uid, body.direction || "up");
      sendJson(res, 200, next);
      return true;
    }

    if (pathname.startsWith("/api/tasks/") && req.method === "PATCH") {
      const uid = Number(pathname.split("/").pop());
      const body = await readJsonBody(req);
      const next = store.updateTask(uid, body);
      sendJson(res, 200, next);
      return true;
    }

    if (pathname.startsWith("/api/tasks/") && req.method === "DELETE") {
      const uid = Number(pathname.split("/").pop());
      const next = store.deleteTask(uid);
      sendJson(res, 200, next);
      return true;
    }

    if (pathname === "/api/resources" && req.method === "POST") {
      const body = await readJsonBody(req);
      const next = store.addResource(body);
      sendJson(res, 200, next);
      return true;
    }

    if (pathname.startsWith("/api/resources/") && req.method === "PATCH") {
      const uid = Number(pathname.split("/").pop());
      const body = await readJsonBody(req);
      const next = store.updateResource(uid, body);
      sendJson(res, 200, next);
      return true;
    }

    if (pathname.startsWith("/api/assignments/") && req.method === "PATCH") {
      const uid = Number(pathname.split("/").pop());
      const body = await readJsonBody(req);
      const next = store.updateAssignment(uid, body);
      sendJson(res, 200, next);
      return true;
    }

    if (pathname === "/api/links" && req.method === "POST") {
      const body = await readJsonBody(req);
      const next = store.addOrRemoveLink(body);
      sendJson(res, 200, next);
      return true;
    }

    if (pathname === "/api/baseline" && req.method === "POST") {
      const body = await readJsonBody(req);
      let next;
      if (body.selectOnly) {
        next = store.setActiveBaseline(Number(body.index ?? 0));
      } else if (body.clear) {
        next = store.clearBaseline(Number(body.index ?? 0));
      } else {
        next = store.setBaseline(Number(body.index ?? 0));
      }
      sendJson(res, 200, next);
      return true;
    }

    if (pathname === "/api/calendar" && req.method === "PATCH") {
      const body = await readJsonBody(req);
      const next = store.updateCalendar(body);
      sendJson(res, 200, next);
      return true;
    }

    if (pathname === "/api/level" && req.method === "POST") {
      const body = await readJsonBody(req);
      const next = store.levelAllResources(body);
      sendJson(res, 200, next);
      return true;
    }

    if (pathname === "/api/level/clear" && req.method === "POST") {
      const next = store.clearLeveling();
      sendJson(res, 200, next);
      return true;
    }

    if (pathname === "/api/pert/apply" && req.method === "POST") {
      const body = await readJsonBody(req);
      const next = store.applyPertDurations(body);
      sendJson(res, 200, next);
      return true;
    }

    if (pathname === "/api/reset" && req.method === "POST") {
      const next = store.resetSeed();
      sendJson(res, 200, { ...next, savedProjects: store.listSavedProjects() });
      return true;
    }

    if (pathname === "/api/export/xml" && req.method === "GET") {
      const xml = exportToMspdiXml(store.state);
      res.writeHead(200, {
        "Content-Type": "application/xml; charset=utf-8",
        "Content-Disposition": 'attachment; filename="Project.xml"',
      });
      res.end(xml);
      return true;
    }

    if (pathname === "/api/export/json" && req.method === "GET") {
      res.writeHead(200, {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": 'attachment; filename="Project.json"',
      });
      res.end(JSON.stringify(store.state, null, 2));
      return true;
    }

    if (pathname === "/api/export/csv" && req.method === "GET") {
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
      res.end(rows.join("\n"));
      return true;
    }

    return false;
  };
}
