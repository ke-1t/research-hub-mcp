import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ReaderError } from '../network.mjs';
import { getYouTubeVideo } from '../youtube.mjs';

const id='abcdeFGH123';
const video={type:'video',provider_name:'YouTube',title:'Synthetic title',author_name:'Synthetic channel',
  html:'<iframe src="https://www.youtube.com/embed/'+id+'?feature=oembed"></iframe>'};

test('YouTube oEmbed verifies the video and returns attributed metadata only',async()=>{
  const item=await getYouTubeVideo({video:'https://youtu.be/'+id+'?si=synthetic'},async url=>{
    assert.equal(url.origin,'https://www.youtube.com');
    assert.equal(url.pathname,'/oembed');
    assert.equal(url.searchParams.get('url'),'https://www.youtube.com/watch?v='+id);
    return video;
  });
  assert.equal(item.title,'Synthetic title');
  assert.equal(item.channel,'Synthetic channel');
  assert.equal(item.source_platform,'YouTube');
  assert.equal(item.description,null);
  assert.equal(item.published_at,null);
  assert.equal(item.html,undefined);
  const privacy=await getYouTubeVideo({video:'https://www.youtube-nocookie.com/embed/'+id},async url=>{
    assert.equal(url.searchParams.get('url'),'https://www.youtube.com/watch?v='+id);
    return {...video,html:video.html.replace('www.youtube.com','www.youtube-nocookie.com')};
  });
  assert.equal(privacy.id,id);
  await assert.rejects(getYouTubeVideo({video:id},async()=>({...video,html:video.html.replace(id,'anotherID01')})),
    {kind:'identity_mismatch'});
  await assert.rejects(getYouTubeVideo({video:'https://example.org/watch?v='+id},async()=>assert.fail('Unexpected fetch')),
    {kind:'invalid_input'});
  await assert.rejects(getYouTubeVideo({video:id},async()=>{throw new ReaderError('upstream_denied','Unavailable',403);}),
    {kind:'upstream_denied',upstreamStatus:403});
});
