/**
 * SQLite Storage Layer (node:sqlite DatabaseSync) + Realistic Default Project Seed
 * Implements the MSP_* tables extracted from WINPROJ.EXE (RCDATA 641).
 */

import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
let DatabaseSync = null;
try {
  ({ DatabaseSync } = require("node:sqlite"));
} catch {
  DatabaseSync = null;
}
import {
  PjConstraint,
  PjResourceTypes,
  PjTaskFixedType,
  PjTaskLinkType,
  PjWorkContourType,
  levelResources,
  parseMspdiXmlOrCsv,
  parsePredecessorString,
  recalculateProject,
  solveWorkTriangle,
} from "./scheduler.mjs";

const __dirname = dirname(fileURLToPath(import.meta.url));

export class ProjectStore {
  constructor(dbPath = ":memory:", options = {}) {
    this.memSavedProjects = new Map();
    this.db = null;
    if (!options.skipSqlite && DatabaseSync) {
      try {
        this.db = new DatabaseSync(dbPath);
      } catch {
        try {
          this.db = new DatabaseSync(":memory:");
        } catch {
          this.db = null;
        }
      }
    }
    if (this.db) {
      const ddl = readFileSync(join(__dirname, "schema.sql"), "utf8");
      this.db.exec(ddl);
      this.db.exec(`
        CREATE TABLE IF NOT EXISTS MSP_SAVED_PROJECTS (
          PROJ_UID TEXT PRIMARY KEY,
          PROJ_NAME TEXT NOT NULL,
          UPDATED_AT TEXT NOT NULL,
          STATE_JSON TEXT NOT NULL
        );
      `);
    }
    this.undoStack = [];
    this.redoStack = [];
    this.lastActionLabel = "";
    this.changedCells = { tasks: {}, resources: {} };
    if (options.skipSeed) {
      this.state = null;
      return;
    }
    this.state = this.createSeedProject();
    // Pre-populate baseline start/finish/duration on seed tasks
    this.state = recalculateProject(this.state);
    for (const t of this.state.tasks) {
      t.baselineStart = t.startDate;
      t.baselineFinish = t.finishDate;
      t.baselineDurationMins = t.durationMins;
      if (t.baselineCost == null) t.baselineCost = t.cost;
      t.baselineWorkMins = t.workMins;
    }
    this.recalcAndPersist();
  }

  static fromSerialized(state, history = {}) {
    const store = new ProjectStore(":memory:", { skipSeed: true, skipSqlite: true });
    store.undoStack = Array.isArray(history?.undoStack) ? history.undoStack.slice(-20) : [];
    store.redoStack = Array.isArray(history?.redoStack) ? history.redoStack.slice(-20) : [];
    store.lastActionLabel = history?.lastActionLabel || "";
    store.changedCells = { tasks: {}, resources: {} };
    store.state = recalculateProject(structuredClone(state));
    return store;
  }

  exportHistory() {
    return {
      undoStack: this.undoStack.slice(-20),
      redoStack: this.redoStack.slice(-20),
      lastActionLabel: this.lastActionLabel || "",
    };
  }

  pushTransaction(label) {
    const snapshot = structuredClone(this.state);
    this.undoStack.push({ label, snapshot });
    if (this.undoStack.length > 99) {
      this.undoStack.shift();
    }
    this.redoStack = [];
    this.lastActionLabel = label;
    return snapshot;
  }

  computeChangeDiff(prevState, nextState) {
    const taskDiffs = {};
    const resDiffs = {};
    if (!prevState) return { tasks: taskDiffs, resources: resDiffs };

    const prevTasks = new Map((prevState.tasks || []).map((t) => [t.uid, t]));
    const prevLinksBySucc = new Map();
    for (const l of prevState.links || []) {
      const arr = prevLinksBySucc.get(l.succUid) || [];
      arr.push(`${l.predUid}:${l.type}:${l.lagMins}`);
      prevLinksBySucc.set(l.succUid, arr);
    }
    const nextLinksBySucc = new Map();
    for (const l of nextState.links || []) {
      const arr = nextLinksBySucc.get(l.succUid) || [];
      arr.push(`${l.predUid}:${l.type}:${l.lagMins}`);
      nextLinksBySucc.set(l.succUid, arr);
    }

    const trackedTaskFields = [
      "name",
      "wbs",
      "isManual",
      "durationMins",
      "startDate",
      "finishDate",
      "resourceNames",
      "percentComplete",
      "workMins",
      "cost",
      "fixedCost",
      "totalSlackMins",
      "freeSlackMins",
      "priority",
      "constraintType",
      "deadline",
      "baselineStart",
      "baselineFinish",
      "baselineCost",
      "startVarianceMins",
      "finishVarianceMins",
      "costVarianceBaseline",
      "workVarianceMins",
      "calUid",
      "pertOptMins",
      "pertExpMins",
      "pertPessMins",
      "pertExpectedMins",
      "pertStdDevMins",
      "notes",
      "bcws",
      "bcwp",
      "acwp",
      "sv",
      "cv",
      "spi",
      "cpi",
      "eac",
      "vac",
    ];

    for (const t of nextState.tasks || []) {
      const prev = prevTasks.get(t.uid);
      if (!prev) {
        taskDiffs[t.uid] = ["__new__"];
        continue;
      }
      const changed = [];
      for (const f of trackedTaskFields) {
        if ((t[f] ?? null) !== (prev[f] ?? null)) {
          changed.push(f);
          if (f === "durationMins") changed.push("durationDays");
          if (f === "resourceNames") changed.push("resourceUid");
        }
      }
      const prevLinks = (prevLinksBySucc.get(t.uid) || []).join(",");
      const nextLinks = (nextLinksBySucc.get(t.uid) || []).join(",");
      if (prevLinks !== nextLinks) {
        changed.push("predecessorString");
      }
      const prevCustom = prev.customFields || {};
      const nextCustom = t.customFields || {};
      const allCustomKeys = new Set([...Object.keys(prevCustom), ...Object.keys(nextCustom)]);
      for (const k of allCustomKeys) {
        if ((prevCustom[k] ?? "") !== (nextCustom[k] ?? "")) {
          changed.push(`custom:${k}`);
        }
      }
      if (changed.length > 0) {
        taskDiffs[t.uid] = changed;
      }
    }

    const prevRes = new Map((prevState.resources || []).map((r) => [r.uid, r]));
    const trackedResFields = ["name", "type", "initials", "group", "maxUnits", "peakUnits", "stdRate", "ovtRate", "costPerUse", "workMins", "cost"];
    for (const r of nextState.resources || []) {
      const prev = prevRes.get(r.uid);
      if (!prev) {
        resDiffs[r.uid] = ["__new__"];
        continue;
      }
      const changed = [];
      for (const f of trackedResFields) {
        if ((r[f] ?? null) !== (prev[f] ?? null)) {
          changed.push(f);
        }
      }
      if (changed.length > 0) {
        resDiffs[r.uid] = changed;
      }
    }

    return { tasks: taskDiffs, resources: resDiffs };
  }

  getResponseState() {
    return {
      ...this.state,
      undoInfo: {
        canUndo: this.undoStack.length > 0,
        canRedo: this.redoStack.length > 0,
        undoCount: this.undoStack.length,
        redoCount: this.redoStack.length,
        lastUndoLabel: this.undoStack[this.undoStack.length - 1]?.label || "",
        lastRedoLabel: this.redoStack[this.redoStack.length - 1]?.label || "",
        lastActionLabel: this.lastActionLabel,
      },
      changedCells: this.changedCells,
    };
  }

  undo() {
    if (this.undoStack.length === 0) return this.getResponseState();
    const entry = this.undoStack.pop();
    const prevBeforeUndo = structuredClone(this.state);
    this.redoStack.push({ label: entry.label, snapshot: prevBeforeUndo });
    this.state = entry.snapshot;
    this.lastActionLabel = `Undo ${entry.label}`;
    return this.recalcAndPersist(prevBeforeUndo);
  }

  redo() {
    if (this.redoStack.length === 0) return this.getResponseState();
    const entry = this.redoStack.pop();
    const prevBeforeRedo = structuredClone(this.state);
    this.undoStack.push({ label: entry.label, snapshot: prevBeforeRedo });
    this.state = entry.snapshot;
    this.lastActionLabel = `Redo ${entry.label}`;
    return this.recalcAndPersist(prevBeforeRedo);
  }

  createSeedProject() {
    return {
      project: {
        projUid: "proj-001",
        name: "Enterprise Cloud ERP Platform Launch",
        title: "Next-Gen Cloud ERP Migration & Rollout",
        author: "Engineering PMO",
        manager: "Alex Rivera",
        company: "Acme Enterprise Systems",
        startDate: "2026-11-23T08:00:00.000Z", // Monday
        statusDate: "2026-12-04T17:00:00.000Z",
        currentDate: "2026-11-23T08:00:00.000Z",
        scheduleFromStart: true,
        calUid: "cal-standard",
        hoursPerDay: 8,
        hoursPerWeek: 40,
        daysPerMonth: 20,
        defaultTaskType: PjTaskFixedType.pjFixedUnits,
        defaultEffortDriven: false,
        honorConstraints: true,
        multipleCriticalPaths: false,
        criticalSlackLimitMins: 0,
        earnedValueMethod: 0,
        activeBaselineIndex: 0,
        currencySymbol: "$",
      },
      customColumns: [],
      calendars: [
        {
          calUid: "cal-standard",
          name: "Standard (Mon-Fri 8:00-12:00, 13:00-17:00)",
          isBaseCal: true,
          workingDays: [1, 2, 3, 4, 5],
          shifts: [
            [8 * 60, 12 * 60],
            [13 * 60, 17 * 60],
          ],
          exceptions: [
            { date: "2026-11-26", name: "Thanksgiving Holiday", working: false },
          ],
        },
        {
          calUid: "cal-24hours",
          name: "24 Hours (7 Days/Week, 00:00-24:00)",
          isBaseCal: true,
          workingDays: [0, 1, 2, 3, 4, 5, 6],
          shifts: [[0, 24 * 60]],
          exceptions: [],
        },
        {
          calUid: "cal-night",
          name: "Night Shift (Mon-Fri 16:00-20:00, 21:00-24:00)",
          isBaseCal: true,
          workingDays: [1, 2, 3, 4, 5],
          shifts: [
            [16 * 60, 20 * 60],
            [21 * 60, 24 * 60],
          ],
          exceptions: [],
        },
      ],
      sprints: [
        { uid: 1, name: "Sprint 1 — Architecture & Foundation", start: "2026-11-23", finish: "2026-12-04" },
        { uid: 2, name: "Sprint 2 — Core Engine & UI", start: "2026-12-07", finish: "2026-12-18" },
        { uid: 3, name: "Sprint 3 — Cutover & Launch", start: "2026-12-21", finish: "2026-12-31" },
      ],
      boardColumns: [
        { uid: 1, name: "Backlog", order: 1 },
        { uid: 2, name: "In Progress", order: 2 },
        { uid: 3, name: "In Review / QA", order: 3 },
        { uid: 4, name: "Done", order: 4 },
      ],
      resources: [
        { uid: 101, id: 1, name: "Elena Rostova (Principal Architect)", initials: "ER", group: "Architecture", type: PjResourceTypes.pjResourceTypeWork, maxUnits: 1.0, stdRate: 165, ovtRate: 240, costPerUse: 0, canLevel: true },
        { uid: 102, id: 2, name: "Marcus Vance (Backend Lead)", initials: "MV", group: "Engineering", type: PjResourceTypes.pjResourceTypeWork, maxUnits: 1.0, stdRate: 145, ovtRate: 210, costPerUse: 0, canLevel: true },
        { uid: 103, id: 3, name: "Sophia Chen (Frontend Lead)", initials: "SC", group: "Engineering", type: PjResourceTypes.pjResourceTypeWork, maxUnits: 1.0, stdRate: 140, ovtRate: 200, costPerUse: 0, canLevel: true },
        { uid: 104, id: 4, name: "David Kim (Security & QA)", initials: "DK", group: "QA & SecOps", type: PjResourceTypes.pjResourceTypeWork, maxUnits: 1.0, stdRate: 130, ovtRate: 195, costPerUse: 0, canLevel: true },
        { uid: 105, id: 5, name: "Cloud GPU Test Cluster", initials: "GPU", group: "Infrastructure", type: PjResourceTypes.pjResourceTypeMaterial, maxUnits: 10.0, stdRate: 450, ovtRate: 0, costPerUse: 200, canLevel: false },
      ],
      tasks: [
        // Phase 1 Summary
        { uid: 1, id: 1, name: "Phase 1: Discovery & System Architecture", outlineLevel: 1, parentUid: null, durationMins: 480, priority: 800, type: PjTaskFixedType.pjFixedUnits, constraintType: PjConstraint.pjASAP, percentComplete: 0, fixedCost: 0, sprintUid: 1, boardColumnUid: 2 },
        { uid: 2, id: 2, name: "Domain Schema & TBknd* Specification", outlineLevel: 2, parentUid: 1, durationMins: 3 * 480, priority: 800, type: PjTaskFixedType.pjFixedUnits, constraintType: PjConstraint.pjASAP, percentComplete: 100, fixedCost: 500, baselineCost: 4460, sprintUid: 1, boardColumnUid: 4, notes: "Reverse-engineered 17 MSP_* tables and 297 MSPRJ.OLB TypeInfos." },
        { uid: 3, id: 3, name: "Security Threat Model & Auth Architecture", outlineLevel: 2, parentUid: 1, durationMins: 2 * 480, priority: 600, type: PjTaskFixedType.pjFixedUnits, constraintType: PjConstraint.pjASAP, percentComplete: 100, fixedCost: 0, baselineCost: 2320, sprintUid: 1, boardColumnUid: 4, notes: "Parallel task assigned to Elena Rostova (creates an intentional overallocation before leveling)." },
        { uid: 4, id: 4, name: "Architecture Sign-Off (Milestone)", outlineLevel: 2, parentUid: 1, durationMins: 0, isMilestone: true, priority: 900, type: PjTaskFixedType.pjFixedUnits, constraintType: PjConstraint.pjASAP, percentComplete: 100, fixedCost: 0, sprintUid: 1, boardColumnUid: 4 },

        // Phase 2 Summary
        { uid: 5, id: 5, name: "Phase 2: Core Scheduling & Storage Engine", outlineLevel: 1, parentUid: null, durationMins: 480, priority: 700, type: PjTaskFixedType.pjFixedUnits, constraintType: PjConstraint.pjASAP, percentComplete: 0, fixedCost: 0, sprintUid: 2, boardColumnUid: 2 },
        { uid: 6, id: 6, name: "CPM Forward/Backward Pass & StartDriver Engine", outlineLevel: 2, parentUid: 5, durationMins: 4 * 480, priority: 850, type: PjTaskFixedType.pjFixedWork, isEffortDriven: true, constraintType: PjConstraint.pjASAP, percentComplete: 75, fixedCost: 0, baselineCost: 4640, sprintUid: 1, boardColumnUid: 2, notes: "Implements FS, SS, FF, SF + lead/lag and 8 PjConstraint types." },
        { uid: 7, id: 7, name: "5-Shift Calendar & Resource Leveling Solver", outlineLevel: 2, parentUid: 5, durationMins: 3 * 480, priority: 700, type: PjTaskFixedType.pjFixedUnits, constraintType: PjConstraint.pjASAP, percentComplete: 50, fixedCost: 0, baselineCost: 3480, sprintUid: 2, boardColumnUid: 2 },
        { uid: 8, id: 8, name: "Interactive Gantt, Network & TaskBoard UI", outlineLevel: 2, parentUid: 5, durationMins: 5 * 480, priority: 750, type: PjTaskFixedType.pjFixedDuration, constraintType: PjConstraint.pjASAP, percentComplete: 40, fixedCost: 0, baselineCost: 5600, sprintUid: 2, boardColumnUid: 2 },
        { uid: 9, id: 9, name: "MSPDI XML & SQLite Persistence Adapter", outlineLevel: 2, parentUid: 5, durationMins: 2 * 480, priority: 650, type: PjTaskFixedType.pjFixedUnits, constraintType: PjConstraint.pjSNET, constraintDate: "2026-12-08T08:00:00.000Z", percentComplete: 20, fixedCost: 0, baselineCost: 2320, sprintUid: 2, boardColumnUid: 3 },

        // Phase 3 Summary
        { uid: 10, id: 10, name: "Phase 3: Verification, Load Testing & Release", outlineLevel: 1, parentUid: null, durationMins: 480, priority: 800, type: PjTaskFixedType.pjFixedUnits, constraintType: PjConstraint.pjASAP, percentComplete: 0, fixedCost: 0, sprintUid: 3, boardColumnUid: 1 },
        { uid: 11, id: 11, name: "End-to-End Scheduling & EVM Regression Suite", outlineLevel: 2, parentUid: 10, durationMins: 3 * 480, priority: 800, type: PjTaskFixedType.pjFixedUnits, constraintType: PjConstraint.pjASAP, deadline: "2026-12-24T17:00:00.000Z", percentComplete: 0, fixedCost: 0, baselineCost: 3820, sprintUid: 3, boardColumnUid: 1 },
        { uid: 12, id: 12, name: "Production Release v1.0 (Milestone)", outlineLevel: 2, parentUid: 10, durationMins: 0, isMilestone: true, priority: 1000, type: PjTaskFixedType.pjFixedUnits, constraintType: PjConstraint.pjASAP, percentComplete: 0, fixedCost: 0, sprintUid: 3, boardColumnUid: 1 },
      ],
      links: [
        { uid: 1, predUid: 2, succUid: 4, type: PjTaskLinkType.pjFinishToStart, lagMins: 0 },
        { uid: 2, predUid: 3, succUid: 4, type: PjTaskLinkType.pjFinishToStart, lagMins: 0 },
        { uid: 3, predUid: 4, succUid: 6, type: PjTaskLinkType.pjFinishToStart, lagMins: 0 },
        { uid: 4, predUid: 6, succUid: 7, type: PjTaskLinkType.pjFinishToStart, lagMins: 0 },
        { uid: 5, predUid: 6, succUid: 8, type: PjTaskLinkType.pjStartToStart, lagMins: 2 * 480 }, // SS + 2 days lag
        { uid: 6, predUid: 7, succUid: 9, type: PjTaskLinkType.pjFinishToStart, lagMins: 0 },
        { uid: 7, predUid: 8, succUid: 11, type: PjTaskLinkType.pjFinishToStart, lagMins: 0 },
        { uid: 8, predUid: 9, succUid: 11, type: PjTaskLinkType.pjFinishToStart, lagMins: 0 },
        { uid: 9, predUid: 11, succUid: 12, type: PjTaskLinkType.pjFinishToStart, lagMins: 0 },
      ],
      assignments: [
        // Elena is assigned to both Task 2 and Task 3 on 2026-11-23..24 (200% peak allocation -> Overallocated!)
        { uid: 201, taskUid: 2, resUid: 101, units: 1.0, workContour: PjWorkContourType.pjFlat },
        { uid: 202, taskUid: 3, resUid: 101, units: 1.0, workContour: PjWorkContourType.pjFrontLoaded },
        { uid: 203, taskUid: 3, resUid: 104, units: 0.5, workContour: PjWorkContourType.pjFlat },
        { uid: 204, taskUid: 6, resUid: 102, units: 1.0, workContour: PjWorkContourType.pjBell },
        { uid: 205, taskUid: 7, resUid: 102, units: 1.0, workContour: PjWorkContourType.pjFlat },
        { uid: 206, taskUid: 8, resUid: 103, units: 1.0, workContour: PjWorkContourType.pjBackLoaded },
        { uid: 207, taskUid: 9, resUid: 102, units: 1.0, workContour: PjWorkContourType.pjFlat },
        { uid: 208, taskUid: 11, resUid: 104, units: 1.0, workContour: PjWorkContourType.pjDoublePeak },
        { uid: 209, taskUid: 11, resUid: 105, units: 2.0, workContour: PjWorkContourType.pjFlat },
      ],
    };
  }

  recalcAndPersist(prevSnapshot = null) {
    this.state = recalculateProject(this.state);
    this.changedCells = prevSnapshot ? this.computeChangeDiff(prevSnapshot, this.state) : { tasks: {}, resources: {} };
    this.syncToSqlite();
    return this.getResponseState();
  }

  syncToSqlite() {
    if (!this.db) return;
    const { project, tasks, links, resources, assignments } = this.state;
    this.db.exec("BEGIN");
    try {
      this.db.exec("DELETE FROM MSP_ASSIGNMENTS; DELETE FROM MSP_LINKS; DELETE FROM MSP_TASKS; DELETE FROM MSP_RESOURCES; DELETE FROM MSP_CALENDARS; DELETE FROM MSP_PROJECTS;");

      const insProj = this.db.prepare(`
        INSERT INTO MSP_PROJECTS (PROJ_UID, PROJ_NAME, PROJ_TITLE, PROJ_AUTHOR, PROJ_MANAGER, PROJ_COMPANY, PROJ_START_DATE, PROJ_FINISH_DATE, PROJ_STATUS_DATE, PROJ_CAL_UID, PROJ_HOURS_PER_DAY)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      insProj.run(project.projUid, project.name, project.title ?? "", project.author ?? "", project.manager ?? "", project.company ?? "", project.startDate, project.finishDate ?? "", project.statusDate ?? "", project.calUid, project.hoursPerDay ?? 8);

      const insCal = this.db.prepare(`INSERT INTO MSP_CALENDARS (CAL_UID, PROJ_UID, CAL_NAME, CAL_IS_BASE_CAL) VALUES (?, ?, ?, 1)`);
      for (const c of this.state.calendars) {
        insCal.run(c.calUid, project.projUid, c.name);
      }

      const insTask = this.db.prepare(`
        INSERT INTO MSP_TASKS (
          TASK_UID, PROJ_UID, TASK_GUID, TASK_ID, TASK_NAME, TASK_WBS, TASK_OUTLINE_LEVEL, TASK_OUTLINE_NUM,
          TASK_PARENT_UID, TASK_IS_SUMMARY, TASK_IS_MILESTONE, TASK_IS_CRITICAL, TASK_IS_MANUAL, TASK_PRIORITY,
          TASK_TYPE, TASK_IS_EFFORT_DRIVEN, TASK_DUR, TASK_START_DATE, TASK_FINISH_DATE, TASK_EARLY_START,
          TASK_EARLY_FINISH, TASK_LATE_START, TASK_LATE_FINISH, TASK_CONSTRAINT_TYPE, TASK_CONSTRAINT_DATE,
          TASK_DEADLINE, TASK_FREE_SLACK, TASK_TOTAL_SLACK, TASK_LEVELING_DELAY, TASK_WORK, TASK_COST,
          TASK_ACT_COST, TASK_REM_COST, TASK_FIXED_COST, TASK_PCT_COMP, TASK_BCWS, TASK_BCWP, TASK_ACWP, TASK_SV, TASK_CV
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const t of tasks) {
        insTask.run(
          t.uid, project.projUid, `guid-task-${t.uid}`, t.id, t.name, t.wbs ?? "", t.outlineLevel ?? 1, t.outlineNumber ?? "",
          t.parentUid ?? null, t.isSummary ? 1 : 0, t.isMilestone ? 1 : 0, t.isCritical ? 1 : 0, t.isManual ? 1 : 0, t.priority ?? 500,
          t.type ?? 0, t.isEffortDriven ? 1 : 0, t.durationMins ?? 0, t.startDate ?? "", t.finishDate ?? "", t.earlyStart ?? "",
          t.earlyFinish ?? "", t.lateStart ?? "", t.lateFinish ?? "", t.constraintType ?? 0, t.constraintDate ?? null,
          t.deadline ?? null, t.freeSlackMins ?? 0, t.totalSlackMins ?? 0, t.levelingDelayMins ?? 0, t.workMins ?? 0, t.cost ?? 0,
          t.actualCost ?? 0, t.remainingCost ?? 0, t.fixedCost ?? 0, t.percentComplete ?? 0, t.bcws ?? 0, t.bcwp ?? 0, t.acwp ?? 0, t.sv ?? 0, t.cv ?? 0
        );
      }

      const insLink = this.db.prepare(`INSERT INTO MSP_LINKS (LINK_UID, PROJ_UID, LINK_PRED_UID, LINK_SUCC_UID, LINK_TYPE, LINK_LAG) VALUES (?, ?, ?, ?, ?, ?)`);
      for (const l of links) {
        insLink.run(l.uid, project.projUid, l.predUid, l.succUid, l.type ?? 1, l.lagMins ?? 0);
      }

      const insRes = this.db.prepare(`
        INSERT INTO MSP_RESOURCES (RES_UID, PROJ_UID, RES_GUID, RES_ID, RES_NAME, RES_INITIALS, RES_GROUP, RES_TYPE, RES_MAX_UNITS, RES_STD_RATE, RES_WORK, RES_COST, RES_IS_OVERALLOCATED, RES_PEAK)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const r of resources) {
        insRes.run(r.uid, project.projUid, `guid-res-${r.uid}`, r.id, r.name, r.initials ?? "", r.group ?? "", r.type ?? 0, r.maxUnits ?? 1, r.stdRate ?? 0, r.workMins ?? 0, r.cost ?? 0, r.isOverallocated ? 1 : 0, r.peakUnits ?? 0);
      }

      const insAssn = this.db.prepare(`
        INSERT INTO MSP_ASSIGNMENTS (ASSN_UID, PROJ_UID, TASK_UID, RES_UID, ASSN_UNITS, ASSN_WORK, ASSN_START_DATE, ASSN_FINISH_DATE, ASSN_COST, ASSN_WORK_CONTOUR)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      for (const a of assignments) {
        insAssn.run(a.uid, project.projUid, a.taskUid, a.resUid, a.units ?? 1, a.workMins ?? 0, a.startDate ?? "", a.finishDate ?? "", a.cost ?? 0, a.workContour ?? 0);
      }

      this.db.exec("COMMIT");
    } catch (err) {
      this.db.exec("ROLLBACK");
      throw err;
    }
  }

  updateTask(taskUid, patch) {
    const task = this.state.tasks.find((t) => t.uid === Number(taskUid));
    if (!task) throw new Error(`Task UID ${taskUid} not found`);
    const prevSnapshot = this.pushTransaction(`Edit Task #${task.id}`);

    // Apply Work Triangle if duration, work, or units were edited
    if (patch.durationDays !== undefined) {
      const minsPerDay = (this.state.project.hoursPerDay || 8) * 60;
      const newDurMins = Math.max(0, Math.round(Number(patch.durationDays) * minsPerDay));
      const taskAssns = this.state.assignments.filter((a) => a.taskUid === task.uid);
      if (taskAssns.length > 0) {
        for (const a of taskAssns) {
          const solved = solveWorkTriangle({
            taskType: patch.type ?? task.type ?? PjTaskFixedType.pjFixedUnits,
            durationMins: newDurMins,
            units: a.units,
            workMins: a.workMins ?? newDurMins * a.units,
            editedField: "duration",
          });
          a.units = solved.units;
          a.workMins = solved.workMins;
        }
      }
      task.durationMins = newDurMins;
      task.isMilestone = newDurMins === 0;
    }

    if (patch.name !== undefined) task.name = String(patch.name);
    if (patch.parentUid !== undefined) {
      task.parentUid = patch.parentUid ? Number(patch.parentUid) : null;
      this.state.tasks.forEach((t) => {
        t.wbs = null;
      });
    }
    if (patch.outlineLevel !== undefined) {
      task.outlineLevel = Math.max(1, Number(patch.outlineLevel));
      this.state.tasks.forEach((t) => {
        t.wbs = null;
      });
    }
    if (patch.calUid !== undefined) task.calUid = patch.calUid || null;
    if (patch.priority !== undefined) task.priority = Number(patch.priority);
    if (patch.type !== undefined) task.type = Number(patch.type);
    if (patch.isEffortDriven !== undefined) task.isEffortDriven = Boolean(patch.isEffortDriven);
    if (patch.isManual !== undefined) task.isManual = Boolean(patch.isManual);
    if (patch.startDate !== undefined && patch.startDate) {
      task.startDate = patch.startDate.includes("T") ? patch.startDate : `${patch.startDate}T08:00:00.000Z`;
      if (!task.isManual && patch.constraintType === undefined) {
        task.constraintType = PjConstraint.pjSNET;
        task.constraintDate = task.startDate;
      }
    }
    if (patch.finishDate !== undefined && patch.finishDate) {
      task.finishDate = patch.finishDate.includes("T") ? patch.finishDate : `${patch.finishDate}T17:00:00.000Z`;
      if (!task.isManual && patch.constraintType === undefined) {
        task.constraintType = PjConstraint.pjFNET;
        task.constraintDate = task.finishDate;
      }
    }
    if (patch.predecessorString !== undefined) {
      const minsPerDay = (this.state.project.hoursPerDay || 8) * 60;
      const parsed = parsePredecessorString(patch.predecessorString, this.state.tasks, minsPerDay);
      this.state.links = this.state.links.filter((l) => l.succUid !== task.uid);
      let nextUid = this.state.links.reduce((m, l) => Math.max(m, l.uid), 0) + 1;
      for (const p of parsed) {
        this.state.links.push({
          uid: nextUid++,
          predUid: p.predUid,
          succUid: task.uid,
          type: p.type,
          lagMins: p.lagMins,
        });
      }
    }
    if (patch.resourceUid !== undefined) {
      this.state.assignments = this.state.assignments.filter((a) => a.taskUid !== task.uid);
      if (patch.resourceUid) {
        const nextAssnUid = this.state.assignments.reduce((m, a) => Math.max(m, a.uid), 0) + 1;
        const units = Number(patch.units ?? 1.0);
        this.state.assignments.push({
          uid: nextAssnUid,
          taskUid: task.uid,
          resUid: Number(patch.resourceUid),
          units,
          workMins: Math.round((task.durationMins || 480) * units),
          workContour: Number(patch.workContour ?? PjWorkContourType.pjFlat),
        });
      }
    }
    if (patch.assignments !== undefined && Array.isArray(patch.assignments)) {
      this.state.assignments = this.state.assignments.filter((a) => a.taskUid !== task.uid);
      let nextAssnUid = this.state.assignments.reduce((m, a) => Math.max(m, a.uid), 0) + 1;
      for (const item of patch.assignments) {
        if (!item.resUid) continue;
        const units = Number(item.units ?? 1.0);
        const workMins = item.workMins != null ? Number(item.workMins) : Math.round((task.durationMins || 480) * units);
        this.state.assignments.push({
          uid: nextAssnUid++,
          taskUid: task.uid,
          resUid: Number(item.resUid),
          units,
          workMins,
          workContour: Number(item.workContour ?? PjWorkContourType.pjFlat),
          costRateTable: Number(item.costRateTable ?? 0),
        });
      }
    }
    if (patch.percentComplete !== undefined) task.percentComplete = Math.min(100, Math.max(0, Number(patch.percentComplete)));
    if (patch.constraintType !== undefined) task.constraintType = Number(patch.constraintType);
    if (patch.constraintDate !== undefined) task.constraintDate = patch.constraintDate || null;
    if (patch.deadline !== undefined) task.deadline = patch.deadline || null;
    if (patch.fixedCost !== undefined) task.fixedCost = Number(patch.fixedCost) || 0;
    if (patch.boardColumnUid !== undefined) task.boardColumnUid = Number(patch.boardColumnUid);
    if (patch.sprintUid !== undefined) task.sprintUid = Number(patch.sprintUid);
    if (patch.notes !== undefined) task.notes = String(patch.notes);
    if (patch.levelingDelayMins !== undefined) task.levelingDelayMins = Number(patch.levelingDelayMins) || 0;
    if (patch.isActive !== undefined) task.isActive = Boolean(patch.isActive);
    if (patch.splitGapDays !== undefined) task.splitGapDays = Math.max(0, Number(patch.splitGapDays) || 0);
    if (patch.physicalPercentComplete !== undefined) {
      task.physicalPercentComplete = Math.min(100, Math.max(0, Number(patch.physicalPercentComplete) || 0));
    }
    const minsPerDayPert = (this.state.project.hoursPerDay || 8) * 60;
    if (patch.pertOptDays !== undefined) {
      task.pertOptMins = Math.max(0, Math.round(Number(patch.pertOptDays) * minsPerDayPert));
    }
    if (patch.pertExpDays !== undefined) {
      task.pertExpMins = Math.max(0, Math.round(Number(patch.pertExpDays) * minsPerDayPert));
    }
    if (patch.pertPessDays !== undefined) {
      task.pertPessMins = Math.max(task.pertOptMins ?? 0, Math.round(Number(patch.pertPessDays) * minsPerDayPert));
    }
    if (patch.customFields && typeof patch.customFields === "object") {
      task.customFields = { ...(task.customFields || {}), ...patch.customFields };
    }

    return this.recalcAndPersist(prevSnapshot);
  }

  deleteTask(taskUid) {
    const uid = Number(taskUid);
    const prevSnapshot = this.pushTransaction(`Delete Task`);
    const toRemove = new Set([uid]);
    // Also remove descendants if summary task
    let added = true;
    while (added) {
      added = false;
      for (const t of this.state.tasks) {
        if (t.parentUid && toRemove.has(t.parentUid) && !toRemove.has(t.uid)) {
          toRemove.add(t.uid);
          added = true;
        }
      }
    }
    this.state.tasks = this.state.tasks.filter((t) => !toRemove.has(t.uid));
    this.state.links = this.state.links.filter((l) => !toRemove.has(l.predUid) && !toRemove.has(l.succUid));
    this.state.assignments = this.state.assignments.filter((a) => !toRemove.has(a.taskUid));
    // Renumber sequential IDs and reset auto-WBS
    this.state.tasks.forEach((t, idx) => {
      t.id = idx + 1;
      t.wbs = null;
    });
    return this.recalcAndPersist(prevSnapshot);
  }

  moveTask(taskUid, direction = "up") {
    const uid = Number(taskUid);
    const tasks = this.state.tasks;
    const idx = tasks.findIndex((t) => t.uid === uid);
    if (idx < 0) return this.getResponseState();

    // Determine contiguous block [startIdx .. endIdx] (task + any nested descendants)
    const baseLevel = tasks[idx].outlineLevel || 1;
    let endIdx = idx;
    while (endIdx + 1 < tasks.length && (tasks[endIdx + 1].outlineLevel || 1) > baseLevel) {
      endIdx++;
    }

    const prevSnapshot = this.pushTransaction(`Move Task #${tasks[idx].id} ${direction === "up" ? "Up" : "Down"}`);

    if (direction === "up" && idx > 0) {
      // Find start of preceding block
      let targetIdx = idx - 1;
      while (targetIdx > 0 && (tasks[targetIdx].outlineLevel || 1) > baseLevel) {
        targetIdx--;
      }
      const block = tasks.splice(idx, endIdx - idx + 1);
      tasks.splice(targetIdx, 0, ...block);
    } else if (direction === "down" && endIdx < tasks.length - 1) {
      // Find end of following block
      const nextStart = endIdx + 1;
      const nextLevel = tasks[nextStart].outlineLevel || 1;
      let nextEnd = nextStart;
      while (nextEnd + 1 < tasks.length && (tasks[nextEnd + 1].outlineLevel || 1) > nextLevel) {
        nextEnd++;
      }
      const block = tasks.splice(idx, endIdx - idx + 1);
      tasks.splice(nextEnd - block.length + 1, 0, ...block);
    } else {
      this.undoStack.pop();
      return this.getResponseState();
    }

    tasks.forEach((t, i) => {
      t.id = i + 1;
      t.wbs = null;
    });
    return this.recalcAndPersist(prevSnapshot);
  }

  setBaseline(baselineIndex = 0) {
    const idx = Math.min(10, Math.max(0, Number(baselineIndex) || 0));
    const prevSnapshot = this.pushTransaction(`Set Baseline ${idx === 0 ? "" : idx}`.trim());
    for (const t of this.state.tasks) {
      if (idx === 0) {
        t.baselineStart = t.startDate;
        t.baselineFinish = t.finishDate;
        t.baselineDurationMins = t.durationMins;
        t.baselineCost = t.cost;
        t.baselineWorkMins = t.workMins;
      } else {
        t.baselines = t.baselines || {};
        t.baselines[idx] = {
          start: t.startDate,
          finish: t.finishDate,
          durationMins: t.durationMins,
          cost: t.cost,
          workMins: t.workMins,
        };
      }
    }
    const nowIso = new Date().toISOString();
    this.state.project.activeBaselineIndex = idx;
    if (idx === 0) this.state.project.baselineSavedDate = nowIso;
    this.state.project.baselinesSaved = {
      ...(this.state.project.baselinesSaved || {}),
      [idx]: nowIso,
    };
    return this.recalcAndPersist(prevSnapshot);
  }

  clearBaseline(baselineIndex = 0) {
    const idx = Math.min(10, Math.max(0, Number(baselineIndex) || 0));
    const prevSnapshot = this.pushTransaction(`Clear Baseline ${idx === 0 ? "" : idx}`.trim());
    for (const t of this.state.tasks) {
      if (idx === 0) {
        t.baselineStart = null;
        t.baselineFinish = null;
        t.baselineDurationMins = null;
        t.baselineCost = null;
        t.baselineWorkMins = null;
      } else if (t.baselines) {
        delete t.baselines[idx];
      }
    }
    this.state.project.activeBaselineIndex = idx;
    if (idx === 0) this.state.project.baselineSavedDate = null;
    if (this.state.project.baselinesSaved) {
      delete this.state.project.baselinesSaved[idx];
    }
    return this.recalcAndPersist(prevSnapshot);
  }

  setActiveBaseline(baselineIndex = 0) {
    const idx = Math.min(10, Math.max(0, Number(baselineIndex) || 0));
    this.state.project.activeBaselineIndex = idx;
    return this.recalcAndPersist();
  }

  updateCalendar(calPatch) {
    const prevSnapshot = this.pushTransaction(`Change Working Time`);
    // If editing a specific Resource's personal PTO / vacation exceptions
    if (calPatch.resUid) {
      const res = this.state.resources.find((r) => r.uid === Number(calPatch.resUid));
      if (res) {
        if (calPatch.calUid !== undefined) res.calUid = calPatch.calUid || null;
        if (Array.isArray(calPatch.exceptions)) res.exceptions = calPatch.exceptions;
      }
      return this.recalcAndPersist(prevSnapshot);
    }

    const targetUid = calPatch.calUid || this.state.project.calUid || "cal-standard";
    const cal = this.state.calendars.find((c) => c.calUid === targetUid) ?? this.state.calendars[0];
    if (!cal) return this.getResponseState();
    if (calPatch.name !== undefined) cal.name = String(calPatch.name);
    if (Array.isArray(calPatch.workingDays)) cal.workingDays = calPatch.workingDays.map(Number);
    if (Array.isArray(calPatch.shifts)) cal.shifts = calPatch.shifts;
    if (Array.isArray(calPatch.exceptions)) cal.exceptions = calPatch.exceptions;
    if (calPatch.hoursPerDay !== undefined && targetUid === this.state.project.calUid) {
      this.state.project.hoursPerDay = Number(calPatch.hoursPerDay) || 8;
    }
    return this.recalcAndPersist(prevSnapshot);
  }

  updateResource(resUid, patch) {
    const res = this.state.resources.find((r) => r.uid === Number(resUid));
    if (!res) throw new Error(`Resource ${resUid} not found`);
    const prevSnapshot = this.pushTransaction(`Edit Resource #${res.id}`);
    if (patch.name !== undefined) res.name = String(patch.name);
    if (patch.initials !== undefined) res.initials = String(patch.initials);
    if (patch.group !== undefined) res.group = String(patch.group);
    if (patch.type !== undefined) res.type = Number(patch.type);
    if (patch.maxUnits !== undefined) res.maxUnits = Number(patch.maxUnits);
    if (patch.stdRate !== undefined) res.stdRate = Number(patch.stdRate);
    if (patch.ovtRate !== undefined) res.ovtRate = Number(patch.ovtRate);
    if (patch.costPerUse !== undefined) res.costPerUse = Number(patch.costPerUse);
    if (patch.calUid !== undefined) res.calUid = patch.calUid || null;
    if (Array.isArray(patch.exceptions)) res.exceptions = patch.exceptions;
    if (patch.rateTables && typeof patch.rateTables === "object") {
      res.rateTables = res.rateTables || {};
      for (const [k, v] of Object.entries(patch.rateTables)) {
        res.rateTables[k] = {
          ...(res.rateTables[k] || {}),
          stdRate: Number(v.stdRate ?? 0),
          ovtRate: Number(v.ovtRate ?? 0),
          costPerUse: Number(v.costPerUse ?? 0),
        };
        if (String(k) === "0") {
          res.stdRate = res.rateTables[k].stdRate;
          res.ovtRate = res.rateTables[k].ovtRate;
          res.costPerUse = res.rateTables[k].costPerUse;
        }
      }
    }
    return this.recalcAndPersist(prevSnapshot);
  }

  updateAssignment(assnUid, patch) {
    const assn = this.state.assignments.find((a) => a.uid === Number(assnUid));
    if (!assn) throw new Error(`Assignment ${assnUid} not found`);
    const prevSnapshot = this.pushTransaction(`Edit Assignment`);
    const task = this.state.tasks.find((t) => t.uid === assn.taskUid);

    if (patch.resUid !== undefined && patch.resUid) {
      assn.resUid = Number(patch.resUid);
    }
    if (patch.units !== undefined) {
      assn.units = Math.max(0.05, Number(patch.units));
      if (!assn.dailyWorkOverrides && task) {
        const solved = solveWorkTriangle({
          taskType: task.type ?? PjTaskFixedType.pjFixedUnits,
          durationMins: task.durationMins || 480,
          units: assn.units,
          workMins: assn.workMins ?? (task.durationMins || 480) * assn.units,
          editedField: "units",
        });
        assn.workMins = solved.workMins;
        task.durationMins = solved.durationMins;
      }
    }
    if (patch.workMins !== undefined) {
      assn.workMins = Math.max(0, Number(patch.workMins));
      assn.dailyWorkOverrides = null;
    }
    if (patch.workContour !== undefined) {
      assn.workContour = Number(patch.workContour);
      if (assn.workContour !== PjWorkContourType.pjContour) {
        assn.dailyWorkOverrides = null;
      }
    }
    if (patch.costRateTable !== undefined) {
      assn.costRateTable = Number(patch.costRateTable);
    }
    if (patch.dailyWorkHours && typeof patch.dailyWorkHours === "object") {
      // Seed overrides with current daily contoured minutes so unedited days retain their hours
      const baseDaily = { ...(assn.dailyWorkMins || {}), ...(assn.dailyWorkOverrides || {}) };
      for (const [dayKey, hrs] of Object.entries(patch.dailyWorkHours)) {
        baseDaily[dayKey] = Math.max(0, Math.round(Number(hrs || 0) * 60));
      }
      assn.dailyWorkOverrides = baseDaily;
      assn.workContour = PjWorkContourType.pjContour;
      assn.workMins = Object.values(baseDaily).reduce((s, m) => s + m, 0);
    }

    return this.recalcAndPersist(prevSnapshot);
  }

  addResource(payload = {}) {
    const prevSnapshot = this.pushTransaction(`Add Resource`);
    const maxUid = this.state.resources.reduce((m, r) => Math.max(m, r.uid), 100);
    const maxId = this.state.resources.reduce((m, r) => Math.max(m, r.id), 0);
    const uid = maxUid + 1;
    const id = maxId + 1;
    const name = payload.name || `Resource ${id}`;
    this.state.resources.push({
      uid,
      id,
      name,
      initials: payload.initials || name.slice(0, 2).toUpperCase(),
      group: payload.group || "Engineering",
      type: Number(payload.type ?? 0),
      maxUnits: Number(payload.maxUnits ?? 1.0),
      stdRate: Number(payload.stdRate ?? 125),
      ovtRate: Number(payload.ovtRate ?? 180),
      costPerUse: Number(payload.costPerUse ?? 0),
      canLevel: true,
    });
    return this.recalcAndPersist(prevSnapshot);
  }

  listSavedProjects() {
    this.saveCurrentProjectSnapshot();
    if (!this.db) {
      return Array.from(this.memSavedProjects.values())
        .map(({ projUid, name, updatedAt }) => ({ projUid, name, updatedAt }))
        .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
    }
    return this.db.prepare("SELECT PROJ_UID AS projUid, PROJ_NAME AS name, UPDATED_AT AS updatedAt FROM MSP_SAVED_PROJECTS ORDER BY UPDATED_AT DESC").all();
  }

  saveCurrentProjectSnapshot() {
    const p = this.state.project;
    const updatedAt = new Date().toISOString();
    const stateJson = JSON.stringify(this.state);
    if (!this.db) {
      this.memSavedProjects.set(p.projUid, { projUid: p.projUid, name: p.name, updatedAt, stateJson });
      return;
    }
    const stmt = this.db.prepare(`
      INSERT INTO MSP_SAVED_PROJECTS (PROJ_UID, PROJ_NAME, UPDATED_AT, STATE_JSON)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(PROJ_UID) DO UPDATE SET
        PROJ_NAME = excluded.PROJ_NAME,
        UPDATED_AT = excluded.UPDATED_AT,
        STATE_JSON = excluded.STATE_JSON
    `);
    stmt.run(p.projUid, p.name, updatedAt, stateJson);
  }

  loadSavedProject(projUid) {
    if (!this.db) {
      const row = this.memSavedProjects.get(projUid);
      if (!row) throw new Error(`Project ${projUid} not found`);
      this.state = JSON.parse(row.stateJson);
      return this.recalcAndPersist();
    }
    const row = this.db.prepare("SELECT STATE_JSON FROM MSP_SAVED_PROJECTS WHERE PROJ_UID = ?").get(projUid);
    if (!row) throw new Error(`Project ${projUid} not found`);
    this.state = JSON.parse(row.STATE_JSON);
    return this.recalcAndPersist();
  }

  static createEmptyWorkspace({ name = "My Project", startDate } = {}) {
    const tmp = new ProjectStore(":memory:", { skipSeed: true, skipSqlite: true });
    const projUid = `proj-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
    const todayIso = `${new Date().toISOString().slice(0, 10)}T08:00:00.000Z`;
    const start = startDate ? `${startDate.slice(0, 10)}T08:00:00.000Z` : todayIso;
    const base = tmp.createSeedProject();
    tmp.state = {
      ...base,
      project: {
        ...base.project,
        projUid,
        name,
        title: name,
        author: "",
        manager: "",
        company: "",
        startDate: start,
        statusDate: start,
        currentDate: start,
        baselineSavedDate: null,
        baselinesSaved: {},
      },
      customColumns: [],
      resources: [],
      tasks: [],
      links: [],
      assignments: [],
    };
    tmp.state = recalculateProject(tmp.state);
    return tmp;
  }

  createNewProject({ name = "New Project", startDate } = {}) {
    this.saveCurrentProjectSnapshot();
    const empty = ProjectStore.createEmptyWorkspace({ name, startDate });
    this.state = empty.state;
    this.recalcAndPersist();
    this.saveCurrentProjectSnapshot();
    return this.state;
  }

  importProjectContent({ content, fileName = "Imported.xml" }) {
    this.saveCurrentProjectSnapshot();
    const parsed = parseMspdiXmlOrCsv(content, fileName);
    const seed = this.createSeedProject();
    const projUid = `proj-${Date.now()}`;
    this.state = {
      ...seed,
      project: {
        ...seed.project,
        projUid,
        name: parsed.name || "Imported Project",
        title: parsed.name || "Imported Project",
        startDate: parsed.startDate || seed.project.startDate,
      },
      tasks: parsed.tasks.length > 0 ? parsed.tasks : seed.tasks,
      links: parsed.links,
      resources: parsed.resources.length > 0 ? parsed.resources : seed.resources,
      assignments: parsed.assignments,
    };
    this.recalcAndPersist();
    this.saveCurrentProjectSnapshot();
    return this.state;
  }

  addTask(payload) {
    const prevSnapshot = this.pushTransaction(`Add Task`);
    const minsPerDay = (this.state.project.hoursPerDay || 8) * 60;
    const maxUid = this.state.tasks.reduce((m, t) => Math.max(m, t.uid), 0);
    const maxId = this.state.tasks.reduce((m, t) => Math.max(m, t.id), 0);
    const uid = maxUid + 1;
    const id = maxId + 1;
    const parentUid = payload.parentUid ? Number(payload.parentUid) : null;
    const parent = parentUid ? this.state.tasks.find((t) => t.uid === parentUid) : null;
    const outlineLevel = parent ? (parent.outlineLevel || 1) + 1 : 1;
    const durMins = Math.max(0, Math.round((Number(payload.durationDays) ?? 1) * minsPerDay));

    const newTask = {
      uid,
      id,
      name: payload.name || `New Task ${id}`,
      outlineLevel,
      parentUid,
      durationMins: durMins,
      isMilestone: durMins === 0,
      priority: Number(payload.priority ?? 500),
      type: Number(payload.type ?? PjTaskFixedType.pjFixedUnits),
      isEffortDriven: Boolean(payload.isEffortDriven),
      isManual: Boolean(payload.isManual),
      constraintType: Number(payload.constraintType ?? PjConstraint.pjASAP),
      constraintDate: payload.constraintDate || null,
      deadline: payload.deadline || null,
      percentComplete: Number(payload.percentComplete ?? 0),
      fixedCost: Number(payload.fixedCost ?? 0),
      sprintUid: Number(payload.sprintUid ?? 1),
      boardColumnUid: Number(payload.boardColumnUid ?? 1),
      notes: payload.notes || "",
    };

    this.state.tasks.push(newTask);

    if (payload.predUid) {
      const maxLinkUid = this.state.links.reduce((m, l) => Math.max(m, l.uid), 0);
      this.state.links.push({
        uid: maxLinkUid + 1,
        predUid: Number(payload.predUid),
        succUid: uid,
        type: Number(payload.linkType ?? PjTaskLinkType.pjFinishToStart),
        lagMins: Math.round((Number(payload.lagDays) || 0) * minsPerDay),
      });
    }

    if (payload.resUid) {
      const maxAssnUid = this.state.assignments.reduce((m, a) => Math.max(m, a.uid), 0);
      const units = Number(payload.units ?? 1.0);
      this.state.assignments.push({
        uid: maxAssnUid + 1,
        taskUid: uid,
        resUid: Number(payload.resUid),
        units,
        workMins: Math.round(durMins * units),
        workContour: Number(payload.workContour ?? PjWorkContourType.pjFlat),
      });
    }

    return this.recalcAndPersist(prevSnapshot);
  }

  addOrRemoveLink({ predUid, succUid, type = PjTaskLinkType.pjFinishToStart, lagDays = 0, action = "add" }) {
    const prevSnapshot = this.pushTransaction(action === "remove" ? `Unlink Tasks` : `Link Tasks`);
    const minsPerDay = (this.state.project.hoursPerDay || 8) * 60;
    if (action === "remove") {
      this.state.links = this.state.links.filter(
        (l) => !(l.predUid === Number(predUid) && l.succUid === Number(succUid))
      );
    } else {
      const maxUid = this.state.links.reduce((m, l) => Math.max(m, l.uid), 0);
      this.state.links.push({
        uid: maxUid + 1,
        predUid: Number(predUid),
        succUid: Number(succUid),
        type: Number(type),
        lagMins: Math.round(Number(lagDays) * minsPerDay),
      });
    }
    return this.recalcAndPersist(prevSnapshot);
  }

  levelAllResources(options = {}) {
    const prevSnapshot = this.pushTransaction(`Level Resources`);
    const leveled = levelResources(this.state, options);
    this.state = leveled;
    this.changedCells = this.computeChangeDiff(prevSnapshot, this.state);
    this.syncToSqlite();
    return this.getResponseState();
  }

  clearLeveling() {
    const prevSnapshot = this.pushTransaction(`Clear Leveling`);
    for (const t of this.state.tasks) {
      t.levelingDelayMins = 0;
      t.preleveledStart = null;
      t.preleveledFinish = null;
    }
    return this.recalcAndPersist(prevSnapshot);
  }

  addColumn({ mode = "builtin", fieldKey, label, dataType = "text", formula = "" } = {}) {
    const prevSnapshot = this.pushTransaction(`Add Column`);
    this.state.customColumns = this.state.customColumns || [];
    if (mode === "builtin") {
      if (!this.state.customColumns.some((c) => c.id === fieldKey)) {
        this.state.customColumns.push({
          id: fieldKey,
          mode: "builtin",
          fieldKey,
          label: label || fieldKey,
          dataType,
        });
      }
    } else {
      const idx = this.state.customColumns.filter((c) => c.mode === "custom").length + 1;
      const typePrefix = dataType.charAt(0).toUpperCase() + dataType.slice(1);
      const colId = `${dataType}_${Date.now()}`;
      this.state.customColumns.push({
        id: colId,
        mode: "custom",
        mspField: `${typePrefix}${idx}`,
        label: label || `${typePrefix}${idx}`,
        dataType,
        formula: formula || "",
      });
    }
    return this.recalcAndPersist(prevSnapshot);
  }

  removeColumn(colId) {
    const prevSnapshot = this.pushTransaction(`Hide Column`);
    this.state.customColumns = (this.state.customColumns || []).filter((c) => c.id !== colId);
    return this.recalcAndPersist(prevSnapshot);
  }

  applyPertDurations({ opt = 1, exp = 4, pess = 1, applyToDuration = true } = {}) {
    const prevSnapshot = this.pushTransaction(applyToDuration ? "Apply PERT Weighted Durations" : "Update PERT Weights");
    this.state.project.pertWeights = {
      opt: Math.max(0, Number(opt ?? 1)),
      exp: Math.max(0, Number(exp ?? 4)),
      pess: Math.max(0, Number(pess ?? 1)),
    };
    const recalced = recalculateProject(this.state);
    this.state = recalced;

    if (applyToDuration) {
      for (const t of this.state.tasks) {
        if (t.isSummary || t.isMilestone || t.isActive === false) continue;
        const expected = Math.max(0, Number(t.pertExpectedMins ?? t.durationMins));
        const taskAssns = this.state.assignments.filter((a) => a.taskUid === t.uid);
        for (const a of taskAssns) {
          const solved = solveWorkTriangle({
            taskType: t.type ?? PjTaskFixedType.pjFixedUnits,
            durationMins: expected,
            units: a.units,
            workMins: a.workMins ?? expected * a.units,
            editedField: "duration",
          });
          a.units = solved.units;
          a.workMins = solved.workMins;
        }
        t.durationMins = expected;
      }
    }

    return this.recalcAndPersist(prevSnapshot);
  }

  updateProjectInfo(patch = {}) {
    const prevSnapshot = this.pushTransaction(`Edit Project Information`);
    const p = this.state.project;
    if (patch.name !== undefined && patch.name.trim()) {
      p.name = String(patch.name).trim();
      p.title = p.name;
    }
    if (patch.manager !== undefined) p.manager = String(patch.manager);
    if (patch.company !== undefined) p.company = String(patch.company);
    if (patch.startDate !== undefined && patch.startDate) {
      p.startDate = patch.startDate.includes("T") ? patch.startDate : `${patch.startDate.slice(0, 10)}T08:00:00.000Z`;
    }
    if (patch.statusDate !== undefined && patch.statusDate) {
      p.statusDate = patch.statusDate.includes("T") ? patch.statusDate : `${patch.statusDate.slice(0, 10)}T17:00:00.000Z`;
    }
    if (patch.hoursPerDay !== undefined) p.hoursPerDay = Math.max(1, Number(patch.hoursPerDay) || 8);
    if (patch.multipleCriticalPaths !== undefined) p.multipleCriticalPaths = Boolean(patch.multipleCriticalPaths);
    if (patch.criticalSlackLimitDays !== undefined) {
      p.criticalSlackLimitMins = Math.max(0, Math.round(Number(patch.criticalSlackLimitDays || 0) * (p.hoursPerDay || 8) * 60));
    }
    if (patch.earnedValueMethod !== undefined) p.earnedValueMethod = Number(patch.earnedValueMethod) || 0;
    return this.recalcAndPersist(prevSnapshot);
  }

  addRecurringTask({
    name = "Weekly Architecture Sync",
    frequency = "weekly", // "weekly" | "biweekly" | "daily"
    dayOfWeek = 1, // 1 = Monday .. 5 = Friday
    occurrences = 4,
    durationDays = 0.5,
    resUid = null,
  } = {}) {
    const prevSnapshot = this.pushTransaction(`Insert Recurring Task`);
    const minsPerDay = (this.state.project.hoursPerDay || 8) * 60;
    let maxUid = this.state.tasks.reduce((m, t) => Math.max(m, t.uid), 0);
    let maxId = this.state.tasks.reduce((m, t) => Math.max(m, t.id), 0);
    let maxAssnUid = this.state.assignments.reduce((m, a) => Math.max(m, a.uid), 0);

    const summaryUid = ++maxUid;
    const summaryId = ++maxId;
    this.state.tasks.push({
      uid: summaryUid,
      id: summaryId,
      name: `${name} (Recurring Series)`,
      outlineLevel: 1,
      parentUid: null,
      durationMins: minsPerDay,
      priority: 500,
      type: PjTaskFixedType.pjFixedUnits,
      constraintType: PjConstraint.pjASAP,
      percentComplete: 0,
      fixedCost: 0,
      sprintUid: 1,
      boardColumnUid: 1,
      isRecurringSummary: true,
    });

    // Find first matching weekday >= project.startDate
    const cur = new Date(this.state.project.startDate);
    cur.setUTCHours(8, 0, 0, 0);
    const targetDow = Number(dayOfWeek ?? 1);
    if (frequency !== "daily") {
      while (cur.getUTCDay() !== targetDow) {
        cur.setUTCDate(cur.getUTCDate() + 1);
      }
    }

    const count = Math.min(24, Math.max(1, Number(occurrences) || 4));
    const durMins = Math.max(0, Math.round((Number(durationDays) ?? 0.5) * minsPerDay));
    const stepDays = frequency === "biweekly" ? 14 : frequency === "daily" ? 1 : 7;

    for (let i = 1; i <= count; i++) {
      const occDateIso = cur.toISOString();
      const childUid = ++maxUid;
      const childId = ++maxId;
      this.state.tasks.push({
        uid: childUid,
        id: childId,
        name: `${name} #${i}`,
        outlineLevel: 2,
        parentUid: summaryUid,
        durationMins: durMins,
        isMilestone: durMins === 0,
        priority: 500,
        type: PjTaskFixedType.pjFixedUnits,
        constraintType: PjConstraint.pjSNET,
        constraintDate: occDateIso,
        percentComplete: 0,
        fixedCost: 0,
        sprintUid: 1,
        boardColumnUid: 1,
        isRecurring: true,
      });

      if (resUid) {
        this.state.assignments.push({
          uid: ++maxAssnUid,
          taskUid: childUid,
          resUid: Number(resUid),
          units: 1.0,
          workMins: durMins,
          workContour: PjWorkContourType.pjFlat,
          costRateTable: 0,
        });
      }

      cur.setUTCDate(cur.getUTCDate() + stepDays);
    }

    return this.recalcAndPersist(prevSnapshot);
  }

  resetSeed() {
    this.undoStack = [];
    this.redoStack = [];
    this.lastActionLabel = "";
    this.state = this.createSeedProject();
    this.state = recalculateProject(this.state);
    for (const t of this.state.tasks) {
      t.baselineStart = t.startDate;
      t.baselineFinish = t.finishDate;
      t.baselineDurationMins = t.durationMins;
      if (t.baselineCost == null) t.baselineCost = t.cost;
      t.baselineWorkMins = t.workMins;
    }
    return this.recalcAndPersist();
  }
}
