import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as yt from '../youtube.mjs';
import {ReaderError} from '../network.mjs';

const channel_id='UC'+'A'.repeat(22);
const related='UC'+'B'.repeat(22);
const playlist='UU'+'C'.repeat(22);
const args={channel_id,limit:5};
const key='synthetic-fixture';

test('YouTube channel discovery fails before transport when there is no key',async()=>{
  const fetchData=async()=>assert.fail('unexpected API request');
  for(const reader of [yt.listYouTubeChannelSubscriptions,yt.listYouTubeChannelUploads]){
    await assert.rejects(reader(args,{apiKey:'',fetchData}),{kind:'not_configured'});
  }
});

test('YouTube subscriptions verify the channel relation and expose no visibility claim for an empty page',async()=>{
  const config={apiKey:key,fetchData:async(resource,params)=>{
    assert.equal(resource,'subscriptions');
    assert.equal(params.channelId,channel_id);
    return {kind:'youtube#subscriptionListResponse',nextPageToken:'opaque',
      items:[{kind:'youtube#subscription',snippet:{channelId:channel_id,resourceId:{kind:'youtube#channel',channelId:related},publishedAt:'2024-01-02T00:00:00Z'}}]};
  }};
  const result=await yt.listYouTubeChannelSubscriptions(args,config);
  assert.equal(result.relationship_type,'subscribed_to');
  assert.equal(result.items[0].account_id,related);
  assert.ok(result.next_cursor);
  await assert.rejects(yt.listYouTubeChannelSubscriptions({...args,channel_id:related,cursor:result.next_cursor},
    {apiKey:key,fetchData:async()=>assert.fail('scope mismatch must fail before API call')}),{kind:'invalid_cursor'});
  const empty=await yt.listYouTubeChannelSubscriptions(args,{apiKey:key,fetchData:async()=>({kind:'youtube#subscriptionListResponse',items:[]})});
  assert.equal(empty.status,'empty');
  assert.equal(empty.visibility,'unconfirmed');
  await assert.rejects(yt.listYouTubeChannelSubscriptions(args,{apiKey:key,fetchData:async()=>{
    throw new ReaderError('upstream_denied','Synthetic hidden subscription list',403);
  }}),{kind:'upstream_denied',upstreamStatus:403});
});

test('YouTube uploads verify the channel and playlist and distinguish video publication from addition',async()=>{
  const first={kind:'youtube#playlistItem',snippet:{videoOwnerChannelId:channel_id,playlistId:playlist,
    publishedAt:'2025-01-01T00:00:00Z',resourceId:{kind:'youtube#video',videoId:'AAAAAAAAAAA'}},
    contentDetails:{videoId:'AAAAAAAAAAA',videoPublishedAt:'2024-01-02T00:00:00Z'},status:{privacyStatus:'public'}};
  const result=await yt.listYouTubeChannelUploads(args,{apiKey:key,fetchData:async(resource,params)=>{
    if(resource==='channels')return {kind:'youtube#channelListResponse',items:[{id:channel_id,contentDetails:{relatedPlaylists:{uploads:playlist}}}]};
    assert.equal(params.playlistId,playlist);
    return {kind:'youtube#playlistItemListResponse',items:[first,{...first,status:{privacyStatus:'unlisted'}}]};
  }});
  assert.equal(result.status,'partial');
  assert.deepEqual(result.items.map(item=>[item.video_id,item.published_at]),[['AAAAAAAAAAA','2024-01-02T00:00:00Z']]);
  assert.equal(result.skipped.unavailable,1);
  await assert.rejects(yt.listYouTubeChannelUploads(args,{apiKey:key,fetchData:async()=>({
    kind:'youtube#channelListResponse',items:[{id:related,contentDetails:{relatedPlaylists:{uploads:playlist}}}],
  })}),{kind:'identity_mismatch'});
});
