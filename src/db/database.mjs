import { randomBytes, randomUUID } from "node:crypto";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

let DatabaseSync = null;
try {
  ({ DatabaseSync } = require("node:sqlite"));
} catch {
  DatabaseSync = null;
}

let PgPool = null;
try {
  ({ Pool: PgPool } = require("pg"));
} catch {
  PgPool = null;
}

export class ProjectDatabase {
  constructor({ postgresUrl = null, sqlitePath = ":memory:" } = {}) {
    this.postgresUrl = postgresUrl;
    this.sqlitePath = sqlitePath;
    this.pool = null;
    this.sqlite = null;
    this.mode = "memory";
    this.initPromise = null;

    // Pure memory fallback when neither Postgres nor node:sqlite is available
    this.memSettings = new Map();
    this.memUsers = new Map(); // userId -> user
    this.memUsersByEmail = new Map(); // email -> userId
    this.memProjects = new Map(); // `${userId}:${projUid}` -> row
  }

  async init() {
    if (this.initPromise) return this.initPromise;
    this.initPromise = this._doInit();
    return this.initPromise;
  }

  async _doInit() {
    if (this.postgresUrl && PgPool) {
      const isLocal =
        this.postgresUrl.includes("localhost") ||
        this.postgresUrl.includes("127.0.0.1") ||
        this.postgresUrl.includes("sslmode=disable");
      this.pool = new PgPool({
        connectionString: this.postgresUrl,
        max: 5,
        idleTimeoutMillis: 20000,
        connectionTimeoutMillis: 10000,
        ssl: isLocal ? false : { rejectUnauthorized: false },
      });
      await this.pool.query(`
        CREATE TABLE IF NOT EXISTS app_settings (
          setting_key TEXT PRIMARY KEY,
          setting_value TEXT NOT NULL
        );

        CREATE TABLE IF NOT EXISTS app_users (
          user_id TEXT PRIMARY KEY,
          email TEXT UNIQUE NOT NULL,
          name TEXT NOT NULL,
          password_hash TEXT NOT NULL,
          google_id TEXT,
          active_proj_uid TEXT,
          created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
        );

        ALTER TABLE app_users ADD COLUMN IF NOT EXISTS google_id TEXT;

        CREATE TABLE IF NOT EXISTS app_password_resets (
          reset_id TEXT PRIMARY KEY,
          user_id TEXT NOT NULL REFERENCES app_users(user_id) ON DELETE CASCADE,
          token_hash TEXT NOT NULL,
          expires_at TIMESTAMPTZ NOT NULL,
          used_at TIMESTAMPTZ
        );

        CREATE INDEX IF NOT EXISTS idx_app_password_resets_user
          ON app_password_resets (user_id, expires_at DESC);

        CREATE TABLE IF NOT EXISTS app_projects (
          proj_uid TEXT NOT NULL,
          user_id TEXT NOT NULL REFERENCES app_users(user_id) ON DELETE CASCADE,
          proj_name TEXT NOT NULL,
          state_json JSONB NOT NULL,
          history_json JSONB NOT NULL DEFAULT '{}'::jsonb,
          updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
          PRIMARY KEY (user_id, proj_uid)
        );

        CREATE INDEX IF NOT EXISTS idx_app_projects_user_updated
          ON app_projects (user_id, updated_at DESC);
      `);
      this.mode = "postgres";
      return;
    }

    if (DatabaseSync) {
      try {
        this.sqlite = new DatabaseSync(this.sqlitePath);
      } catch {
        try {
          this.sqlite = new DatabaseSync(":memory:");
        } catch {
          this.sqlite = null;
        }
      }
      if (this.sqlite) {
        this.sqlite.exec(`
          CREATE TABLE IF NOT EXISTS app_settings (
            setting_key TEXT PRIMARY KEY,
            setting_value TEXT NOT NULL
          );

          CREATE TABLE IF NOT EXISTS app_users (
            user_id TEXT PRIMARY KEY,
            email TEXT UNIQUE NOT NULL,
            name TEXT NOT NULL,
            password_hash TEXT NOT NULL,
            google_id TEXT,
            active_proj_uid TEXT,
            created_at TEXT NOT NULL
          );

          CREATE TABLE IF NOT EXISTS app_password_resets (
            reset_id TEXT PRIMARY KEY,
            user_id TEXT NOT NULL,
            token_hash TEXT NOT NULL,
            expires_at TEXT NOT NULL,
            used_at TEXT
          );

          CREATE TABLE IF NOT EXISTS app_projects (
            proj_uid TEXT NOT NULL,
            user_id TEXT NOT NULL,
            proj_name TEXT NOT NULL,
            state_json TEXT NOT NULL,
            history_json TEXT NOT NULL DEFAULT '{}',
            updated_at TEXT NOT NULL,
            PRIMARY KEY (user_id, proj_uid)
          );
        `);
        try {
          const cols = this.sqlite.prepare(`PRAGMA table_info(app_users)`).all();
          if (!cols.some((c) => c.name === "google_id")) {
            this.sqlite.exec(`ALTER TABLE app_users ADD COLUMN google_id TEXT`);
          }
        } catch {
          // ignore if column already exists
        }
        this.mode = "sqlite";
        return;
      }
    }

    this.mode = "memory";
  }

  async close() {
    if (this.pool) {
      await this.pool.end();
      this.pool = null;
    }
    if (this.sqlite) {
      try {
        this.sqlite.close();
      } catch {
        // ignore close errors
      }
      this.sqlite = null;
    }
  }

  getStorageMode() {
    return this.mode;
  }

  async getAuthSecret() {
    const envSecret = process.env.AUTH_SECRET || process.env.JWT_SECRET;
    if (envSecret && envSecret.trim().length >= 16) return envSecret.trim();

    await this.init();
    const generated = randomBytes(32).toString("hex");

    if (this.mode === "postgres") {
      await this.pool.query(
        `INSERT INTO app_settings (setting_key, setting_value)
         VALUES ('jwt_secret', $1)
         ON CONFLICT (setting_key) DO NOTHING`,
        [generated]
      );
      const { rows } = await this.pool.query(
        `SELECT setting_value FROM app_settings WHERE setting_key = 'jwt_secret'`
      );
      return rows[0]?.setting_value || generated;
    }

    if (this.mode === "sqlite") {
      this.sqlite
        .prepare(`INSERT OR IGNORE INTO app_settings (setting_key, setting_value) VALUES ('jwt_secret', ?)`)
        .run(generated);
      const row = this.sqlite
        .prepare(`SELECT setting_value FROM app_settings WHERE setting_key = 'jwt_secret'`)
        .get();
      return row?.setting_value || generated;
    }

    if (!this.memSettings.has("jwt_secret")) {
      this.memSettings.set("jwt_secret", generated);
    }
    return this.memSettings.get("jwt_secret");
  }

  async getUserByEmail(rawEmail) {
    await this.init();
    const email = String(rawEmail || "").trim().toLowerCase();
    if (!email) return null;

    if (this.mode === "postgres") {
      const { rows } = await this.pool.query(
        `SELECT user_id, email, name, password_hash, google_id, active_proj_uid FROM app_users WHERE email = $1`,
        [email]
      );
      const r = rows[0];
      return r
        ? {
            userId: r.user_id,
            email: r.email,
            name: r.name,
            passwordHash: r.password_hash,
            googleId: r.google_id || null,
            activeProjUid: r.active_proj_uid || null,
          }
        : null;
    }

    if (this.mode === "sqlite") {
      const r = this.sqlite
        .prepare(`SELECT user_id, email, name, password_hash, google_id, active_proj_uid FROM app_users WHERE email = ?`)
        .get(email);
      return r
        ? {
            userId: r.user_id,
            email: r.email,
            name: r.name,
            passwordHash: r.password_hash,
            googleId: r.google_id || null,
            activeProjUid: r.active_proj_uid || null,
          }
        : null;
    }

    const uid = this.memUsersByEmail.get(email);
    const u = uid ? this.memUsers.get(uid) : null;
    return u ? { ...u } : null;
  }

  async getUserById(userId) {
    await this.init();
    if (!userId) return null;

    if (this.mode === "postgres") {
      const { rows } = await this.pool.query(
        `SELECT user_id, email, name, google_id, active_proj_uid FROM app_users WHERE user_id = $1`,
        [userId]
      );
      const r = rows[0];
      return r
        ? {
            userId: r.user_id,
            email: r.email,
            name: r.name,
            googleId: r.google_id || null,
            activeProjUid: r.active_proj_uid || null,
          }
        : null;
    }

    if (this.mode === "sqlite") {
      const r = this.sqlite
        .prepare(`SELECT user_id, email, name, google_id, active_proj_uid FROM app_users WHERE user_id = ?`)
        .get(userId);
      return r
        ? {
            userId: r.user_id,
            email: r.email,
            name: r.name,
            googleId: r.google_id || null,
            activeProjUid: r.active_proj_uid || null,
          }
        : null;
    }

    const u = this.memUsers.get(userId);
    if (!u) return null;
    return {
      userId: u.userId,
      email: u.email,
      name: u.name,
      googleId: u.googleId || null,
      activeProjUid: u.activeProjUid || null,
    };
  }

  async createUser({ email: rawEmail, name: rawName, passwordHash, googleId = null }) {
    await this.init();
    const email = String(rawEmail || "").trim().toLowerCase();
    const name = String(rawName || "").trim() || email.split("@")[0] || "User";
    const userId = `usr_${randomUUID()}`;
    const createdAt = new Date().toISOString();

    if (this.mode === "postgres") {
      await this.pool.query(
        `INSERT INTO app_users (user_id, email, name, password_hash, google_id, active_proj_uid)
         VALUES ($1, $2, $3, $4, $5, NULL)`,
        [userId, email, name, passwordHash, googleId]
      );
      return { userId, email, name, googleId, activeProjUid: null };
    }

    if (this.mode === "sqlite") {
      this.sqlite
        .prepare(
          `INSERT INTO app_users (user_id, email, name, password_hash, google_id, active_proj_uid, created_at)
           VALUES (?, ?, ?, ?, ?, NULL, ?)`
        )
        .run(userId, email, name, passwordHash, googleId, createdAt);
      return { userId, email, name, googleId, activeProjUid: null };
    }

    if (this.memUsersByEmail.has(email)) {
      throw new Error("Email already exists");
    }
    const u = { userId, email, name, passwordHash, googleId, activeProjUid: null, createdAt };
    this.memUsers.set(userId, u);
    this.memUsersByEmail.set(email, userId);
    return { userId, email, name, googleId, activeProjUid: null };
  }

  async linkGoogleUser(userId, googleId, name = null) {
    await this.init();
    if (!userId || !googleId) return;
    if (this.mode === "postgres") {
      await this.pool.query(
        `UPDATE app_users SET google_id = COALESCE(google_id, $1), name = COALESCE(NULLIF($2, ''), name) WHERE user_id = $3`,
        [googleId, name || "", userId]
      );
      return;
    }
    if (this.mode === "sqlite") {
      this.sqlite
        .prepare(`UPDATE app_users SET google_id = COALESCE(google_id, ?) WHERE user_id = ?`)
        .run(googleId, userId);
      return;
    }
    const u = this.memUsers.get(userId);
    if (u && !u.googleId) u.googleId = googleId;
  }

  async updateUserPassword(userId, passwordHash) {
    await this.init();
    if (this.mode === "postgres") {
      await this.pool.query(`UPDATE app_users SET password_hash = $1 WHERE user_id = $2`, [passwordHash, userId]);
      return;
    }
    if (this.mode === "sqlite") {
      this.sqlite.prepare(`UPDATE app_users SET password_hash = ? WHERE user_id = ?`).run(passwordHash, userId);
      return;
    }
    const u = this.memUsers.get(userId);
    if (u) u.passwordHash = passwordHash;
  }

  async createPasswordReset(userId, tokenHash, expiresAtIso) {
    await this.init();
    const resetId = `rst_${randomUUID()}`;
    if (this.mode === "postgres") {
      await this.pool.query(`DELETE FROM app_password_resets WHERE user_id = $1 AND used_at IS NULL`, [userId]);
      await this.pool.query(
        `INSERT INTO app_password_resets (reset_id, user_id, token_hash, expires_at)
         VALUES ($1, $2, $3, $4::timestamptz)`,
        [resetId, userId, tokenHash, expiresAtIso]
      );
      return resetId;
    }
    if (this.mode === "sqlite") {
      this.sqlite.prepare(`DELETE FROM app_password_resets WHERE user_id = ? AND used_at IS NULL`).run(userId);
      this.sqlite
        .prepare(`INSERT INTO app_password_resets (reset_id, user_id, token_hash, expires_at, used_at) VALUES (?, ?, ?, ?, NULL)`)
        .run(resetId, userId, tokenHash, expiresAtIso);
      return resetId;
    }
    this.memResets = this.memResets || new Map();
    for (const [k, v] of this.memResets.entries()) {
      if (v.userId === userId && !v.usedAt) this.memResets.delete(k);
    }
    this.memResets.set(resetId, { resetId, userId, tokenHash, expiresAt: expiresAtIso, usedAt: null });
    return resetId;
  }

  async consumePasswordReset(userId, tokenHash) {
    await this.init();
    const nowIso = new Date().toISOString();
    if (this.mode === "postgres") {
      const { rows } = await this.pool.query(
        `UPDATE app_password_resets
         SET used_at = NOW()
         WHERE reset_id = (
           SELECT reset_id FROM app_password_resets
           WHERE user_id = $1 AND token_hash = $2 AND used_at IS NULL AND expires_at > NOW()
           ORDER BY expires_at DESC LIMIT 1
         )
         RETURNING reset_id`,
        [userId, tokenHash]
      );
      return rows.length > 0;
    }
    if (this.mode === "sqlite") {
      const row = this.sqlite
        .prepare(
          `SELECT reset_id FROM app_password_resets
           WHERE user_id = ? AND token_hash = ? AND used_at IS NULL AND expires_at > ?
           ORDER BY expires_at DESC LIMIT 1`
        )
        .get(userId, tokenHash, nowIso);
      if (!row) return false;
      this.sqlite.prepare(`UPDATE app_password_resets SET used_at = ? WHERE reset_id = ?`).run(nowIso, row.reset_id);
      return true;
    }
    this.memResets = this.memResets || new Map();
    for (const r of this.memResets.values()) {
      if (r.userId === userId && r.tokenHash === tokenHash && !r.usedAt && r.expiresAt > nowIso) {
        r.usedAt = nowIso;
        return true;
      }
    }
    return false;
  }

  async setUserActiveProject(userId, projUid) {
    await this.init();
    if (this.mode === "postgres") {
      await this.pool.query(`UPDATE app_users SET active_proj_uid = $1 WHERE user_id = $2`, [projUid, userId]);
      return;
    }
    if (this.mode === "sqlite") {
      this.sqlite.prepare(`UPDATE app_users SET active_proj_uid = ? WHERE user_id = ?`).run(projUid, userId);
      return;
    }
    const u = this.memUsers.get(userId);
    if (u) u.activeProjUid = projUid;
  }

  async listProjectsForUser(userId) {
    await this.init();
    if (this.mode === "postgres") {
      const { rows } = await this.pool.query(
        `SELECT proj_uid, proj_name, updated_at FROM app_projects WHERE user_id = $1 ORDER BY updated_at DESC`,
        [userId]
      );
      return rows.map((r) => ({
        projUid: r.proj_uid,
        name: r.proj_name,
        updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at),
      }));
    }

    if (this.mode === "sqlite") {
      const rows = this.sqlite
        .prepare(`SELECT proj_uid, proj_name, updated_at FROM app_projects WHERE user_id = ? ORDER BY updated_at DESC`)
        .all(userId);
      return rows.map((r) => ({
        projUid: r.proj_uid,
        name: r.proj_name,
        updatedAt: r.updated_at,
      }));
    }

    const out = [];
    for (const row of this.memProjects.values()) {
      if (row.userId === userId) {
        out.push({ projUid: row.projUid, name: row.name, updatedAt: row.updatedAt });
      }
    }
    return out.sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  }

  async getProjectForUser(userId, projUid) {
    await this.init();
    if (!projUid) return null;

    if (this.mode === "postgres") {
      const { rows } = await this.pool.query(
        `SELECT proj_uid, proj_name, state_json, history_json, updated_at
         FROM app_projects WHERE user_id = $1 AND proj_uid = $2`,
        [userId, projUid]
      );
      const r = rows[0];
      if (!r) return null;
      return {
        projUid: r.proj_uid,
        name: r.proj_name,
        state: typeof r.state_json === "string" ? JSON.parse(r.state_json) : r.state_json,
        history: typeof r.history_json === "string" ? JSON.parse(r.history_json) : r.history_json || {},
        updatedAt: r.updated_at instanceof Date ? r.updated_at.toISOString() : String(r.updated_at),
      };
    }

    if (this.mode === "sqlite") {
      const r = this.sqlite
        .prepare(
          `SELECT proj_uid, proj_name, state_json, history_json, updated_at
           FROM app_projects WHERE user_id = ? AND proj_uid = ?`
        )
        .get(userId, projUid);
      if (!r) return null;
      return {
        projUid: r.proj_uid,
        name: r.proj_name,
        state: JSON.parse(r.state_json),
        history: r.history_json ? JSON.parse(r.history_json) : {},
        updatedAt: r.updated_at,
      };
    }

    const row = this.memProjects.get(`${userId}:${projUid}`);
    if (!row) return null;
    return {
      projUid: row.projUid,
      name: row.name,
      state: JSON.parse(row.stateJson),
      history: JSON.parse(row.historyJson || "{}"),
      updatedAt: row.updatedAt,
    };
  }

  async saveProjectForUser(userId, { projUid, name, state, history = {} }) {
    await this.init();
    const updatedAt = new Date().toISOString();
    const stateJson = JSON.stringify(state);
    const historyJson = JSON.stringify({
      undoStack: Array.isArray(history.undoStack) ? history.undoStack.slice(-20) : [],
      redoStack: Array.isArray(history.redoStack) ? history.redoStack.slice(-20) : [],
      lastActionLabel: history.lastActionLabel || "",
    });

    if (this.mode === "postgres") {
      await this.pool.query(
        `INSERT INTO app_projects (proj_uid, user_id, proj_name, state_json, history_json, updated_at)
         VALUES ($1, $2, $3, $4::jsonb, $5::jsonb, $6::timestamptz)
         ON CONFLICT (user_id, proj_uid) DO UPDATE SET
           proj_name = EXCLUDED.proj_name,
           state_json = EXCLUDED.state_json,
           history_json = EXCLUDED.history_json,
           updated_at = EXCLUDED.updated_at`,
        [projUid, userId, name, stateJson, historyJson, updatedAt]
      );
      await this.pool.query(`UPDATE app_users SET active_proj_uid = $1 WHERE user_id = $2`, [projUid, userId]);
      return;
    }

    if (this.mode === "sqlite") {
      this.sqlite
        .prepare(
          `INSERT INTO app_projects (proj_uid, user_id, proj_name, state_json, history_json, updated_at)
           VALUES (?, ?, ?, ?, ?, ?)
           ON CONFLICT(user_id, proj_uid) DO UPDATE SET
             proj_name = excluded.proj_name,
             state_json = excluded.state_json,
             history_json = excluded.history_json,
             updated_at = excluded.updated_at`
        )
        .run(projUid, userId, name, stateJson, historyJson, updatedAt);
      this.sqlite.prepare(`UPDATE app_users SET active_proj_uid = ? WHERE user_id = ?`).run(projUid, userId);
      return;
    }

    this.memProjects.set(`${userId}:${projUid}`, {
      userId,
      projUid,
      name,
      stateJson,
      historyJson,
      updatedAt,
    });
    const u = this.memUsers.get(userId);
    if (u) u.activeProjUid = projUid;
  }
}
