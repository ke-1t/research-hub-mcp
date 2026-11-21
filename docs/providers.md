# Provider coverage and conditions

Use this server for individual, authorized lookups. Public access does not grant a license to archive, republish, or train on content. Check the terms that apply to your use, preserve attribution, and consider whether your MCP client stores or sends the results to another service. Research Hub writes no results to disk.

| Source | Input sent and access | Limits and reuse |
| --- | --- | --- |
| Publisher's RSS or Atom feed | The client provides an authorized public HTTPS feed URL. Research Hub requests it directly with no account. | Up to 10 entries, up to 1,200 characters of plain text per entry, and up to three validated redirects. Feed syndication and downstream use depend on the publisher's terms. |
| Hacker News | Item ID sent to the official public Firebase API. | Up to 20 replies and depth 3. Deleted and dead rows omit text. A story that links off-site does not fetch that page. [Official Hacker News API](https://github.com/HackerNews/API) |
| Algolia HN Search | Search query and page sent to the documented public HN Search API. | Up to 10 story results per page. Follow the provider's per-IP limits and stop on a rate-limit response. Content retains its original rights. [HN Search API](https://hn.algolia.com/api) |
| Bluesky | Post identifier, or handle and then post identifier, sent to the official public AppView. | Up to 20 replies and depth 3. Blocked and missing rows are reported without text. Use the provider's rate limits and respect the author's rights. Image and video URLs are references only. [Public thread API](https://docs.bsky.app/docs/api/app-bsky-feed-get-post-thread) · [Rate limits](https://docs.bsky.app/docs/advanced-guides/rate-limits) · [Bluesky Terms of Service](https://bsky.social/about/support/tos) |

## Retrieval errors

The server rejects non-public addresses and credential-bearing URLs in the feed path. MCP marks failed calls as errors. When a reader supplies a structured error, `error.kind` explains the failure and `error.upstream_status` gives the upstream HTTP status when available.

| Error | Meaning |
| --- | --- |
| `invalid_input`, `unsafe_url` | The supplied input is outside the tool's accepted schema or access boundary. |
| `not_found`, `thread_unavailable` | The selected source did not supply the item or thread for this request. |
| `upstream_denied`, `rate_limited` | The provider declined access or applied a rate limit. Follow its published conditions before making more requests. |
| `timeout`, `invalid_upstream_response`, `upstream_error` | The request exceeded its time limit or the provider returned an unusable response. |

A reply tree may include per-item unavailability reasons. Preserve those when reporting results.
