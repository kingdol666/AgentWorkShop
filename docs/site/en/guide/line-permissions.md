# Line-level permissions (user × line, three states)

AgentWorkShop enforces **line-level** access control on industrial data (DAQ acquisition /
DCW write control). Every user is in one of three states per line:

| State | DAQ nodes | DCW (write) nodes | Visibility |
|---|---|---|---|
| **None** (default for regular users) | hidden | hidden | the backend never returns the line's data — invisible in line operations, the DAQ center and the digital twin |
| **Read-only** | read | ✕ | line visible, live values readable; no write control, no parameter dispatch, no device binding |
| **Operate** | read | read + write | full capability: setpoint dispatch, parameter dispatch, device binding |

Only `admin` is unconstrained by grants (full access to everything). `editor` is bound by
line grants exactly like a regular user: ungranted lines are invisible to it and write
control needs 'Operate'.

Creating lines, DAQ nodes or DCW nodes is `admin`-only (other roles get 403
`FORBIDDEN_ROLE`), and so is changing how a node is connected or bounded: `driver` and
`driverConfig` on DAQ nodes; `driver`, `driverConfig`, `transform`, `min`, `max`,
`decimals`, `stepLimit`, `writeLockSeconds` and `lineId` on DCW nodes. A regular user
granted 'Operate' can dispatch and operate, but cannot change the connection topology.

## Managers and owners (since v0.37.0)

Above 'Read-only' / 'Operate' there is a **manager** grant tier. The user who creates a line becomes its owner and holds manager on it; the super administrator (`admin`) is not constrained by line grants.

| Tier | DAQ nodes | DCW nodes | Line management (edit / delete / grants) |
|---|---|---|---|
| None | hidden | hidden | ✕ |
| Read-only | read | ✕ | ✕ |
| Operate | read | read + write | ✕ |
| manager | read | read + write | Own line: edit / delete / view and assign grants (cannot grant manager, cannot change own grants) |
| Super administrator | all lines | all lines | all lines, unconstrained by grants |

The effective access mode is still none / readonly / operate (manager counts as operate). Line-grant endpoints: `GET` / `PUT /api/workshop/dcw/lines/:id/permissions`; a manager who is not a super administrator can only assign 'Read-only' / 'Operate', and overreach returns 403 (`ADMIN_REQUIRED` / `LINE_SELF_GRANT_DENIED`).

## Management entry

After an administrator signs in, the sidebar shows **Permissions** (`/permissions`,
admin-only):

1. user table: all registered users (role / status / channel count / granted-line summary),
   searchable;
2. "Manage grants" opens the user detail view:
   - basic information (email / role / status / registered at);
   - all channels created by that user;
   - the **line grant matrix**: one row per line, a three-state radio (none / read-only /
     operate), saved in batch.

## Enforcement points (data plane, not just UI hiding)

- List endpoints (`GET /api/workshop/daq`, `GET /api/workshop/dcw`,
  `GET /api/workshop/dcw/lines`) are filtered by grant — nodes and line information of an
  unauthorized line **never leave the server**;
- Write-control endpoints (setpoint dispatch / connection test / device binding / DAQ
  parameter dispatch) are validated against the line mode; over-reach returns a
  human-readable 403 — `LINE_READONLY` ("this line is read-only: read-only DAQ is visible;
  write control and operations need an administrator to grant 'operate'") or
  `LINE_FORBIDDEN` ("no permission on this line: ask an administrator to grant it in
  Permission Management");
- Agent ↔ node binding: DAQ binding requires read-only or above, DCW binding requires
  operate;
- Agent write authorization is three-track: a `kind='dcw'` node binding is a **point-level
  write grant** (trial/apply on the active recipe; with DCW bindings, dispatch narrows to
  those points — with no DCW bindings at all, a recipe-level grant allows all recipe
  params by default); a `kind='recipe'` binding is a **single-recipe operation right**
  (including version writes/rollback); a `kind='line-recipe'` grant is **line-level
  recipe management** — view/create/update/rollback every recipe on that line, including
  ones created later (nodeId holds the line id; granting requires operate; first bind is
  manual). Direct-write tools stay rejected;
- **Changing the control mode requires explicit confirmation**: a binding's `mode` decides
  whether each write needs human approval. `manual→auto` and an `auto` grant through
  `team_grant_nodes` require `confirm: true` or are rejected without changes. Delegation
  defaults to `manual`, never inheriting the lead's `auto`; each switch/grant is audited as
  `binding.mode`;
- **Grant and dispatch are separate**: when needed, the lead first explicitly grants nodes
  already bound to them with `team_grant_nodes`, then calls `dispatch_task` without
  `grant_node_ids`. A non-null `grant_node_ids` or `grantNodeIds` is rejected without
  creating a task. The operations are not atomic: dispatch failure does not undo a prior
  grant, so inspect and revoke it when appropriate. The agent-token bridge cannot invoke
  either tool because it lacks trusted turn provenance;
- The digital twin's entity baseline comes from the same REST endpoints, so unauthorized
  lines are equally invisible in the twin view.

## Deployment isolation boundary (single-host same-user)

Desktop and default local deployments assume one trusted user on the host: a user with shell access and Agent subprocesses may share the same OS account, so the Agent `bash` tool is not a multi-tenant isolation boundary. For multi-user or shared-host deployments, operations must allocate a separate `AW_HOME`/data directory, OS account and process isolation per environment, and restrict network and credential access. Do not expose a shell that can write the database or control processes to untrusted users. The platform does not claim that a same-user local deployment provides multi-user security isolation.

## Programmatic access (SDK / plugins)

```js
// SDK REST client (admin token)
const client = createPlatformClient({ baseUrl, token })
const overview = await client.permissions.overview()   // all lines + users (with channels/grants)
await client.permissions.set({ userId, grants: [{ lineId, mode: 'operate' }] })

// plugin ctx.permissions (injected by the host)
const mode = ctx.permissions.lineMode(user, lineId)          // 'none' | 'readonly' | 'operate'
const visible = ctx.permissions.visibleLineIds(user)          // Set<lineId> | null (unrestricted)
const grants = ctx.permissions.listGrants(userId)             // [{ lineId, mode, grantedBy, grantedAt }]
await ctx.permissions.setGrants(userId, [{ lineId, mode }])   // write grants (broadcasts automatically)

// grant changes: the frontend consumes the scene event, plugins subscribe to permissions:changed
ctx.events.on('permissions:changed', ({ userId }) => { /* refresh caches */ })
```

Grant changes broadcast `permissions.changed` (a scene event, consumed by the frontend over
WS) and `permissions:changed` (a plugin event). On the plugin side the subscription must go
through `ctx.events.on(...)` — the host prefixes platform events with `event:`, so
`ctx.hooks.on('permissions:changed')` never fires.
