import { createHash } from 'node:crypto';
import { getXPublicAccountData, getXRecentSearchPage, ReaderError } from './network.mjs';

const recentSearchEndpoint = 'https://api.x.com/2/tweets/search/recent';
const pageSize = 10;
const postId = /^[1-9][0-9]{0,18}$/;
const invalidResponse = () => new ReaderError('invalid_upstream_response','X returned an unexpected recent-search page.');

export async function searchXRecentPostLinks({query},{
  token=process.env.RESEARCH_HUB_OSS_X_APP_BEARER_TOKEN,
  getPage=getXRecentSearchPage,
}={}) {
  if(typeof query!=='string'||!query.trim()||query.trim().length>200||/[\u0000-\u001f\u007f]/.test(query.trim())){
    throw new ReaderError('invalid_input','Supply a recent X search query of 1 to 200 characters.');
  }
  if(!token) throw new ReaderError('not_configured','X link search requires RESEARCH_HUB_OSS_X_APP_BEARER_TOKEN.');
  if(!/^[\x21-\x7e]{1,2048}$/.test(token)){
    throw new ReaderError('invalid_configuration','The X app bearer token configuration is invalid.');
  }

  const endpoint=new URL(recentSearchEndpoint);
  endpoint.search=new URLSearchParams({query:query.trim(),max_results:String(pageSize),'tweet.fields':'withheld'}).toString();
  const page=await getPage(endpoint,token);

  if(page?.errors!==undefined&&!Array.isArray(page.errors))throw invalidResponse();
  const hasErrors=Boolean(page?.errors?.length);
  const count=page?.meta?.result_count??(hasErrors?0:undefined);
  const rows=page?.data??[];
  if(!Number.isInteger(count)||count<0||count>pageSize||!Array.isArray(rows)||rows.length!==count)throw invalidResponse();

  const seen=new Set();
  const posts=[];
  for(const row of rows){
    if(typeof row?.id!=='string'||!postId.test(row.id)||seen.has(row.id))throw invalidResponse();
    seen.add(row.id);
    if(row.withheld!==undefined)continue;
    posts.push({id:row.id,source_url:'https://x.com/i/web/status/'+row.id});
  }
  if(hasErrors&&!posts.length)throw new ReaderError('upstream_error','X reported errors for the recent-search request.');
  return {
    source:'X API v2',coverage:'one_recent_page',status:hasErrors?'partial':posts.length?'ok':'empty',
    returned:posts.length,posts,retrieved_at:new Date().toISOString(),
  };
}

export const xAccountCursor=/^[a-f0-9]{64}\.[A-Za-z0-9_=-]{1,1024}$/;
const xPageToken=/^[A-Za-z0-9_=-]{1,1024}$/;
const xViews={
  following:{path:'following',relationship:'follows'},
  followers:{path:'followers',relationship:'followed_by'},
  posts:{path:'tweets',relationship:'authored'},
};
const badAccountPage=()=>new ReaderError('invalid_upstream_response','X returned an unexpected public account page.');

export async function readXPublicAccountPage({account_id,view,limit=5,cursor},{
  enabled=process.env.RESEARCH_HUB_OSS_X_SOCIAL_READS_ENABLED==='1',
  token=process.env.RESEARCH_HUB_OSS_X_APP_BEARER_TOKEN,
  getPage=getXPublicAccountData,
}={}){
  if(typeof account_id!=='string'||!postId.test(account_id)||!Object.hasOwn(xViews,view)||
      !Number.isInteger(limit)||limit<5||limit>20){
    throw new ReaderError('invalid_input','Supply an exact X account ID and a page limit from 5 to 20.');
  }
  const key=createHash('sha256').update(JSON.stringify([account_id,view,limit])).digest('hex');
  if(cursor!==undefined&&(typeof cursor!=='string'||!xAccountCursor.test(cursor)||!cursor.startsWith(key+'.'))){
    throw new ReaderError('invalid_cursor','Use the prior cursor with the same X account ID, view and limit.');
  }
  if(!enabled||!token){
    throw new ReaderError('not_configured','X social reads require explicit server opt-in and an approved X app bearer token.');
  }
  const signal=AbortSignal.timeout(15_000);
  const endpoint=new URL('/2/users/'+account_id,'https://api.x.com');
  endpoint.searchParams.set('user.fields','protected,withheld');
  const subjectPage=await getPage(endpoint,token,signal);
  const account=subjectPage?.data;
  if(!account&&Array.isArray(subjectPage?.errors)&&subjectPage.errors.some(problem=>
      ['https://api.x.com/2/problems/resource-not-found','https://api.twitter.com/2/problems/resource-not-found'].includes(problem?.type)&&
      (problem.resource_id===undefined||problem.resource_id===account_id))){
    throw new ReaderError('not_found','X did not find this account.');
  }
  if(typeof account?.id!=='string'||!postId.test(account.id))throw badAccountPage();
  if(account.id!==account_id)throw new ReaderError('identity_mismatch','X returned a different subject account.');
  if(account.protected===true||account.withheld!==undefined){
    throw new ReaderError('upstream_denied','X did not expose this account as public.');
  }
  if(account.protected!==false)throw badAccountPage();

  const {path,relationship}=xViews[view];
  const postPage=view==='posts';
  const url=new URL(endpoint.origin+endpoint.pathname+'/'+path);
  const upstreamCursor=cursor?.slice(key.length+1);
  url.searchParams.set('max_results',String(limit));
  if(upstreamCursor)url.searchParams.set('pagination_token',upstreamCursor);
  if(postPage){
    url.searchParams.set('exclude','replies,retweets');
    url.searchParams.set('tweet.fields','id,author_id,created_at,withheld');
  }else{
    url.searchParams.set('user.fields','id,protected,withheld');
  }
  const data=await getPage(url,token,signal);
  if(data?.errors!==undefined&&!Array.isArray(data.errors))throw badAccountPage();
  const errors=data?.errors?.length??0;
  if(errors&&!data?.meta)throw new ReaderError('upstream_error','X reported this account page unavailable.');
  const count=data?.meta?.result_count;
  const rows=data?.data??[];
  const next=data?.meta?.next_token;
  if(!Number.isInteger(count)||count<0||count>limit||!Array.isArray(rows)||rows.length!==count||
      (next!==undefined&&(typeof next!=='string'||!xPageToken.test(next)||next===upstreamCursor)))throw badAccountPage();
  const skipped={unavailable:0,invalid:0,duplicate:0};
  const items=[],seen=new Set();
  for(const row of rows){
    if(typeof row?.id!=='string'||!postId.test(row.id)||
       (postPage?row.author_id!==account_id:typeof row.protected!=='boolean')){
      skipped.invalid++;
      continue;
    }
    if(row.protected===true||row.withheld!==undefined){skipped.unavailable++;continue;}
    if(seen.has(row.id)){skipped.duplicate++;continue;}
    seen.add(row.id);
    if(postPage){
      const publishedAt=typeof row.created_at==='string'&&Number.isFinite(Date.parse(row.created_at))?row.created_at:null;
      items.push({post_id:row.id,author_id:account_id,source_url:'https://x.com/i/web/status/'+row.id,published_at:publishedAt});
    }else items.push({account_id:row.id,source_url:'https://x.com/i/user/'+row.id});
  }
  if(errors&&!items.length)throw new ReaderError('upstream_error','X reported errors for the account page.');
  const status=errors||Object.values(skipped).some(Boolean)?'partial':items.length?'ok':'empty';
  return {provider:'X API v2',account_id,source_url:'https://x.com/i/user/'+account_id,relationship_type:relationship,
    status,items,skipped,coverage:'one_public_account_page',retrieved_at:new Date().toISOString(),
    next_cursor:next===undefined?null:key+'.'+next};
}
