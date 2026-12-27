# Connection protocol and channel binding

This page is the complete order of operations for connecting a line and handing it to agents: connectivity preflight → create the line → create DAQ/DCW nodes → start acquisition → product and recipe → governed dispatch → create and bind a channel → agent bindings and grants → stop and tear down. Every request body comes from a recorded run on 2026-12-08 against an isolated instance plus the five-protocol simulator, with only addresses, ports and names replaced by placeholders; the device layer is a simulator, so this is not physical HIL or production approval.

The protocol matrix, byte order and structured decoding are in [Six protocols for DAQ and DCW](./daq-protocols.md); ranges, step limits and read-back grading are in [DCW read/write](./dcw-read-write.md); the permission model is in [Line-level permissions](./line-permissions.md).

## Scope and conventions

- `$API` is the instance base URL and `$TOKEN` is the `data.token` returned by login; every request carries `Authorization: Bearer $TOKEN`. The response envelope is `{code, message, data}` and `code` `0` means success.
- Creating lines and nodes and changing how a node is connected are `admin`-only; re-binding a line and switching a channel's mode are limited to the channel owner or an administrator. Step 10 covers granting a regular user.
- Private and loopback addresses are constrained by the SSRF guard: `test-driver` needs the server-side switch `AW_TEST_DRIVER_ALLOW_PRIVATE=1` to reach a private target (the `allowPrivateHost` in the request body is overridden by the server); an HTTP data source without `allowPrivateHost` keeps the legacy allow behaviour, an explicit non-`true` value rejects private targets, and the global switch is `AW_ALLOW_PRIVATE_OUTBOUND=1`. Both switches are for isolated test instances only.
- The 11 steps on this page are verified step by step by `scripts/onboarding/verify-protocol-doc.mjs`: it replays every step against an ownership-proven simulator and asserts the HTTP status, envelope `code` and key fields. When an interface change makes the page stale, that script fails and names the step.

```bash
curl -s $API/api/health
# {"code":0,"data":{"status":"ok","daq":{"degraded":false,"mqttOnline":true,"tsdbOnline":true},...}}

curl -s -X POST $API/api/users/login -H "Content-Type: application/json" \
  -d '{"email":"admin@example.com","password":"<password>"}'
# data.token is $TOKEN
```

## Driver configuration at a glance

A device usually gets a pair of nodes: the process value (PV) becomes a DAQ node and the setpoint (SP) becomes a DCW node. Each carries its own `driverConfig`; the keys per protocol are below (`/` means pick one).

| Protocol | `driver` | DAQ node `driverConfig` | DCW node `driverConfig` | DCW read-back (optional) |
|---|---|---|---|---|
| Modbus TCP | `modbus-tcp` | `host` `port` `unitId` `register` `registerType` `dataType` `byteOrder` | same, with `register` pointing at the setpoint register | built in (same-address read after write) |
| Modbus RTU | `modbus-rtu` | same as above, `port` points at the serial gateway | same | built in |
| OPC UA | `opcua` | `endpoint` `nodeId` | same, with `nodeId` pointing at a writable node | built in |
| MQTT | `mqtt` | `host` `port` `topic` `jsonPath` | `host` `port` `topic` plus `jsonKey` or `jsonTemplate` | `readTopic` `readJsonPath` |
| HTTP | `http` | `url` `jsonPath` | `url` (a JSON body is POSTed to it) | `readUrl` `readJsonPath` |

```text
modbus-tcp  {"host":"192.168.1.10","port":502,"unitId":1,"register":40001,"registerType":"holding","dataType":"float32","byteOrder":"big"}
modbus-rtu  {"host":"192.168.1.11","port":502,"unitId":2,"register":40001,"registerType":"holding","dataType":"float32","byteOrder":"big"}
opcua       {"endpoint":"opc.tcp://192.168.1.20:4840","nodeId":"ns=2;s=Line1.Oven.TempSP"}
mqtt(write) {"host":"192.168.1.30","port":1883,"topic":"plant/line1/oven/sp","jsonKey":"setpoint"}
mqtt(read)  {"host":"192.168.1.30","port":1883,"topic":"plant/line1/oven/pv","jsonPath":"data.temp"}
http(write) {"url":"http://192.168.1.40/api/valve/sp","jsonPath":"value"}
http(read)  {"url":"http://192.168.1.40/api/valve/pv","jsonPath":"value"}
```

## Step 1: connectivity preflight

Test the driver directly before creating nodes (no node involved). Only the `admin` and `editor` roles may call it. A failed connection still returns HTTP 200 with `code` `0`; look at `data.test.ok`.

```bash
curl -X POST $API/api/workshop/daq/test-driver \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"driver":"modbus-tcp","driverConfig":{"host":"192.168.1.10","port":502,"unitId":1,"register":40001,"registerType":"holding","dataType":"float32","byteOrder":"big"}}'
# ok:      {"code":0,"data":{"test":{"ok":true,"message":"连接成功,读取 40001 = 150.0","sampleValue":150.0,"latencyMs":16}}}
# failed:  {"code":0,"data":{"test":{"ok":false,"message":"Modbus 连接失败: connect ECONNREFUSED ..."}}}
```

## Step 2: create the line

```bash
curl -X POST $API/api/workshop/dcw/lines \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"Coating line 1","description":"coating line no. 1","simulated":true}'
# data.line.id is $LINE_ID
```

- `simulated` defaults to `false` when omitted; a simulated acceptance line must pass `true` explicitly.
- A non-`admin` caller gets 403 `FORBIDDEN_ROLE`.

## Step 3: create DAQ and DCW nodes

DAQ node (process value):

```bash
curl -X POST $API/api/workshop/daq \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"Oven temperature PV","lineId":"'$LINE_ID'","driver":"modbus-tcp","templateRef":"daq-temp-tc","unit":"℃","min":0,"max":250,"decimals":1,"intervalMs":1000,"semantics":"actual oven temperature","driverConfig":{"host":"192.168.1.10","port":502,"unitId":1,"register":40003,"registerType":"holding","dataType":"float32","byteOrder":"big"}}'
# data.node.id is $DAQ_ID
```

DCW node (setpoint):

```bash
curl -X POST $API/api/workshop/dcw \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"Oven temperature SP","lineId":"'$LINE_ID'","driver":"modbus-tcp","templateRef":"dcw-temp-sp","unit":"℃","min":100,"max":200,"decimals":1,"stepLimit":2,"holdIntervalMs":30000,"semantics":"oven temperature setpoint","driverConfig":{"host":"192.168.1.10","port":502,"unitId":1,"register":40001,"registerType":"holding","dataType":"float32","byteOrder":"big"}}'
# data.node.id is $DCW_ID
```

- `templateRef` is required. The built-in DAQ template keys are `temp-tc`, `pressure-tx`, `tension-cell`, `line-encoder`, `vision-cam`, `power-meter`, `thickness-scan` and `ccd-image`; the DCW ones are `temp-sp`, `speed-sp`, `tension-sp` and `pressure-sp`, referenced as `daq-<key>` or `dcw-<key>`. A template does not restrict the driver; it only supplies default unit, range, warning thresholds and semantics.
- A node with a `lineId` must declare `driver` explicitly, otherwise 400: the default would be the fake `mock` driver. For a demo node pass `driver:"mock"` explicitly.
- `unit` must not be empty; use `"-"` for a dimensionless signal.
- When a DCW node omits `stepLimit` it gets `max(10^-decimals, 2% of the range)`: a 100~200 range with 1 decimal defaults to `2`. Omitting `holdIntervalMs` means no hold heartbeat; `writeLockSeconds` defaults to `60`.
- A DAQ node with an unknown `driverConfig` key is rejected with 400 and the list of allowed keys; DCW nodes do not validate unknown keys yet, so a misspelled key is silently ignored — check against the table above (see known limitations).
- After creation, changing `driver`, `driverConfig`, ranges, step limits and similar fields is likewise `admin`-only (403 `DAQ_CONFIG_ADMIN_ONLY` or `DCW_CONFIG_ADMIN_ONLY`).

## Step 4: start acquisition

```bash
curl -X POST $API/api/workshop/daq/controller \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"action":"start"}'
# data.controller: running / nodesOnline / samplesStored(cumulative in the time-series store, survives restarts) / samplesStoredSession(this run) / dropped

curl -s "$API/api/workshop/daq/$DAQ_ID/samples?bucketMs=1000&limit=5" -H "Authorization: Bearer $TOKEN"
# data.points: [{"at":1796662366000,"avg":149.5,"min":149.5,"max":149.5,"cnt":1},...]
```

A DAQ node samples only **inside the active batch window of its own line**: with the acquisition controller running but the line not started, the node is `offline` with no `lastError` and empty samples. That is not a driver failure; data appears by itself once the line is started in step 6. Nodes without a line do not sample. MQTT uses a persistent subscription and is likewise stored only after the line starts.

## Step 5: product and recipe

```bash
curl -X POST $API/api/workshop/dcw/products \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"NCM811 cathode sheet","lineId":"'$LINE_ID'"}'
# data.product.id is $PRODUCT_ID

curl -X POST $API/api/workshop/dcw/recipes \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"Baseline recipe v1","productId":"'$PRODUCT_ID'","lineId":"'$LINE_ID'","params":[{"nodeId":"'$DCW_ID'","value":150,"min":100,"max":200,"stepLimit":2}],"daqWindows":[{"nodeId":"'$DAQ_ID'","min":140,"max":160}]}'
# data.recipe.id is $RECIPE_ID (data.recipe.version starts at 1)
```

Each DCW node's `min`, `max` and `stepLimit` in `params` are the recipe-layer bounds, intersected with the node layer under the safety rules; `daqWindows` is the monitoring window for that DAQ node while the batch runs, and leaving it raises an alarm.

## Step 6: start the line and read back

```bash
curl -X POST $API/api/workshop/dcw/lines/$LINE_ID/start \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"recipeId":"'$RECIPE_ID'"}'
# data.run.ackSummary: {"verified":3,"unverified":2,"failed":0,"total":5}

curl -s $API/api/workshop/dcw/lines/$LINE_ID -H "Authorization: Bearer $TOKEN"     # data.state: active / runId / taggedSamples
curl -X POST $API/api/workshop/dcw/$DCW_ID/read -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{}'
# data.read: {"ok":true,"value":150,"raw":150,...}
```

- Starting the line dispatches every recipe parameter; each parameter gets a receipt in `data.run.results` with an `ack` of one of three levels: `readback-verified` (an independent read-back matched), `transport-ack` (an MQTT publish only got the broker's acknowledgement), `echo-ack` (the HTTP write response echoed the value, which is not an independent read).
- If none of the parameters could be delivered the call returns 409 `LINE_START_FAILED` and stops the line automatically; it never pretends to be running.
- Read-back differs per protocol: Modbus and OPC UA nodes return a value from `read`; an MQTT node needs `readTopic` and an HTTP node needs `readUrl`, otherwise `data.read.ok` is `false` and batch writes are verified as `unverified`.
- MQTT and DCW-over-HTTP nodes that only have a transport-level receipt suspend their hold heartbeat (`holdBlocked: true`) when `holdIntervalMs` is set, until `holdObserve.daqId` points at a DAQ node on the same address to confirm the effect from the process value. Leave it empty if no hold is needed.

## Step 7: governed dispatch

Once the line runs you can write a setpoint directly; every dispatch passes through the same write throat:

```bash
curl -X POST $API/api/workshop/dcw/$DCW_ID/write \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"value":152}'
```

```json
{"code":0,"message":"ok","data":{"outcome":{"ok":true,"raw":152,"readback":152,"ack":"readback-verified","message":"写入并回读一致:152 → raw 152,回读 152(标定后物理值 152)","attemptId":"wat-...","anchorId":"anc-..."}}}
```

Rejections are decided in the order below; the first match is returned:

| HTTP | `code` | Trigger |
|---|---|---|
| 400 | `VALIDATION_ERROR` | `value` is not a finite number |
| 403 | `LINE_FORBIDDEN`, `LINE_READONLY` | no grant for the line, or read-only only |
| 400 | `NODE_RANGE_EXCEEDED`, `RECIPE_LIMIT_EXCEEDED`, `PARAM_LIMIT_EXCEEDED`, `PRODUCT_LIMIT_EXCEEDED` | outside the bounds of the node, recipe, parameter-map or product layer (the layers are intersected) |
| 409 | `STEP_LIMIT_EXCEEDED` | the change is larger than `stepLimit`; the message names whether the limit comes from the node or the recipe |
| 409 | `EXPLORATION_SAFE_STEP_REQUIRED` | an exploration step on a node whose step limit was explicitly disabled (`stepLimit: null`) |
| 429 | `WRITE_INTERVAL_NOT_ELAPSED` | less than 60 seconds since the last **value-changing successful write** |
| 429 | `WRITE_FREQUENT` | inside the hold window (observable only when `writeLockSeconds` is greater than 60) |

The 60-second write interval counts from recipe delivery: writing the same node by hand right after the line starts is rejected with 429, and the message gives the remaining seconds. The identifiability gate is a separate check: repeating an excitation of the same amplitude on the same node within its suggested window makes the agent tool return a「可辨识性门禁」explanation and advise waiting.

## Step 8: create and bind a channel

A channel is the container for agent work. A channel bound to a line uses `production_line_integrated` mode and gets the line's industrial tools; a generic channel without a line uses `generic` mode and cannot use the industrial line tools.

Instantiate a template (recommended; ships a full team):

```bash
curl -X POST $API/api/workshop/channel-templates/chtpl-generic-optimize-default/instantiate \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"Coating line 1 optimization team","channelMode":"production_line_integrated","bindLineId":"'$LINE_ID'","controlPolicy":"hitl_governed"}'
# data.channelId is $CHANNEL_ID; data.agents lists the member instances (with role)
```

Create directly (ships one lead):

```bash
curl -X POST $API/api/workshop/channels \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"Coating line 1 duty team","channelMode":"production_line_integrated","lineId":"'$LINE_ID'","leadAgent":{"name":"Duty lead","harness":"claude"}}'
# data.channelId / data.leadAgentId
```

- `leadAgent.harness` is an `id` returned by `GET /api/workshop/harnesses`, for example `mock` (an in-process script for integration runs) or a configured real engine such as `claude`, `opencode` or `codex`.
- When `lineId` is given, `channelMode` defaults to `production_line_integrated`. Binding a line requires at least read-only access to it for the caller, otherwise 403 `LINE_FORBIDDEN`; an unknown line returns 404.
- Binding or re-binding a line does **not** change the channel mode: a channel created as `generic` and then bound to a line is still a generic channel, and calling the industrial line tools returns `PROFILE_DENIED` until the mode is patched.
- The template catalogue is `GET /api/workshop/channel-templates` (built-in templates plus user-saved ones; `chtpl-generic-optimize-default` is the general closed-loop optimization team).

Re-bind the line and switch mode:

```bash
curl -X PUT $API/api/workshop/channels/$CHANNEL_ID/line -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"lineId":"'$LINE_ID'"}'          # {"lineId":null} unbinds
curl -X PATCH $API/api/workshop/channels/$CHANNEL_ID -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"channelMode":"generic"}'        # patch back to production_line_integrated to restore
```

Bind products (a session on an integrated line must pick a bound product):

```bash
curl -s $API/api/workshop/channels/$CHANNEL_ID/products -H "Authorization: Bearer $TOKEN"
# {"channelId":"...","productIds":[],"revision":0}
curl -X PUT $API/api/workshop/channels/$CHANNEL_ID/products \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"expectedRevision":0,"productIds":["'$PRODUCT_ID'"]}'
# revision becomes 1 on success
```

- A stale `expectedRevision` returns 409 `CHANNEL_PRODUCT_BINDING_STALE`; read again and resubmit.
- The product must belong to the channel's line, otherwise 400 `CHANNEL_PRODUCTS_LINE_MISMATCH`.
- Starting a session while no product is bound returns 400 `SESSION_PRODUCT_REQUIRED`.

## Step 9: agent bindings

Bindings decide which agent instance in the channel may read which node and operate which recipe. `agentId` is the **channel member instance id** (the `id` of each item of `GET /api/workshop/channels/$CHANNEL_ID/agents`), not an agent template id.

```bash
curl -s $API/api/workshop/channels/$CHANNEL_ID/agents -H "Authorization: Bearer $TOKEN"
curl -X POST $API/api/workshop/agent-tools/bindings -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"agentId":"'$AGENT_ID'","nodeId":"'$DAQ_ID'","kind":"daq","mode":"auto"}'
curl -X POST $API/api/workshop/agent-tools/bindings -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"agentId":"'$AGENT_ID'","nodeId":"'$DCW_ID'","kind":"dcw","mode":"manual"}'
curl -X POST $API/api/workshop/agent-tools/bindings -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"agentId":"'$AGENT_ID'","nodeId":"'$RECIPE_ID'","kind":"recipe","mode":"manual"}'
curl -X PATCH $API/api/workshop/agent-tools/bindings/$BINDING_ID -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"mode":"auto","confirm":true}'
```

- `kind` has four values: `daq` (read a DAQ node), `dcw` (per-point write authorization), `recipe` (operate one recipe; `nodeId` is the recipe id) and `line-recipe` (manage every recipe of the line; `nodeId` is the line id).
- A DAQ binding can be `auto` from the start. The three write bindings `dcw`, `recipe` and `line-recipe` are **always created `manual`**: `mode:"auto"` in the request is not an error but is ignored, and the response carries `modeForced:"manual"` plus a `notice`.
- Switching a write binding to `auto` afterwards requires `confirm:true`, otherwise 400 `MODE_CONFIRM_REQUIRED`. `manual` means every dispatch needs human approval; the approval entry points are `GET /api/workshop/agent-tools/approvals` and `POST /api/workshop/agent-tools/approvals/<id>/decide` (body `{"approved":true,"comment":"..."}`).
- When the channel is bound to a line, the node must belong to that same line, otherwise 403 `LINE_SCOPE_MISMATCH`. `DELETE /api/workshop/agent-tools/bindings/<id>` removes a binding.

## Step 10: line grants

Self-registration is closed by default (403 `REGISTRATION_CLOSED`); an administrator creates accounts and then grants lines one by one on the permissions page or through the API:

```bash
curl -X POST $API/api/users -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"name":"operator-wang","email":"wang@example.com","password":"<initial password>","role":"user","status":"active"}'
curl -X PUT $API/api/workshop/permissions -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"userId":"'$USER_ID'","grants":[{"lineId":"'$LINE_ID'","mode":"operate"}]}'
# revoke: {"userId":"...","grants":[{"lineId":"...","mode":null}]}
```

- Three states: none (the line's data never leaves the server), `readonly` (read DAQ only) and `operate` (dispatch and operate).
- Only `admin` is unconstrained by grants; `editor` is bound by line grants exactly like a regular user. Without a grant, writing a setpoint returns 403 `LINE_FORBIDDEN`; with `readonly` only, 403 `LINE_READONLY`.
- Even with `operate`, a regular user cannot create lines or nodes or change connection parameters.
- Any signed-in user can create a channel **without** a line; binding a line requires access to it.

## Step 11: stop and tear down

```bash
curl -X POST $API/api/workshop/dcw/lines/$LINE_ID/stop -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" -d '{}'
# tear down in dependency order: bindings → channels → recipe → product → DCW nodes → DAQ nodes → line
curl -X DELETE $API/api/workshop/agent-tools/bindings/$BINDING_ID -H "Authorization: Bearer $TOKEN"
curl -X DELETE $API/api/workshop/channels/$CHANNEL_ID -H "Authorization: Bearer $TOKEN"
curl -X DELETE $API/api/workshop/dcw/recipes/$RECIPE_ID -H "Authorization: Bearer $TOKEN"
curl -X DELETE $API/api/workshop/dcw/lines/$LINE_ID -H "Authorization: Bearer $TOKEN"
```

After the line stops its nodes go `offline` and the acquisition window closes. Deleting a recipe keeps historical batches and tagged samples (the `dataRetention` field in the response says what was kept); the write journal and closed batch records are retained by design and are not removed with the nodes.

## Troubleshooting

| Symptom | Cause | Fix |
|---|---|---|
| Node `offline`, no `lastError`, empty samples | the line has no active batch; acquisition is gated | start the line first; acquisition resumes by itself |
| `test-driver` returns 200 but `test.ok` is `false` | connection failed; the reason is in `message` | check address, port, register and byte order |
| Start returns 409 `LINE_START_FAILED` | none of the parameters could be delivered | check the DCW nodes' `driverConfig` and the devices |
| Write returns 429 `WRITE_INTERVAL_NOT_ELAPSED` | under 60 seconds since the last effective write (recipe delivery included) | wait the number of seconds given in the message |
| Write returns 409 `STEP_LIMIT_EXCEEDED` | the change exceeds the step limit | approach in several steps, or have an administrator adjust the limit |
| `read` returns `ok:false` (MQTT, HTTP nodes) | no `readTopic` or `readUrl` configured | add a read-back channel, or accept the `unverified` verdict |
| A write binding comes out as `manual` | write bindings default to human approval | switch it with a PATCH carrying `confirm:true` |
| Session returns 400 `SESSION_PRODUCT_REQUIRED` | the integrated channel has no bound product | do the product binding in step 8 first |
| An industrial tool returns `PROFILE_DENIED` | the channel is in `generic` mode | bind the line and switch to `production_line_integrated` |

## Known limitations

- DCW node creation does not validate unknown `driverConfig` keys (DAQ nodes do). Check every key against the table; a misspelled key will not raise an error.
- The `controlPolicy` passed to template instantiation is stored in the channel's hybrid profile and is not echoed by `GET /api/workshop/channels/<id>`.
- `PATCH`ing a channel to `production_line_integrated` succeeds even without a bound line; bind the line afterwards.
- The recorded evidence on this page comes from a simulator; cutting a physical line over still needs a maintenance window, a read-only soak and an emergency-stop acceptance, see [Line integration](./line-integration.md).
