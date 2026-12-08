import { decodeJsonResponse, getYouTubeCaptionBytes, ReaderError } from './network.mjs';
import { pageWebVtt } from './webvtt.mjs';
import { parseVideoId } from './youtube.mjs';

export const youtubeCaptionId = /^[A-Za-z0-9_-]{1,160}$/;
const malformed = () => new ReaderError('invalid_upstream_response','YouTube returned unexpected caption metadata.');

export async function readYouTubeAuthorizedCaptions({video,track_id,limit=5,offset=0,track_revision},
  fetchCaption=getYouTubeCaptionBytes) {
  const videoId = parseVideoId(video);
  if ((offset>0 && !track_revision) || (track_id===undefined && (offset || track_revision))) {
    throw new ReaderError('invalid_input','A continuation requires one track ID, its revision and the next offset.');
  }
  const signal = AbortSignal.timeout(20_000);
  const {response:list} = await fetchCaption({videoId,signal});
  const data = decodeJsonResponse(list.body,list.type,'YouTube captions');
  if (!Array.isArray(data?.items) || data.items.length>256) throw malformed();
  const tracks = [];
  const seen = new Set();
  for (const item of data.items) {
    const id = item?.id;
    const details = item?.snippet;
    if (typeof id!=='string'||!youtubeCaptionId.test(id)||seen.has(id)||details?.videoId!==videoId||
        typeof details.language!=='string'||!details.language.trim()||details.language.length>48) throw malformed();
    seen.add(id);
    if (details.isDraft!==true && details.status==='serving') {
      tracks.push({id,language:details.language,name:typeof details.name==='string' ? details.name.slice(0,200).toWellFormed() : null});
    }
  }
  const source_url = 'https://www.youtube.com/watch?v='+videoId;
  if (track_id===undefined) {
    return {provider:'YouTube Data API v3',source_url,video_id:videoId,status:tracks.length>limit?'partial':tracks.length?'ok':'empty',
      coverage:'serving_caption_tracks',tracks:tracks.slice(0,limit),observed_tracks:tracks.length,retrieved_at:new Date().toISOString()};
  }
  const track = tracks.find(item=>item.id===track_id);
  if (!track) throw new ReaderError('not_found','YouTube did not list that serving caption track for the requested video.');
  const {response,url} = await fetchCaption({videoId,trackId:track_id,signal});
  if (!/^(?:text\/vtt|application\/octet-stream)(?:\s*;|$)/i.test(response.type)) throw malformed();
  const page = pageWebVtt({sourceUrl:url.href,body:response.body,limit,offset,track_revision});
  return {...page,provider:'YouTube Data API v3',source:'youtube_authorized_webvtt',
    source_url,video_id:videoId,track,caption_source_url:url.href};
}
