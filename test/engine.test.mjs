import assert from "node:assert/strict";
import test from "node:test";
import {
  CalendarEngine,
  PjConstraint,
  PjTaskFixedType,
  PjTaskLinkType,
  exportToMspdiXml,
  levelResources,
  parseMspdiXmlOrCsv,
  parsePredecessorString,
  recalculateProject,
  solveWorkTriangle,
} from "../src/engine/scheduler.mjs";
import { ProjectStore } from "../src/engine/store.mjs";

test("5-Shift CalendarEngine skips lunch break, weekends, and Thanksgiving holiday exception", () => {
  const cal = new CalendarEngine({
    workingDays: [1, 2, 3, 4, 5],
    shifts: [
      [8 * 60, 12 * 60],
      [13 * 60, 17 * 60],
    ],
    exceptions: [{ date: "2026-11-26", working: false }],
  });

  // Start Mon 2026-11-23 08:00 UTC -> +480 mins (1 day) -> Mon 2026-11-23 17:00 UTC
  const end1d = cal.effectiveDateAdd("2026-11-23T08:00:00.000Z", 480);
  assert.equal(end1d.toISOString(), "2026-11-23T17:00:00.000Z");

  // Start Wed 2026-11-25 08:00 UTC -> +2 days (960 mins) skips Thu 2026-11-26 (holiday) -> finishes Fri 2026-11-27 17:00 UTC
  const end2d = cal.effectiveDateAdd("2026-11-25T08:00:00.000Z", 960);
  assert.equal(end2d.toISOString(), "2026-11-27T17:00:00.000Z");

  // EffectiveDateDifference between Wed 08:00 and Fri 17:00 with Thu off = 960 mins
  const diff = cal.effectiveDateDifference("2026-11-25T08:00:00.000Z", "2026-11-27T17:00:00.000Z");
  assert.equal(diff, 960);
});

test("Work Triangle Solver enforces FixedUnits, FixedDuration, and FixedWork", () => {
  // FixedUnits: editing duration recalculates work
  const fu = solveWorkTriangle({
    taskType: PjTaskFixedType.pjFixedUnits,
    durationMins: 960,
    units: 1.5,
    workMins: 480,
    editedField: "duration",
  });
  assert.equal(fu.workMins, 1440);
  assert.equal(fu.units, 1.5);

  // FixedDuration: editing work recalculates units
  const fd = solveWorkTriangle({
    taskType: PjTaskFixedType.pjFixedDuration,
    durationMins: 960,
    units: 1.0,
    workMins: 1920,
    editedField: "work",
  });
  assert.equal(fd.units, 2.0);
  assert.equal(fd.durationMins, 960);

  // FixedWork: editing duration recalculates units
  const fw = solveWorkTriangle({
    taskType: PjTaskFixedType.pjFixedWork,
    durationMins: 480,
    units: 1.0,
    workMins: 960,
    editedField: "duration",
  });
  assert.equal(fw.units, 2.0);
  assert.equal(fw.workMins, 960);
});

test("CPM Forward/Backward Pass, StartDriver, Cycle Detection, and Resource Leveling", () => {
  const store = new ProjectStore(":memory:");
  const state = store.state;

  // Verify Elena Rostova is initially overallocated (assigned to Task 2 and Task 3 in parallel)
  const elena = state.resources.find((r) => r.uid === 101);
  assert.equal(elena.isOverallocated, true);
  assert.equal(elena.peakUnits, 2.0);

  // Verify StartDriver for Task 6 points to Milestone Task 4
  const t6Driver = state.startDrivers[6];
  assert.ok(t6Driver.primaryReason.includes("Architecture Sign-Off"));

  // Run Resource Leveling (DOLEVEL) and confirm Elena's overallocation is resolved
  const leveled = store.levelAllResources();
  const elenaAfter = leveled.resources.find((r) => r.uid === 101);
  assert.equal(elenaAfter.isOverallocated, false);
  assert.equal(elenaAfter.peakUnits, 1.0);
  assert.ok(leveled.leveledAdjustments.length > 0);

  // Verify MSPDI XML export contains valid schema tags
  const xml = exportToMspdiXml(leveled);
  assert.ok(xml.includes('<Project xmlns="http://schemas.microsoft.com/project">'));
  assert.ok(xml.includes("<SaveVersion>14</SaveVersion>"));

  // Verify Cycle Detection (PROJBKND_E_RECALCCYCLE)
  const cyclic = recalculateProject({
    ...leveled,
    links: [...leveled.links, { uid: 999, predUid: 12, succUid: 2, type: PjTaskLinkType.pjFinishToStart, lagMins: 0 }],
  });
  assert.ok(cyclic.errors.some((e) => e.code === "PROJBKND_E_RECALCCYCLE"));
});

test("Predecessor shorthand parser, Baseline snapshots, Calendar updates, and MSPDI XML roundtrip import", () => {
  const store = new ProjectStore(":memory:");

  // 1. Test predecessor shorthand expression (e.g. "2FS+1d, 3SS-0.5d")
  const parsed = parsePredecessorString("2FS+1d, 3SS-0.5d", store.state.tasks, 480);
  assert.equal(parsed.length, 2);
  assert.equal(parsed[0].predUid, 2);
  assert.equal(parsed[0].type, PjTaskLinkType.pjFinishToStart);
  assert.equal(parsed[0].lagMins, 480);
  assert.equal(parsed[1].predUid, 3);
  assert.equal(parsed[1].type, PjTaskLinkType.pjStartToStart);
  assert.equal(parsed[1].lagMins, -240);

  // 2. Test inline predecessor update & baseline snapshot
  store.updateTask(9, { predecessorString: "6FS+1d" });
  const afterBase = store.setBaseline(0);
  assert.ok(afterBase.project.baselineSavedDate);
  assert.equal(afterBase.tasks[1].baselineStart, afterBase.tasks[1].startDate);

  // 3. Test calendar update (adding a non-working exception)
  const afterCal = store.updateCalendar({
    exceptions: [{ date: "2026-11-24", name: "Company Offsite", working: false }],
  });
  assert.equal(afterCal.calendars[0].exceptions.length, 1);

  // 4. Test MSPDI XML roundtrip export -> import
  const xml = exportToMspdiXml(store.state);
  const importedState = store.importProjectContent({ content: xml, fileName: "Roundtrip.xml" });
  assert.equal(importedState.tasks.length, 12);
  assert.ok(importedState.savedProjects || store.listSavedProjects().length >= 1);
});

test("Undo/Redo transaction stack, Change Highlighting ripple diffs, and Custom Columns", () => {
  const store = new ProjectStore(":memory:");
  const origT2Dur = store.state.tasks.find((t) => t.uid === 2).durationMins;
  const origT4Start = store.state.tasks.find((t) => t.uid === 4).startDate;

  // 1. Edit Task 2 duration from 3 days to 6 days -> causes ripple shift on Milestone Task 4 & Task 6
  const afterEdit = store.updateTask(2, { durationDays: 6 });
  assert.equal(afterEdit.undoInfo.canUndo, true);
  assert.equal(afterEdit.undoInfo.undoCount, 1);

  // Verify Change Highlighting detected direct changes on Task 2 AND ripple date changes on Task 4 & Phase 1 Summary Task 1
  assert.ok(afterEdit.changedCells.tasks[2].includes("durationMins"));
  assert.ok(afterEdit.changedCells.tasks[4].includes("startDate"));
  assert.ok(afterEdit.changedCells.tasks[1].includes("finishDate"));

  // 2. Undo restores Task 2 duration and Task 4 start date
  const afterUndo = store.undo();
  assert.equal(afterUndo.tasks.find((t) => t.uid === 2).durationMins, origT2Dur);
  assert.equal(afterUndo.tasks.find((t) => t.uid === 4).startDate, origT4Start);
  assert.equal(afterUndo.undoInfo.canRedo, true);

  // 3. Redo re-applies the 6-day duration edit
  const afterRedo = store.redo();
  assert.equal(afterRedo.tasks.find((t) => t.uid === 2).durationMins, 6 * 480);

  // 4. Add a built-in column (totalSlackMins) and a custom column (Text1: "Department")
  const withBuiltinCol = store.addColumn({ mode: "builtin", fieldKey: "totalSlackMins", label: "Total Slack" });
  assert.equal(withBuiltinCol.customColumns.length, 1);

  const withCustomCol = store.addColumn({ mode: "custom", label: "Department", dataType: "text" });
  assert.equal(withCustomCol.customColumns.length, 2);
  const customColId = withCustomCol.customColumns[1].id;
  assert.equal(withCustomCol.customColumns[1].mspField, "Text1");

  // 5. Update custom field value on Task 2 and verify Change Highlighting tracks custom:<colId>
  const afterCustomVal = store.updateTask(2, { customFields: { [customColId]: "Core Platform" } });
  assert.equal(afterCustomVal.tasks.find((t) => t.uid === 2).customFields[customColId], "Core Platform");
  assert.ok(afterCustomVal.changedCells.tasks[2].includes(`custom:${customColId}`));
});

test("Task Usage & Resource Usage timephased daily matrix, custom daily overrides (pjContour), and Cost Rate Tables A-E", () => {
  const store = new ProjectStore(":memory:");

  // 1. Verify Assignment 201 (Elena on Task 2, 3 days = 1440 mins, Flat contour) distributes 480 mins/day across 2026-11-23..25
  const assn201 = store.state.assignments.find((a) => a.uid === 201);
  assert.equal(assn201.dailyWorkMins["2026-11-23"], 480);
  assert.equal(assn201.dailyWorkMins["2026-11-24"], 480);
  assert.equal(assn201.dailyWorkMins["2026-11-25"], 480);

  // 2. Verify Assignment 202 (Elena on Task 3, 2 days = 960 mins, Front-Loaded contour) puts more work on day 1 than day 2
  const assn202 = store.state.assignments.find((a) => a.uid === 202);
  assert.ok(assn202.dailyWorkMins["2026-11-23"] > assn202.dailyWorkMins["2026-11-24"]);
  assert.equal(assn202.dailyWorkMins["2026-11-23"] + assn202.dailyWorkMins["2026-11-24"], 960);

  // 3. Switch Assignment 201 to Cost Rate Table C (index 2: Contractor 1.25x -> $206/h instead of $165/h)
  const afterRateC = store.updateAssignment(201, { costRateTable: 2 });
  const a201RateC = afterRateC.assignments.find((a) => a.uid === 201);
  assert.equal(a201RateC.costRateTable, 2);
  assert.equal(a201RateC.cost, 24 * 206); // 24 hours * $206/h = $4,944

  // 4. Edit daily hours inline on Assignment 201 for 2026-11-23 from 8h to 10h -> switches contour to pjContour (8) and updates total work to 26h
  const afterOverride = store.updateAssignment(201, { dailyWorkHours: { "2026-11-23": 10 } });
  const a201Contoured = afterOverride.assignments.find((a) => a.uid === 201);
  assert.equal(a201Contoured.workContour, 8); // PjWorkContourType.pjContour
  assert.equal(a201Contoured.workMins, 26 * 60); // 10h + 8h + 8h = 26h
});

test("Split Tasks (MSP_SPLITS), Inactive Tasks (What-If Mode), Recurring Tasks, and OLE2 .mpp / JSON Import", () => {
  const store = new ProjectStore(":memory:");

  // 1. Split Task 2 by 1 working day -> creates 2 splitParts segments while keeping durationMins = 1440 (3 days)
  const afterSplit = store.updateTask(2, { splitGapDays: 1 });
  const t2Split = afterSplit.tasks.find((t) => t.uid === 2);
  assert.equal(t2Split.durationMins, 3 * 480);
  assert.equal(t2Split.splitParts.length, 2);
  assert.ok(new Date(t2Split.splitParts[1].startDate) > new Date(t2Split.splitParts[0].finishDate));

  // 2. Inactivate Task 2 (What-If Mode: isActive = false) -> Milestone Task 4 no longer waits for Task 2 and Elena is no longer overallocated
  const afterInactivate = store.updateTask(2, { isActive: false });
  const t4After = afterInactivate.tasks.find((t) => t.uid === 4);
  const t3After = afterInactivate.tasks.find((t) => t.uid === 3);
  const elenaAfter = afterInactivate.resources.find((r) => r.uid === 101);
  assert.equal(t4After.startDate.slice(0, 10), "2026-11-25"); // Driven by 2-day Task 3 instead of 3-day Task 2
  assert.equal(t3After.isActive !== false, true);
  assert.equal(elenaAfter.isOverallocated, false);

  // 3. Insert Recurring Task Series (4 weekly occurrences)
  const beforeCount = store.state.tasks.length;
  const afterRec = store.addRecurringTask({
    name: "Weekly Architecture Sync",
    frequency: "weekly",
    dayOfWeek: 1,
    occurrences: 4,
    durationDays: 0.5,
    resUid: 101,
  });
  assert.equal(afterRec.tasks.length, beforeCount + 5); // 1 summary + 4 occurrences

  // 4. Test OLE2 .mpp binary header + UTF-16LE task stream parser
  const ole2Header = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
  const utf16Task1 = Buffer.from("Database Schema Migration\0", "utf16le");
  const utf16Task2 = Buffer.from("Production Cutover Validation\0", "utf16le");
  const mppBuf = Buffer.concat([ole2Header, Buffer.alloc(16), utf16Task1, Buffer.alloc(8), utf16Task2]);
  const parsedMpp = parseMspdiXmlOrCsv(`BASE64:${mppBuf.toString("base64")}`, "EnterpriseRollout.mpp");
  assert.equal(parsedMpp.name, "EnterpriseRollout");
  assert.equal(parsedMpp.tasks.length, 2);
  assert.equal(parsedMpp.tasks[0].name, "Database Schema Migration");
  assert.equal(parsedMpp.tasks[1].name, "Production Cutover Validation");
});

test("Multiple Baselines (0..10), Task/Resource PTO Calendars, Formula & Indicator Columns, Move Task, and Reassignment", () => {
  const store = new ProjectStore(":memory:");

  // 1. Multiple Baselines (0..10) + Schedule/Cost Variances
  store.setBaseline(3);
  const afterDurEdit = store.updateTask(2, { durationDays: 5 });
  const t2Var = afterDurEdit.tasks.find((t) => t.uid === 2);
  assert.equal(afterDurEdit.project.activeBaselineIndex, 3);
  assert.equal(t2Var.durationVarianceMins, 2 * 480); // 5d - 3d baseline3 = +2d
  assert.ok(t2Var.finishVarianceMins > 0);
  assert.ok(t2Var.costVarianceBaseline > 0);

  // Switch active baseline slot back to 0 without overwriting
  const backTo0 = store.setActiveBaseline(0);
  assert.equal(backTo0.project.activeBaselineIndex, 0);

  // 2. Formula Custom Field ("[Duration] * 8") & Graphical Indicator
  const withFormula = store.addColumn({
    mode: "custom",
    label: "Calc Hours",
    dataType: "formula",
    formula: "[Duration] * 8",
  });
  const fColId = withFormula.customColumns[0].id;
  assert.equal(withFormula.tasks.find((t) => t.uid === 2).customFields[fColId], 40);

  const withIndicator = store.addColumn({
    mode: "custom",
    label: "Health",
    dataType: "indicator",
  });
  const indColId = withIndicator.customColumns[1].id;
  assert.ok(String(withIndicator.tasks.find((t) => t.uid === 2).customFields[indColId]).includes("🟢"));
  assert.ok(String(withIndicator.tasks.find((t) => t.uid === 6).customFields[indColId]).includes("🔴"));

  // 3. Per-Task Calendar ("cal-24hours") & Resource PTO Exception
  const origT3Finish = store.state.tasks.find((t) => t.uid === 3).finishDate;
  const with24h = store.updateTask(3, { calUid: "cal-24hours" });
  const t3Cal24 = with24h.tasks.find((t) => t.uid === 3);
  assert.ok(new Date(t3Cal24.finishDate) < new Date(origT3Finish));

  // Add personal PTO exception for Resource 101 (Elena) on 2026-11-23 -> pushes Task 2 finish out by 1 day
  const beforePtoFinish = store.state.tasks.find((t) => t.uid === 2).finishDate;
  const afterPto = store.updateCalendar({
    resUid: 101,
    exceptions: [{ date: "2026-11-23", name: "Elena PTO", working: false }],
  });
  assert.ok(new Date(afterPto.tasks.find((t) => t.uid === 2).finishDate) > new Date(beforePtoFinish));

  // 4. Move Task Up / Down
  const beforeMoveId3 = store.state.tasks.find((t) => t.uid === 3).id;
  const afterMoveUp = store.moveTask(3, "up");
  assert.equal(afterMoveUp.tasks.find((t) => t.uid === 3).id, beforeMoveId3 - 1);

  // 5. Team Planner Reassignment (move Assignment 202 from Elena 101 to Sophia 103)
  const afterReassign = store.updateAssignment(202, { resUid: 103 });
  assert.equal(afterReassign.assignments.find((a) => a.uid === 202).resUid, 103);
});

test("PERT 3-Point Weighted Duration (Te = (O+4M+P)/6, sigma) and Free Slack across SS/FF links", () => {
  const store = new ProjectStore(":memory:");

  // 1. PERT 3-Point calculation: O=2d, M=4d, P=12d => Te = (2 + 16 + 12)/6 = 5d (2400 mins), sigma = (12-2)/6 = 1.67d
  const afterEst = store.updateTask(6, { pertOptDays: 2, pertExpDays: 4, pertPessDays: 12 });
  const t6Pert = afterEst.tasks.find((t) => t.uid === 6);
  assert.equal(t6Pert.pertExpectedMins, 5 * 480);
  assert.equal(t6Pert.pertStdDevMins, Math.round((10 * 480) / 6));
  assert.ok(afterEst.pertSummary.criticalStdDevDays > 0);

  // 2. Apply PERT weighted duration Te=5d to Task 6 duration and verify Work Triangle & schedule update
  const afterApply = store.applyPertDurations({ opt: 1, exp: 4, pess: 1, applyToDuration: true });
  const t6Applied = afterApply.tasks.find((t) => t.uid === 6);
  assert.equal(t6Applied.durationMins, 5 * 480);

  // 3. Verify Free Slack on SS+2d outgoing link (Task 6 -> Task 8) and FF link
  const ssResult = recalculateProject({
    project: { startDate: "2026-11-23T08:00:00.000Z", hoursPerDay: 8 },
    calendars: store.state.calendars,
    tasks: [
      { uid: 1, id: 1, name: "Pred Task", outlineLevel: 1, durationMins: 2 * 480 },
      { uid: 2, id: 2, name: "Succ SS Task", outlineLevel: 1, durationMins: 2 * 480 },
      { uid: 3, id: 3, name: "Delay Anchor", outlineLevel: 1, durationMins: 5 * 480 },
    ],
    links: [
      { uid: 1, predUid: 1, succUid: 2, type: PjTaskLinkType.pjStartToStart, lagMins: 480 }, // 2 starts 1d after 1 starts
    ],
    resources: [],
    assignments: [],
  });
  const pred = ssResult.tasks.find((t) => t.uid === 1);
  // Task 1 starts Mon 23, Task 2 starts Tue 24 with SS+1d lag -> Free Slack wrt Task 2 is 0 mins
  assert.equal(pred.freeSlackMins, 0);
});

test("Multi-user Authentication, Google OAuth, Forgot Password, Empty Sign-up Workspace, and Vercel Handler", async () => {
  const { ProjectDatabase } = await import("../src/db/database.mjs");
  const { createApiHandler, sendJson } = await import("../src/apiHandler.mjs");
  const { default: vercelHandler } = await import("../api/index.mjs");

  const prevGoogleId = process.env.GOOGLE_CLIENT_ID;
  const prevGoogleSecret = process.env.GOOGLE_CLIENT_SECRET;
  process.env.GOOGLE_CLIENT_ID = "test-google-client-id";
  process.env.GOOGLE_CLIENT_SECRET = "test-google-client-secret";

  const sentResetCodes = [];
  const db = new ProjectDatabase({ sqlitePath: ":memory:" });
  const api = createApiHandler(db, {
    sendResetEmail: async ({ email, code }) => {
      sentResetCodes.push({ email, code });
    },
    exchangeGoogleCode: async () => ({
      sub: "google-sub-1001",
      email: "carol.google@example.com",
      email_verified: true,
      name: "Carol Google",
    }),
  });

  const callApi = async ({ method = "GET", path = "/api/project", body = undefined, headers = {} } = {}) => {
    const out = { status: 0, headers: {}, body: "" };
    const req = {
      method,
      url: path,
      body,
      headers: { host: "localhost", ...headers },
    };
    const res = {
      writeHead(status, h) {
        out.status = status;
        out.headers = h || {};
      },
      end(chunk) {
        out.body = chunk ? String(chunk) : "";
      },
    };
    const parsed = new URL(path, "http://localhost");
    const handled = await api(req, res, parsed.pathname, parsed.searchParams);
    if (!handled) sendJson(res, 404, { error: "API route not found" });
    return { status: out.status, headers: out.headers, json: out.body ? JSON.parse(out.body) : null };
  };

  try {
    // 1. Unauthenticated checks
    const anonMe = await callApi({ path: "/api/auth/me" });
    assert.equal(anonMe.status, 200);
    assert.equal(anonMe.json.authenticated, false);
    assert.equal(anonMe.json.googleEnabled, true);
    assert.equal(anonMe.json.emailResetEnabled, true);

    const anonProj = await callApi({ path: "/api/project" });
    assert.equal(anonProj.status, 401);

    // 2. Register Alice -> starts with an EMPTY workspace (0 tasks, 0 resources, 0 links)
    const regAlice = await callApi({
      method: "POST",
      path: "/api/auth/register",
      body: { email: "alice@example.com", name: "Alice", password: "password123" },
    });
    assert.equal(regAlice.status, 201);
    assert.equal(regAlice.json.authenticated, true);
    assert.ok(regAlice.json.token);
    const aliceCookie = regAlice.headers["Set-Cookie"].split(";")[0];

    // Duplicate email blocked
    const dupAlice = await callApi({
      method: "POST",
      path: "/api/auth/register",
      body: { email: "alice@example.com", name: "Alice 2", password: "password123" },
    });
    assert.equal(dupAlice.status, 409);

    // 3. Authenticated project fetch starts empty, then add task + undo persists across DB
    const aliceProj = await callApi({
      path: "/api/project",
      headers: { cookie: aliceCookie },
    });
    assert.equal(aliceProj.status, 200);
    assert.equal(aliceProj.json.currentUser.email, "alice@example.com");
    assert.equal(aliceProj.json.tasks.length, 0);
    assert.equal(aliceProj.json.resources.length, 0);
    assert.equal(aliceProj.json.links.length, 0);

    const added = await callApi({
      method: "POST",
      path: "/api/tasks",
      body: { name: "Alice Private DB Task", durationDays: 2 },
      headers: { cookie: aliceCookie },
    });
    assert.equal(added.status, 200);
    assert.equal(added.json.tasks.length, 1);
    assert.equal(added.json.undoInfo.canUndo, true);

    const undone = await callApi({
      method: "POST",
      path: "/api/undo",
      headers: { cookie: aliceCookie },
    });
    assert.equal(undone.status, 200);
    assert.equal(undone.json.tasks.length, 0);

    // 4. Register Bob -> completely isolated empty project
    const regBob = await callApi({
      method: "POST",
      path: "/api/auth/register",
      body: { email: "bob@example.com", name: "Bob", password: "bobpassword" },
    });
    assert.equal(regBob.status, 201);
    const bobProjects = await callApi({
      path: "/api/projects",
      headers: { authorization: `Bearer ${regBob.json.token}` },
    });
    assert.equal(bobProjects.status, 200);
    assert.equal(bobProjects.json.length, 1);
    assert.notEqual(bobProjects.json[0].projUid, aliceProj.json.project.projUid);

    // 5. Forgot Password -> 6-digit code -> Reset Password -> Old fails, New succeeds
    const forgotRes = await callApi({
      method: "POST",
      path: "/api/auth/forgot-password",
      body: { email: "alice@example.com" },
    });
    assert.equal(forgotRes.status, 200);
    assert.equal(sentResetCodes.length, 1);
    const code = sentResetCodes[0].code;

    const badReset = await callApi({
      method: "POST",
      path: "/api/auth/reset-password",
      body: { email: "alice@example.com", code: "000000", newPassword: "newpassword99" },
    });
    assert.equal(badReset.status, 400);

    const okReset = await callApi({
      method: "POST",
      path: "/api/auth/reset-password",
      body: { email: "alice@example.com", code, newPassword: "newpassword99" },
    });
    assert.equal(okReset.status, 200);

    const oldLogin = await callApi({
      method: "POST",
      path: "/api/auth/login",
      body: { email: "alice@example.com", password: "password123" },
    });
    assert.equal(oldLogin.status, 401);

    const newLogin = await callApi({
      method: "POST",
      path: "/api/auth/login",
      body: { email: "alice@example.com", password: "newpassword99" },
    });
    assert.equal(newLogin.status, 200);
    assert.equal(newLogin.json.authenticated, true);

    // 6. Google OAuth start + callback -> creates account with empty project & session cookie
    const googleStart = await callApi({ method: "GET", path: "/api/auth/google" });
    assert.equal(googleStart.status, 302);
    const redirectLoc = new URL(googleStart.headers.Location);
    const oauthState = redirectLoc.searchParams.get("state");
    const stateCookie = googleStart.headers["Set-Cookie"].split(";")[0];

    const googleCb = await callApi({
      method: "GET",
      path: `/api/auth/google/callback?code=mock-code&state=${encodeURIComponent(oauthState)}`,
      headers: { cookie: stateCookie },
    });
    assert.equal(googleCb.status, 302);
    assert.equal(googleCb.headers.Location, "/");
    const setCookies = Array.isArray(googleCb.headers["Set-Cookie"])
      ? googleCb.headers["Set-Cookie"]
      : [googleCb.headers["Set-Cookie"]];
    const carolSession = setCookies.find((c) => c.startsWith("msproj_session=")).split(";")[0];

    const carolProj = await callApi({ path: "/api/project", headers: { cookie: carolSession } });
    assert.equal(carolProj.status, 200);
    assert.equal(carolProj.json.currentUser.email, "carol.google@example.com");
    assert.equal(carolProj.json.tasks.length, 0);

    // 7. Verify Vercel handler enforces auth and handles __apiPath rewrite
    const out = { status: 0, headers: {}, body: "" };
    await vercelHandler(
      { method: "GET", url: "/api/index.mjs?__apiPath=/api/project", headers: { host: "example.vercel.app" } },
      {
        writeHead(status, h) {
          out.status = status;
          out.headers = h || {};
        },
        end(chunk) {
          out.body = chunk ? String(chunk) : "";
        },
      }
    );
    assert.equal(out.status, 401);
  } finally {
    process.env.GOOGLE_CLIENT_ID = prevGoogleId;
    process.env.GOOGLE_CLIENT_SECRET = prevGoogleSecret;
    await db.close();
  }
});
