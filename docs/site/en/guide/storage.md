# Data persistence and storage

Every kind of runtime data in AgentWorkShop lands at a defined place under the data directory and survives restarts, shutdowns and upgrades: acquired samples go to the time-series store, channels / sessions / messages / memories / audit go to SQLite, nodes, bindings, recipes and dispatch batches go to JSON repositories, and desktop logs are appended. This page explains where each kind of data lives, how it is restored after a restart, how retention and archiving work, and where the statistics come from.

## Where the data directory is

| Form | Config root | Default data directory |
|---|---|---|
| CLI / Web | `AW_HOME`, default `~/.AgentWorkShop` | `<config root>/data` |
| Desktop | `AW_DESKTOP_HOME`, then `AW_HOME`, default `~/.AgentWorkShop` | `<config root>/data` |
| Inside a source checkout | the nearest `<project>/.AgentWorkShop` found upwards | `<config root>/data` |

- The setting `storage.dataDir` (applies on restart) moves the data directory to another disk: an absolute path is used as-is, a relative path resolves against the config root. Empty means default.
- The environment variable `AW_DATA_DIR` wins over everything, which is handy for isolated trials.
- The desktop runs the backend with the home directory as its working directory; when the Web and desktop forms share one home, `.runtime/data.lock` guarantees a single writer.

## Where each kind of data lives

| Data | Location | Notes |
|---|---|---|
| Acquired samples, vector/image frames | `daq-timeseries.sqlite` (tables `daq_samples`, `daq_frames`) | Time-series store, next section |
| Channels, members, sessions, messages, memories, analysis reports, HITL, audit | `workshop.sqlite` | Main store, hundreds of tables (`channels`, `channel_sessions`, `messages`, `agent_memories`, `analysis_reports`, `approval_history`, `audit_log`…) |
| Users and tokens | `users.sqlite` | Separate from the main store |
| DAQ nodes / custom APIs / device twins | `daqs.json`, `custom-apis.json`, `device-twins.json` | JSON repositories |
| Agent ↔ node bindings | `agent-node-bindings.json` | JSON repository |
| Recipes / dispatch batches / write journal / active run window | `dcw-recipes.json`, `dcw-runs.json`, `dcw-writes.json`, `line-runs.json` | Ring of 200 batches, 3000 write-journal entries; SQL mirror in `workshop.sqlite` |
| Exports | `daq-exports/`, `api-exports/`, `mes-exports/` | One sub-directory + manifest per export |
| Archives | `archives/` (configurable via `storage.archiveDir`) | gzip JSONL + `manifest.json` |
| Automatic backups | `backups/` | The three SQLite files + top-level JSON |
| Logs (desktop) | `<home>/logs/desktop-server.log` | Appended, accumulates across restarts |

JSON repositories always write atomically (`.tmp-<pid>` first, then rename). A corrupt file is preserved as `<name>.corrupt-<time>` before defaults are loaded, so a half-written file is never used to overwrite the original.

## Time-series store

- The default backend is local SQLite (`data/daq-timeseries.sqlite`, WAL mode); set `DAQ_TSDB_URL` (or external infrastructure via `daq.mode`) to switch to TimescaleDB without touching business code.
- The sample primary key is `(node_id, ts_ms)`; the first write for a key wins, and a duplicate with a different value is counted and dropped rather than silently corrected.
- Every sample carries `ingested_at` (arrival time): retention requires both the event time and the arrival time to be expired, so an old point replayed after an offline period is not deleted by mistake.

### Cumulative sample statistics

The dashboard cumulative-samples KPI and the DAQ control-card stored counter read the real row count of the time-series store (`TsdbPort.persistedStats`): restored from the store at startup and on first access, incremented on successful writes, so the cumulative figure never resets at a restart. Before v0.38.2 these read an in-process counter that restarted from 0 — the data was always in the store; only the statistics basis was wrong.

Two figures must be distinguished:

| Field | Meaning | Used by |
|---|---|---|
| `samplesStored` | Total persisted samples in the time-series store, cumulative across restarts | Dashboard cumulative KPI, DAQ control card stored counter |
| `samplesStoredSession` | Samples stored since this process started | DAQ pipeline funnel (published / consumed / stored on the same this-run basis) |

Both are returned in `controller` and `meta` of `GET /api/workshop/daq`. When retention or archiving deletes rows the cumulative figure goes down with them — it is the real row count, not a monotonically increasing counter.

## Retention, archiving and cleanup

| Setting | Default | Meaning |
|---|---|---|
| `daq.tsRetentionH` | 720 (30 days) | Raw-sample retention window; the sweep runs at startup and every 30 minutes |
| `daq.frameRetentionH` | 720 | Vector/image frame retention window |
| `storage.archiveAfterDays` | 30 (0 = off) | Archive threshold: expired samples are written as gzip JSONL before being deleted from the hot store |
| `storage.archiveDir` | empty = `<data dir>/archives` | Archive directory |
| `storage.archiveRetentionDays` | 365 (0 = permanent) | Days to keep archive files |
| `storage.cacheRetentionDays` | 7 (0 = no cleanup) | Cache / temp files / old exports cleanup threshold |
| `storage.keepExports` | 50 | Exports kept per export directory |
| `storage.autoMaintenanceEnabled` | true | Background scheduled maintenance switch |
| `storage.maintenanceIntervalMs` | 21 600 000 (6 hours) | Maintenance interval (10 minutes – 24 hours) |
| `storage.vacuumAfterArchive` | true | Run SQLite VACUUM after archive deletes |

### Archiving runs before the retention sweep

Since v0.38.3 the order between the retention sweep and archiving is deterministic: with archiving enabled (the default), the sweep first archives every UTC day that is completely older than the retention cutoff, and only then does the archiver delete the rows it just wrote; if archiving fails, the expired data stays in the hot store and is retried on the next tick — the sweep can no longer delete data before it has been archived.

- Only complete UTC days are archived: when the cutoff falls mid-day, that day is archived whole once it has completely expired, so the hot store keeps it for up to 24 more hours.
- Old rows that arrive later for an already-archived day (offline replay and the like) are written to a `.late-<timestamp>.jsonl.gz` delta block before deletion — nothing is lost either.
- When the archive threshold is later than the retention window, the retention window wins (it is the hard cap; data reaching it must be archived first). With archiving off (`storage.archiveAfterDays = 0`) the sweep goes back to deleting directly in batches per the retention window.
- Archiving pages 5 000 rows at a time and yields to the event loop between pages, with gzip on the thread pool: ingestion writes and health probes keep running while a large day is archived.

### Archive file format

One file per day block: `daq_samples-<YYYY-MM-DD>.jsonl.gz` (UTC day), one raw record JSON per line. `manifest.json` records each block's `kind`, `dayStartMs` / `dayEndMs`, `cutoffMs`, `file`, `rows`, `bytes`, `sha256` and `createdAt`; the write order is file, then manifest, then delete, and a failure at any step keeps the source data. A dry run returns the plan only and writes nothing.

## Retention of other data

The main store is also swept (every 24 hours; disable with `retention.disabled` or `AW_RETENTION_DISABLED`): messages 30 days, `audit_log` 90 days, `approval_history` 180 days, `analysis_reports` and optimizer runs 365 days; agent memory `memory.expire_days` 180 days, session memory 14 days. These are defaults — adjust them to your compliance requirements.

## Backups

`backups/` takes an automatic backup every 24 hours (first run 2 minutes after startup) and keeps 7 (`backup.interval_hours`, `backup.keep`; `backup.disabled` or `BACKUP_DISABLED` turns it off): `workshop.sqlite`, `users.sqlite` and `daq-timeseries.sqlite` are copied after a WAL checkpoint, top-level JSON files are copied flat, object-store subtrees are copied whole.

## Logs

The desktop appends the backend's stdout/stderr to `<home>/logs/desktop-server.log` (by default only requests of ≥800 ms and 5xx responses; set `AW_API_LOG_ALL=1` for everything); in CLI / Web form the logs are JSON lines on stdout, and the runtime environment decides where they go.

## Management and troubleshooting

The Data storage & archive/cleanup panel on the settings page shows usage and runs archive and cleanup (with dry run); the administrator endpoints:

| Method | Path | Purpose |
|---|---|---|
| GET | `/api/workshop/storage/summary` | Usage: time-series rows and size, per-directory sizes, archives and cache, effective settings |
| POST | `/api/workshop/storage/archive` | Archive: `{ olderThanDays?, dryRun?, maxDays?, vacuum? }` |
| POST | `/api/workshop/storage/cleanup` | Cleanup: `{ dryRun?, cacheRetentionDays?, keepExports?, archiveRetentionDays? }` |
| POST | `/api/workshop/storage/maintenance` | Archive + cleanup + usage in one call: `{ dryRun?, olderThanDays?, maxDays? }` |

```bash
# Dry run: see which day blocks would be archived, nothing written or deleted
curl -X POST http://localhost:3001/api/workshop/storage/archive \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"dryRun":true,"olderThanDays":30}'
```

When a sample count looks wrong, compare three places first: the time-series row count in `GET /api/workshop/storage/summary`, `samplesStored` in `GET /api/workshop/daq`, and whether an archive or cleanup just ran (the cumulative figure drops with deletions).

## Acceptance

The persistence basis was verified on the live desktop: with acquisition running, the app was silently upgraded and restarted, and the cumulative sample count was restored from the time-series store and matched the row count; old samples, channels, bindings, recipe batches, HITL history and logs stayed queryable across restarts (see the changelog for v0.38.2 / v0.38.3). Automated regression: `tests/r68-daq-persisted-samples-total.test.ts`, `tests/r69-storage-archive-before-retention.test.ts`, `tests/r66-storage-maintenance.test.ts`.
