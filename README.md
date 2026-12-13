# Project Clone — Clean-Room Desktop Project Scheduling Engine

A full-stack project scheduling and Earned Value Management (EVM) web application modeled on Microsoft Project's internal relational schema (`MSP_*`), TypeLib interfaces (`MSPRJ.OLB`), and scheduling engine (`WINPROJ.EXE` / `TBknd*`) — implemented in pure Node.js (zero external npm dependencies) using built-in `node:sqlite`, HTML5, CSS Grid/Flexbox, and vanilla ES Modules.

## Requirements

- **Node.js 22.5+** (uses the built-in `node:sqlite` `DatabaseSync` module; tested on Node v26.11.1)
- No external `npm install` packages required.

## Quick Start

```bash
# Run unit tests
npm test

# Start the application server (default port 3456)
npm start
```

Open `http://localhost:3456` in any modern browser.

## Implemented Capabilities

### Scheduling & Analysis Engine (`src/engine/scheduler.mjs`)
- **Critical Path Method (CPM):** Cycle detection (`PROJBKND_E_RECALCCYCLE`), Kahn topological sort, Forward Pass (`EarlyStart`, `EarlyFinish`), `StartDriver` attribution, summary task rollups, Backward Pass (`LateStart`, `LateFinish`), deadlines, `ALAP`, and all 8 constraint types (`ASAP`, `ALAP`, `MSO`, `MFO`, `SNET`, `SNLT`, `FNET`, `FNLT`), `StartSlack`, `FinishSlack`, `TotalSlack`, `FreeSlack` (`FS`/`SS`/`FF`/`SF`), `MultipleCriticalPaths`, and `criticalSlackLimitMins`.
- **PERT Analysis:** Left-to-right topological **PERT Network Diagram** view and **PERT 3-Point Duration Estimation** ($T_e = \frac{w_O O + w_M M + w_P P}{w_O + w_M + w_P}$, default `1:4:1`, $\sigma = \frac{P - O}{6}$, critical path variance rollout) with one-click duration application.
- **5-Shift Calendar Working-Time Engine:** Base calendars (`Standard`, `24 Hours`, `Night Shift`), weekday shifts, holiday exceptions, per-task calendar overrides, and individual resource PTO exceptions.
- **Work Triangle Solver & Timephased Data:** Enforces $\text{Work} = \text{Duration} \times \text{Units}$ across `Fixed Units`, `Fixed Duration`, and `Fixed Work`; distributes assignment work across calendar working days using 8 built-in `PjWorkContourType` decile curves plus inline per-day custom overrides (`pjContour`).
- **Resource Leveling & EVM:** Priority/slack-based `levelResources()` resolution, Cost Rate Tables (`A–E`), and Earned Value metrics (`BCWS`, `BCWP`, `ACWP`, `SV`, `CV`, `SPI`, `CPI`, `EAC`, `VAC`) across 11 selectable baselines (`Baseline 0..10`).
- **Advanced Task Features:** Task Splits (`splitParts`), Inactive What-If mode (`isActive`), Recurring Task Series generator, Formula & Graphical Traffic-Light custom columns (`[Cost] - [BaselineCost]`, etc.), 99-level Undo/Redo with Change Highlighting diffs, and OLE2 `.mpp` / MSPDI `.xml` / `.csv` / `.json` import & export.

### Storage & Server (`src/engine/store.mjs`, `src/engine/schema.sql`, `server.mjs`)
- Relational SQLite persistence (`MSP_PROJECTS`, `MSP_CALENDARS`, `MSP_TASKS`, `MSP_LINKS`, `MSP_RESOURCES`, `MSP_ASSIGNMENTS`, `MSP_SAVED_PROJECTS`).
- Path-traversal-hardened static file serving from `public/` and JSON REST API (`/api/project`, `/api/tasks`, `/api/assignments`, `/api/resources`, `/api/links`, `/api/baseline`, `/api/calendar`, `/api/level`, `/api/pert/apply`, `/api/undo`, `/api/redo`, `/api/columns`, `/api/export/*`).

### Workspace Views (`public/`)
- **Gantt Chart** (interactive bar drag/resize/link, Top Timeline Bar, bottom Task Form & Resource Histogram, inline spreadsheet editing with resizable columns/rows, collapse/expand WBS outline, move up/down, filter/group/sort)
- **Network Diagram & PERT (`O / M / P`) Sheet**
- **Team Planner** (resource swimlanes with drag-to-reassign)
- **Monthly Calendar View**
- **Task Usage & Resource Usage** (day-by-day hours/cost timephased matrices)
- **Task Board** (drag-and-drop Kanban synced with `% Complete`)
- **Resource Sheet** (inline rates & Cost Rate Tables `A–E`)
- **Cost & Earned Value Sheet**
- **Reports** (EVM S-Curve, Work Burndown, Resource Cost Breakdown SVG charts) & Print/PDF support
