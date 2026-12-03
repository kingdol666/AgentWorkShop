<img src="./desktop/build/icon.png" width="56" height="56" alt="AgentWorkShop" />

# AgentWorkShop

**A self-hosted workbench for AI agent teams, from everyday tasks to industrial supervision.** Chat with a team, track its work, and connect it to line telemetry when needed.

[简体中文](./README-zh.md) · [Documentation](https://kingdol666.github.io/AgentWorkShop/en/) · [Demo](https://kingdol666.github.io/AgentWorkShop/en/demo.html) · [Releases](https://github.com/kingdol666/AgentWorkShop/releases)

## Quick start

With **Node.js ≥ 23.4.0**, download the [v0.26.0 tarball](https://github.com/kingdol666/AgentWorkShop/releases/download/v0.26.0/agentworkshop-0.26.0.tgz), verify it against [SHA256SUMS.txt](https://github.com/kingdol666/AgentWorkShop/releases/download/v0.26.0/SHA256SUMS.txt), then run:

```sh
npm install -g ./agentworkshop-0.26.0.tgz
aw start --host 127.0.0.1 --skip-infra
```

Open **[localhost:3001](http://localhost:3001)**. Register the first account, then create a generic Channel with a `mock` Leader and send a message: a plain message gets a reply, and Task mode tracks work. No model key or equipment is needed for this trial.

[Install guide: checksums, isolated home, source and Windows](https://kingdol666.github.io/AgentWorkShop/en/guide/getting-started.html) · [Connect a real model](https://kingdol666.github.io/AgentWorkShop/en/guide/multi-harness.html)

<a name="the-agent-team-model"></a>
<a name="capabilities"></a>

## Architecture

![Workbench connects to the Channel runtime. Projects coordinate Channels. Sessions use harnesses, scoped memory and optional line I/O.](./docs/design/readme-architecture-en.svg)

- **[Channels and sessions](https://kingdol666.github.io/AgentWorkShop/en/guide/channels-sessions.html)** — A Channel defines the team and permissions. Each session runs its own agent instances with private memory; team knowledge can be shared explicitly.
- **[Projects](https://kingdol666.github.io/AgentWorkShop/en/guide/projects.html)** — Coordinate tasks across Channels and track deliverables through technical review and owner acceptance.
- **[Industrial I/O](https://kingdol666.github.io/AgentWorkShop/en/guide/line-integration.html)** — Read telemetry through DAQ; send writes through DCW, with human approval when policy requires it. A transport ACK is not device readback. The plant controller retains final authority.

[Memory and experience](https://kingdol666.github.io/AgentWorkShop/en/guide/memory-lifecycle.html) · [Plugins](./docs/plugins.en.md) · [SDK](./docs/sdk.en.md) · [CLI](./docs/cli.en.md)

<a name="watch-the-90-second-film"></a>

## See the Workbench

[![Real Workbench capture: session sidebar, conversation timeline and runtime details](./docs/site/public/workbench/session-console.webp)](https://kingdol666.github.io/AgentWorkShop/en/demo.html)

*Historical v0.25.0 interface capture.* [Watch the 90-second simulator demo](https://kingdol666.github.io/AgentWorkShop/en/demo.html) · [Isolated simulated-line walkthrough](https://kingdol666.github.io/AgentWorkShop/en/guide/first-session.html) — documentation only while onboarding supply is limited.

<a name="current-source"></a>
<a name="current-source-v0260-released"></a>
<a name="current-source-v0243-released"></a>
<a name="whats-new-in-0242"></a>

## Verification

Current source version: **v0.26.0 (released 2026-12-03)** — [GitHub Release](https://github.com/kingdol666/AgentWorkShop/releases/tag/v0.26.0) ships the tarball, not an npm publication or a Windows installer.

The [v0.26.0 acceptance report](./evidence/2026-12-03-session-flatness-release/REPORT.md) covers message/task routing, memory isolation and read-only simulator inspection. It does not establish physical PLC/HIL acceptance or control-write validation.

<details>
<summary>Earlier evidence and research</summary>

2026-11-08 to 2026-11-12 historical acceptance evidence (each report identifies its build/commit): [audit archive](./docs/audit/evidence/).

[Changelog](./changelog.md) · [Research manuscript package](./paper/tii/REVISED-20261128/JMS-BOPET-submission-checked-20261203/) · [Benchmark data](./bench/result/)

</details>

## Contributing

[Open an issue](https://github.com/kingdol666/AgentWorkShop/issues) · [Report a security issue privately](https://github.com/kingdol666/AgentWorkShop/security/advisories/new) · [Desktop update notes](./docs/desktop.md#更新通道)

## License

[Apache 2.0](./LICENSE) for AgentWorkShop. The [PLC simulator](./plc-node-simulator/) is separately licensed under the [PolyForm Noncommercial License 1.0.0](./plc-node-simulator/LICENSE) and is not included in the release tarball.
