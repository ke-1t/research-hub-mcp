import { Parser as HtmlParser } from 'htmlparser2';
import { checkStatus, getBytes, publicUrl, ReaderError } from './network.mjs';

const maxFeeds = 5;
const maxDeclarations = 128;
const maxBytes = 1_048_576;
const maxTitle = 200;
const redirects = new Set([301,302,303,307,308]);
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

function verificationPage(html) {
  const head = html.slice(0,65_536);
  return /(?:\/cdn-cgi\/challenge-platform|cf_chl_(?:opt|tk)|cf-browser-verification|px-captcha)/i.test(head) ||
    /<(?:title|h1)\b[^>]*>\s*(?:just a moment|attention required|access denied|verify (?:that )?you are human|checking your browser|robot check|security check)\b/i.test(head);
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

function decodeHtml(body,type) {
  if (!(body instanceof Uint8Array) || body.length===0) throw malformed();
  if (body.length>maxBytes) throw new ReaderError('response_too_large','The page exceeded the response size limit.');
  const charset = /(?:^|;)\s*charset\s*=\s*(?:"([^"]+)"|'([^']+)'|([^;\s]+))/i.exec(type);
  const encoding = charset?.[1] ?? charset?.[2] ?? charset?.[3] ?? 'utf-8';
  try { return new TextDecoder(encoding,{fatal:true}).decode(body); }
  catch { throw malformed(); }
}

export async function discoverFeeds(value, fetchBytes = getBytes, signal = AbortSignal.timeout(12_000)) {
  const requestedUrl = publicUrl(value);
  let pageUrl = requestedUrl;
  for (let hop=0;hop<=3;hop++) {
    const response = await fetchBytes(pageUrl,{
      signal,
      accept:'text/html, application/xhtml+xml',
    });
    if (!response || !Number.isInteger(response.status)) throw malformed();
    if (redirects.has(response.status)) {
      if (hop===3) throw new ReaderError('redirect_limit','The page exceeded the redirect limit.');
      if (typeof response.location !== 'string' || !response.location) {
        throw new ReaderError('upstream_redirect','The page redirected without a destination.');
      }
      let destination;
      try { destination = new URL(response.location,pageUrl); }
      catch { throw new ReaderError('upstream_redirect','The page returned an invalid redirect destination.'); }
      pageUrl = publicUrl(destination.href);
      continue;
    }
    checkStatus(response.status);
    if (response.location) throw malformed();
    const isHtml = ['text/html','application/xhtml+xml'].includes(essence(response.type));
    if (response.status===202 && isHtml) {
      try {
        if (verificationPage(decodeHtml(response.body,response.type))) {
          throw new ReaderError('verification_required','The page presented a verification or anti-automation gate.');
        }
      } catch (error) {
        if (!(error instanceof ReaderError) || error.kind!=='invalid_upstream_response') throw error;
      }
    }
    if (response.status !== 200 || !isHtml) throw malformed();
    const html = decodeHtml(response.body,response.type);
    if (verificationPage(html)) {
      throw new ReaderError('verification_required','The page presented a verification or anti-automation gate.');
    }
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
  throw new ReaderError('redirect_limit','The page exceeded the redirect limit.');
}
