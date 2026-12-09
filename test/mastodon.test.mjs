import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readMastodonAccountFeed, readMastodonAccountRelationships, readMastodonStatus, readMastodonTag} from '../mastodon.mjs';
import {ReaderError} from '../network.mjs';

const url='https://social.example/@alice/100';
const status=(id,parent=null,options={})=>({
  id:String(id),url:`https://${options.host??'social.example'}/@${options.pathUser??options.author??'alice'}/${options.pathStatusId??id}`,
  visibility:options.visibility??'public',in_reply_to_id:parent===null?null:String(parent),
  created_at:'2026-01-02T03:04:05.000Z',content:`<p>Fixture ${id}</p>`,spoiler_text:'',
  sensitive:false,replies_count:0,account:{acct:options.author??'alice'},
});
const account={id:'55',acct:'alice',username:'alice',display_name:'Alice',url:'https://social.example/@alice'};
const accountRow=(id,{visibility='public',accountId='55',reblog=null,spoiler_text=''}={})=>({
  ...status(id,null,{visibility}),account:{id:String(accountId),acct:'alice'},reblog,spoiler_text,
});
const relationshipAccount=(id,acct,url)=>({id,acct,url});

test('Mastodon relationships return scoped IDs and feed selectors accepted by the account feed',async()=>{
  const calls=[];
  const result=await readMastodonAccountRelationships({
    profile_url:'https://social.example/@alice/',relationship:'following',limit:2,
  },async(request,options)=>{
    calls.push(request);
    if(request.pathname==='/api/v1/accounts/lookup')return {...account,hide_collections:false};
    assert.equal(options.withLink,true);
    assert.equal(request.origin,'https://social.example');
    assert.equal(request.pathname,'/api/v1/accounts/55/following');
    assert.deepEqual(Object.fromEntries(request.searchParams),{limit:'2'});
    return {data:[
      relationshipAccount('76','bob@remote.example','https://remote.example/@bob'),
      relationshipAccount('77','carol@elsewhere.example','https://elsewhere.example/@other'),
    ],link:'<https://social.example/api/v1/accounts/55/following?limit=2&max_id=74>; rel="next"'};
  });
  assert.equal(calls.length,2);
  assert.equal(result.status,'partial');
  assert.equal(result.relationship_visibility,'visible');
  assert.equal(result.federated_coverage,'home_instance_known_accounts_only');
  assert.deepEqual(result.home_account_id,{instance_url:'https://social.example',id:'55'});
  assert.equal(result.accounts_returned,1);
  assert.deepEqual(result.excluded,{invalid:0,unusable_profile:1,duplicates:0});
  assert.deepEqual(result.accounts[0],{
    acct:'bob@remote.example',
    account_id:{instance_url:'https://social.example',id:'76'},
    profile_url:'https://remote.example/@bob',
    feed_selector:{profile_url:'https://remote.example/@bob'},
  });
  assert.equal(result.pagination_status,'available');
  assert.equal(result.next_cursor,'74');

  const next=await readMastodonAccountRelationships({
    profile_url:'https://social.example/@alice/',relationship:'following',limit:2,cursor:result.next_cursor,
  },async(request,options)=>{
    if(request.pathname==='/api/v1/accounts/lookup')return {...account,hide_collections:false};
    assert.equal(options.withLink,true);
    assert.equal(request.pathname,'/api/v1/accounts/55/following');
    assert.deepEqual(Object.fromEntries(request.searchParams),{limit:'2',max_id:'74'});
    return {data:[],link:null};
  });
  assert.equal(next.status,'empty');
  assert.equal(next.pagination_status,'complete');
  assert.equal('next_cursor' in next,false);

  const post=status(701,null,{host:'remote.example',author:'bob'});
  post.account.id='88';
  const feed=await readMastodonAccountFeed(result.accounts[0].feed_selector,async request=>{
    if(request.pathname==='/api/v1/accounts/lookup'){
      assert.equal(request.origin,'https://remote.example');
      assert.equal(request.searchParams.get('acct'),'bob');
      return {id:'88',acct:'bob',url:'https://remote.example/@bob'};
    }
    assert.equal(request.pathname,'/api/v1/accounts/88/statuses');
    return [post];
  });
  assert.equal(feed.status,'ok');
  assert.equal(feed.posts[0].source_url,'https://remote.example/@bob/701');
});

test('keeps split-domain remote relationship evidence without claiming a verified feed selector',async()=>{
 let calls=0;
 const result=await readMastodonAccountRelationships({
  profile_url:'https://social.example/@alice',relationship:'following',limit:2,
 },async url=>{
  calls++;
  if(url.pathname==='/api/v1/accounts/lookup')return account;
  return {data:[relationshipAccount('76','bob@remote.example','https://social.remote.example/@bob')],link:null};
 });
 assert.equal(calls,2);
 assert.deepEqual(result.accounts,[{
  acct:'bob@remote.example',account_id:{instance_url:'https://social.example',id:'76'},
  profile_url:'https://social.remote.example/@bob',profile_identity:'unverified_split_domain',feed_selector:null,
 }]);
});

test('Mastodon relationship visibility distinguishes hidden, denied and an unknown empty list',async()=>{
  const read=(accountValue,pageValue)=>readMastodonAccountRelationships({
    profile_url:'https://social.example/@alice',relationship:'followers',
  },async request=>{
    if(request.pathname==='/api/v1/accounts/lookup')return accountValue;
    if(pageValue instanceof Error)throw pageValue;
    return pageValue;
  });
  const hidden=await read({...account,hide_collections:true},[]);
  assert.equal(hidden.status,'hidden');
  assert.equal(hidden.relationship_visibility,'hidden');
  assert.equal(hidden.pagination_status,'not_requested');
  const denied=await read({...account,hide_collections:null},
    new ReaderError('upstream_denied','fixture',403));
  assert.equal(denied.status,'denied');
  assert.equal(denied.relationship_visibility,'denied');
  assert.equal(denied.denial.upstream_status,403);
  const unknown=await read({...account,hide_collections:null},{data:[],link:null});
  assert.equal(unknown.status,'empty_visibility_unknown');
  assert.equal(unknown.relationship_visibility,'unknown');
  const visible=await read({...account,hide_collections:false},{data:[],link:null});
  assert.equal(visible.status,'empty');
  assert.equal(visible.relationship_visibility,'visible');
});

test('Mastodon suspended accounts deny relationship access before requesting a page',async()=>{
  for(const hideCollections of [false,true]){
    const calls=[];
    const result=await readMastodonAccountRelationships({
      profile_url:'https://social.example/@alice',relationship:'followers',
    },async request=>{
      calls.push(request.pathname);
      if(request.pathname==='/api/v1/accounts/lookup')
        return {...account,suspended:true,hide_collections:hideCollections};
      return {data:[],link:null};
    });
    assert.equal(result.status,'denied');
    assert.equal(result.relationship_visibility,'denied');
    assert.deepEqual(result.denial,{kind:'upstream_denied',reason:'suspended'});
    assert.equal(result.pagination_status,'not_requested');
    assert.deepEqual(calls,['/api/v1/accounts/lookup']);
  }
});

test('Mastodon relationship pagination accepts only an exact same-origin Link continuation',async()=>{
  const path='/api/v1/accounts/55/followers';
  const targets=[
    'https://elsewhere.example'+path+'?limit=2&max_id=97',
    'https://social.example/api/v1/accounts/56/followers?limit=2&max_id=97',
    'https://social.example/api/v1/accounts/55/following?limit=2&max_id=97',
    'https://social.example'+path+'?limit=3&max_id=97',
    'https://social.example'+path+'?limit=2&max_id=97&extra=1',
    'https://social.example'+path+'?limit=2&max_id=97&max_id=96',
    'https://social.example'+path+'?limit=2&max_id=98',
    'https://social.example:8443'+path+'?limit=2&max_id=97',
  ];
  for(const target of targets){
    const result=await readMastodonAccountRelationships({
      profile_url:'https://social.example/@alice',relationship:'followers',limit:2,cursor:'98',
    },async request=>{
      if(request.pathname==='/api/v1/accounts/lookup')return {...account,hide_collections:false};
      return {data:[relationshipAccount('97','bob','https://social.example/@bob')],
        link:'<'+target+'>; rel="next"'};
    });
    assert.equal(result.pagination_status,'invalid',target);
    assert.equal(result.status,'partial',target);
    assert.equal('next_cursor' in result,false,target);
  }
});

test('Mastodon relationship inputs reject unsafe selectors, relations and cursors before requests',async()=>{
  let calls=0;
  for(const args of [
    {profile_url:'https://social.example/@alice?tab=posts',relationship:'followers'},
    {profile_url:'https://127.0.0.1/@alice',relationship:'followers'},
    {profile_url:'https://social.example/@alice',relationship:'blocks'},
    {instance_url:'https://social.example',acct:'alice',relationship:'followers',cursor:'https://elsewhere.example'},
    {instance_url:'https://social.example/path',acct:'alice',relationship:'following'},
    {instance_url:'https://social.example',acct:'../alice',relationship:'followers'},
  ]){
    await assert.rejects(readMastodonAccountRelationships(args,async()=>{calls++;assert.fail('Unexpected request');}));
  }
  assert.equal(calls,0);
});

test('Mastodon account feed resolves one exact profile and returns only attributed public posts',async()=>{
  const calls=[];
  const result=await readMastodonAccountFeed({profile_url:'https://social.example/@alice/',limit:5},async(request,{signal})=>{
    calls.push(request);
    assert.ok(signal instanceof AbortSignal);
    assert.equal(request.origin,'https://social.example');
    if(request.pathname==='/api/v1/accounts/lookup'){
      assert.deepEqual(Object.fromEntries(request.searchParams),{acct:'alice'});
      return account;
    }
    assert.equal(request.pathname,'/api/v1/accounts/55/statuses');
    assert.deepEqual(Object.fromEntries(request.searchParams),{limit:'5',exclude_reblogs:'true'});
    return [
      accountRow(201,{spoiler_text:'CW: fixture warning'}),
      accountRow(202),
      accountRow(203,{visibility:'unlisted'}),
      accountRow(204,{reblog:{id:'900'}}),
      accountRow(205,{accountId:'77'}),
    ];
  });
  assert.equal(calls.length,2);
  assert.equal(result.status,'partial');
  assert.equal(result.coverage,'one_public_account_timeline_page');
  assert.deepEqual(result.account,{acct:'alice',profile_url:'https://social.example/@alice'});
  assert.equal(result.candidates_received,5);
  assert.equal(result.posts_returned,2);
  assert.equal(result.limit_reached,true);
  assert.equal(result.omitted_count,3);
  assert.deepEqual(result.excluded,{non_public:1,reblogs:1,replies:0,invalid:1,duplicates:0});
  assert.equal(result.posts[0].source_id.status_id,'201');
  assert.equal(result.posts[0].author,'alice');
  assert.equal(result.posts[0].source_url,'https://social.example/@alice/201');
  assert.equal(result.posts[0].published_at,'2026-01-02T03:04:05.000Z');
  assert.equal(result.posts[0].content_warning,'CW: fixture warning');
  assert.equal(result.posts[0].visibility,'public');
  assert.equal(result.exclude_replies,false);
  assert.equal(result.pagination_status,'unknown');
});

test('Mastodon account feed uses only a validated local max_id from Link rel next',async()=>{
  const calls=[];
  const reply=accountRow(201);reply.in_reply_to_id='100';
  const result=await readMastodonAccountFeed({profile_url:'https://social.example/@alice/',limit:2},async(request,options)=>{
    calls.push({request,options});
    if(request.pathname==='/api/v1/accounts/lookup')return account;
    assert.equal(options.withLink,true);
    return {data:[reply,accountRow(202)],link:
      '<https://social.example/api/v1/accounts/55/statuses?limit=2&max_id=198&exclude_reblogs=true>; rel="next", '+
      '<https://social.example/api/v1/accounts/55/statuses?limit=2&since_id=201>; rel="prev"'};
  });
  assert.equal(calls.length,2);
  assert.equal(result.pagination_status,'available');
  assert.equal(result.next_cursor,'198');
  assert.equal(result.posts[0].parent_id.instance_url,'https://social.example');
  assert.equal(result.posts[0].parent_id.status_id,'100');
  assert.equal(JSON.stringify(result).includes('/api/v1/accounts/55/statuses?'),false);

  const next=await readMastodonAccountFeed({profile_url:'https://social.example/@alice/',limit:2,cursor:result.next_cursor},async(request,options)=>{
    if(request.pathname==='/api/v1/accounts/lookup')return account;
    assert.equal(options.withLink,true);
    assert.equal(request.origin,'https://social.example');
    assert.equal(request.pathname,'/api/v1/accounts/55/statuses');
    assert.deepEqual(Object.fromEntries(request.searchParams),{
      limit:'2',exclude_reblogs:'true',max_id:'198',
    });
    return {data:[accountRow(197)],link:null};
  });
  assert.equal(next.pagination_status,'complete');
  assert.equal('next_cursor' in next,false);
  assert.equal(next.posts[0].source_id.status_id,'197');
});

test('Mastodon account feed never follows an untrusted next URL',async()=>{
  const path='/api/v1/accounts/55/statuses';
  const targets=[
    'https://elsewhere.example'+path+'?max_id=98',
    'https://social.example/api/v1/accounts/56/statuses?max_id=98',
    'https://social.example'+path,
    'https://social.example'+path+'?max_id=0',
    'https://social.example'+path+'?max_id=98&max_id=97',
    'https://social.example'+path+'?max_id=98',
    'https://social.example:8443'+path+'?max_id=97',
  ];
  for(const target of targets){
    const calls=[];
    const result=await readMastodonAccountFeed({profile_url:'https://social.example/@alice/',cursor:'98'},async request=>{
      calls.push(request.href);
      if(request.pathname==='/api/v1/accounts/lookup')return account;
      return {data:[accountRow(97)],link:`<${target}>; rel="next"`};
    });
    assert.equal(result.pagination_status,'invalid',target);
    assert.equal('next_cursor' in result,false,target);
    assert.equal(calls.length,2,target);
    assert.ok(calls.every(value=>value.startsWith('https://social.example/')),target);
  }
});

test('Mastodon account feed validates cursors and makes reply exclusion explicit',async()=>{
  let calls=0;
  for(const cursor of ['https://social.example/api/v1/accounts/55/statuses?max_id=98','0','01','abc']){
    await assert.rejects(readMastodonAccountFeed({profile_url:'https://social.example/@alice/',cursor},async()=>{
      calls++;assert.fail('Unexpected provider call');
    }),{kind:'invalid_input'});
  }
  const reply=accountRow(202);reply.in_reply_to_id='100';
  reply.in_reply_to_account_id='77';
  const selfReply=accountRow(204);selfReply.in_reply_to_id='100';selfReply.in_reply_to_account_id='55';
  const result=await readMastodonAccountFeed({profile_url:'https://social.example/@alice/',exclude_replies:true},async(request,options)=>{
    calls++;
    if(request.pathname==='/api/v1/accounts/lookup')return account;
    assert.equal(options.withLink,true);
    assert.equal(request.searchParams.get('exclude_replies'),'true');
    return {data:[reply,selfReply,accountRow(203)],link:null};
  });
  assert.equal(calls,2);
  assert.equal(result.exclude_replies,true);
  assert.equal(result.status,'partial');
  assert.equal(result.omitted_count,1);
  assert.equal(result.excluded.replies,1);
  assert.deepEqual(result.posts.map(post=>post.source_id.status_id),['204','203']);
  assert.equal(result.posts[0].parent_id.status_id,'100');
});

test('Mastodon account feed distinguishes an empty page from unknown or complete pagination',async()=>{
  const read=async(page)=>readMastodonAccountFeed({profile_url:'https://social.example/@alice/'},async request=>{
    if(request.pathname==='/api/v1/accounts/lookup')return account;
    return page;
  });
  const unknown=await read([]);
  assert.equal(unknown.status,'empty');
  assert.equal(unknown.pagination_status,'unknown');
  const complete=await read({data:[],link:null});
  assert.equal(complete.status,'empty');
  assert.equal(complete.pagination_status,'complete');
});

test('Mastodon account feed resolves an exact acct on the explicit instance',async()=>{
  const calls=[];
  const result=await readMastodonAccountFeed({instance_url:'https://social.example',acct:'@alice@social.example',limit:1},async request=>{
    calls.push(request);
    if(request.pathname==='/api/v1/accounts/lookup'){
      assert.equal(request.searchParams.get('acct'),'alice@social.example');
      return account;
    }
    return [];
  });
  assert.equal(calls.length,2);
  assert.equal(result.status,'empty');
  assert.equal(result.source_url,'https://social.example/@alice');
  assert.deepEqual(result.posts,[]);
});

test('an unqualified account name is local to the selected instance',async()=>{
  const result=await readMastodonAccountFeed({instance_url:'https://social.example',acct:'alice'},async url=>{
    if(url.pathname==='/api/v1/accounts/lookup')return account;
    assert.equal(url.pathname,'/api/v1/accounts/55/statuses');
    return [accountRow(306)];
  });
  assert.equal(result.account.profile_url,'https://social.example/@alice');
  assert.equal(result.posts[0].author,'alice');
  await assert.rejects(readMastodonAccountFeed({instance_url:'https://social.example',acct:'alice'},async url=>{
    assert.equal(url.pathname,'/api/v1/accounts/lookup');
    return {...account,url:'https://remote.example/@alice'};
  }),{kind:'identity_mismatch'});
});

test('uses exact lookup for a short profile name on a distinct public web domain',async()=>{
  for(const args of [{profile_url:'https://social.example/@ab'},
    {instance_url:'https://social.example',acct:'ab@example.org'}]){
    const result=await readMastodonAccountFeed(args,async url=>{
      if(url.pathname!=='/api/v1/accounts/lookup')return [];
      assert.equal(url.searchParams.get('acct'),args.acct??'ab');
      return {id:'55',acct:'Ab',url:'https://social.example/@Ab'};
    });
    assert.equal(result.status,'empty');
    assert.equal(result.account.profile_url,'https://social.example/@Ab');
  }
});

test('normalizes an internationalized handle resolving on its home instance',async()=>{
  for(const acct of ['alice@bücher.example','alice@xn--bcher-kva.example']){
    const result=await readMastodonAccountFeed({instance_url:'https://social.example',acct},async url=>{
      if(url.pathname!=='/api/v1/accounts/lookup')return [];
      assert.equal(url.searchParams.get('acct'),'alice@xn--bcher-kva.example');
      return {id:'55',acct:'alice',url:'https://social.example/@alice/'};
    });
    assert.equal(result.account.acct,'alice');
    assert.equal(result.source_url,'https://social.example/@alice/');
  }
});

test('returns unsupported coverage for an account mirrored from another instance',async()=>{
  await assert.rejects(readMastodonAccountFeed({instance_url:'https://social.example',acct:'alice@remote.example'},async url=>{
    assert.equal(url.origin,'https://social.example');
    if(url.pathname==='/api/v1/accounts/lookup')return {id:'55',acct:'alice@remote.example',
      url:'https://profiles.example/people/alice-photography'};
    assert.fail('A remote mirrored timeline should not be requested');
  }),{kind:'unsupported_record'});
});

test('Mastodon account feed refuses approximate identities and unsafe inputs',async()=>{
  let calls=0;
  await assert.rejects(readMastodonAccountFeed({profile_url:'https://social.example/@alice'},async()=>{
    calls++;
    return {...account,url:'https://social.example/@alice-copy'};
  }),{kind:'identity_mismatch'});
  for(const [args,kind] of [
    [{profile_url:'https://social.example/@alice?tab=posts'},'invalid_input'],
    [{profile_url:'https://127.0.0.1/@alice'},'unsafe_url'],
    [{profile_url:'https://social.example/@alice',instance_url:'https://social.example',acct:'alice'},'invalid_input'],
    [{instance_url:'https://social.example/path',acct:'alice'},'invalid_input'],
    [{instance_url:'https://social.example',acct:'../alice'},'invalid_input'],
    [{profile_url:'https://social.example/@alice',limit:11},'invalid_input'],
  ])await assert.rejects(readMastodonAccountFeed(args,async()=>{calls++;assert.fail('Unexpected provider call');}),{kind});
  assert.equal(calls,1);
});

test('Mastodon reads a canonical public status and only linked public descendants',async()=>{
  const calls=[];
  const root=status(100,null);root.replies_count=4;
  const result=await readMastodonStatus({url,limit:2},async(request,{signal})=>{
    calls.push(request.href);
    assert.ok(signal instanceof AbortSignal);
    assert.equal(request.origin,'https://social.example');
    if(request.pathname.endsWith('/context'))return {ancestors:[],descendants:[
      status(101,100),status(102,101,{host:'remote.example',pathUser:'bob',pathStatusId:202,author:'bob@remote.example'}),
      status(103,100,{visibility:'unlisted'}),status(104,999),
    ]};
    return root;
  });
  assert.deepEqual(calls,[
    'https://social.example/api/v1/statuses/100',
    'https://social.example/api/v1/statuses/100/context',
  ]);
  assert.equal(result.status,'partial');
  assert.equal(result.item.source_id.instance_url,'https://social.example');
  assert.equal(result.item.source_id.status_id,'100');
  assert.equal(result.item.source_url,url);
  assert.equal(result.item.original_text,'Fixture 100');
  assert.deepEqual(result.replies.map(row=>[
    row.source_id.status_id,row.parent_id.status_id,row.depth,row.visibility,row.source_url,
    row.source_url_status_id_matches,
  ]),[
    ['101','100',1,'public','https://social.example/@alice/101',true],
    ['102','101',2,'public','https://remote.example/@bob/202',false],
  ]);
  assert.deepEqual(result.excluded,{non_public:1,invalid:0,unlinked:1});
  assert.equal(result.omitted_count,2);
  assert.equal(result.replies.some(row=>row.source_id.status_id==='103'),false);
});

test('Mastodon accepts only canonical safe permalinks and bounded limits before network access',async()=>{
  let calls=0;
  const noFetch=async()=>{calls++;assert.fail('Unexpected provider call');};
  for(const bad of [
    ['https://social.example/@alice/100?access_token=fixture','unsafe_url'],
    ['https://social.example/@alice/100?tracking=1','invalid_input'],
    ['https://social.example/@alice/not-an-id','invalid_input'],
    ['https://social.example:8443/@alice/100','unsafe_url'],
    ['https://127.0.0.1/@alice/100','unsafe_url'],
  ])await assert.rejects(readMastodonStatus({url:bad[0]},noFetch),{kind:bad[1]});
  await assert.rejects(readMastodonStatus({url,limit:21},noFetch),{kind:'invalid_input'});
  assert.equal(calls,0);
});

test('Mastodon limit zero reads only the public status and skips context',async()=>{
  const calls=[];
  const result=await readMastodonStatus({url,limit:0},async request=>{
    calls.push(request.pathname);
    return status(100);
  });
  assert.deepEqual(calls,['/api/v1/statuses/100']);
  assert.equal(result.status,'ok');
  assert.equal(result.coverage,'one_public_status');
  assert.equal(result.replies_status,'not_requested');
  assert.deepEqual(result.replies,[]);
});

test('Mastodon denies non-public roots and mismatched identities without reading context',async()=>{
  let calls=0;
  await assert.rejects(readMastodonStatus({url},async()=>{
    calls++;return status(100,null,{visibility:'unlisted'});
  }),{kind:'upstream_denied'});
  assert.equal(calls,1);
  await assert.rejects(readMastodonStatus({url},async()=>status(101)),{kind:'identity_mismatch'});
  await assert.rejects(readMastodonStatus({url},async()=>({id:'100',visibility:'public'})),
    {kind:'invalid_upstream_response'});
});

test('Mastodon reports malformed context as partial and enforces the output page limit',async()=>{
  const malformed=await readMastodonStatus({url},async request=>
    request.pathname.endsWith('/context')?{descendants:[]} : status(100));
  assert.deepEqual(malformed.replies_error,{kind:'invalid_upstream_response',
    message:'Mastodon returned an unusable context response.'});

  const limited=await readMastodonStatus({url,limit:3},async request=>
    request.pathname.endsWith('/context')?{
      ancestors:[],descendants:Array.from({length:5},(_,index)=>status(200+index,100)),
    }:status(100));
  assert.equal(limited.replies.length,3);
  assert.equal(limited.descendants_eligible,5);
  assert.equal(limited.omitted_count,2);
  assert.equal(limited.truncated,true);
  assert.equal(limited.status,'partial');
});

test('Mastodon returns root data with sanitized structured context failures',async()=>{
  const result=await readMastodonStatus({url},async request=>{
    if(request.pathname.endsWith('/context'))throw new ReaderError('rate_limited','secret fixture text',429);
    return status(100);
  });
  assert.equal(result.status,'partial');
  assert.equal(result.replies_status,'error');
  assert.deepEqual(result.replies_error,{kind:'rate_limited',
    message:'Mastodon rate limited this request.',upstream_status:429});
  assert.equal(JSON.stringify(result).includes('secret fixture text'),false);
  assert.deepEqual(result.replies,[]);
});


test('reads a local Mastodon hashtag page with only verified public posts from that instance',async()=>{
  const instance_url=new URL(url).origin;
  const observed=await readMastodonTag({instance_url,hashtag:'LiNuX',limit:4},async target=>{
    assert.equal(target.origin,instance_url);
    assert.equal(target.pathname,'/api/v1/timelines/tag/linux');
    assert.deepEqual(Object.fromEntries(target.searchParams),{local:'true',limit:'4'});
    return [
      {...status(201),tags:[{name:'linux'}]},
      {...status(202,null,{visibility:'unlisted'}),tags:[{name:'linux'}]},
      {...status(203),tags:[{name:'other'}]},
      {...status(204,null,{host:'remote.example.org'}),tags:[{name:'linux'}]},
    ];
  });
  assert.equal(observed.status,'partial');
  assert.equal(observed.limit_reached,true);
  assert.equal(observed.omitted_count,3);
  assert.equal(observed.posts[0].source_id.status_id,'201');
  assert.equal(observed.posts.length,1);
  assert.equal(observed.source_url,instance_url+'/tags/linux');
});

test('distinguishes genuine empty Mastodon tag pages from denied access and unsafe inputs',async()=>{
  const args={instance_url:new URL(url).origin,hashtag:'linux'};
  assert.equal((await readMastodonTag(args,async()=>[])).status,'empty');
  await assert.rejects(readMastodonTag({...args,instance_url:'https://127.0.0.1'},async()=>assert.fail('Unexpected request')),
    {kind:'unsafe_url'});
  for(const hashtag of ['../linux','2026_','_2026','2026']){
    await assert.rejects(readMastodonTag({...args,hashtag},async()=>assert.fail('Unexpected request')),
      {kind:'invalid_input'});
  }
  const numeric=await readMastodonTag({...args,hashtag:'20_26'},async()=>[]);
  assert.equal(numeric.status,'empty');
  await assert.rejects(readMastodonTag(args,async()=>{throw new ReaderError('upstream_denied','fixture',403);}),
    {kind:'upstream_denied',upstreamStatus:403});
});


test('uses the instance canonical tag for accents and supports Mastodon tag separators',async()=>{
  const instance_url=new URL(url).origin;
  for(const [supplied,canonical] of [['café','cafe'],['アイス・コーヒー','アイス・コーヒー'],['〇','〇'],['2025・2026','2025・2026']]){
    let requests=0;
    const result=await readMastodonTag({instance_url,hashtag:supplied,limit:1},async target=>{
      requests++;
      if(requests===1){
        assert.equal(target.pathname,'/api/v1/tags/'+encodeURIComponent(supplied));
        return {name:canonical,url:instance_url+'/tags/'+encodeURIComponent(canonical)};
      }
      assert.equal(target.pathname,'/api/v1/timelines/tag/'+encodeURIComponent(canonical));
      return [{...status(301),tags:[{name:canonical}]}];
    });
    assert.equal(requests,2);
    assert.equal(result.status,'ok');
    assert.equal(result.hashtag,canonical);
  }
});

test('preserves a plain-text Mastodon content warning',async()=>{
  const result=await readMastodonStatus({url,limit:0},async()=>({...status(100),spoiler_text:'HTML: <img>'}));
  assert.equal(result.item.content_warning,'HTML: <img>');
});
