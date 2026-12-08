import { checkStatus, getBytes, publicUrl, ReaderError } from './network.mjs';

const maxBytes = 1_048_576;
const redirects = new Set([301,302,303,307,308]);
const malformed = () => new ReaderError('invalid_upstream_response','The page did not return supported HTML.');

function essence(value) {
  if (typeof value !== 'string' || value.length > 512) return '';
  return value.split(';',1)[0].trim().toLowerCase();
}

function verificationPage(html) {
  const head = html.slice(0,65_536);
  return /(?:\/cdn-cgi\/challenge-platform|cf_chl_(?:opt|tk)|cf-browser-verification|px-captcha)/i.test(head) ||
    /<(title|h1)\b[^>]*>\s*(?:just a moment|attention required|access denied|verify (?:that )?you are human(?: to continue)?|checking your browser(?: before accessing (?:this|the) (?:site|website))?|robot check|security check)[.!…]*\s*<\/\1\s*>/i.test(head);
}

function decodeHtml(body,type) {
  if (!(body instanceof Uint8Array) || body.length===0) throw malformed();
  if (body.length>maxBytes) throw new ReaderError('response_too_large','The page exceeded the response size limit.');
  const charset = /(?:^|;)\s*charset\s*=\s*(?:"([^"]+)"|'([^']+)'|([^;\s]+))/i.exec(type);
  const encoding = charset?.[1] ?? charset?.[2] ?? charset?.[3] ?? 'utf-8';
  try { return new TextDecoder(encoding,{fatal:true}).decode(body); }
  catch { throw malformed(); }
}

export async function fetchPublicHtml(value, fetchBytes = getBytes, signal = AbortSignal.timeout(12_000)) {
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
    return {pageUrl,requestedUrl,html};
  }
  throw new ReaderError('redirect_limit','The page exceeded the redirect limit.');
}
