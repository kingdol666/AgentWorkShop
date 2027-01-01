# Multi-harness agent teams

Fifteen execution engines are interchangeable behind one `AgentInterface` contract — the
platform never knows which one drives an agent. They fall into three transport classes:

| Transport class | Engines | Shape |
|---|---|---|
| In-process | `mock` / `claude` / `aw-pi` | No external CLI: `mock` is a scripted in-process engine, `claude` is a persistent Agent SDK session, `aw-pi` is the built-in default kernel (pi SDK 1.7.0 in-process, host tools dispatched directly, resumable session; native read/grep/find/ls/edit/write/bash and Windows PowerShell, Skills via pi ResourceLoader, MCP through the governed platform tool surface) |
| Persistent session over a protocol | `omp` / `codex` / `dsh` / `qwen` / `hermes` / `opencode` | One long-lived child process per agent: `omp` = stdio RPC, `codex` = app-server JSON-RPC, `dsh` / `qwen` / `hermes` = ACP, `opencode` = serve + HTTP/SSE |
| Headless one-shot CLI with a structured event stream | `gemini` / `copilot` / `cursor` / `crush` / `goose` / `pi` | One process spawned per turn, resumed through the engine's own session id: `gemini` / `cursor` = stream-json, `copilot` = JSONL, `crush` = `run -q`, `goose` = stream-json, `pi` = `-p --mode json` |

`qwen` (`qwen --experimental-acp`, legacy Zed ACP) and `hermes` (`hermes acp`, standard
ACP v1) are both **persistent ACP sessions**, not part of the headless CLI family — they
are the same shape as `dsh`, with approvals over `session/request_permission` /
`requestToolCallConfirmation`.

An agent token identifies a member. During a formal task turn, an extra short-lived credential lets authorized members report progress and submit results, and lets the session lead delegate work. Stale turns cannot complete a task. This credential grants no equipment control, node grants or team administration rights. Plugin tools must explicitly declare `riskClass: 'read'` and pass all other governance checks. When a native omp work or supervision turn is aborted, its
subprocess is retired and a later turn needs a new process. After normal completion, reliable
per-turn provenance for late frames on a reused process remains unresolved; this is not a
claim that the problem is solved. See the [MCP reference](https://github.com/kingdol666/AgentWorkShop/blob/main/docs/mcp.en.md).

### Gemini CLI environment checks

If a trusted workspace reports a missing `AW_AGENT_TOKEN`, check the CLI's filtering policy. In a dedicated, trusted environment an administrator can add the variable name `AW_AGENT_TOKEN` to `security.environmentVariableRedaction.allowed`. Preserve existing filters and blocks. This can affect other subprocesses. Never store the token value or relax filtering across a shared workspace. See [Gemini CLI configuration](https://geminicli.com/docs/get-started/configuration-v1/). Select an adapter compatible with the requested model gateway.

## aw-pi kernel distribution & offline install

The `aw-pi` kernel depends on `@earendil-works/pi-coding-agent` (pinned at 1.7.0),
which ships inside the npm package's own dependency tree: both the npm distribution and
the desktop installer carry it nested under the app's `node_modules` as an integral part
of the payload (the desktop assembler verifies every dependency explicitly). At runtime
it is resolved from that payload; no extra install step is required. The kernel specifier
is computed at runtime, so the build artifact `.output` contains no pi code (guarded by a
regression test). Offline or controlled environments can pre-seed a managed copy: install
the package so it lands under `<configRoot>/harness/aw-pi/vendor/node_modules`, and the
kernel automatically falls back to that copy when normal resolution fails; if both paths
fail, the error message includes exact repair instructions.

External harnesses (omp / codex / opencode / claude / qwen / hermes / gemini and others) come from local CLIs or separate SDKs and are integrated through PATH/availability probes plus their adapters; upgrading those tools does not replace or break aw-pi's pinned kernel. The platform does not auto-upgrade external CLIs; missing engines or protocol drift surface explicitly in `/api/workshop/harnesses` availability state and turn `error` events, while adapters normalize into the unified event interface (unknown fields are ignored instead of crashing the platform).

Custom model gateways are registered in `<configRoot>/harness/aw-pi/models.json` (same file
format as pi: `providers.<id>` with `baseUrl`, `api`, `models[]`). This file is also the
source of the aw-pi provider/model choices shown in channel and member configuration; when
the requested provider/model is absent the turn fails closed with `AWPI_MODEL_NOT_FOUND`
and the error points at this file.

## Per-channel engine & model selection

- Each channel sets a **harness → provider → model (+effort)** triple from the engine's
  live catalog (e.g. `zhipu-coding-plan/glm-5.3-flash` on omp, `ustc/glm-5.3-flash` on dsh);
- Members inherit it unless they override — **mixing engines in one team is a first-class
  setup**, not a workaround;
- Each harness declares its capability surface (steer / lead scheduling / HITL / terminal
  mirror / context stats / compaction), shown as badges in the UI.

## Engine integration matrix (verified 2026-09)

### In-process

| Engine | Integration | Custom provider | Same-turn steer | Programmatic HITL | e2e result |
|---|---|---|---|---|---|
| mock | in-process script (no LLM) | — | ✅ | — | for CI (full chain with no external dependency) |
| claude | Agent SDK in-process persistent session (`query()` + AsyncIterable streaming input) | ✅ (ANTHROPIC_BASE_URL gateway; Zhipu Anthropic-compatible verified) | ✅ streaming input | ✅ canUseTool | ✅ green |
| aw-pi | pi SDK 1.7.0 in-process (`createAgentSession`), host tools dispatched directly, native read/write/edit/bash + Skills | ✅ (managed `harness/aw-pi/models.json`) | ✅ kernel steer | ❌ (no native approval channel) | ✅ live qwen-flash native tools / Skill / landing page and task loop |

### Persistent session over a protocol

| Engine | Integration | Custom provider | Same-turn steer | Programmatic HITL | e2e result |
|---|---|---|---|---|---|
| omp | `omp --mode rpc` persistent subprocess (own RPC protocol) | ✅ | ✅ native same-turn injection | ✅ extension_ui | ✅ green |
| codex | `codex app-server` NDJSON JSON-RPC v2 | ✅ (config.toml gateway) | ✅ turn/steer | ✅ requestApproval | ✅ green |
| dsh | `dsh --profile acp` standard ACP v1 | ✅ (DEEPSEEK_BASE_URL) | ❌ deferred | ✅ session/request_permission | ✅ green |
| qwen | `qwen --experimental-acp` (legacy Zed ACP) | ✅ (OPENAI_BASE_URL / OPENAI_MODEL; Zhipu OpenAI-compatible verified) | ❌ deferred | ✅ requestToolCallConfirmation | ✅ green |
| hermes | `hermes acp` standard ACP v1 (same shape as dsh) | ✅ (zai provider for GLM; HERMES_PROVIDER / HERMES_MODEL) | ❌ deferred | ✅ session/request_permission | scenario ready (real subprocess + real LLM; automatic SKIP with reason when credentials are missing) |
| opencode | `opencode serve` + HTTP API + global SSE | ✅ (models.dev) | ✅ admission | ✅ permission API | ✅ green |

### Headless one-shot CLI with a structured event stream

| Engine | Integration | Custom provider | Same-turn steer | Programmatic HITL | e2e result |
|---|---|---|---|---|---|
| gemini | `-p --output-format stream-json` | ❌ Google auth lock-in | ❌ | ❌ (--approval-mode policy) | pipeline ✅ / LLM needs native credentials (SKIP with reason) |
| copilot | `-p --output-format json` (JSONL) | ❌ GitHub auth lock-in | ❌ | ❌ (--allow-tool whitelist) | pipeline ✅ / LLM needs native credentials (SKIP with reason) |
| cursor | `-p --output-format stream-json` | ❌ Cursor account lock-in | ❌ | ❌ (no --force by default; changes are proposals) | pipeline ✅ / LLM needs native credentials (SKIP with reason) |
| crush | `run -q` (text one-shot) | ✅ (crushrc openai-compat, key via env; Zhipu verified) | ❌ deferred | ❌ | ✅ green (tool loop progress=100) |
| goose | `run --output-format stream-json` | ✅ (OPENAI_HOST / OPENAI_BASE_PATH; Zhipu verified) | ❌ deferred | ❌ pre-authorized posture | ✅ green (tool loop progress=100) |
| pi | `pi -p --mode json` (JSONL; prompt delivered as `@tempfile`) | ✅ (`--provider/--model` + `~/.pi/agent/models.json`) | ❌ | ❌ | scenario ready (real subprocess + real LLM; automatic SKIP with reason when credentials are missing) |

Safety posture for engines without HITL: AW bridge tools are platform-trusted and explicitly
whitelisted; engine-native write/exec tools stay at the engine's most conservative level
(gemini `--approval-mode default`, copilot only `--allow-tool aw`, cursor without `--force`
by default, goose headless fail-safe) — risky operations never happen silently.

## Engine installation & credentials (runtime config, never in source)

- Availability of every engine is probed via `GET /api/workshop/harnesses`; **11 of them**
  have an overridable command via the `harness.<engine>_command` setting (runtime group on
  the settings page): `opencode` / `codex` / `dsh` / `gemini` / `qwen` / `copilot` /
  `cursor` / `crush` / `goose` / `pi` / `hermes`;
- Three exceptions: **`omp` has no such setting** (its probe command is the literal `omp`),
  and **`mock` / `claude`** declare `probe: { inprocess: true }` — in-process engines with no
  external command to override at all;
- **Windows npm shim caveat**: the crush npm package may ship a broken `.cmd` shim (pointing
  at a missing run-crush.js); set `crush_command` to the package's `bin/crush.exe`;
- Credentials follow each engine's native mechanism: claude `ANTHROPIC_AUTH_TOKEN`,
  qwen `OPENAI_API_KEY`, goose `OPENAI_API_KEY`, crush `AW_CRUSH_API_KEY` (referenced by
  crushrc), pi `--provider/--model` + `~/.pi/agent/models.json` (apiKey passed through),
  hermes `GLM_API_KEY` (zai provider) with `HERMES_PROVIDER` / `HERMES_MODEL`,
  codex/dsh/opencode via their own login or gateway config.

## Availability checks

- `GET /api/workshop/harnesses` returns per-engine `available` (PATH probe for CLI engines;
  in-process engines are always available), `command`, `resolvedPath`, `error`;
- The UI **disables uninstalled engines** with an "not installed" suffix; the dashboard
  "execution engines" panel shows readiness;
- Pre-execution validation: seven entry points call `assertHarnessUsable` —
  unknown engine → 400 `UNKNOWN_HARNESS`, uninstalled → 409 `HARNESS_UNAVAILABLE`.

## Verified multi-engine parallel runs

`scripts/_dbg-multiharness-live-e2e.mjs` (against a production instance) runs several
engines in parallel, each in its own channel on a real Modbus line;
`scripts/e2e-multi-harness.ts [engine]` covers the tool-loop scenario for the 12 external
engines listed above (engines with a programmatic approval surface also run the HITL
scenario), with real subprocesses and a real LLM, and an automatic SKIP when credentials
are missing.

## LLM provider configuration

Channel-level `llm` (provider/model/effort) is chosen on the channel settings page; each
engine's provider catalog lives at `GET /api/workshop/harnesses/:harness/providers`.
Members inherit the channel default unless overridden.
