import assert from 'node:assert/strict';
import {test} from 'node:test';
import {lookupXPostIds} from '../x-post-lookup.mjs';

const token='fixture-app-bearer';
const postId='1234567890123456789';

test('returns only exact post, author and directly referenced IDs from one official lookup page',async()=>{
  let calls=0;
  const result=await lookupXPostIds({post_id:postId},{token,getPost:async(endpoint,credential)=>{
    calls++;
    assert.equal(endpoint.origin,'https://api.x.com');
    assert.equal(endpoint.pathname,'/2/tweets/'+postId);
    assert.deepEqual(Object.fromEntries(endpoint.searchParams),{
      'post.fields':'withheld',expansions:'author_id,referenced_posts',
    });
    assert.equal(credential,token);
    return {data:{id:postId,author_id:'2234567890123456789',
      referenced_posts:[{type:'replied_to',id:'3234567890123456789'},{type:'quoted',id:'4234567890123456789'}],
      text:'private fixture text',article:{title:'fixture title'}},
      includes:{users:[{description:'private user profile'}],posts:[{text:'private related text'}]}};
  }});
  assert.equal(calls,1);
  assert.equal(result.source,'X API v2');
  assert.equal(result.coverage,'one_exact_post');
  assert.equal(result.post_id,postId);
  assert.equal(result.author_user_id,'2234567890123456789');
  assert.equal(result.author_user_id_status,'returned');
  assert.deepEqual(result.related_post_ids,['3234567890123456789','4234567890123456789']);
  assert.equal(result.related_post_ids_status,'returned');
  assert.doesNotMatch(JSON.stringify(result),/fixture-app-bearer|private fixture text|fixture title|private user profile|private related text|replied_to|quoted/);
});

test('keeps omitted identity and relationship fields unknown and an explicit empty array empty',async()=>{
  const getPost=async()=>({data:{id:postId}});
  const missing=await lookupXPostIds({post_id:postId},{token,getPost});
  assert.equal(missing.author_user_id,null);
  assert.equal(missing.author_user_id_status,'not_returned_by_provider');
  assert.deepEqual(missing.related_post_ids,[]);
  assert.equal(missing.related_post_ids_status,'not_returned_by_provider');

  const empty=await lookupXPostIds({post_id:postId},{token,getPost:async()=>({
    data:{id:postId,author_id:null,referenced_posts:[]},
  })});
  assert.equal(empty.author_user_id_status,'not_returned_by_provider');
  assert.equal(empty.related_post_ids_status,'empty');
});

test('rejects missing credentials and malformed IDs before making a provider request',async()=>{
  const getPost=async()=>assert.fail('No request expected');
  await assert.rejects(lookupXPostIds({post_id:postId},{token:'',getPost}),{kind:'not_configured'});
  await assert.rejects(lookupXPostIds({post_id:postId},{token:'bad\ntoken',getPost}),{kind:'invalid_configuration'});
  for(const value of ['', '0', '01', 'https://x.com/i/web/status/'+postId, 123]){
    await assert.rejects(lookupXPostIds({post_id:value},{token,getPost}),{kind:'invalid_input'});
  }
});

test('does not use a recently authorized search token for post lookup',async()=>{
  const priorSearch=process.env.RESEARCH_HUB_OSS_X_APP_BEARER_TOKEN;
  const priorLookup=process.env.RESEARCH_HUB_OSS_X_POST_LOOKUP_BEARER_TOKEN;
  process.env.RESEARCH_HUB_OSS_X_APP_BEARER_TOKEN='fixture-search-only';
  delete process.env.RESEARCH_HUB_OSS_X_POST_LOOKUP_BEARER_TOKEN;
  try{
    await assert.rejects(lookupXPostIds({post_id:postId},{
      getPost:async()=>assert.fail('No lookup authorization was configured'),
    }),{kind:'not_configured'});
  }finally{
    if(priorSearch===undefined)delete process.env.RESEARCH_HUB_OSS_X_APP_BEARER_TOKEN;
    else process.env.RESEARCH_HUB_OSS_X_APP_BEARER_TOKEN=priorSearch;
    if(priorLookup!==undefined)process.env.RESEARCH_HUB_OSS_X_POST_LOOKUP_BEARER_TOKEN=priorLookup;
  }
});

test('sanitizes provider errors and rejects withheld or mismatched records',async()=>{
  const read=page=>lookupXPostIds({post_id:postId},{token,getPost:async()=>page});
  await assert.rejects(read({errors:[{detail:'private provider error'}]}),error=>
    error.kind==='upstream_error'&&!error.message.includes('private provider error'));
  await assert.rejects(read({data:{id:'9234567890123456789'}}),{kind:'invalid_upstream_response'});
  await assert.rejects(read({data:{id:postId,withheld:{country_codes:['JP']}}}),error=>
    error.kind==='upstream_denied'&&!error.message.includes('JP'));
  await assert.rejects(read({data:{id:postId,referenced_posts:[{type:'quoted',id:'bad'}]}}),{
    kind:'invalid_upstream_response',
  });
});

test('the credentialed transport rejects a non-X API destination before networking',async()=>{
  await assert.rejects(import('../network.mjs').then(({getXPostLookup})=>
    getXPostLookup(new URL('https://example.org/2/tweets/'+postId+'?post.fields=withheld&expansions=author_id%2Creferenced_posts'),token)),
  {kind:'unsafe_url'});
  await assert.rejects(import('../network.mjs').then(({getXPostLookup})=>
    getXPostLookup(new URL('https://api.x.com/2/tweets/not-an-id?post.fields=withheld&expansions=author_id%2Creferenced_posts'),token)),
  {kind:'unsafe_url'});
});
