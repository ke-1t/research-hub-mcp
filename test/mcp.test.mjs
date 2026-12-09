import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import manifest from '../package.json' with { type: 'json' };

test('stdio registers all public tools with bounded schemas', async () => {
  const client = new Client({name:'research-hub-test',version:'1.0.0'});
  const transport = new StdioClientTransport({
    command:process.execPath,
    args:[fileURLToPath(new URL('../server.mjs',import.meta.url))],
    env:{},
  });
  try {
    await client.connect(transport,{timeout:5000});
    assert.equal(client.getServerVersion().name,'research-hub-mcp');
    assert.equal(client.getServerVersion().version,manifest.version);
    const {tools}=await client.listTools();
    assert.deepEqual(tools.map(tool=>tool.name).sort(),
      ['discover_web_feeds','get_github_issue_metadata','get_github_tag_commit_lineage','get_package_metadata','get_paper','get_youtube_video','list_bluesky_account_relationships','list_bluesky_repost_accounts','list_v2ex_topics','read_bilibili_authorized_archive','read_bluesky_author_feed','read_bluesky_post','read_bluesky_quotes','read_github_user_activity','read_hacker_news','read_hacker_news_user_submissions','read_mastodon_account_feed','read_mastodon_account_relationships','read_mastodon_status','read_mastodon_tag','read_paper','read_rss_feed','read_software_advisory','read_stack_exchange_question','read_v2ex_node_topics','read_v2ex_topic','read_web_article','read_webvtt_captions','read_wikidata_entity','read_wikimedia_commons_file','read_wikipedia_page','read_youtube_authorized_captions','search_bluesky_actors','search_bluesky_posts','search_earthquakes','search_github_issues','search_hacker_news','search_package_advisories','search_papers','search_research_organizations','search_stack_exchange_questions','search_v2ex_recent_topics','search_wikipedia','search_x_recent_post_links','search_youtube','transcribe_authorized_public_audio','transcribe_local_audio_sample']);
    assert.match(tools.find(tool=>tool.name==='read_mastodon_account_relationships').description,/non-null feed_selector/);
    const expected={
      get_package_metadata:{required:['ecosystem','name','version'],properties:['ecosystem','include_artifact_metadata','include_npm_publication_time','name','verify_artifact_filename','version']},
      search_package_advisories:{required:['ecosystem','name','version'],properties:['ecosystem','name','page_token','version']},
      read_software_advisory:{required:'id',properties:['id']},
      read_web_article:{required:'url',properties:['max_chars','url'],max_chars:[100,12000]},
      transcribe_local_audio_sample:{required:'file',properties:['file','language']},
      transcribe_authorized_public_audio:{required:['url','rights_holder_authorized'],properties:['language','rights_holder_authorized','url']},
      discover_web_feeds:{required:'url',properties:['url']},
      list_bluesky_account_relationships:{required:['actor','direction'],properties:['actor','cursor','direction','limit'],limit:[1,20]},
      list_bluesky_repost_accounts:{required:'post',properties:['cursor','limit','post'],limit:[1,20]},
      read_bluesky_author_feed:{required:'actor',properties:['actor','cursor','limit'],limit:[1,10]},
      search_bluesky_actors:{required:'query',properties:['limit','query'],limit:[1,10]},
      read_bluesky_quotes:{required:'post',properties:['cursor','limit','post','sort'],limit:[1,10]},
      read_bluesky_post:{required:'post',properties:['depth','limit','post'],limit:[0,20],depth:[1,3]},
      read_hacker_news:{required:'item',properties:['depth','item','limit'],limit:[0,20],depth:[1,3]},
      read_github_user_activity:{required:'username',properties:['limit','page','username'],limit:[1,5],page:[1,60]},
      read_hacker_news_user_submissions:{required:'user',properties:['limit','offset','user'],limit:[1,10],offset:[0,499]},
      read_youtube_authorized_captions:{required:'video',properties:['limit','offset','track_id','track_offset','track_revision','video'],limit:[1,10],offset:[0,50000]},
      read_webvtt_captions:{required:'url',properties:['limit','offset','track_revision','url'],limit:[1,10],offset:[0,50000]},
      search_bluesky_posts:{required:'query',properties:['limit','query'],limit:[1,10]},
      list_v2ex_topics:{properties:['feed','limit'],limit:[1,10]},
      search_v2ex_recent_topics:{required:'query',properties:['limit','query'],limit:[1,10]},
      read_v2ex_node_topics:{required:'node_name',properties:['limit','node_name','page'],limit:[1,10],page:[1,1000]},
      read_v2ex_topic:{required:'topic',properties:['limit','topic'],limit:[1,10]},
      read_mastodon_status:{required:'url',properties:['limit','url'],limit:[0,20]},
      read_mastodon_account_feed:{properties:['acct','cursor','exclude_replies','instance_url','limit','profile_url'],limit:[1,10]},
      read_mastodon_account_relationships:{required:'relationship',properties:['acct','cursor','instance_url','limit','profile_url','relationship'],limit:[1,10]},
      read_mastodon_tag:{required:['instance_url','hashtag'],properties:['hashtag','instance_url','limit'],limit:[1,10]},
      read_rss_feed:{required:'url',properties:['limit','query','url'],limit:[1,10]},
      read_paper:{required:['id','section'],properties:['id','max_chars','section'],max_chars:[100,3500]},
      search_hacker_news:{required:'query',properties:['kind','limit','page','query','story_id'],limit:[1,10],page:[0,19]},
      search_earthquakes:{required:['start_date','end_date'],properties:['end_date','limit','min_magnitude','start_date'],limit:[1,10],min_magnitude:[0,10]},
      search_github_issues:{required:'repository',properties:['kind','limit','page','query','repository','state'],limit:[1,10],page:[1,100]},
      get_github_issue_metadata:{required:['repository','issue_number'],properties:['include_merge_details','issue_number','reference_page','repository'],issue_number:[1,2147483647]},
      get_github_tag_commit_lineage:{required:['repository','tag','commit_sha'],properties:['commit_sha','include_release_metadata','repository','tag']},
      read_bilibili_authorized_archive:{required:'resource_id',properties:['resource_id']},
      get_paper:{required:'id',properties:['citation_limit','citation_page','cross_check_status','id','include_citations','include_deposited_references','include_europe_pmc_status','include_references','include_related_identifiers','source'],
        citation_limit:[1,8],citation_page:[1,1000]},
      get_youtube_video:{required:'video',properties:['video']},
      search_youtube:{required:'query',properties:['limit','order','page_token','query'],limit:[1,10]},
      search_research_organizations:{required:'query',properties:['limit','query'],limit:[1,10]},
      search_stack_exchange_questions:{required:'query',properties:['limit','page','query','site'],limit:[1,10],page:[1,25]},
      read_stack_exchange_question:{required:'question_id',properties:['answer_comment_cursor','answer_comment_limit','answer_limit','answer_page','comment_limit','question_id','site'],
        answer_comment_limit:[1,10]},
      search_x_recent_post_links:{required:'query',properties:['query']},
      search_wikipedia:{required:'query',properties:['language','limit','query'],limit:[1,10]},
      read_wikidata_entity:{required:'qid',properties:['languages','qid','sites']},
      read_wikimedia_commons_file:{required:'title',properties:['title']},
      read_wikipedia_page:{required:'title',properties:['include_excerpt','include_wikidata_linkage','language','title']},
      search_papers:{required:'query',properties:['arxiv_start','datacite_resource_type','limit','query','source'],limit:[1,10],arxiv_start:[0,1000]},
    };
    for(const tool of tools){
      const schema=tool.inputSchema;
      const contract=expected[tool.name];
      assert.deepEqual(schema.required,contract.required===undefined?undefined:[contract.required].flat());
      assert.deepEqual(Object.keys(schema.properties).sort(),contract.properties);
      assert.equal(schema.additionalProperties,false);
      for(const key of ['limit','depth','page','offset','arxiv_start','citation_limit','citation_page','max_chars','min_magnitude','issue_number','answer_comment_limit']){
        if(contract[key]) assert.deepEqual([schema.properties[key].minimum,schema.properties[key].maximum],contract[key]);
      }
      assert.deepEqual(tool.annotations,{readOnlyHint:true,destructiveHint:false,idempotentHint:true,openWorldHint:true});
    }
    assert.deepEqual(tools.find(tool=>tool.name==='search_papers').inputSchema.properties.datacite_resource_type.enum,['dataset','software']);

    const youtubeSearch=tools.find(tool=>tool.name==='search_youtube').inputSchema.properties;
    assert.equal(youtubeSearch.limit.default,5);
    assert.deepEqual(youtubeSearch.order.enum,['relevance','date']);
    assert.equal(youtubeSearch.order.default,'relevance');
    const githubActivity=tools.find(tool=>tool.name==='read_github_user_activity').inputSchema.properties;
    assert.equal(githubActivity.limit.default,5);
    assert.equal(githubActivity.page.default,1);
    assert.match(githubActivity.username.pattern,/A-Za-z0-9/);
    const hnSubmissions=tools.find(tool=>tool.name==='read_hacker_news_user_submissions').inputSchema.properties;
    assert.equal(hnSubmissions.limit.default,5);
    assert.equal(hnSubmissions.offset.default,0);
    assert.match(hnSubmissions.user.pattern,/A-Za-z0-9/);

    const mastodonRelationships=tools.find(tool=>tool.name==='read_mastodon_account_relationships').inputSchema.properties;
    assert.deepEqual(mastodonRelationships.relationship.enum,['followers','following']);
    assert.equal(mastodonRelationships.limit.default,5);
    assert.match(mastodonRelationships.cursor.pattern,/A-Za-z0-9_/);

    for(const [name,args] of [
      ['search_youtube',{query:'fixture only'}],
      ['read_youtube_authorized_captions',{video:'abcdeFGH123'}],
      ['read_v2ex_node_topics',{node_name:'python'}],
      ['read_bilibili_authorized_archive',{resource_id:'BV1MW421X7gM'}],
      ['search_x_recent_post_links',{query:'fixture only'}],
      ['transcribe_local_audio_sample',{file:'sample.wav'}],
    ]){
      const unavailable=await client.callTool({name,arguments:args});
      assert.equal(unavailable.isError,true,name);
      assert.equal(unavailable.structuredContent.error.kind,'not_configured',name);
    }

    assert.ok(tools.find(tool=>tool.name==='search_papers').inputSchema.properties.source.enum.includes('openalex'));

    const unsafe=await client.callTool({name:'read_rss_feed',arguments:{url:'https://127.0.0.1/feed'}});
    assert.equal(unsafe.isError,true);
    assert.equal(unsafe.structuredContent.error.kind,'unsafe_url');
    for(const [name,args] of [
      ['get_package_metadata',{ecosystem:'npm',name:'example',version:'latest'}],
      ['get_package_metadata',{ecosystem:'npm',name:'example',version:'1.0.0',verify_artifact_filename:'../artifact.tgz'}],
      ['search_package_advisories',{ecosystem:'npm',name:'example',version:'latest'}],
      ['read_software_advisory',{id:'https://example.invalid/vulnerability/42'}],
      ['read_bluesky_author_feed',{actor:'https://example.org'}],
      ['read_bluesky_author_feed',{actor:'fixture.example.org',cursor:'invalid'}],
      ['search_bluesky_actors',{query:'   '}],
      ['read_bluesky_post',{post:'https://example.org/profile/example/post/42'}],
      ['read_v2ex_node_topics',{node_name:'../python'}],
      ['read_v2ex_node_topics',{node_name:'python',page:1001}],
      ['read_v2ex_topic',{topic:'https://example.org/t/42'}],
      ['search_bluesky_posts',{query:' ',limit:1}],
      ['read_bluesky_quotes',{post:'https://example.org/profile/example/post/42'}],
      ['read_bluesky_quotes',{post:'at://did:plc:fixture/app.bsky.feed.post/first',cursor:'bad\nvalue'}],
      ['read_hacker_news',{item:'https://example.org/item?id=42'}],
      ['read_mastodon_status',{url:'https://localhost/@example/42'}],
      ['read_mastodon_account_feed',{profile_url:'https://social.example/@example',cursor:'https://example.org'}],
      ['read_mastodon_account_feed',{profile_url:'https://localhost/@example'}],
      ['read_mastodon_account_feed',{profile_url:'https://social.example/@example',acct:'example'}],
      ['read_mastodon_account_relationships',{profile_url:'https://localhost/@example',relationship:'followers'}],
      ['read_mastodon_account_relationships',{profile_url:'https://social.example/@example',relationship:'blocked'}],
      ['read_mastodon_account_relationships',{profile_url:'https://social.example/@example',relationship:'followers',cursor:'https://example.org'}],
      ['read_mastodon_tag',{instance_url:'https://localhost',hashtag:'linux'}],
      ['search_hacker_news',{query:'   '}],
      ['search_hacker_news',{query:'compiler',kind:'story',story_id:'42'}],
      ['search_hacker_news',{query:'compiler',kind:'comment',story_id:'story_42'}],
      ['search_github_issues',{repository:'nodejs/node',query:'repo:other/project'}],
      ['search_github_issues',{repository:'nodejs/../private'}],
      ['get_github_issue_metadata',{repository:'nodejs/node',issue_number:0}],
      ['get_github_tag_commit_lineage',{repository:'nodejs/node',tag:'refs/heads/main',commit_sha:'0'.repeat(40)}],
      ['search_earthquakes',{start_date:'2025-02-29',end_date:'2025-03-01'}],
      ['search_earthquakes',{start_date:'2025-01-01',end_date:'2025-02-01'}],
      ['discover_web_feeds',{url:'https://localhost/page'}],
      ['read_web_article',{url:'https://localhost/page'}],
      ['read_rss_feed',{url:'https://example.org/feed',limit:11}],
      ['read_webvtt_captions',{url:'https://youtu.be/example'}],
      ['read_webvtt_captions',{url:'https://example.org/track.vtt',offset:1}],
      ['read_webvtt_captions',{url:'https://example.org/track.vtt',track_revision:'invalid'}],
      ['get_paper',{id:'https://example.org/'}],
      ['get_paper',{id:'10.1000/fixture',include_related_identifiers:true}],
      ['get_paper',{id:'10.1000/fixture',source:'datacite',include_related_identifiers:'true'}],
      ['get_paper',{id:'42',include_deposited_references:true}],
      ['get_paper',{id:'42',citation_page:2}],
      ['get_paper',{id:'42',include_citations:true,citation_page:1001}],
      ['get_youtube_video',{video:'https://example.org/'}],
      ['search_youtube',{query:'fixture',limit:11}],
      ['search_youtube',{query:'fixture',order:'viewCount'}],
      ['search_youtube',{query:'fixture',page_token:'bad\nvalue'}],
      ['read_paper',{id:'doi:10.1234/fixture',section:'opening'}],
      ['read_paper',{id:'PMC1'}],
      ['read_paper',{id:'PMC1',section:'opening',max_chars:3501}],
      ['transcribe_authorized_public_audio',{url:'https://media.example.org/sample.wav',rights_holder_authorized:false}],
      ['search_stack_exchange_questions',{query:'a'}],
      ['search_wikipedia',{query:'earth',language:'unknown'}],
      ['read_wikidata_entity',{qid:'https://example.org/Q42'}],
      ['read_wikimedia_commons_file',{title:'File:Example.svg|File:Other.svg'}],
      ['read_wikipedia_page',{title:'invalid#fragment',include_excerpt:true}],
      ['read_stack_exchange_question',{question_id:'../12'}],
      ['read_stack_exchange_question',{question_id:'12',comment_limit:6}],
      ['read_stack_exchange_question',{question_id:'12',answer_comment_limit:11}],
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
