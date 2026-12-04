# Getting started

## Prerequisites

```bash
node -v   # ≥ 23.4.0 (built-in node:sqlite required)
```

> Use `mock` to get familiar with the Workbench. For real agent work, choose an execution engine and configure a model. AgentWorkShop supports in-process engines (including `aw-pi`), persistent sessions, and headless CLIs. See [multi-harness agent teams](/en/guide/multi-harness) for setup and credential requirements.
> When Docker is available, the platform can start the optional MQTT broker and TimescaleDB.

## Choose an installation path

**To run v0.26.10:** Download `agentworkshop-0.26.10.tgz` and `SHA256SUMS.txt` from the [GitHub Release](https://github.com/kingdol666/AgentWorkShop/releases/tag/v0.26.10). Verify the tarball's SHA-256 before installing it:

```bash
npm install -g ./agentworkshop-0.26.10.tgz
aw start
```

v0.26.10 is not on npm. On Windows, install `AgentWorkShop-Setup-0.26.10-win-x64.exe` from the Release; other platforms and source checkouts use the tarball above. Neither npm nor `aw update` will install this version from the registry.

## Option A — install a version published to npm

```bash
npm install -g agentworkshop     # → `aw` / `agentworkshop` on PATH
aw start                         # the published tarball ships a prebuilt .output/ → http://localhost:3001
```

The tarball published to npm already contains the production build (`prepublishOnly` builds
once before packing), so `aw start` from an npm install **does not rebuild** and needs no
`pnpm install`. Only a **source checkout** without `.output/` builds once on first start
(about 2–3 minutes).

The first start initializes everything into the **`~/.AgentWorkShop`** config root:
default `config.yml`, `.env` with a generated session secret, `runtime-settings.json`,
docker-compose seeds and an empty `data/` directory. All runtime data (SQLite / JSON
repos / backups / logs) lives in the config root — **config and data follow the install,
not your working directory**.

Just want to try it once?

```bash
npx agentworkshop start          # runs without installing (it still bootstraps the ~/.AgentWorkShop config root)
```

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

## Updating

```bash
aw update                              # check + update in place
aw update --check                      # report only
npm install -g agentworkshop@latest    # manual equivalent
```

Versions follow semver; every `aw start` validates the config root and migrates in place
when a release changes its layout — **upgrades never lose data**. (npmmirror mirrors the
official registry with a delay; add `--registry https://registry.npmjs.org` for the
freshest version.)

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
