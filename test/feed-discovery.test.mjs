import assert from 'node:assert/strict';
import { test } from 'node:test';
import { discoverFeeds } from '../feed-discovery.mjs';
import { ReaderError } from '../network.mjs';

const html = value => ({status:200,type:'text/html; charset=utf-8',body:Buffer.from(value)});

test('discovers only publisher-declared RSS and Atom alternates with bounded attribution',async()=>{
  const requested='https://example.org/news/story';
  const document=`<!doctype html><html><head>
    <base href="/publication/">
    <link rel="alternate" type="application/rss+xml; charset=utf-8" href="../feeds/news.xml" title="News &amp; updates">
    <link rel="alternate" type="application/atom+xml" href="/feeds/comments.atom" title="Comments">
    <link rel="alternate stylesheet" type="application/rss+xml" href="/not-a-feed.css">
    <link rel="alternate" type="text/html" href="/print">
    <link rel="feed" type="application/rss+xml" href="/nonstandard-rel">
    <link rel="alternate" type="application/feed+json" href="/json-feed">
    <template><link rel="alternate" type="application/rss+xml" href="/template-feed"></template>
    <noscript><link rel="alternate" type="application/rss+xml" href="/noscript-feed"></noscript>
    <a rel="alternate" type="application/rss+xml" href="/not-a-link-element">
    </head><body><link rel="alternate" type="application/rss+xml" href="/body-feed">Page text is never returned.</body></html>`;
  const calls=[];
  const result=await discoverFeeds(requested,async(url,options)=>{
    calls.push({url:url.href,accept:options.accept});
    return html(document);
  });
  assert.deepEqual(calls,[{url:requested,accept:'text/html, application/xhtml+xml'}]);
  assert.equal(result.source_url,requested);
  assert.equal(result.coverage,'publisher_declared_html_links');
  assert.equal(result.status,'ok');
  assert.equal(result.returned_count,2);
  assert.equal(result.truncated,false);
  assert.deepEqual(result.feeds.map(feed=>({source_url:feed.source_url,feed_format:feed.feed_format,title:feed.title})),[
    {source_url:'https://example.org/feeds/news.xml',feed_format:'rss',title:'News & updates'},
    {source_url:'https://example.org/feeds/comments.atom',feed_format:'atom',title:'Comments'},
  ]);
  assert.ok(Date.parse(result.retrieved_at));
  assert.equal(JSON.stringify(result).includes('Page text is never returned'),false);
  assert.equal(result.feeds[0].discovered_by,'html_link_alternate');
});

test('filters unsafe destinations, deduplicates and caps unique feed URLs',async()=>{
  const links=[
    '<link rel="alternate" type="application/rss+xml" href="https://127.0.0.1/feed">',
    '<link rel="alternate" type="application/rss+xml" href="http://example.org/insecure">',
    '<link rel="alternate" type="application/rss+xml" href="https://user:pass@example.org/private">',
    '<link rel="alternate" type="application/rss+xml" href="https://example.org:8443/feed">',
    '<link rel="alternate" type="application/rss+xml" href="https://example.org/feed?access_token=secret">',
    '<link rel="alternate" type="application/rss+xml" href="https://example.org/feed?X-Goog-Signature=fixture">',
    ...Array.from({length:7},(_,i)=>`<link rel="alternate" type="application/rss+xml" href="/feed/${i<2?'0':i}">`),
  ].join('');
  const result=await discoverFeeds('https://example.org/page',async()=>html(`<html><head>${links}</head></html>`));
  assert.deepEqual(result.feeds.map(feed=>feed.source_url),[
    'https://example.org/feed/0',
    'https://example.org/feed/2',
    'https://example.org/feed/3',
    'https://example.org/feed/4',
    'https://example.org/feed/5',
  ]);
  assert.equal(result.returned_count,5);
  assert.equal(result.truncated,true);
  assert.equal(result.status,'partial');
});

test('follows only bounded validated redirects and records the requested page',async()=>{
  const visited=[];
  const result=await discoverFeeds('https://example.org/start',async(url)=>{
    visited.push(url.href);
    if(url.pathname==='/start')return {status:302,location:'/news/story'};
    return html('<html><head><link rel="alternate" type="application/atom+xml" href="/feed"></head></html>');
  });
  assert.deepEqual(visited,['https://example.org/start','https://example.org/news/story']);
  assert.equal(result.source_url,'https://example.org/news/story');
  assert.equal(result.requested_url,'https://example.org/start');
  await assert.rejects(discoverFeeds('https://example.org/start',async()=>({status:302,location:'http://127.0.0.1/feed'})),{kind:'unsafe_url'});
  await assert.rejects(discoverFeeds('https://example.org/start',async()=>({status:302,location:'https://[not-an-ipv6-literal]/feed'})),
    {kind:'upstream_redirect'});
  let redirects=0;
  await assert.rejects(discoverFeeds('https://example.org/start',async()=>({status:302,location:`/r${++redirects}`})),{kind:'redirect_limit'});
  assert.equal(redirects,4);
});

test('stops on verification pages, unsupported HTML and access errors',async()=>{
  await assert.rejects(discoverFeeds('https://example.org/page',async()=>html(
    '<html><head><title>Just a moment...</title><script src="/cdn-cgi/challenge-platform"></script></head></html>')),
    {kind:'verification_required'});
  await assert.rejects(discoverFeeds('https://example.org/page',async()=>html(
    '<title>Checking your browser before accessing this site</title>')),
    {kind:'verification_required'});
  await assert.rejects(discoverFeeds('https://example.org/page',async()=>({
    status:202,type:'text/html',body:Buffer.from('<html><head><title>Access denied</title></head></html>'),
  })),{kind:'verification_required'});
  await assert.rejects(discoverFeeds('https://example.org/page',async()=>({
    status:202,type:'text/html',body:Buffer.from('<html><head><title>News</title></head></html>'),
  })),{kind:'invalid_upstream_response'});
  await assert.rejects(discoverFeeds('https://example.org/page',async()=>({status:200,type:'application/json',body:Buffer.from('{}')})),
    {kind:'invalid_upstream_response'});
  await assert.rejects(discoverFeeds('https://example.org/page',async()=>({
    status:200,type:'text/html',body:Buffer.alloc(1_048_577,0x20),
  })),{kind:'response_too_large'});
  const denied=new ReaderError('upstream_denied','The source denied access.',403);
  await assert.rejects(discoverFeeds('https://example.org/page',async()=>{throw denied;}),error=>error===denied);
  await assert.rejects(discoverFeeds('https://localhost/page',async()=>assert.fail('unsafe target was requested')),{kind:'unsafe_url'});
});


test('reports a validated empty head without treating nested body markup as declarations',async()=>{
  const result=await discoverFeeds('https://example.org/page',async()=>html(
    '<html><head><title>Publisher</title></head><body><head>'+
    '<link rel="alternate" type="application/rss+xml" href="/body"></head></body></html>'));
  assert.deepEqual(result.feeds,[]);
  assert.equal(result.status,'empty');
});
