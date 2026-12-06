# V2EX reader: draft scope and conditions

This draft adds `read_v2ex_topic` to the local public reader. It does not change the existing eleven tool inputs or outputs.

## Scope

- Read exactly one topic by a positive numeric V2EX topic ID through `GET /api/v2/topics/:topic_id`.
- Optionally request one replies page through `GET /api/v2/topics/:topic_id/replies?p=:page`. The page is bounded to 1–1,000; at most 20 returned replies are included. If the replies request fails, the topic remains available with a `partial` result and a sanitized replies error.
- Requests use the fixed HTTPS origin `www.v2ex.com`, exact API v2 topic paths, pinned public DNS, a 15-second shared deadline, a 1 MiB response cap, and no redirect following. Production GET starts are spaced by at least 6.1 seconds per process using the shared provider pacing helper. The 15-second deadline includes queue waits; if there is not enough time left for the optional replies request, the topic is returned as `partial`.
- A 429 stops the current read. The process-local pacing helper observes `Retry-After` and applies its existing cooldown to later V2EX calls. There is no automatic retry. Per-process pacing cannot coordinate other clients sharing the same IP.
- Bearer requests fail closed when Node `NODE_DEBUG=http` or `NODE_DEBUG=https` would enable outgoing HTTP header logging. This guard affects authenticated requests only.
- Node latest and node feeds remain available through `read_rss_feed`. That feed path already covers the bounded recent topic sample, so this integration adds no overlapping node topics tool, node catalog, or node search.

The API 2.0 Beta reference documents the topic and replies paths, optional `p` parameter, Bearer authentication, and a default limit of 600 requests per IP per hour. It does not enumerate a complete success-body schema. This adapter validates the `success` / `result` envelope and the fields needed for its bounded output; live compatibility is unverified in this fixture-only change. It recognizes the documented expired-token body `{ "success": false, "message": "Token expired" }` without returning upstream messages.

## Credential handling

Set `RESEARCH_HUB_OSS_V2EX_TOKEN` in the server process environment. This change does not create accounts or tokens. Use a manually provisioned regular PAT where appropriate. V2EX documents that a regular token cannot create another token; the documentation does not establish that a PAT is read-only. This tool sends GET requests only, and callers must protect the PAT as an account credential. The token is sent only in an `Authorization: Bearer` header, never in the URL or tool result. Upstream response bodies and error messages are not copied into errors.

V2EX states that a PAT is fully visible only for ten minutes after creation and supports expirations up to 180 days. Store it in the local secret manager or process environment, not source control or MCP arguments, and revoke it through V2EX if exposed. [PAT guidance](https://www.v2ex.com/help/personal-access-token) · [API 2.0 Beta authentication and endpoints](https://www.v2ex.com/help/api)

## Provider limits and use

The API 2.0 Beta page currently gives a default of 600 requests per IP per hour and says response headers carry rate-limit values. The separate [V2EX API fair-use page](https://www.v2ex.com/p/7v9TEc53) shows a 120-per-hour default in its older/general API section. Treat those as distinct published references: this reader does not assume the older number overrides the current API v2 statement. Follow current V2EX policy, and stop on HTTP 429. This reader does not expose rate-limit headers; use it conservatively because other clients may share the IP and impose a lower combined budget.

The fair-use page encourages research and discourages using API output to populate commercial or personal websites. Keep the lookup for authorized research, cite V2EX, and check current provider rules and content rights before storing, sharing, or republishing topic or reply text. [V2EX API fair-use rules](https://www.v2ex.com/p/7v9TEc53) · [API 2.0 Beta](https://www.v2ex.com/help/api)
