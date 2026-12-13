import { randomBytes } from "node:crypto";
import {
  buildClearNamedCookie,
  buildClearSessionCookie,
  buildNamedCookie,
  buildSessionCookie,
  extractAuthToken,
  generateSixDigitCode,
  hashPassword,
  OAUTH_STATE_COOKIE_NAME,
  parseCookies,
  sha256Hex,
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

function sendRedirect(res, location, setCookies = []) {
  const headers = { Location: location };
  if (setCookies.length === 1) headers["Set-Cookie"] = setCookies[0];
  else if (setCookies.length > 1) headers["Set-Cookie"] = setCookies;
  res.writeHead(302, headers);
  res.end();
}

function getRequestBaseUrl(req) {
  const proto =
    req?.headers?.["x-forwarded-proto"] ||
    req?.headers?.["X-Forwarded-Proto"] ||
    (process.env.VERCEL ? "https" : "http");
  const host = req?.headers?.["x-forwarded-host"] || req?.headers?.host || "localhost:3456";
  return `${proto}://${host}`;
}

async function sendResetEmailViaResend({ email, name, code, baseUrl }) {
  const apiKey = process.env.RESEND_API_KEY;
  if (!apiKey) return false;
  const from = process.env.RESET_FROM_EMAIL || "Project App <onboarding@resend.dev>";
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from,
      to: [email],
      subject: "Your Project App password reset code",
      text: `Hi ${name || "there"},\n\nUse this 6-digit code to reset your password (expires in 15 minutes): ${code}\n\nOpen ${baseUrl} and click "Forgot password?" -> "Reset Password".\n\nIf you did not request this, you can safely ignore this email.`,
    }),
  });
  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Email service error (${res.status}): ${errText || res.statusText}`);
  }
  return true;
}

async function resolveAuthenticatedUser(req, db) {
  const token = extractAuthToken(req);
  if (!token) return null;
  const secret = await db.getAuthSecret();
  const claims = verifyJwt(token, secret);
  if (!claims?.sub) return null;
  return db.getUserById(claims.sub);
}

async function createAndSaveEmptyProject(db, userId) {
  const emptyStore = ProjectStore.createEmptyWorkspace({ name: "My Project" });
  const projUid = emptyStore.state.project.projUid;
  await db.saveProjectForUser(userId, {
    projUid,
    name: emptyStore.state.project.name,
    state: emptyStore.state,
    history: emptyStore.exportHistory(),
  });
  return { projUid, store: emptyStore };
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

  const { store } = await createAndSaveEmptyProject(db, user.userId);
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

function cleanEnv(val) {
  return String(val || "").trim().replace(/^["']|["']$/g, "").trim();
}

export function createApiHandler(db, options = {}) {
  const getAuthCapabilities = () => ({
    googleEnabled: Boolean(cleanEnv(process.env.GOOGLE_CLIENT_ID) && cleanEnv(process.env.GOOGLE_CLIENT_SECRET)),
    emailResetEnabled: Boolean(cleanEnv(process.env.RESEND_API_KEY)) || typeof options.sendResetEmail === "function",
  });

  return async function handleApiRequest(req, res, pathname, searchParams = null) {
    if (!pathname.startsWith("/api/")) {
      return false;
    }

    await db.init();

    // ---- Public Authentication Endpoints ----
    if (pathname === "/api/auth/me" && req.method === "GET") {
      const caps = getAuthCapabilities();
      const user = await resolveAuthenticatedUser(req, db);
      if (!user) {
        sendJson(res, 200, {
          authenticated: false,
          user: null,
          storageMode: db.getStorageMode(),
          ...caps,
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
        ...caps,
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
      const { projUid } = await createAndSaveEmptyProject(db, user.userId);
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
          ...getAuthCapabilities(),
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
          ...getAuthCapabilities(),
        },
        { "Set-Cookie": buildSessionCookie(token, req) }
      );
      return true;
    }

    if (pathname === "/api/auth/forgot-password" && req.method === "POST") {
      const body = await readJsonBody(req);
      const email = String(body.email || "").trim().toLowerCase();
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        sendJson(res, 400, { error: "Please enter a valid email address." });
        return true;
      }

      const mailer = options.sendResetEmail || (process.env.RESEND_API_KEY ? sendResetEmailViaResend : null);
      if (!mailer) {
        sendJson(res, 503, {
          error: "Password reset emails are not configured yet. Add RESEND_API_KEY in Vercel Environment Variables (or sign in with Google).",
          emailConfigured: false,
        });
        return true;
      }

      const user = await db.getUserByEmail(email);
      if (user) {
        const code = generateSixDigitCode();
        const expiresAtIso = new Date(Date.now() + 15 * 60 * 1000).toISOString();
        await db.createPasswordReset(user.userId, sha256Hex(code), expiresAtIso);
        await mailer({
          email: user.email,
          name: user.name,
          code,
          baseUrl: getRequestBaseUrl(req),
        });
      }

      sendJson(res, 200, {
        ok: true,
        emailSent: true,
        message: "If an account exists for that email, a 6-digit password reset code has been sent.",
      });
      return true;
    }

    if (pathname === "/api/auth/reset-password" && req.method === "POST") {
      const body = await readJsonBody(req);
      const email = String(body.email || "").trim().toLowerCase();
      const code = String(body.code || "").trim();
      const newPassword = String(body.newPassword || "");

      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        sendJson(res, 400, { error: "Please enter a valid email address." });
        return true;
      }
      if (!code) {
        sendJson(res, 400, { error: "Please enter the 6-digit reset code." });
        return true;
      }
      if (newPassword.length < 6) {
        sendJson(res, 400, { error: "New password must be at least 6 characters." });
        return true;
      }

      const user = await db.getUserByEmail(email);
      if (!user) {
        sendJson(res, 400, { error: "Invalid or expired reset code." });
        return true;
      }

      const valid = await db.consumePasswordReset(user.userId, sha256Hex(code));
      if (!valid) {
        sendJson(res, 400, { error: "Invalid or expired reset code." });
        return true;
      }

      await db.updateUserPassword(user.userId, hashPassword(newPassword));
      sendJson(res, 200, {
        ok: true,
        message: "Password updated successfully. You can now sign in with your new password.",
      });
      return true;
    }

    if (pathname === "/api/auth/google" && req.method === "GET") {
      const clientId = cleanEnv(process.env.GOOGLE_CLIENT_ID);
      const clientSecret = cleanEnv(process.env.GOOGLE_CLIENT_SECRET);
      if (!clientId || !clientSecret) {
        return sendRedirect(
          res,
          `/?authError=${encodeURIComponent("Google Sign-In is not configured yet. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in Vercel Environment Variables.")}`
        );
      }

      const redirectUri = cleanEnv(process.env.GOOGLE_REDIRECT_URI) || `${getRequestBaseUrl(req)}/api/auth/google/callback`;
      const secret = await db.getAuthSecret();
      const state = signJwt(
        { nonce: randomBytes(12).toString("hex"), redirectUri },
        secret,
        600
      );

      const authUrl = new URL("https://accounts.google.com/o/oauth2/v2/auth");
      authUrl.searchParams.set("client_id", clientId);
      authUrl.searchParams.set("redirect_uri", redirectUri);
      authUrl.searchParams.set("response_type", "code");
      authUrl.searchParams.set("scope", "openid email profile");
      authUrl.searchParams.set("state", state);
      authUrl.searchParams.set("prompt", "select_account");

      sendRedirect(res, authUrl.toString(), [
        buildNamedCookie(OAUTH_STATE_COOKIE_NAME, state, req, 600),
      ]);
      return true;
    }

    if (pathname === "/api/auth/google/callback" && req.method === "GET") {
      const clearState = buildClearNamedCookie(OAUTH_STATE_COOKIE_NAME, req);
      const oauthErr = searchParams?.get("error");
      if (oauthErr) {
        return sendRedirect(res, `/?authError=${encodeURIComponent(`Google Sign-In cancelled (${oauthErr}).`)}`, [clearState]);
      }

      const code = searchParams?.get("code");
      const state = searchParams?.get("state");
      const cookies = parseCookies(req.headers?.cookie || req.headers?.Cookie);
      const cookieState = cookies[OAUTH_STATE_COOKIE_NAME];
      const secret = await db.getAuthSecret();
      const stateClaims = state ? verifyJwt(state, secret) : null;

      if (!code || !state || !cookieState || state !== cookieState || !stateClaims?.redirectUri) {
        return sendRedirect(res, `/?authError=${encodeURIComponent("Invalid or expired Google OAuth session state.")}`, [clearState]);
      }

      const clientId = cleanEnv(process.env.GOOGLE_CLIENT_ID);
      const clientSecret = cleanEnv(process.env.GOOGLE_CLIENT_SECRET);
      if (!clientId || !clientSecret) {
        return sendRedirect(res, `/?authError=${encodeURIComponent("Google OAuth environment variables are missing.")}`, [clearState]);
      }

      const exchangeProfile =
        options.exchangeGoogleCode ||
        (async (oauthCode, redirectUri) => {
          const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
            method: "POST",
            headers: { "Content-Type": "application/x-www-form-urlencoded" },
            body: new URLSearchParams({
              code: oauthCode,
              client_id: clientId,
              client_secret: clientSecret,
              redirect_uri: redirectUri,
              grant_type: "authorization_code",
            }),
          });
          if (!tokenRes.ok) {
            let detail = "";
            try {
              const errJson = await tokenRes.json();
              detail = [errJson.error, errJson.error_description].filter(Boolean).join(": ");
            } catch {
              // ignore non-JSON body
            }
            throw new Error(`Google token exchange failed (${tokenRes.status})${detail ? `: ${detail}` : ""}`);
          }
          const tokenJson = await tokenRes.json();
          const userInfoRes = await fetch("https://openidconnect.googleapis.com/v1/userinfo", {
            headers: { Authorization: `Bearer ${tokenJson.access_token}` },
          });
          if (!userInfoRes.ok) {
            throw new Error(`Failed to read Google profile (${userInfoRes.status})`);
          }
          return userInfoRes.json();
        });

      try {
        const profile = await exchangeProfile(code, stateClaims.redirectUri);
        const email = String(profile?.email || "").trim().toLowerCase();
        if (!email || profile.email_verified === false) {
          return sendRedirect(res, `/?authError=${encodeURIComponent("Google account must have a verified email address.")}`, [clearState]);
        }

        let user = await db.getUserByEmail(email);
        if (!user) {
          user = await db.createUser({
            email,
            name: profile.name || email.split("@")[0],
            passwordHash: hashPassword(randomBytes(24).toString("hex")),
            googleId: String(profile.sub || ""),
          });
          await createAndSaveEmptyProject(db, user.userId);
        } else if (profile.sub) {
          await db.linkGoogleUser(user.userId, String(profile.sub), profile.name || "");
        }

        const sessionToken = signJwt({ sub: user.userId, email: user.email, name: user.name }, secret);
        sendRedirect(res, "/", [clearState, buildSessionCookie(sessionToken, req)]);
        return true;
      } catch (err) {
        return sendRedirect(res, `/?authError=${encodeURIComponent(err?.message || "Google Sign-In failed.")}`, [clearState]);
      }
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
