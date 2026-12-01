# Memory lifecycle: store / curate / inject

Memory is not a chat transcript; it is a **governed knowledge asset for work**. What an agent learns in one task must return to its context before the next task starts, at a very small token cost. The platform separates the concern into three non-overlapping actions — **store**, **curate**, **inject** — each with an explicit trigger, budget, scope and audit trail.

## Design principle

- **Separation of powers**: store only appends facts (turns, task terminal states, explicit saves); curate only synthesises handbooks/graphs from admitted sources; inject only reads summaries. No layer rewrites another layer's authority.
- **Task-oriented**: automatic injection carries "clue-level" summaries only (the whole block is ≤500 tokens by default); full text is fetched by the agent through `search_memory` when it is actually needed. Context belongs to the current task, not to history.
- **Evidence first**: cross-channel experience needs a `taskId` anchor, enters as `candidate`, and is auto-injected only after validation; automatic learning never promotes itself and never changes a recipe.
- **Human authority**: rows that a human edited, locked or validated are protected from agent writes; curation never overwrites human content.
- **Failures never break the job**: store/curate/inject errors are logged only and never change the task state machine.

## When to store

### At turn settlement: working memory

When a worker/message turn settles (and was not interrupted), the runtime writes one `runtime_working_memory` row (`key=last_turn`, body truncated to 1200 chars, TTL 24 hours). It only serves cross-turn continuity for the current task and never participates in long-term ranking; injection takes at most 4 rows of 160 chars each. Note: a lead supervision turn does not write working memory (that path only harvests terminal tasks).

### At task terminal: results and lessons

A terminal task upserts one idempotent process memory keyed `task:<id>`: the `deliverable`/`summary` artifact first, the task description second; `FAILED`/`CANCELED` rows also absorb `closeReason` and the latest failure receipt ("a failed task deposits a lesson"). Importance is 0.8 for completed and 0.55 for failed tasks; a session stamps the `session` partition, no session falls back to `channel`.

If the turn is interrupted (cancel/watchdog abort) or a task tree is closed as a whole, the manager's terminal hook runs `harvestTerminalTaskMemory` so the lesson is not lost just because the turn never reached its tail.

### Agent-initiated save: save_memory

When the agent judges "this finding is reusable" it calls `save_memory`:

- `scope=private`: personal semantic memory, stamped with the current session by default; `session_scope=false` explicitly stores at channel level;
- `scope=shared`: Channel-wide memory (`__team__` domain); writes run near-neighbour governance first — same title and agreeing numbers merge into the existing row, contradicting numbers create a `[contested]` row;
- `scope=line|global`: cross-channel experience, which requires industrial mode, session `memoryPolicy=shared`, a `taskId` anchor, and lands as `status=candidate`.

Platform-internal keys (`task:`/`brief:`/`dialog:`/`curated:` and friends) are reserved; an agent-supplied `dedup_key` with the same prefix is captured under `agent-save:` so it can never replace a platform row.

### Shared domain and experience rows

Peer-to-peer messages store `episodic-peer`; human↔agent dialog turns store `episodic-dialog` (session-scoped, retired after 30 days, **never auto-injected**, explicit search only). Every write is rejected under `disabled/readonly` policy; protected rows (human/validated/published) return `protected` instead of being overwritten.

## When to curate

### 45 seconds after a task settles

A successful settlement schedules an immediate consolidation: 45-second debounce per channel (lead and worker settlements count once), and only when there is **no handbook yet** or **the last handbook is older than 10 minutes**. The next task then finds an L0.5 handbook instead of waiting half an hour, while a busy channel does not rewrite it on every settlement.

### The 30-minute sweep

The Curator sweeps every 30 minutes (`AW_MEMORY_CURATOR_INTERVAL_MS`, floor 5 minutes; `AW_MEMORY_CURATOR_DISABLED=1` turns it off), at most 2 channels per sweep (`AW_MEMORY_CURATOR_SWEEP_LIMIT`), with a 60-second first-run delay, single-flight, and stale `running` runs older than 30 minutes marked `stale_run`. The knowledge graph has its own 30-minute scheduler (`AW_MEMORY_GRAPH_*`) with the same single-flight, 60-second first run and stale-run recovery.

Curator sources are admitted, not scraped: `semantic` (team domain), `episodic-task`, `episodic-peer`, `episodic-team-task` without a session, and deployed `experience` rows. The output is a `kind='curated'` five-section handbook (current findings / procedure and conventions / validated experience and conditions / disputes and open items / sources); with an LLM endpoint it writes prose, otherwise it falls back to the deterministic template and records `fallback_reason`.

### The 6-hour maintenance pass

The maintenance timer (6 hours by default) covers: expiry/capacity eviction (`retired`, never hard-deleted), idle reflection (skipped entirely while any runtime is busy), intervention backfill plus independent readback verification, 90-day injection-log cleanup, and operation-evidence backfill plus group-chat ledger maintenance. A human-restored experience is exempt from automatic retirement for 30 days.

## When to inject

### Layers and budgets

Before every `run`/`supervise` turn, `recall()` assembles memory in a fixed layer order, all sharing one hard cap (500 tokens by default):

| Layer | Content | Budget |
|---|---|---|
| L0 session brief | deterministic per-session summary (`brief:agentId:sessionId`) | counted in the total |
| Tips and header | usage tips + block header | counted in the total, never oversold |
| L0.4 core blocks | up to 6 Core Blocks, 4 working-memory rows, 8 `/memories` index entries | ≤260 tokens |
| L0.5 handbook | up to 2 curated handbooks (100-char excerpt each) + graph digest (1 fact + community) | ≤200 tokens (shared) |
| L2 shared area | owner-level `global` rows, human/validated/pinned first | ≤150 tokens, topN=3 |
| L1 primer | hybrid retrieval + MMR diversity selection | ≤300 tokens |

The order is deliberate: identity and stable facts first (brief/blocks), then curated knowledge, then shared experience, and only then retrieval clues. L2 is selected first and removed from the L1 candidates so one memory cannot be injected twice under two identities.

### Hybrid retrieval and ranking

L1 fuses four boards with RRF: FTS unigram, CJK adjacent-bigram phrases, vectors, and the knowledge graph.

- RRF constant `k=60`; vector board weight **1.6** (semantic hits are the strongest relevance signal; at 1.0 fresh-but-irrelevant process rows crowd the window); bigram board weight 1.4; graph board weight 0.8, at most 10 rows, skipped beyond 75 ms.
- The team vector partition uses `k=40`: the vector table is partitioned by `agent_id`, and `__team__` rows come from every channel, so a small k would be filled by other channels.
- Ranking then adds: related task +0.3, current session +0.15, same-line experience +0.2, same-product experience +0.1; MMR (λ=0.7) finally selects for diversity so near-duplicates cannot crowd the window.

### Scope and exclusions

- `auto`: private + team domain + current-session rows (plus line/product in industrial mode); `isolated` never reads line/product/global; `disabled` reads and writes nothing; `readonly` reads only.
- Automatic injection **excludes**: `brief/chronicle/reflection/curated` (served deterministically elsewhere), `episodic-dialog`, `episodic-team-task`, `retired`, unvalidated/undeployed `experience`, soft-deleted or out-of-validity rows.
- When human dialog must drive work, the agent calls `search_memory` explicitly instead of stuffing chat into every turn.

## The full sequence of one job

```text
task created ──► recall() assembles L0→L0.4→L0.5→L2→L1 (≤500 tok)
                   │
                   ├─ turn runs (tool calls; search_memory fetches full text)
                   │
                   └─ turn settles ──► working memory (24h)
                                        ├─ terminal task ──► task:<id> result/lesson
                                        ├─ peer message ──► peer:<msgId>
                                        └─ human dialog ──► dialog:<msgId> (30d, not injected)
                                                │
                                                ├─ 45s debounce ──► handbook (only if none or >10min)
                                                ├─ 30min sweep ──► Curator / knowledge graph
                                                └─ 6h maintenance ──► expiry/reflection/attribution/cleanup
                                                              │
next task ◄── recall() reads the new L0.5 handbook and graph digest ◄──┘
```

## Configuration

| Environment variable | Default | Purpose |
|---|---|---|
| `AW_MEMORY_PRIMER_TOKENS` | 300 | L1 primer budget |
| `AW_MEMORY_INJECT_TOTAL` | 500 | hard cap for one injection |
| `AW_MEMORY_SHARED_TOP_N` / `AW_MEMORY_SHARED_TOKENS` | 3 / 150 | L2 shared rows and budget |
| `AW_MEMORY_CURATOR_INTERVAL_MS` | 1800000 | Curator sweep interval (floor 5 min) |
| `AW_MEMORY_CURATOR_INITIAL_DELAY_MS` | 60000 | first-run delay |
| `AW_MEMORY_CURATOR_DISABLED` | unset | `1` disables scheduled curation |
| `AW_MEMORY_GRAPH_INTERVAL_MS` | 1800000 | graph consolidation interval (floor 60 s) |
| `AW_MEMORY_GRAPH_RETRIEVAL` | on | `0` disables graph retrieval |
| `AW_MEMORY_MAINTENANCE_MS` | 21600000 | maintenance timer period |
| `AW_MEMORY_EXPIRE_DAYS` / `AW_MEMORY_EXPIRE_SESSION_DAYS` | 180 / 14 | episodic/session retention days |

## Observability and attribution

- **Injection trace**: every injection writes `memory_injection_log` (refs only, never the body); the memory center's "injection trace" view resolves them back to specific memories/documents.
- **Effect attribution**: a terminal task attributes once per `task_id`; only `experience` rows enter effect statistics. Channel-scope experience with `uses≥8` and a failure rate ≥60% is automatically `withdrawn` with an audit row; line/product rows are flagged for humans; a human restore exempts the row from automatic retirement for 30 days.
- **Health and repair**: `GET /api/workshop/memory/health` aggregates graph/vector/injection state, and `POST /api/workshop/memory/repair` (admin) runs targeted repairs.

## Boundaries

- Automatic injection is **clue-level**; it does not promise the full history in the prompt. Full content always goes through `search_memory`.
- Curator LLM writing is an optional enhancement; without an endpoint the handbook quality is bounded by the template and the admitted sources.
- The graph is a derived index and can be rebuilt; memories/experience/claims are the source of truth.
- This page describes current source behaviour; the authoritative configuration lives in `config.yml` and `server/services/workshop/settings.ts`.
