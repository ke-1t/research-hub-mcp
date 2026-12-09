import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createHackerNewsFetch, readHackerNews, readHackerNewsUserSubmissions, searchHackerNews, readBluesky, readBlueskyAuthorFeed, searchBlueskyActors, readBlueskyQuotes} from '../community.mjs';
import {ReaderError} from '../network.mjs';

test('HN retains real parent IDs, distinguishes deleted nodes and bounds traversal',async()=>{
 const items={1:{id:1,type:'story',title:'Example',kids:[2,3]},2:{id:2,type:'comment',parent:1,text:'&lt;ok&gt;',kids:[4]},3:{id:3,type:'comment',parent:1,deleted:true,text:'hidden'},4:{id:4,type:'comment',parent:2,text:'nested'}};
 const read=async u=>items[u.pathname.match(/(\d+)\.json$/)[1]];
 const r=await readHackerNews({item:'https://news.ycombinator.com/item?id=1',limit:3,depth:2},read);
 assert.deepEqual(r.comments.map(c=>[c.source_id,c.parent_id,c.depth,c.original_text,c.unavailable_reason]),[['2','1',1,'<ok>',null],['4','2',2,'nested',null],['3','1',1,null,'deleted']]);
 assert.equal((await readHackerNews({item:'1',limit:1,depth:2},read)).truncated,true);
 await assert.rejects(readHackerNews({item:'https://example.org/item?id=1',limit:3,depth:2},read),{kind:'invalid_input'});
});

test('HN search distinguishes valid empty results from malformed upstream',async()=>{
 assert.equal((await searchHackerNews({query:'test',page:0,limit:2},async()=>({hits:[],page:0,nbPages:0}))).results.length,0);
 await assert.rejects(searchHackerNews({query:'test',page:0,limit:2},async()=>({})),{kind:'invalid_upstream_response'});
});

test('HN search sends a story query and preserves observation scope and upstream throttling',async()=>{
 const args={query:'synthetic & fixture',page:2,limit:1};
 const found=await searchHackerNews(args,async url=>{
  assert.equal(url.origin,'https://hn.algolia.com');
  assert.equal(url.searchParams.get('query'),args.query);
  assert.equal(url.searchParams.get('tags'),'story');
  assert.equal(url.searchParams.get('page'),'2');
  assert.equal(url.searchParams.get('hitsPerPage'),'1');
  return {page:2,nbPages:4,hits:[{objectID:'42',title:'Example story',created_at:'2026-01-02T00:00:00Z'}]};
 });
 assert.equal(found.results[0].source_url,'https://news.ycombinator.com/item?id=42');
 assert.equal(found.results[0].published_at,'2026-01-02T00:00:00.000Z');
 assert.equal(found.next_page,3);
 assert.equal(found.truncated,true);
 await assert.rejects(searchHackerNews(args,async()=>{
  throw new ReaderError('rate_limited','The source rate limited this request.',429);
 }),{kind:'rate_limited',upstreamStatus:429});
});

test('Bluesky uses canonical post and reports blocked replies without fabricating text',async()=>{
 const uri='at://did:plc:abc/app.bsky.feed.post/1';
 const post={uri,author:{handle:'person.example.org'},record:{text:'original',langs:['en']}};
 const r=await readBluesky({post:uri,limit:2,depth:2},async()=>({thread:{post,replies:[{$type:'app.bsky.feed.defs#blockedPost',uri:uri.slice(0,-1)+'2'}]}}));
 assert.equal(r.item.original_text,'original');
 assert.equal(r.comments[0].unavailable_reason,'blocked');
 assert.equal(r.comments[0].original_text,null);
 await assert.rejects(readBluesky({post:uri,limit:2,depth:2},async()=>({thread:{post:{...post,uri:uri+'x'}}})),{kind:'invalid_upstream_response'});
 const restricted={...post,labels:[{val:'!no-unauthenticated'}]};
 await assert.rejects(readBluesky({post:uri},async()=>({thread:{post:restricted}})),{kind:'upstream_denied'});
 const hidden=await readBluesky({post:uri},async()=>({thread:{post,replies:[{post:{...restricted,uri:uri+'2'}}]}}));
 assert.equal(hidden.comments[0].unavailable_reason,'blocked');
 assert.equal(hidden.comments[0].original_text,null);
});

const feedActor={handle:'fixture.example.org',did:'did:plc:example'};
const feedPost=(id,record={})=>({
 uri:'at://'+feedActor.did+'/app.bsky.feed.post/'+id,
 author:feedActor,
 record:{text:'Synthetic post',createdAt:'2026-01-02T00:00:00Z',...record},
});

test('Bluesky author feed reads one page of original posts and excludes replies, reposts and pins',async()=>{
 const calls=[];
 const r=await readBlueskyAuthorFeed({actor:feedActor.handle,limit:4},async url=>{
  calls.push(url);
  if(calls.length===1){
   assert.equal(url.pathname,'/xrpc/app.bsky.actor.getProfile');
   assert.equal(url.searchParams.get('actor'),feedActor.handle);
   return feedActor;
  }
  assert.equal(url.pathname,'/xrpc/app.bsky.feed.getAuthorFeed');
  assert.deepEqual(Object.fromEntries(url.searchParams),{
   actor:feedActor.did,limit:'4',filter:'posts_no_replies',includePins:'false',
  });
  return {cursor:'2026-01-02T00:00:00.000Z',feed:[
   {post:feedPost('1')},
   {post:{record:{text:'Excluded repost'}},reason:{$type:'app.bsky.feed.defs#reasonRepost'}},
   {post:feedPost('2',{reply:{}})},
   {post:feedPost('3'),reason:{$type:'app.bsky.feed.defs#reasonPin'}},
  ]};
 });
 assert.equal(calls.length,2);
 assert.ok(calls.every(url=>url.origin==='https://public.api.bsky.app'));
 assert.equal(r.status,'ok');
 assert.deepEqual(r.actor,feedActor);
 assert.equal(r.has_more,true);
 assert.equal(r.next_cursor,'2026-01-02T00:00:00.000Z');
 assert.equal(r.candidates_returned,4);
 assert.equal(r.posts_returned,1);
 assert.deepEqual(r.excluded,{reposts:1,replies:1,pins:1,unavailable:0});
 assert.deepEqual(r.posts.map(p=>[p.source_id,p.author,p.published_at,p.original_text,p.source_url]),[[
  feedPost('1').uri,feedActor.handle,'2026-01-02T00:00:00.000Z','Synthetic post',
  'https://bsky.app/profile/did:plc:example/post/1',
 ]]);
});

test('Bluesky author feed continues with the supplied cursor even when a page has no eligible posts',async()=>{
 const cursor='2026-01-02T00:00:00.000Z';
 const next='2026-01-01T00:00:00.000Z';
 const args={actor:feedActor.did,limit:1};
 let calls=0;
 const fetch=async url=>{
  calls++;
  if(url.pathname.endsWith('getProfile'))return feedActor;
  const sent=url.searchParams.get('cursor');
  if(sent===cursor)return {cursor:next,feed:[{reason:{$type:'app.bsky.feed.defs#reasonRepost'}}]};
  assert.equal(sent,next);
  return {feed:[]};
 };
 const page=await readBlueskyAuthorFeed({...args,cursor},fetch);
 assert.equal(calls,2);
 assert.equal(page.status,'empty');
 assert.equal(page.candidates_returned,1);
 assert.equal(page.posts_returned,0);
 assert.equal(page.next_cursor,next);
 assert.equal(page.has_more,true);
 const end=await readBlueskyAuthorFeed({...args,cursor:next},fetch);
 assert.equal(end.candidates_returned,0);
 assert.equal(end.next_cursor,null);
 assert.equal(end.has_more,false);
 for(const bad of ['invalid','2026-02-30T00:00:00.000Z','x'.repeat(31)]){
  await assert.rejects(readBlueskyAuthorFeed({...args,cursor:bad},async()=>assert.fail('Unexpected fetch')),{kind:'invalid_cursor'});
 }
 await assert.rejects(readBlueskyAuthorFeed({...args,cursor},async url=>
  url.pathname.endsWith('getProfile')?feedActor:{feed:[],cursor}),{kind:'invalid_upstream_response'});
 await assert.rejects(readBlueskyAuthorFeed({...args,cursor},async (url,{mapBadRequest})=>{
  if(url.pathname.endsWith('getProfile'))return feedActor;
  throw mapBadRequest({error:'InvalidCursor'});
 }),{kind:'invalid_cursor',upstreamStatus:400});
});

test('Bluesky account search keeps bounded, unverified candidates and honors visibility labels',async()=>{
 const query='Example & synthetic';
 const second={did:'did:plc:other',handle:'other.example.org',displayName:'Withheld',labels:[{val:'!no-unauthenticated'}]};
 const result=await searchBlueskyActors({query,limit:2},async url=>{
  assert.equal(url.origin,'https://public.api.bsky.app');
  assert.equal(url.pathname,'/xrpc/app.bsky.actor.searchActors');
  assert.deepEqual(Object.fromEntries(url.searchParams),{q:query,limit:'2'});
  return {actors:[{...feedActor,displayName:'Example'},second],cursor:'ignored'};
 });
 assert.equal(result.status,'partial');
 assert.equal(result.candidates_returned,2);
 assert.equal(result.excluded,1);
 assert.equal(result.identity_verified,false);
 assert.deepEqual(result.results,[{...feedActor,display_name:'Example',source_url:'https://bsky.app/profile/did:plc:example'}]);
 assert.equal((await searchBlueskyActors({query},async()=>({actors:[]}))).status,'empty');
 const unresolved={did:feedActor.did,handle:'handle.invalid'};
 const unresolvedHit=await searchBlueskyActors({query},async()=>({actors:[unresolved]}));
 assert.equal(unresolvedHit.results[0].handle,null);
 assert.equal(unresolvedHit.results[0].did,unresolved.did);
 await assert.rejects(readBlueskyAuthorFeed({actor:'HANDLE.INVALID'},async()=>assert.fail('Unexpected fetch')),
  {kind:'invalid_input'});
 const byDid=await readBlueskyAuthorFeed({actor:unresolved.did},async url=>
  url.pathname.endsWith('getProfile')?unresolved:{feed:[{post:feedPost('1')}]});
 assert.equal(byDid.posts_returned,1);
 await assert.rejects(searchBlueskyActors({query},async()=>{throw new ReaderError('upstream_denied','Access denied',403);}),
  {kind:'upstream_denied',upstreamStatus:403});
});

test('Bluesky author feed differentiates empty, hidden, missing, mismatched and throttled requests',async()=>{
 const args={actor:feedActor.did,limit:2};
 const source=feed=>async url=>url.pathname.endsWith('getProfile')?feedActor:{feed};
 assert.equal((await readBlueskyAuthorFeed(args,source([]))).status,'empty');
 const restricted=await readBlueskyAuthorFeed(args,source([{post:{
  ...feedPost('1',{text:'Hidden post'}),labels:[{val:'!hide'}],
 }}]));
 assert.equal(restricted.status,'partial');
 assert.equal(restricted.excluded.unavailable,1);
 assert.deepEqual(restricted.posts,[]);
 await assert.rejects(readBlueskyAuthorFeed(args,source([{post:{
  ...feedPost('1'),author:{did:'did:plc:another'},
 }}])),{kind:'identity_mismatch'});
 await assert.rejects(readBlueskyAuthorFeed(args,async url=>{
  assert.ok(url.pathname.endsWith('getProfile'));
  return {...feedActor,labels:[{val:'!no-unauthenticated'}]};
 }),{kind:'upstream_denied'});
 await assert.rejects(readBlueskyAuthorFeed(args,async (_url,{mapBadRequest})=>{
  throw mapBadRequest({error:'InvalidRequest',message:'Profile not found'});
 }),{kind:'not_found',upstreamStatus:400});
 for(const error of ['AccountTakedown','AccountDeactivated']){
  await assert.rejects(readBlueskyAuthorFeed(args,async (url,{mapBadRequest})=>{
   assert.ok(url.pathname.endsWith('getProfile'));
   throw mapBadRequest({error});
  }),{kind:'upstream_denied',upstreamStatus:400});
 }
 for(const [body,kind] of [
  [{error:'BlockedByActor'},'upstream_denied'],
  [{error:'InvalidRequest',message:'Profile not found'},'not_found'],
 ]){
  await assert.rejects(readBlueskyAuthorFeed(args,async (url,{mapBadRequest})=>{
   if(url.pathname.endsWith('getProfile'))return feedActor;
   throw mapBadRequest(body);
  }),{kind,upstreamStatus:400});
 }
 await assert.rejects(readBlueskyAuthorFeed(args,async ()=>{
  throw new ReaderError('rate_limited','Rate limited',429);
 }),{kind:'rate_limited',upstreamStatus:429});
 await assert.rejects(readBlueskyAuthorFeed({...args,limit:11},async()=>assert.fail('Unexpected request')),{kind:'invalid_input'});
});

const quoteTarget='at://did:plc:fixture/app.bsky.feed.post/target';
const quoteRef=id=>'at://did:plc:another/app.bsky.feed.post/'+id;
const quoteRecordView={$type:'app.bsky.embed.record#viewRecord',uri:quoteTarget};
const quoteView=record=>({$type:'app.bsky.embed.record#view',record});
const quoteMediaView=record=>({$type:'app.bsky.embed.recordWithMedia#view',record:quoteView(record)});
const quotePost=(id,record={uri:quoteTarget})=>({
 uri:quoteRef(id),author:{handle:'fixture.example.org'},
 record:{text:'Synthetic quote',createdAt:'2025-01-01T00:00:00Z',embed:{record}},
 embed:record.record?quoteMediaView(quoteRecordView):quoteView(quoteRecordView),
});

test('Bluesky quotes resolves a handle, verifies the target and preserves only matching quote records',async()=>{
 const calls=[];
 const out=await readBlueskyQuotes({post:'https://bsky.app/profile/fixture.example.org/post/target',
   limit:4,sort:'top',cursor:'first page'},async (url,{signal})=>{
   assert.equal(url.hostname,'public.api.bsky.app');
   assert.ok(signal instanceof AbortSignal);
   calls.push(url.pathname);
   if(url.pathname.endsWith('resolveHandle')){
     assert.equal(url.searchParams.get('handle'),'fixture.example.org');
     return {did:'did:plc:fixture'};
   }
   if(url.pathname.endsWith('getPosts')){
     assert.equal(url.searchParams.get('uris'),quoteTarget);
     return {posts:[{uri:quoteTarget}]};
   }
   assert.deepEqual(Object.fromEntries(url.searchParams),{uri:quoteTarget,limit:'4',sort:'top',cursor:'first page'});
   return {uri:quoteTarget,cursor:'second page',posts:[
     quotePost('direct'),quotePost('with-media',{record:{uri:quoteTarget}}),
     {...quotePost('hidden'),labels:[{val:'!no-unauthenticated'}]},
     quotePost('wrong',{uri:quoteRef('different')}),
   ]};
 });
 assert.deepEqual(calls,['/xrpc/com.atproto.identity.resolveHandle','/xrpc/app.bsky.feed.getPosts','/xrpc/app.bsky.feed.getQuotes']);
 assert.equal(out.status,'partial');
 assert.equal(out.target_id,quoteTarget);
 assert.equal(out.next_cursor,'second page');
 assert.deepEqual(out.excluded,{unavailable:1,invalid:1});
 assert.deepEqual(out.quotes.map(quote=>quote.source_id),[quoteRef('direct'),quoteRef('with-media')]);
 assert.ok(out.quotes.every(quote=>quote.quote_url===out.source_url));
});

test('Bluesky quotes distinguishes empty pages, unavailable or hidden targets, and provider denial',async()=>{
 const args={post:quoteTarget};
 const fetchQuote=reply=>async url=>url.pathname.endsWith('getPosts')?{posts:[{uri:quoteTarget}]}:reply;
 assert.equal((await readBlueskyQuotes(args,fetchQuote({uri:quoteTarget,posts:[]}))).status,'empty');
 await assert.rejects(readBlueskyQuotes(args,async()=>({posts:[]})),{kind:'not_found'});
 await assert.rejects(readBlueskyQuotes(args,async()=>({
   posts:[{uri:quoteTarget,author:{labels:[{val:'!hide'}]}}]
 })),{kind:'upstream_denied'});
 await assert.rejects(readBlueskyQuotes(args,fetchQuote({uri:quoteRef('wrong'),posts:[]})),{kind:'invalid_upstream_response'});
 await assert.rejects(readBlueskyQuotes({...args,cursor:'same'},
   fetchQuote({uri:quoteTarget,posts:[],cursor:'same'})),{kind:'invalid_upstream_response'});
 for(const [kind,upstreamStatus] of [['upstream_denied',403],['rate_limited',429]]){
  await assert.rejects(readBlueskyQuotes(args,async url=>{
   if(url.pathname.endsWith('getPosts'))return {posts:[{uri:quoteTarget}]};
   throw new ReaderError(kind,'fixture',upstreamStatus);
  }),{kind,upstreamStatus});
 }
});


test('Bluesky quotes omit detached and blocked display embeds even when raw references remain',async()=>{
 const result=await readBlueskyQuotes({post:quoteTarget},async url=>{
  if(url.pathname.endsWith('getPosts'))return {posts:[{uri:quoteTarget}]};
  return {uri:quoteTarget,cursor:'next visible page',posts:[
   {...quotePost('detached'),embed:quoteView({$type:'app.bsky.embed.record#viewDetached',uri:quoteTarget})},
   {...quotePost('blocked'),embed:quoteMediaView({$type:'app.bsky.embed.record#viewBlocked',uri:quoteTarget})},
   {...quotePost('mismatch'),embed:quoteView({...quoteRecordView,uri:quoteRef('different')})},
  ]};
 });
 assert.equal(result.status,'partial');
 assert.deepEqual(result.quotes,[]);
 assert.deepEqual(result.excluded,{unavailable:2,invalid:1});
 assert.equal(result.next_cursor,'next visible page');
});

const indexedComment=(id,story=42)=>({objectID:id,story_id:story,comment_text:'Stale snippet',_tags:['comment']});
const liveComment=(id,parent)=>({id,parent,type:'comment',by:'fixture',time:1735689600,text:'Confirmed &amp; current'});
const rootStory=(id=42)=>({id,type:'story',title:'Confirmed title'});

test('Hacker News verifies comment IDs, official text, and thread ancestry in index order',async()=>{
 const args={query:'compiler',kind:'comment',story_id:'42',page:1,limit:3};
 const observed=[];
 let sharedSignal;
 const result=await searchHackerNews(args,async(url,{signal})=>{
  assert.ok(signal instanceof AbortSignal);
  if(url.hostname==='hn.algolia.com'){
   sharedSignal=signal;
   assert.deepEqual(Object.fromEntries(url.searchParams),{query:'compiler',page:'1',tags:'comment,story_42',hitsPerPage:'3'});
   return {page:1,nbPages:3,hits:[indexedComment('44'),indexedComment('43'),indexedComment('45',41)]};
  }
  assert.equal(url.hostname,'hacker-news.firebaseio.com');
  assert.equal(signal,sharedSignal);
  const key=url.pathname.match(/\/(\d+)\.json$/)[1];
  observed.push(key);
  return {42:rootStory(),43:liveComment(43,42),44:liveComment(44,43)}[key];
 });
 assert.deepEqual(observed,['44','43','42']);
 assert.equal(result.status,'partial');
 assert.equal(result.coverage,'comment_index_page');
 assert.equal(result.next_page,2);
 assert.equal(result.omitted_count,1);
 assert.equal(result.firebase_requests,3);
 assert.equal(result.content_provider,'Hacker News Firebase API');
 assert.deepEqual(result.results.map(row=>[row.source_id,row.index_rank,row.parent_id]),[['44',1,'43'],['43',2,'42']]);
 assert.equal(result.results[0].source_url,'https://news.ycombinator.com/item?id=44');
 assert.equal(result.results[0].story_url,'https://news.ycombinator.com/item?id=42');
 assert.equal(result.results[0].story_title,'Confirmed title');
 assert.equal(result.results[0].original_text,'Confirmed & current');
 assert.equal(result.results[0].published_at,'2025-01-01T00:00:00.000Z');
 assert.ok(!JSON.stringify(result).includes('Stale snippet'));
});

test('Hacker News distinguishes deleted, missing, dead and mismatched Firebase records',async()=>{
 const candidates=['41','43','44','45','46'];
 const result=await searchHackerNews({kind:'comment',query:'compiler',limit:5},async url=>{
  if(url.hostname==='hn.algolia.com')return {page:0,nbPages:1,hits:candidates.map(id=>indexedComment(id))};
  const key=url.pathname.split('/').at(-1).slice(0,-5);
  return {41:{id:41,deleted:true,text:'Removed'},43:null,44:{id:44,dead:true},45:liveComment(45,51),
    46:liveComment(46,52),51:rootStory(51),52:liveComment(98,42)}[key];
 });
 assert.equal(result.status,'partial');
 assert.equal(result.next_page,null);
 assert.equal(result.omitted_count,5);
 assert.deepEqual(result.results,[]);
 assert.deepEqual(result.unavailable.map(row=>row.reason),['deleted','missing','dead','identity_mismatch','identity_mismatch']);
 assert.ok(!JSON.stringify(result).includes('Removed'));
});

test('Hacker News keeps verified rows on a Firebase rate limit and stops further requests',async()=>{
 const seen=[];
 const result=await searchHackerNews({kind:'comment',query:'compiler',limit:3},async url=>{
  if(url.hostname==='hn.algolia.com')return {page:0,nbPages:3,hits:['43','44','45'].map(id=>indexedComment(id))};
  const key=url.pathname.split('/').at(-1).slice(0,-5);
  seen.push(key);
  if(key==='44')throw new ReaderError('rate_limited','fixture',429);
  return key==='42'?rootStory():liveComment(43,42);
 });
 assert.equal(result.status,'partial');
 assert.deepEqual(seen,['43','42','44']);
 assert.deepEqual(result.results.map(x=>x.source_id),['43']);
 assert.deepEqual(result.verification_error,{kind:'rate_limited',upstream_status:429});
 assert.equal(result.omitted_count,2);
 assert.equal(result.next_page,1);
});

test('Hacker News comment search distinguishes an empty page, a page cap and an index throttle',async()=>{
 const result=await searchHackerNews({kind:'comment',query:'synthetic'},async url=>{
  assert.equal(url.searchParams.get('tags'),'comment');
  return {page:0,nbPages:0,hits:[]};
 });
 assert.deepEqual([result.status,result.omitted_count,result.next_page],['empty',0,null]);
 const last=await searchHackerNews({kind:'comment',query:'synthetic',page:19},async()=>({page:19,nbPages:30,hits:[]}));
 assert.equal(last.paging_limited,true);
 assert.equal(last.next_page,null);
 const storyLast=await searchHackerNews({query:'synthetic',page:19},async()=>({page:19,nbPages:30,hits:[]}));
 assert.deepEqual([storyLast.paging_limited,storyLast.truncated,storyLast.next_page],[true,true,null]);
 await assert.rejects(searchHackerNews({query:'fixture',story_id:'42'},async()=>assert.fail('Unexpected request')),
   {kind:'invalid_input'});
 await assert.rejects(searchHackerNews({kind:'comment',query:'synthetic'},async()=>{
  throw new ReaderError('rate_limited','fixture',429);
 }),{kind:'rate_limited',upstreamStatus:429});
});

test('Hacker News comment verification bounds ancestry depth and total Firebase reads',async()=>{
 let calls=0;
 const result=await searchHackerNews({kind:'comment',query:'compiler',limit:10},async url=>{
  if(url.hostname==='hn.algolia.com')return {page:0,nbPages:1,hits:Array.from({length:10},(_,i)=>indexedComment(String(1000+i*10)))};
  calls++;
  const key=Number(url.pathname.split('/').at(-1).slice(0,-5));
  return liveComment(key,key+1);
 });
 assert.equal(result.status,'partial');
 assert.equal(calls,24);
 assert.equal(result.unavailable[0].reason,'ancestry_limit');
 assert.equal(result.verification_error.kind,'verification_limit');
});


test('HN Firebase cooldown applies to concurrent and later reads while Algolia remains available',async t=>{
 t.mock.timers.enable({apis:['Date'],now:new Date('2026-01-02T00:00:00Z')});
 const started=Promise.withResolvers();
 const response=Promise.withResolvers();
 const upstream=[];
 const fetch=createHackerNewsFetch(async url=>{
  upstream.push(url.hostname+url.pathname);
  if(url.hostname==='hn.algolia.com'){
   const hits=url.searchParams.get('tags')==='story'?[{objectID:'42',title:'Example'}]:[indexedComment('43')];
   return {page:0,nbPages:1,hits};
  }
  if(url.pathname.endsWith('/43.json')){
   started.resolve();
   return response.promise;
  }
  return rootStory();
 });
 const search=searchHackerNews({query:'fixture',kind:'comment'},fetch);
 await started.promise;
 const concurrentRead=readHackerNews({item:'42'},fetch);
 const rejected=assert.rejects(concurrentRead,{kind:'rate_limited',upstreamStatus:429});
 const throttle=new ReaderError('rate_limited','Fixture',429);
 throttle.retryAfter='120';
 response.reject(throttle);
 const result=await search;
 await rejected;
 assert.equal(result.status,'partial');
 assert.equal(result.verification_error.kind,'rate_limited');
 assert.equal((await searchHackerNews({query:'fixture'},fetch)).results.length,1);
 t.mock.timers.tick(119_999);
 await assert.rejects(readHackerNews({item:'42'},fetch),{kind:'rate_limited'});
 assert.deepEqual(upstream,[
  'hn.algolia.com/api/v1/search','hacker-news.firebaseio.com/v0/item/43.json','hn.algolia.com/api/v1/search',
 ]);
 t.mock.timers.tick(1);
 assert.equal((await readHackerNews({item:'42'},fetch)).item.source_id,'42');
});

test('HN index cooldown is shared across story and comment search, separate from Firebase',async()=>{
 const upstream=[];
 const fetch=createHackerNewsFetch(async url=>{
  upstream.push(url.hostname);
  if(url.hostname==='hacker-news.firebaseio.com')return rootStory();
  const error=new ReaderError('rate_limited','Fixture',429);
  error.retryAfter='60';
  throw error;
 });
 await assert.rejects(searchHackerNews({query:'fixture'},fetch),{kind:'rate_limited'});
 await assert.rejects(searchHackerNews({query:'fixture',kind:'comment'},fetch),{kind:'rate_limited'});
 assert.equal((await readHackerNews({item:'42'},fetch)).item.source_id,'42');
 assert.deepEqual(upstream,['hn.algolia.com','hacker-news.firebaseio.com']);
});


test('HN user submissions resolve official IDs through the item reader and retain visibility',async()=>{
 const rows={
  11:{id:11,type:'story',title:'Owned title',by:'CaseUser',kids:[99]},
  12:{id:12,type:'comment',parent:1,text:'Do not return another author text.',by:'different-user'},
  13:{id:13,type:'story',title:'Hidden title',by:'CaseUser',deleted:true},
 };
 const calls=[];
 const result=await readHackerNewsUserSubmissions({user:'CaseUser',limit:3},async(url)=>{
  calls.push(url.pathname);
  if(url.pathname==='/v0/user/CaseUser.json')return {id:'CaseUser',submitted:[11,12,13]};
  const id=Number(url.pathname.match(/item\/(\d+)\.json$/)?.[1]);
  return rows[id]??null;
 });
 assert.equal(result.user,'CaseUser');
 assert.equal(result.status,'partial');
 assert.equal(result.available_submitted_count,3);
 assert.equal(result.items[0].status,'ok');
 assert.equal(result.items[0].item.author,'CaseUser');
 assert.equal(result.items[1].status,'identity_mismatch');
 assert.equal(result.items[1].item,null);
 assert.equal(result.items[2].status,'unavailable');
 assert.equal(result.items[2].item.unavailable_reason,'deleted');
 assert.deepEqual(calls,['/v0/user/CaseUser.json','/v0/item/11.json','/v0/item/12.json','/v0/item/13.json']);
 assert.doesNotMatch(JSON.stringify(result),/Do not return another author text|Hidden title/);
});

test('HN user lookup preserves case-sensitive identity and rejects malformed submitted IDs',async()=>{
 let calls=0;
 await assert.rejects(readHackerNewsUserSubmissions({user:'CaseUser'},async url=>{
  calls++;
  assert.equal(url.pathname,'/v0/user/CaseUser.json');
  return {id:'caseuser',submitted:[]};
 }),{kind:'identity_mismatch'});
 assert.equal(calls,1);
 await assert.rejects(readHackerNewsUserSubmissions({user:'CaseUser'},async()=>({
  id:'CaseUser',submitted:[1,1],
 })),{kind:'invalid_upstream_response'});
 await assert.rejects(readHackerNewsUserSubmissions({user:'bad/name'},async()=>assert.fail('Invalid user must not fetch')),
  {kind:'invalid_input'});
});

test('HN reads an exact 500-ID submitted list without claiming it was truncated',async()=>{
 const submitted=Array.from({length:500},(_,index)=>index+1);
 const result=await readHackerNewsUserSubmissions({user:'pg',limit:1,offset:499},async url=>{
  if(url.pathname==='/v0/user/pg.json')return {id:'pg',submitted};
  assert.equal(url.pathname,'/v0/item/500.json');
  return {id:500,type:'story',by:'pg',title:'Last available ID',kids:[]};
 });
 assert.equal(result.status,'ok');
 assert.equal(result.source_truncated,false);
 assert.equal(result.source_submitted_count,500);
 assert.equal(result.available_submitted_count,500);
 assert.equal(result.returned_count,1);
 assert.equal(result.items[0].source_id,'500');
 assert.equal(result.next_offset,null);
});


test('HN bounds longer submitted indexes and preserves continuation inside the 500-ID window',async()=>{
 const submitted=Array.from({length:501},(_,index)=>index+1);
 const result=await readHackerNewsUserSubmissions({user:'pg',limit:1,offset:0},async url=>{
  if(url.pathname==='/v0/user/pg.json')return {id:'pg',submitted};
  assert.equal(url.pathname,'/v0/item/1.json');
  return {id:1,type:'story',by:'pg',title:'First available ID',kids:[]};
 });
 assert.equal(result.status,'partial');
 assert.equal(result.source_submitted_count,501);
 assert.equal(result.available_submitted_count,500);
 assert.equal(result.source_truncated,true);
 assert.equal(result.has_more,true);
 assert.equal(result.next_offset,1);
 assert.deepEqual(result.partial_reasons,['source_window_limit']);
});

test('HN stops item reads after the first rate limit or timeout in a submission page',async()=>{
 for(const kind of ['rate_limited','timeout']){
  const calls=[];
  const result=await readHackerNewsUserSubmissions({user:'pg',limit:3},async url=>{
   calls.push(url.pathname);
   if(url.pathname==='/v0/user/pg.json')return {id:'pg',submitted:[21,22,23]};
   if(url.pathname==='/v0/item/21.json')return {id:21,type:'story',by:'pg',title:'Readable',kids:[]};
   if(url.pathname==='/v0/item/22.json')throw new ReaderError(kind,'stop here',kind==='rate_limited'?429:undefined);
   assert.fail('No item request may follow a provider stop.');
  });
  assert.deepEqual(calls,['/v0/user/pg.json','/v0/item/21.json','/v0/item/22.json']);
  assert.equal(result.status,'partial');
  assert.equal(result.stopped_reason,kind);
  assert.equal(result.items[1].status,'unavailable');
  assert.equal(result.items[1].error.kind,kind);
  assert.equal(result.items[2].status,'unattempted');
  assert.equal(result.unattempted_count,1);
  assert.deepEqual(result.partial_reasons,['items_unavailable','items_unattempted']);
 }
});
