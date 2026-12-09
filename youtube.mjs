import { createHash } from 'node:crypto';
import { decodeHTMLStrict } from 'entities';
import { DomUtils, parseDocument } from 'htmlparser2';
import { assertYouTubeKeyTransportSafe, getJson, getYouTubeChannelData, getYouTubeSearchData, ReaderError } from './network.mjs';

const videoId = /^[A-Za-z0-9_-]{11}$/;
const youtube = 'https://www.youtube.com';
const privacyEmbed = 'https://www.youtube-nocookie.com';
const invalid = () => new ReaderError('invalid_input','Use a YouTube watch, Shorts, embed or short URL, or an 11-character video ID.');
const bad = () => new ReaderError('invalid_upstream_response','YouTube returned unexpected embed metadata.');

const badSearch = () => new ReaderError('invalid_upstream_response','YouTube search returned unexpected video metadata.');
const invalidSearchInput = () => new ReaderError('invalid_input','Supply a YouTube search phrase, a limit from 1 to 10, an order of relevance or date, and an optional page token from the same search.');
function searchText(value,max) {
  if(typeof value!=='string') return null;
  return decodeHTMLStrict(value).trim().slice(0,max).toWellFormed() || null;
}

function normalizeSearchInput(input) {
  if(!input||typeof input!=='object'||Array.isArray(input))throw invalidSearchInput();
  const query=typeof input.query==='string'?input.query.trim():'';
  const limit=input.limit??5;
  const order=input.order??'relevance';
  const page_token=input.page_token;
  if(!query||query.length>200||/[\u0000-\u001f\u007f]/.test(query)||
    !Number.isInteger(limit)||limit<1||limit>10||!['relevance','date'].includes(order)||
    (page_token!==undefined&&(typeof page_token!=='string'||page_token.length<1||page_token.length>4096||/[\u0000-\u001f\u007f]/.test(page_token)))){
    throw invalidSearchInput();
  }
  return {query,limit,order,...(page_token===undefined?{}:{page_token})};
}

export function parseVideoId(value) {
  if(videoId.test(value))return value;
  let url;
  try{url=new URL(value);}catch{throw invalid();}
  if(url.protocol!=='https:'||url.port||url.username||url.password)throw invalid();
  let id;
  if(url.hostname==='youtu.be')id=/^\/([^/]+)\/?$/.exec(url.pathname)?.[1];
  if(url.origin===privacyEmbed)id=/^\/embed\/([^/]+)\/?$/.exec(url.pathname)?.[1];
  if(['www.youtube.com','youtube.com','m.youtube.com'].includes(url.hostname)){
    if(url.pathname==='/watch'&&url.searchParams.getAll('v').length===1)id=url.searchParams.get('v');
    else id=/^\/(?:shorts|embed|live)\/([^/]+)\/?$/.exec(url.pathname)?.[1];
  }
  if(!id||!videoId.test(id))throw invalid();
  return id;
}

export async function getYouTubeVideo({video},json=getJson){
  const id=parseVideoId(video);
  const source_url=youtube+'/watch?v='+id;
  const endpoint=new URL(youtube+'/oembed');
  endpoint.search=new URLSearchParams({url:source_url,format:'json'}).toString();
  const data=await json(endpoint);
  if(data?.type!=='video'||data.provider_name!=='YouTube'||typeof data.html!=='string'||data.html.length>8192||
      typeof data.title!=='string'||!data.title.trim())throw bad();
  const embeds=DomUtils.findAll(node=>node.name==='iframe',parseDocument(data.html).children);
  let embed;
  try{embed=new URL(embeds[0]?.attribs.src);}catch{throw bad();}
  if(embeds.length!==1||embed.username||embed.password||![youtube,privacyEmbed].includes(embed.origin)||embed.pathname!=='/embed/'+id){
    throw new ReaderError('identity_mismatch','YouTube embed metadata did not match the requested video.');
  }
  return {id,source_url,source_platform:'YouTube',provider:'YouTube oEmbed',retrieved_at:new Date().toISOString(),
    title:data.title.slice(0,500).toWellFormed(),channel:typeof data.author_name==='string'?data.author_name.slice(0,253).toWellFormed():null,
    description:null,published_at:null,coverage:'embed_metadata'};
}

export async function searchYouTube(input,{apiKey=process.env.RESEARCH_HUB_OSS_YOUTUBE_API_KEY,fetchData=getYouTubeSearchData}={}){
  const {query,limit,order,page_token}=normalizeSearchInput(input);
  if(typeof apiKey!=='string'||!apiKey.trim()){
    throw new ReaderError('not_configured','YouTube search requires RESEARCH_HUB_OSS_YOUTUBE_API_KEY.');
  }
  if(apiKey.length>512||!/^[\x21-\x7e]+$/.test(apiKey)){
    throw new ReaderError('invalid_configuration','The YouTube search API key configuration is invalid.');
  }
  assertYouTubeKeyTransportSafe();
  const data=await fetchData({query,limit,order,...(page_token===undefined?{}:{page_token})},apiKey);
  if(data?.kind!=='youtube#searchListResponse'||!Array.isArray(data.items)||data.items.length>limit||
      (data.nextPageToken!==undefined&&(typeof data.nextPageToken!=='string'||!data.nextPageToken.length||data.nextPageToken.length>4096||/[\u0000-\u001f\u007f]/.test(data.nextPageToken))))throw badSearch();
  const videos=data.items.map(item=>{
    const id=item?.id?.videoId;
    const title=searchText(item?.snippet?.title,500);
    if(item?.kind!=='youtube#searchResult'||item?.id?.kind!=='youtube#video'||!videoId.test(id??'')||!title)throw badSearch();
    const source_url=youtube+'/watch?v='+id;
    const published=item.snippet.publishedAt;
    return {id,source_url,source_platform:'YouTube',provider:'YouTube Data API v3',title,
      channel:searchText(item.snippet.channelTitle,253),
      published_at:typeof published==='string'&&Number.isFinite(Date.parse(published))?published:null};
  });
  if(new Set(videos.map(video=>video.id)).size!==videos.length)throw badSearch();
  const result={source:'youtube',status:videos.length?'ok':'empty',coverage:'one_page',query,limit,order,
    returned:videos.length,has_more:Boolean(data.nextPageToken),videos,retrieved_at:new Date().toISOString()};
  if(data.nextPageToken!==undefined)result.next_page_token=data.nextPageToken;
  return result;
}

export const youtubeChannelId=/^UC[A-Za-z0-9_-]{22}$/;
export const youtubeChannelCursor=/^[A-Za-z0-9_-]{1,3072}$/;
const youtubePageToken=/^[\x21-\x7e]{1,1024}$/;
const channelUrl=id=>youtube+'/channel/'+id;
const badChannelPage=()=>new ReaderError('invalid_upstream_response','YouTube returned unexpected channel data.');
const publication=value=>typeof value==='string'&&Number.isFinite(Date.parse(value))?value:null;

function channelPageRequest({channel_id,limit=5,cursor},view,apiKey){
  if(typeof channel_id!=='string'||!youtubeChannelId.test(channel_id)||!Number.isInteger(limit)||limit<1||limit>20){
    throw new ReaderError('invalid_input','Supply an exact YouTube channel ID and a page limit from 1 to 20.');
  }
  const scope=createHash('sha256').update(JSON.stringify([channel_id,view,limit])).digest('base64url');
  let pageToken;
  if(cursor!==undefined){
    try{
      const parts=typeof cursor==='string'&&youtubeChannelCursor.test(cursor)?
        JSON.parse(Buffer.from(cursor,'base64url').toString('utf8')):null;
      if(Array.isArray(parts)&&parts.length===2&&parts[0]===scope&&typeof parts[1]==='string'&&youtubePageToken.test(parts[1])){
        pageToken=parts[1];
      }
    }catch(error){
      if(!(error instanceof SyntaxError))throw error;
    }
    if(!pageToken)throw new ReaderError('invalid_cursor','Use the next_cursor with the same channel, operation and limit.');
  }
  if(typeof apiKey!=='string'||!apiKey.trim()){
    throw new ReaderError('not_configured','YouTube channel discovery requires RESEARCH_HUB_OSS_YOUTUBE_API_KEY.');
  }
  if(apiKey.length>512||!/^[\x21-\x7e]+$/.test(apiKey)){
    throw new ReaderError('invalid_configuration','The YouTube API key configuration is invalid.');
  }
  assertYouTubeKeyTransportSafe();
  return {channel_id,limit,scope,pageToken,signal:AbortSignal.timeout(15_000)};
}

function readChannelPage(data,kind,request){
  const next=data?.nextPageToken;
  if(data?.kind!==kind||!Array.isArray(data.items)||data.items.length>request.limit||
     (next!==undefined&&(typeof next!=='string'||!youtubePageToken.test(next)||next===request.pageToken)))throw badChannelPage();
  const next_cursor=next===undefined?null:Buffer.from(JSON.stringify([request.scope,next])).toString('base64url');
  return {rows:data.items,next_cursor};
}

function channelObservation(request,type){
  return {provider:'YouTube Data API v3',account_id:request.channel_id,source_url:channelUrl(request.channel_id),
    relationship_type:type,retrieved_at:new Date().toISOString(),coverage:'one_api_page'};
}

export async function listYouTubeChannelSubscriptions(input,{
  apiKey=process.env.RESEARCH_HUB_OSS_YOUTUBE_API_KEY,fetchData=getYouTubeChannelData,
}={}){
  const request=channelPageRequest(input,'subscriptions',apiKey);
  const {channel_id,limit,pageToken,signal}=request;
  const params={part:'snippet',channelId:channel_id,maxResults:String(limit),...(pageToken?{pageToken}:{})};
  const data=await fetchData('subscriptions',params,apiKey,signal);
  const {rows,next_cursor}=readChannelPage(data,'youtube#subscriptionListResponse',request);
  const items=[],seen=new Set(),skipped={invalid:0,duplicate:0};
  for(const row of rows){
    const snippet=row?.snippet;
    const account_id=snippet?.resourceId?.channelId;
    if(row?.kind!=='youtube#subscription'||snippet?.channelId!==channel_id||snippet.resourceId?.kind!=='youtube#channel'||
       typeof account_id!=='string'||!youtubeChannelId.test(account_id)){
      skipped.invalid++;
      continue;
    }
    if(seen.has(account_id)){skipped.duplicate++;continue;}
    seen.add(account_id);
    items.push({account_id,source_url:channelUrl(account_id),title:searchText(snippet.title,253),
      subscribed_at:publication(snippet.publishedAt)});
  }
  const status=skipped.invalid||skipped.duplicate?'partial':items.length?'ok':'empty';
  return {...channelObservation(request,'subscribed_to'),status,items,skipped,next_cursor,
    visibility:items.length?'public_rows_observed':'unconfirmed'};
}

export async function listYouTubeChannelUploads(input,{
  apiKey=process.env.RESEARCH_HUB_OSS_YOUTUBE_API_KEY,fetchData=getYouTubeChannelData,
}={}){
  const request=channelPageRequest(input,'uploads',apiKey);
  const {channel_id,limit,pageToken,signal}=request;
  const data=await fetchData('channels',{part:'contentDetails',id:channel_id},apiKey,signal);
  if(data?.kind!=='youtube#channelListResponse'||!Array.isArray(data.items)||data.items.length>1)throw badChannelPage();
  if(!data.items.length)throw new ReaderError('not_found','YouTube did not return that channel.');
  const channel=data.items[0];
  if(channel?.id!==channel_id)throw new ReaderError('identity_mismatch','YouTube returned a different channel.');
  const playlist_id=channel.contentDetails?.relatedPlaylists?.uploads;
  if(typeof playlist_id!=='string'||!/^[A-Za-z0-9_-]{1,128}$/.test(playlist_id))throw badChannelPage();
  const params={part:'snippet,contentDetails,status',playlistId:playlist_id,maxResults:String(limit),...(pageToken?{pageToken}:{})};
  const page=await fetchData('playlistItems',params,apiKey,signal);
  const {rows,next_cursor}=readChannelPage(page,'youtube#playlistItemListResponse',request);
  const items=[],seen=new Set(),skipped={unavailable:0,invalid:0,duplicate:0};
  for(const row of rows){
    if(row?.kind!=='youtube#playlistItem'||row.snippet?.playlistId!==playlist_id){skipped.invalid++;continue;}
    if(row.status?.privacyStatus!=='public'){skipped.unavailable++;continue;}
    const video_id=row.contentDetails?.videoId;
    if(typeof video_id!=='string'||!videoId.test(video_id)||row.snippet.videoOwnerChannelId!==channel_id||
       row.snippet.resourceId?.kind!=='youtube#video'||row.snippet.resourceId.videoId!==video_id){
      skipped.invalid++;
      continue;
    }
    if(seen.has(video_id)){skipped.duplicate++;continue;}
    seen.add(video_id);
    items.push({video_id,source_url:youtube+'/watch?v='+video_id,title:searchText(row.snippet.title,500),
      published_at:publication(row.contentDetails.videoPublishedAt)});
  }
  const status=Object.values(skipped).some(Boolean)?'partial':items.length?'ok':'empty';
  return {...channelObservation(request,'uploaded'),playlist_id,status,items,skipped,next_cursor};
}
