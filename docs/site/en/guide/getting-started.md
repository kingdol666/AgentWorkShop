# Getting started

**Just trying the Workbench?** Install a published build and use the scripted `mock` engine for your first conversation. No model credentials, Docker, or devices are needed. For source changes, see the [changelog](./changelog.md). For published builds and downloads, check the [latest GitHub release](https://github.com/kingdol666/AgentWorkShop/releases/latest); npm may have a different version.

## Prerequisites

The CLI requires Node.js 24.x (24.11.0 or later) or 26.0.0+, with FTS5 in `node:sqlite`. A Windows installer, when listed on the release page, bundles the runtime; the npm package path also supports macOS and Linux.

## Choose an installation path

Download `agentworkshop-X.Y.Z.tgz` and `SHA256SUMS.txt` from the [same GitHub release](https://github.com/kingdol666/AgentWorkShop/releases/latest). Replace `X.Y.Z` with the version in the downloaded filename. Compute the tarball’s SHA-256 (`sha256sum agentworkshop-X.Y.Z.tgz`, or `Get-FileHash ./agentworkshop-X.Y.Z.tgz -Algorithm SHA256` in PowerShell) and check it against the manifest before running:

```bash
npm install -g ./agentworkshop-X.Y.Z.tgz
aw start
```

The release tarball ships with a production build, so there is no separate build step. If that release lists a Windows x64 installer, download and verify it, then launch the desktop app. macOS/Linux desktop installers use the matching platform DMG/AppImage and must be verified on that platform; the current Windows installer's in-app update replaces Windows installations only.

## First conversation

1. After starting the CLI, open `http://localhost:3001`, or open the desktop app directly. The first account on a fresh instance becomes an administrator. The CLI defaults to `~/.AgentWorkShop` for configuration and data; set `AW_HOME` to a fresh directory before starting for an isolated trial.
2. Open a Workflow Workspace and create a generic Channel. Set the Leader’s engine to `mock`, open **New conversation**, and send a plain message. This creates the session and gets a scripted reply.
3. Use task mode or `/task` to submit tracked work. See the [Workbench guide](./harness-ui.md) for sidebar grouping and session actions, and the [engine guide](./multi-harness.md) when you’re ready to configure a real model.

## Option A — install a version published to npm

Use `npm view agentworkshop version` to check that the registry offers the version you want, then run:

```bash
npm install -g agentworkshop
aw start
```

`npx agentworkshop start` also fetches from the npm registry and still initializes the config and data directory. It does not install a GitHub-only build.

## Option B — from source

```bash
git clone https://github.com/kingdol666/AgentWorkShop.git && cd AgentWorkShop
pnpm install
pnpm dev          # → http://localhost:3000 (port from config.yml)
```

Production (from source):

```bash
pnpm build        # nuxt build → .output/
pnpm start        # port from config.yml → server.prod.port
```

> Inside a source checkout the config root is the project-local **`.AgentWorkShop/`**
> folder (runtime overrides / data / project plugins), while `config.yml` / `.env` stay
> at the checkout root as versioned factory defaults.

> **Production environment-variable red line**: `AW_BENCH_MODE` and `AW_RATE_LIMIT_OFF`
> must both stay **unset**. The former is the ablation switch for the `bench/` paper
> pipeline (setting it to 1 disables the API rate guard, waives online-exploration rate
> limits, and lets an `x-aw-bench-arm` header bypass soft interlock layers; hard range
> and structural checks cannot be bypassed) — the default is always the full arm. The
> latter only disables the API rate guard. Both are read at module load: confirm they
> are absent before the process starts; a misconfiguration warns at boot.

## DAQ backend: embedded mode and Docker mode

The DAQ data path (sink queue + time-series store + object store) has two backends, selected by `daq.mode`:

| Mode | Backend | Use |
|---|---|---|
| `embedded` (default) | SQLite time-series store + in-process queue + on-disk object store | Single machine, desktop app; no external dependency, no Docker |
| `auto` | New local stacks fall back to embedded storage when Docker or the Compose file is unavailable and keep that choice on restart | Automatic local setup |
| `external` | Independent MQTT, TimescaleDB and object storage | Dedicated services |

**Offline installation.** The Windows installer includes Node.js. Keep `embedded` for local sampling, history and images. Remote models need their providers. Prepare the Python environment and model files before offline training. A sudden power loss may discard samples still in the in-process queue.

Fallback applies to default local addresses with automatic startup. Restore the original service for explicit external URLs, existing external plans or external mode. Check the DAQ page or the `daq` field in `/api/health` for the effective mode. Back up before switching stores. History is not migrated automatically.

Switch with `aw config set daq.mode auto` (or edit `config.yml` / the `AW_DAQ_MODE` environment variable), then restart.

In Docker mode, **an occupied dependency port does not break the start-up**. At boot the platform checks the host port of each dependency (MQTT `1883`, Timescale `5432`, MinIO `9000`):

- The port is free → the container is started on that port.
- The port is taken by another service or container (another project's Timescale, a locally installed PostgreSQL, a second AgentWorkShop instance that started first on the same machine) → the dependency moves to a free port (counting up from the configured port, then system-assigned) and the backend connects there.
- The container names `awshop-daq-*` already belong to another compose project, the credentials of a same-named stack differ from this data directory, or a same-named data volume was initialized with an unknown password → a separate identity (container names / project name / volumes) is derived from the data directory. **Nothing that belongs to someone else is taken over or modified.**

The plan is written to `<data dir>/daq-infra-plan.json` together with the `docker compose` command line that reproduces it, and it is reused on restart. The DAQ page shows which ports were changed; `aw doctor` and the `endpoints` / `relocated` / `stack` fields of `GET /api/workshop/daq/infra` carry the same information.

A few conventions:

- Only "loopback address + locally generated credentials" counts as a platform-managed dependency. When an operator supplies the credentials of a dependency in `config.yml` or the environment, that dependency is treated as an external service and keeps its port; `daq.startInfrastructure: never` makes all three dependencies connect-only.
- Port selection performs a real bind test, so Windows reserved port ranges are never chosen.
- The first start downloads images (about 3 GB). If `docker compose` has not finished after 45 seconds it continues in the background while the server starts normally; DAQ shows "starting up" and resumes automatically once the containers are ready — no restart needed.
- The object store (MinIO) is optional: when its image cannot be pulled, MQTT and Timescale still start, image frames fall back to the local disk and the DAQ page shows the reason; press "Reconnect" once it is fixed. The image can be replaced with the `AW_DAQ_OBJECTSTORE_IMAGE` environment variable.
- After the configured port changes, the next start follows the new configuration (the container is recreated, its volume is kept).

## Updating

`aw update` checks the npm registry, not GitHub:

```bash
aw update --check
aw update
```

For a version available only on GitHub, download and verify its tarball from the [release page](https://github.com/kingdol666/AgentWorkShop/releases/latest), then use the local install command above. The Windows desktop app uses a separate GitHub Releases update channel. Back up runtime data before upgrading.

### Verify acquisition across a desktop update

1. **Before updating**, back up the data directory. Record its path, the line, active run, expected online count and latest sample times. The default Windows desktop installation runs without Docker. Check that `/api/health` reports `daq.mode` as `embedded` and `daq.degraded` as `false`.
2. **Schedule a maintenance window.** The current app can keep running while the installer stages files. Switching versions restarts the service and interrupts sampling. Finish active trials, verify readbacks and save approval records. Postpone the update if a control action is pending.
3. **After restart**, check the active run in the same data directory. On the DAQ page, wait for the expected nodes to come online and watch each timestamp advance over two sampling cycles. Review transport and storage drops, then inspect the historical trace for the gap across restart. The dashboard may load before acquisition resumes.
4. **Before resuming work**, check the [plugin list](/en/plugins/guide) and [tuning history](./tuning-history.md). Pause trials if samples are stale, nodes are offline or readbacks differ from the requested values. Verify connectivity and current settings first.

## Next steps

- [Configuration](/en/guide/configuration) — four-layer precedence and the config root
- [Your first agent × line session](/en/guide/first-session) — the full chain in 2 minutes
- [Harness console](/en/guide/harness-ui) — the ChatGPT-style reading layout and its invariants
- [Channel sessions](/en/guide/channels-sessions) — session isolation and the agent lifecycle
- [Project mode](/en/guide/projects) — blueprint, WBS, L1/L2 and deliverables
- [Six-protocol DAQ & control](/en/guide/daq-protocols) — Modbus/OPC UA/MQTT/HTTP + the serial plugin
- [Recipe versioning](/en/guide/recipe-versions) — attributed history and rollback
- [AML auto-modeling](/en/guide/aml) — dataset → training → gates → promotion, hybrid twin × MPC
- [SDK guide](/en/sdk/) — consume the platform from code
- [Plugin development](/en/plugins/) — extend front and back

> Two places worth a look right after deploying: the **Line operations** page in the sidebar
> (`/operations`) — a live feed of every touch on the plant, classified into nine categories with
> before → after diff badges on writes; and `aw mcp --doctor` in a terminal — the MCP server that
> exposes the platform as 38 tools and auto-discovers the running instance (gated by the
> `mcp.enabled` setting).
