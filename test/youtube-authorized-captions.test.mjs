import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getYouTubeCaptionBytes } from '../network.mjs';
import { readYouTubeAuthorizedCaptions } from '../youtube-authorized-captions.mjs';

const video='abcdefghijk';
const fixture=(items)=>({response:{body:Buffer.from(JSON.stringify({items})),type:'application/json'}});
const track=(id,props={})=>({id,snippet:{videoId:video,language:'en',status:'serving',isDraft:false,...props}});
const download=(text)=>({response:{type:'application/octet-stream',body:Buffer.from(text)},
  url:new URL('https://youtube.googleapis.com/youtube/v3/captions/track_1?tfmt=vtt')});

test('lists only bounded serving tracks belonging to the authorized video',async()=>{
  const response=await readYouTubeAuthorizedCaptions({video,limit:1},async request=>{
    assert.equal(request.videoId,video);
    assert.equal(request.trackId,undefined);
    return fixture([track('track_1'),track('track_draft',{isDraft:true}),track('track_2',{language:'ja'})]);
  });
  assert.equal(response.status,'partial');
  assert.equal(response.observed_tracks,2);
  assert.deepEqual(response.tracks,[{id:'track_1',language:'en',name:null}]);
});

test('downloads only an identified serving track and binds a continuation to its revision',async()=>{
  const requests=[];
  const fetch=async request=>{
    requests.push(request.trackId);
    if (!request.trackId) return fixture([track('track_1')]);
    return download('WEBVTT\n\n00:00.000 --> 00:02.000\nfirst cue\n\n00:02.000 --> 00:03.000\nnext cue');
  };
  const first=await readYouTubeAuthorizedCaptions({video,track_id:'track_1',limit:1},fetch);
  assert.equal(first.next_offset,1);
  assert.deepEqual(requests,[undefined,'track_1']);
  assert.equal(first.source_url,'https://www.youtube.com/watch?v='+video);
  const next=await readYouTubeAuthorizedCaptions({video,track_id:'track_1',offset:1,track_revision:first.track_revision},fetch);
  assert.equal(next.cues[0].text,'next cue');
  await assert.rejects(readYouTubeAuthorizedCaptions({video,track_id:'track_1',offset:1,track_revision:'0'.repeat(64)},fetch),
    {kind:'track_changed'});
});

test('requires authorization and refuses cross-video metadata or an unlisted track before download',async()=>{
  await assert.rejects(getYouTubeCaptionBytes({videoId:video},''),{kind:'not_configured'});
  await assert.rejects(getYouTubeCaptionBytes({videoId:video,trackId:'../other'},'fixture-token'),{kind:'invalid_input'});
  await assert.rejects(readYouTubeAuthorizedCaptions({video,track_id:'track_1'},async()=>fixture([track('track_1',{videoId:'01234567890'})])),
    {kind:'invalid_upstream_response'});
  await assert.rejects(readYouTubeAuthorizedCaptions({video,track_id:'absent'},async request=>{
    assert.equal(request.trackId,undefined);
    return fixture([track('track_1')]);
  }),{kind:'not_found'});
});

test('caption-track discovery can list a serving track beyond the first ten',async()=>{
  const tracks=Array.from({length:12},(_,i)=>track('track_'+String(i).padStart(2,'0')));
  const fetch=async()=>fixture(tracks);
  const first=await readYouTubeAuthorizedCaptions({video,limit:10},fetch);
  assert.equal(first.next_track_offset,10);
  const next=await readYouTubeAuthorizedCaptions({video,limit:10,track_offset:first.next_track_offset},fetch);
  assert.deepEqual(next.tracks.map(item=>item.id),['track_10','track_11']);
  assert.equal(next.next_track_offset,undefined);
});

test('keeps discovery offsets separate from caption cue offsets',async()=>{
  await assert.rejects(readYouTubeAuthorizedCaptions({video,track_id:'track_1',track_offset:1},async()=>{
    assert.fail('invalid call must not reach YouTube');
  }),{kind:'invalid_input'});
});
