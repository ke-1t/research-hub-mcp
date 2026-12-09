import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readWebArticle } from '../web-article.mjs';

const url = 'https://example.org/articles/42';
const source = (html, status = 200) => ({status,type:'text/html; charset=utf-8',body:Buffer.from(html)});

test('reads only the identifiable static article, with observed metadata and bounded provenance', async () => {
  const html = `<!doctype html><html><head>
    <title>Site title</title>
    <meta property="og:title" content="Article &amp; notes">
    <meta name="author" content="Fixture author">
    <meta property="article:published_time" content="2026-01-02T03:00:00+09:00">
    <meta property="article:modified_time" content="2026-02-30">
    <meta property="article:modified_time" content="2026-01-02T03:00:00">
    </head><body><nav>Outside</nav><article>
    <p>Before <em>inline</em> text</p>
    <script>script text</script><div aria-hidden="true">hidden text</div>
    <span data-nosnippet>publisher-excluded text</span>
    <aside>Aside</aside><p>After &amp; before</p></article></body></html>`;
  const out = await readWebArticle({url},async target=>{
    assert.equal(target.href,url);
    return source(html);
  });
  assert.equal(out.body,'Before inline text\nAfter & before');
  assert.equal(out.title,'Article & notes');
  assert.equal(out.author,'Fixture author');
  assert.equal(out.published_at,'2026-01-01T18:00:00.000Z');
  assert.equal(out.updated_at,null);
  assert.equal(out.source_url,url);
  assert.equal(out.provider,'publisher');
  assert.equal(out.status,'partial');
  assert.equal(out.truncated,false);
  assert.ok(Date.parse(out.retrieved_at));
});

test('reports truncation and the final redirected article URL', async () => {
  const out = await readWebArticle({url,max_chars:100},async target=>target.href===url
    ? {status:301,location:'/blog/42'}
    : source('<article><p>'+('abc'.repeat(80))+'</p></article>'));
  assert.equal(out.requested_url,url);
  assert.equal(out.source_url,'https://example.org/blog/42');
  assert.equal(out.body.length,100);
  assert.equal(out.truncated,true);
});

test('uses a single main region only when the publisher declares an article page', async () => {
  const html = '<head><meta property="og:type" content="article"></head><body><main><h1>Article</h1><div>Text</div></main></body>';
  const out = await readWebArticle({url},async()=>source(html));
  assert.equal(out.body,'Article\nText');
});

test('recognizes the self-canonical Node.js Learn main with its matching article title', async () => {
  const lesson = 'https://nodejs.org/learn/modules/streams';
  const html = `<head><meta property="og:type" content="website">
    <meta property="og:title" content="Streams | Node.js Learn">
    <link rel="canonical" href="${lesson}"></head>
    <nav>Outside</nav><main><h1>Streams</h1>
    <p>Process data incrementally.</p><aside>Other links</aside></main>`;
  const result = await readWebArticle({url:lesson},async()=>source(html));
  assert.equal(result.body,'Streams\nProcess data incrementally.');
  assert.equal(result.source_url,lesson);
  assert.equal(result.published_at,null);
  assert.equal(result.status,'partial');

  for (const fixture of [
    html.replace(lesson,'https://nodejs.org/learn/modules/other'),
    html.replace('<h1>Streams</h1>','<h1>Sign in</h1>'),
    html.replace('<p>Process data incrementally.</p>',''),
    html.replace('</main>','</main><main><p>Another region</p></main>'),
    html.replace('<link rel="canonical"', '<link rel="canonical" href="/another"><link rel="canonical"'),
  ]) {
    await assert.rejects(readWebArticle({url:lesson},async()=>source(fixture)),
      {kind:'empty_upstream_content'});
  }
  await assert.rejects(readWebArticle({url},async()=>source(html.replace(lesson,url))),
    {kind:'empty_upstream_content'});
});

test('matches visible inline code in Node.js Learn titles without rewriting output or tolerating mismatches', async () => {
  const lesson = 'https://nodejs.org/learn/modules/code-heading';
  const inlineTitle = 'Use `example.run()`';
  const markup = 'Use <code>example.run()</code>';
  const page = (title, heading) => source(`<head><meta property="og:type" content="website">
    <meta property="og:title" content="${title} | Node.js Learn">
    <link rel="canonical" href="${lesson}"></head>
    <main><h1>${heading}</h1><p>Stable fixture paragraph.</p></main>`);

  for (const title of [inlineTitle,'Use example.run()']) {
    const result = await readWebArticle({url:lesson},async()=>page(title,markup));
    assert.equal(result.title,title+' | Node.js Learn');
    assert.equal(result.body,'Use example.run()\nStable fixture paragraph.');
    assert.equal(result.source_url,lesson);
  }
  for (const [title,heading] of [
    ['Use `example.stop()`',markup],
    ['`Use example.run()`',markup],
    [inlineTitle,'Use example.run()'],
    [inlineTitle,'Use <code hidden>quiet()</code>example.run()'],
    [inlineTitle,'Do not use <code>example.run()</code>'],
  ]) {
    await assert.rejects(readWebArticle({url:lesson},async()=>page(title,heading)),
      {kind:'empty_upstream_content'});
  }
});

test('keeps legitimate challenge-like headlines, separates table cells, and attributes each declared coauthor',async()=>{
  const html = `<head><title>Access Denied: A Retrospective</title>
    <meta name="author" content="Fixture One">
    <meta name="author" content="Fixture Two">
    <meta property="article:author" content="Fixture One">
    <meta property="article:author" content="Fixture Three">
    <meta property="article:author" content="https://example.org/authors#fixture-one">
    <meta property="article:author" content="/authors#fixture-two">
    <meta property="article:author" content="/authors#fixture%2Done">
    <meta property="article:author" content="/redirect#session=fixture">
    </head><article><h1>Security Check: Review</h1>
    <table><tr><th>Year</th><th>Sales</th></tr><tr><td>2025</td><td>100</td></tr></table></article>`;
  const out = await readWebArticle({url},async()=>source(html));
  assert.equal(out.body,'Security Check: Review\nYear Sales\n2025 100');
  assert.equal(out.author,'Fixture One');
  assert.deepEqual(out.authors,['Fixture One','Fixture Two','Fixture Three']);
  assert.equal(out.authors_truncated,false);
  assert.deepEqual(out.author_urls,['https://example.org/authors#fixture-one','https://example.org/authors#fixture-two','https://example.org/redirect']);
});

test('rejects ambiguous, restricted, redirected-home and verification pages', async () => {
  for (const [fixture,kind] of [
    [source('<article>A</article><article>B</article>'),'empty_upstream_content'],
    [source('<main>Unclassified text</main>'),'empty_upstream_content'],
    [source('<head><meta name="robots" content="index, nosnippet"></head><article>Restricted</article>'),'upstream_denied'],
    [source('<head><script type="application/ld+json">{"isAccessibleForFree":false,"text":"Restricted"}</script></head><article>Preview</article>'),'upstream_denied'],
    [source('<body><article>Preview<script type="application/ld+json">{"isAccessibleForFree":false}</script></article></body>'),'upstream_denied'],
    [source('<title>Just a moment...</title>',202),'verification_required'],
    [source('',404),'not_found'],
    [source('',403),'upstream_denied'],
    [source('',429),'rate_limited'],
    [{status:302,location:'https://127.0.0.1/private'},'unsafe_url'],
  ]) {
    let calls = 0;
    await assert.rejects(readWebArticle({url},async()=>{ calls++;return fixture; }),{kind});
    assert.equal(calls,1);
  }
  await assert.rejects(readWebArticle({url},async target=>target.href===url
    ? {status:302,location:'/'}
    : source('<article>Home</article>')),{kind:'article_identity_mismatch'});
});
