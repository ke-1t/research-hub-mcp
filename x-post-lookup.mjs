import {getXPostLookup, ReaderError, xPostLookupParams} from './network.mjs';

export const xPostIdPattern=/^[1-9][0-9]{0,18}$/;
const invalidResponse=()=>new ReaderError('invalid_upstream_response','X returned an unexpected post-lookup response.');

export async function lookupXPostIds(input={},{
  token=process.env.RESEARCH_HUB_OSS_X_POST_LOOKUP_BEARER_TOKEN,
  getPost=getXPostLookup,
}={}) {
  const postId=input?.post_id;
  if(typeof postId!=='string'||!xPostIdPattern.test(postId)){
    throw new ReaderError('invalid_input','Supply one exact X post ID.');
  }
  if(!token)throw new ReaderError('not_configured','X post lookup requires RESEARCH_HUB_OSS_X_POST_LOOKUP_BEARER_TOKEN.');
  if(!/^[\x21-\x7e]{1,2048}$/.test(token)){
    throw new ReaderError('invalid_configuration','The X app bearer token configuration is invalid.');
  }

  const endpoint=new URL('/2/tweets/'+postId,'https://api.x.com');
  endpoint.search=new URLSearchParams(xPostLookupParams).toString();
  const page=await getPost(endpoint,token);
  if(page?.errors!==undefined&&!Array.isArray(page.errors))throw invalidResponse();
  if(page?.errors?.length)throw new ReaderError('upstream_error','X reported errors for the post lookup.');
  const row=page?.data;
  if(!row||typeof row!=='object'||Array.isArray(row)||row.id!==postId)throw invalidResponse();
  if(row.withheld!==undefined&&row.withheld!==null){
    throw new ReaderError('upstream_denied','X did not make this post available through the API.');
  }

  let authorId=null;
  if(row.author_id!==undefined&&row.author_id!==null){
    if(typeof row.author_id!=='string'||!xPostIdPattern.test(row.author_id))throw invalidResponse();
    authorId=row.author_id;
  }

  let relatedPostIds=null;
  if(Array.isArray(row.referenced_posts)){
    if(row.referenced_posts.length>10)throw invalidResponse();
    const seen=new Set();
    relatedPostIds=[];
    for(const reference of row.referenced_posts){
      if(!reference||typeof reference!=='object'||Array.isArray(reference)||
          typeof reference.id!=='string'||
          !xPostIdPattern.test(reference.id)||reference.id===postId||seen.has(reference.id)){
        throw invalidResponse();
      }
      seen.add(reference.id);
      relatedPostIds.push(reference.id);
    }
  }else if(row.referenced_posts!==undefined&&row.referenced_posts!==null){
    throw invalidResponse();
  }

  return {
    source:'X API v2',
    coverage:'one_exact_post',
    post_id:postId,
    author_user_id:authorId,
    author_user_id_status:authorId===null?'not_returned_by_provider':'returned',
    related_post_ids:relatedPostIds??[],
    related_post_ids_status:relatedPostIds===null?'not_returned_by_provider':relatedPostIds.length?'returned':'empty',
    retrieved_at:new Date().toISOString(),
  };
}
