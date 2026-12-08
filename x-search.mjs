import { getXRecentSearchPage, ReaderError } from './network.mjs';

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
