# aw Industrial MCP Server (mcp/)

> Integration entry for external skills / MCP clients / engineer workbenches: exposes the
> platform's key REST methods as first-class MCP tools and **auto-discovers the port of the
> running local instance** — mount it and it just works, no manual port wiring.

See [docs/mcp.md](./mcp.md) for the full reference in Chinese.

- **Launch**: `aw mcp` (stdio) · `aw mcp --doctor` (diagnose) · `aw mcp --print-config`
- **Port discovery priority**: `AW_BASE_URL` → `AW_PORT` → `.runtime/aw.lock` lock files
  (explicit `AW_HOME` wins over implicit cwd/home discovery) → `PORT`/`NUXT_PORT` →
  `config.yml` `server.dev.port`/`server.prod.port` → defaults 3000/3001.
  Health gate: `GET /api/health` must return `data.status === 'ok'`.
- **Reconnection** Public status checks can rediscover an instance. Verify the address returned by
  `aw_status` and log in explicitly if the host or port changes. A 401 can trigger one login
  attempt on the original instance when credentials are available.
- **Task submission** Keep a unique `clientTaskId` per task. If the response is lost, check
  the original channel before retrying with the same ID and payload on the same instance.
  Check approval records, logs and independent readback before any further device action.
- **Auth**: `AW_TOKEN`, or `AW_EMAIL` + `AW_PASSWORD` (lazy login), or the `aw_login` tool.
- **Built-in plugin `mcp-adapter` (recommended for external agent harnesses)**: ships in
  `server/plugins-builtin/mcp-adapter/` and starts an in-process Streamable HTTP MCP server
  (default `http://127.0.0.1:3920/mcp`, managed from the Plugins page console). Authenticate with
  `Authorization: Bearer <plugin access_token or platform user token ut-...>` and enable the platform
  master switch `mcp.enabled` (`系统设置 → MCP 集成`). Supports per-session tool subset via URL
  `?groups=core,lines,nodes,sim,...`. Full guide: `docs/mcp-adapter.md`.
- **Shared tool surface (297 tools, `mcp/catalog/`)**: both the plugin Streamable HTTP server and
  stdio `mcp/aw-mcp-server.mjs` expose the exact same catalog: Agent/Prefab/Skill/prompt config, team &
  channel & member/LLM/personalization config, lines/DAQ/DCW/params/recipes/MES config & connectivity
  tests, simulator shadow hosting & digital twin tools (`aw_sim_*`, 16 tools, port window 4006–4056 excl
  4010 with nonce+pid attestation), composite provisioning/forge/verify (`aw_onboarding_provision`,
  `aw_channel_forge`, `aw_line_verify`), Project orchestration (`aw_project_*`), HITL/approvals/permissions,
  AML & ontology lifecycle, guarded plugin-dev writes & hot reload, plus legacy tools and `aw_request`
  (`/api/` prefix only, `/api/system/shutdown` blocked).
- **Agent bridge permissions** — An agent token identifies a member. During a formal task turn, an extra short-lived credential lets authorized members report progress and submit results, and lets the session lead delegate work. Stale turns cannot complete a task. This credential grants no equipment control, node grants or team administration rights. Without a turn credential the bridge filters and rejects `dispatch_task`, `report_progress` and `complete_task`. Plugin tools pass this layer only with explicit `riskClass: 'read'`; omitted, `write`, and `admin` are filtered and denied. Do not mislabel tools with side effects as read-only; role, channel and other governance checks still apply. The user-token industrial MCP path is distinct and remains subject to its own permissions and gates.
- **Delegation** — on a supported lead path, explicitly call `team_grant_nodes` first when needed, then `dispatch_task` without `grant_node_ids` or `grantNodeIds`; a non-null combined grant is rejected. These are not atomic: a failed dispatch does not roll back an earlier grant, which should be reviewed and revoked if appropriate. Grants default to `manual`; explicit `auto` requires `confirm: true`.
- **OMP boundary** — an aborted native work or supervision turn retires its process. Reliable per-turn provenance for late frames after normal completion on a reused process remains unresolved. These current-source details are not evidence of physical HIL or a security pass.
- **Follow-up tasks**. Use `aw_sessions_list` to find a writable active session in the same channel.
  Confirm that the context matches before passing its `sessionId` to `aw_task_create`. Omitting the ID
  requests a new session. If the channel reaches its session limit, check the existing task before retrying.
- **Task lookup**. Check `tools/list` for `taskId`, `limit` and `offset` in `aw_task_list`.
  When available, pass `channelId` and `taskId` to find one visible task. For a list, start with
  `{"channelId":"…","limit":20,"offset":0}` and pass back `nextOffset` until it is `null`.
  The limit is 1–100. A page can be shorter for large records. Pages are not snapshots.
  If tasks are added, removed or reordered, rescan and deduplicate by ID.
  Passing only `channelId` still returns an array. Entries with `_summary: true` contain status summaries.
  In 0.39.7 a long list may omit trailing tasks. Save the task ID and verify the status by ID in an
  authorized channel or project session before retrying. A missing entry does not establish failure.
- **Skills**: all nine skills in `skills/` (`aw-node-bind`, `aw-opt-channel`, `aw-plugin-dev`,
  `aw-line-onboarding`, `aw-protocol-onboarding`, `aw-plc-sim-twin`, `aw-doc-to-project`,
  `aw-system-acceptance`, `aw-live-acceptance-round`) are MCP-plugin-adapted and mirrored to
  `.agents/skills/` where applicable (`npm run test:skills` validates cross-references). Export to a
  standalone git repo with `node scripts/export-mcp-skills.mjs --dest <dir> --commit`.
- **Tests**: `npm run test:mcp` (legacy stdio unit) · `npm run test:mcp-adapter` (plugin transport,
  route-mapping & safety unit tests) · `npm run test:skills` · `npm run test:mcp-live` (isolated e2e).
