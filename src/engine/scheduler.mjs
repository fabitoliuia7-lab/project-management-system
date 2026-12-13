/**
 * Reverse-Engineered Microsoft Project Scheduling Engine (TBknd* & MSPRJ.OLB)
 *
 * Implements:
 * - MSPRJ.OLB Enums: PjConstraint, PjTaskLinkType, PjTaskFixedType, PjAccrueAt,
 *   PjWorkContourType, PjResourceTypes, PjPriority, PjEarnedValueMethod
 * - PROJBKND_E_* Validation & Error Codes (Cycle detection, summary link rules, constraint conflicts)
 * - 5-Shift Calendar Working-Time Engine (EffectiveDateAdd, EffectiveDateSubtract, EffectiveDateDifference)
 * - Work Triangle & Effort-Driven Solver (Work = Duration * Units across FixedUnits/FixedDuration/FixedWork)
 * - Critical Path Method (CPM) Forward Pass, Backward Pass, StartDriver attribution, Free/Total Slack
 * - 10-Decile Work Contour Distribution & Earned Value Management (BCWS, BCWP, ACWP, SV, CV, SPI, CPI, EAC, VAC)
 * - Priority & Slack-based Resource Leveling (DOLEVEL)
 */

export const PjConstraint = Object.freeze({
  pjASAP: 0, // As Soon As Possible
  pjALAP: 1, // As Late As Possible
  pjMSO: 2,  // Must Start On
  pjMFO: 3,  // Must Finish On
  pjSNET: 4, // Start No Earlier Than
  pjSNLT: 5, // Start No Later Than
  pjFNET: 6, // Finish No Earlier Than
  pjFNLT: 7, // Finish No Later Than
});

export const PjConstraintNames = Object.freeze({
  0: "ASAP (As Soon As Possible)",
  1: "ALAP (As Late As Possible)",
  2: "MSO (Must Start On)",
  3: "MFO (Must Finish On)",
  4: "SNET (Start No Earlier Than)",
  5: "SNLT (Start No Later Than)",
  6: "FNET (Finish No Earlier Than)",
  7: "FNLT (Finish No Later Than)",
});

export const PjTaskLinkType = Object.freeze({
  pjFinishToFinish: 0, // FF
  pjFinishToStart: 1,  // FS (Default)
  pjStartToFinish: 2,  // SF
  pjStartToStart: 3,   // SS
});

export const PjTaskLinkNames = Object.freeze({
  0: "FF",
  1: "FS",
  2: "SF",
  3: "SS",
});

export const PjTaskFixedType = Object.freeze({
  pjFixedUnits: 0,
  pjFixedDuration: 1,
  pjFixedWork: 2,
});

export const PjTaskFixedNames = Object.freeze({
  0: "Fixed Units",
  1: "Fixed Duration",
  2: "Fixed Work",
});

export const PjAccrueAt = Object.freeze({
  pjStart: 1,
  pjEnd: 2,
  pjProrated: 3,
});

export const PjResourceTypes = Object.freeze({
  pjResourceTypeWork: 0,
  pjResourceTypeMaterial: 1,
  pjResourceTypeCost: 2,
});

export const PjWorkContourType = Object.freeze({
  pjFlat: 0,
  pjBackLoaded: 1,
  pjFrontLoaded: 2,
  pjDoublePeak: 3,
  pjEarlyPeak: 4,
  pjLatePeak: 5,
  pjBell: 6,
  pjTurtle: 7,
  pjContour: 8,
});

export const PjWorkContourNames = Object.freeze({
  0: "Flat",
  1: "Back-Loaded",
  2: "Front-Loaded",
  3: "Double Peak",
  4: "Early Peak",
  5: "Late Peak",
  6: "Bell",
  7: "Turtle",
  8: "Contoured",
});

export const PjCostRateTable = Object.freeze({
  pjRateTableA: 0,
  pjRateTableB: 1,
  pjRateTableC: 2,
  pjRateTableD: 3,
  pjRateTableE: 4,
});

export const PjCostRateTableNames = Object.freeze({
  0: "A (Default)",
  1: "B (Internal)",
  2: "C (Contractor)",
  3: "D (Premium)",
  4: "E (Executive)",
});

export function normalizeResourceRateTables(res) {
  const baseStd = Number(res.stdRate) || 0;
  const baseOvt = Number(res.ovtRate) || 0;
  const baseUse = Number(res.costPerUse) || 0;
  const existing = res.rateTables || {};
  res.rateTables = {
    0: {
      code: "A",
      label: "A (Default)",
      stdRate: baseStd,
      ovtRate: baseOvt,
      costPerUse: baseUse,
    },
    1: {
      code: "B",
      label: "B (Internal)",
      stdRate: existing[1]?.stdRate != null ? Number(existing[1].stdRate) : Math.round(baseStd * 0.85),
      ovtRate: existing[1]?.ovtRate != null ? Number(existing[1].ovtRate) : Math.round(baseOvt * 0.85),
      costPerUse: existing[1]?.costPerUse != null ? Number(existing[1].costPerUse) : baseUse,
    },
    2: {
      code: "C",
      label: "C (Contractor)",
      stdRate: existing[2]?.stdRate != null ? Number(existing[2].stdRate) : Math.round(baseStd * 1.25),
      ovtRate: existing[2]?.ovtRate != null ? Number(existing[2].ovtRate) : Math.round(baseOvt * 1.25),
      costPerUse: existing[2]?.costPerUse != null ? Number(existing[2].costPerUse) : baseUse,
    },
    3: {
      code: "D",
      label: "D (Premium)",
      stdRate: existing[3]?.stdRate != null ? Number(existing[3].stdRate) : Math.round(baseStd * 1.5),
      ovtRate: existing[3]?.ovtRate != null ? Number(existing[3].ovtRate) : Math.round(baseOvt * 1.5),
      costPerUse: existing[3]?.costPerUse != null ? Number(existing[3].costPerUse) : baseUse,
    },
    4: {
      code: "E",
      label: "E (Executive)",
      stdRate: existing[4]?.stdRate != null ? Number(existing[4].stdRate) : Math.round(baseStd * 2.0),
      ovtRate: existing[4]?.ovtRate != null ? Number(existing[4].ovtRate) : Math.round(baseOvt * 2.0),
      costPerUse: existing[4]?.costPerUse != null ? Number(existing[4].costPerUse) : baseUse,
    },
  };
  return res.rateTables;
}

// 10-decile normalized weight curves for each PjWorkContourType
export const CONTOUR_DECILE_WEIGHTS = Object.freeze({
  [PjWorkContourType.pjFlat]:        [0.10, 0.10, 0.10, 0.10, 0.10, 0.10, 0.10, 0.10, 0.10, 0.10],
  [PjWorkContourType.pjBackLoaded]:  [0.03, 0.04, 0.05, 0.07, 0.09, 0.11, 0.13, 0.15, 0.16, 0.17],
  [PjWorkContourType.pjFrontLoaded]: [0.17, 0.16, 0.15, 0.13, 0.11, 0.09, 0.07, 0.05, 0.04, 0.03],
  [PjWorkContourType.pjDoublePeak]:  [0.04, 0.09, 0.16, 0.14, 0.07, 0.07, 0.14, 0.16, 0.09, 0.04],
  [PjWorkContourType.pjEarlyPeak]:   [0.05, 0.12, 0.19, 0.17, 0.13, 0.10, 0.08, 0.07, 0.05, 0.04],
  [PjWorkContourType.pjLatePeak]:    [0.04, 0.05, 0.07, 0.08, 0.10, 0.13, 0.17, 0.19, 0.12, 0.05],
  [PjWorkContourType.pjBell]:        [0.02, 0.05, 0.10, 0.16, 0.17, 0.17, 0.16, 0.10, 0.05, 0.02],
  [PjWorkContourType.pjTurtle]:      [0.04, 0.08, 0.12, 0.13, 0.13, 0.13, 0.13, 0.12, 0.08, 0.04],
});

/**
 * 5-Shift Calendar Working-Time Engine (TBkndCal / MSP_CALENDAR_DATA)
 * Default Standard Calendar: Mon-Fri 08:00-12:00 (240m) and 13:00-17:00 (240m) = 480m/day.
 */
export class CalendarEngine {
  constructor(calendarConfig = {}) {
    // workingDays: Set of UTC day-of-week indices (0=Sun..6=Sat), default Mon..Fri (1..5)
    this.workingDays = new Set(calendarConfig.workingDays ?? [1, 2, 3, 4, 5]);
    // shifts in minutes from midnight UTC: default [[480, 720], [780, 1020]] (08:00-12:00, 13:00-17:00)
    this.defaultShifts = calendarConfig.shifts ?? [
      [8 * 60, 12 * 60],
      [13 * 60, 17 * 60],
    ];
    // Map of 'YYYY-MM-DD' -> { working: boolean, shifts?: [[startMin, endMin], ...] }
    this.exceptions = new Map();
    for (const ex of calendarConfig.exceptions ?? []) {
      this.exceptions.set(ex.date, ex);
    }
  }

  static dateKey(date) {
    return date.toISOString().slice(0, 10);
  }

  getShiftsForDate(date) {
    const key = CalendarEngine.dateKey(date);
    if (this.exceptions.has(key)) {
      const ex = this.exceptions.get(key);
      if (!ex.working) return [];
      return ex.shifts ?? this.defaultShifts;
    }
    const dow = date.getUTCDay();
    if (!this.workingDays.has(dow)) return [];
    return this.defaultShifts;
  }

  isWorkingDay(date) {
    return this.getShiftsForDate(date).length > 0;
  }

  /**
   * Snap a timestamp forward to the next valid working minute on the calendar
   * (PROJBKND_S_MOVESTARTDATETONEXTWORKINGDATE).
   */
  snapToNextWorkingStart(dateInput) {
    const d = new Date(dateInput);
    for (let guard = 0; guard < 3660; guard++) {
      const shifts = this.getShiftsForDate(d);
      const mins = d.getUTCHours() * 60 + d.getUTCMinutes();
      for (const [sStart, sEnd] of shifts) {
        if (mins <= sStart) {
          d.setUTCHours(Math.floor(sStart / 60), sStart % 60, 0, 0);
          return d;
        }
        if (mins < sEnd) {
          return d;
        }
      }
      // Advance to 00:00 of next UTC day
      d.setUTCDate(d.getUTCDate() + 1);
      d.setUTCHours(0, 0, 0, 0);
    }
    return d;
  }

  /**
   * Snap a timestamp backward to the previous valid working finish minute on the calendar
   * (PROJBKND_S_MOVEFINISHDATETOPREVIOUSWORKINGDATE).
   */
  snapToPreviousWorkingFinish(dateInput) {
    const d = new Date(dateInput);
    for (let guard = 0; guard < 3660; guard++) {
      const shifts = this.getShiftsForDate(d);
      const mins = d.getUTCHours() * 60 + d.getUTCMinutes();
      for (let i = shifts.length - 1; i >= 0; i--) {
        const [sStart, sEnd] = shifts[i];
        if (mins >= sEnd) {
          d.setUTCHours(Math.floor(sEnd / 60), sEnd % 60, 0, 0);
          return d;
        }
        if (mins > sStart) {
          return d;
        }
      }
      // Move to 23:59 of previous UTC day
      d.setUTCDate(d.getUTCDate() - 1);
      d.setUTCHours(23, 59, 0, 0);
    }
    return d;
  }

  /**
   * StartDriver.EffectiveDateAdd: Advance `durationMins` of working time from `startDate`.
   */
  effectiveDateAdd(startDateInput, durationMins, isElapsed = false) {
    if (isElapsed) {
      return new Date(new Date(startDateInput).getTime() + durationMins * 60000);
    }
    let d = this.snapToNextWorkingStart(startDateInput);
    if (durationMins === 0) return d;
    if (durationMins < 0) return this.effectiveDateSubtract(d, -durationMins, false);

    let remaining = durationMins;
    for (let guard = 0; guard < 10000 && remaining > 0; guard++) {
      const shifts = this.getShiftsForDate(d);
      const curMins = d.getUTCHours() * 60 + d.getUTCMinutes();
      for (const [sStart, sEnd] of shifts) {
        if (curMins >= sEnd) continue;
        const effStart = Math.max(curMins, sStart);
        const avail = sEnd - effStart;
        if (remaining <= avail) {
          const finalMins = effStart + remaining;
          d.setUTCHours(Math.floor(finalMins / 60), finalMins % 60, 0, 0);
          return d;
        }
        remaining -= avail;
      }
      d.setUTCDate(d.getUTCDate() + 1);
      d.setUTCHours(0, 0, 0, 0);
    }
    return d;
  }

  /**
   * StartDriver.EffectiveDateSubtract: Walk backward `durationMins` of working time from `finishDate`.
   */
  effectiveDateSubtract(finishDateInput, durationMins, isElapsed = false) {
    if (isElapsed) {
      return new Date(new Date(finishDateInput).getTime() - durationMins * 60000);
    }
    let d = this.snapToPreviousWorkingFinish(finishDateInput);
    if (durationMins === 0) return d;
    if (durationMins < 0) return this.effectiveDateAdd(d, -durationMins, false);

    let remaining = durationMins;
    for (let guard = 0; guard < 10000 && remaining > 0; guard++) {
      const shifts = this.getShiftsForDate(d);
      const curMins = d.getUTCHours() * 60 + d.getUTCMinutes();
      for (let i = shifts.length - 1; i >= 0; i--) {
        const [sStart, sEnd] = shifts[i];
        if (curMins <= sStart) continue;
        const effEnd = Math.min(curMins, sEnd);
        const avail = effEnd - sStart;
        if (remaining <= avail) {
          const finalMins = effEnd - remaining;
          d.setUTCHours(Math.floor(finalMins / 60), finalMins % 60, 0, 0);
          return d;
        }
        remaining -= avail;
      }
      d.setUTCDate(d.getUTCDate() - 1);
      d.setUTCHours(23, 59, 0, 0);
    }
    return d;
  }

  /**
   * StartDriver.EffectiveDateDifference: Compute signed working minutes between `start` and `finish`.
   */
  effectiveDateDifference(startInput, finishInput) {
    const start = new Date(startInput);
    const finish = new Date(finishInput);
    if (start.getTime() === finish.getTime()) return 0;
    const sign = finish >= start ? 1 : -1;
    let a = sign > 0 ? new Date(start) : new Date(finish);
    const b = sign > 0 ? new Date(finish) : new Date(start);

    let total = 0;
    for (let guard = 0; guard < 10000 && a < b; guard++) {
      const sameDay = CalendarEngine.dateKey(a) === CalendarEngine.dateKey(b);
      const shifts = this.getShiftsForDate(a);
      const minA = a.getUTCHours() * 60 + a.getUTCMinutes();
      const minB = sameDay ? b.getUTCHours() * 60 + b.getUTCMinutes() : 24 * 60;
      for (const [sStart, sEnd] of shifts) {
        const lo = Math.max(minA, sStart);
        const hi = Math.min(minB, sEnd);
        if (hi > lo) total += hi - lo;
      }
      if (sameDay) break;
      a.setUTCDate(a.getUTCDate() + 1);
      a.setUTCHours(0, 0, 0, 0);
    }
    return sign * total;
  }
}

/**
 * Work Triangle Solver (Work = Duration * Units)
 * Enforces WINPROJ.EXE's exact recalculation rules for FixedUnits, FixedDuration, and FixedWork.
 */
export function solveWorkTriangle({
  taskType = PjTaskFixedType.pjFixedUnits,
  durationMins = 480,
  units = 1.0,
  workMins = 480,
  editedField = "duration", // "duration" | "units" | "work"
}) {
  let d = Math.max(0, Number(durationMins) || 0);
  let u = Math.max(0.01, Number(units) || 1.0);
  let w = Math.max(0, Number(workMins) || 0);

  if (d === 0) {
    // Milestones have 0 duration and 0 work
    return { durationMins: 0, units: u, workMins: 0 };
  }

  switch (taskType) {
    case PjTaskFixedType.pjFixedUnits:
      if (editedField === "duration") {
        w = Math.round(d * u);
      } else if (editedField === "units") {
        d = Math.round(w / u);
      } else if (editedField === "work") {
        d = Math.round(w / u);
      }
      break;

    case PjTaskFixedType.pjFixedDuration:
      if (editedField === "duration") {
        w = Math.round(d * u);
      } else if (editedField === "units") {
        w = Math.round(d * u);
      } else if (editedField === "work") {
        u = Number((w / d).toFixed(4));
      }
      break;

    case PjTaskFixedType.pjFixedWork:
      if (editedField === "duration") {
        u = Number((w / d).toFixed(4));
      } else if (editedField === "units") {
        d = Math.round(w / u);
      } else if (editedField === "work") {
        d = Math.round(w / u);
      }
      break;
  }

  return { durationMins: d, units: u, workMins: w };
}

/**
 * Distribute assignment work across 10 decile buckets using PjWorkContourType weights.
 */
export function generateWorkContourBuckets(workMins, contourType = PjWorkContourType.pjFlat) {
  const weights = CONTOUR_DECILE_WEIGHTS[contourType] ?? CONTOUR_DECILE_WEIGHTS[PjWorkContourType.pjFlat];
  return weights.map((w, idx) => ({
    bucket: idx + 1,
    weight: w,
    workMins: Math.round(workMins * w),
  }));
}

/**
 * Distribute assignment work across actual calendar working days [d_0..d_{n-1}] using
 * the 10-decile PjWorkContourType curve + optional per-day manual overrides (MSP_TIMEPHASED_DATA).
 */
export function distributeAssignmentDailyWork(
  workMins,
  contourType = PjWorkContourType.pjFlat,
  workingDays = [],
  dailyWorkOverrides = null
) {
  const dailyWorkMins = {};
  const n = workingDays.length;

  if (n > 0 && workMins > 0) {
    const deciles = CONTOUR_DECILE_WEIGHTS[contourType] ?? CONTOUR_DECILE_WEIGHTS[PjWorkContourType.pjFlat];
    // Integrate decile weights over each day's interval [i/n, (i+1)/n] in [0, 1]
    const rawWeights = workingDays.map((_, i) => {
      const startFrac = (i / n) * 10;
      const endFrac = ((i + 1) / n) * 10;
      let w = 0;
      for (let b = Math.floor(startFrac); b < Math.min(10, Math.ceil(endFrac)); b++) {
        const overlap = Math.min(endFrac, b + 1) - Math.max(startFrac, b);
        if (overlap > 0) w += deciles[b] * overlap;
      }
      return w;
    });
    const weightSum = rawWeights.reduce((s, x) => s + x, 0) || 1;
    let allocated = 0;
    workingDays.forEach((dayKey, i) => {
      if (i === n - 1) {
        dailyWorkMins[dayKey] = Math.max(0, workMins - allocated);
      } else {
        const mins = Math.round((workMins * rawWeights[i]) / weightSum);
        dailyWorkMins[dayKey] = mins;
        allocated += mins;
      }
    });
  }

  let hasManualOverrides = false;
  if (dailyWorkOverrides && typeof dailyWorkOverrides === "object") {
    for (const [dayKey, overrideMins] of Object.entries(dailyWorkOverrides)) {
      if (overrideMins == null) continue;
      hasManualOverrides = true;
      const m = Math.max(0, Math.round(Number(overrideMins) || 0));
      if (m > 0 || dayKey in dailyWorkMins) {
        dailyWorkMins[dayKey] = m;
      }
    }
  }

  const effectiveWorkMins = hasManualOverrides
    ? Object.values(dailyWorkMins).reduce((s, m) => s + m, 0)
    : workMins;

  return {
    dailyWorkMins,
    effectiveWorkMins,
    effectiveContour: hasManualOverrides ? PjWorkContourType.pjContour : contourType,
  };
}

/**
 * Evaluate Microsoft Project Formula Custom Fields & Graphical Traffic-Light Indicators (MSP_CUSTOM_FIELDS)
 * Supports field references like [Cost] - [BaselineCost], [Duration] * 8, [SV], [CV], [CPI], [SPI], [TotalSlack].
 */
export function evaluateTaskCustomColumn(t, col, minsPerDay = 480) {
  const vars = {
    cost: Number(t.cost || 0),
    baselinecost: Number(t.activeBaselineCost ?? t.baselineCost ?? t.cost ?? 0),
    actualcost: Number(t.actualCost || 0),
    remainingcost: Number(t.remainingCost || 0),
    fixedcost: Number(t.fixedCost || 0),
    work: Number((t.workMins || 0) / 60),
    duration: Number((t.durationMins || 0) / minsPerDay),
    percentcomplete: Number(t.percentComplete || 0),
    totalslack: Number((t.totalSlackMins || 0) / minsPerDay),
    freeslack: Number((t.freeSlackMins || 0) / minsPerDay),
    startvariance: Number((t.startVarianceMins || 0) / minsPerDay),
    finishvariance: Number((t.finishVarianceMins || 0) / minsPerDay),
    costvariance: Number(t.costVarianceBaseline || 0),
    sv: Number(t.sv || 0),
    cv: Number(t.cv || 0),
    spi: Number(t.spi ?? 1),
    cpi: Number(t.cpi ?? 1),
    eac: Number(t.eac ?? t.cost ?? 0),
    vac: Number(t.vac ?? 0),
    priority: Number(t.priority ?? 500),
    pertexpected: Number((t.pertExpectedMins ?? t.durationMins ?? 0) / minsPerDay),
    pertstddev: Number((t.pertStdDevMins ?? 0) / minsPerDay),
  };

  let numericResult = 0;
  const rawFormula = String(col.formula || "[Cost] - [BaselineCost]").trim();
  const substituted = rawFormula.replace(/\[([A-Za-z0-9_ ]+)\]/g, (_, name) => {
    const key = name.replace(/\s+/g, "").toLowerCase();
    return String(vars[key] ?? 0);
  });

  // Safe arithmetic evaluator (numbers, +, -, *, /, parentheses, spaces)
  if (/^[0-9.+\-*/() ]+$/.test(substituted)) {
    try {
      const fn = new Function(`return (${substituted});`);
      const val = Number(fn());
      numericResult = Number.isFinite(val) ? Number(val.toFixed(2)) : 0;
    } catch {
      numericResult = 0;
    }
  }

  if (col.dataType === "indicator") {
    if (!col.formula) {
      // Default Project Health Indicator: combines Criticality, Schedule/Cost Variance, and Completion
      if ((t.percentComplete || 0) === 100) return "🟢 Complete";
      if ((t.finishVarianceMins || 0) > 0 || (t.costVarianceBaseline || 0) > 0 || (t.cv || 0) < 0) return "🔴 Over / Delayed";
      if (t.isCritical || (t.sv || 0) < 0) return "🟡 Critical / Watch";
      return "🟢 On Track";
    }
    if (numericResult > 0) return `🔴 +${numericResult}`;
    if (numericResult < 0) return `🟢 ${numericResult}`;
    return `🟡 0`;
  }

  return numericResult;
}

/**
 * Core Scheduling & Calculation Engine (TBkndDoc::Recalc)
 * Performs:
 * 1. Hierarchy & WBS Numbering + Summary Task identification
 * 2. Dependency Graph Validation (PROJBKND_E_LINKSELF, PROJBKND_E_LINKPARENT, PROJBKND_E_RECALCCYCLE)
 * 3. CPM Forward Pass + StartDriver recording
 * 4. Summary Task Rollup (Start = min child start, Finish = max child finish)
 * 5. CPM Backward Pass + Deadlines + Constraint resolution
 * 6. Start/Finish/Free/Total Slack & Critical Path (TASK_IS_CRITICAL)
 * 7. Resource Assignment Cost, Work Rollup, & Earned Value Management (BCWS, BCWP, ACWP, SV, CV, SPI, CPI, EAC, VAC)
 * 8. Resource Overallocation Detection (RES_IS_OVERALLOCATED / RES_PEAK)
 */
export function recalculateProject(projectState) {
  const project = structuredClone(projectState.project);
  const tasks = structuredClone(projectState.tasks ?? []);
  const links = structuredClone(projectState.links ?? []);
  const resources = structuredClone(projectState.resources ?? []);
  const assignments = structuredClone(projectState.assignments ?? []);
  const calendars = structuredClone(projectState.calendars ?? []);

  const baseCalConfig = calendars.find((c) => c.calUid === project.calUid) ?? calendars[0] ?? {};
  const cal = new CalendarEngine(baseCalConfig);
  const projectStart = cal.snapToNextWorkingStart(project.startDate);
  const statusDate = new Date(project.statusDate || project.currentDate || project.startDate);
  const hoursPerDay = project.hoursPerDay || 8;
  const minsPerDay = hoursPerDay * 60;
  const activeBaselineIndex = Number(project.activeBaselineIndex ?? 0);

  // Build effective CalendarEngine per task (merges Task Calendar / Project Calendar + Assigned Resource Calendar & PTO exceptions)
  const resMapForCal = new Map(resources.map((r) => [r.uid, r]));
  const getTaskCalendar = (t) => {
    const taskAssns = assignments.filter((a) => a.taskUid === t.uid);
    let chosenCalUid = t.calUid || null;
    const extraExceptions = [];
    for (const a of taskAssns) {
      const r = resMapForCal.get(a.resUid);
      if (!r) continue;
      if (!chosenCalUid && r.calUid) chosenCalUid = r.calUid;
      if (Array.isArray(r.exceptions) && r.exceptions.length > 0) {
        extraExceptions.push(...r.exceptions);
      }
    }
    const cfg = calendars.find((c) => c.calUid === (chosenCalUid || project.calUid)) ?? baseCalConfig;
    if (!chosenCalUid && extraExceptions.length === 0) return cal;
    return new CalendarEngine({
      ...cfg,
      exceptions: [...(cfg.exceptions ?? []), ...extraExceptions],
    });
  };

  const taskByUid = new Map();
  tasks.sort((a, b) => a.id - b.id);
  for (const t of tasks) {
    taskByUid.set(t.uid, t);
  }

  // 1. Build Parent-Child WBS Tree based on parentUid or outlineLevel
  const childrenByParent = new Map();
  const ancestorsByUid = new Map();
  const outlineCounters = [];

  for (const t of tasks) {
    const level = Math.max(1, t.outlineLevel || 1);
    t.outlineLevel = level;
    outlineCounters.length = level;
    outlineCounters[level - 1] = (outlineCounters[level - 1] || 0) + 1;
    const wbsNum = outlineCounters.join(".");
    t.outlineNumber = wbsNum;
    if (!t.wbs) t.wbs = wbsNum;

    if (t.parentUid && taskByUid.has(t.parentUid)) {
      if (!childrenByParent.has(t.parentUid)) childrenByParent.set(t.parentUid, []);
      childrenByParent.get(t.parentUid).push(t.uid);
    }
  }

  for (const t of tasks) {
    const children = childrenByParent.get(t.uid) ?? [];
    t.isSummary = children.length > 0;
    const anc = new Set();
    let cur = t.parentUid;
    while (cur && taskByUid.has(cur) && !anc.has(cur)) {
      anc.add(cur);
      cur = taskByUid.get(cur).parentUid;
    }
    ancestorsByUid.set(t.uid, anc);
  }

  // 2. Validate Dependency Links (PROJBKND_E_LINKSELF, PROJBKND_E_LINKPARENT, PROJBKND_E_RECALCCYCLE)
  const errors = [];
  const validLinks = [];
  const outgoing = new Map();
  const incoming = new Map();
  for (const t of tasks) {
    outgoing.set(t.uid, []);
    incoming.set(t.uid, []);
  }

  for (const link of links) {
    const pred = taskByUid.get(link.predUid);
    const succ = taskByUid.get(link.succUid);
    if (!pred || !succ) continue;
    if (pred.uid === succ.uid) {
      errors.push({
        code: "PROJBKND_E_LINKSELF",
        message: `Task "${pred.name}" (#${pred.id}) cannot be linked to itself.`,
        linkUid: link.uid,
      });
      continue;
    }
    const predAnc = ancestorsByUid.get(pred.uid);
    const succAnc = ancestorsByUid.get(succ.uid);
    if (predAnc?.has(succ.uid) || succAnc?.has(pred.uid)) {
      errors.push({
        code: "PROJBKND_E_LINKPARENT",
        message: `Summary task and its subtask cannot be linked ("${pred.name}" -> "${succ.name}").`,
        linkUid: link.uid,
      });
      continue;
    }
    if ((pred.isSummary || succ.isSummary) && (link.type === PjTaskLinkType.pjFinishToFinish || link.type === PjTaskLinkType.pjStartToFinish)) {
      errors.push({
        code: "PROJBKND_E_SUMMNOFFORSF",
        message: `Summary tasks do not support FF or SF dependency links ("${pred.name}" -> "${succ.name}").`,
        linkUid: link.uid,
      });
      continue;
    }
    validLinks.push(link);
    outgoing.get(pred.uid).push(link);
    incoming.get(succ.uid).push(link);
  }

  // Topological Sort (Kahn's algorithm) to detect PROJBKND_E_RECALCCYCLE
  const inDegree = new Map();
  for (const t of tasks) {
    inDegree.set(t.uid, incoming.get(t.uid).length);
  }
  const queue = [];
  for (const [uid, deg] of inDegree.entries()) {
    if (deg === 0) queue.push(uid);
  }
  const topoOrder = [];
  while (queue.length > 0) {
    const u = queue.shift();
    topoOrder.push(u);
    for (const lnk of outgoing.get(u)) {
      const v = lnk.succUid;
      inDegree.set(v, inDegree.get(v) - 1);
      if (inDegree.get(v) === 0) queue.push(v);
    }
  }

  if (topoOrder.length < tasks.length) {
    errors.push({
      code: "PROJBKND_E_RECALCCYCLE",
      message: "Circular dependency detected in task network (PROJBKND_E_RECALCCYCLE).",
    });
    // Fallback order so rendering doesn't crash
    for (const t of tasks) {
      if (!topoOrder.includes(t.uid)) topoOrder.push(t.uid);
    }
  }

  // 3. CPM Forward Pass + StartDriver Attribution on Leaf Tasks
  const startDrivers = new Map();

  for (const uid of topoOrder) {
    const t = taskByUid.get(uid);
    if (t.isSummary) continue;
    const tCal = getTaskCalendar(t);

    const dur = Math.max(0, Number(t.durationMins) ?? minsPerDay);
    t.durationMins = dur;
    t.isMilestone = dur === 0 || Boolean(t.isMilestone);

    const driverInfo = {
      taskUid: t.uid,
      primaryReason: "Project Start Date",
      predecessorDrivers: [],
      calendarDrivers: [],
      actualStartDrivers: [],
      childTaskDrivers: [],
      warnings: [],
      suggestions: [],
    };

    if (t.calUid && t.calUid !== project.calUid) {
      const cObj = calendars.find((c) => c.calUid === t.calUid);
      if (cObj) driverInfo.calendarDrivers.push({ calUid: cObj.calUid, name: cObj.name });
    }

    // Manual task keeps user-pinned start date unless empty
    if (t.isManual && t.startDate) {
      const manualStart = tCal.snapToNextWorkingStart(t.startDate);
      const manualFinish = tCal.effectiveDateAdd(manualStart, dur, Boolean(t.durationIsElapsed));
      t.earlyStart = manualStart.toISOString();
      t.earlyFinish = manualFinish.toISOString();
      t.startDate = t.earlyStart;
      t.finishDate = t.earlyFinish;
      driverInfo.primaryReason = "Manually Scheduled (User-Pinned Start)";
      driverInfo.actualStartDrivers.push({ type: "ManualStart", date: t.earlyStart });
      startDrivers.set(t.uid, driverInfo);
      continue;
    }

    let candidateES = tCal.snapToNextWorkingStart(projectStart);
    let candidateEF = tCal.effectiveDateAdd(candidateES, dur, Boolean(t.durationIsElapsed));

    // Evaluate incoming predecessor links (skip inactive predecessors in What-If mode)
    for (const lnk of incoming.get(t.uid)) {
      const pred = taskByUid.get(lnk.predUid);
      if (!pred || pred.isActive === false || !pred.earlyStart || !pred.earlyFinish) continue;
      const predES = new Date(pred.earlyStart);
      const predEF = new Date(pred.earlyFinish);
      const lag = Number(lnk.lagMins) || 0;

      let linkES;
      let linkEF;
      switch (lnk.type) {
        case PjTaskLinkType.pjFinishToStart: // FS
          linkES = tCal.snapToNextWorkingStart(tCal.effectiveDateAdd(predEF, lag));
          linkEF = tCal.effectiveDateAdd(linkES, dur, Boolean(t.durationIsElapsed));
          break;
        case PjTaskLinkType.pjStartToStart: // SS
          linkES = tCal.snapToNextWorkingStart(tCal.effectiveDateAdd(predES, lag));
          linkEF = tCal.effectiveDateAdd(linkES, dur, Boolean(t.durationIsElapsed));
          break;
        case PjTaskLinkType.pjFinishToFinish: // FF
          linkEF = tCal.effectiveDateAdd(predEF, lag);
          linkES = tCal.effectiveDateSubtract(linkEF, dur, Boolean(t.durationIsElapsed));
          break;
        case PjTaskLinkType.pjStartToFinish: // SF
          linkEF = tCal.effectiveDateAdd(predES, lag);
          linkES = tCal.effectiveDateSubtract(linkEF, dur, Boolean(t.durationIsElapsed));
          break;
        default:
          linkES = tCal.snapToNextWorkingStart(tCal.effectiveDateAdd(predEF, lag));
          linkEF = tCal.effectiveDateAdd(linkES, dur, Boolean(t.durationIsElapsed));
      }

      if (linkES >= candidateES) {
        const isStrictlyLater = linkES > candidateES;
        candidateES = linkES;
        candidateEF = linkEF;
        const linkLabel = `${pred.name} (#${pred.id}) [${PjTaskLinkNames[lnk.type]}${lag ? (lag > 0 ? `+${lag / minsPerDay}d` : `${lag / minsPerDay}d`) : ""}]`;
        if (isStrictlyLater) {
          driverInfo.predecessorDrivers = [{ predUid: pred.uid, predId: pred.id, predName: pred.name, linkType: PjTaskLinkNames[lnk.type], lagMins: lag, drivenStart: linkES.toISOString() }];
        } else {
          driverInfo.predecessorDrivers.push({ predUid: pred.uid, predId: pred.id, predName: pred.name, linkType: PjTaskLinkNames[lnk.type], lagMins: lag, drivenStart: linkES.toISOString() });
        }
        driverInfo.primaryReason = `Driven by Predecessor: ${linkLabel}`;
      }
    }

    // Apply Leveling Delay if present
    if (t.levelingDelayMins && t.levelingDelayMins > 0) {
      candidateES = tCal.effectiveDateAdd(candidateES, t.levelingDelayMins);
      candidateEF = tCal.effectiveDateAdd(candidateES, dur, Boolean(t.durationIsElapsed));
      driverInfo.primaryReason += ` + Leveling Delay (${(t.levelingDelayMins / minsPerDay).toFixed(1)}d)`;
    }

    // Apply Forward Constraints (MSO, MFO, SNET, FNET)
    const cType = t.constraintType ?? PjConstraint.pjASAP;
    const cDate = t.constraintDate ? new Date(t.constraintDate) : null;

    if (cDate && !Number.isNaN(cDate.getTime())) {
      if (cType === PjConstraint.pjMSO) {
        const mso = tCal.snapToNextWorkingStart(cDate);
        if (mso < candidateES) {
          driverInfo.warnings.push("PROJBKND_E_HARDTOSTARTLINKCONFLICT: Must Start On date precedes predecessor-driven Early Start.");
        }
        if (project.honorConstraints !== false) {
          candidateES = mso;
          candidateEF = tCal.effectiveDateAdd(candidateES, dur, Boolean(t.durationIsElapsed));
          driverInfo.primaryReason = `Constraint: Must Start On (${mso.toISOString().slice(0, 10)})`;
        }
      } else if (cType === PjConstraint.pjMFO) {
        const mfo = tCal.snapToPreviousWorkingFinish(cDate);
        if (project.honorConstraints !== false) {
          candidateEF = mfo;
          candidateES = tCal.effectiveDateSubtract(candidateEF, dur, Boolean(t.durationIsElapsed));
          driverInfo.primaryReason = `Constraint: Must Finish On (${mfo.toISOString().slice(0, 10)})`;
        }
      } else if (cType === PjConstraint.pjSNET) {
        const snet = tCal.snapToNextWorkingStart(cDate);
        if (snet > candidateES) {
          candidateES = snet;
          candidateEF = tCal.effectiveDateAdd(candidateES, dur, Boolean(t.durationIsElapsed));
          driverInfo.primaryReason = `Constraint: Start No Earlier Than (${snet.toISOString().slice(0, 10)})`;
        }
      } else if (cType === PjConstraint.pjFNET) {
        const fnet = tCal.snapToPreviousWorkingFinish(cDate);
        if (fnet > candidateEF) {
          candidateEF = fnet;
          candidateES = tCal.effectiveDateSubtract(candidateEF, dur, Boolean(t.durationIsElapsed));
          driverInfo.primaryReason = `Constraint: Finish No Earlier Than (${fnet.toISOString().slice(0, 10)})`;
        }
      }
    }

    // Apply Task Split (MSP_SPLITS: t.splitGapDays > 0 interrupts the task across a non-working gap)
    const splitGapMins = Math.max(0, Math.round((Number(t.splitGapDays) || 0) * minsPerDay));
    if (splitGapMins > 0 && dur >= minsPerDay) {
      const part1Dur = Math.max(Math.round(minsPerDay / 2), Math.round(dur / 2));
      const part2Dur = Math.max(0, dur - part1Dur);
      const part1Finish = tCal.effectiveDateAdd(candidateES, part1Dur, Boolean(t.durationIsElapsed));
      const part2Start = tCal.snapToNextWorkingStart(tCal.effectiveDateAdd(part1Finish, splitGapMins, Boolean(t.durationIsElapsed)));
      const part2Finish = tCal.effectiveDateAdd(part2Start, part2Dur, Boolean(t.durationIsElapsed));
      candidateEF = part2Finish;
      t.splitParts = [
        { startDate: candidateES.toISOString(), finishDate: part1Finish.toISOString(), durationMins: part1Dur },
        { startDate: part2Start.toISOString(), finishDate: part2Finish.toISOString(), durationMins: part2Dur },
      ];
      driverInfo.primaryReason += ` + Split (${t.splitGapDays}d gap)`;
    } else {
      t.splitParts = null;
    }

    t.earlyStart = candidateES.toISOString();
    t.earlyFinish = candidateEF.toISOString();
    t.startDate = t.earlyStart;
    t.finishDate = t.earlyFinish;
    startDrivers.set(t.uid, driverInfo);
  }

  // 4. Bottom-Up Summary Task Rollup (Start = min active child start, Finish = max active child finish)
  const tasksByLevelDesc = [...tasks].sort((a, b) => b.outlineLevel - a.outlineLevel);
  for (const t of tasksByLevelDesc) {
    if (!t.isSummary) continue;
    const childUids = childrenByParent.get(t.uid) ?? [];
    let minStart = null;
    let maxFinish = null;
    let earliestChild = null;
    for (const cUid of childUids) {
      const child = taskByUid.get(cUid);
      if (!child || child.isActive === false || !child.earlyStart || !child.earlyFinish) continue;
      const cs = new Date(child.earlyStart);
      const cf = new Date(child.earlyFinish);
      if (!minStart || cs < minStart) {
        minStart = cs;
        earliestChild = child;
      }
      if (!maxFinish || cf > maxFinish) {
        maxFinish = cf;
      }
    }
    if (minStart && maxFinish) {
      t.earlyStart = minStart.toISOString();
      t.earlyFinish = maxFinish.toISOString();
      t.startDate = t.earlyStart;
      t.finishDate = t.earlyFinish;
      t.durationMins = Math.max(0, cal.effectiveDateDifference(minStart, maxFinish));
      startDrivers.set(t.uid, {
        taskUid: t.uid,
        primaryReason: earliestChild ? `Summary Rollup: Driven by Child Task "${earliestChild.name}" (#${earliestChild.id})` : "Summary Rollup",
        predecessorDrivers: [],
        calendarDrivers: [],
        actualStartDrivers: [],
        childTaskDrivers: earliestChild ? [{ childUid: earliestChild.uid, childId: earliestChild.id, childName: earliestChild.name, start: t.earlyStart }] : [],
        warnings: [],
        suggestions: [],
      });
    }
  }

  // Global Project Finish Date = max(EarlyFinish) across all active tasks
  let projectFinish = new Date(projectStart);
  for (const t of tasks) {
    if (t.isActive !== false && t.earlyFinish) {
      const ef = new Date(t.earlyFinish);
      if (ef > projectFinish) projectFinish = ef;
    }
  }
  project.finishDate = projectFinish.toISOString();

  // 5. CPM Backward Pass (LateStart, LateFinish) using per-task/resource calendar tCal
  const reverseTopo = [...topoOrder].reverse();
  for (const uid of reverseTopo) {
    const t = taskByUid.get(uid);
    if (t.isSummary) continue;
    const tCal = getTaskCalendar(t);
    const splitGapMins = Math.max(0, Math.round((Number(t.splitGapDays) || 0) * minsPerDay));
    const dur = t.durationMins + splitGapMins;
    const outLinks = (outgoing.get(t.uid) ?? []).filter((lnk) => {
      const succ = taskByUid.get(lnk.succUid);
      return succ && succ.isActive !== false;
    });

    let candidateLF;
    if (outLinks.length === 0) {
      candidateLF = project.multipleCriticalPaths ? new Date(t.earlyFinish) : new Date(projectFinish);
    } else {
      candidateLF = new Date(projectFinish);
      let first = true;
      for (const lnk of outLinks) {
        const succ = taskByUid.get(lnk.succUid);
        if (!succ || !succ.lateStart || !succ.lateFinish) continue;
        const succLS = new Date(succ.lateStart);
        const succLF = new Date(succ.lateFinish);
        const lag = Number(lnk.lagMins) || 0;

        let reqLF;
        switch (lnk.type) {
          case PjTaskLinkType.pjFinishToStart: // FS: pred LF <= succ LS - lag
            reqLF = tCal.snapToPreviousWorkingFinish(tCal.effectiveDateSubtract(succLS, lag));
            break;
          case PjTaskLinkType.pjStartToStart: // SS: pred LS <= succ LS - lag => pred LF = pred LS + dur
            reqLF = tCal.effectiveDateAdd(tCal.effectiveDateSubtract(succLS, lag), dur, Boolean(t.durationIsElapsed));
            break;
          case PjTaskLinkType.pjFinishToFinish: // FF: pred LF <= succ LF - lag
            reqLF = tCal.snapToPreviousWorkingFinish(tCal.effectiveDateSubtract(succLF, lag));
            break;
          case PjTaskLinkType.pjStartToFinish: // SF: pred LS <= succ LF - lag
            reqLF = tCal.effectiveDateAdd(tCal.effectiveDateSubtract(succLF, lag), dur, Boolean(t.durationIsElapsed));
            break;
          default:
            reqLF = tCal.snapToPreviousWorkingFinish(tCal.effectiveDateSubtract(succLS, lag));
        }

        if (first || reqLF < candidateLF) {
          candidateLF = reqLF;
          first = false;
        }
      }
    }

    // Apply Deadline if present (Deadline caps LateFinish and can produce NEGSLACK)
    if (t.deadline) {
      const dl = new Date(t.deadline);
      if (!Number.isNaN(dl.getTime()) && dl < candidateLF) {
        candidateLF = dl;
      }
    }

    // Apply Backward Constraints (FNLT, SNLT, MFO, MSO)
    const cType = t.constraintType ?? PjConstraint.pjASAP;
    const cDate = t.constraintDate ? new Date(t.constraintDate) : null;
    if (cDate && !Number.isNaN(cDate.getTime())) {
      if (cType === PjConstraint.pjFNLT && cDate < candidateLF) {
        candidateLF = cDate;
      } else if (cType === PjConstraint.pjMFO) {
        candidateLF = cDate;
      } else if (cType === PjConstraint.pjMSO) {
        candidateLF = tCal.effectiveDateAdd(cDate, dur, Boolean(t.durationIsElapsed));
      } else if (cType === PjConstraint.pjSNLT) {
        const snltLF = tCal.effectiveDateAdd(cDate, dur, Boolean(t.durationIsElapsed));
        if (snltLF < candidateLF) candidateLF = snltLF;
      }
    }

    const candidateLS = tCal.effectiveDateSubtract(candidateLF, dur, Boolean(t.durationIsElapsed));
    t.lateStart = candidateLS.toISOString();
    t.lateFinish = candidateLF.toISOString();

    // ALAP constraint shifts scheduled start/finish to LateStart/LateFinish when slack > 0
    if (cType === PjConstraint.pjALAP && candidateLS > new Date(t.earlyStart)) {
      t.startDate = t.lateStart;
      t.finishDate = t.lateFinish;
    }

    // 6. Compute StartSlack, FinishSlack, TotalSlack, FreeSlack (for FS/SS/FF/SF), and Criticality
    t.startSlackMins = tCal.effectiveDateDifference(t.earlyStart, t.lateStart);
    t.finishSlackMins = tCal.effectiveDateDifference(t.earlyFinish, t.lateFinish);
    t.totalSlackMins = Math.min(t.startSlackMins, t.finishSlackMins);

    // Free Slack = min working diff before delaying any successor's EarlyStart/EarlyFinish
    if (outLinks.length === 0) {
      t.freeSlackMins = Math.max(0, t.totalSlackMins);
    } else {
      let minFree = Infinity;
      for (const lnk of outLinks) {
        const succ = taskByUid.get(lnk.succUid);
        if (!succ) continue;
        const lag = Number(lnk.lagMins) || 0;
        let diff;
        switch (lnk.type) {
          case PjTaskLinkType.pjStartToStart:
            diff = tCal.effectiveDateDifference(t.earlyStart, succ.earlyStart) - lag;
            break;
          case PjTaskLinkType.pjFinishToFinish:
            diff = tCal.effectiveDateDifference(t.earlyFinish, succ.earlyFinish) - lag;
            break;
          case PjTaskLinkType.pjStartToFinish:
            diff = tCal.effectiveDateDifference(t.earlyStart, succ.earlyFinish) - lag;
            break;
          default: // pjFinishToStart
            diff = tCal.effectiveDateDifference(t.earlyFinish, succ.earlyStart) - lag;
        }
        if (diff < minFree) minFree = diff;
      }
      t.freeSlackMins = Number.isFinite(minFree) ? Math.max(0, minFree) : 0;
    }

    const slackLimit = project.criticalSlackLimitMins ?? 0;
    t.isCritical = t.isActive !== false && t.totalSlackMins <= slackLimit;

    if (t.totalSlackMins < 0) {
      const drv = startDrivers.get(t.uid);
      drv?.warnings.push(`NEGSLACK: Task has ${(t.totalSlackMins / minsPerDay).toFixed(1)} days of negative slack (exceeds constraint or deadline).`);
    }
  }

  // Summary Task Backward Pass & Slack Rollup
  for (const t of tasksByLevelDesc) {
    if (!t.isSummary) continue;
    const childUids = childrenByParent.get(t.uid) ?? [];
    let minLS = null;
    let maxLF = null;
    let minTotalSlack = Infinity;
    let anyCritical = false;
    for (const cUid of childUids) {
      const child = taskByUid.get(cUid);
      if (!child) continue;
      if (child.lateStart && (!minLS || new Date(child.lateStart) < minLS)) minLS = new Date(child.lateStart);
      if (child.lateFinish && (!maxLF || new Date(child.lateFinish) > maxLF)) maxLF = new Date(child.lateFinish);
      if ((child.totalSlackMins ?? 0) < minTotalSlack) minTotalSlack = child.totalSlackMins ?? 0;
      if (child.isCritical) anyCritical = true;
    }
    t.lateStart = (minLS ?? new Date(t.earlyStart)).toISOString();
    t.lateFinish = (maxLF ?? new Date(t.earlyFinish)).toISOString();
    t.totalSlackMins = Number.isFinite(minTotalSlack) ? minTotalSlack : 0;
    t.startSlackMins = t.totalSlackMins;
    t.finishSlackMins = t.totalSlackMins;
    t.freeSlackMins = Math.max(0, t.totalSlackMins);
    t.isCritical = anyCritical;
  }

  // 7. Resource Assignments, Costs, Contours, Timephased Matrix (MSP_TIMEPHASED_DATA) & EVM
  const resourceByUid = new Map();
  for (const r of resources) {
    normalizeResourceRateTables(r);
    r.workMins = 0;
    r.actualWorkMins = 0;
    r.remainingWorkMins = 0;
    r.cost = 0;
    r.actualCost = 0;
    r.remainingCost = 0;
    r.peakUnits = 0;
    r.isOverallocated = false;
    r.dailyWorkMins = {};
    r.dailyCost = {};
    resourceByUid.set(r.uid, r);
  }

  const assnsByTask = new Map();
  for (const a of assignments) {
    if (!assnsByTask.has(a.taskUid)) assnsByTask.set(a.taskUid, []);
    assnsByTask.get(a.taskUid).push(a);
  }

  // Leaf Task Work/Cost, Timephased Daily Work/Cost & EVM Calculation
  for (const t of tasks) {
    if (t.isSummary) continue;
    const taskAssns = assnsByTask.get(t.uid) ?? [];
    const pct = Math.min(100, Math.max(0, Number(t.percentComplete) || 0));
    t.percentComplete = pct;
    t.actualDurationMins = Math.round((t.durationMins * pct) / 100);
    t.remainingDurationMins = t.durationMins - t.actualDurationMins;
    t.dailyWorkMins = {};
    t.dailyCost = {};

    // Collect working days for this task's scheduled span [t.startDate, t.finishDate] (excluding split gap days)
    const tCal = getTaskCalendar(t);
    const taskWorkingDays = [];
    if (!t.isMilestone && t.durationMins > 0 && t.isActive !== false) {
      const segments = Array.isArray(t.splitParts) && t.splitParts.length > 0
        ? t.splitParts
        : [{ startDate: t.startDate, finishDate: t.finishDate }];
      for (const seg of segments) {
        const cur = new Date(seg.startDate);
        const end = new Date(seg.finishDate);
        cur.setUTCHours(0, 0, 0, 0);
        for (let guard = 0; guard < 1500 && cur <= end; guard++) {
          const key = CalendarEngine.dateKey(cur);
          const dayEnd = new Date(cur);
          dayEnd.setUTCHours(23, 59, 59, 999);
          const overlapStart = new Date(Math.max(new Date(seg.startDate).getTime(), cur.getTime()));
          const overlapEnd = new Date(Math.min(end.getTime(), dayEnd.getTime()));
          if (overlapEnd > overlapStart && tCal.isWorkingDay(cur) && !taskWorkingDays.includes(key)) {
            taskWorkingDays.push(key);
          }
          cur.setUTCDate(cur.getUTCDate() + 1);
        }
      }
    }

    let totalWork = 0;
    let totalActWork = 0;
    let totalAssnCost = 0;
    let totalAssnActCost = 0;
    const resNames = [];

    for (const a of taskAssns) {
      const res = resourceByUid.get(a.resUid);
      const units = Number(a.units) || 1.0;
      const baseWorkMins = a.workMins != null ? Number(a.workMins) : Math.round(t.durationMins * units);
      a.costRateTable = Number(a.costRateTable ?? 0);

      const dist = distributeAssignmentDailyWork(
        baseWorkMins,
        a.workContour ?? PjWorkContourType.pjFlat,
        taskWorkingDays,
        a.dailyWorkOverrides
      );
      const workMins = dist.effectiveWorkMins;
      a.workMins = workMins;
      a.workContour = dist.effectiveContour;
      a.dailyWorkMins = dist.dailyWorkMins;
      a.dailyCost = {};
      a.actualWorkMins = Math.round((workMins * pct) / 100);
      a.remainingWorkMins = workMins - a.actualWorkMins;
      a.startDate = t.startDate;
      a.finishDate = t.finishDate;
      a.contourBuckets = generateWorkContourBuckets(workMins, a.workContour ?? PjWorkContourType.pjFlat);

      let cost = 0;
      let actCost = 0;
      if (res) {
        const rateEntry = res.rateTables?.[a.costRateTable] ?? res.rateTables?.[0] ?? {
          stdRate: res.stdRate || 0,
          ovtRate: res.ovtRate || 0,
          costPerUse: res.costPerUse || 0,
        };
        const rateSuffix = a.costRateTable > 0 ? `/${rateEntry.code}` : "";
        resNames.push(
          units === 1 && !rateSuffix
            ? res.name
            : `${res.name}[${Math.round(units * 100)}%${rateSuffix}]`
        );

        if (res.type === PjResourceTypes.pjResourceTypeWork) {
          const hours = workMins / 60;
          const actHours = a.actualWorkMins / 60;
          const rate = Number(rateEntry.stdRate) || 0;
          const perUse = Number(rateEntry.costPerUse) || 0;
          cost = hours * rate + perUse;
          actCost = actHours * rate + (pct > 0 ? perUse : 0);

          let firstDay = true;
          for (const [dKey, dMins] of Object.entries(a.dailyWorkMins)) {
            const dCost = Number(((dMins / 60) * rate + (firstDay ? perUse : 0)).toFixed(2));
            firstDay = false;
            a.dailyCost[dKey] = dCost;
            t.dailyWorkMins[dKey] = (t.dailyWorkMins[dKey] || 0) + dMins;
            t.dailyCost[dKey] = Number(((t.dailyCost[dKey] || 0) + dCost).toFixed(2));
            res.dailyWorkMins[dKey] = (res.dailyWorkMins[dKey] || 0) + dMins;
            res.dailyCost[dKey] = Number(((res.dailyCost[dKey] || 0) + dCost).toFixed(2));
          }
        } else if (res.type === PjResourceTypes.pjResourceTypeMaterial) {
          const rate = Number(rateEntry.stdRate) || 0;
          const perUse = Number(rateEntry.costPerUse) || 0;
          cost = units * rate + perUse;
          actCost = (cost * pct) / 100;
          const nDays = Math.max(1, taskWorkingDays.length);
          for (const dKey of taskWorkingDays) {
            const dCost = Number((cost / nDays).toFixed(2));
            a.dailyCost[dKey] = dCost;
            t.dailyCost[dKey] = Number(((t.dailyCost[dKey] || 0) + dCost).toFixed(2));
            res.dailyCost[dKey] = Number(((res.dailyCost[dKey] || 0) + dCost).toFixed(2));
          }
        } else {
          cost = Number(a.cost) || 0;
          actCost = (cost * pct) / 100;
        }
        if (t.isActive !== false) {
          res.workMins += workMins;
          res.actualWorkMins += a.actualWorkMins;
          res.remainingWorkMins += a.remainingWorkMins;
          res.cost = Number((res.cost + cost).toFixed(2));
          res.actualCost = Number((res.actualCost + actCost).toFixed(2));
          res.remainingCost = Number((res.cost - res.actualCost).toFixed(2));
        }
      }

      a.cost = Number(cost.toFixed(2));
      a.actualCost = Number(actCost.toFixed(2));
      a.remainingCost = Number((a.cost - a.actualCost).toFixed(2));

      totalWork += workMins;
      totalActWork += a.actualWorkMins;
      totalAssnCost += a.cost;
      totalAssnActCost += a.actualCost;
    }

    const fixedCost = Number(t.fixedCost) || 0;
    let fixedActCost = 0;
    if (t.fixedCostAccrual === PjAccrueAt.pjStart) fixedActCost = pct > 0 ? fixedCost : 0;
    else if (t.fixedCostAccrual === PjAccrueAt.pjEnd) fixedActCost = pct === 100 ? fixedCost : 0;
    else fixedActCost = (fixedCost * pct) / 100;

    t.workMins = taskAssns.length > 0 ? totalWork : Number(t.workMins) || 0;
    t.actualWorkMins = taskAssns.length > 0 ? totalActWork : Math.round((t.workMins * pct) / 100);
    t.remainingWorkMins = t.workMins - t.actualWorkMins;
    t.percentWorkComplete = t.workMins > 0 ? Math.round((t.actualWorkMins / t.workMins) * 100) : pct;

    t.cost = Number((totalAssnCost + fixedCost).toFixed(2));
    t.actualCost = Number((totalAssnActCost + fixedActCost).toFixed(2));
    t.remainingCost = Number((t.cost - t.actualCost).toFixed(2));
    t.resourceNames = resNames.join(", ");

    // Active Baseline (0..10 in MSP_TASK_BASELINES) & Schedule/Cost/Work Variances
    const bSlot =
      activeBaselineIndex === 0
        ? {
            start: t.baselineStart,
            finish: t.baselineFinish,
            durationMins: t.baselineDurationMins,
            cost: t.baselineCost,
            workMins: t.baselineWorkMins,
          }
        : t.baselines?.[activeBaselineIndex] || {};

    t.activeBaselineStart = bSlot.start || null;
    t.activeBaselineFinish = bSlot.finish || null;
    t.activeBaselineDurationMins = bSlot.durationMins ?? null;
    t.activeBaselineCost = bSlot.cost ?? null;
    t.activeBaselineWorkMins = bSlot.workMins ?? null;

    t.startVarianceMins = t.activeBaselineStart ? tCal.effectiveDateDifference(t.activeBaselineStart, t.startDate) : 0;
    t.finishVarianceMins = t.activeBaselineFinish ? tCal.effectiveDateDifference(t.activeBaselineFinish, t.finishDate) : 0;
    t.durationVarianceMins = t.activeBaselineDurationMins != null ? (t.durationMins || 0) - Number(t.activeBaselineDurationMins) : 0;
    t.costVarianceBaseline = t.activeBaselineCost != null ? Number(((t.cost || 0) - Number(t.activeBaselineCost)).toFixed(2)) : 0;
    t.workVarianceMins = t.activeBaselineWorkMins != null ? (t.workMins || 0) - Number(t.activeBaselineWorkMins) : 0;

    // Earned Value Management (BCWS, BCWP, ACWP, SV, CV, SPI, CPI, EAC, VAC)
    const baseCost = t.activeBaselineCost != null ? Number(t.activeBaselineCost) : t.cost;
    const baseStart = new Date(t.activeBaselineStart || t.startDate);
    const baseFinish = new Date(t.activeBaselineFinish || t.finishDate);
    let plannedFraction = 0;
    if (statusDate >= baseFinish) {
      plannedFraction = 1;
    } else if (statusDate > baseStart) {
      const elapsed = tCal.effectiveDateDifference(baseStart, statusDate);
      const totalBaseDur = Math.max(1, tCal.effectiveDateDifference(baseStart, baseFinish));
      plannedFraction = Math.min(1, Math.max(0, elapsed / totalBaseDur));
    }
    const evPct = project.earnedValueMethod === 1 ? (t.physicalPercentComplete ?? pct) : pct;
    t.bcws = Number((baseCost * plannedFraction).toFixed(2));
    t.bcwp = Number((baseCost * (evPct / 100)).toFixed(2));
    t.acwp = t.actualCost;
    t.sv = Number((t.bcwp - t.bcws).toFixed(2));
    t.cv = Number((t.bcwp - t.acwp).toFixed(2));
    t.spi = t.bcws > 0 ? Number((t.bcwp / t.bcws).toFixed(2)) : 1.0;
    t.cpi = t.acwp > 0 ? Number((t.bcwp / t.acwp).toFixed(2)) : 1.0;
    t.eac = t.cpi > 0 ? Number((t.acwp + (baseCost - t.bcwp) / t.cpi).toFixed(2)) : baseCost;
    t.vac = Number((baseCost - t.eac).toFixed(2));
  }

  // Summary Task Work, Cost, Timephased, Baseline Variances & EVM Rollup
  for (const t of tasksByLevelDesc) {
    if (!t.isSummary) continue;
    const childUids = childrenByParent.get(t.uid) ?? [];
    let w = 0, aw = 0, c = 0, ac = 0, bcws = 0, bcwp = 0, acwp = 0, durWeight = 0, durComp = 0;
    const sumDailyWork = {};
    const sumDailyCost = {};
    for (const cUid of childUids) {
      const child = taskByUid.get(cUid);
      if (!child || child.isActive === false) continue;
      w += child.workMins || 0;
      aw += child.actualWorkMins || 0;
      c += child.cost || 0;
      ac += child.actualCost || 0;
      bcws += child.bcws || 0;
      bcwp += child.bcwp || 0;
      acwp += child.acwp || 0;
      durWeight += child.durationMins || 0;
      durComp += (child.durationMins || 0) * ((child.percentComplete || 0) / 100);
      for (const [dk, dm] of Object.entries(child.dailyWorkMins || {})) {
        sumDailyWork[dk] = (sumDailyWork[dk] || 0) + dm;
      }
      for (const [dk, dc] of Object.entries(child.dailyCost || {})) {
        sumDailyCost[dk] = Number(((sumDailyCost[dk] || 0) + dc).toFixed(2));
      }
    }
    const fixedCost = Number(t.fixedCost) || 0;
    t.workMins = w;
    t.actualWorkMins = aw;
    t.remainingWorkMins = w - aw;
    t.cost = Number((c + fixedCost).toFixed(2));
    t.actualCost = Number(ac.toFixed(2));
    t.remainingCost = Number((t.cost - t.actualCost).toFixed(2));
    t.dailyWorkMins = sumDailyWork;
    t.dailyCost = sumDailyCost;
    t.percentComplete = durWeight > 0 ? Math.round((durComp / durWeight) * 100) : 0;
    t.percentWorkComplete = w > 0 ? Math.round((aw / w) * 100) : t.percentComplete;
    t.bcws = Number(bcws.toFixed(2));
    t.bcwp = Number(bcwp.toFixed(2));
    t.acwp = Number(acwp.toFixed(2));
    t.sv = Number((t.bcwp - t.bcws).toFixed(2));
    t.cv = Number((t.bcwp - t.acwp).toFixed(2));
    t.spi = t.bcws > 0 ? Number((t.bcwp / t.bcws).toFixed(2)) : 1.0;
    t.cpi = t.acwp > 0 ? Number((t.bcwp / t.acwp).toFixed(2)) : 1.0;

    const bSlot =
      activeBaselineIndex === 0
        ? {
            start: t.baselineStart,
            finish: t.baselineFinish,
            durationMins: t.baselineDurationMins,
            cost: t.baselineCost,
            workMins: t.baselineWorkMins,
          }
        : t.baselines?.[activeBaselineIndex] || {};
    t.activeBaselineStart = bSlot.start || null;
    t.activeBaselineFinish = bSlot.finish || null;
    t.activeBaselineDurationMins = bSlot.durationMins ?? null;
    t.activeBaselineCost = bSlot.cost ?? null;
    t.activeBaselineWorkMins = bSlot.workMins ?? null;
    t.startVarianceMins = t.activeBaselineStart ? cal.effectiveDateDifference(t.activeBaselineStart, t.startDate) : 0;
    t.finishVarianceMins = t.activeBaselineFinish ? cal.effectiveDateDifference(t.activeBaselineFinish, t.finishDate) : 0;
    t.durationVarianceMins = t.activeBaselineDurationMins != null ? (t.durationMins || 0) - Number(t.activeBaselineDurationMins) : 0;
    t.costVarianceBaseline = t.activeBaselineCost != null ? Number(((t.cost || 0) - Number(t.activeBaselineCost)).toFixed(2)) : 0;
    t.workVarianceMins = t.activeBaselineWorkMins != null ? (t.workMins || 0) - Number(t.activeBaselineWorkMins) : 0;
  }

  // 9. PERT 3-Point Weighted Duration Analysis: Te = (wO*O + wM*M + wP*P) / (wO + wM + wP), sigma = (P - O) / 6
  const pertW = project.pertWeights ?? { opt: 1, exp: 4, pess: 1 };
  const wO = Math.max(0, Number(pertW.opt ?? 1));
  const wM = Math.max(0, Number(pertW.exp ?? 4));
  const wP = Math.max(0, Number(pertW.pess ?? 1));
  const wSum = Math.max(1, wO + wM + wP);
  project.pertWeights = { opt: wO, exp: wM, pess: wP };

  let criticalExpectedMins = 0;
  let criticalVarianceDaysSq = 0;

  for (const t of tasks) {
    if (t.isSummary) continue;
    const baseDur = t.durationMins || 0;
    const opt = t.pertOptMins != null ? Math.max(0, Number(t.pertOptMins)) : baseDur;
    const exp = t.pertExpMins != null ? Math.max(0, Number(t.pertExpMins)) : baseDur;
    const pess = t.pertPessMins != null ? Math.max(opt, Number(t.pertPessMins)) : baseDur;
    t.pertOptMins = opt;
    t.pertExpMins = exp;
    t.pertPessMins = pess;
    t.pertExpectedMins = Math.round((wO * opt + wM * exp + wP * pess) / wSum);
    t.pertStdDevMins = Math.max(0, Math.round((pess - opt) / 6));
    const sigmaDays = t.pertStdDevMins / minsPerDay;
    t.pertVarianceDaysSq = Number((sigmaDays * sigmaDays).toFixed(4));

    if (t.isCritical && t.isActive !== false) {
      criticalExpectedMins += t.pertExpectedMins;
      criticalVarianceDaysSq += sigmaDays * sigmaDays;
    }
  }

  for (const t of tasksByLevelDesc) {
    if (!t.isSummary) continue;
    const childUids = childrenByParent.get(t.uid) ?? [];
    let sumExpected = 0;
    let sumVar = 0;
    for (const cUid of childUids) {
      const child = taskByUid.get(cUid);
      if (!child || child.isActive === false) continue;
      sumExpected += child.pertExpectedMins || 0;
      sumVar += child.pertVarianceDaysSq || 0;
    }
    t.pertExpectedMins = sumExpected;
    t.pertVarianceDaysSq = Number(sumVar.toFixed(4));
    t.pertStdDevMins = Math.round(Math.sqrt(sumVar) * minsPerDay);
  }

  const pertSummary = {
    weights: project.pertWeights,
    criticalExpectedDays: Number((criticalExpectedMins / minsPerDay).toFixed(2)),
    criticalVarianceDaysSq: Number(criticalVarianceDaysSq.toFixed(4)),
    criticalStdDevDays: Number(Math.sqrt(criticalVarianceDaysSq).toFixed(2)),
  };

  // Evaluate Formula & Graphical Indicator Custom Columns (MSP_CUSTOM_FIELDS)
  const customColumns = projectState.customColumns || [];
  for (const col of customColumns) {
    if (col.dataType === "formula" || col.dataType === "indicator") {
      for (const t of tasks) {
        t.customFields = t.customFields || {};
        t.customFields[col.id] = evaluateTaskCustomColumn(t, col, minsPerDay);
      }
    }
  }

  // 8. Daily Resource Allocation & Overallocation Detection (RES_IS_OVERALLOCATED / RES_PEAK)
  const dailyResourceUsage = new Map(); // resUid -> Map('YYYY-MM-DD' -> totalUnits)
  for (const r of resources) {
    dailyResourceUsage.set(r.uid, new Map());
  }

  for (const a of assignments) {
    const t = taskByUid.get(a.taskUid);
    const res = resourceByUid.get(a.resUid);
    if (!t || t.isSummary || t.isActive === false || !res || res.type !== PjResourceTypes.pjResourceTypeWork) continue;
    const usageMap = dailyResourceUsage.get(res.uid);
    for (const [key, mins] of Object.entries(a.dailyWorkMins || {})) {
      if (mins <= 0) continue;
      const hasOverride = a.dailyWorkOverrides && a.dailyWorkOverrides[key] != null;
      const dayUnits = hasOverride ? Number(a.dailyWorkOverrides[key]) / minsPerDay : Number(a.units) || 1.0;
      const nextVal = (usageMap.get(key) || 0) + dayUnits;
      usageMap.set(key, Number(nextVal.toFixed(4)));
    }
  }

  for (const r of resources) {
    const usageMap = dailyResourceUsage.get(r.uid);
    let peak = 0;
    const overallocatedDays = [];
    for (const [day, units] of usageMap.entries()) {
      if (units > peak) peak = units;
      if (units > (r.maxUnits || 1.0) + 1e-6) {
        overallocatedDays.push({ date: day, units });
      }
    }
    r.peakUnits = peak;
    r.isOverallocated = overallocatedDays.length > 0;
    r.overallocatedDays = overallocatedDays;
    r.dailyUsage = Object.fromEntries(usageMap);
  }

  // Attach overallocated assignment warnings to StartDriver
  for (const a of assignments) {
    const r = resourceByUid.get(a.resUid);
    if (r?.isOverallocated) {
      const drv = startDrivers.get(a.taskUid);
      if (drv) {
        drv.overAllocatedAssignments = drv.overAllocatedAssignments ?? [];
        drv.overAllocatedAssignments.push({
          assnUid: a.uid,
          resUid: r.uid,
          resName: r.name,
          peakUnits: r.peakUnits,
          maxUnits: r.maxUnits,
        });
      }
    }
  }

  return {
    ...projectState,
    project,
    tasks,
    links: validLinks,
    resources,
    assignments,
    calendars,
    startDrivers: Object.fromEntries(startDrivers),
    pertSummary,
    errors,
  };
}

/**
 * Resource Leveling Engine (DOLEVEL / LEVEL_ORDER / LEVEL_WITHINFLOAT)
 * Resolves work-resource overallocations by delaying lower-priority / higher-slack tasks.
 */
export function levelResources(projectState, options = {}) {
  const { withinSlackOnly = false } = options;
  let state = recalculateProject(projectState);

  // Save PreleveledStart / PreleveledFinish before leveling
  for (const t of state.tasks) {
    if (!t.preleveledStart) t.preleveledStart = t.startDate;
    if (!t.preleveledFinish) t.preleveledFinish = t.finishDate;
  }

  const minsPerDay = (state.project.hoursPerDay || 8) * 60;
  const leveledAdjustments = [];

  for (let pass = 0; pass < 30; pass++) {
    const overallocatedRes = state.resources.filter((r) => r.isOverallocated && r.canLevel !== false);
    if (overallocatedRes.length === 0) break;

    let madeChange = false;
    for (const res of overallocatedRes) {
      const conflictDay = res.overallocatedDays?.[0]?.date;
      if (!conflictDay) continue;

      // Find all non-summary, active tasks assigned to `res` that overlap `conflictDay`
      const candidateAssns = state.assignments.filter((a) => a.resUid === res.uid);
      const overlappingTasks = [];
      for (const a of candidateAssns) {
        const t = state.tasks.find((task) => task.uid === a.taskUid);
        if (!t || t.isSummary || t.priority === 1000) continue; // 1000 = pjPriorityDoNotLevel
        const sKey = t.startDate.slice(0, 10);
        const fKey = t.finishDate.slice(0, 10);
        if (sKey <= conflictDay && conflictDay <= fKey) {
          overlappingTasks.push(t);
        }
      }

      if (overlappingTasks.length <= 1) continue;

      // Sort by Standard/Priority Leveling Order:
      // Higher priority value, earlier start date, and critical tasks stay first;
      // the last task in the sorted array gets delayed by 1 working day.
      overlappingTasks.sort((a, b) => {
        if ((b.priority ?? 500) !== (a.priority ?? 500)) return (b.priority ?? 500) - (a.priority ?? 500);
        if ((a.totalSlackMins ?? 0) !== (b.totalSlackMins ?? 0)) return (a.totalSlackMins ?? 0) - (b.totalSlackMins ?? 0);
        return a.id - b.id;
      });

      const taskToDelay = overlappingTasks[overlappingTasks.length - 1];
      const nextDelay = (taskToDelay.levelingDelayMins || 0) + minsPerDay;
      if (withinSlackOnly && nextDelay > (taskToDelay.totalSlackMins || 0)) {
        continue;
      }

      taskToDelay.levelingDelayMins = nextDelay;
      leveledAdjustments.push({
        taskUid: taskToDelay.uid,
        taskName: taskToDelay.name,
        resourceName: res.name,
        conflictDay,
        newLevelingDelayMins: nextDelay,
      });
      madeChange = true;
      break;
    }

    if (!madeChange) break;
    state = recalculateProject(state);
  }

  return {
    ...state,
    leveledAdjustments,
  };
}

/**
 * MSPDI XML Exporter (Microsoft Project Data Interchange Schema)
 * Exports the project so it can be opened directly in Microsoft Project (`WINPROJ.EXE`).
 */
export function exportToMspdiXml(state) {
  const esc = (v) =>
    String(v ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;");

  const minsToPtDuration = (mins) => {
    const m = Math.max(0, Math.round(Number(mins) || 0));
    const hrs = Math.floor(m / 60);
    const remM = m % 60;
    return `PT${hrs}H${remM}M0S`;
  };

  const p = state.project;
  const tasksXml = state.tasks
    .map((t) => {
      const predLinks = state.links
        .filter((l) => l.succUid === t.uid)
        .map(
          (l) => `      <PredecessorLink>
        <PredecessorUID>${l.predUid}</PredecessorUID>
        <Type>${l.type}</Type>
        <CrossProject>0</CrossProject>
        <LinkLag>${(Number(l.lagMins) || 0) * 10}</LinkLag>
        <LagFormat>7</LagFormat>
      </PredecessorLink>`
        )
        .join("\n");

      return `    <Task>
      <UID>${t.uid}</UID>
      <ID>${t.id}</ID>
      <Name>${esc(t.name)}</Name>
      <Type>${t.type ?? 0}</Type>
      <IsNull>0</IsNull>
      <WBS>${esc(t.wbs)}</WBS>
      <OutlineNumber>${esc(t.outlineNumber)}</OutlineNumber>
      <OutlineLevel>${t.outlineLevel}</OutlineLevel>
      <Priority>${t.priority ?? 500}</Priority>
      <Start>${esc(t.startDate)}</Start>
      <Finish>${esc(t.finishDate)}</Finish>
      <Duration>${minsToPtDuration(t.durationMins)}</Duration>
      <DurationFormat>7</DurationFormat>
      <Work>${minsToPtDuration(t.workMins)}</Work>
      <PercentComplete>${t.percentComplete ?? 0}</PercentComplete>
      <PercentWorkComplete>${t.percentWorkComplete ?? 0}</PercentWorkComplete>
      <FixedCost>${t.fixedCost ?? 0}</FixedCost>
      <FixedCostAccrual>${t.fixedCostAccrual ?? 3}</FixedCostAccrual>
      <Cost>${t.cost ?? 0}</Cost>
      <ActualCost>${t.actualCost ?? 0}</ActualCost>
      <RemainingCost>${t.remainingCost ?? 0}</RemainingCost>
      <Summary>${t.isSummary ? 1 : 0}</Summary>
      <Critical>${t.isCritical ? 1 : 0}</Critical>
      <Milestone>${t.isMilestone ? 1 : 0}</Milestone>
      <Manual>${t.isManual ? 1 : 0}</Manual>
      <EffortDriven>${t.isEffortDriven ? 1 : 0}</EffortDriven>
      <ConstraintType>${t.constraintType ?? 0}</ConstraintType>
      ${t.constraintDate ? `<ConstraintDate>${esc(t.constraintDate)}</ConstraintDate>` : ""}
      ${t.deadline ? `<Deadline>${esc(t.deadline)}</Deadline>` : ""}
      <EarlyStart>${esc(t.earlyStart)}</EarlyStart>
      <EarlyFinish>${esc(t.earlyFinish)}</EarlyFinish>
      <LateStart>${esc(t.lateStart)}</LateStart>
      <LateFinish>${esc(t.lateFinish)}</LateFinish>
      <FreeSlack>${(t.freeSlackMins ?? 0) * 10}</FreeSlack>
      <TotalSlack>${(t.totalSlackMins ?? 0) * 10}</TotalSlack>
      <LevelingDelay>${(t.levelingDelayMins ?? 0) * 10}</LevelingDelay>
      <BCWS>${t.bcws ?? 0}</BCWS>
      <BCWP>${t.bcwp ?? 0}</BCWP>
      <ACWP>${t.acwp ?? 0}</ACWP>
      <SV>${t.sv ?? 0}</SV>
      <CV>${t.cv ?? 0}</CV>
${predLinks}
    </Task>`;
    })
    .join("\n");

  const resourcesXml = state.resources
    .map(
      (r) => `    <Resource>
      <UID>${r.uid}</UID>
      <ID>${r.id}</ID>
      <Name>${esc(r.name)}</Name>
      <Initials>${esc(r.initials)}</Initials>
      <Group>${esc(r.group)}</Group>
      <Type>${r.type ?? 0}</Type>
      <MaxUnits>${r.maxUnits ?? 1}</MaxUnits>
      <PeakUnits>${r.peakUnits ?? 0}</PeakUnits>
      <OverAllocated>${r.isOverallocated ? 1 : 0}</OverAllocated>
      <StandardRate>${r.stdRate ?? 0}</StandardRate>
      <OvertimeRate>${r.ovtRate ?? 0}</OvertimeRate>
      <CostPerUse>${r.costPerUse ?? 0}</CostPerUse>
      <Work>${minsToPtDuration(r.workMins)}</Work>
      <Cost>${r.cost ?? 0}</Cost>
    </Resource>`
    )
    .join("\n");

  const assignmentsXml = state.assignments
    .map(
      (a) => `    <Assignment>
      <UID>${a.uid}</UID>
      <TaskUID>${a.taskUid}</TaskUID>
      <ResourceUID>${a.resUid}</ResourceUID>
      <Units>${a.units ?? 1}</Units>
      <Work>${minsToPtDuration(a.workMins)}</Work>
      <Start>${esc(a.startDate)}</Start>
      <Finish>${esc(a.finishDate)}</Finish>
      <WorkContour>${a.workContour ?? 0}</WorkContour>
      <Cost>${a.cost ?? 0}</Cost>
      <ActualCost>${a.actualCost ?? 0}</ActualCost>
      <RemainingCost>${a.remainingCost ?? 0}</RemainingCost>
    </Assignment>`
    )
    .join("\n");

  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Project xmlns="http://schemas.microsoft.com/project">
  <SaveVersion>14</SaveVersion>
  <Name>${esc(p.name)}</Name>
  <Title>${esc(p.title || p.name)}</Title>
  <Manager>${esc(p.manager || "")}</Manager>
  <Company>${esc(p.company || "")}</Company>
  <ScheduleFromStart>${p.scheduleFromStart !== false ? 1 : 0}</ScheduleFromStart>
  <StartDate>${esc(p.startDate)}</StartDate>
  <FinishDate>${esc(p.finishDate)}</FinishDate>
  <StatusDate>${esc(p.statusDate || p.startDate)}</StatusDate>
  <MinutesPerDay>${(p.hoursPerDay || 8) * 60}</MinutesPerDay>
  <MinutesPerWeek>${(p.hoursPerWeek || 40) * 60}</MinutesPerWeek>
  <DaysPerMonth>${p.daysPerMonth || 20}</DaysPerMonth>
  <DefaultTaskType>${p.defaultTaskType ?? 0}</DefaultTaskType>
  <DefaultEffortDriven>${p.defaultEffortDriven ? 1 : 0}</DefaultEffortDriven>
  <HonorConstraints>${p.honorConstraints !== false ? 1 : 0}</HonorConstraints>
  <MultipleCriticalPaths>${p.multipleCriticalPaths ? 1 : 0}</MultipleCriticalPaths>
  <Tasks>
${tasksXml}
  </Tasks>
  <Resources>
${resourcesXml}
  </Resources>
  <Assignments>
${assignmentsXml}
  </Assignments>
</Project>`;
}

/**
 * Parse Microsoft Project Predecessor Shorthand String
 * e.g. "2, 3FS+2d, 5SS-1d, 6FF+4h" -> Array of { predUid, type, lagMins }
 */
export function parsePredecessorString(str, tasks, minsPerDay = 480) {
  const raw = String(str ?? "").trim();
  if (!raw || raw === "—") return [];
  const taskById = new Map();
  for (const t of tasks) {
    taskById.set(Number(t.id), t);
  }

  const typeMap = {
    FF: PjTaskLinkType.pjFinishToFinish,
    FS: PjTaskLinkType.pjFinishToStart,
    SF: PjTaskLinkType.pjStartToFinish,
    SS: PjTaskLinkType.pjStartToStart,
  };

  const results = [];
  const tokens = raw.split(/[;,]+/).map((s) => s.trim()).filter(Boolean);
  for (const tok of tokens) {
    const m = /^(\d+)\s*(FS|SS|FF|SF)?\s*([+-]\s*\d+(?:\.\d+)?\s*[dDhHmMwW]?)?$/i.exec(tok);
    if (!m) continue;
    const predId = Number(m[1]);
    const predTask = taskById.get(predId);
    if (!predTask) continue;
    const typeKey = (m[2] || "FS").toUpperCase();
    const type = typeMap[typeKey] ?? PjTaskLinkType.pjFinishToStart;
    let lagMins = 0;
    if (m[3]) {
      const lagClean = m[3].replace(/\s+/g, "");
      const lm = /^([+-]?\d+(?:\.\d+)?)([dDhHmMwW])?$/.exec(lagClean);
      if (lm) {
        const num = Number(lm[1]);
        const unit = (lm[2] || "d").toLowerCase();
        if (unit === "h") lagMins = Math.round(num * 60);
        else if (unit === "m") lagMins = Math.round(num);
        else if (unit === "w") lagMins = Math.round(num * minsPerDay * 5);
        else lagMins = Math.round(num * minsPerDay);
      }
    }
    results.push({ predUid: predTask.uid, type, lagMins });
  }
  return results;
}

/**
 * Import OLE2 Compound Document (.mpp), JSON Project Snapshot (.json), MSPDI XML (.xml), or CSV (.csv)
 */
export function parseMspdiXmlOrCsv(content, fileName = "Imported Project") {
  const trimmed = String(content ?? "").trim();

  // 1. JSON Project Snapshot (.json)
  if (trimmed.startsWith("{")) {
    const parsed = JSON.parse(trimmed);
    return {
      name: parsed.project?.name || parsed.name || fileName.replace(/\.[^.]+$/, ""),
      startDate: parsed.project?.startDate || parsed.startDate || "2026-11-23T08:00:00.000Z",
      tasks: Array.isArray(parsed.tasks) ? parsed.tasks : [],
      links: Array.isArray(parsed.links) ? parsed.links : [],
      resources: Array.isArray(parsed.resources) ? parsed.resources : [],
      assignments: Array.isArray(parsed.assignments) ? parsed.assignments : [],
    };
  }

  // 2. Native OLE2 Compound Document (.mpp — MPP14 / MPP12 / MPP9)
  if (
    fileName.toLowerCase().endsWith(".mpp") ||
    trimmed.startsWith("BASE64:") ||
    trimmed.startsWith("\u00d0\u00cf\u0011\u00e0")
  ) {
    const buf = trimmed.startsWith("BASE64:")
      ? Buffer.from(trimmed.slice(7), "base64")
      : Buffer.from(trimmed, "binary");

    // Verify OLE2 magic header D0 CF 11 E0 A1 B1 1A E1 (or extract UTF-16LE task strings from TBkndTask / Props streams)
    const isOle2 =
      buf.length >= 8 &&
      buf[0] === 0xd0 &&
      buf[1] === 0xcf &&
      buf[2] === 0x11 &&
      buf[3] === 0xe0;

    // Scan UTF-16LE strings inside the OLE2 streams (excluding OLE2 directory names like Root Entry, TBkndTask, Props, etc.)
    const ignoredNames = new Set([
      "Root Entry",
      "Props",
      "TBkndTask",
      "TBkndRsc",
      "TBkndAssn",
      "TBkndCons",
      "TBkndCal",
      "MSProject.MPP14",
      "MSProject.MPP12",
      "MSProject.MPP9",
      "   114",
      "   214",
      "   112",
      "   212",
      "CompObj",
      "SummaryInformation",
      "DocumentSummaryInformation",
    ]);

    const utf16Strings = [];
    let currentChars = [];
    for (let i = 0; i + 1 < buf.length; i += 2) {
      const code = buf.readUInt16LE(i);
      if (code >= 0x20 && code <= 0x7e) {
        currentChars.push(String.fromCharCode(code));
      } else {
        if (currentChars.length >= 4 && currentChars.length <= 80) {
          const str = currentChars.join("").trim();
          if (
            str.length >= 4 &&
            /[A-Za-z]{3}/.test(str) &&
            !ignoredNames.has(str) &&
            !str.startsWith("PID_") &&
            !str.startsWith("MSP_")
          ) {
            utf16Strings.push(str);
          }
        }
        currentChars = [];
      }
    }

    const uniqueTaskNames = [...new Set(utf16Strings)].slice(0, 40);
    const tasks = uniqueTaskNames.map((tName, idx) => ({
      uid: idx + 1,
      id: idx + 1,
      name: tName,
      outlineLevel: 1,
      parentUid: null,
      durationMins: 2 * 480,
      isMilestone: false,
      priority: 500,
      type: 0,
      constraintType: 0,
      percentComplete: 0,
      fixedCost: 0,
      sprintUid: 1,
      boardColumnUid: 1,
      notes: isOle2 ? "Extracted from OLE2 Compound Document (.mpp)" : "Imported from .mpp",
    }));

    const links = tasks.slice(1).map((t, idx) => ({
      uid: idx + 1,
      predUid: tasks[idx].uid,
      succUid: t.uid,
      type: PjTaskLinkType.pjFinishToStart,
      lagMins: 0,
    }));

    return {
      name: fileName.replace(/\.[^.]+$/, ""),
      startDate: "2026-11-23T08:00:00.000Z",
      tasks,
      links,
      resources: [],
      assignments: [],
    };
  }

  const ptToMins = (pt) => {
    if (!pt) return 480;
    const m = /PT(?:(\d+)H)?(?:(\d+)M)?/i.exec(pt);
    if (!m) return 480;
    return (Number(m[1] || 0) * 60) + Number(m[2] || 0);
  };
  const tagVal = (block, tag) => {
    const re = new RegExp(`<${tag}[^>]*>([\\s\\S]*?)<\\/${tag}>`, "i");
    const m = re.exec(block);
    return m ? m[1].trim() : null;
  };

  if (trimmed.startsWith("<")) {
    // Parse MSPDI XML
    const name = tagVal(trimmed, "Name") || tagVal(trimmed, "Title") || fileName.replace(/\.[^.]+$/, "");
    const startDate = tagVal(trimmed, "StartDate") || new Date().toISOString().slice(0, 10) + "T08:00:00.000Z";
    const tasks = [];
    const links = [];
    let linkUid = 1;

    const taskBlocks = trimmed.match(/<Task>[\s\S]*?<\/Task>/gi) || [];
    for (const tb of taskBlocks) {
      const uid = Number(tagVal(tb, "UID") ?? tasks.length + 1);
      const id = Number(tagVal(tb, "ID") ?? uid);
      if (uid === 0 && id === 0) continue; // Skip Project Summary Task 0 if present
      const tName = tagVal(tb, "Name") || `Task ${id}`;
      const outlineLevel = Math.max(1, Number(tagVal(tb, "OutlineLevel") || 1));
      const durMins = ptToMins(tagVal(tb, "Duration"));
      const pct = Number(tagVal(tb, "PercentComplete") || 0);
      const cType = Number(tagVal(tb, "ConstraintType") || 0);
      const cDate = tagVal(tb, "ConstraintDate") || null;
      const priority = Number(tagVal(tb, "Priority") || 500);
      const isManual = tagVal(tb, "Manual") === "1";
      const start = tagVal(tb, "Start") || null;

      tasks.push({
        uid,
        id,
        name: tName,
        outlineLevel,
        parentUid: null,
        durationMins: durMins,
        isMilestone: durMins === 0 || tagVal(tb, "Milestone") === "1",
        priority,
        type: Number(tagVal(tb, "Type") || 0),
        isManual,
        startDate: start,
        constraintType: cType,
        constraintDate: cDate,
        percentComplete: pct,
        fixedCost: Number(tagVal(tb, "FixedCost") || 0),
        sprintUid: 1,
        boardColumnUid: pct === 100 ? 4 : pct > 0 ? 2 : 1,
      });

      const predBlocks = tb.match(/<PredecessorLink>[\s\S]*?<\/PredecessorLink>/gi) || [];
      for (const pb of predBlocks) {
        const predUid = Number(tagVal(pb, "PredecessorUID"));
        const lType = Number(tagVal(pb, "Type") ?? 1);
        const lagTenths = Number(tagVal(pb, "LinkLag") ?? 0);
        if (predUid) {
          links.push({
            uid: linkUid++,
            predUid,
            succUid: uid,
            type: lType,
            lagMins: Math.round(lagTenths / 10),
          });
        }
      }
    }

    // Reconstruct parentUid from outlineLevel stack
    const parentStack = [];
    for (const t of tasks) {
      while (parentStack.length > 0 && parentStack[parentStack.length - 1].outlineLevel >= t.outlineLevel) {
        parentStack.pop();
      }
      t.parentUid = parentStack.length > 0 ? parentStack[parentStack.length - 1].uid : null;
      parentStack.push(t);
    }

    const resources = [];
    const resBlocks = trimmed.match(/<Resource>[\s\S]*?<\/Resource>/gi) || [];
    for (const rb of resBlocks) {
      const uid = Number(tagVal(rb, "UID") ?? resources.length + 1);
      const id = Number(tagVal(rb, "ID") ?? uid);
      if (uid === 0) continue;
      const rName = tagVal(rb, "Name");
      if (!rName) continue;
      resources.push({
        uid,
        id,
        name: rName,
        initials: tagVal(rb, "Initials") || rName.slice(0, 2).toUpperCase(),
        group: tagVal(rb, "Group") || "",
        type: Number(tagVal(rb, "Type") || 0),
        maxUnits: Number(tagVal(rb, "MaxUnits") || 1.0),
        stdRate: Number(tagVal(rb, "StandardRate") || 100),
        ovtRate: Number(tagVal(rb, "OvertimeRate") || 150),
        costPerUse: Number(tagVal(rb, "CostPerUse") || 0),
        canLevel: true,
      });
    }

    const assignments = [];
    const assnBlocks = trimmed.match(/<Assignment>[\s\S]*?<\/Assignment>/gi) || [];
    for (const ab of assnBlocks) {
      const uid = Number(tagVal(ab, "UID") ?? assignments.length + 1);
      const taskUid = Number(tagVal(ab, "TaskUID"));
      const resUid = Number(tagVal(ab, "ResourceUID"));
      if (!taskUid || !resUid || resUid <= 0) continue;
      assignments.push({
        uid,
        taskUid,
        resUid,
        units: Number(tagVal(ab, "Units") || 1.0),
        workContour: Number(tagVal(ab, "WorkContour") || 0),
      });
    }

    return { name, startDate, tasks, links, resources, assignments };
  }

  // Parse CSV: ID,Name,DurationDays,Predecessors,ResourceName,PercentComplete
  const lines = trimmed.split(/\r?\n/).map((l) => l.trim()).filter(Boolean);
  const tasks = [];
  const rawPreds = [];
  for (let i = 0; i < lines.length; i++) {
    const cols = lines[i].split(",").map((c) => c.trim());
    if (i === 0 && /^id$/i.test(cols[0])) continue; // header row
    const id = Number(cols[0]) || tasks.length + 1;
    const name = cols[1] || `Task ${id}`;
    const durDays = Number(cols[2] ?? 1);
    const predStr = cols[3] || "";
    const pct = Number(cols[4] || 0);
    tasks.push({
      uid: id,
      id,
      name,
      outlineLevel: 1,
      parentUid: null,
      durationMins: Math.max(0, Math.round(durDays * 480)),
      isMilestone: durDays === 0,
      priority: 500,
      type: 0,
      constraintType: 0,
      percentComplete: pct,
      fixedCost: 0,
      sprintUid: 1,
      boardColumnUid: pct === 100 ? 4 : pct > 0 ? 2 : 1,
    });
    rawPreds.push({ uid: id, predStr });
  }
  const links = [];
  let lUid = 1;
  for (const rp of rawPreds) {
    const parsed = parsePredecessorString(rp.predStr, tasks, 480);
    for (const p of parsed) {
      links.push({ uid: lUid++, predUid: p.predUid, succUid: rp.uid, type: p.type, lagMins: p.lagMins });
    }
  }
  return {
    name: fileName.replace(/\.[^.]+$/, ""),
    startDate: "2026-11-23T08:00:00.000Z",
    tasks,
    links,
    resources: [],
    assignments: [],
  };
}

