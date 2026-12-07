# Research Hub MCP

Research Hub MCP is a local, read-only stdio server for public feeds, GitHub issues and pull requests, Hacker News, Bluesky, Mastodon, Stack Exchange, Wikipedia and Wikidata, YouTube embed metadata, publisher captions, and research discovery. It requires no API key, account, browser, or database.

| Tool | What it reads |
| --- | --- |
| `discover_web_feeds` | Up to 5 RSS or Atom feed links declared by an authorized publisher page. |
| `read_rss_feed` | Up to 10 entries from one authorized public HTTPS RSS 1.0, RSS 2.0, or Atom feed, optionally filtered by a literal keyword. |
| `read_hacker_news` | One item and a bounded reply tree from the official Hacker News API. |
| `search_hacker_news` | One relevance-ranked page of stories or comments from Algolia HN Search. |
| `search_github_issues` | One bounded page of issue or pull request metadata from one explicitly named public GitHub repository. |
| `get_github_issue_metadata` | Metadata for one public issue or pull request by repository and number. |
| `get_github_tag_commit_lineage` | Exact public tag target and commit ancestry, with optional published GitHub release metadata. |
| `read_bluesky_post` | One public post and a bounded reply tree from Bluesky's public AppView. Media and quotes are references. |
| `read_bluesky_quotes` | One page of public posts that quote a known Bluesky post, with a continuation cursor when available. |
| `read_bluesky_author_feed` | One page of original public posts by a Bluesky handle or DID, with an optional continuation cursor. |
| `search_bluesky_actors` | Up to 10 public Bluesky account candidates from the AppView search index. |
| `read_mastodon_status` | One public Mastodon post and, optionally, a bounded public reply sample. |
| `read_mastodon_account_feed` | One bounded page of public posts for an exact home account, with a local continuation cursor when provided. |
| `read_mastodon_tag` | Up to 10 local public posts tagged on one specified Mastodon instance. |
| `search_stack_exchange_questions` | One title-search page from a named Stack Exchange site with a continuation when available. |
| `read_stack_exchange_question` | A question and one page of answers, with optional question comments and answer-comment pagination. |
| `search_wikipedia` | Page candidates and available search descriptions from English or Japanese Wikipedia. |
| `read_wikipedia_page` | Page identity, latest revision and license, with optional attributed lead excerpt and verified current Wikidata linkage. |
| `read_wikidata_entity` | Labels, descriptions, sitelinks and revision metadata for one exact Wikidata QID. |
| `read_wikimedia_commons_file` | File identity, timestamps, and file-specific license and attribution metadata for one Commons file. |
| `get_youtube_video` | YouTube title and channel for one embeddable video ID or URL, from the provider's oEmbed response. |
| `read_webvtt_captions` | Up to 10 timestamped cues from an authorized, direct HTTPS WebVTT file. |
| `search_papers` | Bounded search in Crossref, Europe PMC, DataCite, OpenAlex, or opt-in arXiv. Defaults to Crossref. |
| `get_paper` | Metadata by DOI, PMID, PMCID, OpenAlex work ID, or opt-in arXiv ID, with explicit index selection where supported. |
| `read_paper` | A bounded excerpt from a Europe PMC article whose identity and CC BY 4.0 license can be verified. |
| `search_research_organizations` | ROR organization name search or exact lookup by ROR identifier. |
| `search_earthquakes` | A bounded page of USGS catalog earthquake events for a UTC date range. |
| `get_package_metadata` | Metadata for one exact public package version, with optional artifact declarations or an npm publication-time lookup. |
| `read_software_advisory` | One exact public OSV advisory with reported package ranges, typed fix references and separate GitHub web references. |

The server needs a network connection when a tool runs. It reads the publisher page, feed or caption URL you supply, or sends the identifier or search terms to the provider listed for that tool. Supply material you are authorized to access and process. See [provider conditions and limits](docs/providers.md) before storing or sharing results.

## Install and connect

Use Git, Node.js 26 and npm. This release is tested with Node.js 26.7.0 on macOS arm64 and Ubuntu Linux. Clone the [v1.11.0 release](https://github.com/ke-1t/research-hub-mcp/releases/tag/v1.11.0) and install its locked dependencies.

```sh
node -v
git clone --branch v1.11.0 --depth 1 https://github.com/ke-1t/research-hub-mcp.git
cd research-hub-mcp
npm ci --ignore-scripts
npm test
```

From the clone directory, print the two absolute paths for your client configuration:

```sh
node -p "process.execPath"
node -p "require('node:path').resolve('server.mjs')"
```

Set the command to the first path and pass the second path as one argument. Keep each path quoted in the client configuration, including paths with spaces. The example uses the common `mcpServers` format.

```json
{
  "mcpServers": {
    "research-hub": {
      "command": "/path/to/node",
      "args": ["/path/to/research-hub/server.mjs"]
    }
  }
}
```

The client starts the process and lists the tools included in the installed version. Try `read_hacker_news` with `{"item":"8863","limit":0}`. The result should identify the Hacker News item and include its source URL and retrieval time.

### Codex CLI

This configuration was verified with Codex CLI 0.171.0. Add the entry to the Codex configuration at `~/.codex/config.toml`, or under `CODEX_HOME` if you set it. Use a unique server name and replace both paths.

```toml
[mcp_servers.research-hub]
command = "/path/to/node"
args = ["/path/to/research-hub/server.mjs"]
tool_timeout_sec = 50
```

### OpenCode

This OpenCode 1.x configuration was verified with 1.18.21. Add the server under `mcp` in your project's `opencode.json`. Replace both paths with absolute paths on your machine.

```json
{
  "mcp": {
    "research-hub": {
      "type": "local",
      "command": ["/path/to/node", "/path/to/research-hub/server.mjs"],
      "enabled": true,
      "timeout": 50000
    }
  }
}
```

Run `opencode mcp list` from the project containing the configuration. OpenCode prefixes exposed tool names with the server name, such as `research-hub_read_rss_feed`.

These examples give the MCP client 50 seconds to wait for a tool result (`tool_timeout_sec` uses seconds and OpenCode 1.x `timeout` uses milliseconds). This leaves room for the server to report its own 40-second deadline for a licensed excerpt.

### Troubleshooting

- If the server is missing or fails to start, check that the client loaded the intended configuration, the Node path reports version 26, and `npm ci --ignore-scripts` completed in the clone. Launch the Node executable and script directly as shown above. MCP stdio reserves stdout for protocol messages. `npm start` also prints a package banner to stdout.
- If a result is `partial`, use the returned data with its coverage information and check any per-source error. For `rate_limited`, pause and follow the provider's limits before retrying. Some providers report throttling as HTTP 403. For `timeout`, check both the client and provider deadlines. Time spent waiting for a provider’s request slot can count toward its deadline. See [retrieval errors](docs/providers.md#retrieval-errors).

### Scholarly metadata

For an exact DOI editorial comparison, pass `cross_check_status: true` to `get_paper`. It returns distinct observations from Crossref and OpenAlex. Set `include_europe_pmc_status: true` to request Europe PMC as well. A missing or unavailable observation leaves the editorial status unknown for that source. The [exact record routes](docs/providers.md#compare-exact-records) are available when you need one index’s full record.

Crossref works out of the box. Use `search_papers` with a keyword and an optional `limit` of 1–10 per source. For an exact lookup, pass a DOI to `get_paper`, for example `10.1038/171737a0`. Set `include_deposited_references: true` on the default DOI route for up to 10 outgoing reference DOIs, with deposit coverage and missing identifiers shown separately. See [Crossref deposited reference DOIs](docs/providers.md#crossref-deposited-reference-dois).

Select `europe_pmc` or `all` in `search_papers`, or pass a PMID such as `PMID:13054692` to `get_paper`. The `pubmed` search selector is an alias for the PubMed-indexed collection in Europe PMC. Responses identify the actual provider as `europe_pmc`. Europe PMC has its own index, ranking, date fields, and coverage.

Select `source: "datacite"` in either tool for public DataCite DOI metadata. To limit title search to datasets or software, pass `datacite_resource_type: "dataset"` or `"software"` with that source. For an exact Europe PMC lookup by PMCID, pass an ID such as `PMC3812051`. This resolves records with an exact PMCID and a PubMed-indexed match. Use `include_references` or `include_citations` with a PMID or PMCID for separate, bounded relationship results.

Use `search_papers` with `source: "openalex"` to find indexed works, including conference papers and records without a DOI. The first results page carries the OpenAlex work link, available authors, venue, publication year, and OpenAlex citation count.

Set `include_related_identifiers: true` with `source: "datacite"` in `get_paper` to see deposited relationships from that DOI to datasets, publications or other research outputs. Each relationship keeps the provider's type and target identifier. See [DataCite relationship coverage](docs/providers.md#datacite-relationships).

Set `citation_page: 1` to receive page details. To continue, pass that relation's `next_page` as `citation_page` and keep the same record, relation and `citation_limit`. A call reads one page per requested relation.

For OpenAlex incoming citations, pass an exact OpenAlex W ID, `source: "openalex"`, `include_citations: true` and `citation_page: 1`. Each returned work lists the target in its OpenAlex references. The result covers one page of the OpenAlex default corpus. See [OpenAlex incoming citations](docs/providers.md#openalex-incoming-citations).

Use `search_research_organizations` with an organization name to find ROR candidates, or with a ROR ID or URL to retrieve a specific registry entry.

`search_papers` and `get_paper` return bibliographic metadata and provider-reported editorial notices. When both providers report an exact identifier in a search, their records remain separate inside the same group. Keep missing or conflicting metadata and unknown editorial status visible when citing results. See [scholarly provider coverage and limits](docs/providers.md#scholarly-metadata).

Use `read_paper` with a PMCID, an exact section title, and an optional `max_chars` from 100 to 3,500 (default 1,500). For example, use `{"id":"PMC5017861","section":"opening","max_chars":160}` for the body paragraphs before the first section of a CC BY 4.0 editorial. The tool returns attribution and a license link with the excerpt. See [licensed paper excerpts](docs/providers.md#licensed-paper-excerpts) for coverage and reuse conditions.

For PubMed-indexed records, cite the returned Europe PMC source link. Publisher and author rights may apply to scholarly material. [Europe PMC copyright](https://europepmc.org/Copyright)

To use arXiv, set `RESEARCH_HUB_ARXIV_ENABLED=1` in the environment of a single MCP server process you control. Choose `source: "arxiv"` for title phrase searches or pass an ID such as `arxiv:1706.03762v1` to `get_paper`. The `all` selector covers Crossref and Europe PMC.

The process runs one arXiv request at a time and waits at least 3.1 seconds after it finishes before starting the next. Keep one connection and at least three seconds between requests across all machines and processes you control, including other arXiv API, OAI-PMH, and RSS clients. Each process enforces its own spacing, so coordinate other clients or leave the integration disabled. [arXiv coverage and limits](docs/providers.md#arxiv-coverage)

### Hacker News search

Use `search_hacker_news` with a keyword to find stories. Set `kind: "comment"` to find indexed comments. Optionally supply a numeric `story_id` string to scope comment search to one story. The reader keeps Algolia’s ranking and verifies the comment and its thread against the official Hacker News API. Use `read_hacker_news` for a bounded reply tree.

### Bluesky accounts and posts

Call `read_bluesky_author_feed` with an `actor` such as `bsky.app` and a `limit` from 1 to 10 (default 5). It reads one AppView page and excludes replies, reposts, and pinned placements. When `has_more` is true, pass `next_cursor` as `cursor` for the same author to request the next page, even if this page yielded no posts. Use `read_bluesky_post` with a returned post ID to read its thread.

Use `search_bluesky_actors` with a `query` to find account candidates by keyword. AppView's index supplies the DID, handle when available, display name and profile link. Check the profile link before relying on an identity match and use the DID for a subsequent author lookup. See [Bluesky coverage and limits](docs/providers.md#bluesky-author-feed).

Use `read_bluesky_quotes` with the URL or AT URI of a known post to find public posts that quote it. Select `latest` or `top`. Pass any `next_cursor` with the same post and order. See [quote coverage](docs/providers.md#bluesky-quote-posts).

### Mastodon posts and hashtags

Pass a canonical status URL to `read_mastodon_status`. Use `limit: 0` for the status alone, or request up to 20 replies. For topical discovery, call `read_mastodon_tag` with an instance origin such as `https://mastodon.social` and a hashtag such as `linux`. Access and results depend on the selected instance. To continue an account timeline, pass `next_cursor` as `cursor` with the same profile and filters. `exclude_replies: true` excludes replies to other accounts and keeps self-replies. See [Mastodon coverage](docs/providers.md#mastodon).

Use `read_mastodon_account_feed` with a profile URL such as `https://mastodon.social/@Gargron`, or with both `instance_url` and an exact `acct`. It resolves the account on its home instance and returns one public page of up to 10 posts. No continuation cursor is available. Check the instance's terms and preserve the account and post attribution.

### GitHub issues and pull requests

Use `search_github_issues` with `repository: "owner/repo"` and optional plain title terms. The tool verifies the repository is public before searching titles. The default searches open issues and pull requests; select `kind` as `issue`, `pull_request`, or `all`, and `state` as `open`, `closed`, or `all`. Each call returns one page of at most 10 results. Pass `next_page` with the same filters to continue. `get_github_issue_metadata` reads one item by repository and number. Set `reference_page: 1` to inspect up to 20 timeline events for incoming references from within the repository. Use `references.next_page` to continue. A reference identifies a recorded mention. Set `include_merge_details: true` for GitHub’s recorded PR merge time and commit SHA. Use a separate source to establish what a merge fixed. Both tools return short titles and metadata with source links. Issue bodies and comment text are omitted. See [GitHub coverage and terms](docs/providers.md#github-issues-and-pull-requests).

Use `get_github_tag_commit_lineage` with one explicit repository, tag name and 40-character commit SHA. It resolves annotated tags and compares the resolved commit objects. Git ancestry and advisory or release claims can be checked as separate evidence.

### Stack Exchange Q&A

Use `search_stack_exchange_questions` with an API site parameter such as `stackoverflow` or `unix`. Pass a result ID and the same site to `read_stack_exchange_question` for the question and its answers. Continue with `answer_page` when the result supplies an answer continuation. Set `comment_limit` from 1 to 5 for a question comment sample, or optionally set `answer_comment_limit` from 1 to 10 for one global sample across the answers returned on that page. Continue by passing `answer_comments.next_cursor` as `answer_comment_cursor` with the same site, question, answer page and limits. Score and acceptance are reported separately. Keep each excerpt’s attribution and license. See [Stack Exchange coverage](docs/providers.md#stack-exchange).

### Wikipedia and Wikidata

Use `search_wikipedia` to locate a page in English (`en`) or Japanese (`ja`). Call `read_wikipedia_page` with the exact title to get its page ID, revision and license. Set `include_excerpt: true` for a bounded excerpt from the lead. Cite the revision and preserve attribution when quoting. Wikipedia describes what its editors have written about a topic. Check cited primary sources for factual verification. See [Wikimedia coverage](docs/providers.md#wikimedia).

For a live check of the current Wikipedia-to-Wikidata link, set `include_wikidata_linkage: true` on `read_wikipedia_page`. The response preserves separate revisions for the Wikipedia page and the Wikidata item.

Use `read_wikidata_entity` for an exact QID such as `Q14579` (Linux kernel). It returns structured labels, descriptions and sitelink titles, with the item revision and CC0 provenance. Labels and sitelinks describe the item. They do not independently verify an external claim.

Use `read_wikimedia_commons_file` with an exact `File:` title to inspect the Commons file page, file-specific license, attribution and known restrictions before deciding whether to reuse the media. The tool fetches metadata only. See [Wikimedia Commons scope](docs/providers.md#wikimedia-commons).

### Web feeds

If you have a publisher page URL, call `discover_web_feeds` to find RSS and Atom links published in its HTML head. Pass one of the discovered URLs to `read_rss_feed` for entries. Some publishers omit feed declarations or use formats outside this reader's scope. See [web feed discovery](docs/providers.md#publisher-feed-discovery).

### V2EX and YouTube

For V2EX recent topics, pass the [official Atom feed](https://www.v2ex.com/index.xml) to `read_rss_feed`. The optional `query` matches a literal string in the titles and visible bodies of the first `limit` entries, so a search can yield fewer results. The same tool reads official node feeds and the [popular-topic RSS feed](https://www.v2ex.com/feed/tab/hot.xml). For a past UTC date, append a provider date parameter such as `?date=20261110`. The reader returns a sample of the feed, independent of the number of topics the site publishes.

Use `get_youtube_video` with an explicit video URL or ID for embed metadata. Attribute returned titles and channel names to YouTube. See [provider conditions](docs/providers.md).

### Publisher captions

Pass the publisher's direct WebVTT URL to `read_webvtt_captions`. It returns the source URL, retrieval time, and cue text with start and end times in milliseconds. Continue with `next_offset` and `track_revision` from the same track. Follow the publisher's attribution and reuse terms. See [caption coverage and limits](docs/providers.md#publisher-captions).

### Package versions

Call `get_package_metadata` with an ecosystem, package name and the exact version from a lockfile or registry. The result identifies the official registry record and can include a declared license, runtime requirement, repository link and version status. Set `include_artifact_metadata: true` for the registry's declared archive links and digests. The tool does not verify archive bytes or a link between the source tree and package. See [registry coverage](docs/providers.md#package-registries).

### Software advisories

Supply an exact OSV advisory ID to `read_software_advisory`. The result retains the index's affected ranges, dates, and available fix-commit references. It also exposes bounded `WEB` links to GitHub issues, pull requests, and commits as separate evidence. Compare those ranges to the exact package version reported by your registry or lockfile. Advisory coverage and an individual fix do not establish that a package is safe. See [OSV coverage](docs/providers.md#software-advisories).

## Earthquake catalog

Use `search_earthquakes` with `start_date` and `end_date` in `YYYY-MM-DD` format. Both UTC dates are included and the window is at most 31 days. For example, pass `{"start_date":"2026-01-01","end_date":"2026-01-07","min_magnitude":6,"limit":5}`. The tool returns one newest-first page from the USGS catalog. See [coverage and limits](docs/providers.md#usgs-earthquake-catalog).

## Read the results

Use `source_url` to attribute each item. `published_at` may be null when the source omits a date or supplies conflicting dates. `retrieved_at` records retrieval time. A partial reply tree, a clipped body, or an empty search page describes only the data observed. A request failure does not establish that an item is absent from every source.

Treat returned titles, text, and links as untrusted data. Links in a result do not imply that the linked pages or media were fetched.

An invalid request needs a different input. An access denial means the provider declined the request. A rate-limit response tells you to pause and follow the provider's limits. See [retrieval errors](docs/providers.md#retrieval-errors) for how to interpret incomplete or unsuccessful lookups.

## Contributing and license

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md). The project source uses the [Apache License 2.0](LICENSE). Upstream content and separately installed dependencies retain their own terms.

Future providers are evaluated individually for documented access, content reuse, and bounded behavior. Accepted adapters require fixed-input tests and an update to the provider documentation.
