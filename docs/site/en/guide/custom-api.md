# Custom API integration (Postman-style interface)

A custom API lets an agent call an external database or business REST endpoint through one standard input contract (as opposed to the built-in `daq_query` history tool). An administrator defines the endpoint in the Data Management page the way they would fill in Postman: method, URL, headers, body and a parameter table, with the parameters the agent must supply on each call clearly separated from the ones that are hard-wired. The agent only needs the tool name `custom_api_query` and its agent params; fixed params such as auth tokens or a tenant id are attached by the platform and are neither visible nor overridable by the agent.

Entry point: Data Management `/data` → the **Custom API** tab (the tab is not a URL parameter; click it). Definitions live in `<data dir>/custom-apis.json` (atomic writes, kept across restarts).

## Fixed params vs agent params

Every row of the parameter table has a source:

| Source | Who supplies the value | Typical use | Visible to the agent |
|---|---|---|---|
| Fixed | Hard-wired by the administrator; the platform attaches it on every request | Auth headers, tenant id, fixed query conditions | No; passing or overriding it is rejected (`API_PARAM_FIXED`) |
| Agent | Passed by the agent on each call, following the schema | Time range, equipment id, body fields | Yes: name, location, type, required, default, enum, description |

Each parameter has a name, a location (query / path / header / body / form), a type (string / number / boolean / date), required, default, enum and description. A fixed param must have a value and can only sit in query / path / header; agent params in body / form are referenced from the body template. An agent param that was never declared is rejected (`API_PARAM_UNKNOWN`), not silently ignored.

## Configuring an API source

| Field | Notes |
|---|---|
| Method | GET / POST / PUT / PATCH / DELETE; GET cannot carry a body |
| Base URL + path | `{name}` placeholders in the path are filled from path params; a missing one is rejected (`API_PATH_PARAM_MISSING`) |
| Parameters (Postman-style) | See above; up to 80 |
| Headers | JSON object; values may use <span v-pre>`{{SECRET:REF}}`</span> to reference a credential, never plaintext |
| Auth | none / bearer (`Authorization: Bearer <token>`) / header (custom header name, default `X-Api-Token`); the token comes from the credential reference |
| Body type | none / JSON / Form (x-www-form-urlencoded) / Multipart |
| JSON body template | JSON; <span v-pre>`{{param}}`</span> is filled from agent params, a missing one is rejected (`API_BODY_PARAM_MISSING`) |
| Timeout / max response | Default 15 000 ms (1–60 s) and 8 MiB (1 KiB–32 MiB) |
| Response format and dataPath | auto / json / csv / text; `dataPath` is the dot-path to the rows array in a JSON response |
| Output fields | Up to 100: name, path (dot-path, `[*]` supported), type, unit, description, aggregate |
| Description | Injected into the agent as the tool/resource description — say what the endpoint returns and which questions it answers |
| Line binding (optional) | Members of channels bound to that line see the API read-only |

Credentials come only from environment variables or the credential store: <span v-pre>`{{SECRET:REF}}`</span> resolves in order from the environment variable `AW_SECRET_<REF>` (upper-cased, non-alphanumerics become `_`), the runtime credential store, then the legacy `secret.<name>` setting. If it cannot be resolved, the header is not sent at all, and an unresolved placeholder in a body template returns 400 — a placeholder is never sent as-is.

### Body types

- For GET the body type is fixed to none.
- JSON requires either a body template or at least one body param; `in=body` is only available with JSON.
- `in=form` params require Form or Multipart.

## Binding the API to an agent

Add a kind=api node binding to the agent in the session runtime (needs view-only or higher permission on the line); the platform injects the `custom_api_query` tool automatically. When the channel is bound to a line, every API of that line is read-only visible to the channel members. With no visible API the tool is removed from the tool surface. Management API: `POST /api/workshop/agent-tools/bindings` with `kind: 'api'`.

## The agent tool `custom_api_query`

| action | Returns |
|---|---|
| `list` | Visible APIs with their agent params, fixed-param locations and output fields (fixed values are not shown) |
| `describe` | The standard input contract of one API: method + URL, each agent param (location/type, required, default, enum, description), output fields and a call template |
| `stats` (default) | Per numeric output field: count / min / max / mean / std / p50 / p95 / first / last / Δ, plus sample rows |
| `rows` | Rows mapped through the output fields (`limit` default 20, max 50) |
| `raw` | Raw response text (`raw_max_chars` default 4000, max 20000); binary responses point to export |
| `export` | Writes the raw response to `<data dir>/api-exports/<exportId>/` with `mapped-rows.json` and a `manifest.json` (sha256) |

Tool params: `api_id`, `action`, `params` (agent param object), `limit`, `raw_max_chars`, `file_name`. Authorization is read-only: unbound, out-of-scope, disabled, private-host and invalid-param calls all fail closed.

### Input contract (describe)

The agent does not need the configuration page; one `describe` call returns the calling standard, for example:

```text
GET https://api.example.com/v1/lots?tenant=… (fixed)
Agent params: lot_no(query/string), required, description=lot number
Fixed params (1, do not pass): tenant(query)
Output: thickness=thickness(number,μm)  defect_rate=qc.defect_rate(number,%)
```

## Connectivity test and the request/response viewer

The **Connectivity test** on each API card only asks for the agent params; fixed params and auth headers are attached by the platform. Below it, the actual request (auth redacted) and the response are shown the Postman way: method + URL, request headers, fixed params, the agent params passed this time, the request body, response status / headers / body preview, and the statistics computed over the output fields. A non-2xx response is echoed as-is and does not count as a failed test. Endpoint: `POST /api/workshop/custom-apis/:id/test` (administrator).

## Outbound security boundary

- Only `http` / `https`; URLs with embedded credentials, `localhost` and `*.localhost`, loopback / private / link-local / reserved / multicast addresses are all rejected.
- Every DNS address of the host is resolved first; if any one of them is not public the whole target is rejected, and the connection is pinned to the validated address (DNS-rebinding protection).
- Redirects are re-validated hop by hop, at most 3; timeout 1–60 s, response body capped at 32 MiB.
- Optional egress proxy `HTTPS_PROXY` / `ALL_PROXY` (http CONNECT only); the proxy never changes target validation.

## Management API

| Method | Path | Permission |
|---|---|---|
| GET | `/api/workshop/custom-apis` | Signed-in |
| POST | `/api/workshop/custom-apis` | Administrator |
| GET | `/api/workshop/custom-apis/:id` | Signed-in |
| PATCH / DELETE | `/api/workshop/custom-apis/:id` | Administrator (delete also removes bindings pointing at it) |
| POST | `/api/workshop/custom-apis/:id/test` | Administrator, body `{ "params": { ... } }` |

```bash
# Connectivity test: pass agent params only
curl -X POST http://localhost:3001/api/workshop/custom-apis/api-1a2b3c4d/test \
  -H "Authorization: Bearer $TOKEN" -H "Content-Type: application/json" \
  -d '{"params":{"lot_no":"A-2026-1218"}}'
```

## Acceptance

Automated regression (`tests/r66-custom-api.test.ts`, `tests/r67-custom-api-interface.test.ts`) covers fixed params not overridable, undeclared params rejected, GET with a body rejected, form echo, the `describe` contract, the connectivity viewer and strict-egress rejection; the suite was re-run 10/10 on the live desktop before the v0.38.0 release. Real connectivity to an external public endpoint depends on the target service and is outside the platform's acceptance scope.
