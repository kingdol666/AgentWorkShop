# Harness console & Project detail

> **Workflow Workspace → Channel → Session.** The Workspace organizes Channels; the Channel defines the team and its authority; the Session is where you talk to agents, track tasks, and handle human approvals (HITL).

## Channel console

1. **Open a conversation.** In a Workflow Workspace, select a Channel, then pick a session in the sidebar or choose **New conversation**. Sending the first message or task creates and selects the new session.
2. **Choose message or task.** In message mode, no `@` sends to the session’s Leader; `@Agent` sends an immediate message to that session’s agent instance. Neither submits a task. A message mentioning only a recognized human member stays on the session timeline and does not start an agent turn. To submit a tracked task, switch to task mode or start the message with `/task`. The first line is the title, the rest is the description. Mention one agent to assign it, or omit the mention to use the Leader. Multiple agent mentions are rejected as ambiguous.
3. **Follow the selected session.** The timeline, lanes, task board, Town, live bar and drawers follow the session you selected. Each split pane has its own selection. The server checks access to session data for REST and WebSocket snapshots, replays and live events.
4. **Bring others into the same session.** Channel-visible sessions are discoverable by Channel members; they join before posting. For a private conversation, use **Invite** in the session header. A non-member who accepts is added to the existing Channel, which is mounted in their workspace. No duplicate Channel or session is created.

The sidebar first filters by the selected Channel, then groups sessions linked to the same registered working directory. Sessions without a registered directory are grouped by platform Project if they belong to one; the rest use the Channel’s default directory group. Select **Load more sessions** to append the next page. The list does not load all history automatically. A `?session=…` link still opens an accessible conversation that hasn’t loaded in the sidebar.

In the session composer, **Enter** sends a message and **Shift+Enter** adds a line. In task mode, use **Ctrl/⌘+Enter** or the submit button.

### How messages and activity render

- **Narrative text** is assembled per turn and message identity (`runId`/`messageId`). Deltas carry a zero-based `chunkIndex`: out-of-order chunks wait for the gap before appearing, duplicate indexes are consumed once, and a late final only updates its own message row instead of reopening a settled reply.
- **Tool activity** folds consecutive calls into one collapsible group whose header counts running/completed/failed calls. Each call can expand again for its argument preview, bounded result summary and checklist state. Groups and rows work from the keyboard.
- **Process notes** show only public phases explicitly emitted by the harness (for example “Thinking started”) and user-visible statuses; private model reasoning is never read or generated. Platform task progress, pause and resume remain on the task line.
- **Consistency**: conversation, timeline, agent lanes and database replay share the same projection. After a reload or service restart, saved session messages are the authoritative narrative and live drafts do not appear twice in history.

### Interrupt a reply, pause a task or handle an approval

- **Stop / Continue** applies to an agent turn. Stopping saves the partial reply in the timeline; continuing picks up from the original request rather than creating a task.
- **Pause / Resume** on the task line applies to a tracked task. Pausing releases the root task’s execution slot and cancels pending approvals for the paused work. Resuming invalidates old assignments and puts a root task at the back of the queue. A hard deadline pauses the task for human review instead of marking it failed; an authorized operator can mark it complete or terminate it with a note.
- **Handle a request** from its timeline card to open the unified HITL dialog. Closing the dialog without answering leaves the request pending. For a recipe package request, select a package before approving; approval alone does not prove a device write or readback.

### Recovery and diagnostics

The default 30-second reconciliation loop retries eligible stalled session tasks at most twice. Dead-lettered or exhausted tasks are paused for review rather than replayed. `GET /api/workshop/channels/:id/sessions/:sid/recovery` requires session read access and reports the last reconciliation summary and attempts for open tasks; the read does not trigger recovery or return a full event or approval history. The sibling `root-queue` endpoint reports the session’s root queue and whether another root blocks it.

`GET /api/health` is public and reports liveness plus basic Workshop readiness and DAQ indicators; HTTP 200 does not mean all components are healthy. `GET /api/metrics` requires a valid user session or user Bearer token and returns selected process and operational aggregates as plain text, not end-to-end traces or per-session metrics.

The [v0.26.0 release notes](./changelog.md) distinguish live desktop/Web checks on a simulated line from physical hardware-in-the-loop (HIL) and live harness approval, neither of which was verified in that round.

The screenshot below and the Project/entry-page notes that follow document the November 2026 redesign, not a current Workbench walkthrough.

![Historical Channel console — reading column, full-width agent blocks, right-aligned user bubbles and harness chips](/harness-ui/01-channel.png)

## Project detail

- **Left navigation**: overview / plan & work / deliverables / approvals / decisions & events;
- **Main column**: breadcrumb (project / section), reading width capped at 880px; no duplicate page title;
- **Right rail**: 312px project snapshot (ready / running / waiting / blocked, work-item completion, deliverable sign-off);
- **Leader chat**: user messages lose the avatar and become right bubbles; agents are full-width blocks; the composer drops from 3 lines to 2;
- **Channel bindings**: UUID wall replaced by "channel name + short id"; task-instance rows show the charter label;
- **Lifecycle**: continue / reconcile / archive pinned at the bottom of the left rail.

![Project detail — breadcrumb, Leader chat, channel bindings, project snapshot](/harness-ui/02-project.png)

## Entry pages

| Page | Change |
|---|---|
| `/projects` | Container 920 → 1080px; three-column create form (name / objective / engine) with a full-width description; card grid `minmax(318px, 1fr)`; hover lift; completed badge is green |
| `/workshop` | Container capped at 1240px and centered; 336px card grid; oversized add tile |

## Invariants

- Every `data-testid` is preserved (`project-tabs`, `project-leader-chat`, `tab-*`, …);
- Keyboard shortcuts, @-mention parsing, delivery ledger, HITL semantics and REST APIs are unchanged;
- The project state machine, observability polling and approval logic are unchanged;
- At 390px the sidebar collapses and the composer never overflows.

## Verification

- UI interaction suite **12/12** (real Chrome: channel load, four view switches, message survives reload, five
  Project tabs, testids present, no page errors);
- typecheck ✔, lint 0 error, unit **1253 pass / 0 fail / 2 skip**;
- Before/after screenshots and the design canvas live in
  [`docs/design/2026-11-08-harness-ui/`](https://github.com/kingdol666/AgentWorkShop/tree/main/docs/design/2026-11-08-harness-ui).

> Related: [Channel sessions & agent lifecycle](/en/guide/channels-sessions) · [Project mode](/en/guide/projects) · [Multi-harness agent teams](/en/guide/multi-harness)
