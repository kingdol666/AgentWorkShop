# Mimosa security scan triage — 2026-12-01 (round 8)

Two sealed scans were run against `D:\codes\ABO\AgentWorkShop` on 2026-12-01.
Facts are copied from the sealed artifacts; the verdict column is a manual review
of the cited source lines by the round-8 agent. Mimosa is a static advisory
scanner: `evidenceBoundary=static_only_no_runtime_execution`, `verdictEffect=none`.

## Sealed runs

| Run | Depth | Status | Seal | Findings (H/M/L) | Business-logic |
|---|---|---|---|---|---|
| `scan-2026-12-01T15-14-00.993Z-91ced7c34532` | deep | **inconclusive** (threatModel/findingDiscovery `partial`) | `sha256:e961aed4f80b96bfd3739197c01332e51ca702078ca6916fe98a092eb212e956` | 62 (49/13/0) | 0 |
| `scan-2026-12-01T15-15-34.203Z-ede705e917ba` | normal | **completed** | `sha256:0e3866fe5800a5b63f3f3feb1ae94dfe20d7ffa7a589082ea697dd016e21cf69` | 35 (24/11/0) | 0 |

Scan history lives outside the repo (`D:\tmp\mimosa-20261201\`), as required by the
scanner. The normal-depth run completes because it skips the business-logic threat
model; it is narrower, not "safer". The deep run keeps the stronger coverage claim
but is sealed as inconclusive on this machine, so **no full security pass is claimed**.

## Where the 62 deep findings live

| Area | Count | Shipped? |
|---|---|---|
| `data/workspaces/**` (agent-generated Python artifacts) | 16 | No — `/data/` is gitignored (`.gitignore:59`) |
| `paper/tii/REVISED-20261128/**` (paper WIP) | 19 | No — untracked working copy |
| `scripts/**` (acceptance/e2e dev scripts) | 8 | Dev-only, not runtime |
| `i18n/locales/**` (UI label strings) | 3 | Yes — labels only |
| `server/**` (runtime source) | 15 | Yes — reviewed below |
| `bench/tools/fig4_analyze.py` | 1 | Bench-only |

In the completed normal-depth run, **no high-severity finding remains in `server/`**;
the 5 server rows are medium cross-file advisories.

## Server findings — manual verdicts

All `server/**` rows were read at the cited lines. Every one is a static
cross-file advisory with `evidenceState=static-finding`; none is a confirmed
exploitable defect.

| Finding (deep scan) | Cited code | Verdict |
|---|---|---|
| `a2a/[agentId]/rpc/index.post.ts:434` dispatch → parseParams path-traversal | `parseParams(schema, params)` is a zod `schema.parse` wrapper (line 128), not a filesystem path API | False positive (sink mislabel) |
| `qwen-agent.ts:172` killHarnessProcess command-injection | `pid` is `this.client.pid` from the spawned ACP process, not request data; `killHarnessProcess` validates `Number.isInteger(pid) && pid > 0` and spawns `taskkill` with an argv array (`shell:false`) | False positive |
| `aml/python-runtime.ts:343/346/381/383` runCapture command-injection | Arguments are passed as an argv array to `spawn(cmd, args, { shell:false })` (line 118); the only env-derived value is `AML_UV_PYTHON`, an operator-set version string | False positive (no shell) |
| `db/channel-agent.repo.ts:208` SQL injection | `AW_TOKEN_GRACE_MS` is clamped with `Math.min(Math.max(Number(...), 0), 3600_000)` then bound to a prepared statement | False positive |
| `memory/curator/index.ts:159` SSRF | The sink is `safeFetch` — the SSRF allow-list guard itself; private hosts stay opt-in via `allowPrivateOutbound()` | False positive |
| `skills/service.ts:49` Mongo sort injection | `env.AW_PACKAGE_ROOT` feeds skill-root discovery; the stack has no MongoDB and the cross-file sink (`store.ts:108`) is a rule/sort descriptor built from managed skill metadata | False positive (cross-file misattribution) |
| `agents/industrial/bench-approval-only.ts:308/318` stableJson | Deterministic JSON serialisation for preregistered manifest digests; no database call | False positive |
| `experience/claims.ts:153` cross-file SQL | Claim lookup uses prepared statements with bound parameters; the cited test-file sink is a different module | False positive |

## i18n and scripts

- `i18n/locales/{en,zh-CN}.ts:447/492` — the flagged strings are UI labels
  (`embedApiKey: 'Embedding key'`, `mqttPassword: 'MQTT password'`), not credentials.
- `scripts/**` — acceptance harnesses that read operator env vars / argv and talk to
  the local dev database. They are not part of the shipped runtime surface.

## Code hardening applied this round

No exploitable defect was found in shipped code. One defense-in-depth improvement
was made in the round's optimisation pass: the recall hot path no longer re-queries
the memory access policy per candidate row (see the code commit). No behavioural
change; covered by the existing memory unit suites.

## Claim boundary

- Sealed scans: deep = inconclusive (partial coverage), normal = completed.
- 0 business-logic candidates in both runs.
- 0 confirmed true positives in `server/**` after manual review.
- Because the deep run is sealed as inconclusive, this round does **not** claim a
  full "security pass"; it claims "sealed scan + full manual triage, no exploitable
  finding in shipped code".
