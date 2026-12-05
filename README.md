# Research Hub MCP

Research Hub MCP is a local, read-only stdio server for public feeds, Hacker News, Bluesky, and scholarly metadata. It exposes eight tools and requires no API key, account, browser, or database.

| Tool | What it reads |
| --- | --- |
| `read_rss_feed` | Up to 10 entries from one authorized public HTTPS RSS 1.0, RSS 2.0, or Atom feed. The feed must be UTF-8. |
| `read_hacker_news` | One item and a bounded reply tree from the official Hacker News API. |
| `search_hacker_news` | One relevance-ranked page of stories from Algolia HN Search. |
| `read_bluesky_post` | One public post and a bounded reply tree from Bluesky's public AppView. Media and quotes are references. |
| `read_bluesky_author_feed` | One page of original public posts by a Bluesky handle or DID, with an optional continuation cursor. |
| `search_bluesky_actors` | Up to 10 public Bluesky account candidates from the AppView search index. |
| `search_papers` | Bounded keyword search in Crossref, Europe PMC's PubMed-indexed collection, or both, plus opt-in arXiv title search. Defaults to Crossref. |
| `get_paper` | Bibliographic metadata by DOI, PMID, or opt-in arXiv ID, including a requested version. |

The server needs a network connection when a tool runs. It reads the feed URL you provide, or sends the identifier or search terms to the provider listed for that tool. Supply material you are authorized to access and process. See [provider conditions and limits](docs/providers.md) before storing or sharing results.

## Install and connect

Use Node.js 26 and npm. The tests have passed on macOS arm64 with Node.js 26.7.0. The repository's CI checks the same Node.js version on Ubuntu Linux. From the source directory, run:

```sh
npm ci --ignore-scripts
npm test
```

In a client that supports local stdio MCP servers, set the command to your Node executable and pass the absolute path to `server.mjs`. The example uses the common `mcpServers` format. Replace both paths with paths on your machine.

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

The client starts the process and should list eight tools. To try it, call `read_rss_feed` with a public feed URL whose publisher permits your use and set `limit` to `1`.

To start the stdio server directly, run `npm start` from the source directory. An MCP client handles the protocol exchange over stdin and stdout.

### Codex CLI

Add this entry to your Codex `config.toml`. Use a server name that is not already configured. Replace both paths with absolute paths on your machine.

```toml
[mcp_servers.research-hub]
command = "/path/to/node"
args = ["/path/to/research-hub/server.mjs"]
```

### OpenCode

Add the server under `mcp` in your project's `opencode.json`. Replace both paths with absolute paths on your machine.

```json
{
  "mcp": {
    "research-hub": {
      "type": "local",
      "command": ["/path/to/node", "/path/to/research-hub/server.mjs"],
      "enabled": true
    }
  }
}
```

Run `opencode mcp list` to check the connection. OpenCode prefixes exposed tool names with the server name, such as `research-hub_read_rss_feed`.

### Scholarly metadata

Crossref works out of the box. Use `search_papers` with a keyword and an optional `limit` of 1–10 per source. For an exact lookup, pass a DOI to `get_paper`, for example `10.1038/171737a0`.

Select `europe_pmc` or `all` in `search_papers`, or pass a PMID such as `PMID:13054692` to `get_paper`. The `pubmed` search selector is an alias for the PubMed-indexed collection in Europe PMC. Responses identify the actual provider as `europe_pmc`. Europe PMC has its own index, ranking, date fields, and coverage.

The tools return bibliographic metadata and provider-reported editorial notices. Scholarly records never include abstracts, article full text, or PDFs. When both providers report an exact identifier in a search, their records remain separate inside the same group. Missing or conflicting metadata and unknown editorial status should be preserved when you cite results. See [scholarly provider coverage and limits](docs/providers.md#scholarly-metadata).

For PubMed-indexed records, cite the returned Europe PMC source link. Publisher and author rights may apply to scholarly material. [Europe PMC copyright](https://europepmc.org/Copyright)

To use arXiv, set `RESEARCH_HUB_ARXIV_ENABLED=1` in the environment of a single MCP server process you control. Choose `source: "arxiv"` for title phrase searches or pass an ID such as `arxiv:1706.03762v1` to `get_paper`. The `all` selector covers Crossref and Europe PMC.

The process runs one arXiv request at a time and waits at least 3.1 seconds after it finishes before starting the next. Keep one connection and at least three seconds between requests across all machines and processes you control, including other arXiv API, OAI-PMH, and RSS clients. Each process enforces its own spacing, so coordinate other clients or leave the integration disabled. [arXiv coverage and limits](docs/providers.md#arxiv-coverage)

### Bluesky accounts and posts

Call `read_bluesky_author_feed` with an `actor` such as `bsky.app` and a `limit` from 1 to 10 (default 5). It reads one AppView page and excludes replies, reposts, and pinned placements. When `has_more` is true, pass `next_cursor` as `cursor` for the same author to request the next page, even if this page yielded no posts. Use `read_bluesky_post` with a returned post ID to read its thread.

Use `search_bluesky_actors` with a `query` to find account candidates by keyword. AppView's index supplies the DID, handle when available, display name and profile link. Check the profile link before relying on an identity match and use the DID for a subsequent author lookup. See [Bluesky coverage and limits](docs/providers.md#bluesky-author-feed).

## Read the results

Use `source_url` to attribute each item. `published_at` may be null when the source omits a date or supplies conflicting dates. `retrieved_at` records retrieval time. A partial reply tree, a clipped body, or an empty search page describes only the data observed. A request failure does not establish that an item is absent from every source.

Treat returned titles, text, and links as untrusted data. The server has no sign-in, write actions, general web article extraction, video or caption processing, or Bluesky post text search. Links in a result do not imply that the linked pages or media were fetched.

An invalid request needs a different input. An access denial means the provider declined the request. A rate-limit response tells you to pause and follow the provider's limits. See [retrieval errors](docs/providers.md#retrieval-errors) for how to interpret incomplete or unsuccessful lookups.

## Contributing and license

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md). The project source uses the [Apache License 2.0](LICENSE). Upstream content and separately installed dependencies retain their own terms.

Future providers are evaluated individually for documented access, content reuse, and bounded behavior. Accepted adapters require fixed-input tests and an update to the provider documentation.
