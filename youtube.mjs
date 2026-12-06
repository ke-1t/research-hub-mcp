import { DomUtils, parseDocument } from 'htmlparser2';
import { assertYouTubeKeyTransportSafe, getJson, getYouTubeSearchData, ReaderError } from './network.mjs';

const videoId = /^[A-Za-z0-9_-]{11}$/;
const youtube = 'https://www.youtube.com';
const privacyEmbed = 'https://www.youtube-nocookie.com';
const invalid = () => new ReaderError('invalid_input','Use a YouTube watch, Shorts, embed or short URL, or an 11-character video ID.');
const bad = () => new ReaderError('invalid_upstream_response','YouTube returned unexpected embed metadata.');
const badSearch = () => new ReaderError('invalid_upstream_response','YouTube search returned unexpected video metadata.');
const text = (value,max) => typeof value==='string'&&value.trim()?value.trim().slice(0,max).toWellFormed():null;

function parseVideoId(value) {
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

export async function searchYouTube({query},{apiKey=process.env.RESEARCH_HUB_OSS_YOUTUBE_API_KEY,fetchData=getYouTubeSearchData}={}){
  if(typeof apiKey!=='string'||!apiKey.trim()){
    throw new ReaderError('not_configured','YouTube search requires RESEARCH_HUB_OSS_YOUTUBE_API_KEY.');
  }
  if(apiKey.length>512||!/^[\x21-\x7e]+$/.test(apiKey)){
    throw new ReaderError('invalid_configuration','The YouTube search API key configuration is invalid.');
  }
  assertYouTubeKeyTransportSafe();
  const data=await fetchData(query,apiKey);
  if(data?.kind!=='youtube#searchListResponse'||!Array.isArray(data.items)||data.items.length>10||
      (data.nextPageToken!==undefined&&typeof data.nextPageToken!=='string'))throw badSearch();
  const videos=data.items.map(item=>{
    const id=item?.id?.videoId;
    const title=text(item?.snippet?.title,500);
    if(item?.kind!=='youtube#searchResult'||item?.id?.kind!=='youtube#video'||!videoId.test(id??'')||!title)throw badSearch();
    const source_url=youtube+'/watch?v='+id;
    const published=item.snippet.publishedAt;
    return {id,source_url,source_platform:'YouTube',provider:'YouTube Data API v3',title,
      channel:text(item.snippet.channelTitle,253),
      published_at:typeof published==='string'&&Number.isFinite(Date.parse(published))?published:null};
  });
  if(new Set(videos.map(video=>video.id)).size!==videos.length)throw badSearch();
  return {source:'youtube',status:videos.length?'ok':'empty',coverage:'one_page',query,limit:10,
    returned:videos.length,has_more:Boolean(data.nextPageToken),videos,retrieved_at:new Date().toISOString()};
}
