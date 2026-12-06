import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readHackerNews, searchHackerNews, readBluesky, readBlueskyAuthorFeed, searchBlueskyActors, readBlueskyQuotes} from '../community.mjs';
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

test('Hacker News searches indexed comments only, with optional story scope and separate source links',async()=>{
 const args={query:'compiler',kind:'comment',story_id:'42',page:1,limit:3};
 const result=await searchHackerNews(args,async url=>{
  assert.equal(url.origin+url.pathname,'https://hn.algolia.com/api/v1/search');
  assert.deepEqual(Object.fromEntries(url.searchParams),{query:'compiler',page:'1',tags:'comment,story_42',hitsPerPage:'3'});
  return {page:1,nbPages:3,hits:[
   {objectID:'43',story_id:42,story_title:'Fixture Story',comment_text:'A &amp; B',_tags:['comment']},
   {objectID:'44',story_id:41,comment_text:'Different story',_tags:['comment']},
   {objectID:'45',story_id:42,comment_text:'Previously indexed',_tags:['comment'],deleted:true},
  ]};
 });
 assert.equal(result.status,'partial');
 assert.equal(result.coverage,'comment_index_page');
 assert.equal(result.next_page,2);
 assert.equal(result.omitted_count,2);
 assert.equal(result.results[0].source_url,'https://news.ycombinator.com/item?id=43');
 assert.equal(result.results[0].story_url,'https://news.ycombinator.com/item?id=42');
 assert.equal(result.results[0].original_text,'A & B');
 assert.equal(result.results[0].published_at,null);
 assert.ok(!JSON.stringify(result).includes('Previously indexed'));
});

test('Hacker News comment index distinguishes empty and throttled results without altering story default',async()=>{
 const result=await searchHackerNews({kind:'comment',query:'synthetic'},async url=>{
  assert.equal(url.searchParams.get('tags'),'comment');
  return {page:0,nbPages:0,hits:[]};
 });
 assert.deepEqual([result.status,result.omitted_count,result.next_page],['empty',0,null]);
 await assert.rejects(searchHackerNews({query:'fixture',story_id:'42'},async()=>assert.fail('Unexpected request')),
   {kind:'invalid_input'});
 await assert.rejects(searchHackerNews({kind:'comment',query:'synthetic'},async()=>{
  throw new ReaderError('rate_limited','fixture',429);
 }),{kind:'rate_limited',upstreamStatus:429});
});
