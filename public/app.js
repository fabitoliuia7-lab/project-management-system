const LINK_NAMES = { 0: "FF", 1: "FS", 2: "SF", 3: "SS" };
const CONTOUR_NAMES = {
  0: "Flat",
  1: "Back-Loaded",
  2: "Front-Loaded",
  3: "Double Peak",
  4: "Early Peak",
  5: "Late Peak",
  6: "Bell",
  7: "Turtle",
  8: "Contoured",
};

const RATE_TABLE_NAMES = {
  0: "A (Default)",
  1: "B (Internal)",
  2: "C (Contractor)",
  3: "D (Premium)",
  4: "E (Executive)",
};

let appState = null;
let currentUser = null;
let storageMode = "memory";
let googleEnabled = false;
let emailResetEnabled = false;
let authMode = "login"; // "login" | "register" | "forgot"
let selectedTaskUid = null;
let showCriticalPath = true;
let showBaseline = true;
let showSlack = true;
let highlightChanges = true;
let pendingCalendarExceptions = [];
const customRowHeights = new Map(); // taskUid -> heightPx (default 26)
const collapsedSummaryUids = new Set(); // summary task UIDs collapsed via outline toggle
let calendarViewDate = null; // First day of displayed month in Monthly Calendar view

const nativeFetch = window.fetch.bind(window);
window.fetch = async (input, init = {}) => {
  const url = typeof input === "string" ? input : input?.url || "";
  if (!url.startsWith("/api/")) {
    return nativeFetch(input, init);
  }
  const headers = new Headers(init.headers || {});
  const needsProjectHeader =
    !url.startsWith("/api/auth/") &&
    url !== "/api/projects/load" &&
    url !== "/api/projects/new" &&
    url !== "/api/projects/import";
  if (needsProjectHeader && appState?.project?.projUid && !headers.has("x-project-uid")) {
    headers.set("x-project-uid", appState.project.projUid);
  }
  const res = await nativeFetch(input, {
    ...init,
    credentials: "same-origin",
    headers,
  });
  if (res.status === 401 && !url.startsWith("/api/auth/")) {
    currentUser = null;
    updateAuthUi();
    openAuthDialog("Please sign in to access your saved projects.");
    throw new Error("Authentication required");
  }
  return res;
};

const CONSTRAINT_SHORT = {
  0: "ASAP",
  1: "ALAP",
  2: "MSO",
  3: "MFO",
  4: "SNET",
  5: "SNLT",
  6: "FNET",
  7: "FNLT",
};

// Light-dismiss dialog fallback for browsers without <dialog closedby> support
function attachDialogLightDismissFallback(dialog) {
  if (!dialog) return;
  if (!("closedBy" in HTMLDialogElement.prototype)) {
    dialog.addEventListener("click", (event) => {
      if (event.target !== dialog) return;
      const rect = dialog.getBoundingClientRect();
      const isDialogContent =
        rect.top <= event.clientY &&
        event.clientY <= rect.top + rect.height &&
        rect.left <= event.clientX &&
        event.clientX <= rect.left + rect.width;
      if (isDialogContent) return;
      dialog.close();
    });
  }
}

const taskDialog = document.getElementById("taskDialog");
const newTaskDialog = document.getElementById("newTaskDialog");
const calendarDialog = document.getElementById("calendarDialog");
const newProjectDialog = document.getElementById("newProjectDialog");
const addColumnDialog = document.getElementById("addColumnDialog");
const projectInfoDialog = document.getElementById("projectInfoDialog");
const recurringTaskDialog = document.getElementById("recurringTaskDialog");

[
  taskDialog,
  newTaskDialog,
  calendarDialog,
  newProjectDialog,
  addColumnDialog,
  projectInfoDialog,
  recurringTaskDialog,
].forEach(attachDialogLightDismissFallback);

document.getElementById("btnCloseTaskDialog").addEventListener("click", () => taskDialog.close());
document.getElementById("btnCancelTaskDialog").addEventListener("click", () => taskDialog.close());
document.getElementById("btnCloseNewTaskDialog").addEventListener("click", () => newTaskDialog.close());
document.getElementById("btnCancelNewTaskDialog").addEventListener("click", () => newTaskDialog.close());
document.getElementById("btnCloseCalendarDialog").addEventListener("click", () => calendarDialog.close());
document.getElementById("btnCancelCalendarDialog").addEventListener("click", () => calendarDialog.close());
document.getElementById("btnCloseNewProjDialog").addEventListener("click", () => newProjectDialog.close());
document.getElementById("btnCancelNewProjDialog").addEventListener("click", () => newProjectDialog.close());
document.getElementById("btnCloseAddColDialog").addEventListener("click", () => addColumnDialog.close());
document.getElementById("btnCancelAddColDialog").addEventListener("click", () => addColumnDialog.close());
document.getElementById("btnCloseProjInfoDialog")?.addEventListener("click", () => projectInfoDialog.close());
document.getElementById("btnCancelProjInfoDialog")?.addEventListener("click", () => projectInfoDialog.close());
document.getElementById("btnCloseRecDialog")?.addEventListener("click", () => recurringTaskDialog.close());
document.getElementById("btnCancelRecDialog")?.addEventListener("click", () => recurringTaskDialog.close());

// Synchronize vertical scroll between Task Sheet and Gantt Timeline
const sheetScroll = document.getElementById("sheetScroll");
const ganttScroll = document.getElementById("ganttScroll");
let syncingScroll = false;

sheetScroll.addEventListener("scroll", () => {
  if (syncingScroll) return;
  syncingScroll = true;
  ganttScroll.scrollTop = sheetScroll.scrollTop;
  syncingScroll = false;
});

ganttScroll.addEventListener("scroll", () => {
  if (syncingScroll) return;
  syncingScroll = true;
  sheetScroll.scrollTop = ganttScroll.scrollTop;
  syncingScroll = false;
});

// Resizable Split Pane
const splitter = document.getElementById("paneSplitter");
const ganttSplit = document.getElementById("ganttSplit");
let draggingSplitter = false;

splitter.addEventListener("mousedown", (e) => {
  e.preventDefault();
  draggingSplitter = true;
  document.body.style.cursor = "col-resize";
});

window.addEventListener("mousemove", (e) => {
  if (!draggingSplitter) return;
  const rect = ganttSplit.getBoundingClientRect();
  const pct = Math.min(80, Math.max(25, ((e.clientX - rect.left) / rect.width) * 100));
  ganttSplit.style.gridTemplateColumns = `${pct}% 4px 1fr`;
});

window.addEventListener("mouseup", () => {
  if (draggingSplitter) {
    draggingSplitter = false;
    document.body.style.cursor = "";
  }
});

// Resizable Bottom Details Pane Splitter
const detailsSplitter = document.getElementById("detailsSplitter");
const detailsPane = document.getElementById("detailsPane");
let draggingDetailsSplitter = false;
let detailsStartY = 0;
let detailsStartH = 205;

if (detailsSplitter) {
  detailsSplitter.addEventListener("mousedown", (e) => {
    e.preventDefault();
    draggingDetailsSplitter = true;
    detailsStartY = e.clientY;
    detailsStartH = detailsPane.getBoundingClientRect().height;
    document.body.style.cursor = "row-resize";
  });

  window.addEventListener("mousemove", (e) => {
    if (!draggingDetailsSplitter) return;
    const deltaY = detailsStartY - e.clientY;
    const nextH = Math.min(480, Math.max(110, detailsStartH + deltaY));
    detailsPane.style.blockSize = `${nextH}px`;
  });

  window.addEventListener("mouseup", () => {
    if (draggingDetailsSplitter) {
      draggingDetailsSplitter = false;
      document.body.style.cursor = "";
    }
  });
}

// Column Width Resizing + Double-Click Auto-Fit for all Grid Tables
function initResizableTableColumns(tableId) {
  const table = document.getElementById(tableId);
  if (!table || table.offsetParent === null) return;
  const headers = Array.from(table.querySelectorAll("thead th"));
  if (headers.length === 0) return;

  let colgroup = table.querySelector("colgroup");
  if (!colgroup) {
    colgroup = document.createElement("colgroup");
    table.insertBefore(colgroup, table.firstChild);
  }
  while (colgroup.children.length < headers.length) {
    colgroup.appendChild(document.createElement("col"));
  }
  while (colgroup.children.length > headers.length) {
    colgroup.removeChild(colgroup.lastChild);
  }
  const cols = Array.from(colgroup.querySelectorAll("col"));

  const applyColWidth = (idx, widthPx) => {
    const px = `${widthPx}px`;
    const th = headers[idx];
    const col = cols[idx];
    if (th) {
      th.style.inlineSize = px;
      th.style.minInlineSize = px;
      th.style.maxInlineSize = px;
    }
    if (col) {
      col.style.inlineSize = px;
      col.style.minInlineSize = px;
      col.style.maxInlineSize = px;
    }
  };

  headers.forEach((th, colIdx) => {
    if (th.querySelector(".col-resizer")) return;
    const cssW = parseInt(getComputedStyle(th).inlineSize, 10);
    const initialW = Math.round(th.getBoundingClientRect().width) || cssW || 80;
    applyColWidth(colIdx, initialW);

    const handle = document.createElement("div");
    handle.className = "col-resizer";
    handle.title = "Drag to resize column · Double-click to auto-fit";

    handle.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const startX = e.clientX;
      const startW = th.getBoundingClientRect().width;
      handle.classList.add("resizing");
      document.body.style.cursor = "col-resize";

      const onMove = (moveEvt) => {
        const nextW = Math.max(28, Math.round(startW + (moveEvt.clientX - startX)));
        applyColWidth(colIdx, nextW);
      };

      const onUp = () => {
        handle.classList.remove("resizing");
        document.body.style.cursor = "";
        window.removeEventListener("mousemove", onMove);
        window.removeEventListener("mouseup", onUp);
      };

      window.addEventListener("mousemove", onMove);
      window.addEventListener("mouseup", onUp);
    });

    // Double-click right border to auto-fit column width to longest cell text
    handle.addEventListener("dblclick", (e) => {
      e.preventDefault();
      e.stopPropagation();
      const canvas = document.createElement("canvas");
      const ctx = canvas.getContext("2d");
      ctx.font = '12px "Segoe UI", sans-serif';
      let maxW = ctx.measureText(th.textContent.trim()).width + 26;

      table.querySelectorAll("tbody tr").forEach((tr) => {
        const cell = tr.children[colIdx];
        if (!cell) return;
        const inp = cell.querySelector("input, select");
        const val = inp
          ? inp.tagName === "SELECT"
            ? inp.options[inp.selectedIndex]?.text || ""
            : inp.value
          : cell.textContent.trim();
        const w = ctx.measureText(val).width + 32;
        if (w > maxW) maxW = w;
      });

      const fitted = Math.min(480, Math.max(34, Math.ceil(maxW)));
      applyColWidth(colIdx, fitted);
    });

    th.appendChild(handle);
  });
}

// Row Height Resizer helper for Row Header (<th>) cells
function attachRowResizer(th, tr, heightKey, onResize) {
  const savedH = customRowHeights.get(heightKey) || 26;
  tr.style.blockSize = `${savedH}px`;
  th.style.blockSize = `${savedH}px`;

  const handle = document.createElement("div");
  handle.className = "row-resizer";
  handle.title = "Drag to resize row height · Double-click to reset";

  handle.addEventListener("mousedown", (e) => {
    e.preventDefault();
    e.stopPropagation();
    const startY = e.clientY;
    const startH = tr.getBoundingClientRect().height || 26;
    handle.classList.add("resizing");
    document.body.style.cursor = "row-resize";

    const onMove = (moveEvt) => {
      const nextH = Math.min(120, Math.max(22, Math.round(startH + (moveEvt.clientY - startY))));
      customRowHeights.set(heightKey, nextH);
      tr.style.blockSize = `${nextH}px`;
      th.style.blockSize = `${nextH}px`;
      if (onResize) onResize();
    };

    const onUp = () => {
      handle.classList.remove("resizing");
      document.body.style.cursor = "";
      window.removeEventListener("mousemove", onMove);
      window.removeEventListener("mouseup", onUp);
    };

    window.addEventListener("mousemove", onMove);
    window.addEventListener("mouseup", onUp);
  });

  handle.addEventListener("dblclick", (e) => {
    e.preventDefault();
    e.stopPropagation();
    customRowHeights.delete(heightKey);
    tr.style.blockSize = "26px";
    th.style.blockSize = "26px";
    if (onResize) onResize();
  });

  th.appendChild(handle);
}

["wbsTable", "resTable", "evmTable"].forEach(initResizableTableColumns);

// Toolbar view options
document.getElementById("chkHighlightChanges").addEventListener("change", (e) => {
  highlightChanges = e.target.checked;
  renderWbsTable();
  renderResourceTable();
  renderEvmTable();
});

document.getElementById("chkCriticalPath").addEventListener("change", (e) => {
  showCriticalPath = e.target.checked;
  renderGanttSvg();
});

// Undo / Redo actions & keyboard shortcuts (Ctrl+Z, Ctrl+Y)
async function performUndo() {
  const res = await fetch("/api/undo", { method: "POST" });
  appState = await res.json();
  renderAll();
}

async function performRedo() {
  const res = await fetch("/api/redo", { method: "POST" });
  appState = await res.json();
  renderAll();
}

document.getElementById("btnUndo").addEventListener("click", performUndo);
document.getElementById("btnRedo").addEventListener("click", performRedo);
document.getElementById("btnPrintProject")?.addEventListener("click", () => window.print());

// Add Column Dialog logic
const addColMode = document.getElementById("addColMode");
const addColCustomType = document.getElementById("addColCustomType");
const updateCustomFormulaVisibility = () => {
  const isCustom = addColMode.value === "custom";
  const typeVal = addColCustomType?.value;
  document.getElementById("builtinFieldWrap").hidden = isCustom;
  document.getElementById("customTitleWrap").hidden = !isCustom;
  document.getElementById("customTypeWrap").hidden = !isCustom;
  const fWrap = document.getElementById("customFormulaWrap");
  if (fWrap) fWrap.hidden = !(isCustom && (typeVal === "formula" || typeVal === "indicator"));
};
addColMode.addEventListener("change", updateCustomFormulaVisibility);
addColCustomType?.addEventListener("change", updateCustomFormulaVisibility);

document.getElementById("btnAddColumn").addEventListener("click", () => {
  updateCustomFormulaVisibility();
  addColumnDialog.showModal();
});

document.getElementById("addColumnForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const mode = addColMode.value;
  let payload;
  if (mode === "builtin") {
    const sel = document.getElementById("addColBuiltinField");
    const fieldKey = sel.value;
    const label = sel.options[sel.selectedIndex].text.replace(/\s*\(.*\)$/, "");
    payload = { mode: "builtin", fieldKey, label };
  } else {
    const dataType = document.getElementById("addColCustomType").value;
    const label = document.getElementById("addColCustomLabel").value.trim();
    const formula = document.getElementById("addColFormulaInput")?.value.trim() || "";
    payload = { mode: "custom", label, dataType, formula };
  }
  const res = await fetch("/api/columns", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  appState = await res.json();
  document.getElementById("addColCustomLabel").value = "";
  if (document.getElementById("addColFormulaInput")) {
    document.getElementById("addColFormulaInput").value = "";
  }
  addColumnDialog.close();
  renderAll();
});

document.getElementById("chkBaseline").addEventListener("change", (e) => {
  showBaseline = e.target.checked;
  renderGanttSvg();
});

document.getElementById("chkSlack").addEventListener("change", (e) => {
  showSlack = e.target.checked;
  renderGanttSvg();
});

document.getElementById("chkDetailsPane").addEventListener("change", (e) => {
  document.getElementById("detailsPane").hidden = !e.target.checked;
  if (detailsSplitter) detailsSplitter.hidden = !e.target.checked;
});

document.getElementById("chkTimelineBar")?.addEventListener("change", (e) => {
  const pane = document.getElementById("timelineBarPane");
  if (pane) pane.hidden = !e.target.checked;
});

["filterSelect", "groupSelect", "sortSelect"].forEach((id) => {
  document.getElementById(id)?.addEventListener("change", () => {
    renderWbsTable();
    renderGanttSvg();
  });
});

document.getElementById("taskSearchInput")?.addEventListener("input", () => {
  renderWbsTable();
  renderGanttSvg();
});

document.getElementById("chkNetSummaries")?.addEventListener("change", renderNetworkDiagram);
document.getElementById("chkNetCritical")?.addEventListener("change", renderNetworkDiagram);

function getVisibleTaskRows() {
  if (!appState) return [];
  const filterVal = document.getElementById("filterSelect")?.value || "all";
  const groupVal = document.getElementById("groupSelect")?.value || "none";
  const sortVal = document.getElementById("sortSelect")?.value || "id";
  const searchVal = (document.getElementById("taskSearchInput")?.value || "").trim().toLowerCase();

  const overallocTaskUids = new Set();
  for (const a of appState.assignments) {
    const r = appState.resources.find((res) => res.uid === a.resUid);
    if (r?.isOverallocated) overallocTaskUids.add(a.taskUid);
  }

  const taskByUid = new Map(appState.tasks.map((t) => [t.uid, t]));
  const isHiddenByCollapse = (t) => {
    let curParent = t.parentUid;
    while (curParent) {
      if (collapsedSummaryUids.has(curParent)) return true;
      curParent = taskByUid.get(curParent)?.parentUid;
    }
    return false;
  };

  let list = appState.tasks.filter((t) => {
    if (groupVal === "none" && isHiddenByCollapse(t)) return false;
    if (searchVal && !t.name.toLowerCase().includes(searchVal) && !(t.resourceNames || "").toLowerCase().includes(searchVal)) {
      return false;
    }
    if (filterVal === "critical") return Boolean(t.isCritical);
    if (filterVal === "milestones") return Boolean(t.isMilestone);
    if (filterVal === "inprogress") return (t.percentComplete || 0) > 0 && (t.percentComplete || 0) < 100;
    if (filterVal === "incomplete") return (t.percentComplete || 0) < 100;
    if (filterVal === "overallocated") return overallocTaskUids.has(t.uid);
    return true;
  });

  if (sortVal !== "id") {
    list = [...list].sort((a, b) => {
      if (sortVal === "start") return new Date(a.startDate) - new Date(b.startDate);
      if (sortVal === "finish") return new Date(a.finishDate) - new Date(b.finishDate);
      if (sortVal === "duration") return (b.durationMins || 0) - (a.durationMins || 0);
      if (sortVal === "cost") return (b.cost || 0) - (a.cost || 0);
      if (sortVal === "priority") return (b.priority || 500) - (a.priority || 500);
      return a.id - b.id;
    });
  }

  if (groupVal === "none") {
    return list;
  }

  // Group leaf tasks (or all filtered tasks) by Sprint, Resource, or Status
  const leafList = list.filter((t) => !t.isSummary);
  const groups = new Map();
  const statusMap = new Map((appState.boardColumns || []).map((c) => [c.uid, c.name]));
  const sprintMap = new Map((appState.sprints || []).map((s) => [s.uid, s.name]));

  for (const t of leafList) {
    let gName = "Unassigned";
    if (groupVal === "sprint") gName = sprintMap.get(t.sprintUid) || `Sprint ${t.sprintUid || 1}`;
    else if (groupVal === "resource") gName = t.resourceNames || "Unassigned";
    else if (groupVal === "status") gName = statusMap.get(t.boardColumnUid) || "Backlog";
    if (!groups.has(gName)) groups.set(gName, []);
    groups.get(gName).push(t);
  }

  const rows = [];
  for (const [gName, items] of groups.entries()) {
    const workMins = items.reduce((s, x) => s + (x.workMins || 0), 0);
    const cost = items.reduce((s, x) => s + (x.cost || 0), 0);
    const minStart = items.reduce((m, x) => (!m || x.startDate < m ? x.startDate : m), null);
    const maxFinish = items.reduce((m, x) => (!m || x.finishDate > m ? x.finishDate : m), null);
    rows.push({
      isGroupHeader: true,
      groupName: gName,
      count: items.length,
      workMins,
      cost,
      startDate: minStart,
      finishDate: maxFinish,
    });
    for (const item of items) rows.push(item);
  }
  return rows;
}

// Bottom Details Pane sub-tabs
document.querySelectorAll(".details-tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".details-tab").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    const target = btn.dataset.dtab;
    document.getElementById("dtab-taskform").hidden = target !== "taskform";
    document.getElementById("dtab-histogram").hidden = target !== "histogram";
    if (target === "histogram") renderResourceHistogram();
  });
});

function fmtDate(iso) {
  if (!iso) return "";
  return iso.slice(0, 10);
}

function fmtDays(mins) {
  const d = (Number(mins) || 0) / 480;
  return `${Number.isInteger(d) ? d : d.toFixed(1)} days`;
}

function fmtHours(mins) {
  const h = (Number(mins) || 0) / 60;
  return `${Number.isInteger(h) ? h : h.toFixed(1)} hrs`;
}

function fmtCurrency(val) {
  return `$${Number(val || 0).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

function clearAuthAlerts() {
  const errEl = document.getElementById("authError");
  const okEl = document.getElementById("authSuccess");
  if (errEl) {
    errEl.textContent = "";
    errEl.hidden = true;
  }
  if (okEl) {
    okEl.textContent = "";
    okEl.hidden = true;
  }
}

function showAuthError(msg) {
  const errEl = document.getElementById("authError");
  const okEl = document.getElementById("authSuccess");
  if (okEl) okEl.hidden = true;
  if (errEl) {
    errEl.textContent = msg || "";
    errEl.hidden = !msg;
  }
}

function showAuthSuccess(msg) {
  const errEl = document.getElementById("authError");
  const okEl = document.getElementById("authSuccess");
  if (errEl) errEl.hidden = true;
  if (okEl) {
    okEl.textContent = msg || "";
    okEl.hidden = !msg;
  }
}

function setAuthMode(nextMode) {
  authMode = nextMode === "register" ? "register" : nextMode === "forgot" ? "forgot" : "login";
  const isReg = authMode === "register";
  const isForgot = authMode === "forgot";

  document.getElementById("authTabLogin")?.classList.toggle("active", !isReg && !isForgot);
  document.getElementById("authTabRegister")?.classList.toggle("active", isReg);
  document.getElementById("authTabLogin")?.setAttribute("aria-selected", String(!isReg && !isForgot));
  document.getElementById("authTabRegister")?.setAttribute("aria-selected", String(isReg));

  const tabsBar = document.getElementById("authTabsBar");
  const googleBtn = document.getElementById("btnGoogleAuth");
  const divider = document.getElementById("authDivider");
  const nameWrap = document.getElementById("authNameWrap");
  const pwdWrap = document.getElementById("authPasswordWrap");
  const pwdInput = document.getElementById("authPassword");
  const forgotRow = document.getElementById("authForgotRow");
  const resetBox = document.getElementById("authResetBox");
  const resetCodeInput = document.getElementById("authResetCode");
  const newPwdInput = document.getElementById("authNewPassword");
  const title = document.getElementById("authDialogTitle");
  const submitBtn = document.getElementById("btnAuthSubmit");

  if (tabsBar) tabsBar.hidden = isForgot;
  if (googleBtn) googleBtn.hidden = isForgot;
  if (divider) divider.hidden = isForgot;
  if (nameWrap) nameWrap.hidden = !isReg;
  if (pwdWrap) pwdWrap.hidden = isForgot;
  if (pwdInput) {
    pwdInput.required = !isForgot;
    pwdInput.autocomplete = isReg ? "new-password" : "current-password";
  }
  if (forgotRow) forgotRow.hidden = isForgot;
  if (resetBox) resetBox.hidden = !isForgot;
  if (resetCodeInput) resetCodeInput.required = isForgot;
  if (newPwdInput) newPwdInput.required = isForgot;

  if (title) {
    title.textContent = isForgot ? "Reset Your Password" : isReg ? "Create Project Account" : "Sign In to Project";
  }
  if (submitBtn) {
    submitBtn.textContent = isForgot ? "Update Password" : isReg ? "Create Account" : "Sign In";
  }
  clearAuthAlerts();
}

function openAuthDialog(message = "") {
  const dlg = document.getElementById("authDialog");
  if (!dlg) return;
  const closeBtn = document.getElementById("btnCloseAuthDialog");
  if (closeBtn) closeBtn.hidden = !currentUser;
  const noteEl = document.getElementById("authStorageNote");
  if (noteEl) {
    noteEl.textContent =
      storageMode === "postgres"
        ? "Connected to Neon PostgreSQL database. Your projects persist securely to your account."
        : "Running with local fallback storage (connect Neon DATABASE_URL for cloud PostgreSQL persistence).";
  }
  showAuthError(message);
  if (!dlg.open) dlg.showModal();
}

function updateAuthUi() {
  const badge = document.getElementById("userAccountBadge");
  const btn = document.getElementById("btnAuthAction");
  if (badge) {
    if (currentUser) {
      const dbTag = storageMode === "postgres" ? "Neon Postgres" : storageMode;
      badge.textContent = `${currentUser.name || currentUser.email} (${dbTag})`;
      badge.hidden = false;
    } else {
      badge.textContent = "";
      badge.hidden = true;
    }
  }
  if (btn) {
    btn.textContent = currentUser ? "Sign Out" : "Sign In";
  }
}

document.getElementById("authTabLogin")?.addEventListener("click", () => setAuthMode("login"));
document.getElementById("authTabRegister")?.addEventListener("click", () => setAuthMode("register"));
document.getElementById("btnForgotPassword")?.addEventListener("click", () => setAuthMode("forgot"));
document.getElementById("btnBackToLogin")?.addEventListener("click", () => setAuthMode("login"));
document.getElementById("btnCloseAuthDialog")?.addEventListener("click", () => {
  if (currentUser) document.getElementById("authDialog")?.close();
});
document.getElementById("authDialog")?.addEventListener("cancel", (e) => {
  if (!currentUser) e.preventDefault();
});

document.getElementById("btnGoogleAuth")?.addEventListener("click", () => {
  if (!googleEnabled) {
    showAuthError(
      "Google Sign-In is not configured yet. Add GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in Vercel Environment Variables and add /api/auth/google/callback as an Authorized Redirect URI in Google Cloud Console."
    );
    return;
  }
  window.location.href = "/api/auth/google";
});

document.getElementById("btnSendResetCode")?.addEventListener("click", async () => {
  const email = document.getElementById("authEmail")?.value?.trim() || "";
  if (!email) {
    showAuthError("Please enter your email address first.");
    return;
  }
  const btn = document.getElementById("btnSendResetCode");
  if (btn) btn.disabled = true;
  clearAuthAlerts();
  try {
    const res = await fetch("/api/auth/forgot-password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email }),
    });
    const data = await res.json();
    if (!res.ok) {
      showAuthError(data.error || "Could not send reset email.");
      return;
    }
    showAuthSuccess(data.message || "Reset code sent to your email.");
  } catch (err) {
    showAuthError(err?.message || "Network error sending reset code.");
  } finally {
    if (btn) btn.disabled = false;
  }
});

document.getElementById("btnAuthAction")?.addEventListener("click", async () => {
  if (!currentUser) {
    setAuthMode("login");
    openAuthDialog();
    return;
  }
  await fetch("/api/auth/logout", { method: "POST" });
  currentUser = null;
  appState = null;
  selectedTaskUid = null;
  updateAuthUi();
  setAuthMode("login");
  openAuthDialog();
});

document.getElementById("authForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const email = document.getElementById("authEmail")?.value?.trim() || "";
  const password = document.getElementById("authPassword")?.value || "";
  const name = document.getElementById("authName")?.value?.trim() || "";
  const resetCode = document.getElementById("authResetCode")?.value?.trim() || "";
  const newPassword = document.getElementById("authNewPassword")?.value || "";
  const submitBtn = document.getElementById("btnAuthSubmit");
  if (submitBtn) submitBtn.disabled = true;
  clearAuthAlerts();

  try {
    if (authMode === "forgot") {
      const res = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, code: resetCode, newPassword }),
      });
      const data = await res.json();
      if (!res.ok) {
        showAuthError(data.error || "Failed to reset password.");
        return;
      }
      document.getElementById("authResetCode").value = "";
      document.getElementById("authNewPassword").value = "";
      setAuthMode("login");
      showAuthSuccess(data.message || "Password updated. You can now sign in.");
      return;
    }

    const endpoint = authMode === "register" ? "/api/auth/register" : "/api/auth/login";
    const res = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, name, password }),
    });
    const data = await res.json();
    if (!res.ok) {
      showAuthError(data.error || "Authentication failed.");
      return;
    }
    currentUser = data.user;
    storageMode = data.storageMode || storageMode;
    googleEnabled = Boolean(data.googleEnabled ?? googleEnabled);
    emailResetEnabled = Boolean(data.emailResetEnabled ?? emailResetEnabled);
    updateAuthUi();
    document.getElementById("authPassword").value = "";
    document.getElementById("authDialog")?.close();
    await fetchProject();
  } catch (err) {
    showAuthError(err?.message || "Network error during authentication.");
  } finally {
    if (submitBtn) submitBtn.disabled = false;
  }
});

async function fetchProject() {
  const urlParams = new URLSearchParams(window.location.search);
  const urlAuthError = urlParams.get("authError");
  if (urlAuthError) {
    urlParams.delete("authError");
    const cleanUrl = `${window.location.pathname}${urlParams.toString() ? `?${urlParams}` : ""}`;
    window.history.replaceState({}, "", cleanUrl);
  }

  const authRes = await fetch("/api/auth/me");
  const authInfo = await authRes.json();
  storageMode = authInfo.storageMode || storageMode;
  googleEnabled = Boolean(authInfo.googleEnabled);
  emailResetEnabled = Boolean(authInfo.emailResetEnabled);
  currentUser = authInfo.authenticated ? authInfo.user : null;
  updateAuthUi();
  if (!currentUser) {
    setAuthMode("login");
    openAuthDialog(urlAuthError || "");
    return;
  }
  const res = await fetch("/api/project");
  appState = await res.json();
  if (appState.currentUser) currentUser = appState.currentUser;
  if (appState.storageMode) storageMode = appState.storageMode;
  updateAuthUi();
  if (!selectedTaskUid && appState.tasks?.length > 0) {
    selectedTaskUid = appState.tasks[0].uid;
  }
  renderAll();
}

function selectTask(uid) {
  selectedTaskUid = Number(uid);
  document.querySelectorAll("#wbsTableBody tr").forEach((row) => {
    row.classList.toggle("selected", Number(row.dataset.uid) === selectedTaskUid);
  });
  updateSelectedTaskActionButtons();
  renderBottomTaskForm();
}

function updateSelectedTaskActionButtons() {
  if (!appState) return;
  const t = appState.tasks.find((x) => x.uid === selectedTaskUid);
  const btnSplit = document.getElementById("btnSplitTask");
  const btnActive = document.getElementById("btnToggleActive");
  if (btnSplit && t) {
    btnSplit.textContent = (t.splitGapDays || 0) > 0 ? "Unsplit Task" : "Split Task";
    btnSplit.disabled = Boolean(t.isSummary || t.isMilestone);
  }
  if (btnActive && t) {
    btnActive.textContent = t.isActive === false ? "Activate" : "Inactivate";
  }
}

function renderAll() {
  if (!appState) return;
  if (appState.currentUser) currentUser = appState.currentUser;
  if (appState.storageMode) storageMode = appState.storageMode;
  updateAuthUi();
  const uidQ = appState.project?.projUid ? `?projUid=${encodeURIComponent(appState.project.projUid)}` : "";
  const expXml = document.getElementById("btnExportXml");
  const expCsv = document.getElementById("btnExportCsv");
  const expJson = document.getElementById("btnExportJson");
  if (expXml) expXml.href = `/api/export/xml${uidQ}`;
  if (expCsv) expCsv.href = `/api/export/csv${uidQ}`;
  if (expJson) expJson.href = `/api/export/json${uidQ}`;
  if (!appState.tasks.some((t) => t.uid === selectedTaskUid)) {
    selectedTaskUid = appState.tasks[0]?.uid ?? null;
  }
  updateSelectedTaskActionButtons();
  renderProjectSwitcher();
  renderStatusBar();
  renderErrors();
  renderTimelineBar();
  renderWbsTable();
  renderGanttSvg();
  renderBottomTaskForm();
  renderResourceHistogram();
  renderNetworkDiagram();
  renderPertTable();
  renderTeamPlanner();
  renderCalendarView();
  renderTaskUsageTable();
  renderResourceUsageTable();
  renderKanbanBoard();
  renderResourceTable();
  renderEvmTable();
  renderReportsView();
}

function renderProjectSwitcher() {
  const sel = document.getElementById("projectSwitcher");
  const saved = appState.savedProjects ?? [];
  sel.innerHTML = "";
  for (const p of saved) {
    const opt = document.createElement("option");
    opt.value = p.projUid;
    opt.textContent = p.name;
    if (p.projUid === appState.project.projUid) opt.selected = true;
    sel.appendChild(opt);
  }
  if (!saved.some((p) => p.projUid === appState.project.projUid)) {
    const opt = document.createElement("option");
    opt.value = appState.project.projUid;
    opt.textContent = appState.project.name;
    opt.selected = true;
    sel.appendChild(opt);
  }
}

document.getElementById("projectSwitcher").addEventListener("change", async (e) => {
  const projUid = e.target.value;
  const res = await fetch("/api/projects/load", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ projUid }),
  });
  appState = await res.json();
  selectedTaskUid = appState.tasks[0]?.uid ?? null;
  renderAll();
});

document.getElementById("btnNewProject").addEventListener("click", () => {
  newProjectDialog.showModal();
});

document.getElementById("newProjectForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const name = document.getElementById("newProjName").value;
  const startDate = document.getElementById("newProjStart").value;
  const res = await fetch("/api/projects/new", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name, startDate }),
  });
  appState = await res.json();
  selectedTaskUid = appState.tasks[0]?.uid ?? null;
  newProjectDialog.close();
  renderAll();
});

// Import .mpp (OLE2 binary), MSPDI .xml, .csv, or .json file
document.getElementById("fileImportInput").addEventListener("change", async (e) => {
  const file = e.target.files?.[0];
  if (!file) return;
  let content;
  if (file.name.toLowerCase().endsWith(".mpp")) {
    const buf = await file.arrayBuffer();
    const bytes = new Uint8Array(buf);
    let binary = "";
    for (let i = 0; i < bytes.byteLength; i++) binary += String.fromCharCode(bytes[i]);
    content = `BASE64:${btoa(binary)}`;
  } else {
    content = await file.text();
  }
  const res = await fetch("/api/projects/import", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content, fileName: file.name }),
  });
  appState = await res.json();
  selectedTaskUid = appState.tasks[0]?.uid ?? null;
  e.target.value = "";
  renderAll();
});

// Project Information & Calculation Options Dialog
document.getElementById("btnProjectInfo")?.addEventListener("click", () => {
  if (!appState) return;
  const p = appState.project;
  document.getElementById("piName").value = p.name || "";
  document.getElementById("piManager").value = p.manager || "";
  document.getElementById("piHoursPerDay").value = String(p.hoursPerDay || 8);
  document.getElementById("piStartDate").value = fmtDate(p.startDate);
  document.getElementById("piStatusDate").value = fmtDate(p.statusDate || p.startDate);
  document.getElementById("piCritSlackDays").value = String((p.criticalSlackLimitMins || 0) / ((p.hoursPerDay || 8) * 60));
  document.getElementById("piEvMethod").value = String(p.earnedValueMethod || 0);
  document.getElementById("piMultipleCrit").checked = Boolean(p.multipleCriticalPaths);
  projectInfoDialog.showModal();
});

document.getElementById("projectInfoForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const payload = {
    name: document.getElementById("piName").value,
    manager: document.getElementById("piManager").value,
    hoursPerDay: Number(document.getElementById("piHoursPerDay").value),
    startDate: document.getElementById("piStartDate").value,
    statusDate: document.getElementById("piStatusDate").value,
    criticalSlackLimitDays: Number(document.getElementById("piCritSlackDays").value),
    earnedValueMethod: Number(document.getElementById("piEvMethod").value),
    multipleCriticalPaths: document.getElementById("piMultipleCrit").checked,
  };
  const res = await fetch("/api/project", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  appState = await res.json();
  projectInfoDialog.close();
  renderAll();
});

// Insert Recurring Task Dialog
document.getElementById("btnAddRecurring")?.addEventListener("click", () => {
  if (!appState) return;
  const resSel = document.getElementById("recResource");
  resSel.innerHTML = `<option value="">(Unassigned)</option>`;
  for (const r of appState.resources) {
    const opt = document.createElement("option");
    opt.value = String(r.uid);
    opt.textContent = r.name;
    resSel.appendChild(opt);
  }
  recurringTaskDialog.showModal();
});

document.getElementById("recurringTaskForm")?.addEventListener("submit", async (e) => {
  e.preventDefault();
  const payload = {
    name: document.getElementById("recTaskName").value,
    frequency: document.getElementById("recFrequency").value,
    dayOfWeek: Number(document.getElementById("recDayOfWeek").value),
    occurrences: Number(document.getElementById("recOccurrences").value),
    durationDays: Number(document.getElementById("recDurationDays").value),
    resUid: document.getElementById("recResource").value || null,
  };
  const res = await fetch("/api/tasks/recurring", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  appState = await res.json();
  recurringTaskDialog.close();
  renderAll();
});

// Split Task (MSP_SPLITS) & Inactivate Task (Task.Active What-If Mode)
document.getElementById("btnSplitTask")?.addEventListener("click", async () => {
  if (!selectedTaskUid || !appState) return;
  const t = appState.tasks.find((x) => x.uid === selectedTaskUid);
  if (!t || t.isSummary || t.isMilestone) return;
  const nextGap = (t.splitGapDays || 0) > 0 ? 0 : 1;
  await patchTaskInline(t.uid, { splitGapDays: nextGap });
});

document.getElementById("btnToggleActive")?.addEventListener("click", async () => {
  if (!selectedTaskUid || !appState) return;
  const t = appState.tasks.find((x) => x.uid === selectedTaskUid);
  if (!t) return;
  const nextActive = t.isActive === false;
  await patchTaskInline(t.uid, { isActive: nextActive });
});

// Gantt Timescale Zoom & Scroll to Task
document.getElementById("ganttZoomSelect")?.addEventListener("change", () => {
  renderGanttSvg();
});

document.getElementById("btnScrollToTask")?.addEventListener("click", () => {
  if (!selectedTaskUid || !appState) return;
  const t = appState.tasks.find((x) => x.uid === selectedTaskUid);
  if (!t) return;
  const dayWidth = Number(document.getElementById("ganttZoomSelect")?.value) || 26;
  const pStart = new Date(appState.project.startDate);
  pStart.setUTCHours(0, 0, 0, 0);
  const tStart = new Date(t.startDate);
  const offsetDays = Math.max(0, (tStart - pStart) / 86400000);
  ganttScroll.scrollLeft = Math.max(0, offsetDays * dayWidth - 40);
  const tr = document.querySelector(`#wbsTableBody tr[data-uid="${t.uid}"]`);
  if (tr) tr.scrollIntoView({ block: "nearest" });
});

function renderStatusBar() {
  const { project, tasks, resources, undoInfo } = appState;
  document.getElementById("statusTaskCount").textContent = `${tasks.length} Tasks`;
  document.getElementById("statusDates").textContent = `Start: ${fmtDate(project.startDate)}  ·  Finish: ${fmtDate(project.finishDate)}`;

  const btnUndo = document.getElementById("btnUndo");
  const btnRedo = document.getElementById("btnRedo");
  if (btnUndo && undoInfo) {
    btnUndo.disabled = !undoInfo.canUndo;
    btnUndo.title = undoInfo.canUndo ? `Undo ${undoInfo.lastUndoLabel} (Ctrl+Z) [${undoInfo.undoCount}]` : "Nothing to Undo (Ctrl+Z)";
    btnUndo.textContent = undoInfo.canUndo ? `↶ Undo (${undoInfo.undoCount})` : "↶ Undo";
  }
  if (btnRedo && undoInfo) {
    btnRedo.disabled = !undoInfo.canRedo;
    btnRedo.title = undoInfo.canRedo ? `Redo ${undoInfo.lastRedoLabel} (Ctrl+Y) [${undoInfo.redoCount}]` : "Nothing to Redo (Ctrl+Y)";
    btnRedo.textContent = undoInfo.canRedo ? `↷ Redo (${undoInfo.redoCount})` : "↷ Redo";
  }

  const leafTasks = tasks.filter((t) => !t.isSummary);
  const totalCost = leafTasks.reduce((s, t) => s + (t.cost || 0), 0);
  document.getElementById("statusCost").textContent = `Total Cost: ${fmtCurrency(totalCost)}`;

  const activeBIdx = Number(project.activeBaselineIndex ?? 0);
  const bSel = document.getElementById("baselineSlotSelect");
  if (bSel) {
    bSel.value = String(activeBIdx);
    Array.from(bSel.options).forEach((opt) => {
      const idx = Number(opt.value);
      const isSaved =
        idx === 0 ? tasks.some((t) => t.baselineStart) : Boolean(project.baselinesSaved?.[idx] || tasks.some((t) => t.baselines?.[idx]));
      const baseLabel = idx === 0 ? "Baseline (0)" : `Baseline ${idx}`;
      opt.textContent = isSaved ? `${baseLabel} ✓` : baseLabel;
    });
  }

  const hasActiveBaseline = tasks.some((t) => t.activeBaselineStart);
  const activeSavedDate = activeBIdx === 0 ? project.baselineSavedDate : project.baselinesSaved?.[activeBIdx];
  const slotTitle = activeBIdx === 0 ? "Baseline" : `Baseline ${activeBIdx}`;
  document.getElementById("statusBaseline").textContent = hasActiveBaseline
    ? `${slotTitle}: Active${activeSavedDate ? ` (${fmtDate(activeSavedDate)})` : ""}`
    : `${slotTitle}: Not Set`;

  const overalloc = resources.filter((r) => r.isOverallocated);
  const notice = document.getElementById("overallocNotice");
  if (overalloc.length > 0) {
    notice.hidden = false;
    notice.textContent = `Overallocated: ${overalloc.map((r) => r.name.split(" ")[0]).join(", ")}`;
  } else {
    notice.hidden = true;
  }
}

function renderErrors() {
  const banner = document.getElementById("errorBanner");
  const errs = appState.errors ?? [];
  if (errs.length === 0) {
    banner.hidden = true;
    banner.textContent = "";
  } else {
    banner.hidden = false;
    banner.textContent = errs.map((e) => e.message).join("  |  ");
  }
}

function formatPredecessors(taskUid) {
  const incoming = appState.links.filter((l) => l.succUid === taskUid);
  if (incoming.length === 0) return "";
  return incoming
    .map((l) => {
      const pred = appState.tasks.find((t) => t.uid === l.predUid);
      const pid = pred ? pred.id : l.predUid;
      const tName = LINK_NAMES[l.type] || "FS";
      const lagD = (l.lagMins || 0) / 480;
      const lagStr = lagD !== 0 ? (lagD > 0 ? `+${lagD}d` : `${lagD}d`) : "";
      return tName === "FS" && !lagStr ? `${pid}` : `${pid}${tName}${lagStr}`;
    })
    .join(", ");
}

async function patchTaskInline(uid, patch) {
  const res = await fetch(`/api/tasks/${uid}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  appState = await res.json();
  renderAll();
}

function isTaskFieldChanged(taskUid, fieldKey) {
  if (!highlightChanges) return false;
  const list = appState.changedCells?.tasks?.[taskUid];
  if (!list) return false;
  return list.includes("__new__") || list.includes(fieldKey);
}

function isResFieldChanged(resUid, fieldKey) {
  if (!highlightChanges) return false;
  const list = appState.changedCells?.resources?.[resUid];
  if (!list) return false;
  return list.includes("__new__") || list.includes(fieldKey);
}

function renderExtraTaskCell(t, col, rowIdx, colIdx) {
  if (col.mode === "builtin") {
    const key = col.fieldKey;
    if (key === "workMins") return { cls: "num", fieldKey: key, html: `<span>${fmtHours(t.workMins)}</span>` };
    if (key === "cost") return { cls: "num", fieldKey: key, html: `<span>${fmtCurrency(t.cost)}</span>` };
    if (key === "fixedCost") {
      return {
        cls: "num",
        fieldKey: key,
        html: t.isSummary
          ? `<span>${fmtCurrency(t.fixedCost)}</span>`
          : `<input class="cell-input" type="number" step="50" min="0" value="${t.fixedCost ?? 0}" data-uid="${t.uid}" data-field="fixedCost" data-row="${rowIdx}" data-col="${colIdx}">`,
      };
    }
    if (key === "totalSlackMins") return { cls: "", fieldKey: key, html: `<span>${fmtDays(t.totalSlackMins)}</span>` };
    if (key === "freeSlackMins") return { cls: "", fieldKey: key, html: `<span>${fmtDays(t.freeSlackMins)}</span>` };
    if (key === "startVarianceMins") return { cls: "num", fieldKey: key, html: `<span>${fmtDays(t.startVarianceMins)}</span>` };
    if (key === "finishVarianceMins") return { cls: "num", fieldKey: key, html: `<span>${fmtDays(t.finishVarianceMins)}</span>` };
    if (key === "costVarianceBaseline") return { cls: "num", fieldKey: key, html: `<span>${fmtCurrency(t.costVarianceBaseline)}</span>` };
    if (key === "workVarianceMins") return { cls: "num", fieldKey: key, html: `<span>${fmtHours(t.workVarianceMins)}</span>` };
    if (key === "calUid") {
      const cOpts = [`<option value="">Default</option>`]
        .concat((appState.calendars || []).map((c) => `<option value="${c.calUid}" ${t.calUid === c.calUid ? "selected" : ""}>${c.name.split(" (")[0]}</option>`))
        .join("");
      return {
        cls: "",
        fieldKey: key,
        html: t.isSummary
          ? `<span></span>`
          : `<select class="cell-input" data-uid="${t.uid}" data-field="calUid" data-row="${rowIdx}" data-col="${colIdx}">${cOpts}</select>`,
      };
    }
    const pertMinsPerDay = (appState.project.hoursPerDay || 8) * 60;
    if (key === "pertOptMins") {
      const d = Number(((t.pertOptMins ?? t.durationMins ?? 0) / pertMinsPerDay).toFixed(2));
      return {
        cls: "num",
        fieldKey: key,
        html: t.isSummary
          ? `<span>—</span>`
          : `<input class="cell-input" type="number" step="0.5" min="0" value="${d}" data-uid="${t.uid}" data-field="pertOptDays" data-row="${rowIdx}" data-col="${colIdx}">`,
      };
    }
    if (key === "pertExpMins") {
      const d = Number(((t.pertExpMins ?? t.durationMins ?? 0) / pertMinsPerDay).toFixed(2));
      return {
        cls: "num",
        fieldKey: key,
        html: t.isSummary
          ? `<span>—</span>`
          : `<input class="cell-input" type="number" step="0.5" min="0" value="${d}" data-uid="${t.uid}" data-field="pertExpDays" data-row="${rowIdx}" data-col="${colIdx}">`,
      };
    }
    if (key === "pertPessMins") {
      const d = Number(((t.pertPessMins ?? t.durationMins ?? 0) / pertMinsPerDay).toFixed(2));
      return {
        cls: "num",
        fieldKey: key,
        html: t.isSummary
          ? `<span>—</span>`
          : `<input class="cell-input" type="number" step="0.5" min="0" value="${d}" data-uid="${t.uid}" data-field="pertPessDays" data-row="${rowIdx}" data-col="${colIdx}">`,
      };
    }
    if (key === "pertExpectedMins") {
      return { cls: "num", fieldKey: key, html: `<span>${fmtDays(t.pertExpectedMins ?? t.durationMins)}</span>` };
    }
    if (key === "pertStdDevMins") {
      return { cls: "num", fieldKey: key, html: `<span>${fmtDays(t.pertStdDevMins ?? 0)}</span>` };
    }
    if (key === "priority") {
      return {
        cls: "num",
        fieldKey: key,
        html: `<input class="cell-input" type="number" step="50" min="0" max="1000" value="${t.priority ?? 500}" data-uid="${t.uid}" data-field="priority" data-row="${rowIdx}" data-col="${colIdx}">`,
      };
    }
    if (key === "constraintType") {
      const opts = Object.entries(CONSTRAINT_SHORT)
        .map(([val, lbl]) => `<option value="${val}" ${Number(t.constraintType ?? 0) === Number(val) ? "selected" : ""}>${lbl}</option>`)
        .join("");
      return {
        cls: "",
        fieldKey: key,
        html: t.isSummary
          ? `<span>${CONSTRAINT_SHORT[t.constraintType ?? 0]}</span>`
          : `<select class="cell-input" data-uid="${t.uid}" data-field="constraintType" data-row="${rowIdx}" data-col="${colIdx}">${opts}</select>`,
      };
    }
    if (key === "deadline") {
      return {
        cls: "",
        fieldKey: key,
        html: t.isSummary
          ? `<span>${fmtDate(t.deadline)}</span>`
          : `<input class="cell-input" type="date" value="${fmtDate(t.deadline)}" data-uid="${t.uid}" data-field="deadline" data-row="${rowIdx}" data-col="${colIdx}">`,
      };
    }
    if (key === "baselineStart") return { cls: "", fieldKey: key, html: `<span>${fmtDate(t.activeBaselineStart ?? t.baselineStart)}</span>` };
    if (key === "baselineFinish") return { cls: "", fieldKey: key, html: `<span>${fmtDate(t.activeBaselineFinish ?? t.baselineFinish)}</span>` };
    if (key === "baselineCost") return { cls: "num", fieldKey: key, html: `<span>${fmtCurrency(t.activeBaselineCost ?? t.baselineCost)}</span>` };
    if (key === "notes") {
      const safe = (t.notes || "").replaceAll('"', "&quot;");
      return {
        cls: "",
        fieldKey: key,
        html: `<input class="cell-input" type="text" value="${safe}" placeholder="Add note…" data-uid="${t.uid}" data-field="notes" data-row="${rowIdx}" data-col="${colIdx}">`,
      };
    }
  }

  // Formula & Graphical Traffic-Light Indicator Custom Fields (read-only computed values)
  const val = t.customFields?.[col.id] ?? "";
  const fKey = `custom:${col.id}`;
  if (col.dataType === "formula") {
    return {
      cls: "num",
      fieldKey: fKey,
      html: `<span title="${col.formula || "[Cost] - [BaselineCost]"}">${val}</span>`,
    };
  }
  if (col.dataType === "indicator") {
    return {
      cls: "",
      fieldKey: fKey,
      html: `<span title="${col.formula || "Automatic Schedule & Cost Health Indicator"}">${val}</span>`,
    };
  }
  if (col.dataType === "flag") {
    return {
      cls: "",
      fieldKey: fKey,
      html: `<select class="cell-input" data-uid="${t.uid}" data-custom="${col.id}" data-row="${rowIdx}" data-col="${colIdx}">
        <option value="No" ${val !== "Yes" ? "selected" : ""}>No</option>
        <option value="Yes" ${val === "Yes" ? "selected" : ""}>Yes</option>
      </select>`,
    };
  }
  if (col.dataType === "date") {
    return {
      cls: "",
      fieldKey: fKey,
      html: `<input class="cell-input" type="date" value="${String(val).slice(0, 10)}" data-uid="${t.uid}" data-custom="${col.id}" data-row="${rowIdx}" data-col="${colIdx}">`,
    };
  }
  if (col.dataType === "number" || col.dataType === "cost") {
    return {
      cls: "num",
      fieldKey: fKey,
      html: `<input class="cell-input" type="number" step="${col.dataType === "cost" ? "50" : "1"}" value="${val}" placeholder="${col.dataType === "cost" ? "0.00" : "0"}" data-uid="${t.uid}" data-custom="${col.id}" data-row="${rowIdx}" data-col="${colIdx}">`,
    };
  }
  const safeVal = String(val).replaceAll('"', "&quot;");
  return {
    cls: "",
    fieldKey: fKey,
    html: `<input class="cell-input" type="text" value="${safeVal}" data-uid="${t.uid}" data-custom="${col.id}" data-row="${rowIdx}" data-col="${colIdx}">`,
  };
}

// 1. FULL INLINE SPREADSHEET EDITING & KEYBOARD NAVIGATION
function renderWbsTable() {
  const headerRow = document.getElementById("wbsHeaderRow");
  const extraCols = appState.customColumns || [];

  // Remove previously injected dynamic headers (everything after the 11 base headers)
  while (headerRow.children.length > 11) {
    headerRow.removeChild(headerRow.lastChild);
  }

  for (const col of extraCols) {
    const th = document.createElement("th");
    th.className = `col-extra ${col.dataType === "number" || col.dataType === "cost" || ["workMins", "cost", "fixedCost", "priority", "baselineCost"].includes(col.fieldKey) ? "num" : ""}`;
    th.dataset.colId = col.id;
    const titleSpan = document.createElement("span");
    titleSpan.textContent = col.label;
    if (col.mspField) titleSpan.title = `${col.label} (${col.mspField})`;
    const rmBtn = document.createElement("button");
    rmBtn.type = "button";
    rmBtn.className = "col-remove-btn";
    rmBtn.title = `Hide ${col.label} column`;
    rmBtn.textContent = "✕";
    rmBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      const res = await fetch(`/api/columns/${encodeURIComponent(col.id)}`, { method: "DELETE" });
      appState = await res.json();
      renderAll();
    });
    th.append(titleSpan, rmBtn);
    headerRow.appendChild(th);
  }

  const addTh = document.createElement("th");
  addTh.className = "col-add-header";
  addTh.title = "Insert Built-in or Custom Column";
  addTh.textContent = "+ Add Column";
  addTh.addEventListener("click", () => addColumnDialog.showModal());
  headerRow.appendChild(addTh);

  const tbody = document.getElementById("wbsTableBody");
  tbody.innerHTML = "";

  const overallocTaskUids = new Set();
  for (const a of appState.assignments) {
    const r = appState.resources.find((res) => res.uid === a.resUid);
    if (r?.isOverallocated) overallocTaskUids.add(a.taskUid);
  }

  const visibleRows = getVisibleTaskRows();
  const totalCols = 12 + extraCols.length;
  let editRowIdx = 0;

  if (visibleRows.length === 0) {
    const emptyTr = document.createElement("tr");
    emptyTr.className = "empty-wbs-row";
    emptyTr.innerHTML = `<td colspan="${totalCols}">This project has no tasks yet. Click <strong>+ Add Task</strong>, <strong>+ Milestone</strong>, or <strong>Import…</strong> to start planning.</td>`;
    tbody.appendChild(emptyTr);
  } else {
    visibleRows.forEach((item) => {
    if (item.isGroupHeader) {
      const trGroup = document.createElement("tr");
      trGroup.className = "group-header-row";
      trGroup.innerHTML = `
        <th>▸</th>
        <td colspan="4">${item.groupName} (${item.count} tasks)</td>
        <td>${fmtHours(item.workMins)}</td>
        <td>${fmtDate(item.startDate)}</td>
        <td>${fmtDate(item.finishDate)}</td>
        <td colspan="${totalCols - 8}">Group Cost: ${fmtCurrency(item.cost)}</td>
      `;
      tbody.appendChild(trGroup);
      return;
    }

    const t = item;
    const rowIdx = editRowIdx++;
    const tr = document.createElement("tr");
    tr.dataset.uid = String(t.uid);
    if (t.isSummary) tr.classList.add("summary-row");
    if (t.isActive === false) tr.classList.add("inactive-row");
    if (t.uid === selectedTaskUid) tr.classList.add("selected");

    tr.addEventListener("click", () => selectTask(t.uid));
    tr.addEventListener("dblclick", () => openTaskInspector(t.uid));

    const indent = (t.outlineLevel - 1) * 14;
    const isCollapsed = collapsedSummaryUids.has(t.uid);
    const toggleHtml = t.isSummary
      ? `<button type="button" class="outline-toggle" data-toggle-uid="${t.uid}" title="${isCollapsed ? "Expand Subtasks" : "Collapse Subtasks"}">${isCollapsed ? "▸" : "▾"}</button>`
      : "";
    const hasOveralloc = overallocTaskUids.has(t.uid);
    const hasConstraint = (t.constraintType ?? 0) > 1;
    const isComplete = (t.percentComplete ?? 0) === 100;
    const isSplit = (t.splitGapDays || 0) > 0;

    let infoIcon = "";
    if (t.isActive === false) {
      infoIcon = `<span style="color:var(--text-sub)" title="Inactive Task (What-If Mode)">⊘</span>`;
    } else if (hasOveralloc) {
      infoIcon = `<span style="color:var(--crit-red);font-weight:700" title="Resource overallocated">!</span>`;
    } else if (isSplit) {
      infoIcon = `<span style="color:var(--proj-accent)" title="Split Task (${t.splitGapDays}d interruption)">✂</span>`;
    } else if (isComplete) {
      infoIcon = `<span style="color:var(--proj-green);font-weight:700" title="Task 100% complete">✓</span>`;
    } else if (hasConstraint) {
      infoIcon = `<span style="color:var(--proj-accent)" title="Date constraint applied">📅</span>`;
    }

    const modeSelect = `<select class="cell-input" data-uid="${t.uid}" data-field="isManual" data-row="${rowIdx}" data-col="0">
      <option value="false" ${!t.isManual ? "selected" : ""}>Auto</option>
      <option value="true" ${t.isManual ? "selected" : ""}>Manual</option>
    </select>`;

    const nameCell = `<div style="padding-inline-start:${indent}px;display:flex;align-items:center">
      ${toggleHtml}
      <input class="cell-input" type="text" value="${t.name.replaceAll('"', "&quot;")}" data-uid="${t.uid}" data-field="name" data-row="${rowIdx}" data-col="1">
    </div>`;

    const durVal = (t.durationMins || 0) / 480;
    const durCell = t.isSummary
      ? `<span>${fmtDays(t.durationMins)}</span>`
      : `<input class="cell-input" type="number" step="0.5" min="0" value="${durVal}" data-uid="${t.uid}" data-field="durationDays" data-row="${rowIdx}" data-col="2">`;

    const startCell = t.isSummary
      ? `<span>${fmtDate(t.startDate)}</span>`
      : `<input class="cell-input" type="date" value="${fmtDate(t.startDate)}" data-uid="${t.uid}" data-field="startDate" data-row="${rowIdx}" data-col="3">`;

    const finishCell = t.isSummary
      ? `<span>${fmtDate(t.finishDate)}</span>`
      : `<input class="cell-input" type="date" value="${fmtDate(t.finishDate)}" data-uid="${t.uid}" data-field="finishDate" data-row="${rowIdx}" data-col="4">`;

    const predStr = formatPredecessors(t.uid);
    const predCell = t.isSummary
      ? `<span>${predStr}</span>`
      : `<input class="cell-input" type="text" value="${predStr}" placeholder="e.g. 2FS+1d" data-uid="${t.uid}" data-field="predecessorString" data-row="${rowIdx}" data-col="5">`;

    // Inline Resource selector (plus multi-assignment support in bottom Task Form)
    const firstAssn = appState.assignments.find((a) => a.taskUid === t.uid);
    const resOptions = [`<option value="">(Unassigned)</option>`]
      .concat(
        appState.resources.map(
          (r) => `<option value="${r.uid}" ${firstAssn?.resUid === r.uid ? "selected" : ""}>${r.name}</option>`
        )
      )
      .join("");
    const resCell = t.isSummary
      ? `<span></span>`
      : `<select class="cell-input" data-uid="${t.uid}" data-field="resourceUid" data-row="${rowIdx}" data-col="6">${resOptions}</select>`;

    const pctCell = t.isSummary
      ? `<span>${t.percentComplete ?? 0}%</span>`
      : `<input class="cell-input" type="number" step="5" min="0" max="100" value="${t.percentComplete ?? 0}" data-uid="${t.uid}" data-field="percentComplete" data-row="${rowIdx}" data-col="7">`;

    const chg = (f) => (isTaskFieldChanged(t.uid, f) ? "cell-changed" : "");

    const extraTds = extraCols
      .map((col, idx) => {
        const rendered = renderExtraTaskCell(t, col, rowIdx, 8 + idx);
        const changedCls = isTaskFieldChanged(t.uid, rendered.fieldKey) ? "cell-changed" : "";
        return `<td class="${rendered.cls} ${changedCls}">${rendered.html}</td>`;
      })
      .join("");

    tr.innerHTML = `
      <th>${t.id}</th>
      <td class="col-info">${infoIcon}</td>
      <td class="${chg("isManual")}">${modeSelect}</td>
      <td class="${chg("wbs")}">${t.wbs}</td>
      <td class="${chg("name")}">${nameCell}</td>
      <td class="${chg("durationMins")}">${durCell}</td>
      <td class="${chg("startDate")}">${startCell}</td>
      <td class="${chg("finishDate")}">${finishCell}</td>
      <td class="${chg("predecessorString")}">${predCell}</td>
      <td class="${chg("resourceNames")}">${resCell}</td>
      <td class="num ${chg("percentComplete")}">${pctCell}</td>
      ${extraTds}
      <td></td>
    `;

    attachRowResizer(tr.querySelector("th"), tr, `task-${t.uid}`, renderGanttSvg);

    const toggleBtn = tr.querySelector(".outline-toggle");
    if (toggleBtn) {
      toggleBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const uid = Number(toggleBtn.dataset.toggleUid);
        if (collapsedSummaryUids.has(uid)) collapsedSummaryUids.delete(uid);
        else collapsedSummaryUids.add(uid);
        renderWbsTable();
        renderGanttSvg();
      });
    }

    tr.querySelectorAll(".cell-input").forEach((inp) => {
      inp.addEventListener("focus", () => selectTask(t.uid));
      inp.addEventListener("click", (e) => e.stopPropagation());
      inp.addEventListener("dblclick", (e) => e.stopPropagation());
      inp.addEventListener("change", (e) => {
        const uid = Number(e.target.dataset.uid);
        const customColId = e.target.dataset.custom;
        if (customColId) {
          patchTaskInline(uid, { customFields: { [customColId]: e.target.value } });
          return;
        }
        const field = e.target.dataset.field;
        let val = e.target.value;
        if (["durationDays", "percentComplete", "fixedCost", "priority", "constraintType", "pertOptDays", "pertExpDays", "pertPessDays"].includes(field)) {
          val = Number(val);
        } else if (field === "isManual") {
          val = val === "true";
        } else if (field === "resourceUid") {
          val = val ? Number(val) : null;
        } else if (field === "calUid") {
          val = val || null;
        } else if (field === "deadline") {
          val = val ? `${val}T17:00:00.000Z` : null;
        }
        patchTaskInline(uid, { [field]: val });
      });

      // Spreadsheet keyboard navigation (Enter, Up/Down Arrows)
      inp.addEventListener("keydown", (e) => {
        const r = Number(inp.dataset.row);
        const c = Number(inp.dataset.col);
        if (e.key === "Enter" || e.key === "ArrowDown") {
          e.preventDefault();
          inp.blur();
          const next = tbody.querySelector(`[data-row="${r + 1}"][data-col="${c}"]`);
          next?.focus();
        } else if (e.key === "ArrowUp") {
          e.preventDefault();
          inp.blur();
          const prev = tbody.querySelector(`[data-row="${r - 1}"][data-col="${c}"]`);
          prev?.focus();
        }
      });
    });

    tbody.appendChild(tr);
    });
  }

  initResizableTableColumns("wbsTable");
}

// Global keyboard shortcuts (Ctrl+Z Undo, Ctrl+Y / Ctrl+Shift+Z Redo, Delete Task)
window.addEventListener("keydown", async (e) => {
  const tag = document.activeElement?.tagName;
  const isTyping = tag === "INPUT" || tag === "SELECT" || tag === "TEXTAREA";
  const anyDialogOpen =
    taskDialog.open ||
    newTaskDialog.open ||
    calendarDialog.open ||
    newProjectDialog.open ||
    addColumnDialog.open ||
    projectInfoDialog.open ||
    recurringTaskDialog.open ||
    document.getElementById("authDialog")?.open;

  if ((e.ctrlKey || e.metaKey) && !anyDialogOpen && !isTyping) {
    if (e.key.toLowerCase() === "z" && !e.shiftKey) {
      e.preventDefault();
      await performUndo();
      return;
    }
    if (e.key.toLowerCase() === "y" || (e.key.toLowerCase() === "z" && e.shiftKey)) {
      e.preventDefault();
      await performRedo();
      return;
    }
  }

  if (e.key === "Delete" && selectedTaskUid && !isTyping && !anyDialogOpen) {
    await deleteSelectedTask();
  }
});

async function deleteSelectedTask() {
  if (!selectedTaskUid) return;
  const res = await fetch(`/api/tasks/${selectedTaskUid}`, { method: "DELETE" });
  appState = await res.json();
  selectedTaskUid = appState.tasks[0]?.uid ?? null;
  renderAll();
}

document.getElementById("btnDeleteTask").addEventListener("click", deleteSelectedTask);

// 2. INTERACTIVE GANTT CHART (DRAG TO RESCHEDULE, DRAG RIGHT EDGE TO RESIZE, DRAG CONNECTOR TO LINK, BASELINE BARS)
let ganttInteraction = null;

function renderGanttSvg() {
  const svg = document.getElementById("ganttSvg");
  const { project, links, calendars } = appState;
  const visibleRows = getVisibleTaskRows();
  const pStart = new Date(project.startDate);
  pStart.setUTCHours(0, 0, 0, 0);
  const pFinish = new Date(project.finishDate);
  pFinish.setUTCHours(0, 0, 0, 0);

  const totalDays = Math.max(30, Math.ceil((pFinish - pStart) / 86400000) + 8);
  const dayWidth = Number(document.getElementById("ganttZoomSelect")?.value) || 26;
  const headerHeight = 40;
  const width = totalDays * dayWidth + 60;
  const totalRowsHeight = visibleRows.reduce(
    (sum, item) => sum + (item.isGroupHeader ? 26 : customRowHeights.get(`task-${item.uid}`) || 26),
    0
  );
  const height = headerHeight + totalRowsHeight;

  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);

  const holidays = new Set((calendars[0]?.exceptions ?? []).filter((e) => !e.working).map((e) => e.date));
  const parts = [];
  const dayLetters = ["S", "M", "T", "W", "T", "F", "S"];

  parts.push(`<rect x="0" y="0" width="${width}" height="${headerHeight}" fill="var(--bg-header)" />`);
  parts.push(`<line x1="0" y1="20" x2="${width}" y2="20" stroke="var(--grid-line)" stroke-width="1" />`);

  for (let d = 0; d < totalDays; d++) {
    const cur = new Date(pStart.getTime() + d * 86400000);
    const x = d * dayWidth;
    const dow = cur.getUTCDay();
    const dateKey = cur.toISOString().slice(0, 10);
    const isHoliday = holidays.has(dateKey);
    const isWeekend = dow === 0 || dow === 6;

    if ((dayWidth >= 10 && (dow === 1 || d === 0)) || (dayWidth < 10 && (cur.getUTCDate() === 1 || d === 0))) {
      const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
      const wkLabel = `${monthNames[cur.getUTCMonth()]} ${cur.getUTCDate()}, '${String(cur.getUTCFullYear()).slice(2)}`;
      parts.push(`<line x1="${x}" y1="0" x2="${x}" y2="20" stroke="var(--border-strong)" stroke-width="1" />`);
      parts.push(`<text x="${x + 4}" y="14" font-size="10.5" fill="var(--text-sub)" font-weight="600">${wkLabel}</text>`);
    }

    if (dayWidth >= 10) {
      parts.push(`<line x1="${x}" y1="20" x2="${x}" y2="${height}" stroke="var(--grid-line)" stroke-width="1" />`);
    }
    if (dayWidth >= 16) {
      parts.push(`<text x="${x + Math.max(3, dayWidth / 2 - 4)}" y="34" font-size="10" fill="var(--text-sub)">${dayLetters[dow]}</text>`);
    }

    if (isHoliday || isWeekend) {
      parts.push(
        `<rect x="${x}" y="${headerHeight}" width="${dayWidth}" height="${height - headerHeight}" fill="${
          isHoliday ? "rgba(209, 52, 56, 0.08)" : "rgba(128, 128, 128, 0.08)"
        }" />`
      );
    }
  }

  parts.push(`<line x1="0" y1="${headerHeight}" x2="${width}" y2="${headerHeight}" stroke="var(--border-strong)" stroke-width="1" />`);

  // Status Date Vertical Gridline (Project.StatusDate)
  if (project.statusDate) {
    const stDate = new Date(project.statusDate);
    const stDays = (stDate - pStart) / 86400000;
    if (stDays >= 0 && stDays <= totalDays) {
      const stX = Math.round(stDays * dayWidth);
      parts.push(
        `<line x1="${stX}" y1="20" x2="${stX}" y2="${height}" stroke="#217346" stroke-width="1.6" stroke-dasharray="4,2" />`,
        `<text x="${stX + 3}" y="33" font-size="9.5" font-weight="700" fill="#217346">Status (${fmtDate(project.statusDate).slice(5)})</text>`
      );
    }
  }

  const coords = new Map();
  const visibleTasks = [];
  let curY = headerHeight;
  visibleRows.forEach((item) => {
    if (item.isGroupHeader) {
      const y = curY;
      curY += 26;
      parts.push(
        `<rect x="0" y="${y}" width="${width}" height="26" fill="rgba(33, 115, 70, 0.08)" />`,
        `<line x1="0" y1="${y + 26}" x2="${width}" y2="${y + 26}" stroke="var(--border-strong)" stroke-width="1" />`
      );
      return;
    }
    const t = item;
    visibleTasks.push(t);
    const rowH = customRowHeights.get(`task-${t.uid}`) || 26;
    const y = curY;
    curY += rowH;
    parts.push(`<line x1="0" y1="${y + rowH}" x2="${width}" y2="${y + rowH}" stroke="var(--grid-line)" stroke-width="1" />`);
    const s = new Date(t.startDate);
    const f = new Date(t.finishDate);
    const startOffsetDays = (s - pStart) / 86400000;
    const endOffsetDays = (f - pStart) / 86400000;
    const x1 = Math.max(0, startOffsetDays * dayWidth);
    const x2 = Math.max(x1 + 4, endOffsetDays * dayWidth);
    coords.set(t.uid, { x1, x2, y, cy: y + rowH / 2 });
  });

  // Dependency connectors
  for (const l of links) {
    const from = coords.get(l.predUid);
    const to = coords.get(l.succUid);
    if (!from || !to) continue;
    const startX = l.type === 3 || l.type === 2 ? from.x1 : from.x2;
    const endX = l.type === 0 || l.type === 2 ? to.x2 : to.x1;
    const stubX = startX + 7;
    const dirY = to.cy >= from.cy ? 1 : -1;
    parts.push(
      `<path d="M ${startX} ${from.cy} L ${stubX} ${from.cy} L ${stubX} ${to.cy - dirY * 6} L ${endX} ${to.cy - dirY * 6} L ${endX} ${to.cy}" fill="none" stroke="#605e5c" stroke-width="1.1" />`,
      `<polygon points="${endX},${to.cy} ${endX - 3.5},${to.cy - dirY * 5} ${endX + 3.5},${to.cy - dirY * 5}" fill="#605e5c" />`
    );
  }

  // Gantt Bars + Baseline Bars + Interactive Drag/Resize/Link Handles
  visibleTasks.forEach((t) => {
    const c = coords.get(t.uid);
    if (!c) return;
    const barW = Math.max(6, c.x2 - c.x1);

    // Baseline comparison bar underneath (gray bar) for active Baseline 0..10
    const bStart = t.activeBaselineStart ?? t.baselineStart;
    const bFinish = t.activeBaselineFinish ?? t.baselineFinish;
    if (showBaseline && bStart && bFinish && !t.isMilestone) {
      const bs = (new Date(bStart) - pStart) / 86400000;
      const bf = (new Date(bFinish) - pStart) / 86400000;
      const bx1 = Math.max(0, bs * dayWidth);
      const bw = Math.max(4, (bf - bs) * dayWidth);
      const bSlotIdx = Number(project.activeBaselineIndex ?? 0);
      parts.push(`<rect x="${bx1}" y="${c.cy + 5}" width="${bw}" height="3" fill="#8a8886" opacity="0.85"><title>${bSlotIdx === 0 ? "Baseline" : `Baseline ${bSlotIdx}`}: ${fmtDate(bStart)} → ${fmtDate(bFinish)}</title></rect>`);
    }

    if (t.isMilestone) {
      const mx = c.x1;
      const my = c.cy;
      parts.push(
        `<g class="gantt-bar-group" data-uid="${t.uid}" data-action="move">
          <polygon points="${mx},${my - 5} ${mx + 5},${my} ${mx},${my + 5} ${mx - 5},${my}" fill="var(--text-main)" />
          <circle class="gantt-link-handle" data-uid="${t.uid}" data-action="link" cx="${mx}" cy="${my - 8}" r="3" fill="#0078d4" opacity="0.7" />
          <text x="${mx + 9}" y="${my + 3.5}" font-size="11" fill="var(--text-sub)">${fmtDate(t.startDate).slice(5)}</text>
        </g>`
      );
    } else if (t.isSummary) {
      const sy = c.cy - 5;
      parts.push(
        `<rect x="${c.x1}" y="${sy}" width="${barW}" height="4" fill="var(--text-main)" />`,
        `<polygon points="${c.x1},${sy} ${c.x1 + 5},${sy} ${c.x1},${sy + 9}" fill="var(--text-main)" />`,
        `<polygon points="${c.x1 + barW},${sy} ${c.x1 + barW - 5},${sy} ${c.x1 + barW},${sy + 9}" fill="var(--text-main)" />`
      );
    } else {
      const isCrit = showCriticalPath && t.isCritical;
      const barColor = isCrit ? "#d13438" : "#0078d4";
      const pctW = Math.round((barW * (t.percentComplete || 0)) / 100);
      const by = c.cy - 7;
      const isInactive = t.isActive === false;
      const barOpacity = isInactive ? "0.35" : "0.9";

      if (showSlack && t.totalSlackMins > 0 && !isInactive) {
        const slackW = (t.totalSlackMins / 480) * dayWidth;
        parts.push(
          `<line x1="${c.x1 + barW}" y1="${c.cy - 1}" x2="${c.x1 + barW + slackW}" y2="${c.cy - 1}" stroke="#605e5c" stroke-width="1.2" stroke-dasharray="2,2" />`,
          `<line x1="${c.x1 + barW + slackW}" y1="${c.cy - 4}" x2="${c.x1 + barW + slackW}" y2="${c.cy + 2}" stroke="#605e5c" stroke-width="1.2" />`
        );
      }

      // Check if task is split (MSP_SPLITS: t.splitParts has 2 segments)
      if (Array.isArray(t.splitParts) && t.splitParts.length === 2) {
        const [p1, p2] = t.splitParts;
        const p1x1 = Math.max(0, ((new Date(p1.startDate) - pStart) / 86400000) * dayWidth);
        const p1x2 = Math.max(p1x1 + 4, ((new Date(p1.finishDate) - pStart) / 86400000) * dayWidth);
        const p2x1 = Math.max(p1x2 + 4, ((new Date(p2.startDate) - pStart) / 86400000) * dayWidth);
        const p2x2 = Math.max(p2x1 + 4, ((new Date(p2.finishDate) - pStart) / 86400000) * dayWidth);

        parts.push(
          `<g class="gantt-bar-group" data-uid="${t.uid}">
            <rect data-uid="${t.uid}" data-action="move" x="${p1x1}" y="${by}" width="${p1x2 - p1x1}" height="11" fill="${barColor}" opacity="${barOpacity}" />
            <line x1="${p1x2}" y1="${c.cy - 1.5}" x2="${p2x1}" y2="${c.cy - 1.5}" stroke="${barColor}" stroke-width="1.8" stroke-dasharray="2,3" />
            <rect data-uid="${t.uid}" data-action="move" x="${p2x1}" y="${by}" width="${p2x2 - p2x1}" height="11" fill="${barColor}" opacity="${barOpacity}" />
            <rect class="gantt-resize-handle" data-uid="${t.uid}" data-action="resize" x="${p2x2 - 4}" y="${by}" width="5" height="11" fill="rgba(255,255,255,0.35)" />
            <circle class="gantt-link-handle" data-uid="${t.uid}" data-action="link" cx="${p1x1 + (p2x2 - p1x1) / 2}" cy="${by - 3}" r="3" fill="#217346" />
            ${t.resourceNames ? `<text x="${p2x2 + 6}" y="${c.cy + 3}" font-size="11" fill="var(--text-main)">${t.resourceNames}</text>` : ""}
          </g>`
        );
      } else {
        parts.push(
          `<g class="gantt-bar-group" data-uid="${t.uid}">
            <rect data-uid="${t.uid}" data-action="move" x="${c.x1}" y="${by}" width="${barW}" height="11" fill="${barColor}" opacity="${barOpacity}" ${isInactive ? 'stroke="var(--text-sub)" stroke-dasharray="3,2"' : ""}>
              <title>${t.name} (${fmtDays(t.durationMins)})${isInactive ? " [INACTIVE]" : ""} — Drag to move, drag right edge to resize, drag top dot to link</title>
            </rect>
            ${pctW > 0 && !isInactive ? `<rect data-uid="${t.uid}" data-action="move" x="${c.x1}" y="${c.cy - 3}" width="${pctW}" height="3.5" fill="#102a43" />` : ""}
            <rect class="gantt-resize-handle" data-uid="${t.uid}" data-action="resize" x="${c.x1 + barW - 4}" y="${by}" width="5" height="11" fill="rgba(255,255,255,0.35)" />
            <circle class="gantt-link-handle" data-uid="${t.uid}" data-action="link" cx="${c.x1 + barW / 2}" cy="${by - 3}" r="3" fill="#217346" />
            ${t.resourceNames ? `<text x="${c.x1 + barW + 6}" y="${c.cy + 3}" font-size="11" fill="var(--text-main)" ${isInactive ? 'text-decoration="line-through" opacity="0.6"' : ""}>${t.resourceNames}</text>` : ""}
          </g>`
        );
      }
    }
  });

  // Temporary rubber-band line while dragging a link
  parts.push(`<line id="ganttDragLinkLine" x1="0" y1="0" x2="0" y2="0" stroke="#217346" stroke-width="1.8" stroke-dasharray="3,2" visibility="hidden" />`);

  svg.innerHTML = parts.join("\n");

  // Attach Interactive Mouse Handlers to Gantt SVG
  svg.onmousedown = (e) => {
    const target = e.target;
    const uid = Number(target.dataset?.uid || target.parentElement?.dataset?.uid);
    const action = target.dataset?.action || target.parentElement?.dataset?.action;
    if (!uid || !action) return;
    e.preventDefault();
    selectTask(uid);
    const task = appState.tasks.find((t) => t.uid === uid);
    if (!task) return;

    const pt = svgPoint(svg, e);
    ganttInteraction = {
      action,
      uid,
      task,
      startX: pt.x,
      startY: pt.y,
      dayWidth,
      origStart: new Date(task.startDate),
      origDurDays: (task.durationMins || 0) / 480,
    };

    if (action === "link") {
      const line = document.getElementById("ganttDragLinkLine");
      line.setAttribute("x1", String(pt.x));
      line.setAttribute("y1", String(pt.y));
      line.setAttribute("x2", String(pt.x));
      line.setAttribute("y2", String(pt.y));
      line.setAttribute("visibility", "visible");
    }
  };
}

function svgPoint(svg, evt) {
  const rect = svg.getBoundingClientRect();
  return {
    x: evt.clientX - rect.left,
    y: evt.clientY - rect.top,
  };
}

window.addEventListener("mousemove", (e) => {
  if (!ganttInteraction) return;
  const svg = document.getElementById("ganttSvg");
  const pt = svgPoint(svg, e);
  if (ganttInteraction.action === "link") {
    const line = document.getElementById("ganttDragLinkLine");
    if (line) {
      line.setAttribute("x2", String(pt.x));
      line.setAttribute("y2", String(pt.y));
    }
  }
});

window.addEventListener("mouseup", async (e) => {
  if (!ganttInteraction) return;
  const svg = document.getElementById("ganttSvg");
  const pt = svgPoint(svg, e);
  const { action, uid, dayWidth, startX, origStart, origDurDays } = ganttInteraction;
  ganttInteraction = null;

  const deltaDays = Math.round((pt.x - startX) / dayWidth);

  if (action === "move" && deltaDays !== 0) {
    const nextStart = new Date(origStart.getTime() + deltaDays * 86400000);
    await patchTaskInline(uid, {
      constraintType: 4, // SNET
      constraintDate: `${nextStart.toISOString().slice(0, 10)}T08:00:00.000Z`,
    });
  } else if (action === "resize" && deltaDays !== 0) {
    const nextDur = Math.max(0, origDurDays + deltaDays);
    await patchTaskInline(uid, { durationDays: nextDur });
  } else if (action === "link") {
    const line = document.getElementById("ganttDragLinkLine");
    if (line) line.setAttribute("visibility", "hidden");
    const dropTarget = document.elementFromPoint(e.clientX, e.clientY);
    const succUid = Number(dropTarget?.dataset?.uid || dropTarget?.parentElement?.dataset?.uid);
    if (succUid && succUid !== uid) {
      const res = await fetch("/api/links", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ predUid: uid, succUid, type: 1, lagDays: 0, action: "add" }),
      });
      appState = await res.json();
      renderAll();
    }
  }
});

// 3. BOTTOM SPLIT VIEW: TASK FORM & RESOURCE USAGE HISTOGRAM
function renderBottomTaskForm() {
  const t = appState.tasks.find((task) => task.uid === selectedTaskUid);
  if (!t) return;

  document.getElementById("tfTaskTitle").textContent = `#${t.id} ${t.name} (WBS ${t.wbs})`;
  const drv = appState.startDrivers?.[t.uid];
  document.getElementById("tfDriverBadge").textContent = drv?.primaryReason || "";

  document.getElementById("tfTaskType").value = String(t.type ?? 0);
  document.getElementById("tfConstraintType").value = String(t.constraintType ?? 0);
  document.getElementById("tfConstraintDate").value = t.constraintDate ? t.constraintDate.slice(0, 10) : "";
  document.getElementById("tfWorkHrs").value = fmtHours(t.workMins);
  document.getElementById("tfPredInput").value = formatPredecessors(t.uid);

  document.getElementById("tfScheduleDates").innerHTML = `
    <div>Early: <strong>${fmtDate(t.earlyStart)}</strong> → <strong>${fmtDate(t.earlyFinish)}</strong>  ·  Late: <strong>${fmtDate(t.lateStart)}</strong> → <strong>${fmtDate(t.lateFinish)}</strong></div>
    <div>Free Slack: <strong>${fmtDays(t.freeSlackMins)}</strong>  ·  Total Slack: <strong>${fmtDays(t.totalSlackMins)}</strong>  ·  Cost: <strong>${fmtCurrency(t.cost)}</strong></div>
  `;

  const tbody = document.getElementById("tfAssnBody");
  tbody.innerHTML = "";
  const taskAssns = appState.assignments.filter((a) => a.taskUid === t.uid);

  const renderAssnRow = (assn) => {
    const tr = document.createElement("tr");
    const resOpts = appState.resources
      .map((r) => `<option value="${r.uid}" ${assn.resUid === r.uid ? "selected" : ""}>${r.name}</option>`)
      .join("");
    const contourOpts = Object.entries(CONTOUR_NAMES)
      .map(([k, v]) => `<option value="${k}" ${Number(assn.workContour ?? 0) === Number(k) ? "selected" : ""}>${v}</option>`)
      .join("");
    const rateOpts = Object.entries(RATE_TABLE_NAMES)
      .map(([k, v]) => `<option value="${k}" ${Number(assn.costRateTable ?? 0) === Number(k) ? "selected" : ""}>${v}</option>`)
      .join("");

    tr.innerHTML = `
      <td><select class="tf-assn-res">${resOpts}</select></td>
      <td><input type="number" class="tf-assn-units" step="25" min="10" max="1000" value="${Math.round((assn.units ?? 1) * 100)}"></td>
      <td><input type="number" class="tf-assn-work" step="1" min="0" value="${Math.round((assn.workMins ?? 480) / 60)}"></td>
      <td><select class="tf-assn-contour">${contourOpts}</select></td>
      <td><select class="tf-assn-rate">${rateOpts}</select></td>
      <td style="text-align:center"><button type="button" class="dlg-close tf-remove-assn" title="Remove">✕</button></td>
    `;
    tr.querySelector(".tf-remove-assn").addEventListener("click", () => {
      tr.remove();
      saveTaskFormAssignments();
    });
    tr.querySelectorAll("select, input").forEach((el) => {
      el.addEventListener("change", saveTaskFormAssignments);
    });
    tbody.appendChild(tr);
  };

  taskAssns.forEach(renderAssnRow);

  document.getElementById("btnAddAssnRow").onclick = () => {
    if (t.isSummary || appState.resources.length === 0) return;
    renderAssnRow({
      resUid: appState.resources[0].uid,
      units: 1.0,
      workMins: t.durationMins || 480,
      workContour: 0,
      costRateTable: 0,
    });
    saveTaskFormAssignments();
  };
}

async function saveTaskFormAssignments() {
  if (!selectedTaskUid) return;
  const rows = document.querySelectorAll("#tfAssnBody tr");
  const assignments = [];
  rows.forEach((tr) => {
    const resUid = Number(tr.querySelector(".tf-assn-res").value);
    const units = Number(tr.querySelector(".tf-assn-units").value) / 100;
    const workMins = Number(tr.querySelector(".tf-assn-work").value) * 60;
    const workContour = Number(tr.querySelector(".tf-assn-contour").value);
    const costRateTable = Number(tr.querySelector(".tf-assn-rate")?.value ?? 0);
    assignments.push({ resUid, units, workMins, workContour, costRateTable });
  });
  await patchTaskInline(selectedTaskUid, { assignments });
}

document.getElementById("btnSaveTaskForm").addEventListener("click", async () => {
  if (!selectedTaskUid) return;
  const cDate = document.getElementById("tfConstraintDate").value;
  await patchTaskInline(selectedTaskUid, {
    type: Number(document.getElementById("tfTaskType").value),
    constraintType: Number(document.getElementById("tfConstraintType").value),
    constraintDate: cDate ? `${cDate}T08:00:00.000Z` : null,
  });
});

document.getElementById("btnApplyPreds").addEventListener("click", async () => {
  if (!selectedTaskUid) return;
  const predecessorString = document.getElementById("tfPredInput").value;
  await patchTaskInline(selectedTaskUid, { predecessorString });
});

function renderResourceHistogram() {
  if (!appState) return;
  const sel = document.getElementById("histResourceSelect");
  const currentVal = Number(sel.value) || appState.resources[0]?.uid;
  sel.innerHTML = "";
  for (const r of appState.resources.filter((x) => x.type === 0)) {
    const opt = document.createElement("option");
    opt.value = String(r.uid);
    opt.textContent = `${r.name} (Max ${Math.round((r.maxUnits || 1) * 100)}%)`;
    if (r.uid === currentVal) opt.selected = true;
    sel.appendChild(opt);
  }

  const res = appState.resources.find((r) => r.uid === Number(sel.value)) || appState.resources[0];
  if (!res) return;

  document.getElementById("histSummaryText").textContent =
    `Peak Allocation: ${Math.round((res.peakUnits || 0) * 100)}%  ·  Total Work: ${fmtHours(res.workMins)}  ·  Status: ${
      res.isOverallocated ? "Overallocated (Red bars exceed Max Units)" : "Within Capacity"
    }`;

  const svg = document.getElementById("histogramSvg");
  const pStart = new Date(appState.project.startDate);
  pStart.setUTCHours(0, 0, 0, 0);
  const pFinish = new Date(appState.project.finishDate);
  pFinish.setUTCHours(0, 0, 0, 0);

  const totalDays = Math.max(28, Math.ceil((pFinish - pStart) / 86400000) + 5);
  const dayWidth = 26;
  const width = totalDays * dayWidth + 40;
  const height = 115;
  const chartBottom = 92;
  const scale100 = 42; // 100% capacity height in px

  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);

  const parts = [];
  const maxY = chartBottom - (res.maxUnits || 1) * scale100;

  // Max capacity threshold line
  parts.push(
    `<line x1="0" y1="${maxY}" x2="${width}" y2="${maxY}" stroke="#217346" stroke-width="1.2" stroke-dasharray="4,2" />`,
    `<text x="4" y="${maxY - 4}" font-size="10" fill="#217346" font-weight="600">Max ${Math.round((res.maxUnits || 1) * 100)}%</text>`
  );

  for (let d = 0; d < totalDays; d++) {
    const cur = new Date(pStart.getTime() + d * 86400000);
    const x = d * dayWidth;
    const key = cur.toISOString().slice(0, 10);
    const units = res.dailyUsage?.[key] || 0;
    const barH = Math.min(82, units * scale100);
    const isOver = units > (res.maxUnits || 1) + 1e-6;

    parts.push(`<line x1="${x}" y1="0" x2="${x}" y2="${chartBottom}" stroke="var(--grid-line)" stroke-width="1" />`);
    if (units > 0) {
      parts.push(
        `<rect x="${x + 3}" y="${chartBottom - barH}" width="${dayWidth - 6}" height="${barH}" fill="${
          isOver ? "#d13438" : "#0078d4"
        }" opacity="0.88"><title>${key}: ${Math.round(units * 100)}%</title></rect>`
      );
    }
    if (cur.getUTCDay() === 1 || d === 0) {
      parts.push(`<text x="${x + 2}" y="${height - 6}" font-size="9.5" fill="var(--text-sub)">${key.slice(5)}</text>`);
    }
  }

  parts.push(`<line x1="0" y1="${chartBottom}" x2="${width}" y2="${chartBottom}" stroke="var(--border-strong)" stroke-width="1" />`);
  svg.innerHTML = parts.join("\n");
}

document.getElementById("histResourceSelect").addEventListener("change", renderResourceHistogram);

// 4. BASELINE SNAPSHOTS (0..10) & CHANGE WORKING TIME (BASE CALENDARS + RESOURCE PTO)
document.getElementById("baselineSlotSelect")?.addEventListener("change", async (e) => {
  const index = Number(e.target.value || 0);
  const res = await fetch("/api/baseline", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ index, selectOnly: true }),
  });
  appState = await res.json();
  renderAll();
});

document.getElementById("btnSetBaseline").addEventListener("click", async () => {
  const index = Number(document.getElementById("baselineSlotSelect")?.value ?? 0);
  const res = await fetch("/api/baseline", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ index, clear: false }),
  });
  appState = await res.json();
  renderAll();
});

document.getElementById("btnClearBaseline").addEventListener("click", async () => {
  const index = Number(document.getElementById("baselineSlotSelect")?.value ?? 0);
  const res = await fetch("/api/baseline", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ index, clear: true }),
  });
  appState = await res.json();
  renderAll();
});

function minsToTimeStr(m) {
  const hrs = String(Math.floor(m / 60)).padStart(2, "0");
  const mins = String(m % 60).padStart(2, "0");
  return `${hrs}:${mins}`;
}

function timeStrToMins(str) {
  const [h, m] = String(str || "08:00").split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}

function loadCalendarTargetIntoForm(targetKey) {
  const dowWrap = document.getElementById("calDowWrap");
  const shiftInputs = ["calShift1Start", "calShift1End", "calShift2Start", "calShift2End"].map((id) =>
    document.getElementById(id)
  );

  if (targetKey.startsWith("res:")) {
    const resUid = Number(targetKey.slice(4));
    const res = appState.resources.find((r) => r.uid === resUid);
    if (dowWrap) dowWrap.style.opacity = "0.5";
    shiftInputs.forEach((inp) => {
      if (inp) inp.disabled = true;
    });
    pendingCalendarExceptions = structuredClone(res?.exceptions ?? []);
  } else {
    const cal = appState.calendars.find((c) => c.calUid === targetKey) ?? appState.calendars?.[0] ?? {};
    if (dowWrap) dowWrap.style.opacity = "1";
    shiftInputs.forEach((inp) => {
      if (inp) inp.disabled = false;
    });
    const workingDays = new Set(cal.workingDays ?? [1, 2, 3, 4, 5]);
    document.querySelectorAll("#calDowChecks input[type='checkbox']").forEach((chk) => {
      chk.checked = workingDays.has(Number(chk.value));
    });

    const s1 = cal.shifts?.[0] ?? [480, 720];
    const s2 = cal.shifts?.[1] ?? s1;
    document.getElementById("calShift1Start").value = minsToTimeStr(s1[0]);
    document.getElementById("calShift1End").value = minsToTimeStr(s1[1]);
    document.getElementById("calShift2Start").value = minsToTimeStr(s2[0]);
    document.getElementById("calShift2End").value = minsToTimeStr(s2[1]);
    pendingCalendarExceptions = structuredClone(cal.exceptions ?? []);
  }
  renderCalendarExceptionsTable();
}

document.getElementById("calTargetSelect")?.addEventListener("change", (e) => {
  loadCalendarTargetIntoForm(e.target.value);
});

document.getElementById("btnWorkingTime").addEventListener("click", () => {
  const targetSel = document.getElementById("calTargetSelect");
  if (targetSel) {
    targetSel.innerHTML = "";
    const calGroup = document.createElement("optgroup");
    calGroup.label = "Base Project & Task Calendars";
    for (const c of appState.calendars || []) {
      const opt = document.createElement("option");
      opt.value = c.calUid;
      opt.textContent = c.name;
      calGroup.appendChild(opt);
    }
    const resGroup = document.createElement("optgroup");
    resGroup.label = "Individual Resource Vacation / PTO Exceptions";
    for (const r of appState.resources || []) {
      if (r.type !== 0) continue;
      const opt = document.createElement("option");
      opt.value = `res:${r.uid}`;
      opt.textContent = `${r.name} (Personal PTO)`;
      resGroup.appendChild(opt);
    }
    targetSel.append(calGroup, resGroup);
    targetSel.value = appState.project.calUid || "cal-standard";
    loadCalendarTargetIntoForm(targetSel.value);
  }
  calendarDialog.showModal();
});

function renderCalendarExceptionsTable() {
  const tbody = document.getElementById("calExceptionsBody");
  tbody.innerHTML = "";
  pendingCalendarExceptions.forEach((ex, idx) => {
    const tr = document.createElement("tr");
    tr.innerHTML = `
      <td>${ex.date}</td>
      <td>${ex.name || "Non-Working Exception"}</td>
      <td style="text-align:center"><button type="button" class="dlg-close" data-idx="${idx}">✕</button></td>
    `;
    tr.querySelector("button").addEventListener("click", () => {
      pendingCalendarExceptions.splice(idx, 1);
      renderCalendarExceptionsTable();
    });
    tbody.appendChild(tr);
  });
}

document.getElementById("btnAddException").addEventListener("click", () => {
  const date = document.getElementById("newExDate").value;
  const name = document.getElementById("newExName").value || "Holiday / PTO";
  if (!date) return;
  pendingCalendarExceptions.push({ date, name, working: false });
  document.getElementById("newExDate").value = "";
  document.getElementById("newExName").value = "";
  renderCalendarExceptionsTable();
});

document.getElementById("calendarForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const targetKey = document.getElementById("calTargetSelect")?.value || "cal-standard";
  let payload;
  if (targetKey.startsWith("res:")) {
    payload = {
      resUid: Number(targetKey.slice(4)),
      exceptions: pendingCalendarExceptions,
    };
  } else {
    const workingDays = [];
    document.querySelectorAll("#calDowChecks input[type='checkbox']").forEach((chk) => {
      if (chk.checked) workingDays.push(Number(chk.value));
    });

    const s1Start = timeStrToMins(document.getElementById("calShift1Start").value);
    const s1End = timeStrToMins(document.getElementById("calShift1End").value);
    const s2Start = timeStrToMins(document.getElementById("calShift2Start").value);
    const s2End = timeStrToMins(document.getElementById("calShift2End").value);
    const shifts =
      s2Start === s1Start && s2End === s1End
        ? [[s1Start, s1End]]
        : [
            [s1Start, s1End],
            [s2Start, s2End],
          ];
    const hoursPerDay = Math.max(1, shifts.reduce((s, [a, b]) => s + Math.max(0, b - a), 0) / 60);
    payload = {
      calUid: targetKey,
      workingDays,
      shifts,
      exceptions: pendingCalendarExceptions,
      hoursPerDay,
    };
  }

  const res = await fetch("/api/calendar", {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  appState = await res.json();
  calendarDialog.close();
  renderAll();
});

// KANBAN BOARD, RESOURCE SHEET (INLINE EDITABLE), & EVM SHEET
function renderKanbanBoard() {
  const sprintSelect = document.getElementById("sprintFilter");
  if (sprintSelect.options.length === 1 && appState.sprints) {
    for (const sp of appState.sprints) {
      const opt = document.createElement("option");
      opt.value = String(sp.uid);
      opt.textContent = sp.name;
      sprintSelect.appendChild(opt);
    }
  }

  const selectedSprint = sprintSelect.value;
  const grid = document.getElementById("kanbanGrid");
  grid.innerHTML = "";

  const cols = appState.boardColumns ?? [
    { uid: 1, name: "Backlog" },
    { uid: 2, name: "In Progress" },
    { uid: 3, name: "In Review / QA" },
    { uid: 4, name: "Done" },
  ];

  for (const col of cols) {
    const colTasks = appState.tasks.filter(
      (t) =>
        !t.isSummary &&
        (t.boardColumnUid || 1) === col.uid &&
        (selectedSprint === "all" || String(t.sprintUid) === selectedSprint)
    );

    const div = document.createElement("div");
    div.className = "board-col";
    div.dataset.colUid = String(col.uid);
    div.innerHTML = `
      <div class="board-col-header">
        <span>${col.name}</span>
        <span>${colTasks.length}</span>
      </div>
      <div class="board-col-body"></div>
    `;

    // Drag-and-Drop Dropzone handlers (automatically syncs boardColumnUid and % Complete!)
    div.addEventListener("dragover", (e) => {
      e.preventDefault();
      div.classList.add("drag-over");
    });
    div.addEventListener("dragleave", () => {
      div.classList.remove("drag-over");
    });
    div.addEventListener("drop", async (e) => {
      e.preventDefault();
      div.classList.remove("drag-over");
      const draggedTaskUid = Number(e.dataTransfer.getData("text/plain"));
      if (!draggedTaskUid) return;
      const pctByCol = { 1: 0, 2: 50, 3: 85, 4: 100 };
      await patchTaskInline(draggedTaskUid, {
        boardColumnUid: col.uid,
        percentComplete: pctByCol[col.uid] ?? 0,
      });
    });

    const body = div.querySelector(".board-col-body");
    for (const t of colTasks) {
      const card = document.createElement("div");
      card.className = `board-card ${t.isCritical ? "critical" : ""}`;
      card.draggable = true;
      card.addEventListener("dragstart", (e) => {
        e.dataTransfer.setData("text/plain", String(t.uid));
      });
      card.addEventListener("click", () => openTaskInspector(t.uid));
      card.innerHTML = `
        <div class="board-card-title">#${t.id} ${t.name}</div>
        <div class="board-card-meta">
          <span>${fmtDays(t.durationMins)}</span>
          <span>${t.percentComplete}%</span>
        </div>
        <div class="board-card-meta" style="margin-top:4px">
          <span>${t.resourceNames || "Unassigned"}</span>
          <span>${fmtDate(t.finishDate)}</span>
        </div>
      `;
      body.appendChild(card);
    }

    grid.appendChild(div);
  }
}

document.getElementById("sprintFilter").addEventListener("change", renderKanbanBoard);
document.getElementById("tuMetricSelect").addEventListener("change", renderTaskUsageTable);
document.getElementById("ruMetricSelect").addEventListener("change", renderResourceUsageTable);
document.getElementById("resRateTableSelect").addEventListener("change", renderResourceTable);

async function patchAssignmentInline(assnUid, patch) {
  const res = await fetch(`/api/assignments/${assnUid}`, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(patch),
  });
  appState = await res.json();
  renderAll();
}

function getProjectTimelineDays() {
  const { project, calendars } = appState;
  const pStart = new Date(project.startDate);
  pStart.setUTCHours(0, 0, 0, 0);
  const pFinish = new Date(project.finishDate);
  pFinish.setUTCHours(0, 0, 0, 0);
  const totalDays = Math.min(60, Math.max(21, Math.ceil((pFinish - pStart) / 86400000) + 4));
  const cal = calendars?.[0] ?? {};
  const workingDaysSet = new Set(cal.workingDays ?? [1, 2, 3, 4, 5]);
  const holidays = new Set((cal.exceptions ?? []).filter((e) => !e.working).map((e) => e.date));
  const dayNames = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
  const monthNames = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

  const days = [];
  for (let d = 0; d < totalDays; d++) {
    const cur = new Date(pStart.getTime() + d * 86400000);
    const key = cur.toISOString().slice(0, 10);
    const dow = cur.getUTCDay();
    const isWorking = workingDaysSet.has(dow) && !holidays.has(key);
    days.push({
      key,
      dowLabel: dayNames[dow],
      shortDate: `${monthNames[cur.getUTCMonth()]} ${cur.getUTCDate()}`,
      isWorking,
    });
  }
  return days;
}

// 4A. TASK USAGE VIEW (MSP_TIMEPHASED_DATA: Task -> Assigned Resources day-by-day matrix)
function renderTaskUsageTable() {
  const thead = document.getElementById("taskUsageHead");
  const tbody = document.getElementById("taskUsageBody");
  if (!thead || !tbody || !appState) return;

  const metric = document.getElementById("tuMetricSelect")?.value || "work";
  const days = getProjectTimelineDays();

  const dayHeaders = days
    .map(
      (d) =>
        `<th class="col-tp-day ${!d.isWorking ? "tp-nonworking" : ""}" title="${d.key}">${d.dowLabel}<br>${d.shortDate}</th>`
    )
    .join("");

  thead.innerHTML = `
    <tr>
      <th class="col-id">#</th>
      <th class="col-name">Task / Assigned Resource</th>
      <th class="num" style="inline-size:78px">Work</th>
      <th class="num" style="inline-size:94px">Cost</th>
      <th style="inline-size:112px">Contour</th>
      <th style="inline-size:112px">Rate Table</th>
      <th class="col-date">Start</th>
      <th class="col-date">Finish</th>
      ${dayHeaders}
    </tr>
  `;

  tbody.innerHTML = "";

  for (const t of appState.tasks) {
    // Task parent row
    const trTask = document.createElement("tr");
    trTask.className = t.isSummary ? "summary-row" : "usage-parent-row";
    const indent = (t.outlineLevel - 1) * 12;

    const taskDayCells = days
      .map((d) => {
        if (metric === "work") {
          const mins = t.dailyWorkMins?.[d.key] || 0;
          const hrs = mins / 60;
          return `<td class="num ${!d.isWorking ? "tp-nonworking" : ""}">${hrs > 0 ? `${Number.isInteger(hrs) ? hrs : hrs.toFixed(1)}h` : ""}</td>`;
        } else {
          const c = t.dailyCost?.[d.key] || 0;
          return `<td class="num ${!d.isWorking ? "tp-nonworking" : ""}">${c > 0 ? `$${Math.round(c)}` : ""}</td>`;
        }
      })
      .join("");

    trTask.innerHTML = `
      <th>${t.id}</th>
      <td style="padding-inline-start:${indent + 6}px">${t.isSummary ? "▾ " : ""}${t.name}</td>
      <td class="num">${fmtHours(t.workMins)}</td>
      <td class="num">${fmtCurrency(t.cost)}</td>
      <td></td>
      <td></td>
      <td>${fmtDate(t.startDate)}</td>
      <td>${fmtDate(t.finishDate)}</td>
      ${taskDayCells}
    `;
    attachRowResizer(trTask.querySelector("th"), trTask, `tu-task-${t.uid}`);
    tbody.appendChild(trTask);

    // Child assignment rows under leaf tasks
    if (!t.isSummary) {
      const taskAssns = appState.assignments.filter((a) => a.taskUid === t.uid);
      for (const a of taskAssns) {
        const res = appState.resources.find((r) => r.uid === a.resUid);
        if (!res) continue;

        const trAssn = document.createElement("tr");
        trAssn.className = "usage-child-row";

        const contourOpts = Object.entries(CONTOUR_NAMES)
          .map(([k, v]) => `<option value="${k}" ${Number(a.workContour ?? 0) === Number(k) ? "selected" : ""}>${v}</option>`)
          .join("");
        const rateOpts = Object.entries(RATE_TABLE_NAMES)
          .map(([k, v]) => `<option value="${k}" ${Number(a.costRateTable ?? 0) === Number(k) ? "selected" : ""}>${v}</option>`)
          .join("");

        const assnDayCells = days
          .map((d) => {
            if (metric === "work") {
              const mins = a.dailyWorkMins?.[d.key] || 0;
              const hrs = mins > 0 ? Number((mins / 60).toFixed(1)) : "";
              return `<td class="num ${!d.isWorking ? "tp-nonworking" : ""}">
                <input class="cell-input tp-inp" type="number" step="0.5" min="0" max="24" value="${hrs}" data-assn="${a.uid}" data-day="${d.key}" title="${res.name} on ${d.key}">
              </td>`;
            } else {
              const c = a.dailyCost?.[d.key] || 0;
              return `<td class="num ${!d.isWorking ? "tp-nonworking" : ""}">${c > 0 ? `$${Math.round(c)}` : ""}</td>`;
            }
          })
          .join("");

        trAssn.innerHTML = `
          <th></th>
          <td class="usage-name-cell">↳ ${res.name} [${Math.round((a.units ?? 1) * 100)}%]</td>
          <td class="num">${fmtHours(a.workMins)}</td>
          <td class="num">${fmtCurrency(a.cost)}</td>
          <td><select class="cell-input tu-contour-sel" data-assn="${a.uid}">${contourOpts}</select></td>
          <td><select class="cell-input tu-rate-sel" data-assn="${a.uid}">${rateOpts}</select></td>
          <td>${fmtDate(a.startDate)}</td>
          <td>${fmtDate(a.finishDate)}</td>
          ${assnDayCells}
        `;

        trAssn.querySelector(".tu-contour-sel")?.addEventListener("change", (e) => {
          patchAssignmentInline(Number(e.target.dataset.assn), { workContour: Number(e.target.value) });
        });
        trAssn.querySelector(".tu-rate-sel")?.addEventListener("change", (e) => {
          patchAssignmentInline(Number(e.target.dataset.assn), { costRateTable: Number(e.target.value) });
        });
        trAssn.querySelectorAll(".tp-inp").forEach((inp) => {
          inp.addEventListener("change", (e) => {
            const assnUid = Number(e.target.dataset.assn);
            const dayKey = e.target.dataset.day;
            const hrs = Number(e.target.value || 0);
            patchAssignmentInline(assnUid, { dailyWorkHours: { [dayKey]: hrs } });
          });
        });

        tbody.appendChild(trAssn);
      }
    }
  }
}

// 4B. RESOURCE USAGE VIEW (MSP_TIMEPHASED_DATA: Resource -> Assigned Tasks day-by-day matrix)
function renderResourceUsageTable() {
  const thead = document.getElementById("resUsageHead");
  const tbody = document.getElementById("resUsageBody");
  if (!thead || !tbody || !appState) return;

  const metric = document.getElementById("ruMetricSelect")?.value || "work";
  const days = getProjectTimelineDays();
  const hrsPerDay = appState.project.hoursPerDay || 8;

  const dayHeaders = days
    .map(
      (d) =>
        `<th class="col-tp-day ${!d.isWorking ? "tp-nonworking" : ""}" title="${d.key}">${d.dowLabel}<br>${d.shortDate}</th>`
    )
    .join("");

  thead.innerHTML = `
    <tr>
      <th class="col-id">ID</th>
      <th class="col-info">i</th>
      <th class="col-name">Resource / Assigned Task</th>
      <th class="num" style="inline-size:78px">Work</th>
      <th class="num" style="inline-size:94px">Cost</th>
      <th class="num" style="inline-size:80px">Max / Units</th>
      <th class="num" style="inline-size:66px">Peak %</th>
      <th style="inline-size:112px">Contour</th>
      <th style="inline-size:112px">Rate Table</th>
      ${dayHeaders}
    </tr>
  `;

  tbody.innerHTML = "";

  for (const r of appState.resources) {
    const trRes = document.createElement("tr");
    trRes.className = `usage-parent-row ${r.isOverallocated ? "overalloc-row" : ""}`;
    const info = r.isOverallocated ? `<span title="Overallocated">!</span>` : "";
    const maxDailyHrs = (r.maxUnits || 1) * hrsPerDay;

    const resDayCells = days
      .map((d) => {
        const mins = r.dailyWorkMins?.[d.key] || 0;
        const hrs = mins / 60;
        const isOver = r.type === 0 && hrs > maxDailyHrs + 0.01;
        const overCls = isOver ? "tp-overalloc" : "";
        if (metric === "work") {
          return `<td class="num ${!d.isWorking ? "tp-nonworking" : ""} ${overCls}" title="${isOver ? `Overallocated: ${hrs.toFixed(1)}h > ${maxDailyHrs}h capacity` : d.key}">${hrs > 0 ? `${Number.isInteger(hrs) ? hrs : hrs.toFixed(1)}h` : ""}</td>`;
        } else {
          const c = r.dailyCost?.[d.key] || 0;
          return `<td class="num ${!d.isWorking ? "tp-nonworking" : ""} ${overCls}">${c > 0 ? `$${Math.round(c)}` : ""}</td>`;
        }
      })
      .join("");

    trRes.innerHTML = `
      <th>${r.id}</th>
      <td class="col-info">${info}</td>
      <td>▾ ${r.name}</td>
      <td class="num">${fmtHours(r.workMins)}</td>
      <td class="num">${fmtCurrency(r.cost)}</td>
      <td class="num">${Math.round((r.maxUnits || 1) * 100)}%</td>
      <td class="num">${Math.round((r.peakUnits || 0) * 100)}%</td>
      <td></td>
      <td>Table A ($${r.stdRate}/h)</td>
      ${resDayCells}
    `;
    attachRowResizer(trRes.querySelector("th"), trRes, `ru-res-${r.uid}`);
    tbody.appendChild(trRes);

    // Child assignment rows for this resource
    const resAssns = appState.assignments.filter((a) => a.resUid === r.uid);
    for (const a of resAssns) {
      const task = appState.tasks.find((t) => t.uid === a.taskUid);
      if (!task) continue;

      const trAssn = document.createElement("tr");
      trAssn.className = "usage-child-row";

      const contourOpts = Object.entries(CONTOUR_NAMES)
        .map(([k, v]) => `<option value="${k}" ${Number(a.workContour ?? 0) === Number(k) ? "selected" : ""}>${v}</option>`)
        .join("");
      const rateOpts = Object.entries(RATE_TABLE_NAMES)
        .map(([k, v]) => `<option value="${k}" ${Number(a.costRateTable ?? 0) === Number(k) ? "selected" : ""}>${v}</option>`)
        .join("");

      const assnDayCells = days
        .map((d) => {
          if (metric === "work") {
            const mins = a.dailyWorkMins?.[d.key] || 0;
            const hrs = mins > 0 ? Number((mins / 60).toFixed(1)) : "";
            return `<td class="num ${!d.isWorking ? "tp-nonworking" : ""}">
              <input class="cell-input tp-inp" type="number" step="0.5" min="0" max="24" value="${hrs}" data-assn="${a.uid}" data-day="${d.key}" title="${task.name} on ${d.key}">
            </td>`;
          } else {
            const c = a.dailyCost?.[d.key] || 0;
            return `<td class="num ${!d.isWorking ? "tp-nonworking" : ""}">${c > 0 ? `$${Math.round(c)}` : ""}</td>`;
          }
        })
        .join("");

      trAssn.innerHTML = `
        <th></th>
        <td></td>
        <td class="usage-name-cell">↳ #${task.id} ${task.name}</td>
        <td class="num">${fmtHours(a.workMins)}</td>
        <td class="num">${fmtCurrency(a.cost)}</td>
        <td class="num"><input class="cell-input tp-inp ru-units-inp" type="number" step="25" min="10" max="1000" value="${Math.round((a.units ?? 1) * 100)}" data-assn="${a.uid}"></td>
        <td></td>
        <td><select class="cell-input ru-contour-sel" data-assn="${a.uid}">${contourOpts}</select></td>
        <td><select class="cell-input ru-rate-sel" data-assn="${a.uid}">${rateOpts}</select></td>
        ${assnDayCells}
      `;

      trAssn.querySelector(".ru-units-inp")?.addEventListener("change", (e) => {
        patchAssignmentInline(Number(e.target.dataset.assn), { units: Number(e.target.value) / 100 });
      });
      trAssn.querySelector(".ru-contour-sel")?.addEventListener("change", (e) => {
        patchAssignmentInline(Number(e.target.dataset.assn), { workContour: Number(e.target.value) });
      });
      trAssn.querySelector(".ru-rate-sel")?.addEventListener("change", (e) => {
        patchAssignmentInline(Number(e.target.dataset.assn), { costRateTable: Number(e.target.value) });
      });
      trAssn.querySelectorAll(".tp-inp:not(.ru-units-inp)").forEach((inp) => {
        inp.addEventListener("change", (e) => {
          const assnUid = Number(e.target.dataset.assn);
          const dayKey = e.target.dataset.day;
          const hrs = Number(e.target.value || 0);
          patchAssignmentInline(assnUid, { dailyWorkHours: { [dayKey]: hrs } });
        });
      });

      tbody.appendChild(trAssn);
    }
  }
}

function renderResourceTable() {
  const tbody = document.getElementById("resTableBody");
  tbody.innerHTML = "";
  const activeRateIdx = Number(document.getElementById("resRateTableSelect")?.value ?? 0);

  for (const r of appState.resources) {
    const tr = document.createElement("tr");
    if (r.isOverallocated) tr.classList.add("overalloc-row");
    const info = r.isOverallocated ? `<span title="Overallocated">!</span>` : "";

    const rChg = (f) => (isResFieldChanged(r.uid, f) ? "cell-changed" : "");
    const activeRates = r.rateTables?.[activeRateIdx] ?? {
      stdRate: r.stdRate ?? 0,
      ovtRate: r.ovtRate ?? 0,
      costPerUse: r.costPerUse ?? 0,
    };

    tr.innerHTML = `
      <th>${r.id}</th>
      <td class="col-info">${info}</td>
      <td class="${rChg("name")}"><input class="cell-input res-inp" data-uid="${r.uid}" data-field="name" type="text" value="${r.name}"></td>
      <td class="${rChg("type")}">
        <select class="cell-input res-inp" data-uid="${r.uid}" data-field="type">
          <option value="0" ${r.type === 0 ? "selected" : ""}>Work</option>
          <option value="1" ${r.type === 1 ? "selected" : ""}>Material</option>
          <option value="2" ${r.type === 2 ? "selected" : ""}>Cost</option>
        </select>
      </td>
      <td class="${rChg("initials")}"><input class="cell-input res-inp" data-uid="${r.uid}" data-field="initials" type="text" value="${r.initials}"></td>
      <td class="${rChg("group")}"><input class="cell-input res-inp" data-uid="${r.uid}" data-field="group" type="text" value="${r.group || ""}"></td>
      <td class="num ${rChg("maxUnits")}"><input class="cell-input res-inp" data-uid="${r.uid}" data-field="maxUnitsPct" type="number" step="25" value="${Math.round((r.maxUnits || 1) * 100)}"></td>
      <td class="num ${rChg("peakUnits")}">${Math.round((r.peakUnits || 0) * 100)}%</td>
      <td class="num ${rChg("stdRate")}"><input class="cell-input res-inp" data-uid="${r.uid}" data-field="stdRate" type="number" step="5" value="${activeRates.stdRate ?? 0}"></td>
      <td class="num ${rChg("ovtRate")}"><input class="cell-input res-inp" data-uid="${r.uid}" data-field="ovtRate" type="number" step="5" value="${activeRates.ovtRate ?? 0}"></td>
      <td class="num ${rChg("costPerUse")}"><input class="cell-input res-inp" data-uid="${r.uid}" data-field="costPerUse" type="number" step="10" value="${activeRates.costPerUse ?? 0}"></td>
      <td class="num ${rChg("workMins")}">${fmtHours(r.workMins)}</td>
      <td class="num ${rChg("cost")}">${fmtCurrency(r.cost)}</td>
    `;

    attachRowResizer(tr.querySelector("th"), tr, `res-${r.uid}`);

    tr.querySelectorAll(".res-inp").forEach((inp) => {
      inp.addEventListener("change", async (e) => {
        const uid = Number(e.target.dataset.uid);
        const field = e.target.dataset.field;
        let val = e.target.value;
        const patch = {};
        if (field === "maxUnitsPct") {
          patch.maxUnits = Number(val) / 100;
        } else if (["stdRate", "ovtRate", "costPerUse"].includes(field)) {
          const nextRates = { ...activeRates, [field]: Number(val) };
          patch.rateTables = { [activeRateIdx]: nextRates };
          if (activeRateIdx === 0) patch[field] = Number(val);
        } else if (field === "type") {
          patch.type = Number(val);
        } else {
          patch[field] = val;
        }

        const res = await fetch(`/api/resources/${uid}`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(patch),
        });
        appState = await res.json();
        renderAll();
      });
    });

    tbody.appendChild(tr);
  }
}

document.getElementById("btnAddResource").addEventListener("click", async () => {
  const res = await fetch("/api/resources", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({}),
  });
  appState = await res.json();
  renderAll();
});

function renderEvmTable() {
  const tbody = document.getElementById("evmTableBody");
  tbody.innerHTML = "";

  for (const t of appState.tasks) {
    const tr = document.createElement("tr");
    if (t.isSummary) tr.classList.add("summary-row");
    const baseCost = t.baselineCost ?? t.cost;
    const eChg = (f) => (isTaskFieldChanged(t.uid, f) ? "cell-changed" : "");

    tr.innerHTML = `
      <th>${t.id}</th>
      <td class="${eChg("name")}">${t.name}</td>
      <td class="num ${eChg("bcws")}">${fmtCurrency(t.bcws)}</td>
      <td class="num ${eChg("bcwp")}">${fmtCurrency(t.bcwp)}</td>
      <td class="num ${eChg("acwp")}">${fmtCurrency(t.acwp)}</td>
      <td class="num ${eChg("sv")}" style="color:${(t.sv || 0) < 0 ? "var(--crit-red)" : "inherit"}">${fmtCurrency(t.sv)}</td>
      <td class="num ${eChg("cv")}" style="color:${(t.cv || 0) < 0 ? "var(--crit-red)" : "inherit"}">${fmtCurrency(t.cv)}</td>
      <td class="num ${eChg("spi")}">${Number(t.spi ?? 1).toFixed(2)}</td>
      <td class="num ${eChg("cpi")}">${Number(t.cpi ?? 1).toFixed(2)}</td>
      <td class="num ${eChg("baselineCost")}">${fmtCurrency(baseCost)}</td>
      <td class="num ${eChg("eac")}">${t.eac != null ? fmtCurrency(t.eac) : "—"}</td>
      <td class="num ${eChg("vac")}">${t.vac != null ? fmtCurrency(t.vac) : "—"}</td>
    `;
    attachRowResizer(tr.querySelector("th"), tr, `evm-${t.uid}`);
    tbody.appendChild(tr);
  }
}

function openTaskInspector(taskUid) {
  const t = appState.tasks.find((task) => task.uid === Number(taskUid));
  if (!t) return;

  document.getElementById("editTaskUid").value = String(t.uid);
  document.getElementById("taskDialogTitle").textContent = `Task Information — ${t.name}`;
  document.getElementById("editTaskName").value = t.name;
  document.getElementById("editTaskDuration").value = String((t.durationMins || 0) / 480);
  document.getElementById("editTaskType").value = String(t.type ?? 0);
  document.getElementById("editTaskManual").value = String(Boolean(t.isManual));
  document.getElementById("editConstraintType").value = String(t.constraintType ?? 0);
  document.getElementById("editConstraintDate").value = t.constraintDate ? t.constraintDate.slice(0, 10) : "";
  document.getElementById("editDeadlineDate").value = t.deadline ? t.deadline.slice(0, 10) : "";
  document.getElementById("editTaskPriority").value = String(t.priority ?? 500);
  document.getElementById("editTaskPct").value = String(t.percentComplete ?? 0);
  document.getElementById("editFixedCost").value = String(t.fixedCost ?? 0);
  document.getElementById("editBoardCol").value = String(t.boardColumnUid ?? 1);
  document.getElementById("editSprint").value = String(t.sprintUid ?? 1);
  const calSel = document.getElementById("editTaskCalendar");
  if (calSel) calSel.value = t.calUid || "";

  const mpd = (appState.project.hoursPerDay || 8) * 60;
  if (document.getElementById("editPertOpt")) {
    document.getElementById("editPertOpt").value = String(Number(((t.pertOptMins ?? t.durationMins ?? 0) / mpd).toFixed(2)));
    document.getElementById("editPertExp").value = String(Number(((t.pertExpMins ?? t.durationMins ?? 0) / mpd).toFixed(2)));
    document.getElementById("editPertPess").value = String(Number(((t.pertPessMins ?? t.durationMins ?? 0) / mpd).toFixed(2)));
  }

  const drv = appState.startDrivers?.[t.uid];
  const summaryBox = document.getElementById("dlgScheduleSummary");
  summaryBox.innerHTML = `
    <div><strong>Start Driver:</strong> ${drv?.primaryReason || "Project Start Date"}</div>
    <div><strong>Early:</strong> ${fmtDate(t.earlyStart)} – ${fmtDate(t.earlyFinish)}  |  <strong>Late:</strong> ${fmtDate(t.lateStart)} – ${fmtDate(t.lateFinish)}</div>
    <div><strong>Free Slack:</strong> ${fmtDays(t.freeSlackMins)}  |  <strong>Total Slack:</strong> ${fmtDays(t.totalSlackMins)}  |  <strong>Work:</strong> ${fmtHours(t.workMins)}</div>
  `;

  taskDialog.showModal();
}

document.getElementById("taskForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const uid = Number(document.getElementById("editTaskUid").value);
  const cDate = document.getElementById("editConstraintDate").value;
  const dDate = document.getElementById("editDeadlineDate").value;

  const patch = {
    name: document.getElementById("editTaskName").value,
    durationDays: Number(document.getElementById("editTaskDuration").value),
    type: Number(document.getElementById("editTaskType").value),
    isManual: document.getElementById("editTaskManual").value === "true",
    constraintType: Number(document.getElementById("editConstraintType").value),
    constraintDate: cDate ? `${cDate}T08:00:00.000Z` : null,
    deadline: dDate ? `${dDate}T17:00:00.000Z` : null,
    priority: Number(document.getElementById("editTaskPriority").value),
    percentComplete: Number(document.getElementById("editTaskPct").value),
    fixedCost: Number(document.getElementById("editFixedCost").value),
    boardColumnUid: Number(document.getElementById("editBoardCol").value),
    sprintUid: Number(document.getElementById("editSprint").value),
    calUid: document.getElementById("editTaskCalendar")?.value || null,
    pertOptDays: document.getElementById("editPertOpt")?.value !== undefined ? Number(document.getElementById("editPertOpt").value) : undefined,
    pertExpDays: document.getElementById("editPertExp")?.value !== undefined ? Number(document.getElementById("editPertExp").value) : undefined,
    pertPessDays: document.getElementById("editPertPess")?.value !== undefined ? Number(document.getElementById("editPertPess").value) : undefined,
  };

  await patchTaskInline(uid, patch);
  taskDialog.close();
});

function openInsertTaskModal(defaultDuration = 2) {
  document.getElementById("newTaskDuration").value = String(defaultDuration);
  const parentSel = document.getElementById("newTaskParent");
  parentSel.innerHTML = `<option value="">(Top-Level)</option>`;
  for (const t of appState.tasks.filter((x) => x.isSummary || x.outlineLevel === 1)) {
    const opt = document.createElement("option");
    opt.value = String(t.uid);
    opt.textContent = `${t.wbs} — ${t.name}`;
    parentSel.appendChild(opt);
  }

  const predSel = document.getElementById("newTaskPred");
  predSel.innerHTML = `<option value="">(None)</option>`;
  for (const t of appState.tasks.filter((x) => !x.isSummary)) {
    const opt = document.createElement("option");
    opt.value = String(t.uid);
    opt.textContent = `${t.id} - ${t.name}`;
    predSel.appendChild(opt);
  }

  const resSel = document.getElementById("newTaskResource");
  resSel.innerHTML = `<option value="">(Unassigned)</option>`;
  for (const r of appState.resources) {
    const opt = document.createElement("option");
    opt.value = String(r.uid);
    opt.textContent = r.name;
    resSel.appendChild(opt);
  }

  newTaskDialog.showModal();
}

document.getElementById("btnAddTask").addEventListener("click", () => openInsertTaskModal(2));
document.getElementById("btnAddMilestone").addEventListener("click", () => openInsertTaskModal(0));

document.getElementById("newTaskForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const payload = {
    name: document.getElementById("newTaskName").value,
    parentUid: document.getElementById("newTaskParent").value || null,
    durationDays: Number(document.getElementById("newTaskDuration").value),
    predUid: document.getElementById("newTaskPred").value || null,
    linkType: Number(document.getElementById("newTaskLinkType").value),
    lagDays: Number(document.getElementById("newTaskLag").value),
    resUid: document.getElementById("newTaskResource").value || null,
  };

  const res = await fetch("/api/tasks", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  appState = await res.json();
  document.getElementById("newTaskForm").reset();
  newTaskDialog.close();
  renderAll();
});

// Move Task Up / Down & Indent / Outdent selected task
document.getElementById("btnMoveTaskUp")?.addEventListener("click", async () => {
  if (!selectedTaskUid) return;
  const res = await fetch(`/api/tasks/${selectedTaskUid}/move`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ direction: "up" }),
  });
  appState = await res.json();
  renderAll();
});

document.getElementById("btnMoveTaskDown")?.addEventListener("click", async () => {
  if (!selectedTaskUid) return;
  const res = await fetch(`/api/tasks/${selectedTaskUid}/move`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ direction: "down" }),
  });
  appState = await res.json();
  renderAll();
});

// Indent / Outdent selected task
document.getElementById("btnIndentTask").addEventListener("click", async () => {
  if (!selectedTaskUid) return;
  const idx = appState.tasks.findIndex((t) => t.uid === selectedTaskUid);
  if (idx <= 0) return;
  const task = appState.tasks[idx];
  const prev = appState.tasks[idx - 1];
  await patchTaskInline(task.uid, {
    parentUid: prev.uid,
    outlineLevel: (prev.outlineLevel || 1) + 1,
  });
});

document.getElementById("btnOutdentTask").addEventListener("click", async () => {
  if (!selectedTaskUid) return;
  const task = appState.tasks.find((t) => t.uid === selectedTaskUid);
  if (!task || (task.outlineLevel || 1) <= 1) return;
  const parent = appState.tasks.find((t) => t.uid === task.parentUid);
  await patchTaskInline(task.uid, {
    parentUid: parent ? parent.parentUid : null,
    outlineLevel: Math.max(1, (task.outlineLevel || 1) - 1),
  });
});

document.getElementById("btnLevelResources").addEventListener("click", async () => {
  const res = await fetch("/api/level", { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" });
  appState = await res.json();
  renderAll();
});

document.getElementById("btnClearLeveling").addEventListener("click", async () => {
  const res = await fetch("/api/level/clear", { method: "POST" });
  appState = await res.json();
  renderAll();
});

document.getElementById("btnReset").addEventListener("click", async () => {
  const res = await fetch("/api/reset", { method: "POST" });
  appState = await res.json();
  selectedTaskUid = appState.tasks[0]?.uid ?? null;
  renderAll();
});

document.querySelectorAll(".ribbon-tab").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".ribbon-tab").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    const target = btn.dataset.view;
    document.querySelectorAll(".view-surface").forEach((panel) => {
      const isMatch = panel.id === `view-${target}`;
      panel.hidden = !isMatch;
      panel.classList.toggle("active", isMatch);
    });
    ["wbsTable", "taskUsageTable", "resUsageTable", "resTable", "evmTable", "pertTable"].forEach(initResizableTableColumns);
  });
});

// Network View Sub-tabs (PERT Diagram vs PERT 3-Point O/M/P Sheet)
document.querySelectorAll(".net-subtab").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".net-subtab").forEach((b) => b.classList.remove("active"));
    btn.classList.add("active");
    const tab = btn.dataset.nettab;
    document.getElementById("networkScroll").hidden = tab !== "diagram";
    document.getElementById("netDiagramControls").hidden = tab !== "diagram";
    document.getElementById("pertSheetWrap").hidden = tab !== "pert";
    document.getElementById("netPertControls").hidden = tab !== "pert";
    if (tab === "pert") {
      renderPertTable();
      initResizableTableColumns("pertTable");
    }
  });
});

document.getElementById("btnApplyPert")?.addEventListener("click", async () => {
  const opt = Number(document.getElementById("pertWeightOpt")?.value ?? 1);
  const exp = Number(document.getElementById("pertWeightExp")?.value ?? 4);
  const pess = Number(document.getElementById("pertWeightPess")?.value ?? 1);
  const res = await fetch("/api/pert/apply", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ opt, exp, pess, applyToDuration: true }),
  });
  appState = await res.json();
  renderAll();
});

function renderPertTable() {
  const tbody = document.getElementById("pertTableBody");
  if (!tbody || !appState) return;
  const mpd = (appState.project.hoursPerDay || 8) * 60;
  const w = appState.project.pertWeights || { opt: 1, exp: 4, pess: 1 };
  if (document.getElementById("pertWeightOpt")) {
    document.getElementById("pertWeightOpt").value = String(w.opt);
    document.getElementById("pertWeightExp").value = String(w.exp);
    document.getElementById("pertWeightPess").value = String(w.pess);
  }
  const ps = appState.pertSummary;
  const badge = document.getElementById("pertSummaryBadge");
  if (badge && ps) {
    badge.textContent = `Critical Path Expected Te: ${ps.criticalExpectedDays}d · σ_proj: ±${ps.criticalStdDevDays}d`;
  }

  tbody.innerHTML = "";
  for (const t of appState.tasks) {
    const tr = document.createElement("tr");
    if (t.isSummary) tr.classList.add("summary-row");
    const optD = Number(((t.pertOptMins ?? t.durationMins ?? 0) / mpd).toFixed(2));
    const expD = Number(((t.pertExpMins ?? t.durationMins ?? 0) / mpd).toFixed(2));
    const pessD = Number(((t.pertPessMins ?? t.durationMins ?? 0) / mpd).toFixed(2));
    const teD = Number(((t.pertExpectedMins ?? t.durationMins ?? 0) / mpd).toFixed(2));
    const sigD = Number(((t.pertStdDevMins ?? 0) / mpd).toFixed(2));
    const tChg = (f) => (isTaskFieldChanged(t.uid, f) ? "cell-changed" : "");

    tr.innerHTML = `
      <th>${t.id}</th>
      <td style="padding-inline-start:${(t.outlineLevel - 1) * 14 + 6}px">${t.isSummary ? "▾ " : ""}${t.name}</td>
      <td class="num ${tChg("durationMins")}">${fmtDays(t.durationMins)}</td>
      <td class="num ${tChg("pertOptMins")}">${t.isSummary ? "—" : `<input class="cell-input tp-inp pert-inp" type="number" step="0.5" min="0" value="${optD}" data-uid="${t.uid}" data-field="pertOptDays">`}</td>
      <td class="num ${tChg("pertExpMins")}">${t.isSummary ? "—" : `<input class="cell-input tp-inp pert-inp" type="number" step="0.5" min="0" value="${expD}" data-uid="${t.uid}" data-field="pertExpDays">`}</td>
      <td class="num ${tChg("pertPessMins")}">${t.isSummary ? "—" : `<input class="cell-input tp-inp pert-inp" type="number" step="0.5" min="0" value="${pessD}" data-uid="${t.uid}" data-field="pertPessDays">`}</td>
      <td class="num ${tChg("pertExpectedMins")}"><strong>${teD} days</strong></td>
      <td class="num ${tChg("pertStdDevMins")}">${sigD} days</td>
      <td class="num">${Number(t.pertVarianceDaysSq ?? 0).toFixed(3)}</td>
      <td>${t.isCritical ? '<span style="color:var(--crit-red);font-weight:700">Yes</span>' : "No"}</td>
    `;

    attachRowResizer(tr.querySelector("th"), tr, `pert-${t.uid}`);
    tr.querySelectorAll(".pert-inp").forEach((inp) => {
      inp.addEventListener("change", (e) => {
        patchTaskInline(Number(e.target.dataset.uid), { [e.target.dataset.field]: Number(e.target.value) });
      });
    });
    tbody.appendChild(tr);
  }
}

// 5. TOP PROJECT TIMELINE CALLOUT BAR (PjViewType.pjTimeline)
function renderTimelineBar() {
  const svg = document.getElementById("timelineBarSvg");
  if (!svg || !appState) return;

  const { project, tasks } = appState;
  const pStart = new Date(project.startDate);
  const pFinish = new Date(project.finishDate);
  const totalSpanMs = Math.max(86400000, pFinish - pStart);
  const width = Math.max(1060, window.innerWidth - 24);
  const height = 54;
  const padL = 90;
  const padR = 90;
  const barW = width - padL - padR;
  const barY = 18;
  const barH = 18;

  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);

  const toX = (iso) => {
    const t = new Date(iso);
    const frac = Math.min(1, Math.max(0, (t - pStart) / totalSpanMs));
    return Math.round(padL + frac * barW);
  };

  const parts = [];
  // Start & Finish endpoint labels
  parts.push(
    `<text x="${padL - 8}" y="${barY + 13}" text-anchor="end" font-size="10.5" font-weight="600" fill="var(--text-sub)">${fmtDate(project.startDate)}</text>`,
    `<text x="${padL + barW + 8}" y="${barY + 13}" text-anchor="start" font-size="10.5" font-weight="600" fill="var(--text-sub)">${fmtDate(project.finishDate)}</text>`,
    `<rect x="${padL}" y="${barY}" width="${barW}" height="${barH}" rx="2" fill="var(--bg-header)" stroke="var(--border-strong)" stroke-width="1" />`
  );

  // Render Summary Phase blocks inside the timeline bar
  const phaseColors = ["#217346", "#0078d4", "#5c2d91", "#008272", "#c239b3"];
  const summaries = tasks.filter((t) => t.isSummary);
  summaries.forEach((s, idx) => {
    const x1 = toX(s.startDate);
    const x2 = Math.max(x1 + 24, toX(s.finishDate));
    const col = phaseColors[idx % phaseColors.length];
    const label = s.name.length > 34 ? `${s.name.slice(0, 32)}…` : s.name;
    parts.push(
      `<g class="pert-node" data-uid="${s.uid}">
        <rect x="${x1}" y="${barY + 1}" width="${x2 - x1}" height="${barH - 2}" fill="${col}" opacity="0.88">
          <title>${s.name} (${fmtDate(s.startDate)} → ${fmtDate(s.finishDate)}, ${s.percentComplete || 0}%)</title>
        </rect>
        <text x="${x1 + 6}" y="${barY + 13}" font-size="10.5" fill="#ffffff" font-weight="600">${label}</text>
      </g>`
    );
  });

  // Render Milestone diamond callout pins along bottom/top of the timeline bar
  const milestones = tasks.filter((t) => t.isMilestone);
  milestones.forEach((m) => {
    const mx = toX(m.startDate);
    const my = barY + barH;
    const shortName = m.name.replace(/\s*\(Milestone\)/i, "");
    parts.push(
      `<g class="pert-node" data-uid="${m.uid}">
        <line x1="${mx}" y1="${barY}" x2="${mx}" y2="${my + 7}" stroke="#d13438" stroke-width="1.3" />
        <polygon points="${mx},${my + 2} ${mx + 5},${my + 7} ${mx},${my + 12} ${mx - 5},${my + 7}" fill="#d13438" />
        <text x="${mx + 8}" y="${my + 11}" font-size="10" font-weight="600" fill="var(--text-main)">${shortName} (${fmtDate(m.startDate).slice(5)})</text>
      </g>`
    );
  });

  svg.innerHTML = parts.join("\n");
  svg.querySelectorAll(".pert-node").forEach((el) => {
    el.addEventListener("click", () => selectTask(Number(el.dataset.uid)));
    el.addEventListener("dblclick", () => openTaskInspector(Number(el.dataset.uid)));
  });
}

// 6. NETWORK DIAGRAM / PERT CHART VIEW (PjViewType.pjNetworkDiagram)
function renderNetworkDiagram() {
  const svg = document.getElementById("networkSvg");
  if (!svg || !appState) return;

  const showSummaries = document.getElementById("chkNetSummaries")?.checked !== false;
  const highlightCrit = document.getElementById("chkNetCritical")?.checked !== false;

  const tasks = appState.tasks.filter((t) => (showSummaries ? true : !t.isSummary));
  const taskMap = new Map(tasks.map((t) => [t.uid, t]));
  const links = appState.links.filter((l) => taskMap.has(l.predUid) && taskMap.has(l.succUid));

  // Compute topological column depth (0..K) so PERT boxes flow left-to-right
  const depth = new Map();
  tasks.forEach((t) => depth.set(t.uid, t.isSummary ? 0 : 0));
  for (let pass = 0; pass < tasks.length; pass++) {
    for (const l of links) {
      const dPred = depth.get(l.predUid) || 0;
      const dSucc = depth.get(l.succUid) || 0;
      if (dPred + 1 > dSucc) {
        depth.set(l.succUid, dPred + 1);
      }
    }
  }

  // Group tasks by column depth
  const cols = new Map();
  for (const t of tasks) {
    const colIdx = t.isSummary ? 0 : depth.get(t.uid) || 0;
    if (!cols.has(colIdx)) cols.set(colIdx, []);
    cols.get(colIdx).push(t);
  }

  const nodeW = 215;
  const nodeH = 86;
  const gapX = 56;
  const gapY = 26;
  const padX = 24;
  const padY = 24;

  const coords = new Map();
  let maxCol = 0;
  let maxRow = 0;

  for (const [cIdx, colTasks] of cols.entries()) {
    if (cIdx > maxCol) maxCol = cIdx;
    colTasks.forEach((t, rIdx) => {
      if (rIdx > maxRow) maxRow = rIdx;
      const x = padX + cIdx * (nodeW + gapX);
      const y = padY + rIdx * (nodeH + gapY);
      coords.set(t.uid, { x, y, cx: x + nodeW / 2, cy: y + nodeH / 2 });
    });
  }

  const width = Math.max(920, padX * 2 + (maxCol + 1) * (nodeW + gapX));
  const height = Math.max(460, padY * 2 + (maxRow + 1) * (nodeH + gapY));
  svg.setAttribute("width", String(width));
  svg.setAttribute("height", String(height));
  svg.setAttribute("viewBox", `0 0 ${width} ${height}`);

  const parts = [];

  // Draw dependency connectors first
  for (const l of links) {
    const from = coords.get(l.predUid);
    const to = coords.get(l.succUid);
    if (!from || !to) continue;
    const predTask = taskMap.get(l.predUid);
    const succTask = taskMap.get(l.succUid);
    const isCritLink = highlightCrit && predTask?.isCritical && succTask?.isCritical;
    const strokeCol = isCritLink ? "#d13438" : "#605e5c";
    const strokeW = isCritLink ? "1.8" : "1.2";

    const x1 = from.x + nodeW;
    const y1 = from.cy;
    const x2 = to.x;
    const y2 = to.cy;
    const midX = Math.round((x1 + x2) / 2);

    const lagD = (l.lagMins || 0) / 480;
    const linkTypeStr = LINK_NAMES[l.type] || "FS";
    const linkLabel = lagD !== 0 ? `${linkTypeStr}${lagD > 0 ? `+${lagD}d` : `${lagD}d`}` : linkTypeStr;

    parts.push(
      `<path d="M ${x1} ${y1} L ${midX} ${y1} L ${midX} ${y2} L ${x2} ${y2}" fill="none" stroke="${strokeCol}" stroke-width="${strokeW}" />`,
      `<polygon points="${x2},${y2} ${x2 - 6},${y2 - 3.5} ${x2 - 6},${y2 + 3.5}" fill="${strokeCol}" />`
    );
    if (linkLabel !== "FS") {
      parts.push(
        `<text x="${midX}" y="${Math.round((y1 + y2) / 2) - 4}" text-anchor="middle" font-size="9.5" font-weight="600" fill="${strokeCol}">${linkLabel}</text>`
      );
    }
  }

  // Draw Microsoft Project 6-Compartment PERT Node Boxes
  for (const t of tasks) {
    const c = coords.get(t.uid);
    if (!c) continue;
    const isCrit = highlightCrit && t.isCritical;
    const isSel = t.uid === selectedTaskUid;
    const borderCol = isCrit ? "#d13438" : t.isSummary ? "#217346" : "#0078d4";
    const headerBg = isCrit ? "rgba(209, 52, 56, 0.14)" : t.isSummary ? "rgba(33, 115, 70, 0.16)" : "rgba(0, 120, 212, 0.12)";
    const borderW = isSel ? "2.4" : isCrit ? "1.8" : "1.2";
    const titleStr = `#${t.id} ${t.name.length > 25 ? `${t.name.slice(0, 24)}…` : t.name}`;
    const resStr = (t.resourceNames || "Unassigned").slice(0, 30);

    // Milestones use angled hexagon polygon in MS Project PERT Chart
    const shapeHtml = t.isMilestone
      ? `<polygon points="${c.x + 10},${c.y} ${c.x + nodeW - 10},${c.y} ${c.x + nodeW},${c.cy} ${c.x + nodeW - 10},${c.y + nodeH} ${c.x + 10},${c.y + nodeH} ${c.x},${c.cy}" fill="var(--bg-sheet)" stroke="${borderCol}" stroke-width="${borderW}" />`
      : `<rect x="${c.x}" y="${c.y}" width="${nodeW}" height="${nodeH}" rx="2" fill="var(--bg-sheet)" stroke="${borderCol}" stroke-width="${borderW}" />
         <rect x="${c.x}" y="${c.y}" width="${nodeW}" height="22" fill="${headerBg}" />`;

    parts.push(`
      <g class="pert-node" data-uid="${t.uid}">
        ${shapeHtml}
        <line x1="${c.x}" y1="${c.y + 22}" x2="${c.x + nodeW}" y2="${c.y + 22}" stroke="${borderCol}" stroke-width="0.9" />
        <line x1="${c.x}" y1="${c.y + 44}" x2="${c.x + nodeW}" y2="${c.y + 44}" stroke="var(--grid-line)" stroke-width="0.9" />
        <line x1="${c.x}" y1="${c.y + 66}" x2="${c.x + nodeW}" y2="${c.y + 66}" stroke="var(--grid-line)" stroke-width="0.9" />
        <line x1="${c.x + nodeW / 2}" y1="${c.y + 22}" x2="${c.x + nodeW / 2}" y2="${c.y + 66}" stroke="var(--grid-line)" stroke-width="0.9" />

        <text x="${c.x + 8}" y="${c.y + 15}" font-size="11" font-weight="700" fill="var(--text-main)">${titleStr}</text>
        <text x="${c.x + 8}" y="${c.y + 37}" font-size="10" fill="var(--text-sub)">Start: ${fmtDate(t.startDate)}</text>
        <text x="${c.x + nodeW / 2 + 6}" y="${c.y + 37}" font-size="10" fill="var(--text-sub)">Fin: ${fmtDate(t.finishDate)}</text>

        <text x="${c.x + 8}" y="${c.y + 58}" font-size="10" fill="var(--text-main)">Dur: ${fmtDays(t.durationMins)}</text>
        <text x="${c.x + nodeW / 2 + 6}" y="${c.y + 58}" font-size="10" fill="var(--text-main)">${t.percentComplete || 0}% · ${fmtCurrency(t.cost)}</text>

        <text x="${c.x + 8}" y="${c.y + 80}" font-size="10" fill="var(--text-sub)">WBS ${t.wbs} · ${resStr}</text>
      </g>
    `);
  }

  svg.innerHTML = parts.join("\n");
  svg.querySelectorAll(".pert-node").forEach((el) => {
    el.addEventListener("click", () => {
      selectTask(Number(el.dataset.uid));
      renderNetworkDiagram();
    });
    el.addEventListener("dblclick", () => openTaskInspector(Number(el.dataset.uid)));
  });
}

// 7. VISUAL PROJECT REPORTS VIEW (MPP4RprtDBSer: Cash Flow & EVM S-Curve, Work Burndown, Resource Cost Breakdown)
function renderReportsView() {
  if (!appState) return;
  const days = getProjectTimelineDays();
  const leafTasks = appState.tasks.filter((t) => !t.isSummary);

  // --- Report 1: Cumulative Cost & Earned Value S-Curve (BCWS vs BCWP vs ACWP) ---
  const sCurveSvg = document.getElementById("repSCurveSvg");
  if (sCurveSvg && days.length > 0) {
    const totalBac = leafTasks.reduce((s, t) => s + (t.baselineCost ?? t.cost ?? 0), 0);
    const totalBcws = leafTasks.reduce((s, t) => s + (t.bcws || 0), 0);
    const totalBcwp = leafTasks.reduce((s, t) => s + (t.bcwp || 0), 0);
    const totalAcwp = leafTasks.reduce((s, t) => s + (t.acwp || 0), 0);

    document.getElementById("repEvmCaption").textContent =
      `BAC: ${fmtCurrency(totalBac)} · BCWS: ${fmtCurrency(totalBcws)} · BCWP: ${fmtCurrency(totalBcwp)} · ACWP: ${fmtCurrency(totalAcwp)}`;

    const w = 640;
    const h = 230;
    const padL = 62;
    const padR = 24;
    const padT = 20;
    const padB = 34;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    sCurveSvg.setAttribute("width", String(w));
    sCurveSvg.setAttribute("height", String(h));
    sCurveSvg.setAttribute("viewBox", `0 0 ${w} ${h}`);

    let cumCost = 0;
    const cumSeries = days.map((d) => {
      const dayCost = leafTasks.reduce((s, t) => s + (t.dailyCost?.[d.key] || 0), 0);
      cumCost += dayCost;
      return { key: d.key, label: d.shortDate, cumCost };
    });
    const maxY = Math.max(1000, totalBac, cumCost, totalAcwp);

    const toX = (i) => Math.round(padL + (i / Math.max(1, days.length - 1)) * plotW);
    const toY = (val) => Math.round(padT + plotH - (Math.min(maxY, val) / maxY) * plotH);

    const parts = [];
    // Y-axis gridlines
    for (let g = 0; g <= 4; g++) {
      const val = (maxY * g) / 4;
      const y = toY(val);
      parts.push(
        `<line x1="${padL}" y1="${y}" x2="${padL + plotW}" y2="${y}" stroke="var(--grid-line)" stroke-width="1" />`,
        `<text x="${padL - 6}" y="${y + 3}" text-anchor="end" font-size="9.5" fill="var(--text-sub)">$${Math.round(val).toLocaleString()}</text>`
      );
    }

    // X-axis date ticks
    cumSeries.forEach((pt, idx) => {
      if (idx % 5 === 0 || idx === cumSeries.length - 1) {
        parts.push(`<text x="${toX(idx)}" y="${h - 10}" text-anchor="middle" font-size="9.5" fill="var(--text-sub)">${pt.label}</text>`);
      }
    });

    // Planned Cumulative Cost S-Curve (Blue)
    const plannedPts = cumSeries.map((pt, i) => `${toX(i)},${toY(pt.cumCost)}`).join(" ");
    // Earned Value (BCWP) scaled curve (Green)
    const evRatio = cumCost > 0 ? totalBcwp / cumCost : 0;
    const evPts = cumSeries.map((pt, i) => `${toX(i)},${toY(pt.cumCost * evRatio)}`).join(" ");
    // Actual Cost (ACWP) scaled curve (Red)
    const acRatio = cumCost > 0 ? totalAcwp / cumCost : 0;
    const acPts = cumSeries.map((pt, i) => `${toX(i)},${toY(pt.cumCost * acRatio)}`).join(" ");

    parts.push(
      `<polyline fill="none" stroke="#0078d4" stroke-width="2" points="${plannedPts}" />`,
      `<polyline fill="none" stroke="#217346" stroke-width="2" points="${evPts}" />`,
      `<polyline fill="none" stroke="#d13438" stroke-width="1.8" stroke-dasharray="4,2" points="${acPts}" />`,
      // Legend
      `<rect x="${padL + 10}" y="${padT + 4}" width="10" height="3" fill="#0078d4" />`,
      `<text x="${padL + 24}" y="${padT + 9}" font-size="10" fill="var(--text-main)">Scheduled Cost (BAC)</text>`,
      `<rect x="${padL + 145}" y="${padT + 4}" width="10" height="3" fill="#217346" />`,
      `<text x="${padL + 159}" y="${padT + 9}" font-size="10" fill="var(--text-main)">Earned Value (BCWP)</text>`,
      `<rect x="${padL + 280}" y="${padT + 4}" width="10" height="3" fill="#d13438" />`,
      `<text x="${padL + 294}" y="${padT + 9}" font-size="10" fill="var(--text-main)">Actual Cost (ACWP)</text>`
    );

    sCurveSvg.innerHTML = parts.join("\n");
  }

  // --- Report 2: Project Work Burndown (Ideal vs Scheduled Remaining Work Hours) ---
  const burndownSvg = document.getElementById("repBurndownSvg");
  if (burndownSvg && days.length > 0) {
    const totalWorkHrs = leafTasks.reduce((s, t) => s + (t.workMins || 0), 0) / 60;
    const remWorkHrs = leafTasks.reduce((s, t) => s + (t.remainingWorkMins || 0), 0) / 60;
    document.getElementById("repBurndownCaption").textContent =
      `Total Work: ${totalWorkHrs.toFixed(1)} hrs · Remaining: ${remWorkHrs.toFixed(1)} hrs`;

    const w = 640;
    const h = 230;
    const padL = 54;
    const padR = 24;
    const padT = 20;
    const padB = 34;
    const plotW = w - padL - padR;
    const plotH = h - padT - padB;

    burndownSvg.setAttribute("width", String(w));
    burndownSvg.setAttribute("height", String(h));
    burndownSvg.setAttribute("viewBox", `0 0 ${w} ${h}`);

    const maxY = Math.max(10, totalWorkHrs);
    const toX = (i) => Math.round(padL + (i / Math.max(1, days.length - 1)) * plotW);
    const toY = (val) => Math.round(padT + plotH - (Math.max(0, Math.min(maxY, val)) / maxY) * plotH);

    let burnedHrs = 0;
    const remSeries = days.map((d) => {
      const dayHrs = leafTasks.reduce((s, t) => s + (t.dailyWorkMins?.[d.key] || 0), 0) / 60;
      burnedHrs += dayHrs;
      return Math.max(0, totalWorkHrs - burnedHrs);
    });

    const parts = [];
    for (let g = 0; g <= 4; g++) {
      const val = (maxY * g) / 4;
      const y = toY(val);
      parts.push(
        `<line x1="${padL}" y1="${y}" x2="${padL + plotW}" y2="${y}" stroke="var(--grid-line)" stroke-width="1" />`,
        `<text x="${padL - 6}" y="${y + 3}" text-anchor="end" font-size="9.5" fill="var(--text-sub)">${Math.round(val)}h</text>`
      );
    }

    days.forEach((d, idx) => {
      if (idx % 5 === 0 || idx === days.length - 1) {
        parts.push(`<text x="${toX(idx)}" y="${h - 10}" text-anchor="middle" font-size="9.5" fill="var(--text-sub)">${d.shortDate}</text>`);
      }
    });

    const idealPts = `${toX(0)},${toY(totalWorkHrs)} ${toX(days.length - 1)},${toY(0)}`;
    const actualPts = remSeries.map((rem, i) => `${toX(i)},${toY(rem)}`).join(" ");

    parts.push(
      `<polyline fill="none" stroke="#8a8886" stroke-width="1.5" stroke-dasharray="4,3" points="${idealPts}" />`,
      `<polyline fill="none" stroke="#0078d4" stroke-width="2.2" points="${actualPts}" />`,
      `<rect x="${padL + 12}" y="${padT + 4}" width="10" height="3" fill="#0078d4" />`,
      `<text x="${padL + 26}" y="${padT + 9}" font-size="10" fill="var(--text-main)">Scheduled Remaining Work (hrs)</text>`,
      `<rect x="${padL + 210}" y="${padT + 4}" width="10" height="3" fill="#8a8886" />`,
      `<text x="${padL + 224}" y="${padT + 9}" font-size="10" fill="var(--text-main)">Ideal Linear Burndown</text>`
    );

    burndownSvg.innerHTML = parts.join("\n");
  }

  // --- Report 3: Resource Cost & Work Breakdown ---
  const resSvg = document.getElementById("repResourceSvg");
  if (resSvg) {
    const resources = appState.resources;
    const totalResCost = resources.reduce((s, r) => s + (r.cost || 0), 0);
    document.getElementById("repResCaption").textContent = `Total Resource Cost: ${fmtCurrency(totalResCost)}`;

    const w = 1280;
    const rowH = 32;
    const h = Math.max(150, 36 + resources.length * rowH);
    const padL = 230;
    const padR = 160;
    const barMaxW = w - padL - padR;
    const maxCost = Math.max(100, ...resources.map((r) => r.cost || 0));

    resSvg.setAttribute("width", String(w));
    resSvg.setAttribute("height", String(h));
    resSvg.setAttribute("viewBox", `0 0 ${w} ${h}`);

    const parts = [];
    resources.forEach((r, idx) => {
      const y = 24 + idx * rowH;
      const actW = Math.round(((r.actualCost || 0) / maxCost) * barMaxW);
      const remW = Math.round(((r.remainingCost || 0) / maxCost) * barMaxW);

      parts.push(
        `<text x="${padL - 10}" y="${y + 14}" text-anchor="end" font-size="11" font-weight="600" fill="var(--text-main)">${r.name}</text>`,
        `<rect x="${padL}" y="${y + 2}" width="${actW}" height="16" fill="#217346"><title>Actual Cost: ${fmtCurrency(r.actualCost)}</title></rect>`,
        `<rect x="${padL + actW}" y="${y + 2}" width="${remW}" height="16" fill="#0078d4" opacity="0.85"><title>Remaining Cost: ${fmtCurrency(r.remainingCost)}</title></rect>`,
        `<text x="${padL + actW + remW + 8}" y="${y + 14}" font-size="11" fill="var(--text-sub)">${fmtCurrency(r.cost)} (${fmtHours(r.workMins)})</text>`
      );
    });

    resSvg.innerHTML = parts.join("\n");
  }
}

// 8. TEAM PLANNER VIEW (PjViewType.pjTeamPlanner: Resource Swimlanes + Drag-to-Reassign)
function renderTeamPlanner() {
  const container = document.getElementById("teamPlannerContainer");
  if (!container || !appState) return;

  const { project, resources, tasks, assignments } = appState;
  const pStart = new Date(project.startDate);
  pStart.setUTCHours(0, 0, 0, 0);
  const pFinish = new Date(project.finishDate);
  pFinish.setUTCHours(0, 0, 0, 0);
  const totalDays = Math.max(24, Math.ceil((pFinish - pStart) / 86400000) + 4);
  const dayW = 26;
  const canvasW = totalDays * dayW;

  const dayHeaders = [];
  for (let d = 0; d < totalDays; d++) {
    const cur = new Date(pStart.getTime() + d * 86400000);
    const label = d % 3 === 0 ? `${cur.getUTCMonth() + 1}/${cur.getUTCDate()}` : "";
    dayHeaders.push(`<span style="display:inline-block;inline-size:${dayW}px;font-size:10px;text-align:center">${label}</span>`);
  }

  container.innerHTML = "";
  const table = document.createElement("table");
  table.className = "tp-swimlane-table";
  table.innerHTML = `
    <thead>
      <tr>
        <th class="tp-res-label">Resource Name</th>
        <th style="padding:6px 0"><div style="inline-size:${canvasW}px;white-space:nowrap">${dayHeaders.join("")}</div></th>
      </tr>
    </thead>
    <tbody></tbody>
  `;
  const tbody = table.querySelector("tbody");

  const taskMap = new Map(tasks.map((t) => [t.uid, t]));
  const rowsList = [
    ...resources.map((r) => ({ res: r })),
    { res: null, label: "Unassigned Tasks" },
  ];

  for (const row of rowsList) {
    const r = row.res;
    const tr = document.createElement("tr");
    tr.className = "tp-lane-row";
    const laneAssns = r
      ? assignments.filter((a) => {
          const t = taskMap.get(a.taskUid);
          return a.resUid === r.uid && t && !t.isSummary && t.isActive !== false;
        })
      : tasks
          .filter((t) => !t.isSummary && t.isActive !== false && !assignments.some((a) => a.taskUid === t.uid))
          .map((t) => ({ uid: null, taskUid: t.uid, units: 1.0 }));

    // Lane collision packing so overlapping bars stack vertically in distinct sub-lanes
    const items = laneAssns
      .map((a) => {
        const t = taskMap.get(a.taskUid);
        const startD = Math.max(0, (new Date(t.startDate) - pStart) / 86400000);
        const endD = Math.max(startD + 0.6, (new Date(t.finishDate) - pStart) / 86400000);
        return { assn: a, task: t, x1: Math.round(startD * dayW), x2: Math.round(endD * dayW) };
      })
      .sort((a, b) => a.x1 - b.x1);

    const subLaneEnds = [];
    items.forEach((item) => {
      let laneIdx = subLaneEnds.findIndex((endX) => endX <= item.x1 + 2);
      if (laneIdx === -1) {
        laneIdx = subLaneEnds.length;
        subLaneEnds.push(item.x2);
      } else {
        subLaneEnds[laneIdx] = item.x2;
      }
      item.laneIdx = laneIdx;
    });

    const laneCount = Math.max(1, subLaneEnds.length);
    const canvasH = Math.max(46, 12 + laneCount * 28);

    const labelTd = document.createElement("td");
    labelTd.className = `tp-res-label ${r?.isOverallocated ? "overalloc" : ""}`;
    labelTd.innerHTML = r
      ? `<div>${r.name}</div><div style="font-size:10.5px;font-weight:400;color:var(--text-sub)">Peak ${Math.round((r.peakUnits || 0) * 100)}% / Max ${Math.round((r.maxUnits || 1) * 100)}% · ${fmtHours(r.workMins)}</div>`
      : `<div>Unassigned Tasks</div>`;

    const laneTd = document.createElement("td");
    laneTd.style.padding = "0";
    const canvas = document.createElement("div");
    canvas.className = "tp-lane-canvas";
    canvas.style.inlineSize = `${canvasW}px`;
    canvas.style.blockSize = `${canvasH}px`;

    items.forEach((item) => {
      const pill = document.createElement("div");
      const isStack = item.laneIdx > 0 && r?.isOverallocated;
      pill.className = `tp-pill ${item.task.isCritical ? "critical" : ""} ${isStack ? "overalloc" : ""}`;
      pill.style.insetInlineStart = `${item.x1}px`;
      pill.style.inlineSize = `${Math.max(24, item.x2 - item.x1)}px`;
      pill.style.insetBlockStart = `${8 + item.laneIdx * 28}px`;
      pill.textContent = `#${item.task.id} ${item.task.name}`;
      pill.title = `${item.task.name} (${fmtDate(item.task.startDate)} → ${fmtDate(item.task.finishDate)}) — Drag vertically to another resource to reassign`;
      pill.draggable = true;
      pill.addEventListener("dragstart", (e) => {
        e.dataTransfer.setData(
          "application/json",
          JSON.stringify({ assnUid: item.assn.uid, taskUid: item.task.uid })
        );
      });
      pill.addEventListener("click", () => openTaskInspector(item.task.uid));
      canvas.appendChild(pill);
    });

    laneTd.appendChild(canvas);
    tr.append(labelTd, laneTd);

    if (r) {
      tr.addEventListener("dragover", (e) => {
        e.preventDefault();
        tr.classList.add("drag-over");
      });
      tr.addEventListener("dragleave", () => tr.classList.remove("drag-over"));
      tr.addEventListener("drop", async (e) => {
        e.preventDefault();
        tr.classList.remove("drag-over");
        const raw = e.dataTransfer.getData("application/json");
        if (!raw) return;
        const { assnUid, taskUid } = JSON.parse(raw);
        if (assnUid) {
          await patchAssignmentInline(assnUid, { resUid: r.uid });
        } else if (taskUid) {
          await patchTaskInline(taskUid, { resourceUid: r.uid });
        }
      });
    }

    tbody.appendChild(tr);
  }

  container.appendChild(table);
}

// 9. MONTHLY CALENDAR VIEW (PjViewType.pjCalendar)
function renderCalendarView() {
  const grid = document.getElementById("calMonthGrid");
  const titleEl = document.getElementById("calMonthTitle");
  if (!grid || !titleEl || !appState) return;

  if (!calendarViewDate) {
    const pStart = new Date(appState.project.startDate);
    calendarViewDate = new Date(Date.UTC(pStart.getUTCFullYear(), pStart.getUTCMonth(), 1));
  }

  const year = calendarViewDate.getUTCFullYear();
  const month = calendarViewDate.getUTCMonth();
  const monthNames = [
    "January", "February", "March", "April", "May", "June",
    "July", "August", "September", "October", "November", "December",
  ];
  titleEl.textContent = `${monthNames[month]} ${year}`;

  const firstOfMonth = new Date(Date.UTC(year, month, 1));
  const startDow = firstOfMonth.getUTCDay();
  const gridStart = new Date(firstOfMonth.getTime() - startDow * 86400000);

  const cal = appState.calendars?.[0] ?? {};
  const holidays = new Set((cal.exceptions ?? []).filter((e) => !e.working).map((e) => e.date));
  const leafTasks = appState.tasks.filter((t) => !t.isSummary && t.isActive !== false);

  grid.innerHTML = "";
  for (let i = 0; i < 42; i++) {
    const cur = new Date(gridStart.getTime() + i * 86400000);
    const key = cur.toISOString().slice(0, 10);
    const dow = cur.getUTCDay();
    const isOtherMonth = cur.getUTCMonth() !== month;
    const isWeekend = dow === 0 || dow === 6;
    const isHoliday = holidays.has(key);

    const cell = document.createElement("div");
    cell.className = `cal-day-cell ${isOtherMonth ? "cal-day-other" : ""} ${isWeekend ? "cal-day-weekend" : ""} ${
      isHoliday ? "cal-day-holiday" : ""
    }`;

    const dayHeader = document.createElement("div");
    dayHeader.className = "cal-day-num";
    dayHeader.innerHTML = `<span>${cur.getUTCDate()}</span>${isHoliday ? `<span style="color:var(--crit-red);font-size:10px">Holiday</span>` : ""}`;
    cell.appendChild(dayHeader);

    const dayTasks = leafTasks.filter((t) => {
      const sKey = fmtDate(t.startDate);
      const fKey = fmtDate(t.finishDate);
      return key >= sKey && key <= fKey;
    });

    for (const t of dayTasks.slice(0, 4)) {
      const chip = document.createElement("div");
      const isComplete = (t.percentComplete || 0) === 100;
      chip.className = `cal-task-chip ${t.isCritical ? "critical" : ""} ${isComplete ? "complete" : ""}`;
      chip.textContent = t.isMilestone ? `◆ ${t.name}` : `#${t.id} ${t.name}`;
      chip.title = `${t.name} (${fmtDays(t.durationMins)}, ${t.percentComplete || 0}%)`;
      chip.addEventListener("click", () => openTaskInspector(t.uid));
      cell.appendChild(chip);
    }
    if (dayTasks.length > 4) {
      const more = document.createElement("div");
      more.style.cssText = "font-size:10px;color:var(--text-sub);padding-inline-start:2px";
      more.textContent = `+${dayTasks.length - 4} more`;
      cell.appendChild(more);
    }

    grid.appendChild(cell);
  }
}

document.getElementById("btnCalPrevMonth")?.addEventListener("click", () => {
  if (!calendarViewDate) return;
  calendarViewDate = new Date(Date.UTC(calendarViewDate.getUTCFullYear(), calendarViewDate.getUTCMonth() - 1, 1));
  renderCalendarView();
});

document.getElementById("btnCalNextMonth")?.addEventListener("click", () => {
  if (!calendarViewDate) return;
  calendarViewDate = new Date(Date.UTC(calendarViewDate.getUTCFullYear(), calendarViewDate.getUTCMonth() + 1, 1));
  renderCalendarView();
});

fetchProject();
