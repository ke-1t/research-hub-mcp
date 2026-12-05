# Provider coverage and conditions

Use this server for individual, authorized lookups. Public access does not grant a license to archive, republish, or train on content. Check the terms that apply to your use, preserve attribution, and consider whether your MCP client stores or sends the results to another service. Research Hub writes no results to disk.

| Source | Input sent and access | Limits and reuse |
| --- | --- | --- |
| Publisher's RSS or Atom feed | The client provides an authorized public HTTPS feed URL. Research Hub requests it directly with no account. | Up to 10 entries, up to 1,200 characters of plain text per entry, and up to three validated redirects. Feed syndication and downstream use depend on the publisher's terms. |
| Hacker News | Item ID sent to the official public Firebase API. | Up to 20 replies and depth 3. Deleted and dead rows omit text. A story that links off-site does not fetch that page. [Official Hacker News API](https://github.com/HackerNews/API) |
| Algolia HN Search | Search query and page sent to the documented public HN Search API. | Up to 10 story results per page. Follow the provider's per-IP limits and stop on a rate-limit response. Content retains its original rights. [HN Search API](https://hn.algolia.com/api) |
| Bluesky | Post identifier, author handle/DID, or account search query sent to the official public AppView. | One post with up to 20 replies and depth 3, one author page of up to 10 feed entries, or up to 10 account candidates. Image and video URLs are references only. [Official API](https://endpoints.bsky.app/) · [Rate limits](https://bsky.network/docs/rate-limits/) · [Bluesky Terms of Service](https://bsky.social/about/support/tos) |

## Bluesky author feed

The reader checks the public profile by handle or DID, then requests one `app.bsky.feed.getAuthorFeed` page by that DID using the cached `public.api.bsky.app` host. Both requests are anonymous. The reader preserves AppView order and returns the author's original top-level posts. It skips reposts, replies, and pinned placements, with counts in `excluded`. The `limit` applies to examined feed entries. `candidates_returned` counts the entries that AppView supplied and `posts_returned` counts the posts retained.

For another page, pass the exact `next_cursor` as `cursor` for the same author. The reader accepts the UTC timestamps currently returned by public AppView and sends them without conversion. A malformed cursor returns a tool error. `has_more` is true when AppView supplies a continuation, including on a page with no eligible posts. A null `next_cursor` ends the observed traversal. An empty page cannot establish whether a well-formed timestamp was stale. The index may change between calls.

A valid page with no matching posts returns `empty`. A post hidden by a visibility label is omitted and counted in `excluded.unavailable`, with page status `partial`. A profile that AppView reports missing returns `not_found`. Logged-out restrictions and access refusals, including accounts reported suspended or deactivated, return `upstream_denied`. AppView may silently omit deleted or otherwise unavailable posts. A missing entry or empty page cannot establish deletion. A provider HTTP status, including 404 or 410, is retained when available.

The reader honors AppView's `!hide` and `!no-unauthenticated` labels. Bluesky does not publish a numeric limit for the cached public AppView. Make occasional lookups and pause on HTTP 429. The reader does not retry automatically. Content remains subject to the author's rights. [Visibility preferences](https://bsky.network/docs/about-bluesky-content/visibility-preferences/) · [API hosts and auth](https://bsky.network/docs/api-directory/) · [Rate limits](https://bsky.network/docs/rate-limits/) · [Terms](https://bsky.social/about/support/tos)

### Bluesky account search

`search_bluesky_actors` sends one anonymous request to `app.bsky.actor.searchActors` for up to 10 candidates. It preserves AppView's ranking, excludes entries hidden by visibility labels, and returns the indexed DID, handle, display name and profile URL. A reserved `handle.invalid` value is returned as a null handle. Use the DID for a subsequent author lookup. The provider can return approximate matches. A result is a candidate and carries no identity verification. The search covers accounts and returns a single bounded page.

## Retrieval errors

The server rejects non-public addresses and credential-bearing URLs in the feed path. MCP marks failed calls as errors. When a reader supplies a structured error, `error.kind` explains the failure and `error.upstream_status` gives the upstream HTTP status when available.

| Error | Meaning |
| --- | --- |
| `invalid_input`, `unsafe_url` | The supplied input is outside the tool's accepted schema or access boundary. |
| `not_found`, `thread_unavailable` | The selected source did not supply the item or thread for this request. |
| `upstream_denied`, `rate_limited` | The provider declined access or applied a rate limit. Follow its published conditions before making more requests. |
| `timeout`, `invalid_upstream_response`, `upstream_error` | The request exceeded its time limit or the provider returned an unusable response. |

A reply tree may include per-item unavailability reasons. Preserve those when reporting results.

## Scholarly metadata

| Source | Access | Coverage |
| --- | --- | --- |
| [Crossref REST API](https://www.crossref.org/documentation/retrieve-metadata/rest-api/) | Anonymous public pool over HTTPS. The server sends the search terms or exact DOI. | One relevance-ranked batch of up to 10 records, or one DOI. Includes deposited publication dates and reported update relations when available. |
| [Europe PMC Articles REST API](https://europepmc.org/RestfulWebService) | Public HTTPS requests. The server sends the keywords or PMID. | Up to 10 first-page matches from `SRC:MED`, or an exact PMID. Keyword search matches all supplied words and uses Europe PMC's own index and ranking. |

Each process runs one request at a time per provider and spaces starts for Crossref and Europe PMC by at least 1.1 seconds. On a 429 the reader reports `rate_limited` and pauses that provider locally using `Retry-After`, or for one minute when no usable header is supplied. Calls are never retried automatically. Use individual lookups and respect the [Crossref public-pool limits](https://www.crossref.org/documentation/retrieve-metadata/rest-api/rest-api-rate-limits/) and [Europe PMC API terms and privacy notice](https://europepmc.org/RestfulWebService).

Search returns `empty` for a validated zero result, `partial` for missing or invalid records, an identity conflict, or a source failure alongside another result, and `error` if every selected source failed. Within a group, author names, available dates, and editorial notices remain attributed to the reporting source. `unknown` means no applicable editorial status was observed. A retraction notice issued by a record and a retraction of the record have different directions.

An exact PMID lookup can return `unsupported_record` for a book record outside this reader's scope.

The reader selects citation fields and editorial notices from Europe PMC's core response and omits abstracts, full text, PDFs and full-text links. Europe PMC's first publication date can be inferred by the provider from a partial date. Preserve the separately labeled journal issue date and avoid using a provider-inferred day as an exact source date. Use `source_url` for attribution and check the [Europe PMC copyright notice](https://europepmc.org/Copyright) and [Crossref metadata terms](https://www.crossref.org/documentation/retrieve-metadata/) before storing or sharing results.

### arXiv coverage

The opt-in adapter uses the [official arXiv Atom API](https://info.arxiv.org/help/api/user-manual.html). It sends the search phrase or arXiv ID. Search matches titles. To continue, pass `sources[0].next_start` as `arxiv_start` for the same query. Offset pages reflect a changing index, so records may shift or repeat. The reader supports offsets up to 1,000. A short page with expected records is `partial` and provides no continuation offset. A page at or beyond the reported end is `empty`.

The base ID identifies the preprint and results preserve the returned version. A versioned lookup checks the exact edition. The response reports the DOI when present and keeps published and updated dates separate. An unreported date remains absent. Editorial status is unknown. The [arXiv terms](https://info.arxiv.org/help/api/tou.html) make descriptive metadata available under CC0. The reader omits abstracts, article text, and PDFs. The paper itself has a separate license. Cite `source_url` for the edition you used.

Enable arXiv on a single controlled reader with `RESEARCH_HUB_ARXIV_ENABLED=1`. The reader serializes its own requests and waits at least 3.1 seconds after each request finishes. arXiv applies the one-connection and three-second limits jointly across the machines you control and across its legacy APIs, OAI-PMH, and RSS. Coordinate all other clients with the reader to meet those limits.

Issue arXiv lookups sequentially. The 15-second deadline for a call includes time in the local queue. A call may return `timeout` before any request is sent when earlier calls use up that time.
