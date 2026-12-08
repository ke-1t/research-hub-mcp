import { decodeHTMLStrict } from 'entities';
import { DomUtils, parseDocument } from 'htmlparser2';
import { assertYouTubeKeyTransportSafe, getJson, getYouTubeSearchData, ReaderError } from './network.mjs';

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
