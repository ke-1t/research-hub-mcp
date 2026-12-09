# Research Hub MCP

Research Hub MCP is a local, read-only stdio server for public feeds, GitHub repositories and developer activity, Hacker News stories, comments and user submissions, Bluesky, Mastodon, Stack Exchange, Wikipedia and Wikidata, YouTube metadata, publisher captions, and research discovery. Default tools need no provider account, browser, or database. Optional tools use the operator's own approved provider credentials. See [provider coverage and conditions](docs/providers.md) before enabling them.

| Tool | What it reads |
| --- | --- |
| `read_web_article` | Bounded plain text and publisher-declared metadata from an authorized HTTPS article page. |
| `discover_web_feeds` | Up to 5 RSS or Atom feed links declared by an authorized publisher page. |
| `read_rss_feed` | Up to 10 entries from one authorized public HTTPS RSS 1.0, RSS 2.0, or Atom feed, optionally filtered by a literal keyword. |
| `read_hacker_news` | One item and a bounded reply tree from the official Hacker News API. |
| `read_hacker_news_user_submissions` | One page of public submission IDs from an HN user, resolved through the item reader with visibility and source-window coverage preserved. |
| `search_hacker_news` | One relevance-ranked page of stories or comments from Algolia HN Search. |
| `search_github_issues` | One bounded page of issue or pull request metadata from one explicitly named public GitHub repository. |
| `read_github_user_activity` | One anonymous page of public followers, following, and user events with repository and linked item IDs checked. |
| `get_github_issue_metadata` | Metadata for one public issue or pull request by repository and number. |
| `get_github_tag_commit_lineage` | Exact public tag target and commit ancestry, with optional published GitHub release metadata. |
| `read_bluesky_post` | One public post and a bounded reply tree from Bluesky's public AppView. Media and quotes are references. |
| `read_bluesky_quotes` | One page of public posts that quote a known Bluesky post, with a continuation cursor when available. |
| `read_bluesky_author_feed` | One page of original public posts by a Bluesky handle or DID, with an optional continuation cursor. |
| `list_bluesky_account_relationships` | Read one anonymous AppView page of followers or followed accounts by handle or DID. |
| `list_bluesky_repost_accounts` | Read one anonymous AppView page of accounts that reposted an exact public post. |
| `search_bluesky_actors` | Up to 10 public Bluesky account candidates from the AppView search index. |
| `search_bluesky_posts` | Bounded keyword-matched Bluesky links from one SkySearch RSS response. |
| `search_x_recent_post_links` | IDs and links from one recent X API page using an approved app-only bearer token. |
| `list_v2ex_topics` | One bounded anonymous hot or latest topic sample. |
| `search_v2ex_recent_topics` | Literal matching within one anonymous latest-topic sample. |
| `read_v2ex_node_topics` | One paginated V2EX node-topic page; requires an optional server-environment PAT. |
| `read_v2ex_topic` | One V2EX topic and a bounded sample of flat replies. |
| `read_mastodon_status` | One public Mastodon post and, optionally, a bounded public reply sample. |
| `read_mastodon_account_feed` | One bounded page of public posts for an exact home account, with a local continuation cursor when provided. |
| `read_mastodon_account_relationships` | One page of public followers or following for a matched home account, with profile selectors for chaining into the account feed. |
| `read_mastodon_tag` | Up to 10 local public posts tagged on one specified Mastodon instance. |
| `search_stack_exchange_questions` | One title-search page from a named Stack Exchange site with a continuation when available. |
| `read_stack_exchange_question` | A question and one page of answers, with optional question comments and answer-comment pagination. |
| `search_wikipedia` | Page candidates and available search descriptions from English or Japanese Wikipedia. |
| `read_wikipedia_page` | Page identity, latest revision and license, with optional attributed lead excerpt and verified current Wikidata linkage. |
| `read_wikidata_entity` | Labels, descriptions, sitelinks and revision metadata for one exact Wikidata QID. |
| `read_wikimedia_commons_file` | File identity, timestamps, and file-specific license and attribution metadata for one Commons file. |
| `search_youtube` | Up to 10 public video results from one official API page; choose relevance or date and continue with its page token. Requires a Public Research Hub authorized key. |
| `get_youtube_video` | YouTube title and channel for one embeddable video ID or URL, from the provider's oEmbed response. |
| `read_bilibili_authorized_archive` | Whitelisted metadata for one creator-authorized Bilibili archive through the official Open Platform API. No media is returned. |
| `transcribe_local_audio_sample` | Optional CPU transcription of an authorized local WAV sample. |
| `transcribe_authorized_public_audio` | Optional CPU transcription of a rights-holder-authorized WAV from one operator-configured public HTTPS origin. |
| `read_youtube_authorized_captions` | Optional YouTube OAuth caption-track discovery and one bounded page per selected track. |
| `read_webvtt_captions` | Up to 10 timestamped cues from an authorized, direct HTTPS WebVTT file. |
| `search_papers` | Bounded search in Crossref, Europe PMC, DataCite, OpenAlex, or opt-in arXiv. Defaults to Crossref. |
| `get_paper` | Metadata by DOI, PMID, PMCID, OpenAlex work ID, or opt-in arXiv ID, with explicit index selection where supported. |
| `read_paper` | A bounded excerpt from a Europe PMC article whose identity and CC BY 4.0 license can be verified. |
| `search_research_organizations` | ROR organization name search or exact lookup by ROR identifier. |
| `search_earthquakes` | A bounded page of USGS catalog earthquake events for a UTC date range. |
| `get_package_metadata` | Metadata for one exact public package version, with optional archive digest verification or npm publication-time lookup. |
| `search_package_advisories` | One OSV advisory-candidate page for a specified npm, PyPI, or crates.io package version. |
| `read_software_advisory` | One exact public OSV advisory with reported package ranges, typed fix references and separate GitHub web references. |

The server needs a network connection when a tool runs. It reads the publisher page, feed or caption URL you supply, or sends the identifier or search terms to the provider listed for that tool. Supply material you are authorized to access and process. See [provider conditions and limits](docs/providers.md) before storing or sharing results.

## Choose a tool

Use your client's web search to find unfamiliar sources. Use Research Hub to check a known source by its URL, DOI, repository and tag, or other provider identifier.

- For an article URL, use `read_web_article` and check that `source_url` identifies the intended article. Use the publisher's page when static extraction is incomplete.
- For an editorial-status question, call `get_paper` with the exact DOI and `cross_check_status`. Keep each provider's status and notices attributed. Request deposited references or an incoming-citations page in a separate call.
- For a software fix, use `read_software_advisory` to identify the reported fix and version range, then use `get_github_tag_commit_lineage` with the full commit SHA and release tag to check whether the fix is included.
- For a known YouTube video ID, `get_youtube_video` verifies the title and channel. Use the video page for the publication date and description.

## Install and connect

Use Git, Node.js 24.23.0 or later in the 24.x line, or Node.js 26.x, and the npm bundled with Node.js. This release is tested with Node.js 24.23.0 on macOS arm64 and Ubuntu Linux, and Node.js 26.x on both platforms. Clone the [v1.19.0 release](https://github.com/ke-1t/research-hub-mcp/releases/tag/v1.19.0) and install its locked dependencies.

```sh
node -v
git clone --branch v1.19.0 --depth 1 https://github.com/ke-1t/research-hub-mcp.git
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

The client starts the process and lists the tools included in the installed version; this checks local registration, not provider availability. For an optional anonymous live smoke request, call `read_hacker_news` with `{"item":"8863","limit":0}`. It reads that item only and does not fetch a linked article. Provider errors or rate limits are not evidence that the item is absent.

### Codex CLI

This configuration was verified with Codex CLI 0.171.0. Add the entry to the Codex configuration at `~/.codex/config.toml`, or under `CODEX_HOME` if you set it. Use a unique server name and replace both paths.

```toml
[mcp_servers.research-hub]
command = "/path/to/node"
args = ["/path/to/research-hub/server.mjs"]
tool_timeout_sec = 85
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
      "timeout": 85000
    }
  }
}
```

Run `opencode mcp list` from the project containing the configuration. OpenCode prefixes exposed tool names with the server name, such as `research-hub_read_rss_feed`.

The MCP connection itself needs only the local Node executable and server path; it calls no hosted model and needs no provider credentials. Interactive use continues to follow the model and account configuration of Codex or OpenCode. These examples give the MCP client 85 seconds to wait for a tool result (`tool_timeout_sec` uses seconds and OpenCode 1.x `timeout` uses milliseconds). This covers the 75-second deadline for a paced V2EX topic and replies lookup.

### Troubleshooting

- If the server is missing or fails to start, check that the client loaded the intended configuration, the configured Node executable reports a supported release with `--version`, and `npm ci --ignore-scripts` completed in the clone. Launch the Node executable and script directly as shown above. MCP stdio reserves stdout for protocol messages. `npm start` also prints a package banner to stdout.
- To check the installed reader outside your client, run `node server.mjs read_hacker_news '{"item":"8863","limit":0}'` from the clone with the same Node executable. This one-shot command prints a JSON result or a provider error. In a client configuration, pass only the script path so the process starts in MCP mode.
- If a result is `partial`, use the returned data with its coverage information and check any per-source error. For `rate_limited`, pause and follow the provider's limits before retrying. Some providers report throttling as HTTP 403. For `timeout`, check both the client and provider deadlines. Time spent waiting for a provider’s request slot can count toward its deadline. See [retrieval errors](docs/providers.md#retrieval-errors).

The examples below are input arguments only; they do not promise a hit or a successful live request. Public indexes can change between calls.

### Follow a public Bluesky research lead

1. For an exact handle or DID, call `list_bluesky_account_relationships` with `direction: "following"` and a limit up to 20. Use the resolved subject DID to cite the starting account.
2. Select up to five accounts from that page using a stated research criterion. Call `read_bluesky_author_feed` with each selected DID and `limit: 3`. When a page has fewer than three eligible posts, continue only within the call budget using that DID's next cursor. Record any remaining gap and retain the exact post IDs.
3. Use `read_bluesky_post` for the exact post and replies. For the post alone, pass `limit: 0, depth: 1`. Use `read_bluesky_quotes` for quote posts, or `list_bluesky_repost_accounts` for reposts. Cite the account or post ID and name the observed relationship.
4. Verify a linked publisher page or paper ID with its reader, or a repository or issue through the official project. Keep link verification, research relevance and account identity separate. Stop at one follow hop and report incomplete pages.

For common follows, compare two bounded first pages by DID and cite both observations. Search for topical statements within the original posts you actually retrieved. For a later check, use the same account, filters and page bounds and compare the observed post IDs. Describe new IDs as newly observed and record gaps when the source page changes.

### Scholarly metadata: editorial status and citations

For an exact DOI comparison, call `get_paper` with `cross_check_status`. The default comparison keeps Crossref and OpenAlex observations separate.

Example input:
`{"id":"10.1016/s0140-6736(97)11096-0","cross_check_status":true}`

Europe PMC is optional: add `include_europe_pmc_status` only when you want its observation too. Its request may time out; a missing or failed observation remains unknown or partial, not a negative editorial finding.

Crossref can return up to 10 DOI references deposited for the exact work with `include_deposited_references`:
`{"id":"10.1016/s0140-6736(97)11096-0","include_deposited_references":true}`

This is outgoing reference metadata from Crossref, with deposit coverage and reported origin; it does not fetch or verify each cited work. See [Crossref deposited reference DOIs](docs/providers.md#crossref-deposited-reference-dois).

For OpenAlex incoming citations, use the exact OpenAlex work ID `W2117847125`, linked to this DOI's record in the [OpenAlex work page](https://openalex.org/works/W2117847125):
`{"id":"W2117847125","source":"openalex","include_citations":true,"citation_page":1,"citation_limit":4}`

This returns one bounded page from the OpenAlex index. Continue with the returned `next_page` as `citation_page` and the same ID and `citation_limit`. See [OpenAlex incoming citations](docs/providers.md#openalex-incoming-citations). Europe PMC reference and citation pages are a separate optional route by PMID or PMCID; request them explicitly because they can time out. See [scholarly coverage](docs/providers.md#scholarly-metadata).

Search defaults to Crossref; select `europe_pmc`, `datacite`, `openalex`, `all`, or opt-in `arxiv` for other coverage. For a licensed Europe PMC excerpt, use an exact PMCID and section, for example `{"id":"PMC5017861","section":"opening","max_chars":160}`. The tool verifies the article and CC BY 4.0 license and returns attribution. arXiv requires `RESEARCH_HUB_ARXIV_ENABLED=1` on one controlled server; coordinate its request spacing across your processes. See [licensed excerpts](docs/providers.md#licensed-paper-excerpts) and [arXiv coverage](docs/providers.md#arxiv-coverage).

### GitHub, Hacker News, and Stack Exchange

These examples are anonymous public lookups. Search pages are bounded and can change; they are request inputs, not promised hits.
For repository discovery, start from GitHub's [security topic](https://github.com/topics/security), then choose an exact public owner/repo. This tool searches issue and pull-request titles inside that repository; it does not search topics or GitHub Security Advisories.

| Tool | Example input | Coverage |
| --- | --- | --- |
| `search_github_issues` | `{"repository":"nodejs/node","query":"security","state":"open","kind":"issue","limit":5}` | One title-search page, at most 10 issue/PR metadata records. Bodies and comments are omitted. |
| `read_github_user_activity` | `{"username":"octocat","limit":3,"page":1}` | Up to three public followers, followed accounts, and events. Each event repository and any issue, PR, or release link is checked by ID. |
| `read_hacker_news_user_submissions` | `{"user":"pg","limit":3,"offset":0}` | Up to three IDs from the official user record, resolved by the existing item reader. Continues with `next_offset`; longer lists are explicitly partial. |
| `search_hacker_news` | `{"query":"Node.js","kind":"story","limit":5}` | One Algolia-ranked story page. Comment matches are checked against Hacker News Firebase and may be `partial`. |
| `search_stack_exchange_questions` | `{"query":"JavaScript fetch","site":"stackoverflow","limit":5}` | One title-search page. Use a returned question ID with the same site to read one bounded answer page. |

Continue searches with the returned page token and the same filters. Continue GitHub activity with the same `limit` and returned section page, and HN submissions with the same `user` and returned `next_offset`. Partial and empty results describe only the reported public page. See [GitHub activity](docs/providers.md#github-public-user-activity) and [Hacker News submissions](docs/providers.md#hacker-news-public-user-submissions). A valid `empty` page describes that index and page only. An `error`, including one nested in a `partial` result, is not evidence that the issue, story, or question is absent. Stack Exchange reports score and acceptance separately; preserve the returned attribution and license. See [GitHub](docs/providers.md#github-issues-and-pull-requests), [Hacker News](docs/providers.md#hacker-news-comment-search), and [Stack Exchange](docs/providers.md#stack-exchange).

### RSS, Bluesky, and Mastodon

These readers use anonymous public endpoints. Feed contents and social timelines vary by publisher, index, visibility rules, and selected Mastodon instance.

| Tool | Example input | Coverage |
| --- | --- | --- |
| `read_rss_feed` | `{"url":"https://www.kernel.org/feeds/all.atom.xml","limit":5}` | Up to five observed entries from Kernel.org's public Atom feed. A query, if supplied, matches only the first limit entries. |
| `read_bluesky_author_feed` | `{"actor":"bsky.app","limit":5}` | One public AppView page; replies, reposts, and pinned placements are excluded. Continue with `next_cursor` for the same actor. |
| `read_mastodon_tag` | `{"instance_url":"https://mastodon.social","hashtag":"linux","limit":5}` | Up to five local public posts from the named instance, not a federated search of every server. |

Use `discover_web_feeds` with an authorized publisher page URL when you do not already have its feed URL. Empty means no eligible entry was observed in the requested page; a hidden or skipped item can make coverage `partial`. Access denial, rate limiting, and malformed feeds are errors. Preserve publisher and author attribution and check reuse terms. See [feed discovery](docs/providers.md#publisher-feed-discovery), [Bluesky](docs/providers.md#bluesky-author-feed), and [Mastodon](docs/providers.md#mastodon).

### Wikipedia, Wikidata, and Commons

| Tool | Example input | Coverage |
| --- | --- | --- |
| `search_wikipedia` | `{"query":"Linux kernel","language":"en","limit":5}` | Page candidates from one language edition. |
| `read_wikipedia_page` | `{"title":"Linux kernel","language":"en","include_wikidata_linkage":true}` | Current page and revision metadata; optional excerpt is pinned to that revision, and the live Wikidata linkage is a separate observation. |
| `read_wikidata_entity` | `{"qid":"Q14579","languages":["en","ja"],"sites":["enwiki","jawiki"]}` | Labels, descriptions, and sitelinks for that exact QID and selected fields. |
| `read_wikimedia_commons_file` | `{"title":"File:Tux.svg"}` | File metadata only; this example has a trademark restriction and partial rights coverage. |

For Linux kernel, the linked Wikidata entity is Q14579; compare the page and item revision links rather than treating labels as independent verification. A missing field or unavailable linkage remains unknown or `partial`; it is not evidence that the page or item has no such data. File:Tux.svg has a trademark restriction and partial rights coverage. Commons license and attribution fields are observations from the file record, not permission to reuse. A missing page or failed provider request is an `error`. Cite the returned revision and source links. See [Wikimedia coverage](docs/providers.md#wikimedia) and [Commons scope](docs/providers.md#wikimedia-commons).

### Package versions

Call `get_package_metadata` with an ecosystem, package name, and exact version from a lockfile or registry. The result reports registry metadata and can include declared artifact links and digests. Add an exact registry-listed `verify_artifact_filename` to compare one archive against the strongest supported declared digest. The archive is read in memory within a 1 MiB limit without extraction or execution. See [registry coverage](docs/providers.md#package-registries).

### Package advisories and fix evidence

1. Start from a lockfile's package ecosystem, name, and version. For example, call `search_package_advisories` with `{"ecosystem":"npm","name":"cross-spawn","version":"7.0.4"}`. Pass a returned `next_page_token` as `page_token` with the same input if more OSV results are needed.
2. Use a returned ID with `read_software_advisory`. For example, `{"id":"GHSA-3xgq-45jj-v275"}` retrieves that advisory record. Check its withdrawal state, reported version ranges, source, and reference types. A partial record can flag malformed or duplicate aliases and inconsistent range events while preserving the usable evidence.
3. If a reference identifies a public pull request, use `get_github_issue_metadata` with its repository and number and `include_merge_details: true`. Use `get_github_tag_commit_lineage` with the exact tag and verified full SHA.
4. Call `get_package_metadata` for the exact registry version with `include_artifact_metadata: true` to inspect the registry-declared archive link and digest. For byte integrity, pass the file name from that result as `verify_artifact_filename`. For example, use `{"ecosystem":"npm","name":"cross-spawn","version":"7.0.5","verify_artifact_filename":"cross-spawn-7.0.5.tgz"}`. Use the reported verification status as evidence for the observed archive.

An empty search covers this OSV query. It supplies no safety verdict. Related advisory IDs can describe the same issue. Git ancestry, a registry digest, and completed remediation each require their own evidence. See [OSV coverage](docs/providers.md#software-advisories).

### Other readers

The tool table also includes Bluesky quote pages, Mastodon account feeds and status threads, GitHub tag lineage, Stack Exchange answer/comment pages, ROR organization lookup, YouTube Data API search and oEmbed metadata, and authorized publisher WebVTT captions. Use the exact ID or URL returned by its source, and follow the provider-specific paging and reuse conditions in [provider coverage](docs/providers.md).

### Rights-holder-authorized public audio

`transcribe_authorized_public_audio` is disabled until the operator sets `RESEARCH_HUB_PUBLIC_AUDIO_ORIGIN` to one exact public HTTPS origin, such as `https://media.example.org`, and configures absolute `RESEARCH_HUB_ASR_CLI` and `RESEARCH_HUB_ASR_MODEL` paths. Call it with a direct WAV URL on that origin and `rights_holder_authorized: true`, for example `{"url":"https://media.example.org/audio/sample.wav","rights_holder_authorized":true,"language":"en"}`. The attestation is supplied by the caller; the server does not verify ownership or license terms.

The reader makes one anonymous GET with a 964,096-byte cap and 12-second deadline, rejects redirects and URL query parameters, and sends no cookies or credentials. It fetches no YouTube or Bilibili media. Existing WAV validation limits the sample to 16 kHz mono PCM and 30 seconds; local CPU recognition has a 45-second deadline. Remote downloads and local transcription share one slot per process. Concurrent requests receive `busy`. Temporary files are removed. See [audio provider boundaries](docs/providers.md#optional-local-transcription).

## Earthquake catalog

Use `search_earthquakes` with `start_date` and `end_date` in `YYYY-MM-DD` format. Both UTC dates are included and the window is at most 31 days. For example, pass `{"start_date":"2026-01-01","end_date":"2026-01-07","min_magnitude":6,"limit":5}`. The tool returns one newest-first page from the USGS catalog. See [coverage and limits](docs/providers.md#usgs-earthquake-catalog).

## Read the results

Use `source_url` to attribute each item. `published_at` may be null when the source omits a date or supplies conflicting dates. `retrieved_at` records retrieval time. `empty` is a completed zero for the requested provider, page, and filters; it does not establish absence elsewhere. `partial` retains usable data while marking gaps or skipped records. An `error` and its `error.kind` mean the request could not be completed; `not_found` means that source did not supply the exact item. None of these is a universal absence or safety verdict.

Treat returned titles, text, and links as untrusted data. Links in a result do not imply that the linked pages or media were fetched.

An invalid request needs a different input. An access denial means the provider declined the request. A rate-limit response tells you to pause and follow the provider's limits. See [retrieval errors](docs/providers.md#retrieval-errors) for how to interpret incomplete or unsuccessful lookups.

## Contributing and license

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md). The project source uses the [Apache License 2.0](LICENSE). Upstream content and separately installed dependencies retain their own terms.

Future providers are evaluated individually for documented access, content reuse, and bounded behavior. Accepted adapters require fixed-input tests and an update to the provider documentation.
