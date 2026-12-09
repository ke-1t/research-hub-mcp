import { parseDocument } from 'htmlparser2';
import { ReaderError, safeUrl } from './network.mjs';
import { fetchPublicHtml } from './public-html.mjs';

const excluded = new Set(['aside','button','dialog','footer','form','head','iframe','nav','noscript','script','style','template']);
const blocks = new Set(['article','blockquote','br','dd','div','dl','dt','figure','figcaption',
  'h1','h2','h3','h4','h5','h6','hr','li','ol','p','pre','section','table','tr','ul']);
const clip = (value, limit) => value?.slice(0,limit).toWellFormed() || null;

function* visibleNodes(root, suppress = () => false) {
  const stack = [{node:root,closing:false}];
  while (stack.length) {
    const entry = stack.pop();
    const {node,closing} = entry;
    if (!closing && suppress(node)) continue;
    yield entry;
    if (!closing && node.children?.length) {
      stack.push({node,closing:true});
      for (let i=node.children.length-1;i>=0;i--) stack.push({node:node.children[i],closing:false});
    }
  }
}

function hidden(node) {
  const attrs = node.attribs ?? {};
  return excluded.has(node.name) || ['hidden','inert','data-nosnippet'].some(name=>Object.hasOwn(attrs,name)) ||
    attrs['aria-hidden']?.trim().toLowerCase()==='true' ||
    /(?:^|;)\s*(?:display\s*:\s*none|visibility\s*:\s*hidden)\s*(?:!important)?\s*(?:;|$)/i.test(attrs.style ?? '') ||
    (node.name==='details' && !Object.hasOwn(attrs,'open'));
}

function textOf(root, {quoteInlineCode = false} = {}) {
  const parts = [];
  for (const {node,closing} of visibleNodes(root,hidden)) {
    if (node.type==='text') parts.push(node.data);
    else if (quoteInlineCode && node.name==='code') parts.push('`');
    else if (blocks.has(node.name)) parts.push('\n');
    else if (closing && (node.name==='td' || node.name==='th')) parts.push(' ');
  }
  return parts.join('').replace(/[^\S\n]+/g,' ').replace(/ *\n[ \n]*/g,'\n').trim();
}

function observedDate(values) {
  const distinct = new Set();
  for (const value of values) {
    if (!/^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,9})?)?(?:Z|[+-]\d{2}:\d{2}))?$/.test(value)) continue;
    const day = Date.parse(value.slice(0,10));
    const time = Date.parse(value);
    if (Number.isFinite(day) && new Date(day).toISOString().startsWith(value.slice(0,10)+'T') && Number.isFinite(time)) {
      distinct.add(value.length===10 ? value : new Date(time).toISOString());
    }
  }
  return distinct.size===1 ? [...distinct][0] : null;
}

function profileReference(value,pageUrl) {
  const safe = safeUrl(value,pageUrl);
  if (!safe) return null;
  const {hash} = new URL(value,pageUrl);
  // Keep document anchors for author identity while excluding parameter-like fragments.
  try {
    const anchor = decodeURIComponent(hash.slice(1));
    if (/^[\p{L}\p{N}._:-]{1,96}$/u.test(anchor)) return safe+'#'+encodeURIComponent(anchor);
  } catch { /* An invalid encoding is not an identity anchor. */ }
  return safe;
}

function articleMetadata(document,pageUrl) {
  const head = document.children.find(node=>node.name==='html')?.children.find(node=>node.name==='head') ??
    document.children.find(node=>node.name==='head');
  const metadata = new Map();
  const canonicalLinks = [];
  let title;
  for (const node of head?.children ?? []) {
    if (node.name==='title') title ??= textOf(node);
    if (node.name==='link' && node.attribs.rel?.toLowerCase().split(/\s+/).includes('canonical')) {
      canonicalLinks.push(node.attribs.href);
    }
    if (node.name==='meta') {
      const {name,property,itemprop,content} = node.attribs;
      const key = (property ?? name ?? itemprop)?.trim().toLowerCase();
      if (key && content?.trim()) {
        if (!metadata.has(key)) metadata.set(key,[]);
        metadata.get(key).push(content.trim());
      }
    }
  }
  const get = key => metadata.get(key) ?? [];
  if (get('isaccessibleforfree').some(value=>/^(?:false|0)$/i.test(value)) ||
      get('robots').some(value=>/(?:^|[\s,])(?:nosnippet|max-snippet:\s*0)(?:$|[\s,])/i.test(value))) {
    throw new ReaderError('upstream_denied','The publisher identifies restricted article content.');
  }
  const declared = [...get('author'),...get('article:author')];
  const isReference = value => /^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(value);
  const declaredAuthors = [...new Set(declared.filter(value=>!isReference(value)))];
  const authorUrls = [...new Set(declared.filter(isReference).map(value=>profileReference(value,pageUrl)).filter(Boolean))];
  const retainedAuthors = declaredAuthors.slice(0,10);
  const authors = retainedAuthors.map(name=>clip(name,300));
  return {
    page_type:get('og:type')[0]?.toLowerCase(),
    canonicalLinks,
    title:clip(get('og:title')[0] ?? title,300),
    author:authors[0] ?? null,
    authors,
    author_urls:authorUrls.slice(0,10),
    author_urls_truncated:authorUrls.length>10,
    authors_truncated:declaredAuthors.length>authors.length || retainedAuthors.some(name=>name.length>300),
    published_at:observedDate([...get('article:published_time'),...get('datepublished')]),
    updated_at:observedDate([...get('article:modified_time'),...get('datemodified')]),
  };
}

function identifiesNodeLearnLesson(requestedUrl,pageUrl,main,canonicalLinks,title) {
  if (pageUrl.href!==requestedUrl.href || pageUrl.origin!=='https://nodejs.org' ||
      !/^\/learn\/[a-z0-9-]+\/[a-z0-9-]+\/?$/.test(pageUrl.pathname) ||
      canonicalLinks.length!==1 || safeUrl(canonicalLinks[0],pageUrl)!==pageUrl.href) return false;
  let heading = null;
  let hasParagraph = false;
  for (const {node,closing} of visibleNodes(main,hidden)) {
    if (closing) continue;
    if (node.name==='h1') {
      if (heading!==null) return false;
      heading=node;
    }
    if (node.name==='p' && !hasParagraph) hasParagraph=Boolean(textOf(node));
  }
  if (!heading || !hasParagraph) return false;
  const plainHeading = textOf(heading);
  const suffix = ' | Node.js Learn';
  return Boolean(plainHeading && (title===plainHeading+suffix ||
    title===textOf(heading,{quoteInlineCode:true})+suffix));
}

export async function readWebArticle({url,max_chars=6000}, fetchBytes, signal) {
  const {html,pageUrl,requestedUrl} = await fetchPublicHtml(url,fetchBytes,signal);
  if (requestedUrl.pathname!=='/' && pageUrl.pathname==='/') {
    throw new ReaderError('article_identity_mismatch','The requested article redirected to a site home page.');
  }
  const document = parseDocument(html);
  for (const {node,closing} of visibleNodes(document)) {
    if (!closing && node.name==='script' &&
        node.attribs.type?.split(';',1)[0].trim().toLowerCase()==='application/ld+json' &&
        node.children.some(child=>/"isAccessibleForFree"\s*:\s*(?:false\b|"false")/i.test(child.data ?? ''))) {
      throw new ReaderError('upstream_denied','The publisher identifies restricted article content.');
    }
  }
  const {page_type,canonicalLinks,...metadata} = articleMetadata(document,pageUrl);
  const articles = [];
  const bodies = [];
  const mains = [];
  for (const {node,closing} of visibleNodes(document,hidden)) {
    if (closing) continue;
    if (node.name==='article') articles.push(node);
    if (node.name==='main') mains.push(node);
    if (node.attribs?.itemprop?.split(/\s+/).includes('articleBody')) bodies.push(node);
    if (node.attribs?.itemprop?.toLowerCase()==='isaccessibleforfree' && /^(?:false|0)$/i.test(node.attribs.content?.trim() ?? '')) {
      throw new ReaderError('upstream_denied','The publisher identifies restricted article content.');
    }
  }
  const candidates = bodies.length ? bodies : articles;
  const publishesArticleMain = page_type==='article' || (page_type==='website' && mains.length===1 &&
    identifiesNodeLearnLesson(requestedUrl,pageUrl,mains[0],canonicalLinks,metadata.title));
  if (!candidates.length && publishesArticleMain) candidates.push(...mains);
  if (candidates.length!==1) {
    throw new ReaderError('empty_upstream_content','The publisher HTML did not identify one unambiguous article body.');
  }
  const article = candidates[0];
  const body = textOf(article);
  if (!body) throw new ReaderError('empty_upstream_content','No text was observed in the identified article body.');
  return {
    source_url:pageUrl.href,
    ...(pageUrl.href!==requestedUrl.href ? {requested_url:requestedUrl.href} : {}),
    ...metadata,
    retrieved_at:new Date().toISOString(),
    provider:'publisher',
    coverage:'bounded_static_article_text',
    status:'partial',
    body:clip(body,max_chars),
    truncated:body.length>max_chars,
    media:[],
  };
}
