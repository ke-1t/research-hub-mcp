import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { test } from 'node:test';
import { getYouTubeSearchData, ReaderError } from '../network.mjs';
import { getYouTubeVideo, searchYouTube } from '../youtube.mjs';

const id='abcdeFGH123';
const video={type:'video',provider_name:'YouTube',title:'Synthetic title',author_name:'Synthetic channel',
  html:'<iframe src="https://www.youtube.com/embed/'+id+'?feature=oembed"></iframe>'};
const searchResponse={kind:'youtube#searchListResponse',nextPageToken:'fixture-next-page',items:[{
  kind:'youtube#searchResult',id:{kind:'youtube#video',videoId:id},
  snippet:{title:'Synthetic search result',channelTitle:'Synthetic channel',publishedAt:'2026-01-02T03:04:05Z'},
}]};

test('YouTube oEmbed verifies the video and returns attributed metadata only',async()=>{
  const item=await getYouTubeVideo({video:'https://youtu.be/'+id+'?si=synthetic'},async url=>{
    assert.equal(url.origin,'https://www.youtube.com');
    assert.equal(url.pathname,'/oembed');
    assert.equal(url.searchParams.get('url'),'https://www.youtube.com/watch?v='+id);
    return video;
  });
  assert.equal(item.title,'Synthetic title');
  assert.equal(item.channel,'Synthetic channel');
  assert.equal(item.source_platform,'YouTube');
  assert.equal(item.description,null);
  assert.equal(item.published_at,null);
  assert.equal(item.html,undefined);
  const privacy=await getYouTubeVideo({video:'https://www.youtube-nocookie.com/embed/'+id},async url=>{
    assert.equal(url.searchParams.get('url'),'https://www.youtube.com/watch?v='+id);
    return {...video,html:video.html.replace('www.youtube.com','www.youtube-nocookie.com')};
  });
  assert.equal(privacy.id,id);
  await assert.rejects(getYouTubeVideo({video:id},async()=>({...video,html:video.html.replace(id,'anotherID01')})),
    {kind:'identity_mismatch'});
  await assert.rejects(getYouTubeVideo({video:'https://example.org/watch?v='+id},async()=>assert.fail('Unexpected fetch')),
    {kind:'invalid_input'});
  await assert.rejects(getYouTubeVideo({video:id},async()=>{throw new ReaderError('upstream_denied','Unavailable',403);}),
    {kind:'upstream_denied',upstreamStatus:403});
});

test('YouTube search constructs one fixed official request with the API key header only',async()=>{
  const apiKey='fixture-only-key-never-valid';
  let requests=0;
  const data=await getYouTubeSearchData('cats & dogs',apiKey,async(url,options)=>{
    requests++;
    assert.equal(url.protocol,'https:');
    assert.equal(url.hostname,'www.googleapis.com');
    assert.equal(url.pathname,'/youtube/v3/search');
    assert.deepEqual(Object.fromEntries(url.searchParams),{
      part:'snippet',type:'video',maxResults:'10',q:'cats & dogs',
    });
    assert.equal(url.searchParams.has('key'),false);
    assert.deepEqual(options.requestHeaders,{'x-goog-api-key':apiKey});
    assert.equal(options.accept,'application/json');
    return {status:200,type:'application/json; charset=utf-8',body:Buffer.from(JSON.stringify(searchResponse))};
  });
  assert.equal(requests,1);
  assert.equal(data.kind,'youtube#searchListResponse');
});

test('YouTube search returns bounded attributed video metadata and one-page coverage',async()=>{
  const apiKey='fixture-only-key-never-valid';
  const result=await searchYouTube({query:'fixture query'},{apiKey,fetchData:async(query,key)=>{
    assert.equal(query,'fixture query');
    assert.equal(key,apiKey);
    return searchResponse;
  }});
  assert.equal(result.source,'youtube');
  assert.equal(result.status,'ok');
  assert.equal(result.coverage,'one_page');
  assert.equal(result.has_more,true);
  assert.equal(result.returned,1);
  assert.deepEqual(result.videos,[{
    id,source_url:'https://www.youtube.com/watch?v='+id,source_platform:'YouTube',
    provider:'YouTube Data API v3',title:'Synthetic search result',channel:'Synthetic channel',
    published_at:'2026-01-02T03:04:05Z',
  }]);
  assert.equal(JSON.stringify(result).includes(apiKey),false);
});

test('YouTube search reports missing configuration without making a request',async()=>{
  let requested=false;
  await assert.rejects(searchYouTube({query:'fixture query'},{apiKey:null,fetchData:async()=>{
    requested=true;
    return searchResponse;
  }}),{kind:'not_configured'});
  assert.equal(requested,false);
});

test('YouTube search maps empty results, unauthorized or expired keys, quota limits, and invalid configuration safely',async()=>{
  const apiKey='fixture-only-key-never-valid';
  const empty=await searchYouTube({query:'no fixture matches'},{apiKey,fetchData:async()=>({
    kind:'youtube#searchListResponse',items:[],
  })});
  assert.equal(empty.status,'empty');
  assert.deepEqual(empty.videos,[]);
  for(const [status,kind] of [[401,'upstream_denied'],[403,'upstream_denied'],[429,'rate_limited']]){
    const upstreamBody='private fixture upstream body '+apiKey;
    await assert.rejects(searchYouTube({query:'fixture query'},{apiKey,fetchData:async()=>{
      throw new ReaderError(kind,'The source returned a generic failure.',status);
    }}),error=>error.kind===kind&&error.upstreamStatus===status&&
      !error.message.includes(apiKey)&&!error.message.includes(upstreamBody));
  }
  await assert.rejects(searchYouTube({query:'fixture query'},{apiKey:' bad key ',fetchData:async()=>
    assert.fail('Invalid configuration must not make a request')}),
    error=>error.kind==='invalid_configuration'&&!error.message.includes('bad key'));
});

test('YouTube search maps official expired and invalid API-key reasons without exposing the response body',async()=>{
  const apiKey='fixture-only-key-never-valid';
  for(const reason of ['keyExpired','keyInvalid']){
    const body=JSON.stringify({error:{code:400,message:'private upstream response '+apiKey,
      errors:[{reason,message:'private upstream detail '+apiKey}]}});
    const error=await getYouTubeSearchData('fixture',apiKey,async(_url,options)=>{
      assert.equal(options.readBadRequest,true);
      return {status:400,type:'application/json',body:Buffer.from(body)};
    }).catch(e=>e);
    assert.equal(error.kind,'upstream_denied');
    assert.equal(error.upstreamStatus,400);
    assert.equal(error.message.includes(apiKey),false);
    assert.equal(error.message.includes(body),false);
  }
});

test('YouTube search distinguishes forbidden quota errors from access denial and ignores malformed error reasons',async()=>{
  const key='fixture-only-key-never-valid';
  for(const [status,errors,kind] of [
    [403,[{reason:'quotaExceeded'}],'rate_limited'],
    [403,[{reason:'rateLimitExceeded'}],'rate_limited'],
    [403,[{reason:'forbidden'}],'upstream_denied'],
    [400,{},'upstream_error'],
  ]){
    await assert.rejects(getYouTubeSearchData('fixture',key,async()=>({status,type:'application/json',
      body:Buffer.from(JSON.stringify({error:{errors,message:key}})),
    })),error=>error.kind===kind&&error.upstreamStatus===status&&!error.message.includes(key));
  }
});

test('YouTube search rejects empty, malformed, redirected, and structurally invalid responses without echoing data',async()=>{
  const apiKey='fixture-only-key-never-valid';
  const response=(body,extra={})=>({status:200,type:'application/json',body:Buffer.from(body),...extra});
  await assert.rejects(getYouTubeSearchData('fixture',apiKey,async()=>response('')),{kind:'invalid_upstream_response'});
  await assert.rejects(getYouTubeSearchData('fixture',apiKey,async()=>response('{broken')),{kind:'invalid_upstream_response'});
  await assert.rejects(getYouTubeSearchData('fixture',apiKey,async()=>response('{}',{location:'https://example.org/steal'})),
    {kind:'invalid_upstream_response'});
  await assert.rejects(searchYouTube({query:'fixture'},{apiKey,fetchData:async()=>({
    kind:'youtube#searchListResponse',items:[{kind:'youtube#searchResult',id:{kind:'youtube#video',videoId:'not-an-id'},snippet:{title:'fixture'}}],
  })}),{kind:'invalid_upstream_response'});
  const secretBody='do not expose '+apiKey;
  const error=await getYouTubeSearchData('fixture',apiKey,async()=>response(secretBody)).catch(e=>e);
  assert.equal(error.kind,'invalid_upstream_response');
  assert.equal(error.message.includes(secretBody),false);
  assert.equal(error.message.includes(apiKey),false);
});

test('HTTP debug logging fails closed before an authenticated request without affecting anonymous YouTube metadata',()=>{
  const moduleUrl=new URL('../youtube.mjs',import.meta.url).href;
  const script=`
    const {getYouTubeVideo,searchYouTube}=await import(${JSON.stringify(moduleUrl)});
    try{
      await searchYouTube({query:'fixture only'},{fetchData:async()=>{process.stdout.write('SENT');return {};}});
      process.exitCode=1;
    }catch(error){process.stdout.write(error.kind+'|'+error.message+'|');}
    const id='abcdeFGH123';
    const item=await getYouTubeVideo({video:id},async()=>({type:'video',provider_name:'YouTube',title:'Fixture',
      html:'<iframe src="https://www.youtube.com/embed/'+id+'"></iframe>'}));
    if(item.id!==id)process.exitCode=1;
  `;
  const fixtureKey='fixture-only-key-never-valid';
  for(const group of ['http','https']){
    const child=spawnSync(process.execPath,['--input-type=module','-e',script],{
      env:{PATH:process.env.PATH??'',NODE_DEBUG:group,RESEARCH_HUB_OSS_YOUTUBE_API_KEY:fixtureKey},encoding:'utf8',
    });
    assert.equal(child.status,0,child.stderr);
    assert.equal(child.stdout,'invalid_configuration|YouTube search is disabled while HTTP debug logging is enabled.|');
    assert.equal(child.stdout.includes('SENT'),false);
    assert.equal(child.stdout.includes(fixtureKey),false);
    assert.equal(child.stderr.includes(fixtureKey),false);
  }
});
