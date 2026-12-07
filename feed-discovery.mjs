import { Parser as HtmlParser } from 'htmlparser2';
import { publicUrl, ReaderError } from './network.mjs';
import { fetchPublicHtml } from './public-html.mjs';

const maxFeeds = 5;
const maxDeclarations = 128;
const maxTitle = 200;
const inactiveHeadContainers = new Set(['body','template','noscript']);
const formats = new Map([
  ['application/rss+xml','rss'],
  ['application/atom+xml','atom'],
]);
const malformed = () => new ReaderError('invalid_upstream_response','The page did not return supported HTML.');

function essence(value) {
  if (typeof value !== 'string' || value.length > 512) return '';
  return value.split(';',1)[0].trim().toLowerCase();
}

function linksFrom(html, pageUrl) {
  let baseHref;
  let baseDeclared = false;
  let scanTruncated = false;
  const declarations = [];
  let headDepth = 0;
  let inactiveDepth = 0;
  const parser = new HtmlParser({
    onopentag(name, attributes) {
      if(name==='head')headDepth++;
      if(inactiveHeadContainers.has(name))inactiveDepth++;
      const activeHead=headDepth>0&&inactiveDepth===0;
      if (activeHead && name === 'base' && !baseDeclared && Object.hasOwn(attributes,'href')) {
        baseDeclared = true;
        baseHref = typeof attributes.href === 'string' && attributes.href.length <= 2048
          ? attributes.href : null;
      }
      if (name === 'link' && activeHead) {
        const rel = typeof attributes.rel === 'string'
          ? attributes.rel.toLowerCase().split(/[\t\n\f\r ]+/) : [];
        const mediaType = essence(attributes.type);
        const feedFormat = formats.get(mediaType);
        const href = attributes.href;
        if (rel.includes('alternate') && !rel.includes('stylesheet') && feedFormat &&
            typeof href === 'string' && href && href.length <= 2048) {
          if (declarations.length >= maxDeclarations) scanTruncated = true;
          else {
            const rawTitle = typeof attributes.title === 'string' ? attributes.title.trim() : '';
            declarations.push({
              href,
              media_type:mediaType,
              feed_format:feedFormat,
              title:rawTitle ? rawTitle.slice(0,maxTitle).toWellFormed() : null,
              title_truncated:rawTitle.length > maxTitle,
            });
          }
        }
      }
    },
    onclosetag(name) {
      if(name==='head')headDepth--;
      if(inactiveHeadContainers.has(name))inactiveDepth--;
    },
  },{decodeEntities:true});
  parser.end(html);

  let base = pageUrl;
  if (baseDeclared) {
    try { base = baseHref === null ? null : publicUrl(new URL(baseHref,pageUrl).href); }
    catch { base = null; }
  }

  const feeds = new Map();
  let truncated = scanTruncated;
  for (const declaration of declarations) {
    let sourceUrl;
    try {
      if (base) sourceUrl = publicUrl(new URL(declaration.href,base).href).href;
      else sourceUrl = publicUrl(new URL(declaration.href).href).href;
    } catch { continue; }
    if (feeds.has(sourceUrl)) continue;
    if (feeds.size >= maxFeeds) {
      truncated = true;
      continue;
    }
    feeds.set(sourceUrl,{
      source_url:sourceUrl,
      media_type:declaration.media_type,
      feed_format:declaration.feed_format,
      title:declaration.title,
      ...(declaration.title_truncated ? {title_truncated:true} : {}),
      discovered_by:'html_link_alternate',
    });
  }
  return {feeds:[...feeds.values()],truncated};
}

export async function discoverFeeds(value, fetchBytes, signal) {
  const {pageUrl,requestedUrl,html} = await fetchPublicHtml(value,fetchBytes,signal);
  let discovered;
  try { discovered = linksFrom(html,pageUrl); }
  catch { throw malformed(); }
  return {
    source_url:pageUrl.href,
    ...(pageUrl.href!==requestedUrl.href ? {requested_url:requestedUrl.href} : {}),
    retrieved_at:new Date().toISOString(),
    coverage:'publisher_declared_html_links',
    status:discovered.truncated?'partial':discovered.feeds.length?'ok':'empty',
    feeds:discovered.feeds,
    returned_count:discovered.feeds.length,
    truncated:discovered.truncated,
  };
}
