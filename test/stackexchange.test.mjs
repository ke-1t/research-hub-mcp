import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ReaderError} from '../network.mjs';
import {readStackExchangeQuestion,searchStackExchangeQuestions} from '../stackexchange.mjs';

const question = (overrides={})=>({
  question_id:53242211,title:'Synthetic timeout question',link:'https://stackoverflow.com/questions/53242211/synthetic-timeout-question',
  score:10,answer_count:1,accepted_answer_id:53242307,is_answered:true,content_license:'CC BY-SA 3.0',
  creation_date:1541875156,last_activity_date:1541875830,tags:['python','requests'],
  body:'<p>Question body fixture &amp; context.</p>',
  owner:{display_name:'Synthetic Author',link:'https://stackoverflow.com/users/123/synthetic-author',user_id:123,
    account_id:456,reputation:9999,profile_image:'https://example.invalid/avatar'},
  ...overrides,
});

const answer = (overrides={})=>({
  answer_id:53242307,question_id:53242211,score:0,is_accepted:true,content_license:'CC BY-SA 4.0',
  creation_date:1541875830,last_activity_date:1541875830,
  body:'<p>Answer body fixture.</p>',
  owner:{display_name:'Synthetic Answerer',link:'https://stackoverflow.com/users/789/synthetic-answerer',user_id:789,
    account_id:987,reputation:8888,profile_image:'https://example.invalid/avatar'},
  ...overrides,
});

const wrapper=(items,{has_more=false,quota_remaining=299,backoff,page,page_size}={})=>({
  items,has_more,quota_remaining,...(backoff===undefined?{}:{backoff}),
  ...(page===undefined?{}:{page}),...(page_size===undefined?{}:{page_size}),
});

const answerCommentCursor=(overrides={})=>Buffer.from(JSON.stringify({version:1,site:'stackoverflow',question_id:'53242211',
  answer_page:1,answer_limit:2,answer_comment_limit:2,answer_ids:['53242307','53242309'],next_page:2,...overrides})).toString('base64url');

test('searches one bounded Stack Overflow title page with the v2.3 default field set',async()=>{
  const calls=[];
  const fetcher=async(url,options)=>{
    calls.push(url.href);
    assert.equal(url.origin,'https://api.stackexchange.com');
    assert.equal(url.pathname,'/2.3/search/advanced');
    assert.deepEqual(Object.fromEntries(url.searchParams),{
      site:'stackoverflow',title:'python requests timeout',order:'desc',sort:'relevance',page:'2',pagesize:'1',filter:'default',
    });
    assert.ok(options.signal instanceof AbortSignal);
    assert.equal(options.decompress,true);
    assert.equal(options.mapBadRequest instanceof Function,true);
    assert.equal(url.searchParams.has('key'),false);
    assert.equal(url.searchParams.has('access_token'),false);
    return wrapper([question()],{has_more:false,quota_remaining:298,backoff:3,page:2,page_size:1});
  };
  const args={query:'python requests timeout',site:'stackoverflow',page:2,limit:1};
  const result=await searchStackExchangeQuestions(args,fetcher);
  assert.equal(calls.length,1);
  assert.equal(result.status,'ok');
  assert.deepEqual(result.api,{name:'Stack Exchange API',version:'2.3',url:'https://api.stackexchange.com/2.3'});
  assert.equal(result.api_backoff_seconds,3);
  assert.equal(result.quota_remaining,298);
  assert.equal(result.completeness.page_complete,true);
  assert.equal(result.questions[0].post_id,'53242211');
  assert.equal(result.questions[0].score,10);
  assert.equal(result.questions[0].accepted_answer_id,'53242307');
  assert.equal(result.questions[0].attribution.content_license,'CC BY-SA 3.0');
  assert.equal(result.questions[0].attribution.license_url,'https://creativecommons.org/licenses/by-sa/3.0/');
  assert.equal(result.questions[0].attribution.author_name,'Synthetic Author');
  assert.equal(result.questions[0].attribution.author_url,'https://stackoverflow.com/users/123/synthetic-author');
  assert.equal('query' in result,false);
  assert.doesNotMatch(JSON.stringify(result),/question body|private material|profile_image|reputation|account_id|user_id/);
});

test('does not repeat semantically identical requests inside the API cache interval',async()=>{
  let calls=0;
  const fetcher=async()=>{calls++;return wrapper([question()],{quota_remaining:297});};
  const args={query:'python requests timeout',site:'stackoverflow',limit:1};
  const first=await searchStackExchangeQuestions(args,fetcher);
  const second=await searchStackExchangeQuestions(args,fetcher);
  assert.equal(first.cache_hit,false);
  assert.equal(second.cache_hit,true);
  assert.equal(second.retrieved_at,first.retrieved_at);
  assert.equal(calls,1);
});

test('waits for a successful method backoff before a different request to that method',async()=>{
  const started=[];
  const fetcher=async()=>{
    started.push(performance.now());
    return wrapper([question()],{quota_remaining:297,backoff:1});
  };
  await searchStackExchangeQuestions({query:'first synthetic query'},fetcher);
  await searchStackExchangeQuestions({query:'second synthetic query'},fetcher);
  assert.equal(started.length,2);
  assert.ok(started[1]-started[0]>=900);
});

test('reads one question and one votes-ordered answer page with separate provenance and completeness',async()=>{
  const calls=[];
  const fetcher=async(url,options)=>{
    calls.push(url);
    assert.equal(url.origin,'https://api.stackexchange.com');
    assert.equal(url.searchParams.get('site'),'stackoverflow');
    assert.equal(url.searchParams.get('filter'),'withbody');
    assert.equal(options.decompress,true);
    if(url.pathname==='/2.3/questions/53242211'){
      assert.deepEqual(Object.fromEntries(url.searchParams),{site:'stackoverflow',pagesize:'1',filter:'withbody'});
      return wrapper([question()],{quota_remaining:296,backoff:0,page:1,page_size:1});
    }
    assert.equal(url.pathname,'/2.3/questions/53242211/answers');
    assert.deepEqual(Object.fromEntries(url.searchParams),{
      site:'stackoverflow',order:'desc',sort:'votes',page:'1',pagesize:'3',filter:'withbody',
    });
    return wrapper([answer()],{quota_remaining:295,backoff:2,page:1,page_size:3});
  };
  const result=await readStackExchangeQuestion({question_id:'53242211',site:'stackoverflow',answer_limit:3},fetcher);
  assert.equal(calls.length,2);
  assert.equal(result.status,'ok');
  assert.equal(result.api.version,'2.3');
  assert.equal(result.completeness.question,'complete');
  assert.equal(result.completeness.answers,'complete');
  assert.equal(result.question.item.score,10);
  assert.equal(result.question.item.body_excerpt,'Question body fixture & context.');
  assert.equal(result.answers.items[0].body_excerpt,'Answer body fixture.');
  assert.equal(result.comments.status,'not_requested');
  assert.equal(result.question.item.accepted_answer_id,'53242307');
  assert.equal(result.answers.items[0].score,0);
  assert.equal(result.answers.items[0].is_accepted,true);
  assert.equal(result.answers.accepted_answer_included,true);
  assert.equal(result.question.item.attribution.content_license,'CC BY-SA 3.0');
  assert.equal(result.answers.items[0].attribution.content_license,'CC BY-SA 4.0');
  assert.equal(result.answers.items[0].source_url,'https://stackoverflow.com/a/53242307');
  assert.equal(Object.hasOwn(result,'answer_comments'),false);
  assert.equal(result.question.api_backoff_seconds,0);
  assert.equal(result.answers.api_backoff_seconds,2);
  assert.equal(result.question.quota_remaining,296);
  assert.equal(result.answers.quota_remaining,295);
  assert.doesNotMatch(JSON.stringify(result),/answer body|private material|profile_image|reputation|account_id|user_id/);
});

test('marks truncated answer pages partial without inferring acceptance from score',async()=>{
  const result=await readStackExchangeQuestion({question_id:'53242211',answer_limit:1},async url=>
    url.pathname.endsWith('/answers')
      ? wrapper([answer({answer_id:53242308,is_accepted:false,score:50})],{has_more:true,quota_remaining:295})
      : wrapper([question()],{quota_remaining:296}));
  assert.equal(result.status,'partial');
  assert.equal(result.answers.status,'partial');
  assert.equal(result.answers.has_more,true);
  assert.equal(result.answers.next_page,2);
  assert.equal(result.answers.items[0].score,50);
  assert.equal(result.answers.items[0].is_accepted,false);
  assert.equal(result.answers.accepted_answer_included,false);
  assert.equal(result.completeness.answers,'partial');
});

test('retains a complete question when the answers method is rate limited and redacts error text',async()=>{
  const result=await readStackExchangeQuestion({question_id:'53242211'},async(url)=>{
    if(!url.pathname.endsWith('/answers'))return wrapper([question()],{quota_remaining:296});
    const error=new ReaderError('rate_limited','secret query must not be reflected',429);
    error.retryAfter='30';
    error.backoff=4;
    throw error;
  });
  assert.equal(result.status,'partial');
  assert.equal(result.question.status,'ok');
  assert.equal(result.answers.status,'error');
  assert.equal(result.answers.error.kind,'rate_limited');
  assert.equal(result.answers.error.upstream_status,429);
  assert.equal(result.answers.api_backoff_seconds,4);
  assert.equal(result.answers.retry_after_seconds,30);
  assert.doesNotMatch(JSON.stringify(result),/secret query/);
});

test('maps official API throttle errors and preserves backoff without returning upstream messages',async()=>{
  const result=await searchStackExchangeQuestions({query:'synthetic query'},async(_url,{mapBadRequest})=>{
    throw mapBadRequest({error_id:502,error_name:'throttle_violation',error_message:'secret query',backoff:7});
  });
  assert.equal(result.status,'error');
  assert.equal(result.error.kind,'rate_limited');
  assert.equal(result.error.upstream_status,400);
  assert.equal(result.api_backoff_seconds,7);
  assert.doesNotMatch(JSON.stringify(result),/secret query|error_message/);
});

test('keeps method-specific API throttling separate from the shared transport cooldown',async()=>{
  let searchCalls=0;
  let questionAt;
  let secondSearchAt;
  const fetcher=async(url,{mapBadRequest})=>{
    if(url.pathname.endsWith('/advanced')){
      if(++searchCalls===1)throw mapBadRequest({error_id:502,error_name:'throttle_violation',backoff:1});
      secondSearchAt=performance.now();
    } else if(url.pathname.endsWith('/53242211'))questionAt=performance.now();
    return wrapper(url.pathname.endsWith('/answers')?[answer()]:[question()]);
  };
  const limited=await searchStackExchangeQuestions({query:'synthetic first query'},fetcher);
  assert.equal(limited.error.kind,'rate_limited');
  const afterThrottle=performance.now();
  const [questionResult,recovered]=await Promise.all([
    readStackExchangeQuestion({question_id:'53242211'},fetcher),
    searchStackExchangeQuestions({query:'synthetic second query'},fetcher),
  ]);
  assert.equal(questionResult.status,'ok');
  assert.equal(recovered.status,'ok');
  assert.ok(questionAt<secondSearchAt);
  assert.ok(secondSearchAt-afterThrottle>=900);
});

test('an API throttle without a backoff produces a shared cooldown without inventing provider timing',async()=>{
  let upstreamCalls=0;
  const fetcher=async(_url,{mapBadRequest})=>{
    upstreamCalls++;
    throw mapBadRequest({error_id:502,error_name:'throttle_violation'});
  };
  const first=await searchStackExchangeQuestions({query:'first query'},fetcher);
  const subsequent=await Promise.all([
    searchStackExchangeQuestions({query:'new search'},fetcher),
    readStackExchangeQuestion({question_id:'53242211'},fetcher),
  ]);
  for(const result of [first,...subsequent]){
    assert.equal(result.error.kind,'rate_limited');
    assert.equal(result.error.upstream_status,400);
    assert.equal(result.api_backoff_seconds??result.question?.api_backoff_seconds??null,null);
  }
  assert.equal(upstreamCalls,1);
});

test('withholds email-like display names and keeps missing per-post attribution explicit',async()=>{
  const result=await searchStackExchangeQuestions({query:'synthetic'},async()=>wrapper([
    question({content_license:undefined,owner:{display_name:'private@example.com',link:'https://stackoverflow.com/users/123/example'}}),
  ]));
  assert.equal(result.status,'partial');
  assert.equal(result.questions[0].attribution.author_name,null);
  assert.equal(result.questions[0].attribution.author_url,null);
  assert.deepEqual(result.questions[0].missing_fields,['attribution.author','content_license']);
  assert.doesNotMatch(JSON.stringify(result),/private@example\.com/);
});

test('distinguishes empty results, malformed wrappers, identity mismatches and invalid inputs',async()=>{
  assert.equal((await searchStackExchangeQuestions({query:'synthetic'},async()=>wrapper([]))).status,'empty');
  const malformed=await searchStackExchangeQuestions({query:'synthetic'},async()=>({items:[],has_more:false}));
  assert.equal(malformed.error.kind,'invalid_upstream_response');
  const mismatchResult=await searchStackExchangeQuestions({query:'synthetic'},async()=>
    wrapper([question({link:'https://example.org/questions/53242211/wrong-site'})]));
  assert.equal(mismatchResult.error.kind,'identity_mismatch');

  let calls=0;
  for(const args of [
    {query:''},{query:'x'},{query:'synthetic',page:26},{query:'synthetic',limit:11},{query:'synthetic',site:'http://localhost'},
  ]){
    const invalid=await searchStackExchangeQuestions(args,async()=>{calls++;return wrapper([]);});
    assert.equal(invalid.error.kind,'invalid_input');
  }
  const invalidId=await readStackExchangeQuestion({question_id:'0'},async()=>{calls++;return wrapper([]);});
  assert.equal(invalidId.error.kind,'invalid_input');
  assert.equal(calls,0);
});


test('continues answer pages and optionally verifies licensed question comments',async()=>{
  const paths=[];
  const result=await readStackExchangeQuestion({question_id:'53242211',answer_page:2,answer_limit:2,comment_limit:1},async url=>{
    paths.push(url.pathname);
    assert.equal(url.searchParams.get('filter'),'withbody');
    if(url.pathname.endsWith('/answers')){
      assert.equal(url.searchParams.get('page'),'2');
      return wrapper([answer({body:'<p>'+'a'.repeat(1300)+'</p>'})],{page:2,page_size:2,has_more:true});
    }
    if(url.pathname.endsWith('/comments')){
      assert.equal(url.searchParams.get('pagesize'),'1');
      return wrapper([{comment_id:501,post_id:53242211,score:0,creation_date:1541875830,content_license:'CC BY-SA 4.0',edited:false,
        body:'<p>Comment fixture</p>',owner:question().owner}],{page:1,page_size:1});
    }
    return wrapper([question()],{page:1,page_size:1});
  });
  assert.equal(paths.length,3);
  assert.equal(result.status,'partial');
  assert.equal(result.answers.next_page,3);
  assert.equal(result.answers.items[0].body_excerpt.length,1200);
  assert.equal(result.answers.items[0].body_truncated,true);
  assert.equal(result.comments.items[0].body_excerpt,'Comment fixture');
  assert.match(result.comments.items[0].source_url,/#comment501_53242211$/);
  assert.equal(result.comments.items[0].attribution.license_url,'https://creativecommons.org/licenses/by-sa/4.0/');
});

test('samples one bounded answer-comment page across only the returned answer IDs',async()=>{
  const calls=[];
  const result=await readStackExchangeQuestion({question_id:'53242211',answer_limit:2,answer_comment_limit:2},async url=>{
    calls.push(url);
    assert.equal(url.searchParams.has('key'),false);
    assert.equal(url.searchParams.has('access_token'),false);
    if(url.pathname==='/2.3/questions/53242211')return wrapper([question()]);
    if(url.pathname==='/2.3/questions/53242211/answers')return wrapper([
      answer(),answer({answer_id:53242309,is_accepted:false}),
    ],{page:1,page_size:2});
    assert.equal(url.pathname,'/2.3/answers/53242307;53242309/comments');
    assert.deepEqual(Object.fromEntries(url.searchParams),{
      site:'stackoverflow',sort:'creation',order:'desc',page:'1',pagesize:'2',filter:'withbody',
    });
    return wrapper([
      {comment_id:610,post_id:53242307,score:1,creation_date:1541875830,content_license:'CC BY-SA 4.0',edited:false,
        body:'<p>First answer comment.</p>',owner:question().owner},
      {comment_id:611,post_id:53242309,score:0,creation_date:1541875831,content_license:'CC BY-SA 4.0',edited:false,
        body:'<p>Second answer comment.</p>',owner:question().owner},
    ],{has_more:true,page:1,page_size:2,quota_remaining:287,backoff:1});
  });
  assert.equal(calls.length,3);
  assert.equal(result.status,'partial');
  assert.equal(result.answers.items.length,2);
  assert.deepEqual(result.answer_comments.answer_ids,['53242307','53242309']);
  assert.deepEqual(result.answer_comments.items.map(item=>item.answer_id),['53242307','53242309']);
  assert.deepEqual(result.answer_comments.items.map(item=>item.question_id),['53242211','53242211']);
  assert.deepEqual(result.answer_comments.items.map(item=>item.body_excerpt),['First answer comment.','Second answer comment.']);
  assert.equal(result.answer_comments.items[0].source_url,'https://stackoverflow.com/posts/comments/610');
  assert.equal(result.answer_comments.items[1].source_url,'https://stackoverflow.com/posts/comments/611');
  assert.equal(result.answer_comments.items[0].attribution.license_url,'https://creativecommons.org/licenses/by-sa/4.0/');
  assert.equal(result.answer_comments.status,'partial');
  assert.equal(result.answer_comments.page,1);
  assert.equal(result.answer_comments.next_page,2);
  assert.equal(typeof result.answer_comments.next_cursor,'string');
  assert.equal(result.answer_comments.has_more,true);
  assert.equal(result.answer_comments.truncated,true);
  assert.equal(result.answer_comments.api_backoff_seconds,1);
  assert.equal(result.answer_comments.quota_remaining,287);
  assert.equal(result.completeness.answer_comments,'partial');
});

test('continues answer comments with a cursor bound to the same ordered answer sample',async()=>{
  const calls=[];
  const args={question_id:'53242211',answer_limit:2,answer_comment_limit:2};
  const first=await readStackExchangeQuestion(args,async url=>{
    if(url.pathname==='/2.3/questions/53242211')return wrapper([question()]);
    if(url.pathname.endsWith('/answers'))return wrapper([
      answer(),answer({answer_id:53242309,is_accepted:false}),
    ],{page:1,page_size:2});
    return wrapper([
      {comment_id:610,post_id:53242307,score:1,creation_date:1541875830,content_license:'CC BY-SA 4.0',
        edited:false,body:'<p>First answer comment.</p>',owner:question().owner},
      {comment_id:611,post_id:53242309,score:0,creation_date:1541875831,content_license:'CC BY-SA 4.0',
        edited:false,body:'<p>Second answer comment.</p>',owner:question().owner},
    ],{has_more:true,page:1,page_size:2});
  });
  const continued=await readStackExchangeQuestion({...args,answer_comment_cursor:first.answer_comments.next_cursor},async url=>{
    if(url.pathname==='/2.3/questions/53242211')return wrapper([question()]);
    if(url.pathname==='/2.3/questions/53242211/answers')return wrapper([
      answer(),answer({answer_id:53242309,is_accepted:false}),
    ],{page:1,page_size:2});
    calls.push(url.href);
    assert.equal(url.pathname,'/2.3/answers/53242307;53242309/comments');
    assert.equal(url.searchParams.get('page'),'2');
    return wrapper([{comment_id:612,post_id:53242309,score:0,creation_date:1541875832,content_license:'CC BY-SA 4.0',
      edited:false,body:'<p>Continuation comment.</p>',owner:question().owner}],
    {has_more:false,page:2,page_size:2,quota_remaining:286});
  });
  assert.equal(first.answer_comments.next_cursor,answerCommentCursor());
  assert.equal(continued.status,'partial');
  assert.equal(continued.answer_comments.status,'partial');
  assert.equal(continued.answer_comments.page,2);
  assert.equal(continued.answer_comments.page_complete,true);
  assert.equal(continued.answer_comments.items[0].body_excerpt,'Continuation comment.');
  assert.equal(continued.answer_comments.items[0].answer_id,'53242309');
  assert.equal(continued.answer_comments.next_page,null);
  assert.equal(continued.answer_comments.next_cursor,null);
  assert.equal(continued.answer_comments.has_more,false);
  assert.equal(continued.answer_comments.items[0].attribution.content_license,'CC BY-SA 4.0');
  assert.equal(calls.length,1);
  assert.equal(new URL(calls[0]).searchParams.get('page'),'2');
});

test('rejects a continuation if the sampled answer IDs or order has shifted',async()=>{
  const first=await readStackExchangeQuestion({question_id:'53242211',answer_limit:2,answer_comment_limit:2},async url=>{
    if(url.pathname.endsWith('/answers'))return wrapper([
      answer(),answer({answer_id:53242309,is_accepted:false}),
    ],{page:1,page_size:2});
    if(url.pathname.endsWith('/comments'))return wrapper([{
      comment_id:610,post_id:53242307,score:0,creation_date:1541875830,content_license:'CC BY-SA 4.0',
      edited:false,body:'<p>First page comment.</p>',owner:question().owner,
    }],{has_more:true,page:1,page_size:2});
    return wrapper([question()]);
  });
  let commentCalls=0;
  const continued=await readStackExchangeQuestion({question_id:'53242211',answer_limit:2,answer_comment_limit:2,
    answer_comment_cursor:first.answer_comments.next_cursor},async url=>{
    if(url.pathname.endsWith('/answers'))return wrapper([
      answer({answer_id:53242309,is_accepted:false}),answer(),
    ],{page:1,page_size:2});
    if(url.pathname.endsWith('/comments'))commentCalls++;
    return wrapper([question()]);
  });
  assert.equal(continued.status,'partial');
  assert.equal(continued.answer_comments.status,'error');
  assert.equal(continued.answer_comments.error.kind,'identity_mismatch');
  assert.deepEqual(continued.answer_comments.answer_ids,['53242309','53242307']);
  assert.equal(commentCalls,0);
});

test('caps answer-comment continuation at the anonymous API page bound',async()=>{
  const result=await readStackExchangeQuestion({question_id:'53242211',answer_limit:2,answer_comment_limit:2,
    answer_comment_cursor:answerCommentCursor({next_page:25})},async url=>{
    if(url.pathname.endsWith('/answers'))return wrapper([
      answer(),answer({answer_id:53242309,is_accepted:false}),
    ],{page:1,page_size:2});
    if(url.pathname.endsWith('/comments')){
      assert.equal(url.searchParams.get('page'),'25');
      return wrapper([{comment_id:625,post_id:53242307,score:0,creation_date:1541875830,
        content_license:'CC BY-SA 4.0',edited:false,body:'<p>Last permitted page.</p>',owner:question().owner}],
      {has_more:true,page:25,page_size:2});
    }
    return wrapper([question()]);
  });
  assert.equal(result.answer_comments.page,25);
  assert.equal(result.answer_comments.has_more,true);
  assert.equal(result.answer_comments.next_page,null);
  assert.equal(result.answer_comments.next_cursor,null);
  assert.equal(result.answer_comments.paging_limited,true);
  assert.equal(result.answer_comments.status,'partial');
});

test('rejects malformed or mismatched answer-comment cursors before making requests',async()=>{
  let calls=0;
  for(const args of [
    {question_id:'53242211',answer_limit:2,answer_comment_limit:2,answer_comment_cursor:'not-a-cursor'},
    {question_id:'53242211',answer_limit:2,answer_comment_limit:2,answer_comment_cursor:answerCommentCursor(),answer_page:2},
    {question_id:'53242211',answer_limit:2,answer_comment_limit:2,answer_comment_cursor:answerCommentCursor(),site:'unix'},
  ]){
    const result=await readStackExchangeQuestion(args,async()=>{calls++;return wrapper([]);});
    assert.equal(result.status,'error');
    assert.equal(result.error.kind,'invalid_input');
  }
  assert.equal(calls,0);
});

test('withholds answer-comment excerpts for edited or unattributed comments',async()=>{
  const result=await readStackExchangeQuestion({question_id:'53242211',answer_comment_limit:2},async url=>{
    if(url.pathname.endsWith('/answers'))return wrapper([answer()]);
    if(url.pathname.endsWith('/comments'))return wrapper([
      {comment_id:612,post_id:53242307,score:0,creation_date:1541875830,content_license:'CC BY-SA 4.0',edited:true,
        body:'<p>Edited answer comment must stay withheld.</p>',owner:question().owner},
      {comment_id:613,post_id:53242307,score:0,creation_date:1541875831,content_license:null,edited:false,
        body:'<p>Unlicensed answer comment must stay withheld.</p>'},
    ]);
    return wrapper([question()]);
  });
  assert.equal(result.status,'partial');
  assert.equal(result.answer_comments.status,'partial');
  assert.equal(result.answer_comments.items[0].body_excerpt,null);
  assert.ok(result.answer_comments.items[0].missing_fields.includes('excerpt_revision_attribution'));
  assert.equal(result.answer_comments.items[1].body_excerpt,null);
  assert.ok(result.answer_comments.items[1].missing_fields.includes('licensed_excerpt'));
  assert.doesNotMatch(JSON.stringify(result),/Edited answer comment must stay withheld|Unlicensed answer comment must stay withheld/);
});

test('rejects answer comments outside the verified returned answer IDs but retains the question and answers',async()=>{
  const result=await readStackExchangeQuestion({question_id:'53242211',answer_comment_limit:1},async url=>{
    if(url.pathname.endsWith('/answers'))return wrapper([answer()]);
    if(url.pathname.endsWith('/comments'))return wrapper([{comment_id:614,post_id:53242308,
      score:0,creation_date:1541875830,content_license:'CC BY-SA 4.0',edited:false,
      body:'<p>Foreign answer comment.</p>',owner:question().owner}]);
    return wrapper([question()]);
  });
  assert.equal(result.status,'partial');
  assert.equal(result.question.status,'ok');
  assert.equal(result.answers.items[0].post_id,'53242307');
  assert.equal(result.answer_comments.status,'error');
  assert.equal(result.answer_comments.error.kind,'identity_mismatch');
  assert.deepEqual(result.answer_comments.answer_ids,['53242307']);
  assert.equal(result.answer_comments.items.length,0);
  assert.doesNotMatch(JSON.stringify(result),/Foreign answer comment/);
});

test('retains the question and answers when the answer-comments method is rate limited',async()=>{
  const result=await readStackExchangeQuestion({question_id:'53242211',answer_comment_limit:2},async url=>{
    if(url.pathname.endsWith('/answers'))return wrapper([answer()]);
    if(url.pathname.endsWith('/comments')){
      const error=new ReaderError('rate_limited','private provider detail',429);
      error.backoff=7;
      error.rateLimitScope='method';
      throw error;
    }
    return wrapper([question()]);
  });
  assert.equal(result.status,'partial');
  assert.equal(result.question.status,'ok');
  assert.equal(result.answers.items[0].post_id,'53242307');
  assert.equal(result.answer_comments.status,'error');
  assert.equal(result.answer_comments.error.kind,'rate_limited');
  assert.equal(result.answer_comments.api_backoff_seconds,7);
  assert.doesNotMatch(JSON.stringify(result),/private provider detail/);
});

test('withholds excerpts when the API cannot establish revision attribution',async()=>{
  const result=await readStackExchangeQuestion({question_id:'53242211',comment_limit:1},async url=>{
    if(url.pathname.endsWith('/answers'))return wrapper([answer({community_owned_date:1541875830})]);
    if(url.pathname.endsWith('/comments'))return wrapper([{comment_id:501,post_id:53242211,
      score:0,creation_date:1541875830,content_license:'CC BY-SA 4.0',edited:true,
      owner:question().owner,body:'<p>Unverified comment revision.</p>'}]);
    return wrapper([question({last_edit_date:1541875999})]);
  });
  assert.equal(result.status,'partial');
  for(const row of [result.question.item,result.answers.items[0],result.comments.items[0]]){
    assert.equal(row.body_excerpt,null);
    assert.ok(row.missing_fields.includes('excerpt_revision_attribution'));
  }
  assert.equal(result.question.item.attribution.revision_history_url,'https://stackoverflow.com/posts/53242211/revisions');
  assert.equal(result.answers.items[0].attribution.revision_history_url,'https://stackoverflow.com/posts/53242307/revisions');
  assert.doesNotMatch(JSON.stringify(result),/Unverified comment revision|Question body fixture|Answer body fixture/);
});

test('spaces concurrent requests to different Stack Exchange API methods',async()=>{
  const started=[];
  const fetcher=async url=>{
    started.push(performance.now());
    return wrapper(url.pathname.endsWith('/answers')?[answer()]:[question()]);
  };
  await Promise.all([
    searchStackExchangeQuestions({query:'synthetic title'},fetcher),
    readStackExchangeQuestion({question_id:'53242211'},fetcher),
  ]);
  assert.equal(started.length,3);
  assert.ok(started.slice(1).every((time,index)=>time-started[index]>=90));
});

test('withholds excerpts when attribution or a supported license is absent',async()=>{
  const result=await readStackExchangeQuestion({question_id:'53242211'},async url=>{
    if(url.pathname.endsWith('/answers'))return wrapper([answer({content_license:null,body:'omit this answer'})]);
    return wrapper([question({owner:undefined,body:'omit this question'})]);
  });
  assert.equal(result.status,'partial');
  assert.equal(result.question.item.body_excerpt,null);
  assert.equal(result.answers.items[0].body_excerpt,null);
  assert.doesNotMatch(JSON.stringify(result),/omit this/);
});


test('maps Meta API site parameters to their official public post hosts',async()=>{
  for(const [site,host] of [['unix.meta','unix.meta.stackexchange.com'],['meta.stackoverflow','meta.stackoverflow.com']]){
    const fetcher=async url=>{
      assert.equal(url.searchParams.get('site'),site);
      if(url.pathname.endsWith('/answers'))return wrapper([]);
      return wrapper([question({link:'https://'+host+'/questions/53242211/fixture',
        owner:{display_name:'Fixture User',link:'https://'+host+'/users/123/user'}})]);
    };
    const search=await searchStackExchangeQuestions({site,query:'fixture'},fetcher);
    const detail=await readStackExchangeQuestion({site,question_id:'53242211'},fetcher);
    assert.equal(search.questions[0].source_url,'https://'+host+'/questions/53242211/fixture');
    assert.equal(detail.question.item.source_url,search.questions[0].source_url);
  }
});

test('keeps code indentation and decodes display metadata once',async()=>{
  const detail=await readStackExchangeQuestion({question_id:'53242211'},async url=>{
    if(url.pathname.endsWith('/answers'))return wrapper([]);
    return wrapper([question({title:'C operator &#39;--&gt;&#39;',owner:{...question().owner,display_name:'Fixture &amp; Author'},
      body:'<p>Example:</p><pre><code>if ready:\n    run()\nfinish()</code></pre>'})]);
  });
  assert.equal(detail.question.item.title,"C operator '-->'");
  assert.equal(detail.question.item.attribution.author_name,'Fixture & Author');
  assert.match(detail.question.item.body_excerpt,/if ready:\n    run\(\)\nfinish\(\)/);
});

test('returns a top-level error when a Stack Exchange question is absent',async()=>{
  let calls=0;
  const result=await readStackExchangeQuestion({question_id:'53242211'},async()=>{calls++;return wrapper([]);});
  assert.equal(calls,1);
  assert.equal(result.status,'error');
  assert.equal(result.error.kind,'not_found');
  assert.equal(result.answers.status,'not_requested');
});
