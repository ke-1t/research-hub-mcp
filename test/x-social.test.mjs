import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as x from '../x-search.mjs';

const config={enabled:true,token:'synthetic-fixture'};
const args={account_id:'123',view:'following',limit:5};
const identity={data:{id:'123',protected:false}};

test('X social reads require an approved server opt-in before any request',async()=>{
  const getPage=async()=>assert.fail('unexpected metered request');
  await assert.rejects(x.readXPublicAccountPage(args,{enabled:false,token:config.token,getPage}),{kind:'not_configured'});
  await assert.rejects(x.readXPublicAccountPage(args,{enabled:true,token:'',getPage}),{kind:'not_configured'});
  await assert.rejects(x.readXPublicAccountPage({...args,account_id:'123/a'},{...config,getPage}),{kind:'invalid_input'});
});

test('X graph bounds the authorized read, omits protected rows and preserves the relation and cursor',async()=>{
  const calls=[];
  const getPage=async url=>{
    calls.push(url);
    if(url.pathname.endsWith('/123'))return identity;
    return {meta:{result_count:2,next_token:'fixture'},data:[
      {id:'234',protected:false,username:'ignored'},{id:'345',protected:true},
    ]};
  };
  const page=await x.readXPublicAccountPage(args,{...config,getPage});
  assert.equal(page.relationship_type,'follows');
  assert.equal(page.status,'partial');
  assert.deepEqual(page.items,[{account_id:'234',source_url:'https://x.com/i/user/234'}]);
  assert.equal(calls[1].origin,'https://api.x.com');
  assert.equal(calls[1].pathname,'/2/users/123/following');
  assert.equal(calls[1].searchParams.get('max_results'),'5');
  assert.ok(page.next_cursor);
  const end=await x.readXPublicAccountPage({...args,cursor:page.next_cursor},{...config,getPage:async url=>{
    if(url.pathname.endsWith('/123'))return identity;
    assert.equal(url.searchParams.get('pagination_token'),'fixture');
    return {meta:{result_count:0}};
  }});
  assert.equal(end.status,'empty');
  assert.equal(end.next_cursor,null);
  await assert.rejects(x.readXPublicAccountPage({...args,view:'followers',cursor:page.next_cursor},{...config,
    getPage:async()=>assert.fail('mismatched cursor must fail before a paid read'),
  }),{kind:'invalid_cursor'});
});

test('X followers query returns the inbound relation without fetching extra pages',async()=>{
  let reads=0;
  const result=await x.readXPublicAccountPage({...args,view:'followers'},{...config,getPage:async url=>{
    reads++;
    if(url.pathname.endsWith('/123'))return identity;
    assert.equal(url.pathname,'/2/users/123/followers');
    assert.equal(url.searchParams.get('max_results'),'5');
    return {meta:{result_count:1},data:[{id:'234',protected:false}]};
  }});
  assert.equal(reads,2);
  assert.equal(result.relationship_type,'followed_by');
  assert.equal(result.status,'ok');
  assert.deepEqual(result.items,[{account_id:'234',source_url:'https://x.com/i/user/234'}]);
});

test('X timelines verify identity and omit content for protected or withheld rows',async()=>{
  const posts={...args,view:'posts'};
  await assert.rejects(x.readXPublicAccountPage(posts,{...config,getPage:async()=>({
    errors:[{type:'https://api.x.com/2/problems/resource-not-found',resource_id:'123'}],
  })}),{kind:'not_found'});
  for(const response of [{data:{id:'123',protected:true}},{data:{id:'999',protected:false}}]){
    await assert.rejects(x.readXPublicAccountPage(posts,{...config,getPage:async()=>response}),
      {kind:response.data.protected?'upstream_denied':'identity_mismatch'});
  }
  const result=await x.readXPublicAccountPage(posts,{...config,getPage:async url=>url.pathname.endsWith('/123')?identity:
    {meta:{result_count:2},data:[
      {id:'555',author_id:'123',text:'Synthetic private fixture',created_at:'2024-01-02T00:00:00Z'},
      {id:'444',author_id:'999',text:'Different account'},
    ]},
  });
  assert.deepEqual(result.items,[{post_id:'555',author_id:'123',source_url:'https://x.com/i/web/status/555',published_at:'2024-01-02T00:00:00Z'}]);
  assert.equal(result.status,'partial');
});
