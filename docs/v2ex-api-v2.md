# V2EX API v2 node pages

## Contract

The optional read_v2ex_node_topics tool reads one page from the documented endpoint:

https://www.v2ex.com/api/v2/nodes/:node_name/topics?p=:page

It accepts one ASCII node name, a page from 1 through 1,000, and a local result limit from 1 through 10. The page parameter is sent explicitly. The tool returns only that provider page, does no keyword search, and does not infer that an empty page means the node has no matching topics.

The endpoint requires a Personal Access Token. Set RESEARCH_HUB_OSS_V2EX_TOKEN in the server process environment. The token is sent only in an Authorization: Bearer header. The tool sends one GET request, follows no redirects, retries nothing, and restricts authenticated transport to the exact V2EX HTTPS node-topic route with one bounded p parameter. Requests are spaced at least 6.1 seconds apart within one process; other clients sharing the IP are outside that pacing queue. The request deadline is 15 seconds.

A missing token returns not_configured. A malformed configured token returns invalid_configuration. HTTP 401 or 403 and the recognized expired-token response return upstream_denied; status 400 for the recognized expiry body is retained. Provider error bodies are not copied into output. HTTP 404 remains not_found, and throttling remains rate_limited.

## Scope and data limits

The API v2 reference documents Bearer authentication, the node-topic endpoint, and p paging. It does not define a complete successful response schema. Fixtures currently cover a success/result envelope and topic rows with an ID and title; content, reply count, creation time, author, and node identity are validated when supplied. Live response compatibility for this node endpoint has not been checked with an authorized PAT.

The existing anonymous tools remain separate: list_v2ex_topics reads a bounded hot or latest response, search_v2ex_recent_topics filters one latest response, and read_v2ex_topic reads one exact topic with a bounded flat-reply sample. Official latest and node Atom feeds remain available through read_rss_feed. The new route adds node-scoped API v2 page selection.

The V2EX API v2 page publishes a default limit of 600 requests per IP per hour. A separate older/general V2EX fair-use page publishes 120 per hour for its legacy API. This reader treats those statements as different scopes, spaces its own API v2 requests conservatively, and stops on throttling. The per-process queue cannot coordinate other clients or processes sharing the same IP.

A PAT is an account credential, not a documented read-only token. V2EX API v2 also documents authenticated write operations. This tool issues GET only and never creates or changes a token. Do not place a PAT in tool arguments, source control, or results; if it is exposed, revoke it at V2EX. Review current provider terms before storing or redistributing topic text.

## Current status checked 2026-12-08

The shared v1.16 release-candidate branch subsequently advanced from 6ba35b8 to e14b3af in four commits. The newer head includes unrelated article author and verification changes and extends the existing legacy topic reader deadline from 40 to 75 seconds. This candidate remains pinned to the requested 6ba35b8 base; review and reconcile those later candidate changes before release.

No real PAT was used and no V2EX API v2 live request was made. Fixture results establish local validation behavior only.

GitHub PR #16 was observed as open, draft, unmerged, and reported non-mergeable. Its remote head was codex/v1.1.0-v2ex-read at f38da998, while this local candidate reuses codex/research-hub-cd-20261208 from 1d33f53 and has not been pushed. The existing PR therefore does not yet contain this node-page candidate; its prior topic/replies scope still requires review against the three shipped legacy tools.

Official references: [V2EX API 2.0 Beta](https://www.v2ex.com/help/api) documents the node endpoint, page parameter, Bearer token, and 600-per-IP hourly default. [V2EX Personal Access Tokens](https://www.v2ex.com/help/personal-access-token) explains token handling. [V2EX legacy API fair-use guidance](https://www.v2ex.com/p/7v9TEc53) describes the separate legacy API policy. [GitHub PR #16](https://github.com/ke-1t/research-hub-mcp/pull/16).
