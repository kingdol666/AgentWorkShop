# Channel sessions & agent lifecycle

> A Channel is a team; a **Session** is a separate workshop floor.
> Multi-session lets the same base members (lead + workers) work in parallel without sharing a mailbox,
> execution lock or memory domain.

In the Workbench, follow **Workflow Workspace → Channel → Session**. The selected Channel’s sidebar groups sessions by registered working directory and appends another page only when you select **Load more sessions**. The Workspace is a navigation layer; it does not change the runtime model or permissions below. See the [Workbench guide](./harness-ui.md).

## Require named contributors

The session role controls access to permitted delegation tools. Channel administration still follows the base role. A prefab cannot override channel policies. Check the tools available through the native or MCP path and run a small handoff through acceptance before relying on a team.

An agent token identifies a member. During a formal task turn, an extra short-lived credential lets authorized members report progress and submit results, and lets the session lead delegate work. Stale turns cannot complete a task. This credential grants no equipment control, node grants or team administration rights.

DSH and Hermes receive a session-scoped stdio MCP server over ACP `session/new`. Use a client version that supports `mcpServers`. Keep credentials out of global configuration. Codex reads the current bridge path and environment on startup. Check actual tool discovery and delivery before relying on an installed client.

For a session goal, submit `mode: "goal"` and `modeConfig: { "requiredWorkerIds": ["member-a", "member-b"] }`. Use base IDs or IDs of workers in this session. The lead needs delegation, inspection and completion tools. Each worker needs `complete_task`. Omit the field for independent work.

1. The lead assigns formal subtasks under the same root. Every required worker must complete a subtask with a substantive deliverable. For pipelines with assigned workers, dispatch in stage order and include the stage name in each subtask title.
2. Once the branches finish, the session lead can resume the original goal from the mailbox, inspect the outputs and submit an acceptance report. Messages, progress updates and manual closure do not establish worker delivery.
3. The check covers attribution and presence. Verify correctness against the actual outputs. Manual closure of the root is recorded separately.

Use distinct `clientTaskId` values for distinct requests and reuse the same value for a retry. Configure `nativeTools` separately for read-only reviewers. A managed skill in a selected tool policy needs both a valid skill binding and permission to use `activate_skill`. Four consecutive identical tool errors with the same arguments in an AW Pi turn trigger `AWPI_REPEATED_TOOL_FAILURE` and stop automatic replay. Check previous writes before reassigning.

## Recover a team task and verify its files

Give the lead access to `dispatch_task`, `supersede_task` and `complete_task` in a test session. Allow both workers to submit results and all participants to use `send_message_to_agent`. Check the actual tool lists for native and MCP clients. Older allowlists that omit the replacement tool still permit initial assignments. If recovery is blocked, report it and check permissions.

### Submit a goal with a file manifest

Choose an active session with a dedicated working directory. Replace the channel, session and worker IDs with real values and submit the following body to `POST /api/workshop/channels/:id/sessions/:sid/tasks`.

```json
{
  "title": "Build an offline scorekeeper and test increment, undo and reset",
  "description": "The developer builds index.html. The reviewer tries the controls and records the results in checks.json. The lead checks both files and the results.",
  "mode": "goal",
  "modeConfig": {
    "requiredWorkerIds": ["developer-id", "reviewer-id"],
    "requireHandoffAck": true,
    "deliveryFiles": ["index.html", "checks.json"]
  }
}
```

`modeConfig.deliveryFiles` is optional. Use it on a session `goal` root that requires deliverables. It cannot be combined with `industrialHandover` or `no-deliverable`. List 1 to 24 unique paths relative to the working directory, each up to 240 characters. Files must be nonempty, regular and stable during reads. The limits are 1 MiB per file and 8 MiB total. Text must contain more than whitespace and JSON must parse.

### Recover from a failed assignment

1. Check `get_task_details`, previous writes and the activity log. Stop automatic retries on `AWPI_OUTPUT_LIMIT` or `AWPI_REPEATED_TOOL_FAILURE` and have an operator review completed actions.
2. If recovery is available, check the remaining budget. If no suitable follow-up exists, use `dispatch_task` once to assign the missing work to the same worker under the same root. An earlier delivery cannot cover a later failure.
3. As the lead, link the branches with `supersede_task(task_id=failed_id, replacement_task_id=revision_id)`. The failed task stays on record and the attempt still counts toward the budget. Wait for formal delivery and check the handoff replies before closing the root. Report a blocker if no suitable replacement exists and the budget is exhausted.

Team goal messages can trigger work only on a unique, valid assignment for the recipient. Messages for workers who have finished or have multiple candidate assignments are archived. Create a formal task if more work is needed. Ordinary session chat remains available separately.

### Acceptance checklist

1. In an isolated test directory, omit `checks.json` or supply invalid JSON. Verify that normal completion is blocked. Supply the real report, check formal delivery by both workers and confirm the lead replied to each handoff. Send a confirmation to a worker who has finished and check that it did not start a new turn.
2. After normal completion, inspect paths, byte counts and SHA-256 digests in the `file-delivery` artifact. As a user with session management access, request `GET /api/workshop/tasks/:id?channelId=...&verifyDelivery=1` while the session is still active. Replace `:id` with the root task ID and `...` with the channel ID.
3. Expect `deliveryCheck.matches` to be `true` initially. Keep a copy, edit `index.html` in the test directory and check again. Expect `matches` to be `false` and `changed` to include that path. Verification preserves the original completion record. Restore the file, open the scorekeeper and test increment, undo and reset separately. Matching files alone cannot establish functional correctness.

## Inspect a production line from Chat

1. Create a channel in integrated mode and select a line you can access. Leave it blank to link one later in channel settings.
2. Add members and configure their tools and product scope. Check units, sample times, data quality and the active batch. Linking a line grants no device write access by itself.
3. Workspaces open in Chat. Press 7 for Files & IDE or 2 to return to Chat. Shortcuts pause in text inputs. You can also open the workspace with `?view=ide` or `?view=chat`.
4. Expand tool activity to inspect results. Check the journal and independent readback before taking further action on an unconfirmed write. Avoid automatic retries.

### OpenPLC snapshots and recipe approval

Single-line demonstrations can keep `AW_HOST_BASE_URL`, which defaults to `http://127.0.0.1:5080`. For multiple lines, set `AW_LINE_HOST_BASE_URLS` before starting the service. Replace the example IDs and addresses with the actual line IDs and matching simulator services.

```powershell
$env:AW_LINE_HOST_BASE_URLS='{"ln-aaaa1111":"http://127.0.0.1:15080","ln-bbbb2222":"http://127.0.0.1:25080"}'
```

Once configured, each write checks `/api/snapshot` on the mapped service only. Missing entries, duplicate endpoints, redirects and a conflicting `lineId` block writes without falling back to the default address. Inspect the timestamp, link, operating state and trip status for each line. Align sampling times when comparing Modbus and OPC UA values.

`recipe_trial`, `recipe_apply` and proposals submitted for approval through `recipe_propose` read the current setpoint independently. Configure readback after rebinding a device. A change to a target or its setpoint during approval stops the batch before the first write. If an individual check fails during dispatch, inspect each result. Earlier writes are not automatically reversed. Rollback anchors record the observed setpoint, while tuning history retains the recipe baseline.

## The three-layer object model

| Layer | Role | Key fact |
|---|---|---|
| **Channel** | Collaboration unit | Members, tools, node bindings, task machine, HITL and schedules are scoped to the channel |
| **Session** | Isolated execution environment | Clones the base members into an independent agent group; serial within a session, parallel across sessions |
| **Agent** | Clonable object | Unique `agentId`; create / activate / disable / delete; memory is scoped by agentId |

A Session does not replace a Channel. The Channel remains the source of team identity and authority, with one `ChannelRuntime` per Channel. The session scopes execution context and the Workbench views. The server checks session access for REST reads and WebSocket snapshots, replays, and live frames.

## Message mode and task mode

| Action | Result |
|---|---|
| Send an ordinary message without `@` | Routes to the session's Leader clone without creating a task. |
| Use `@member` in message mode | Sends the message to that member's immediate inbox without creating a task. |
| Use task mode or `/task` | Creates a tracked task. A single explicit `@` selects the assignee; ambiguous multiple assignees are rejected. |

Stopping a turn preserves its partial output so you can continue. Pausing does not add a task lifecycle state. Resuming rotates the execution lease to invalidate stale deliveries and puts root tasks at the back of the queue. The reconciler runs every 30 seconds by default: it retries eligible stalled session tasks within a limit and does not replay dead-letter deliveries. The session recovery endpoint reports task and reconciliation status; it is not a complete history or approval snapshot.

### When a response reaches the output limit

Starting with the fix for truncated responses, the built-in AW Pi adapter reports `AWPI_OUTPUT_LIMIT` when the model stops with `length`. Check the working directory and the actual deliverables even if text has appeared in the chat. An empty file or an unchanged placeholder means the work is incomplete. Group chats in 0.39.11 may omit this notice.

Check the last successful action before continuing. For a long document, save one section at a time. For software, save a minimal working version before adding features. If the turn involved writes, approvals or a recipe change, check the activity log and read the device state independently. Truncation does not undo actions that have already run.

### Check delegation and bounded loops

Create a test channel with a `mock` lead and at least one `mock` worker. Open a session and submit `[mock:complex] Summarize two inspection results` in task mode. Expand the parent task to find a child task and its deliverable from a member of that session. A chat message does not start this test.

For a task with `mode=loop`, set `maxIterations` or `maxDurationMs` in `modeConfig`, or set both. The first iteration counts. With `maxIterations=2`, look for two completed root tasks and exclude any children with the same title. Each replay keeps its session and assignee and checks permissions again. Failure, cancellation or session closure stops replay. Restarting the service clears pending in-memory timers.

## Integrated Sessions and product scope

A `production_line_integrated` Channel differs from a generic collaboration Channel: it needs an explicit line binding before industrial context, line-scoped DAQ reads or governed recipe tools are available. Creating a Session never widens those grants.

An integrated Session should include the product it is allowed to study:

```json
{"productId":"pd-...","title":"Batch analysis A","memoryPolicy":"session"}
```

The server freezes and verifies the line/product/recipe/node/agent binding snapshot, including its revision and hash. A mutable Channel selector cannot move that Session to another product or recipe. A generic Session does not gain industrial authority merely because it has a `productId`.

Memory is layered: `session` is the current execution context, `shared` is Channel team memory, and validated `line`/`product` experience is exposed only through a trusted integrated scope. Automatic injection is a bounded clue layer; use `search_memory` for complete evidence. If a task must not persist even a conclusion to the Channel, explicitly forbid `save_memory`.

## Creating a session

```bash
# The channel must already have enabled lead/worker base members
curl -X POST http://localhost:3001/api/workshop/channels/<channelId>/sessions \
  -H "authorization: Bearer <token>" -H "content-type: application/json" \
  -d '{"title":"Batch attribution A"}'
```

Response:

```json
{
  "sessionId": "…",
  "title": "Batch attribution A",
  "members": [
    { "baseAgentId": "…", "cloneId": "…", "name": "AnalystLead·session·1", "role": "worker" }
  ]
}
```

Clone rules (`server/services/workshop/agents/session-clone.ts`):

- base members = enabled `lead` / `worker`, **excluding** `project_leader` and existing session clones;
- each clone gets its own `AgentRuntime`, mailbox, exec lock and engine process;
- clones are positioned as `worker` (the base lead keeps its channel coordinator identity);
- the base member's node bindings (DAQ read / DCW write / recipe / line-recipe) are copied to the clone;
  write authority is still bounded by the original grants;
- clone names carry a `·session·` marker for identification and duplicate protection.

## Isolation boundaries

| Resource | Within a session | Across sessions |
|---|---|---|
| Mailbox / execution lock | Per clone | Not shared |
| Engine process (omp / dsh / …) | Per clone | Not shared |
| Memory domain | Scoped by clone agentId | Isolated |
| Team memory (`__team__`) | Channel-scoped | Shared |
| Node bindings | Copied from base members | Independent |
| Tasks | Serial within the session | Parallel |

## Session lifecycle

```text
POST   /api/workshop/channels/:id/sessions          create (clone members)
GET    /api/workshop/channels/:id/sessions          list
GET    /api/workshop/channels/:id/sessions/:sid     detail
GET    /api/workshop/channels/:id/sessions/:sid/brief     brief
GET    /api/workshop/channels/:id/sessions/:sid/history   history
POST   /api/workshop/channels/:id/sessions/:sid/messages  send a message
POST   /api/workshop/channels/:id/sessions/:sid/close     close (idempotent)
```

**Close semantics**:

1. cancel the session's in-flight task tree;
2. `stopAgentRuntime` force-detaches the clones (bypasses the idle/pending gate to avoid zombie runtimes);
3. clone rows get `enabled=0`; later invoke is refused;
4. the session is marked `closed`; repeated close is idempotent;
5. **session A and the base members are untouched** and keep working.

## Agent lifecycle and object isolation

- Every agent gets a unique `agentId` at creation; IDs never collide across channels;
- channel A's member list does not contain channel B's members; A deleting B's member returns a non-2xx;
- Accepting an invitation joins the existing Channel and mounts it in the invitee's workspace; it does not clone the Channel or session;
- disabling a member makes invoke fail; deleting a member removes it from the list;
- closing channel A leaves channel B members `enabled=1`.

These are server-side object boundaries, not UI hiding: cross-channel reads and deletes are rejected at the API.

## Relationship to Channel templates

```text
Channel template ── instantiate ──▶ Channel (scene + tool profile + members)
                                        │
                                        └── create session ──▶ session A / B / …
```

- `POST /api/workshop/channel-templates/:id/instantiate` instantiates a full team with `scene`, `toolProfile`,
  `controlPolicy`, `bindLineId`, etc.;
- the template produces the **base channel**; each multi-session clones from its base members;
- template / channel / session are independent objects: closing a session deletes neither the template nor the channel.

## Task instances: one work item, one execution environment

When a Project dispatches a work item, the kernel creates a **dedicated task-instance channel + session** (`bindingType=task_instance`):

```
Work item A ──▶ instance channel A (clone of base lead) ──▶ session A ──▶ root task A
Work item B ──▶ instance channel B (clone of base lead) ──▶ session B ──▶ root task B
```

- the two instances differ in `channelId / sessionId / taskId`, and their histories never see each other;
- after the root completes and reconcile runs, the instance channel is disabled and the session archived; the base channel and other tasks are untouched;
- omp proof: artifacts for A and B contain only their own token (`PROJECT-W1-OK` / `PROJECT-W2-OK`), with no cross-task contamination;
- a single work item ran end-to-end on a real LLM (omp / `ustc/deepseek-flash`): dispatch → task instance → 619 s delivery → reconcile → L1 → L2 → completed (13/13).

## Live acceptance

| Check | Result |
|---|---|
| Channel template multi-session (two parallel sessions, real LLM, HITL write, closing B leaves A working) | **20/20** |
| Multi-harness + object isolation (mock / omp / dsh / codex / opencode) | **24/24** |
| Two-session real-reply isolation (omp / `ustc/deepseek-flash`; A=`ALPHA-…`, B=`BETA-…`, zero leakage) | ✔ |
| Task-instance isolation (distinct channel / session / task, no artifact bleed) | ✔ |
| Evidence | [`channel-multisession.json`](https://github.com/kingdol666/AgentWorkShop/blob/main/docs/audit/evidence/2026-11-08-multisession-opt/channel-multisession.json) · [`harness-isolation.json`](https://github.com/kingdol666/AgentWorkShop/blob/main/docs/audit/evidence/2026-11-08-full-acceptance/harness-isolation.json) · [`2026-11-09-full-acceptance`](https://github.com/kingdol666/AgentWorkShop/blob/main/docs/audit/evidence/2026-11-09-full-acceptance/REPORT.md) |

> Related: [Harness console](/en/guide/harness-ui) · [Project mode](/en/guide/projects) · [Multi-harness agent teams](/en/guide/multi-harness)

## Required handoff acknowledgements

For a session lead's goal, set `requiredWorkerIds: ["worker-id"]` and `requireHandoffAck: true` in `modeConfig`. Each named worker sends results via `send_message_to_agent` with `require_reply: true` before submitting the formal delivery. The lead replies using `in_reply_to` and verifies the work. The session, participants, child task and dispatch attempt must match. Extra workers remain optional. A matching reply proves communication only.
