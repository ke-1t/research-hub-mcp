import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { getYouTubeSearchData, ReaderError } from '../network.mjs';
import { getYouTubeVideo, searchYouTube } from '../youtube.mjs';

const id='abcdeFGH123';
const apiKey='fixture-only-key-never-valid';
const resultItem=(videoId=id,title='Synthetic search result')=>({
  kind:'youtube#searchResult',id:{kind:'youtube#video',videoId},
  snippet:{title,channelTitle:'Synthetic channel',publishedAt:'2026-01-02T03:04:05Z'},
});
const searchResponse={kind:'youtube#searchListResponse',nextPageToken:'fixture-next-page',items:[resultItem()]};

test('YouTube search builds one official request with bounded options and key outside the URL',async()=>{
  let requests=0;
  const data=await getYouTubeSearchData({query:'cats & dogs',limit:3,order:'date',page_token:'fixture-next-page'},apiKey,
    async(url,options)=>{
      requests++;
      assert.equal(url.protocol,'https:');
      assert.equal(url.hostname,'youtube.googleapis.com');
      assert.equal(url.pathname,'/youtube/v3/search');
      assert.deepEqual(Object.fromEntries(url.searchParams),{
        part:'snippet',type:'video',maxResults:'3',order:'date',q:'cats & dogs',pageToken:'fixture-next-page',
      });
      assert.equal(url.searchParams.has('key'),false);
      assert.equal(options.youtubeSearchKey,apiKey);
      assert.equal(options.accept,'application/json');
      assert.equal(options.readBadRequest,true);
      return {status:200,type:'application/json; charset=utf-8',body:Buffer.from(JSON.stringify(searchResponse))};
    });
  assert.equal(requests,1);
  assert.equal(data.kind,'youtube#searchListResponse');
});

test('YouTube search returns attributed metadata and a caller-controlled continuation',async()=>{
  let request;
  const result=await searchYouTube({query:' fixture query ',limit:1,order:'date'},{apiKey,fetchData:async(input,key)=>{
    request=input;
    assert.equal(key,apiKey);
    return searchResponse;
  }});
  assert.deepEqual(request,{query:'fixture query',limit:1,order:'date'});
  assert.equal(result.source,'youtube');
  assert.equal(result.status,'ok');
  assert.equal(result.coverage,'one_page');
  assert.equal(result.query,'fixture query');
  assert.equal(result.limit,1);
  assert.equal(result.order,'date');
  assert.equal(result.has_more,true);
  assert.equal(result.next_page_token,'fixture-next-page');
  assert.equal(result.returned,1);
  assert.deepEqual(result.videos,[{
    id,source_url:'https://www.youtube.com/watch?v='+id,source_platform:'YouTube',
    provider:'YouTube Data API v3',title:'Synthetic search result',channel:'Synthetic channel',
    published_at:'2026-01-02T03:04:05Z',
  }]);
  assert.equal(JSON.stringify(result).includes(apiKey),false);
});

test('YouTube search accepts only the supplied continuation and reports a terminal page',async()=>{
  let request;
  const result=await searchYouTube({query:'fixture query',limit:2,order:'relevance',page_token:'fixture-page-2'},
    {apiKey,fetchData:async(input)=>{
      request=input;
      return {kind:'youtube#searchListResponse',items:[resultItem()]};
    }});
  assert.deepEqual(request,{query:'fixture query',limit:2,order:'relevance',page_token:'fixture-page-2'});
  assert.equal(result.has_more,false);
  assert.equal(Object.hasOwn(result,'next_page_token'),false);
});

test('YouTube search is not configured when its dedicated key is absent and never reuses the Private key',()=>{
  const moduleUrl=new URL('../youtube.mjs',import.meta.url).href;
  const script=[
    `const {searchYouTube}=await import(${JSON.stringify(moduleUrl)});`,
    'let requests=0;',
    "try{await searchYouTube({query:'fixture query'},{fetchData:async()=>{requests++;return {};}});}",
    "catch(error){process.stdout.write(error.kind+'|'+requests);}",
  ].join('\n');
  const environments=[
    {PATH:process.env.PATH??''},
    {PATH:process.env.PATH??'',RESEARCH_HUB_YOUTUBE_API_KEY:'private-client-fixture-key'},
  ];
  for(const env of environments){
    const child=spawnSync(process.execPath,['--input-type=module','-e',script],{env,encoding:'utf8'});
    assert.equal(child.status,0,child.stderr);
    assert.equal(child.stdout,'not_configured|0');
    assert.equal(child.stderr,'');
    assert.equal(child.stdout.includes('private-client-fixture-key'),false);
  }
});

test('YouTube search validates limits, order, query, page token, and configured key before transport',async()=>{
  for(const input of [
    {query:'fixture',limit:0},
    {query:'fixture',limit:11},
    {query:'fixture',order:'viewCount'},
    {query:'fixture',page_token:'bad\nvalue'},
    {query:' \t '},
  ]){
    await assert.rejects(searchYouTube(input,{apiKey,fetchData:async()=>assert.fail('Invalid input must not send a request')}),
      {kind:'invalid_input'});
  }
  await assert.rejects(searchYouTube({query:'fixture'},{apiKey:' bad key ',fetchData:async()=>
    assert.fail('Invalid configuration must not send a request')}),{kind:'invalid_configuration'});
});

test('YouTube search distinguishes key denial, quota errors, and malformed API error bodies',async()=>{
  for(const [status,errors,kind] of [
    [400,[{reason:'keyExpired'}],'upstream_denied'],
    [400,[{reason:'keyInvalid'}],'upstream_denied'],
    [403,[{reason:'quotaExceeded'}],'rate_limited'],
    [403,[{reason:'rateLimitExceeded'}],'rate_limited'],
    [403,[{reason:'forbidden'}],'upstream_denied'],
    [403,{},'upstream_denied'],
  ]){
    const body=JSON.stringify({error:{errors,message:'private upstream fixture '+apiKey}});
    await assert.rejects(getYouTubeSearchData({query:'fixture query'},apiKey,async(_url,options)=>{
      assert.equal(options.readBadRequest,true);
      return {status,type:'application/json',body:Buffer.from(body)};
    }),error=>error.kind===kind&&error.upstreamStatus===status&&
      !error.message.includes(apiKey)&&!error.message.includes(body));
  }
});

test('YouTube search rejects malformed, redirected, duplicate, or mismatched fixture data',async()=>{
  const response=(body,extra={})=>({status:200,type:'application/json',body:Buffer.from(body),...extra});
  await assert.rejects(getYouTubeSearchData({query:'fixture'},apiKey,async()=>response('')),{kind:'invalid_upstream_response'});
  await assert.rejects(getYouTubeSearchData({query:'fixture'},apiKey,async()=>response('{broken')),{kind:'invalid_upstream_response'});
  await assert.rejects(getYouTubeSearchData({query:'fixture'},apiKey,async()=>response('{}',{location:'https://example.org/steal'})),
    {kind:'invalid_upstream_response'});
  await assert.rejects(searchYouTube({query:'fixture',limit:1},{apiKey,fetchData:async()=>({
    kind:'youtube#searchListResponse',items:[resultItem(),resultItem('zbcdeFGH123')],
  })}),{kind:'invalid_upstream_response'});
  await assert.rejects(searchYouTube({query:'fixture'},{apiKey,fetchData:async()=>({
    kind:'youtube#searchListResponse',items:[resultItem('not-an-id')],
  })}),{kind:'invalid_upstream_response'});
  await assert.rejects(searchYouTube({query:'fixture'},{apiKey,fetchData:async()=>({
    kind:'youtube#searchListResponse',nextPageToken:'bad\nvalue',items:[],
  })}),{kind:'invalid_upstream_response'});
  const secretBody='do not expose '+apiKey;
  const error=await getYouTubeSearchData({query:'fixture'},apiKey,async()=>response(secretBody)).catch(e=>e);
  assert.equal(error.kind,'invalid_upstream_response');
  assert.equal(error.message.includes(secretBody),false);
  assert.equal(error.message.includes(apiKey),false);
});

test('empty YouTube search results remain distinct from malformed responses',async()=>{
  const result=await searchYouTube({query:'no fixture matches'},{apiKey,fetchData:async()=>({
    kind:'youtube#searchListResponse',items:[],
  })});
  assert.equal(result.status,'empty');
  assert.deepEqual(result.videos,[]);
  assert.equal(result.has_more,false);
});

test('HTTP debug logging blocks the keyed request and leaves anonymous oEmbed intact',()=>{
  const moduleUrl=new URL('../youtube.mjs',import.meta.url).href;
  const script=[
    `const {getYouTubeVideo,searchYouTube}=await import(${JSON.stringify(moduleUrl)});`,
    "try{await searchYouTube({query:'fixture only'},{fetchData:async()=>{process.stdout.write('SENT');return {};}});process.exitCode=1;}",
    "catch(error){process.stdout.write(error.kind+'|'+error.message+'|');}",
    "const id='abcdeFGH123';",
    "const item=await getYouTubeVideo({video:id},async()=>({type:'video',provider_name:'YouTube',title:'Fixture',html:'<iframe src=\"https://www.youtube.com/embed/'+id+'\"></iframe>'}));",
    'if(item.id!==id)process.exitCode=1;',
  ].join('\n');
  for(const debug of [{NODE_DEBUG:'http'},{NODE_DEBUG:'https'},{NODE_DEBUG_NATIVE:'http'}]){
    const child=spawnSync(process.execPath,['--input-type=module','-e',script],{
      env:{PATH:process.env.PATH??'',...debug,RESEARCH_HUB_OSS_YOUTUBE_API_KEY:apiKey},encoding:'utf8',
    });
    assert.equal(child.status,0,child.stderr);
    assert.equal(child.stdout,'invalid_configuration|YouTube search is disabled while HTTP debug logging is enabled.|');
    assert.equal(child.stdout.includes('SENT'),false);
    assert.equal(child.stdout.includes(apiKey),false);
    assert.equal(child.stderr.includes(apiKey),false);
  }
});

test('decodes HTML entities once while preserving literal plain-text punctuation',async()=>{
  const item=resultItem(id,'Editor&#39;s &amp; &amp;lt; <3');
  const result=await searchYouTube({query:'fixture query'},{apiKey,fetchData:async()=>({...searchResponse,items:[item]})});
  assert.equal(result.videos[0].title,"Editor's & &lt; <3");
});
