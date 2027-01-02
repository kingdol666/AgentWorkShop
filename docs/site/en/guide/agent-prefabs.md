# AgentPrefabs, Skills & external MCP

AgentPrefabs package role/scenario prompts, multi-dimensional slots, supported model settings and tool/Skill/MCP capability switches into reusable expert configurations. They are bound to Channel members as immutable revisions and can only **narrow** capability; they never grant platform, Project or industrial write permission.

## Default behavior in 0.39.16

A Channel member without a prefab inherits all eligible host and plugin tools, approved shared read-only MCP tools, enabled managed revisions, packaged skills and permitted user skills. No import is needed to use a local installation. System, role, Channel, Project and industrial checks still apply.

- Local Desktop scans the service account's standard Agent Skills and harness directories automatically. Set `AW_ENABLE_GLOBAL_SKILLS=0` to disable this discovery. A shared server needs `AW_ENABLE_GLOBAL_SKILLS=1`. Only enable this if the account's skills can be shared with users of that instance. `AW_SKILL_ROOTS` remains an admin import source.
- In **Channel settings → Tools**, disable a specific installation by name and source, or turn off `activate_skill` to remove all platform-delivered skills. Saving applies to members with and without a prefab. Reset restores inheritance.
- A new blank prefab inherits by default (`capabilityMode: "all"`). Store exceptions in `excludedCapabilities` and fixed or required references in `capabilities`. In selected mode only the chosen items and default collaboration tools remain. Explicit exclusions also remove collaboration tools, which may prevent task completion. Existing revisions and templates without a mode retain selection semantics. Publish a new revision to change a member's policy.
- Use `activate_skill` with `{"query":"frontend-design"}` and then with `{"skillId":"<id>"}`. Search returns up to 16 matches per page. Pass the next offset to continue searching or reading. A slash command such as `/skill frontend-design` addresses a name. If installations disagree, choose an exact installation or pin its hash. A changed pin cannot silently follow a new version.
- Use `/skill id:<id>` to select one installation directly. Entries with `disable-model-invocation: true` require explicit user invocation. The model cannot search or activate them through AgentWorkShop.
- The runtime scans up to 1,024 folders per root and 4,096 entries in total. Metadata is cached for five seconds. Activation rechecks the file and content hash. Catalog entries expose metadata, never filesystem grants. External CLIs may independently read their own files under their operating system permissions.

## 1. Settings › Skills

- **Discovery roots**: built-in `skills/`, managed `<configRoot>/skills`, `~/.agent/skills` (compatibility), `~/.agents/skills`, `$XDG_CONFIG_HOME/agents/skills`, plus explicit `AW_SKILL_ROOTS`.
- Discovery reads `SKILL.md` metadata only; it never executes `scripts/` or eagerly reads `references/`/`assets/`.
- Skills installed by npm tooling into `~/.agent/skills` or `~/.agents/skills` are discoverable. If a global npm package keeps Skills inside the package, add its Skill directory to `AW_SKILL_ROOTS` and import it from Settings. AgentWorkShop does not scan the entire global `node_modules` tree.
- Import creates an immutable managed copy (`<configRoot>/skills/<name>/<hash>/`), **disabled by default**. Enabled revisions participate in inheritance.
- `allowed-tools` is experimental metadata and grants no platform permission.
- Name collisions keep every source and report a diagnostic; nothing is silently shadowed.

## 2. Settings › External MCP

- Streamable HTTP only; endpoints must be `https://` with no inline credentials or query string.
- Credential references must be `AW_MCP_*` environment names; the server resolves values from the environment and never persists them in files, UI or logs.
- “Discover tools” only creates **pending** entries. An admin must explicitly mark:
  - `dataSharing=shared-safe` (data safe to share with every eligible member);
  - tool `classification=read`.
  Only both together can be approved; write tools are not enabled in this release.
- Endpoint, credential reference/generation, protocol, tool name/schema changes, or age beyond `maxDiscoveryAgeMs` return approvals to pending.
- At call time the server-side broker rechecks member, Channel/Project, prefab allowlist, schema and data domain. Denials never contact upstream.
- Egress is HTTPS public-only; private/loopback/reserved resolved addresses are rejected, redirects must stay same-origin and are revalidated per hop, and timeouts are never retried.

## 3. Settings › Agent Prefabs

1. Choose **New prefab** and name the draft before creating it. Use **Edit** in the list to open an existing prefab. Owners and administrators can edit, publish, and remove it; other authorized users can view public prefabs.
2. Set the role/scenario prompts, slots, and model profile, and select tools, plugin tools, Skill revisions, or MCP tools. A locked slot comes from the published snapshot and cannot be overridden at binding time.
3. Save the draft, then separately publish an immutable revision. Publishing never changes a member's existing binding. Unpublished drafts can be deleted; archiving hides a published prefab from new bindings without changing existing pins or historical snapshots.
4. In **Bind to Channel member**, select the Channel, member, and published revision. Each member instance can have one binding. Another bind returns `409 PREFAB_ALREADY_BOUND`; explicitly unbind before switching. An unbound member runs with its ordinary Agent configuration and platform permissions.

Effective capability = prefab selection ∩ system enabled/review ∩ Channel/Project policy ∩ role/industrial gates ∩ harness support. Collaboration tools are included by default and follow explicit exclusions and Channel/Project policy.

## 4. Versions, clones and retries

- A member binding pins `(prefabId, revision, slotValues, contentHash)`; publishing a new revision never silently upgrades existing bindings.
- Session creation pins the member binding and snapshot hash; session clones copy the same revision and do not follow the latest. Members of an unclosed session or project task instance are view-only in the binding card: they cannot be bound or unbound there.
- A Project task instance pins its snapshot on first creation; retries of the same work item reuse it; a new work item reads the Channel binding at that time.
- Missing required capability, missing revision, corrupt binding, or an empty required slot fails new work closed; it never falls back to the legacy tool surface.
- Ordinary revision updates wait for a safe idle boundary and do not force-stop busy work/HITL. Admin revocation, member disablement or tool/Skill/MCP disablement blocks the next call immediately.

## 5. Boundaries and known limits

- OMP runs under the same OS account as the service: credentials never enter harness config/environment, but this feature does not claim an OS/filesystem sandbox against a compromised same-identity harness.
- Simulator/shadow-twin evidence is not physical HIL, site admission or production approval.
- Existing MCP HTTP/REST/bridge authorization was hardened in this round; industrial HITL/DCW remains authoritative.

## 6. Acceptance evidence (v0.15.0)

- Isolated fresh-instance live acceptance **21/21** (`scripts/experiments/prefab-acceptance.mjs`): global-scope discovery from a clean `~/.agent/skills`, immutable import disabled by default, enable, prefab draft/publish, member binding to the pinned revision, tool-catalog narrowing with `activate_skill` present, low-trust skill body injection, unauthorized dispatch denial, session clone binding + snapshot hash, revision 2 without auto-upgrade, immediate denial after skill revocation, and MCP non-HTTPS rejection / secret-less manifest / bounded discovery failure.
- Merged-main gates: unit 2185/2186 (1 conditional skip), MCP 14/14, skills 197/0, docs 101/0, i18n 3439/3439, lint/typecheck/build PASS.
- Not yet verified: an external MCP positive live trace against a public HTTPS server. See the [full-flow acceptance report](https://github.com/kingdol666/AgentWorkShop/blob/main/docs/audit/evidence/2026-11-21-fullflow-round/REPORT.md).
- 2026-11-24 management and binding re-acceptance: **56/56 on both Web and desktop** — create, edit, bind and unbind through the visible UI, session-instance members view-only, the confirmation dialog following the theme; and under an owned, isolated local model (12B) the bound member's requests carried the prefab role text while the unbound member's did not. Task completion of a small model is recorded, not asserted. See the [acceptance report](https://github.com/kingdol666/AgentWorkShop/blob/main/docs/audit/evidence/2026-11-24-agent-prefab-management/REPORT.md).
