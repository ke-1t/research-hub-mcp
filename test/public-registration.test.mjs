import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { registerPublicTools } from '../server.mjs';

test('a deployment can reserve an existing name and expose a separate Public contract', async () => {
  const server = new McpServer({name:'isolated-deployment',version:'1'});
  const client = new Client({name:'registration-test',version:'1'});
  const [clientTransport,serverTransport] = InMemoryTransport.createLinkedPair();
  registerPublicTools(server,{names:{read_hacker_news:null,read_rss_feed:'public_read_rss_feed'}});
  try {
    await server.connect(serverTransport);
    await client.connect(clientTransport);
    const {tools} = await client.listTools();
    assert.ok(tools.some(tool=>tool.name==='discover_web_feeds'));
    assert.ok(tools.some(tool=>tool.name==='read_github_user_activity'));
    assert.ok(tools.some(tool=>tool.name==='read_hacker_news_user_submissions'));
    assert.ok(tools.some(tool=>tool.name==='public_read_rss_feed'));
    assert.ok(!tools.some(tool=>tool.name==='read_rss_feed'||tool.name==='read_hacker_news'));
    const result=await client.callTool({name:'public_read_rss_feed',arguments:{url:'https://127.0.0.1/feed'}});
    assert.equal(result.structuredContent.error.kind,'unsafe_url');
    assert.equal(result.isError,true);
  } finally {
    await client.close();
    await server.close();
  }
});
