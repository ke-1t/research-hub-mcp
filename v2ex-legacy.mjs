import { getJson, pace, ReaderError } from './network.mjs';

const origin = 'https://www.v2ex.com';
const idPattern = /^[1-9]\d{0,14}$/;
const schedule = pace(30_100);
const malformed = () => new ReaderError('invalid_upstream_response','V2EX returned unexpected topic or reply data.');
const text = (value,max) => typeof value==='string' ? value.slice(0,max).toWellFormed() : null;
const itemUrl = id => origin+'/t/'+id;

function timestamp(value) {
  const milliseconds = value*1000;
  return typeof value==='number' && Number.isSafeInteger(milliseconds) && milliseconds>=0 && milliseconds<=8.64e15
    ? new Date(milliseconds).toISOString() : null;
}

function rowId(row) {
  const id = String(row?.id);
  if (!idPattern.test(id)) throw malformed();
  return id;
}

function topicRecord(row) {
  const id = rowId(row);
  if (typeof row?.title!=='string' || !row.title.trim() || typeof row.content!=='string') throw malformed();
  return {
    source_id:id,source_url:itemUrl(id),title:text(row.title,300),original_text:text(row.content,3000),
    author:text(row.member?.username,128),published_at:timestamp(row.created),
    reply_count:Number.isSafeInteger(row.replies) && row.replies>=0 ? row.replies : null,
    text_truncated:row.content.length>3000,
  };
}

function topicId(value) {
  if (idPattern.test(value)) return value;
  let url;
  try { url = new URL(value); } catch {}
  const id = url && ['https://www.v2ex.com','https://v2ex.com'].includes(url.origin) && !url.username && !url.password
    ? /^\/t\/([1-9]\d{0,14})\/?$/.exec(url.pathname)?.[1] : undefined;
  if (!id) throw new ReaderError('invalid_input','Supply a V2EX topic ID or HTTPS topic URL.');
  return id;
}

function observation(source_url) {
  return {platform:'v2ex',provider:'V2EX legacy public API',source_url,retrieved_at:new Date().toISOString()};
}

async function rows(path,params,fetch,signal) {
  const url = new URL('/api/'+path+'.json',origin);
  if (params) url.search = new URLSearchParams(params);
  const operation = () => fetch(url,{signal});
  const result = await (fetch===getJson ? schedule(signal,operation) : operation());
  if (!Array.isArray(result)) throw malformed();
  return result;
}

export async function listV2exTopics({feed='hot',limit=5}, fetch=getJson) {
  const endpoint = feed==='latest' ? 'latest' : 'hot';
  const topics = await rows('topics/'+endpoint,null,fetch,AbortSignal.timeout(40_000));
  const results = topics.slice(0,limit).map(topicRecord);
  return {...observation(origin+'/api/topics/'+endpoint+'.json'),feed,coverage:'topic_feed_sample',next_cursor:null,
    truncated:topics.length>limit,results};
}

export async function searchV2exRecentTopics({query,limit=5}, fetch=getJson) {
  const topics = await rows('topics/latest',null,fetch,AbortSignal.timeout(40_000));
  const keyword = query.toLowerCase();
  const matches = topics.flatMap(topic=>{
    const record = topicRecord(topic);
    const fields = [['title',topic.title],['body',topic.content]];
    const matched_in = fields.filter(([,value])=>value.toLowerCase().includes(keyword)).map(([field])=>field);
    return matched_in.length ? [{...record,matched_in}] : [];
  });
  return {...observation(origin+'/api/topics/latest.json'),query,limit,coverage:'latest_topic_feed_only',sort:'feed_order',
    observed_topic_count:topics.length,match_count:matches.length,truncated:matches.length>limit,
    next_cursor:null,results:matches.slice(0,limit)};
}

export async function readV2exLegacyTopic({topic,limit=5}, fetch=getJson) {
  const id = topicId(topic);
  // Allow for a previous lookup and for the spacing between topic and replies.
  const signal = AbortSignal.timeout(75_000);
  const topics = await rows('topics/show',{id},fetch,signal);
  if (!topics.length) throw new ReaderError('not_found','V2EX did not return this topic.');
  if (topics.length!==1 || rowId(topics[0])!==id) throw malformed();
  const item = topicRecord(topics[0]);
  const base = {...observation(item.source_url),limit,item,sort:'source_order',next_cursor:null,coverage:'flat_reply_sample'};
  if (!item.reply_count) return {...base,comments:[],truncated:item.reply_count===null};
  try {
    const replies = await rows('replies/show',{topic_id:id},fetch,signal);
    const comments = replies.slice(0,limit).map(reply=>{
      const replyId = rowId(reply);
      if (typeof reply.content!=='string' || (reply.topic_id!==undefined && String(reply.topic_id)!==id)) throw malformed();
      return {source_id:replyId,source_url:item.source_url+'#r_'+replyId,parent_id:id,depth:1,
        original_text:text(reply.content,1500),text_truncated:reply.content.length>1500,
        author:text(reply.member?.username,128),published_at:timestamp(reply.created)};
    });
    const truncated = Math.max(replies.length,item.reply_count)>comments.length;
    return {...base,comments,truncated};
  } catch (error) {
    if (!(error instanceof ReaderError)) throw error;
    return {...base,comments:[],truncated:true,status:'partial',comments_error:{kind:error.kind,
      ...(error.upstreamStatus ? {upstream_status:error.upstreamStatus} : {})}};
  }
}
