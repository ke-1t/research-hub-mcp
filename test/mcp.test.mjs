import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import manifest from '../package.json' with { type: 'json' };

test('stdio initializes and registers the eleven existing tools plus bounded V2EX reading', async () => {
  const client = new Client({name:'research-hub-test',version:'1.0.0'});
  const transport = new StdioClientTransport({
    command:process.execPath,
    args:[fileURLToPath(new URL('../server.mjs',import.meta.url))],
    env:{RESEARCH_HUB_OSS_V2EX_TOKEN:''},
  });
  try {
    await client.connect(transport,{timeout:5000});
    assert.equal(client.getServerVersion().name,'research-hub-mcp');
    assert.equal(client.getServerVersion().version,manifest.version);
    const {tools}=await client.listTools();
    assert.deepEqual(tools.map(tool=>tool.name).sort(),
      ['get_paper','get_youtube_video','read_bluesky_author_feed','read_bluesky_post','read_hacker_news','read_paper','read_rss_feed','read_v2ex_topic','search_bluesky_actors','search_hacker_news','search_papers','search_research_organizations']);
    const expected={
      read_bluesky_author_feed:{required:'actor',properties:['actor','cursor','limit'],limit:[1,10]},
      search_bluesky_actors:{required:'query',properties:['limit','query'],limit:[1,10]},
      read_bluesky_post:{required:'post',properties:['depth','limit','post'],limit:[0,20],depth:[1,3]},
      read_hacker_news:{required:'item',properties:['depth','item','limit'],limit:[0,20],depth:[1,3]},
      read_rss_feed:{required:'url',properties:['limit','query','url'],limit:[1,10]},
      read_v2ex_topic:{required:'topic_id',properties:['replies_page','reply_limit','topic_id'],replies_page:[1,1000],reply_limit:[1,20]},
      read_paper:{required:['id','section'],properties:['id','max_chars','section'],max_chars:[100,3500]},
      search_hacker_news:{required:'query',properties:['limit','page','query'],limit:[1,10],page:[0,19]},
      get_paper:{required:'id',properties:['citation_limit','citation_page','id','include_citations','include_references','include_related_identifiers','source'],
        citation_limit:[1,8],citation_page:[1,1000]},
      get_youtube_video:{required:'video',properties:['video']},
      search_research_organizations:{required:'query',properties:['limit','query'],limit:[1,10]},
      search_papers:{required:'query',properties:['arxiv_start','datacite_resource_type','limit','query','source'],limit:[1,10],arxiv_start:[0,1000]},
    };
    for(const tool of tools){
      const schema=tool.inputSchema;
      const contract=expected[tool.name];
      assert.deepEqual(schema.required,[contract.required].flat());
      assert.deepEqual(Object.keys(schema.properties).sort(),contract.properties);
      assert.equal(schema.additionalProperties,false);
      for(const key of ['limit','depth','page','replies_page','reply_limit','arxiv_start','citation_limit','citation_page','max_chars']){
        if(contract[key]) assert.deepEqual([schema.properties[key].minimum,schema.properties[key].maximum],contract[key]);
      }
      assert.deepEqual(tool.annotations,{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:true});
    }
    assert.deepEqual(tools.find(tool=>tool.name==='search_papers').inputSchema.properties.datacite_resource_type.enum,['dataset','software']);

    const missingToken=await client.callTool({name:'read_v2ex_topic',arguments:{topic_id:'42'}});
    assert.equal(missingToken.isError,true);
    assert.equal(missingToken.structuredContent.error.kind,'not_configured');

    const unsafe=await client.callTool({name:'read_rss_feed',arguments:{url:'https://127.0.0.1/feed'}});
    assert.equal(unsafe.isError,true);
    assert.equal(unsafe.structuredContent.error.kind,'unsafe_url');
    for(const [name,args] of [
      ['read_bluesky_author_feed',{actor:'https://example.org'}],
      ['read_bluesky_author_feed',{actor:'fixture.example.org',cursor:'invalid'}],
      ['search_bluesky_actors',{query:'   '}],
      ['read_bluesky_post',{post:'https://example.org/profile/example/post/42'}],
      ['read_hacker_news',{item:'https://example.org/item?id=42'}],
      ['search_hacker_news',{query:'   '}],
      ['read_rss_feed',{url:'https://example.org/feed',limit:11}],
      ['read_v2ex_topic',{topic_id:'42/../1'}],
      ['read_v2ex_topic',{topic_id:'42',replies_page:1001}],
      ['read_v2ex_topic',{topic_id:'42',reply_limit:0}],
      ['read_v2ex_topic',{topic_id:'42',token:'not-allowed'}],
      ['get_paper',{id:'https://example.org/'}],
      ['get_paper',{id:'10.1000/fixture',include_related_identifiers:true}],
      ['get_paper',{id:'10.1000/fixture',source:'datacite',include_related_identifiers:'true'}],
      ['get_paper',{id:'42',citation_page:2}],
      ['get_paper',{id:'42',include_citations:true,citation_page:1001}],
      ['get_youtube_video',{video:'https://example.org/'}],
      ['read_paper',{id:'doi:10.1234/fixture',section:'opening'}],
      ['read_paper',{id:'PMC1'}],
      ['read_paper',{id:'PMC1',section:'opening',max_chars:3501}],
      ['search_papers',{query:'bibliography',source:'other'}],
      ['search_papers',{query:'bibliography',source:'all',datacite_resource_type:'dataset'}],
      ['search_papers',{query:'bibliography',source:'datacite',datacite_resource_type:'other'}],
    ]){
      const denied=await client.callTool({name,arguments:args});
      assert.equal(denied.isError,true,name);
    }
  } finally {
    await client.close();
  }
});
