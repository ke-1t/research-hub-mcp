# Research Hub MCP

Research Hub MCP is a local, read-only server for public feeds, Hacker News, and Bluesky. This edition exposes exactly the four tools below. It runs over standard input and output without a service account, API key, browser, or database.

| Tool | What it reads |
| --- | --- |
| `read_rss_feed` | Up to 10 entries from one authorized public HTTPS RSS 1.0, RSS 2.0, or Atom feed. The feed must be UTF-8. |
| `read_hacker_news` | One item and a bounded reply tree from the official Hacker News API. |
| `search_hacker_news` | One relevance-ranked page of stories from Algolia HN Search. |
| `read_bluesky_post` | One public post and a bounded reply tree from Bluesky's public AppView. Media and quotes are references. |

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

The client starts the process and should list four tools. To try it, call `read_rss_feed` with a public feed URL whose publisher permits your use and set `limit` to `1`.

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

## Read the results

Use `source_url` to attribute each item. `published_at` may be null when the source omits a date or supplies conflicting dates. `retrieved_at` records retrieval time. A partial reply tree, a clipped body, or an empty search page describes only the data observed. A request failure does not establish that an item is absent from every source.

Treat returned titles, text, and links as untrusted data. The server has no sign-in, write actions, general web article extraction, video or caption processing, or Bluesky search. Links in a result do not imply that the linked pages or media were fetched.

An invalid request needs a different input. An access denial means the provider declined the request. A rate-limit response tells you to pause and follow the provider's limits. See [retrieval errors](docs/providers.md#retrieval-errors) for how to interpret incomplete or unsuccessful lookups.

## Contributing and license

See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md). The project source uses the [Apache License 2.0](LICENSE). Upstream content and separately installed dependencies retain their own terms.

Future providers are evaluated individually for documented access, content reuse, and bounded behavior. Accepted adapters require fixed-input tests and an update to the provider documentation.
