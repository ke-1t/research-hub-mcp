# Provider coverage and conditions

Use this server for individual, authorized lookups. Public access does not grant a license to archive, republish, or train on content. Check the terms that apply to your use, preserve attribution, and consider whether your MCP client stores or sends the results to another service. Research Hub writes no results to disk.

| Source | Input sent and access | Limits and reuse |
| --- | --- | --- |
| Publisher's RSS or Atom feed | The client provides an authorized public HTTPS feed URL. Research Hub requests it directly with no account. | Up to 10 observed entries, up to 1,200 characters of plain text per entry, and up to three validated redirects. The optional literal filter scans only that sample, including only its retained text. Feed syndication and downstream use depend on the publisher's terms. |
| V2EX | Official latest or node Atom feeds through `read_rss_feed`. | Recent sample only. Full-site search, hot lists, direct topics and replies are outside the feed scope. The documented V2 API uses a personal access token. [Official feeds](https://www.v2ex.com/planet/blog.v2ex.com/83F9D05A-BD28-49F1-8106-FFF63920C532) · [V2EX API](https://www.v2ex.com/help/api) |
| YouTube | `get_youtube_video` sends one explicit video ID to YouTube oEmbed. Draft `search_youtube` sends one bounded query to the official YouTube Data API v3. | The metadata tool returns only embed metadata. Search returns one page of up to 10 public video results and requires an optional API key. Attribute YouTube results and observe its storage policy. Search remains an unreleased candidate behind the policy gate below. [oEmbed provider](https://oembed.org/providers/youtube) · [YouTube search](https://developers.google.com/youtube/data/reference/rest/v3/search/list) · [Developer Policies](https://developers.google.com/youtube/terms/developer-policies) |
| Hacker News | Item ID sent to the official public Firebase API. | Up to 20 replies and depth 3. Deleted and dead rows omit text. A story that links off-site does not fetch that page. [Official Hacker News API](https://github.com/HackerNews/API) |
| Algolia HN Search | Search query and page sent to the documented public HN Search API. | Up to 10 story results per page. Follow the provider's per-IP limits and stop on a rate-limit response. Content retains its original rights. [HN Search API](https://hn.algolia.com/api) |
| Bluesky | Post identifier, author handle/DID, or account search query sent to the official public AppView. | One post with up to 20 replies and depth 3, one author page of up to 10 feed entries, or up to 10 account candidates. Image and video URLs are references only. [Official API](https://endpoints.bsky.app/) · [Rate limits](https://bsky.network/docs/rate-limits/) · [Bluesky Terms of Service](https://bsky.social/about/support/tos) |

## Bluesky author feed

The reader checks the public profile by handle or DID, then requests one `app.bsky.feed.getAuthorFeed` page by that DID using the cached `public.api.bsky.app` host. Both requests are anonymous. The reader preserves AppView order and returns the author's original top-level posts. It skips reposts, replies, and pinned placements, with counts in `excluded`. The `limit` applies to examined feed entries. `candidates_returned` counts the entries that AppView supplied and `posts_returned` counts the posts retained.

For another page, pass the exact `next_cursor` as `cursor` for the same author. The reader accepts the UTC timestamps currently returned by public AppView and sends them without conversion. A malformed cursor returns a tool error. `has_more` is true when AppView supplies a continuation, including on a page with no eligible posts. A null `next_cursor` ends the observed traversal. An empty page cannot establish whether a well-formed timestamp was stale. The index may change between calls.

A valid page with no matching posts returns `empty`. A post hidden by a visibility label is omitted and counted in `excluded.unavailable`, with page status `partial`. A profile that AppView reports missing returns `not_found`. Logged-out restrictions and access refusals, including accounts reported suspended or deactivated, return `upstream_denied`. AppView may silently omit deleted or otherwise unavailable posts. A missing entry or empty page cannot establish deletion. A provider HTTP status, including 404 or 410, is retained when available.

The Bluesky readers honor AppView's `!hide` and `!no-unauthenticated` labels. A restricted post is denied when it is the thread root and is reported without text when it is a reply. Bluesky does not publish a numeric limit for the cached public AppView. Make occasional lookups and pause on HTTP 429. The reader does not retry automatically. Content remains subject to the author's rights. [Visibility preferences](https://bsky.network/docs/about-bluesky-content/visibility-preferences/) · [API hosts and auth](https://bsky.network/docs/api-directory/) · [Rate limits](https://bsky.network/docs/rate-limits/) · [Terms](https://bsky.social/about/support/tos)

### Bluesky account search

`search_bluesky_actors` sends one anonymous request to `app.bsky.actor.searchActors` for up to 10 candidates. It preserves AppView's ranking, excludes entries hidden by visibility labels, and returns the indexed DID, handle, display name and profile URL. A reserved `handle.invalid` value is returned as a null handle. Use the DID for a subsequent author lookup. The provider can return approximate matches. A result is a candidate and carries no identity verification. The search covers accounts and returns a single bounded page.

### YouTube Data API search draft and release gate

`search_youtube` is a fixture-verified candidate in this checkout. It performs one `GET` to the fixed official `www.googleapis.com/youtube/v3/search` endpoint with `part=snippet`, `type=video`, and `maxResults=10`. The query is sent to Google. The API key is read from `RESEARCH_HUB_OSS_YOUTUBE_API_KEY` in the MCP server process and sent only in the `x-goog-api-key` HTTPS header. It is never added to the URL. The tool does not follow redirects or fetch further pages. Missing configuration makes no request. Invalid or expired keys return a sanitized access error; upstream response bodies and credentials are not exposed. If `NODE_DEBUG=http` or `NODE_DEBUG=https` is enabled, the authenticated search fails closed before sending because Node's HTTPS diagnostics can log request headers. This guard does not affect anonymous requests such as `get_youtube_video`. No real key, account signup, or live YouTube API call was used to verify this candidate.

The default `search.list` allowance is currently 100 calls per day in its own quota bucket, separate from the 10,000 units per day shared by other API methods. Each call costs one unit. Invalid requests also consume quota. This tool sends at most one request per invocation. HTTP 429 and documented quota or rate-limit reasons returned with HTTP 403 produce `rate_limited`, with the original status. Check the project's Google Cloud quota console and the current [quota calculator](https://developers.google.com/youtube/data/determine_quota_cost) before use.

The result includes `source_platform: "YouTube"` and a YouTube video `source_url`. Clients that display these results must attribute them to YouTube and apply the [branding guidelines](https://developers.google.com/youtube/terms/branding-guidelines). API-key search returns Non-Authorized Data as defined by the [Developer Policies](https://developers.google.com/youtube/terms/developer-policies). Temporary storage is limited to the amount and duration the API Client needs, up to 30 calendar days. Delete or refresh stored data by that deadline and keep it consistent with YouTube. Research Hub writes no results to disk. Check how the MCP host stores and deletes the results it receives.

**Formal release and live-use gate:** this code is not a compliance determination, and configuring a user's own key does not by itself make the API Client compliant. Before enabling live access or releasing this feature, identify the API Client and its responsible owner, then verify the current [YouTube API Services Terms](https://developers.google.com/youtube/terms/api-services-terms-of-service) and Developer Policies for that client. In particular:

- Provide the API Client's own terms of use with a YouTube Terms of Service link and require users to agree that use binds them to those terms.
- Require agreement to a prominently available privacy policy before access. It must disclose YouTube API use and data access, collection, storage, use and sharing, and link the [Google Privacy Policy](https://policies.google.com/privacy). This local stdio server has no consent or policy UI of its own, so the consuming API Client must establish how this gate is met.
- Use exactly one API Project for the API Client that needs credentials. Keep its credentials exclusive to that client; do not share them with other third parties or embed them in this public source. Apply suitable API restrictions and keep the key in private runtime configuration.
- Confirm downstream handling in the MCP host, including disclosure of any data sent to a model and whether its processing creates derived data or metrics prohibited by section III.E.4. Confirm that the host can meet the attribution, storage, refresh and deletion requirements before allowing search results to flow into it.

Until this gate is documented and satisfied for the identified API Client, this remains an unreleased fixture candidate. Fixture tests establish request construction, parsing, bounded behavior and failure mapping only; they do not establish credential validity, quota, live provider behavior, consent, or policy compliance.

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
| [DataCite REST API](https://support.datacite.org/docs/rest-api) | Anonymous public API. The reader sends the title phrase or exact DOI and requests selected fields. | One bounded page or one Findable DOI. Includes deposited dataset and software metadata. [Rate limits](https://support.datacite.org/docs/rate-limit) · [CC0 metadata](https://support.datacite.org/docs/harvesting-datacite-doi-metadata) |
| [ROR REST API](https://ror.readme.io/docs/rest-api) | Anonymous public API. The reader sends an organization name phrase or exact ROR ID. | One bounded search result or one registry entry. Returns the ROR display name, status, type and available locations. Name results are candidates. [ROR data and CC0](https://ror.org/about/) |

Each process runs one request at a time per scholarly provider and spaces starts for Crossref, Europe PMC and DataCite by at least 1.1 seconds and for ROR by at least 6.5 seconds. These limits apply inside each process. Waiting in a provider queue counts toward the deadline. An expired queued request returns without contacting the provider. Europe PMC metadata, references and citations each have a 15-second deadline. On a 429 the reader reports `rate_limited` and pauses that provider locally using `Retry-After`, or for one minute when no usable header is supplied. Calls are never retried automatically. Use individual lookups and follow the [Crossref public-pool limits](https://www.crossref.org/documentation/retrieve-metadata/rest-api/rest-api-rate-limits/), [Europe PMC terms and privacy notice](https://europepmc.org/RestfulWebService), and [ROR client limits](https://ror.org/api-client-id).

Search returns `empty` for a validated zero result, `partial` for missing or invalid records, an identity conflict, or a source failure alongside another result, and `error` if every selected source failed. Within a group, author names, available dates, and editorial notices remain attributed to the reporting source. `unknown` means no applicable editorial status was observed. A retraction notice issued by a record and a retraction of the record have different directions.

An exact PMID lookup can return `unsupported_record` for a book record outside this reader's scope.

An exact PMCID lookup requires a unique PubMed-indexed record with the same PMCID. With a PMID or PMCID, `get_paper` can return one page of references and/or citations reported by Europe PMC, up to 8 per kind. The default is the first page. Explicit `citation_page` values from 1 to 1,000 return a `page` and a `next_page` for each successful relation. Reuse the same record, relation and `citation_limit` when continuing. A null continuation means the page ended, was shorter than expected, or reached the supported page ceiling. The provider's index can change between calls. A relationship request failure leaves the exact record available under `partial` with the provider error under that relation. [Europe PMC web services](https://europepmc.org/RestfulWebService)

With `source: "datacite"`, `search_papers` can filter the title search to records deposited as datasets or software. The filter uses DataCite's registered resource type. DataCite's CC0 waiver covers metadata. A DOI link leads to an asset or landing page with its own access and reuse conditions. A DOI absent from DataCite public results may be outside Findable coverage. [DataCite DOI filters](https://support.datacite.org/docs/api-queries)

The metadata tools select citation fields and editorial notices and omit abstracts, article text, PDFs, and full-text links. Europe PMC's first publication date can be inferred by the provider from a partial date. Preserve the separately labeled journal issue date and avoid using a provider-inferred day as an exact source date. Use `source_url` for attribution and check the [Europe PMC copyright notice](https://europepmc.org/Copyright) and [Crossref metadata terms](https://www.crossref.org/documentation/retrieve-metadata/) before storing or sharing results.

### DataCite relationships

Use `get_paper` with a DOI, `source: "datacite"` and `include_related_identifiers: true`. The reader requests DataCite's `relatedIdentifiers` field alongside the source DOI's bibliographic metadata. It reports `IsSupplementTo`, `IsSupplementedBy`, `IsPartOf`, `HasPart`, `IsVersionOf` and `IsNewVersionOf` as deposited, from the source DOI to the given identifier. A relationship does not establish whether the target resolves, is accessible, or grants any rights to its content. The reader does not follow the target or infer a reciprocal relationship. [DataCite relation types](https://datacite-metadata-schema.readthedocs.io/en/4.7/appendices/appendix-1/relationType/) · [API field selection](https://support.datacite.org/docs/api-queries)

`relations.related_identifiers` returns up to 20 entries. It distinguishes an omitted field (`missing`), an invalid field (`invalid`), a deposited empty array (`empty`), and records outside the six supported relationship types (`out_of_scope` when none are supported). Unusable entries or a capped list produce `partial`. Counts preserve the coverage boundary. URL identifiers are limited to HTTPS URLs without credentials, secret-bearing query fields, or fragments. A partial relationship result retains the bibliographic record.

### Licensed paper excerpts

`read_paper` sends one PMCID to the Europe PMC REST API. It requires a unique PubMed-indexed open-access record, matching article identifiers in the open-access JATS XML, and an article-level CC BY 4.0 license. If the source flags a retraction or the license cannot be confirmed, the reader returns an error without the excerpt. See the [Europe PMC open-access subset](https://dev.europepmc.org/downloads/openaccess) and [CC BY 4.0 terms](https://creativecommons.org/licenses/by/4.0/).

The tool returns paragraphs from one precisely named section. Titles are case-sensitive after whitespace normalization. The reserved selector `opening` reads direct body paragraphs before the first section. Excerpts are normalized and may be clipped. The reader omits nested sections, figures, tables, equations, marked quotations and content with separate rights notices. It has no whole-article or PDF output. The PMCID identifies the archive record. `article_version: null` means a version-specific identifier was not established, so preserve the retrieval time. For reuse, preserve the author, title, source link, license link, any returned notices, and the excerpt notice. Check separately for third-party rights in the original.

The reader supports XML that can be parsed without loading a DTD or registering custom entities. The metadata and XML calls share one 40-second deadline, including time in the provider queue. Europe PMC can take longer than this to respond. A server-side `timeout` carries no excerpt and says nothing about the article's availability or license. A client with a shorter deadline may stop waiting before the server's structured response. The [client examples](../README.md#codex-cli) allow 50 seconds.

### arXiv coverage

The opt-in adapter uses the [official arXiv Atom API](https://info.arxiv.org/help/api/user-manual.html). It sends the search phrase or arXiv ID. Search matches titles. To continue, pass `sources[0].next_start` as `arxiv_start` for the same query. Offset pages reflect a changing index, so records may shift or repeat. The reader supports offsets up to 1,000. A short page with expected records is `partial` and provides no continuation offset. A page at or beyond the reported end is `empty`.

The base ID identifies the preprint and results preserve the returned version. A versioned lookup checks the exact edition. The response reports the DOI when present and keeps published and updated dates separate. An unreported date remains absent. Editorial status is unknown. The [arXiv terms](https://info.arxiv.org/help/api/tou.html) make descriptive metadata available under CC0. The reader omits abstracts, article text, and PDFs. The paper itself has a separate license. Cite `source_url` for the edition you used.

Enable arXiv on a single controlled reader with `RESEARCH_HUB_ARXIV_ENABLED=1`. The reader serializes its own requests and waits at least 3.1 seconds after each request finishes. arXiv applies the one-connection and three-second limits jointly across the machines you control and across its legacy APIs, OAI-PMH, and RSS. Coordinate all other clients with the reader to meet those limits.

Issue arXiv lookups sequentially. The 15-second deadline for a call includes time in the local queue. A call may return `timeout` before any request is sent when earlier calls use up that time.
