import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as community from '../community.mjs';
import {ReaderError} from '../network.mjs';

const subject={did:'did:plc:syntheticsubject',handle:'subject.example'};
const target={did:'did:plc:synthetictarget',handle:'target.example',displayName:'Synthetic'};
const request={actor:subject.handle,direction:'following',limit:5};

test('Bluesky graph binds the anonymous page to the resolved DID and exposes typed evidence',async()=>{
  const calls=[];
  const fetch=async url=>{
    calls.push(url);
    return url.pathname.endsWith('getProfile')?subject:
      {subject,follows:[target,{...target,handle:'duplicate.example'},{did:'did:web:invalid.example',handle:'handle.invalid'},
        {did:'did:plc:hidden',handle:'hidden.example',labels:[{val:'!no-unauthenticated'}]}],cursor:'opaque+/='};
  };
  const result=await community.listBlueskyAccountRelationships(request,fetch);
  assert.deepEqual(calls.map(url=>[url.pathname,url.searchParams.get('actor')]),[
    ['/xrpc/app.bsky.actor.getProfile',subject.handle],['/xrpc/app.bsky.graph.getFollows',subject.did],
  ]);
  assert.equal(result.subject.account_id,subject.did);
  assert.equal(result.relationship_type,'follows');
  assert.equal(result.status,'partial');
  assert.deepEqual(result.skipped,{unavailable:1,invalid:0,duplicate:1});
  assert.equal(result.accounts[0].account_id,target.did);
  assert.equal(result.accounts[0].source_url,'https://bsky.app/profile/'+target.did);
  assert.equal(result.accounts[1].handle,null);
  assert.ok(result.retrieved_at);
  assert.ok(result.next_cursor);
  const next=await community.listBlueskyAccountRelationships({...request,actor:subject.did,cursor:result.next_cursor},async url=>{
    if(url.pathname.endsWith('getProfile'))return subject;
    assert.equal(url.searchParams.get('cursor'),'opaque+/=');
    return {subject,follows:[]};
  });
  assert.equal(next.status,'empty');
  assert.equal(next.next_cursor,null);
  await assert.rejects(community.listBlueskyAccountRelationships({...request,direction:'followers',cursor:result.next_cursor},
    async url=>{assert.ok(url.pathname.endsWith('getProfile'));return subject;}),{kind:'invalid_cursor'});
});

test('Bluesky follower pages reject mismatched or hidden subjects and preserve 404/429',async()=>{
  const args={...request,direction:'followers'};
  const reply=output=>async url=>url.pathname.endsWith('getProfile')?subject:output;
  const result=await community.listBlueskyAccountRelationships(args,reply({subject,followers:[target]}));
  assert.equal(result.relationship_type,'followed_by');
  const renamed=await community.listBlueskyAccountRelationships(args,reply({
    subject:{...subject,handle:'stale-handle.example'},followers:[target],
  }));
  assert.equal(renamed.subject.account_id,subject.did);
  assert.equal(renamed.subject.handle,subject.handle);
  await assert.rejects(community.listBlueskyAccountRelationships(args,reply({subject:target,followers:[]})),{kind:'identity_mismatch'});
  await assert.rejects(community.listBlueskyAccountRelationships(args,reply({
    subject:{...subject,viewer:{blockedBy:true}},followers:[],
  })),{kind:'upstream_denied'});
  await assert.rejects(community.listBlueskyAccountRelationships(args,async (_url,{mapBadRequest})=>{
    throw mapBadRequest({error:'InvalidRequest',message:'Actor not found: subject.example'});
  }),{kind:'not_found',upstreamStatus:400});
  for(const [kind,status] of [['not_found',404],['rate_limited',429],['timeout',undefined]]){
    await assert.rejects(community.listBlueskyAccountRelationships(args,async url=>{
      if(url.pathname.endsWith('getProfile'))return subject;
      throw new ReaderError(kind,'Synthetic upstream failure',status);
    }),status===undefined?{kind}:{kind,upstreamStatus:status});
  }
});

test('Bluesky repost relationships preserve the post ID and reject a different target',async()=>{
  const uri='at://'+subject.did+'/app.bsky.feed.post/example';
  const requested={post:uri,limit:2};
  const fetch=output=>async url=>url.pathname.endsWith('getPosts')?
    {posts:[{uri,author:{did:subject.did}}]}:output;
  const result=await community.listBlueskyRepostAccounts(requested,fetch({uri,repostedBy:[target]}));
  assert.equal(result.target_id,uri);
  assert.equal(result.relationship_type,'reposted_by');
  assert.equal(result.accounts[0].account_id,target.did);
  assert.equal(result.status,'ok');
  await assert.rejects(community.listBlueskyRepostAccounts(requested,fetch({uri:uri+'other',repostedBy:[]})),{kind:'identity_mismatch'});
  await assert.rejects(community.listBlueskyRepostAccounts(requested,async()=>({posts:[{uri,labels:[{val:'!hide'}]}]})),
    {kind:'upstream_denied'});
});
