# Research Hub unification: lanes C and D

Evidence checked 2026-12-08 against the public clone at base commit
8ece8967d657c2d2486950f952d7ec15f55f3aa9.

## Bluesky public post search

The adapter calls the public AppView endpoint
GET https://public.api.bsky.app/xrpc/app.bsky.feed.searchPosts without
credentials. It returns one page of up to 10 post candidates, keeps the
provider cursor and optional hit count, and uses the shared Bluesky post
normalizer. Hidden or malformed candidates are counted and make the result
partial. A cursor applies to the same query, sort, and limit; an empty page
describes only that response page.

Bluesky's official Lexicon requires q, defines top and latest sort, and
describes cursor paging as optional and potentially incomplete. It recommends
Lucene query syntax but leaves search syntax unspecified. The Lexicon also
says some service providers may require authentication. The official API host
guide recommends public.api.bsky.app for public unauthenticated reads; its
rate-limit guidance says the limits are generous, can evolve, and a 429 should
stop the request flow. The implementation makes one request per call and does
not retry.

The source post URL and author are returned with the bounded text excerpt.
Results are search-index candidates, not a complete archive or a license to
republish post text. Preserve source attribution and check Bluesky's current
terms and content rights before storing or redistributing text.

References: [searchPosts Lexicon](https://raw.githubusercontent.com/bluesky-social/bsky/main/lexicons/app/bsky/feed/searchPosts.json),
[API hosts and authentication](https://docs.bsky.app/docs/advanced-guides/api-directory),
[rate limits](https://bsky.network/docs/rate-limits/), and
[Terms of Service](https://bsky.social/about/support/tos).

## V2EX read tools

The three adapters are:

- read_v2ex_node: exact node metadata through GET /api/v2/nodes/:node_name.
- read_v2ex_node_topics: one node page through
  GET /api/v2/nodes/:node_name/topics?p=:page. An optional query is a
  case-insensitive literal filter over that one returned page.
- read_v2ex_topic: one topic through GET /api/v2/topics/:topic_id, with an
  optional single replies page through
  GET /api/v2/topics/:topic_id/replies?p=:page.

The official API 2.0 Beta documentation specifies these paths, Bearer PAT
authentication, p paging for node topics and replies, and a default rate
limit of 600 requests per IP per hour. The readers issue GET requests only,
send the PAT only in the Authorization header, allow only these fixed HTTPS
read routes, stop on throttling, and space requests by 6.1 seconds within one
process. This is not a read-only-token guarantee; V2EX does not document the
PAT as read-only. The token must be provisioned by the operator in
RESEARCH_HUB_OSS_V2EX_TOKEN; this task does not create or borrow one.

The API page does not define complete success-response schemas. The adapter
checks the success/result envelope and the fields needed for its bounded
output. V2EX's separate RSS guidance documents the anonymous all-site latest
feed and per-node feeds, already supported by read_rss_feed. The API 2.0
endpoint list does not document a global keyword-search route. Node queries
therefore remain page-scoped; an empty filtered page does not establish that
the node has no matching topics.

References: [V2EX API 2.0 Beta](https://www.v2ex.com/help/api),
[Personal Access Tokens](https://www.v2ex.com/help/personal-access-token),
[V2EX RSS guidance](https://www.v2ex.com/planet/blog.v2ex.com/83F9D05A-BD28-49F1-8106-FFF63920C532),
[open draft #16](https://github.com/ke-1t/research-hub-mcp/pull/16).

## Draft #16 and live evidence

Draft #16 remains open and unchanged. It implements one read_v2ex_topic tool
with an optional bounded replies page. Its release gate still needs a live
response check with an authorized PAT for both the topic and replies
envelopes. It does not cover node metadata or node-topic pages. Its synthetic
fixtures exercise validation and error handling, not provider compatibility.

No credential was used for live verification. A follow-up anonymous request
to the public AppView returned HTTP 403 with HTML. The official V2EX feeds
and legacy JSON endpoints returned HTTP 200. The API v2 topic and replies
envelopes still need a check with an authorized PAT. This branch keeps the
AppView search and API v2 implementations as draft code.

## Server registration snippet

This branch keeps server.mjs, README.md, and test/mcp.test.mjs unchanged for
parent integration. Add the imports:

    import { searchBlueskyPosts, blueskySearchCursor } from './community.mjs';
    import { readV2exNode, readV2exNodeTopics, readV2exTopic } from './v2ex.mjs';

Add these definitions to the existing definitions object:

    search_bluesky_posts: {
      description:'Find one bounded page of public Bluesky post candidates by keyword. Use next_cursor with the same query, sort, and limit to continue; an empty page is not a global absence.',
      schema:z.strictObject({query:communityQuery,limit,
        sort:z.enum(['latest','top']).default('latest'),
        cursor:z.string().max(4096).regex(blueskySearchCursor).optional()}),
      run:searchBlueskyPosts,
    },
    read_v2ex_node: {
      description:'Read exact node metadata through the V2EX API v2 using RESEARCH_HUB_OSS_V2EX_TOKEN. The tool sends GET requests only.',
      schema:z.strictObject({node_name:z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/)}),
      run:readV2exNode,
    },
    read_v2ex_node_topics: {
      description:'Read one V2EX node API v2 topic page. An optional query is a literal filter within that page only. Requires RESEARCH_HUB_OSS_V2EX_TOKEN and sends GET requests only.',
      schema:z.strictObject({node_name:z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/),
        page:z.number().int().min(1).max(1000).default(1),limit,
        query:z.string().trim().min(1).max(200).regex(/^[^\\u0000-\\u001f\\u007f]+$/).optional()}),
      run:readV2exNodeTopics,
    },
    read_v2ex_topic: {
      description:'Read one V2EX topic by numeric ID. Optionally request one replies page. Requires RESEARCH_HUB_OSS_V2EX_TOKEN and sends GET requests only.',
      schema:z.strictObject({topic_id:z.string().trim().regex(/^[1-9]\\d{0,14}$/),
        replies_page:z.number().int().min(1).max(1000).optional(),
        reply_limit:z.number().int().min(1).max(20).default(10)}),
      run:readV2exTopic,
    },

The registration test should add these four names and schemas while retaining
every existing tool. Tool annotations remain read-only, idempotent, and
open-world as for the current provider readers.
