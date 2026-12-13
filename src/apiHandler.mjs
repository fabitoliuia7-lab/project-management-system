import {
  buildClearSessionCookie,
  buildSessionCookie,
  extractAuthToken,
  hashPassword,
  signJwt,
  verifyJwt,
  verifyPassword,
} from "./auth.mjs";
import { exportToMspdiXml } from "./engine/scheduler.mjs";
import { ProjectStore } from "./engine/store.mjs";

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

export function sendJson(res, status, data, extraHeaders = {}) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    ...extraHeaders,
  });
  res.end(JSON.stringify(data));
}

async function resolveAuthenticatedUser(req, db) {
  const token = extractAuthToken(req);
  if (!token) return null;
  const secret = await db.getAuthSecret();
  const claims = verifyJwt(token, secret);
  if (!claims?.sub) return null;
  return db.getUserById(claims.sub);
}

async function createAndSaveSeedProject(db, userId) {
  const seedStore = new ProjectStore(":memory:", { skipSqlite: true });
  seedStore.state.project.projUid = `proj-seed-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
  const projUid = seedStore.state.project.projUid;
  await db.saveProjectForUser(userId, {
    projUid,
    name: seedStore.state.project.name,
    state: seedStore.state,
    history: seedStore.exportHistory(),
  });
  return { projUid, store: seedStore };
}

async function loadUserStore(req, db, user, searchParams) {
  const requestedProjUid =
    req.headers?.["x-project-uid"] ||
    req.headers?.["X-Project-Uid"] ||
    searchParams?.get("projUid") ||
    null;

  if (requestedProjUid) {
    const rec = await db.getProjectForUser(user.userId, String(requestedProjUid));
    if (rec) {
      return ProjectStore.fromSerialized(rec.state, rec.history);
    }
  }

  if (user.activeProjUid) {
    const rec = await db.getProjectForUser(user.userId, user.activeProjUid);
    if (rec) {
      return ProjectStore.fromSerialized(rec.state, rec.history);
    }
  }

  const projects = await db.listProjectsForUser(user.userId);
  if (projects.length > 0) {
    const rec = await db.getProjectForUser(user.userId, projects[0].projUid);
    if (rec) {
      await db.setUserActiveProject(user.userId, rec.projUid);
      return ProjectStore.fromSerialized(rec.state, rec.history);
    }
  }

  const { store } = await createAndSaveSeedProject(db, user.userId);
  return store;
}

async function persistStoreAndBuildPayload(db, user, store, responseState) {
  await db.saveProjectForUser(user.userId, {
    projUid: store.state.project.projUid,
    name: store.state.project.name,
    state: store.state,
    history: store.exportHistory(),
  });
  const savedProjects = await db.listProjectsForUser(user.userId);
  return {
    ...responseState,
    savedProjects,
    currentUser: {
      userId: user.userId,
      email: user.email,
      name: user.name,
    },
    storageMode: db.getStorageMode(),
  };
}

export function createApiHandler(db) {
  return async function handleApiRequest(req, res, pathname, searchParams = null) {
    if (!pathname.startsWith("/api/")) {
      return false;
    }

    await db.init();

    // ---- Public Authentication Endpoints ----
    if (pathname === "/api/auth/me" && req.method === "GET") {
      const user = await resolveAuthenticatedUser(req, db);
      if (!user) {
        sendJson(res, 200, {
          authenticated: false,
          user: null,
          storageMode: db.getStorageMode(),
        });
        return true;
      }
      sendJson(res, 200, {
        authenticated: true,
        user: {
          userId: user.userId,
          email: user.email,
          name: user.name,
          activeProjUid: user.activeProjUid,
        },
        storageMode: db.getStorageMode(),
      });
      return true;
    }

    if (pathname === "/api/auth/register" && req.method === "POST") {
      const body = await readJsonBody(req);
      const email = String(body.email || "").trim().toLowerCase();
      const name = String(body.name || "").trim();
      const password = String(body.password || "");

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        sendJson(res, 400, { error: "Please enter a valid email address." });
        return true;
      }
      if (password.length < 6) {
        sendJson(res, 400, { error: "Password must be at least 6 characters." });
        return true;
      }

      const existing = await db.getUserByEmail(email);
      if (existing) {
        sendJson(res, 409, { error: "An account with this email already exists." });
        return true;
      }

      const user = await db.createUser({
        email,
        name: name || email.split("@")[0],
        passwordHash: hashPassword(password),
      });
      const { projUid } = await createAndSaveSeedProject(db, user.userId);
      const secret = await db.getAuthSecret();
      const token = signJwt({ sub: user.userId, email: user.email, name: user.name }, secret);

      sendJson(
        res,
        201,
        {
          authenticated: true,
          user: { ...user, activeProjUid: projUid },
          token,
          storageMode: db.getStorageMode(),
        },
        { "Set-Cookie": buildSessionCookie(token, req) }
      );
      return true;
    }

    if (pathname === "/api/auth/login" && req.method === "POST") {
      const body = await readJsonBody(req);
      const email = String(body.email || "").trim().toLowerCase();
      const password = String(body.password || "");
      const user = await db.getUserByEmail(email);

      if (!user || !verifyPassword(password, user.passwordHash)) {
        sendJson(res, 401, { error: "Invalid email or password." });
        return true;
      }

      const secret = await db.getAuthSecret();
      const token = signJwt({ sub: user.userId, email: user.email, name: user.name }, secret);

      sendJson(
        res,
        200,
        {
          authenticated: true,
          user: {
            userId: user.userId,
            email: user.email,
            name: user.name,
            activeProjUid: user.activeProjUid,
          },
          token,
          storageMode: db.getStorageMode(),
        },
        { "Set-Cookie": buildSessionCookie(token, req) }
      );
      return true;
    }

    if (pathname === "/api/auth/logout" && req.method === "POST") {
      sendJson(
        res,
        200,
        { ok: true },
        { "Set-Cookie": buildClearSessionCookie(req) }
      );
      return true;
    }

    // ---- Protected Project & Scheduling Endpoints ----
    const user = await resolveAuthenticatedUser(req, db);
    if (!user) {
      sendJson(res, 401, { error: "Authentication required" });
      return true;
    }

    if (pathname === "/api/projects" && req.method === "GET") {
      const projects = await db.listProjectsForUser(user.userId);
      sendJson(res, 200, projects);
      return true;
    }

    if (pathname === "/api/projects/load" && req.method === "POST") {
      const body = await readJsonBody(req);
      const record = await db.getProjectForUser(user.userId, String(body.projUid || ""));
      if (!record) {
        sendJson(res, 404, { error: `Project ${body.projUid} not found` });
        return true;
      }
      await db.setUserActiveProject(user.userId, record.projUid);
      const store = ProjectStore.fromSerialized(record.state, record.history);
      const savedProjects = await db.listProjectsForUser(user.userId);
      sendJson(res, 200, {
        ...store.getResponseState(),
        savedProjects,
        currentUser: { userId: user.userId, email: user.email, name: user.name },
        storageMode: db.getStorageMode(),
      });
      return true;
    }

    const store = await loadUserStore(req, db, user, searchParams);

    if (pathname === "/api/project" && req.method === "GET") {
      const savedProjects = await db.listProjectsForUser(user.userId);
      sendJson(res, 200, {
        ...store.getResponseState(),
        savedProjects,
        currentUser: { userId: user.userId, email: user.email, name: user.name },
        storageMode: db.getStorageMode(),
      });
      return true;
    }

    if (pathname === "/api/project" && req.method === "PATCH") {
      const body = await readJsonBody(req);
      const next = store.updateProjectInfo(body);
      sendJson(res, 200, await persistStoreAndBuildPayload(db, user, store, next));
      return true;
    }

    if (pathname === "/api/tasks/recurring" && req.method === "POST") {
      const body = await readJsonBody(req);
      const next = store.addRecurringTask(body);
      sendJson(res, 200, await persistStoreAndBuildPayload(db, user, store, next));
      return true;
    }

    if (pathname === "/api/undo" && req.method === "POST") {
      const next = store.undo();
      sendJson(res, 200, await persistStoreAndBuildPayload(db, user, store, next));
      return true;
    }

    if (pathname === "/api/redo" && req.method === "POST") {
      const next = store.redo();
      sendJson(res, 200, await persistStoreAndBuildPayload(db, user, store, next));
      return true;
    }

    if (pathname === "/api/columns" && req.method === "POST") {
      const body = await readJsonBody(req);
      const next = store.addColumn(body);
      sendJson(res, 200, await persistStoreAndBuildPayload(db, user, store, next));
      return true;
    }

    if (pathname.startsWith("/api/columns/") && req.method === "DELETE") {
      const colId = decodeURIComponent(pathname.split("/").pop());
      const next = store.removeColumn(colId);
      sendJson(res, 200, await persistStoreAndBuildPayload(db, user, store, next));
      return true;
    }

    if (pathname === "/api/projects/new" && req.method === "POST") {
      const body = await readJsonBody(req);
      const next = store.createNewProject(body);
      sendJson(res, 200, await persistStoreAndBuildPayload(db, user, store, next));
      return true;
    }

    if (pathname === "/api/projects/import" && req.method === "POST") {
      const body = await readJsonBody(req);
      const next = store.importProjectContent(body);
      sendJson(res, 200, await persistStoreAndBuildPayload(db, user, store, next));
      return true;
    }

    if (pathname === "/api/tasks" && req.method === "POST") {
      const body = await readJsonBody(req);
      const next = store.addTask(body);
      sendJson(res, 200, await persistStoreAndBuildPayload(db, user, store, next));
      return true;
    }

    if (pathname.startsWith("/api/tasks/") && req.method === "POST" && pathname.endsWith("/move")) {
      const parts = pathname.split("/");
      const uid = Number(parts[parts.length - 2]);
      const body = await readJsonBody(req);
      const next = store.moveTask(uid, body.direction || "up");
      sendJson(res, 200, await persistStoreAndBuildPayload(db, user, store, next));
      return true;
    }

    if (pathname.startsWith("/api/tasks/") && req.method === "PATCH") {
      const uid = Number(pathname.split("/").pop());
      const body = await readJsonBody(req);
      const next = store.updateTask(uid, body);
      sendJson(res, 200, await persistStoreAndBuildPayload(db, user, store, next));
      return true;
    }

    if (pathname.startsWith("/api/tasks/") && req.method === "DELETE") {
      const uid = Number(pathname.split("/").pop());
      const next = store.deleteTask(uid);
      sendJson(res, 200, await persistStoreAndBuildPayload(db, user, store, next));
      return true;
    }

    if (pathname === "/api/resources" && req.method === "POST") {
      const body = await readJsonBody(req);
      const next = store.addResource(body);
      sendJson(res, 200, await persistStoreAndBuildPayload(db, user, store, next));
      return true;
    }

    if (pathname.startsWith("/api/resources/") && req.method === "PATCH") {
      const uid = Number(pathname.split("/").pop());
      const body = await readJsonBody(req);
      const next = store.updateResource(uid, body);
      sendJson(res, 200, await persistStoreAndBuildPayload(db, user, store, next));
      return true;
    }

    if (pathname.startsWith("/api/assignments/") && req.method === "PATCH") {
      const uid = Number(pathname.split("/").pop());
      const body = await readJsonBody(req);
      const next = store.updateAssignment(uid, body);
      sendJson(res, 200, await persistStoreAndBuildPayload(db, user, store, next));
      return true;
    }

    if (pathname === "/api/links" && req.method === "POST") {
      const body = await readJsonBody(req);
      const next = store.addOrRemoveLink(body);
      sendJson(res, 200, await persistStoreAndBuildPayload(db, user, store, next));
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
      sendJson(res, 200, await persistStoreAndBuildPayload(db, user, store, next));
      return true;
    }

    if (pathname === "/api/calendar" && req.method === "PATCH") {
      const body = await readJsonBody(req);
      const next = store.updateCalendar(body);
      sendJson(res, 200, await persistStoreAndBuildPayload(db, user, store, next));
      return true;
    }

    if (pathname === "/api/level" && req.method === "POST") {
      const body = await readJsonBody(req);
      const next = store.levelAllResources(body);
      sendJson(res, 200, await persistStoreAndBuildPayload(db, user, store, next));
      return true;
    }

    if (pathname === "/api/level/clear" && req.method === "POST") {
      const next = store.clearLeveling();
      sendJson(res, 200, await persistStoreAndBuildPayload(db, user, store, next));
      return true;
    }

    if (pathname === "/api/pert/apply" && req.method === "POST") {
      const body = await readJsonBody(req);
      const next = store.applyPertDurations(body);
      sendJson(res, 200, await persistStoreAndBuildPayload(db, user, store, next));
      return true;
    }

    if (pathname === "/api/reset" && req.method === "POST") {
      const next = store.resetSeed();
      sendJson(res, 200, await persistStoreAndBuildPayload(db, user, store, next));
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
