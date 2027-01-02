<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="./docs/design/readme-hero-dark.svg">
    <img src="./docs/design/readme-hero-light.svg" alt="AgentWorkShop — agent teams, sessions and industrial I/O" width="100%">
  </picture>
</p>

<h1 align="center">AgentWorkShop</h1>

<p align="center"><b>Run AI agent teams with traceable work — from a chat task to a governed production line.</b><br>
Self-hosted · session-scoped · evidence before conclusions · plant-side control keeps the final veto.</p>

<p align="center">
  <a href="https://github.com/kingdol666/AgentWorkShop/releases/latest"><img src="https://img.shields.io/github/v/release/kingdol666/AgentWorkShop?label=release&color=465c32" alt="Release"></a>
  <a href="./LICENSE"><img src="https://img.shields.io/badge/license-Apache--2.0-465c32" alt="License: Apache-2.0"></a>
  <img src="https://img.shields.io/badge/node-24.11%2B%20(24.x)%20%7C%2026%2B-465c32" alt="Node.js 24.11+ on 24.x, or 26.0.0+">
  <a href="https://github.com/kingdol666/AgentWorkShop/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/kingdol666/AgentWorkShop/ci.yml?branch=main&label=CI&color=465c32" alt="CI"></a>
  <a href="https://kingdol666.github.io/AgentWorkShop/en/"><img src="https://img.shields.io/badge/docs-English%20%C2%B7%20%E4%B8%AD%E6%96%87-465c32" alt="Documentation"></a>
</p>

<p align="center">
  <a href="#quick-start"><img src="https://img.shields.io/badge/Quick_start-CLI_and_desktop-465c32?style=for-the-badge" alt="Quick start"></a>
  <a href="https://kingdol666.github.io/AgentWorkShop/en/"><img src="https://img.shields.io/badge/Read_the_docs-kingdol666.github.io-465c32?style=for-the-badge" alt="Documentation site"></a>
  <a href="https://kingdol666.github.io/AgentWorkShop/en/demo.html"><img src="https://img.shields.io/badge/Watch-90_second_demo-465c32?style=for-the-badge" alt="Demo"></a>
</p>

<p align="center"><sub><b>English</b> · <a href="./README-zh.md">简体中文</a></sub></p>

<a name="quick-start"></a>

## Quick start

Current source version: **v0.39.18 (released 2027-01-03)**. [Download the installer and checksums](https://github.com/kingdol666/AgentWorkShop/releases/tag/v0.39.18).

**0.39.18**  aw-pi treats plain rate limits as retryable with longer default patience, strips credential identifiers from provider errors, reports context-window exhaustion separately with window-scaled compaction, and lets session lead representatives delegate node permissions within their session.

**0.39.15**  [Line control migration](./docs/site/en/guide/settling.md) covers separate batch closure and device stop approvals, field signal quality and fixed trial windows. Review existing start and stop workflows before upgrading.

**0.39.13**  Enable [team acknowledgements](./docs/site/en/guide/channels-sessions.md) per task. [Industrial handovers](./docs/site/en/guide/settling.md) separate trial history, current readings and settling checks.

**New in 0.39.11**  Device changes invalidate old receipts. Tasks stay open while control approvals or execution results are pending. Configure a [maximum sample gap](./docs/site/en/guide/settling.md) per signal. Closing a batch stops its acquisition. Confirm equipment shutdown separately. [Changelog](./docs/site/en/guide/changelog.md)

Production builds load agent and protocol modules during startup. Allow extra time for a cold start and wait until the workshop is ready before assigning work.

**The desktop app runs without Docker.** The Windows installer bundles Node.js and defaults to SQLite, an in-process queue and local files. Schedule a sampling interruption for upgrades, then check the active run, online count and latest sample times. Restore the original service if an external database goes offline. Switching stores does not migrate history. External models need their own provider. Python training requires its runtime and model files. [Choose a deployment mode](./docs/site/en/guide/getting-started.md)

1. **Install and start.** The CLI needs Node.js 24.x (24.11.0 or later) or 26.0.0+, with FTS5 in `node:sqlite`. Download the tarball and `SHA256SUMS.txt` from the same release, then verify the SHA-256. Replace `X.Y.Z` with the version in the downloaded filename.

   ```bash
   npm install -g ./agentworkshop-X.Y.Z.tgz
   aw start
   ```

2. **Open the Workbench.** Go to [http://localhost:3001](http://localhost:3001). The first account on a fresh instance becomes an administrator. Data defaults to `~/.AgentWorkShop`; set `AW_HOME` to a fresh directory before starting for an isolated trial.
3. **Send a first message.** In a Workflow Workspace, create a generic Channel, set the Leader’s engine to `mock`, then open **New conversation** and send a message. No model credentials, Docker, or devices are needed. A plain message goes to the session Leader; use task mode or `/task` for tracked work.

**Windows desktop:** If an x64 installer is listed on the release page, download it there and verify its checksum before running it. It bundles the runtime. npm and GitHub may offer different versions; see the [installation and update guide](https://kingdol666.github.io/AgentWorkShop/en/guide/getting-started.html). On macOS/Linux, use the npm package (`aw start` / `aw desktop`); platform desktop installers must be built and verified on that platform.

<details>
<summary><b>Run from source and try an isolated simulated line</b></summary>

Install the pnpm version declared in [`package.json`](./package.json), then:

```bash
git clone --depth 1 https://github.com/kingdol666/AgentWorkShop.git
cd AgentWorkShop
pnpm install
pnpm dev
```

The dev server listens at [http://localhost:3000](http://localhost:3000) by default. See the [installation guide](https://kingdol666.github.io/AgentWorkShop/en/guide/getting-started.html) for production settings and [desktop notes](./docs/desktop.md#更新通道) for the desktop update channel.

The [simulated-line walkthrough](https://kingdol666.github.io/AgentWorkShop/en/guide/first-session.html) describes an isolated setup with a fresh `AW_HOME`, separate platform and simulator ports, and a `simulated=true` line. It is documentation only while onboarding supply is limited. The [five-protocol PLC simulator](./plc-node-simulator/) ships in source checkouts, not the npm tarball, and is [licensed separately](#license).

</details>

## Workflow Workbench

**Workflow Workspace → Channel → Session.** A Workspace organizes Channels, a Channel defines the team and its authority, and a Session isolates execution and private memory. Within the selected Channel, sessions tied to the same registered working directory appear together. Sessions without a registered directory or Project use the Channel’s default directory group. Select **Load more sessions** to append the next page. See the [Workbench guide](https://kingdol666.github.io/AgentWorkShop/en/guide/harness-ui.html).

The desktop Workbench opens in an IDE workspace view by default: the explorer auto-expands the current session directory or registered project folder (switch projects or register another folder), the middle multi-tab editor provides file search, breadcrumbs, save and revision conflict protection, and the right Agent chat dock injects the open file’s workspace-relative path and selected line range into the session prompt. Beyond text and code, the IDE opens and edits real documents: DOCX and PPTX with native OOXML editing, PDF page editing (rotate, add/delete/reorder pages), XLSX workbook cells and formulas, plus PNG/JPEG/GIF/WebP/BMP previews; each format saves back with revision conflict protection. Tool calls summarize read/run/edited items and open line-numbered file content or diffs on click.

<p align="center">
  <img src="./docs/site/public/workbench/workbench-0382.webp" alt="The AgentWorkShop desktop workbench (v0.38.2): channel and session rail, IDE file tree with an agent-built game open in the editor, and the Agent dock with task lines and the lead's acceptance note" width="92%">
</p>
<p align="center"><sub>Live capture from the v0.38.2 desktop app in a non-line workspace: the agent team built <code>game2/index.html</code> (a single-file canvas game) in the session's working directory, and the lead verified the files and recorded the acceptance in the shared channel memory. <a href="./evidence/2026-12-28-r68-persistence-acceptance/REPORT.md">Evidence</a></sub></p>

## Contents

[What is AgentWorkShop](#what-is-agentworkshop) · [Architecture](#architecture) · [Capabilities](#capabilities) · [Quick start](#quick-start) · [The agent team model](#the-agent-team-model) · [Verification](#verification) · [Repository layout](#repository-layout) · [Documentation](#documentation) · [Contributing](#contributing) · [License](#license)

## What is AgentWorkShop?

AgentWorkShop is a **configuration-driven supervisory layer for AI agent teams**, adjacent to SCADA and built for second-level soft real-time work. In one runtime, agent teams query telemetry, analyze evidence and propose changes; the plant-side controller retains final authority. Human-in-the-loop (HITL) approval depends on the effective line, Channel and binding policy. The governed path is:

```text
read → analyze → propose → approve when required → dispatch → verify readback and audit
```

A **Channel** defines team membership and authority. **Sessions** isolate execution and private memory inside that team. **Project mode** coordinates Channels around a plan, a work breakdown with dependencies, L1 technical review, L2 owner acceptance and evidence-backed deliverables.

It is not a prompt wrapper. The Workbench is where the team works: sessions with isolated mailboxes and memory, tracked tasks, live events, approvals, deliverables and a full audit surface. The same runtime can drive a generic engineering conversation and a governed industrial line without changing the control plane.

## Architecture

<p align="center"><img src="./docs/design/readme-architecture-en.svg" alt="Workbench connects to the Channel runtime; Projects coordinate Channels; sessions use harnesses, scoped memory and optional line I/O" width="600"></p>

The Nuxt/Vue Workbench connects to the agent and project runtimes through Nitro. REST, WebSocket (AEP), MCP and A2A share the platform contracts; the DAQ and DCW gateways handle field I/O, with SQLite or Timescale for telemetry.

<a name="the-agent-team-model"></a>

### The agent team model

| Layer | What it is | What it gives you |
|---|---|---|
| **Channel** | The collaboration unit: lead + workers, harness/provider/model, tools, node bindings, task machine, HITL | A team with a stable identity and authority surface |
| **Session** | An isolated execution environment cloned from the Channel's base members | Parallel work with separate mailboxes, execution locks and private memory |
| **Agent** | A clonable object with a unique `agentId`, its own lifecycle and memory scope | Create / activate / disable / delete without touching other Channels |
| **Project** | A delivery contract: office Channel + Leader + member Channels + plan + deliverables | WBS, technical review, owner acceptance, auditable completion |
| **Attempt** | One execution of a work item against a Channel task | Retries, rework and supersession without losing history |
| **Deliverable** | The accepted result of one or more attempts | Completion is defined by evidence, not by a chat message |

A Project Leader cannot widen a Channel's write authority. Closing a Session leaves the base team and other sessions running. Private session memory stays separate from shared Channel team memory.

### The agent × machine bridge

```text
agent ──binding──▶ node (DAQ read / governed write)
  │                    │
  │  my_industrial_nodes  ◀── semantic card: meaning · unit · safe range · recipe window
  │  daq_query             ◀── scalar history, statistics + semantics
  │  daq_frames            ◀── vector/image frames
  │  daq_wait_stable       ◀── post-write stable-window wait (two windows after the write)
  │  custom_api_query      ──▶ external REST via a Postman-style contract (fixed vs agent params)
  │  recipe_propose        ──▶ structured candidate + proposal approval card
  │  recipe_trial/apply    ──▶ effective policy gates (including optional dispatch approval)
  │  line_start/stop       ──▶ HITL approval
  │                           ──▶ device write → readback → ACK + write journal
  ◀── result text with numeric values the agent can cite
```

<details>
<summary><b>Runtime details: configuration · auth · permissions · execution modes · task state machine</b></summary>

**One runtime, one source of truth:** `config.yml` (defaults) < `runtime-settings.json` (runtime overrides) < environment variables / CLI flags. Every key is declared once in `shared/config/schema.json`; the settings UI and CLI consume the same descriptors.

**Auth:** email + password issues a bearer token (multiple tokens, individually revocable); `POST /api/users/register` then `Authorization: Bearer <token>` on `/api/workshop/**`.

**Line permissions:** none (default — backend returns no data) / view-only / operate (read + write) per user per line, plus a `manager` tier (the line's creator is its owner and manager; managers edit, delete and grant on their own line) and an unconstrained super administrator. Agent write authority tracks: `dcw` point bindings (write scope + dispatch narrowing), `recipe` (single-recipe operations), `line-recipe` (all recipes on a line). Direct writes are refused; all writes retain range, recipe, step, run and ACK gates. `manual` waits for HITL according to policy; `auto` does not bypass interlocks or audit.

**Execution modes:** `goal` (lead decomposes → judges → re-dispatches until satisfied) · `loop` (fixed-interval replay) · `pipeline` (ordered stages).

**Task state machine:** `SUBMITTED → ASSIGNED → WORKING → WAITING → COMPLETED` (any state may go `CANCELED / FAILED`; a FAILED task can be reassigned with a fresh execution budget).

**Four entry points:** WebSocket (AEP v1, sequence resume) · MCP (in-process server) · A2A (JSON-RPC 2.0 + AgentCard) · REST (full management surface).

</details>

<a name="capabilities"></a>

## Capabilities

| Area | In one sentence | Deep dive |
|---|---|---|
| **Agent team runtime** | Lead orchestration + worker delivery; 7-state task machine, FIFO root queue, lease fencing, process memory (FTS5 + vectors), sessions and scheduled jobs | [Execution engines](https://kingdol666.github.io/AgentWorkShop/en/guide/multi-harness.html) |
| **Channel sessions** | Template → Channel → Session; clone base members with their own runtime, mailbox, execution lock and memory; close one and the others keep working | [Channel sessions](https://kingdol666.github.io/AgentWorkShop/en/guide/channels-sessions.html) |
| **Project delivery** | Blueprint → plan approval → dependency-aware WBS → technical L1 → owner L2 → deliverables; observe / supervised / auto; a project center for entry, progress and the execution board | [Project mode](https://kingdol666.github.io/AgentWorkShop/en/guide/projects.html) |
| **RSI experience evolution** | Capture task/review evidence → fail-closed promotion gate → line-scoped sharing → paired-eval Harness Profile (`pin → shadow → active`) → readback-verified L1 gate and rollback | [RSI guide](https://kingdol666.github.io/AgentWorkShop/en/guide/rsi.html) |
| **Memory lifecycle** | Store / curate / inject with layered budgets (L0 brief → L0.4 blocks → L0.5 handbook + graph → L2 shared → L1 primer), 45 s post-task handbook, curation and graph sweeps, injection trace and effect attribution | [Memory lifecycle](https://kingdol666.github.io/AgentWorkShop/en/guide/memory-lifecycle.html) |
| **Industrial stack** | Five field protocols (Modbus TCP/RTU · OPC UA · MQTT · HTTP) + serial plugin + MES REST (mirror and live); DAQ cadences, four-layer write limits and per-parameter acknowledgements | [Protocol guide](https://kingdol666.github.io/AgentWorkShop/en/guide/daq-protocols.html) |
| **Custom API integration** | Postman-style interface: fixed params (auth headers, tenant) set by admins and hidden from agents vs. agent params with type/required/enum/description; POST/GET with JSON/form/multipart; `custom_api_query` (list / describe / stats / rows / raw / export) over strict public egress; connectivity test with a request/response viewer | [Custom API guide](https://kingdol666.github.io/AgentWorkShop/en/guide/custom-api.html) |
| **Persistence & storage** | Every artifact lands in the data directory and survives restarts: channels/sessions/messages/memories/audit in SQLite, telemetry in the time-series store with cumulative sample statistics restored from the store, recipes/runs/write journal/HITL history as JSON + SQLite; configurable `storage.dataDir`, day-chunked gzip archiving before the retention sweep, cache/export cleanup and automatic backups | [Storage guide](https://kingdol666.github.io/AgentWorkShop/en/guide/storage.html) |
| **Agent × device binding** | Three-track node authority (dcw point scoping / recipe / line-recipe), semantic cards injected into prompts, direct writes refused; HITL when the effective policy requires approval | [HITL](https://kingdol666.github.io/AgentWorkShop/en/guide/hitl.html) · [Line integration](https://kingdol666.github.io/AgentWorkShop/en/guide/line-integration.html) |
| **Model loop** | AML auto-ML (physics priors + residual ensemble + conformal UQ) → promotion gates → policy-governed adoption → model-driven trials | [AML manual](./docs/aml.md) |
| **Optimizer** | Process model → OSQP solve → `recipe_trial` → promote only on improvement → unified rollback (PLC batch restore) | [Recipe versions](https://kingdol666.github.io/AgentWorkShop/en/guide/recipe-versions.html) |
| **Governance & observability** | Line-scoped tri-state permissions, structured audit and error ledger, `/operations` timeline and system monitor | [Line permissions](https://kingdol666.github.io/AgentWorkShop/en/guide/line-permissions.html) |
| **Plugin ecosystem** | Hot-reloadable plugins: custom drivers / processors / node templates / agent tools / HTTP routes / browser panels / Twin Providers, `aw plugin` CLI + MCP `list_changed` | [Plugins](./docs/plugins.en.md) · [SDK](./docs/sdk.en.md) |

<a name="watch-the-90-second-film"></a>

## See it working

The November 2026 film follows a real v0.20.1 desktop task on a simulated line: DAQ history, two statistical calculations and a reviewable deliverable. It has Chinese captions, no voice-over, and is an archival demo — not a walkthrough of the current UI or physical HIL evidence.

[Watch with the scene index](https://kingdol666.github.io/AgentWorkShop/en/demo.html) · [Direct MP4](https://kingdol666.github.io/AgentWorkShop/demo/agentworkshop-0.20.1-promo.mp4)

<a name="current-source"></a>
<a name="current-source-v0243-released"></a>
<a name="whats-new-in-0242"></a>
<a name="verification"></a>

## Verification

Acceptance follows the **aw-system-acceptance six-layer flow**: T0 static gates → T1 unit and contract → T2 live core loops → T3 regression → T4 plugin/tool surface → T5 release-artifact smoke.

- **Built-in MCP adapter plugin and MCP-native skills (#459, 2026-12-29).** New built-in `mcp-adapter` plugin self-starts a Streamable HTTP MCP server (default `http://127.0.0.1:3920/mcp`) with Bearer access-token or platform user-token passthrough auth, `mcp.enabled` master switch and hot-reload session handoff; shares a 297-tool `mcp/catalog` with stdio `aw mcp` covering Agent/Prefab/Skill/prompt config, lines/DAQ/DCW/recipe/MES config, managed shadow simulators and twins, Project/HITL governance and guarded plugin-dev hot reload. All 9 built-in skills are MCP-first and mirrored to standalone repo [aw-mcp-skills](https://github.com/kingdol666/aw-mcp-skills). Isolated live E2E 70/70 and external Claude Code harness 14/14 passed (simulator evidence, not physical HIL). [Report](evidence/2026-12-29-mcp-adapter/REPORT.md) · [Guide](docs/mcp-adapter.md)
- **R72 / v0.39.1 real-scenario closed-loop acceptance (2026-12-29).** On an installed 0.39.0 desktop (isolated home) with real OpenPLC Runtime v4.4.1, PlantSim SIL and `ustc/qwen-flash`: created PLC DAQ/DCW nodes on real registers, started recipe v1 with 3/3 independent readback, ran two governed real-model trials (cold-start history → Z3 216→218 keep; history+shared-memory learning with non-empty `historyRefs` → 218→219 honestly uncertain), then operator-adjudicated `recipe_update` v2 (Z3=218) and `recipe_apply` 3/3 readback; tuning records, lookup receipts and 7 semantic memories were retrievable during and after execution, and HITL approvals were performed through desktop Computer Use. SIL/software-controller evidence only, not physical HIL or production admission. [Report](evidence/2026-12-29-r72-full-scenario/REPORT.md) · [HTML visualization](evidence/2026-12-29-r72-full-scenario/REPORT.html)
- **v0.39.0 release acceptance (2026-12-29).** R70 adds operating-condition tuning records with independent readbacks, outcomes, operator notes and the scoped read-only `tuning_history_query`; RSI v3 adds bilingual prompts and draft-only prefab templates; reliability fixes add fresh-read drift detection with operator-confirmed recovery, archive/index/counter persistence, signed cursors, session task/mail isolation, and line-start/recovery batch gating. The unified industrial workbench refreshes navigation, light/dark themes, responsive layout, streaming session recovery, approval review and write receipt provenance. Isolated OpenPLC Runtime v4.4.1 + PlantSim SIL verification on the merged candidate covered L1 16/16, E3 benchmarks, L2 definition-only/direct/full-batch readback, L5 crash points and restart, L6 authorization, L7 real drift/recovery 14/14, and L8 zh/en 390/1440 UI plus prefab lifecycle; real-model L4 produced a non-empty-`historyRefs` approved trial on the preceding build (`th-f1d141e0`), while the final-candidate retry hit an upstream 404 and the Mimosa scan remains incomplete. SIL/software-controller evidence only, not physical HIL or production admission. [Final acceptance report](evidence/2026-12-29-r70-final-acceptance/REPORT.md) · [Tuning history guide](docs/site/en/guide/tuning-history.md) · [Isolated SIL report](evidence/2026-12-28-r70-acceptance/REPORT.md) · [Windows candidate report](evidence/2026-12-28-r70-desktop-acceptance/REPORT.md)
- **v0.38.3 release fix (2026-12-28).** Storage retention now archives before it deletes: under default settings the 30-minute retention sweep removed expired samples ahead of the 6-hour archive job, so nothing was ever archived. Complete UTC days are now archived as gzip JSONL first (paged with event-loop yields, .late blocks for late rows, source kept when archiving fails), and the manifest no longer keys on day start only (which left the remainder of a day unarchived); the storage data path written from Settings (storage.dataDir) takes effect; persistedStats uses an in-process cache plus write deltas instead of a full COUNT every 30 s (PR #430). The stored-sample total now increments by the rows actually inserted in the time-series DB, so redelivered duplicate samples no longer inflate it (PR #431); the dashboard samples gauge shows "+N this run" beside the persisted total; new zh/en guides for custom API integration and data persistence plus the v0.38.2 acceptance report (PR #432). 11 regression tests added (0/11 on the old code).
- **v0.38.2 release fix (2026-12-28).** DAQ sample statistics persistence: the dashboard cumulative-samples KPI and DAQ control-card stored counter read the in-memory counter (reset at every start), so the displayed count changed after each restart; they now read the real persisted rows from the time-series DB (restored across restarts, incremented on writes, 30s TTL refresh). The per-run stored count is kept as samplesStoredSession for the this-run pipeline funnel (PR #428).
- **v0.38.1 release fix (2026-12-28).** Fixes a zombie task found live on desktop 0.38.0: a resumed task whose root budget had already expired could never start and stayed WORKING at 0%; it now settles as FAILED with the reason recorded and can be re-dispatched after extending the budget. Regression tests added (PR #426).
- **v0.38.0 release acceptance (2026-12-27).** Custom API becomes a Postman-style standardized interface: fixed params (auth headers/tenant etc., attached by the platform, hidden from agents and not overridable) separated from agent params; POST/GET with JSON/form/multipart bodies; describe contract; connectivity request/response viewer and Data Management param table (PR #423). Fixes live-found aw-pi lead task-turn dispatch_task rejection and search_memory long-body truncation (PR #424).
- **v0.37.1 release fix (2026-12-27).** Fixes a defect found during 0.37.0 live UI verification: RuntimePane did not explicitly import `PromptEditorPanel`/`StorageMaintenancePanel` (Nuxt auto-registered them as `Settings*`), so the "Mode prompt management" and "Data storage & archive/cleanup" panels did not render; explicit imports added with `tests/r66-settings-panels.test.ts` (PR #422).
- **v0.37.0 release acceptance (2026-12-27).** Adds custom API data sources (configurable params/output fields/description, strict public egress, kind=api bindings auto-inject custom_api_query with stats/raw/export and sha256 manifest), configurable storage data path with gzip JSONL archive/cache cleanup, line+channel observe zero-write mode with editable mode-auto/manual/observe.md prompts, and line-user manager tier with super admin full access (PR #419/#420).
- **v0.36.5 release acceptance (2026-12-27).** Fixes the post-write guard gap in `daq_wait_stable` exposed during R64 live acceptance: callers must provide `since` (write completion time) or `min_wait_seconds>0`; `since` forces two full post-write windows before comparison, preventing an immediate post-dispatch call from comparing pre-write windows and returning 0s/stable; zh/en tool schemas and the industrial loop prompt updated (PR #417).
- **v0.36.4 release acceptance (2026-12-27).** Fixes the five defect classes confirmed in the R63 evaluation: task deliverable evidence and implicit completion (`output` and other framework artifacts no longer count as deliverables; tool-capable harnesses no longer implicitly complete from intermediate status text; workers cannot close queued tasks outside an assign turn), task-control mailbox priority, platform `daq_wait_stable` adaptive waiting, `dcw_judge` statistical target-metric assessment feeding parameter experience/improvement proposals, and AML built-in trainer `standardize` support. Five new R64 regression suites added; release gates follow the release commit's CI and local acceptance records.
- **v0.36.3 release acceptance (2026-12-26).** Fixes the R57 DAQ query P1 performance defect: `daq_query` ran a full-table `GROUP BY` on every call against the 4.76M-row / 1.66 GB SQLite time-series store (~18.5s), blocking the event loop, losing health probes and triggering backend restarts. `TsdbPort.latest(nodeIds?)` now reads each target node through the `(node_id, ts_ms DESC) LIMIT 1` index in the SQLite/Timescale adapters, and `daq_query` passes its target nodes (measured 11–19ms single, 39ms for 6 concurrent, 6ms health), with a regression test and the no-arg compatibility path retained. R57 live verification covers the OpenPLC performance twin, two qwen-flash multi-agent closed-loop optimization rounds, HITL approvals, recipe v2 persistence and 14/14 parameter readback. Release gates (typecheck, ESLint/RSI redline, full unit suite, unit-mjs, i18n, CSS vars, docs sync, README lint, VitePress build, production build and boot smoke) follow the release commit's CI and local acceptance records.

**Controller-in-the-loop acceptance (v0.38.0–v0.38.2, 2026-12-27/28).** On the same live home after a silent desktop upgrade to 0.38.2: persistence audit 11/11 (8/11 before the fix; samples, DAQ nodes, agent-node bindings, channel/message/memory/audit DB, recipe + dispatch runs, HITL history, log append and run-window recovery checked item by item); a forced restart mid-acquisition kept the cumulative stored count 457,509 → 463,248, equal to the time-series row count (drift 0), with the oldest sample intact; custom API suite 10/10 (real httpbin.org echo: fixed params assembled, fixed-param override rejected, describe/list leak no fixed values); a non-line workspace game-dev task COMPLETED (lead + frontend engineer, 7.4 KB single-file Canvas game); the lead declined to start a D1 trial after candidate evaluation and the quality expert independently agreed; an operator-authorized single-parameter physical trial (Z4 191→189) ran the full dispatch → recipe_trial (HITL approved, ACK 1/1, readback verified) → daq_wait_stable → dcw_judge keep → recipe v4 chain, with TS_MD measured 232.31 against 232.27 predicted; desktop UI 9/9. Report: [evidence/2026-12-28-r68-persistence-acceptance/REPORT.md](./evidence/2026-12-28-r68-persistence-acceptance/REPORT.md).

**Controller-in-the-loop acceptance (v0.36.1–v0.36.3, 2026-12-24/26).** Against a real OpenPLC Runtime v4.4.1 (IEC 61131-3 program at 50 ms scan, Modbus TCP + OPC UA) and SIL process model in isolated homes: connectivity 52/52, provisioning 110/110, channel forging 33/33, V1–V6 70/0; a manually created channel/workers with a bound AgentPrefab, prompts, tool allow-list and 12 write nodes; runtime metadata hot switch effective on the next turn; manual (2 HITL cards), line-manual master gate (3 cards) and binding+line auto (0 cards) governed optimization loops with per-parameter readback; a 28.8 KB frontend page produced in a non-line workspace. EDA, AML dataset build, analysis reports, recipe versions and DAQ export ran to their real platform gates (a single-batch short AML dataset was honestly rejected by the G1/G4 quality gates after training).

**Limits.** Real controller-in-the-loop + SIL process model, not physical HIL; no claim of unattended physical PLC writes or replacement of hardwired safety interlocks; no complete Mimosa scan conclusion, so no security pass is claimed.

<details>
<summary><b>Historical acceptance evidence</b></summary>

**2026-11-08 to 2026-11-12 historical acceptance evidence (each report identifies its build/commit):** [audit archive](./docs/audit/evidence/). Earlier rounds remain reproducible from the same archive, including the real-device integration matrix, security hardening, adversarial error handling and the frozen-baseline reproduction.

</details>

## Repository layout

```text
app/         Nuxt/Vue Workbench
server/      API and services: agents, DAQ, DCW, AML, projects, sessions, plugins
shared/      Cross-boundary contracts: config schema, protocol catalogs
scripts/     Acceptance, onboarding and tooling
bench/       Industrial benchmark pipeline
docs/        Guides, design notes and acceptance evidence
evidence/    Dated acceptance reports and captures
desktop/     Electron shell and installer build
```

## Documentation

| Start | Build | Operate |
|---|---|---|
| [Getting started](https://kingdol666.github.io/AgentWorkShop/en/guide/getting-started.html) · [First session](https://kingdol666.github.io/AgentWorkShop/en/guide/first-session.html) | [Plugin API](./docs/plugins.en.md) · [SDK](./docs/sdk.en.md) · [CLI](./docs/cli.en.md) | [Configuration](https://kingdol666.github.io/AgentWorkShop/en/guide/configuration.html) · [HITL](https://kingdol666.github.io/AgentWorkShop/en/guide/hitl.html) · [Permissions](https://kingdol666.github.io/AgentWorkShop/en/guide/line-permissions.html) · [Storage & persistence](https://kingdol666.github.io/AgentWorkShop/en/guide/storage.html) |
| [Harness UI](https://kingdol666.github.io/AgentWorkShop/en/guide/harness-ui.html) · [Channel sessions](https://kingdol666.github.io/AgentWorkShop/en/guide/channels-sessions.html) · [Project mode](https://kingdol666.github.io/AgentWorkShop/en/guide/projects.html) | [DAQ protocols](https://kingdol666.github.io/AgentWorkShop/en/guide/daq-protocols.html) · [DCW read/write](https://kingdol666.github.io/AgentWorkShop/en/guide/dcw-read-write.html) · [Connection protocol](https://kingdol666.github.io/AgentWorkShop/en/guide/connection-protocol.html) · [Recipes](https://kingdol666.github.io/AgentWorkShop/en/guide/recipe-versions.html) · [Custom API](https://kingdol666.github.io/AgentWorkShop/en/guide/custom-api.html) | [Storage & persistence](https://kingdol666.github.io/AgentWorkShop/en/guide/storage.html) · [AML](./docs/aml.md) · [Ontology](https://kingdol666.github.io/AgentWorkShop/en/guide/ontology.html) · [AgentPrefabs / Skills / MCP](https://kingdol666.github.io/AgentWorkShop/en/guide/agent-prefabs.html) |

The full bilingual site lives at **[kingdol666.github.io/AgentWorkShop](https://kingdol666.github.io/AgentWorkShop/en/)**. Release notes: [changelog](./changelog.md).

## Contributing

[Issues](https://github.com/kingdol666/AgentWorkShop/issues) and [pull requests](https://github.com/kingdol666/AgentWorkShop/pulls) are welcome. Before a PR: read the contract you are changing ([plugins](./docs/plugins.en.md) / [SDK](./docs/sdk.en.md) / [CLI](./docs/cli.en.md)); run the gates locally (`pnpm typecheck && pnpm lint`, plus a real E2E for behavior changes); use conventional commits; and run `aw doctor` before filing a bug.

## Security

Please **do not** open public issues for vulnerabilities — report privately via [GitHub Security Advisories](https://github.com/kingdol666/AgentWorkShop/security/advisories/new). Before pointing AgentWorkShop at real devices, review the interlocks, safe ranges and HITL settings in `config.yml`; the default posture is advisory, and plant-side logic always holds the final veto.

## License

[Apache 2.0](./LICENSE) (permissive; commercial and production use allowed).

**Bundled simulator exception:** `plc-node-simulator/` is licensed separately under the PolyForm Noncommercial License 1.0.0 (see [`plc-node-simulator/LICENSE`](./plc-node-simulator/LICENSE)); it is not covered by Apache-2.0, its required notice must be preserved, and commercial use requires a license from its copyright holder.

<p align="center"><sub>English · <a href="./README-zh.md">简体中文</a> · <a href="https://kingdol666.github.io/AgentWorkShop/en/">Documentation</a> · <a href="https://github.com/kingdol666/AgentWorkShop/releases">Releases</a></sub></p>

