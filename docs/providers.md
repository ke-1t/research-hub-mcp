# Provider coverage and conditions

Use this server for individual, authorized lookups. Public access does not grant a license to archive, republish, or train on content. Check the terms that apply to your use, preserve attribution, and consider whether your MCP client stores or sends the results to another service. Research Hub writes no results to disk.

| Source | Input sent and access | Limits and reuse |
| --- | --- | --- |
| Publisher page with feed declarations | The client provides one authorized HTTPS HTML page URL. Research Hub retrieves the page directly and reads its active head for feed links. | At most five RSS or Atom candidates, preserving declaration order. The tool returns links and available titles. |
| Publisher's RSS or Atom feed | The client provides an authorized public HTTPS feed URL. Research Hub requests it directly with no account. | Up to 10 observed entries, up to 1,200 characters of plain text per entry, and up to three validated redirects. The optional literal filter scans only that sample, including only its retained text. Feed syndication and downstream use depend on the publisher's terms. |
| V2EX | Official latest and node Atom feeds or [popular-topic RSS](https://www.v2ex.com/feed/tab/hot.xml) through `read_rss_feed`. | Recent or dated popular-feed sample only. Full-site search, direct topics and replies are outside the feed scope. The documented V2 API uses a personal access token. [Official feeds](https://www.v2ex.com/planet/blog.v2ex.com/83F9D05A-BD28-49F1-8106-FFF63920C532) · [V2EX API](https://www.v2ex.com/help/api) |
| YouTube | One explicit video ID sent to YouTube's oEmbed endpoint. | Returns video ID, title, channel and YouTube link. Description and publication date are unknown. The reader verifies the embed ID without loading the embed. Attribute this metadata to YouTube. An unavailable embed does not establish that a video was deleted. [oEmbed provider](https://oembed.org/providers/youtube) · [YouTube developer policies](https://developers.google.com/youtube/terms/developer-policies) |
| Publisher caption track | The client provides an authorized direct HTTPS `text/vtt` URL. The server contacts the publisher directly. | Up to 10 observed timestamped cues per page with a continuation tied to the track revision. Publisher reuse terms apply. |
| Hacker News | Item ID sent to the official public Firebase API. | Up to 20 replies and depth 3. Deleted and dead rows omit text. A story that links off-site does not fetch that page. [Official Hacker News API](https://github.com/HackerNews/API) |
| Algolia HN Search | Search query and page sent to the documented public HN Search API. | Up to 10 story candidates or Firebase-verified comments per page. Follow the provider's per-IP limits and stop on a rate-limit response. Content retains its original rights. [HN Search API](https://hn.algolia.com/api) |
| Bluesky | Post identifier, author handle/DID, quote target, or account search query sent to the official public AppView. | One post with up to 20 replies and depth 3, one author page of up to 10 feed entries, up to 10 quote posts on one page, or up to 10 account candidates. Image and video URLs are references only. [Official API](https://endpoints.bsky.app/) · [Rate limits](https://bsky.network/docs/rate-limits/) · [Bluesky Terms of Service](https://bsky.social/about/support/tos) |
| Mastodon | An explicit status permalink or instance origin and hashtag. Research Hub uses the named instance's anonymous REST endpoints. | One public status with at most 20 verified replies, or one local tag page up to 10 posts. |
| Stack Exchange | A title query or question ID, an API site parameter, and page or sample size sent to API v2.3. | Up to 10 title hits, one question with at most 10 answers, and at most five optional question comments. |
| Wikimedia | Search or exact title sent to the English or Japanese Wikipedia MediaWiki REST API with an identified User-Agent. | Up to 10 candidates, one page with the latest revision and license, and an optional attributed lead excerpt. |

## Publisher feed discovery

`discover_web_feeds` reads one publisher page with a 1 MiB response cap, at most three validated HTTPS redirects, and a shared 12-second deadline. Use publisher pages available for automated reading. The tool reports links declared with `rel="alternate"` and an RSS or Atom media type in the page head. Candidates include their advertised format and optional title. The page URL and retrieval time identify where the links were found.

The tool checks public HTTPS URLs, filters URL userinfo, known credential parameters and restricted hosts, and ignores scripts and page body. It sends requests only for the page and its redirects. Use `read_rss_feed` to validate a candidate and read its entries. `empty` means the observed head had no eligible declarations. A capped result is `partial`. Recognized verification pages and HTTP refusals return errors. [HTML feed autodiscovery standard](https://html.spec.whatwg.org/multipage/links.html#rel-alternate)

## Hacker News comment search

`search_hacker_news` uses Algolia's story index by default. `kind: "comment"` searches its comment index, optionally scoped with `story_id`. Results keep their one-based rank within the indexed page. The reader resolves each candidate by ID in the official Firebase API, follows parent links to verify the indexed thread, and returns Firebase text, publication time and immediate parent ID. Index ranking and source publication time have separate provenance. Edits may change the words that matched in the index.

Both sources share an 18-second deadline. A comment search checks at most 10 candidates, five ancestors per candidate and 24 distinct Firebase lookups, reusing item responses within that call. The `firebase_requests` count records item lookup attempts, including a lookup stopped by local limits. An explicit deletion, a dead comment, a missing item, and an unverified parent chain are reported with distinct reasons. Unavailable entries carry no index copy of their text. A completed index page with no matches is `empty`. Verification failures or skipped records produce `partial`. Algolia and Firebase each serialize and pace requests across tool calls in the same server process. A throttle stops further requests to that provider until its Retry-After expires, with a 60-second pause when the header is missing or invalid. A Firebase throttle also applies to `read_hacker_news`. An empty search says only what the index returned for that page.

`next_page` applies to the same query and scope. The reader supports pages 0–19 and sets `paging_limited` when it reaches that ceiling with more pages reported. Index results can move or disappear between calls. Use `read_hacker_news` for a bounded reply tree. [Algolia HN Search API](https://hn.algolia.com/api) · [Official Hacker News API](https://github.com/HackerNews/API)

## Bluesky author feed

The reader checks the public profile by handle or DID, then requests one `app.bsky.feed.getAuthorFeed` page by that DID using the cached `public.api.bsky.app` host. Both requests are anonymous. The reader preserves AppView order and returns the author's original top-level posts. It skips reposts, replies, and pinned placements, with counts in `excluded`. The `limit` applies to examined feed entries. `candidates_returned` counts the entries that AppView supplied and `posts_returned` counts the posts retained.

For another page, pass the exact `next_cursor` as `cursor` for the same author. The reader accepts the UTC timestamps currently returned by public AppView and sends them without conversion. A malformed cursor returns a tool error. `has_more` is true when AppView supplies a continuation, including on a page with no eligible posts. A null `next_cursor` ends the observed traversal. An empty page cannot establish whether a well-formed timestamp was stale. The index may change between calls.

A valid page with no matching posts returns `empty`. A post hidden by a visibility label is omitted and counted in `excluded.unavailable`, with page status `partial`. A profile that AppView reports missing returns `not_found`. Logged-out restrictions and access refusals, including accounts reported suspended or deactivated, return `upstream_denied`. AppView may silently omit deleted or otherwise unavailable posts. A missing entry or empty page cannot establish deletion. A provider HTTP status, including 404 or 410, is retained when available.

The Bluesky readers honor AppView's `!hide` and `!no-unauthenticated` labels. A restricted post is denied when it is the thread root and is reported without text when it is a reply. Bluesky does not publish a numeric limit for the cached public AppView. Make occasional lookups and pause on HTTP 429. The reader does not retry automatically. Content remains subject to the author's rights. [Visibility preferences](https://bsky.network/docs/about-bluesky-content/visibility-preferences/) · [API hosts and auth](https://bsky.network/docs/api-directory/) · [Rate limits](https://bsky.network/docs/rate-limits/) · [Terms](https://bsky.social/about/support/tos)

### Bluesky account search

`search_bluesky_actors` sends one anonymous request to `app.bsky.actor.searchActors` for up to 10 candidates. It preserves AppView's ranking, excludes entries hidden by visibility labels, and returns the indexed DID, handle, display name and profile URL. A reserved `handle.invalid` value is returned as a null handle. Use the DID for a subsequent author lookup. The provider can return approximate matches. A result is a candidate and carries no identity verification. The search covers accounts and returns a single bounded page.

### Bluesky quote posts

Supply a canonical Bluesky post URL or AT URI. The reader resolves a handle when needed and checks that AppView supplies the target to anonymous readers. It requests one AppView page ordered by newest first (`latest`) or likes (`top`), with a shared 12-second deadline. The reader validates each quote's target against AppView's display data and excludes restricted, detached, blocked or unavailable entries. Skipped entries make the page `partial`.

Use `next_cursor` with the same post and order. Results reflect AppView's index and visibility rules. An empty page covers only that response. If AppView does not supply the target, the reader returns `not_found` without determining whether it was deleted. The same visibility, attribution and rate-limit guidance applies as for the author feed. [AppView quote API](https://github.com/bluesky-social/bsky/blob/main/lexicons/app/bsky/feed/getQuotes.json)

## Mastodon

The status reader requests a canonical public permalink's ID from its own instance and checks the returned identity and visibility. It optionally reads the official context, up to 20 replies whose public parent chain can be verified from the observed context. The reader can omit replies with unavailable parents. It labels when a remote permalink’s ID differs from the ID used by the requested instance. IDs are paired with their instance. A missing status or reply cannot establish deletion. A failed context request retains the verified status as `partial`.

The tag reader requests one local timeline page from the specified instance, resolves non-ASCII tags through that instance’s canonical tag API, verifies the returned hashtag and public visibility, and returns at most 10 posts. Empty and filtered pages have separate statuses. Both readers use bounded HTTPS requests with a 15-second deadline, validate the supplied instance and use the provider's normal rate limit or denial responses. They follow no API redirects and send no authentication. Check each instance's access and reuse terms and credit the original author and post. [Status and context API](https://docs.joinmastodon.org/methods/statuses/) · [Hashtag API](https://docs.joinmastodon.org/methods/timelines/#tag) · [Mastodon.social terms](https://mastodon.social/terms-of-service)

## Stack Exchange

`search_stack_exchange_questions` sends a title query to the selected Stack Exchange site. Follow `next_page` with the same query and site. `read_stack_exchange_question` fetches the exact question and one votes-ordered answer page. Pass its continuation as `answer_page` with the same question, site and limit. The anonymous readers cap search and answer pagination at page 25. Optional question comments are a single newest-first sample. Answer comments are outside this scope.

An excerpt is plain text from the returned post, with a 1,200-character cap. Each excerpt carries its post permalink, public author and author link, and the CC BY-SA version reported by the API. Keep that attribution and identify Stack Exchange in client displays. Questions and answers link to their revision history. When the API reports an edit or community ownership, or a comment's edit state is unknown, the reader withholds the excerpt and marks missing revision attribution. Missing author or license information also makes an excerpt unavailable. The question's accepted-answer ID and each answer's acceptance flag are separate from score. A failed answers or comments request leaves the question available as `partial`.

The server sends no key or access token. It spaces requests across methods within each process and honors API `backoff` for the affected method. An HTTP throttle or a throttle with unknown scope triggers a shared cooldown. It reports the available quota and reuses identical responses for one minute. A cache hit retains the earlier provider retrieval time for that data. The IP-wide quota and limits are shared with other clients on the network. [API documentation](https://api.stackexchange.com/docs) · [Rate limits](https://api.stackexchange.com/docs/throttle) · [API terms and attribution](https://stackoverflow.com/legal/api-terms-of-use) · [Post licensing](https://stackoverflow.com/help/licensing)

## Wikimedia

`search_wikipedia` uses MediaWiki REST search on English or Japanese Wikipedia. It returns page candidates and available search descriptions. The response identifies the Wikipedia API as the source of these descriptions. The API can return locally edited descriptions and does not identify their individual origin or license. The reader omits search snippets and thumbnail references.

`read_wikipedia_page` checks the requested page title against the returned canonical key. It follows at most one official title normalization within the same language edition and REST route, using the same timeout. It returns separate latest-revision and retrieval timestamps. With `include_excerpt: true`, it requests the official HTML representation once, checks for a supported CC BY-SA license, and extracts up to 1,000 characters of plain text from the lead. The response includes a revision URL, contributor history and the license for attribution. It omits media, later sections and reference formatting. Some pages exceed the 1 MiB transport cap or supply no usable licensed lead. Metadata-only calls use the smaller `bare` response. A bounded encyclopedia excerpt reflects the cited revision.

The client identifies itself with a project contact URL, spaces requests per process, and reports provider denial or throttling without trying alternate hosts. [REST API reference](https://www.mediawiki.org/wiki/API:REST_API/Reference) · [Wikimedia API usage guidelines](https://foundation.wikimedia.org/wiki/Policy:Wikimedia_Foundation_API_Usage_Guidelines) · [Wikimedia terms](https://foundation.wikimedia.org/wiki/TOU) · [Wikipedia short descriptions](https://en.wikipedia.org/wiki/Wikipedia:Short_description)

## Publisher captions

`read_webvtt_captions` reads a standalone UTF-8 [WebVTT file](https://www.w3.org/TR/webvtt1/) directly with a 1 MiB response cap, a 15-second deadline and at most three same-origin redirects. It uses the same HTTPS and public-address checks as the feed reader. Supply a publisher-authorized URL intended for anonymous access. The server rejects userinfo and recognized credential or signature parameters. The caller is responsible for avoiding secrets embedded in opaque URLs. The reader does not request video pages, media, playlists, signed-in caption endpoints, or captions split across streaming segments.

Each cue has track-relative `start_ms` and `end_ms`. Plain text omits cue markup, ruby pronunciation annotations and layout. It may clip at 600 characters. Malformed cue blocks are counted in `skipped_blocks`. An empty track, a damaged track with some readable cues, and an upstream error are distinct. A caller can request another page with the same URL, `next_offset` as `offset`, and the returned `track_revision`. If the source changes between calls, restart at the first page. Reaching the end covers the observed track, which may omit parts of the recording.

The server keeps no caption archive. Cite the original publisher, preserve any required attribution, and follow the publisher's terms when quoting or sharing captions. W3C WAI, for example, [links to its own caption files and explains its permissions](https://www.w3.org/WAI/videos/standards-and-benefits/).

## Package registries

`get_package_metadata` sends one exact package name and version to the official npm, PyPI or crates.io JSON API. Requests are anonymous and paced per registry within the process. The reader checks the returned name and version, applying PyPI name normalization for case and punctuation. Provide the exact version as displayed in the registry. Missing records, denied access, throttling and malformed or mismatched records are separate errors.

License and repository values are registry declarations. Recognized HTTPS repository links are returned as references. The reader omits package artifacts, documentation, maintainer contact information and dependency trees. PyPI reports the earliest observed artifact upload separately from the crates.io release date. The npm version endpoint does not supply a publication date. Unknown or unavailable fields are null. [npm Registry API](https://github.com/npm/registry/blob/main/docs/REGISTRY-API.md) · [npm terms](https://docs.npmjs.com/policies/terms/) · [PyPI JSON API](https://docs.pypi.org/api/json/) · [PyPI terms](https://policies.python.org/pypi.org/Terms-of-Service/) · [crates.io data access](https://crates.io/data-access)

## Retrieval errors

The server rejects non-public addresses and credential-bearing URLs in the feed path. MCP marks failed calls as errors. When a reader supplies a structured error, `error.kind` explains the failure and `error.upstream_status` gives the upstream HTTP status when available.

| Error | Meaning |
| --- | --- |
| `invalid_input`, `unsafe_url` | The supplied input is outside the tool's accepted schema or access boundary. |
| `verification_required` | A publisher returned a recognized browser or automated-access check. |
| `track_changed` | A caption continuation references a different track revision. Restart at the first page. |
| `not_found`, `thread_unavailable` | The selected source did not supply the item or thread for this request. |
| `upstream_denied`, `rate_limited` | The provider declined access or applied a rate limit. Follow its published conditions before making more requests. |
| `timeout`, `invalid_upstream_response`, `upstream_error` | The request exceeded its time limit or the provider returned an unusable response. |

A reply tree may include per-item unavailability reasons. Preserve those when reporting results.

## USGS earthquake catalog

`search_earthquakes` sends one anonymous FDSN catalog request for an explicit date window of up to 31 UTC dates. It returns up to 10 earthquake events in descending event time, with the event ID, source link, event time, magnitude, and available location and depth. The request allows one extra row and removes any event at midnight immediately after the window. `boundary_excluded` counts these rows separately from invalid or duplicate records. A full upstream page that cannot cover the requested in-window results after removing midnight rows returns `partial`. `limit_reached` means the tool returned as many in-window events as requested. A valid page with no matches returns `empty`. The tool does not request a total or additional pages. Locations, magnitudes and catalog coverage can change as contributing networks update their estimates.

Use the catalog for occasional historical lookups. This process spaces requests at least 1.1 seconds apart and includes queue time in the 15-second deadline. On HTTP 429 it pauses the provider according to `Retry-After`, or for one minute when no usable header is supplied. USGS recommends its real-time feeds for automated monitoring. Cite USGS and follow any contributing-source notices on the event page when reusing the data. [Catalog API](https://earthquake.usgs.gov/fdsnws/event/1/) · [Real-time feeds](https://earthquake.usgs.gov/earthquakes/feed/v1.0/) · [USGS credits](https://www.usgs.gov/information-policies-and-instructions/copyrights-and-credits)

## Scholarly metadata

| Source | Access | Coverage |
| --- | --- | --- |
| [Crossref REST API](https://www.crossref.org/documentation/retrieve-metadata/rest-api/) | Anonymous public pool over HTTPS. The server sends the search terms or exact DOI. | One relevance-ranked batch of up to 10 records, or one DOI. Includes deposited publication dates and reported update relations when available. |
| [OpenAlex Works API](https://help.openalex.org/api/) | Anonymous HTTPS keyword search. The server sends the query and requests only bibliographic and citation metadata. | One page of up to 10 works from the core index, including records without a DOI. The OpenAlex metadata is CC0. |
| [Europe PMC Articles REST API](https://europepmc.org/RestfulWebService) | Public HTTPS requests. The server sends the keywords or PMID. | Up to 10 first-page matches from `SRC:MED`, or an exact PMID. Keyword search matches all supplied words and uses Europe PMC's own index and ranking. |
| [DataCite REST API](https://support.datacite.org/docs/rest-api) | Anonymous public API. The reader sends the title phrase or exact DOI and requests selected fields. | One bounded page or one Findable DOI. Includes deposited dataset and software metadata. [Rate limits](https://support.datacite.org/docs/rate-limit) · [CC0 metadata](https://support.datacite.org/docs/harvesting-datacite-doi-metadata) |
| [ROR REST API](https://ror.readme.io/docs/rest-api) | Anonymous public API. The reader sends an organization name phrase or exact ROR ID. | One bounded search result or one registry entry. Returns the ROR display name, status, type and available locations. Name results are candidates. [ROR data and CC0](https://ror.org/about/) |

Each process runs one request at a time per scholarly provider and spaces starts for Crossref, Europe PMC and DataCite by at least 1.1 seconds and for ROR by at least 6.5 seconds. These limits apply inside each process. Waiting in a provider queue counts toward the deadline. An expired queued request returns without contacting the provider. Europe PMC metadata, references and citations each have a 15-second deadline. On a 429 the reader reports `rate_limited` and pauses that provider locally using `Retry-After`, or for one minute when no usable header is supplied. Calls are never retried automatically. Use individual lookups and follow the [Crossref public-pool limits](https://www.crossref.org/documentation/retrieve-metadata/rest-api/rest-api-rate-limits/), [Europe PMC terms and privacy notice](https://europepmc.org/RestfulWebService), and [ROR client limits](https://ror.org/api-client-id).

Search returns `empty` for a validated zero result, `partial` for missing or invalid records, an identity conflict, or a source failure alongside another result, and `error` if every selected source failed. Within a group, author names, available dates, and editorial notices remain attributed to the reporting source. `unknown` means no applicable editorial status was observed. A retraction notice issued by a record and a retraction of the record have different directions.

An exact PMID lookup can return `unsupported_record` for a book record outside this reader's scope.

An exact PMCID lookup requires a unique PubMed-indexed record with the same PMCID. With a PMID or PMCID, `get_paper` can return one page of references and/or citations reported by Europe PMC, up to 8 per kind. The default is the first page. Explicit `citation_page` values from 1 to 1,000 return a `page` and a `next_page` for each successful relation. Reuse the same record, relation and `citation_limit` when continuing. A null continuation means the page ended, was shorter than expected, or reached the supported page ceiling. The provider's index can change between calls. A relationship request failure leaves the exact record available under `partial` with the provider error under that relation. [Europe PMC web services](https://europepmc.org/RestfulWebService)

With `source: "datacite"`, `search_papers` can filter the title search to records deposited as datasets or software. The filter uses DataCite's registered resource type. DataCite's CC0 waiver covers metadata. A DOI link leads to an asset or landing page with its own access and reuse conditions. A DOI absent from DataCite public results may be outside Findable coverage. [DataCite DOI filters](https://support.datacite.org/docs/api-queries)

The metadata tools select citation fields and editorial notices and omit abstracts, article text, PDFs, and full-text links. Europe PMC's first publication date can be inferred by the provider from a partial date. Preserve the separately labeled journal issue date and avoid using a provider-inferred day as an exact source date. Use `source_url` for attribution and check the [Europe PMC copyright notice](https://europepmc.org/Copyright) and [Crossref metadata terms](https://www.crossref.org/documentation/retrieve-metadata/) before storing or sharing results.

### OpenAlex search

Select `source: "openalex"` in `search_papers`. Results are scoped to one relevance-ranked page of the default core index. The response includes the OpenAlex work link, any indexed DOI, publication year, author names, primary venue and its indexed citation count. A retraction flag is reported when OpenAlex sets it. Otherwise editorial status is unknown. Citation counts reflect OpenAlex's index. No abstracts or full text are requested.

Calls use the provider's anonymous budget. The server spaces requests at least 1.1 seconds apart per process, includes queued time in the 15-second deadline, and honors the provider's backoff on HTTP 429. A provider result count describes its index. If OpenAlex stops the search at its own time limit, the result is `partial` with `provider_timed_out: true`, and the count and returned page cover only what it processed. [Authentication and rate limits](https://help.openalex.org/api/authentication/) · [Works attributes](https://help.openalex.org/data/works/attributes/)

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
