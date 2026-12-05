import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readHackerNews, searchHackerNews, readBluesky, readBlueskyAuthorFeed} from '../community.mjs';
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
  return {cursor:'synthetic-next',feed:[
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
 assert.deepEqual(r.excluded,{reposts:1,replies:1,pins:1,unavailable:0});
 assert.deepEqual(r.posts.map(p=>[p.source_id,p.author,p.published_at,p.original_text,p.source_url]),[[
  feedPost('1').uri,feedActor.handle,'2026-01-02T00:00:00.000Z','Synthetic post',
  'https://bsky.app/profile/did:plc:example/post/1',
 ]]);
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
