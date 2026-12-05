import { SaxesParser } from 'saxes';
import { Parser as HtmlParser } from 'htmlparser2';
import { ReaderError, safeUrl } from './network.mjs';

const malformed = () => new ReaderError('invalid_upstream_response','The source returned an unexpected response.');
const retrieved = () => new Date().toISOString();
const clip = (s,n) => typeof s === 'string' ? s.slice(0,n).toWellFormed() : '';
function date(s) {
  if (typeof s !== 'string' || s.length > 120) return null;
  s = s.trim();
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s) &&
      (!/\d{4}/.test(s) || !/(?:Z|\b(?:GMT|UTC|[ECMP][SD]T)|[+-]\d{2}:?\d{2})(?:\s+\d{4})?$/i.test(s))) return null;
  const t = Date.parse(s);
  if (!Number.isFinite(t)) return null;
  const iso = new Date(t).toISOString();
  return s.length === 10 && !iso.startsWith(s+'T') ? null : iso;
}
function publication(values) {
  const distinct = [...new Set(values.filter(Boolean))];
  return distinct.length > 1
    ? {published_at:null,published_at_status:'conflicting_source_metadata'}
    : {published_at:distinct[0] ?? null};
}

const atom = 'http://www.w3.org/2005/Atom';
const rdf = 'http://www.w3.org/1999/02/22-rdf-syntax-ns#';
const rss1 = 'http://purl.org/rss/1.0/';
const contentNs = 'http://purl.org/rss/1.0/modules/content/';
const dc = 'http://purl.org/dc/elements/1.1/';
const bodyFields = ['content','description','summary'];
const bodySourceLimit = 16_384;
const bodyLimit = 1200;
const blocks = new Set(['address','article','blockquote','br','div','h1','h2','h3','h4','h5','h6','hr','li','p','pre','section','tr']);
const hidden = new Set(['head','iframe','script','style','template']);

function feedBody(raw, html) {
  let text = raw;
  if (html) {
    const parts = [];
    let suppressed = 0;
    const parser = new HtmlParser({
      onopentag(name) {
        if (hidden.has(name)) suppressed++;
        if (!suppressed && blocks.has(name)) parts.push('\n');
      },
      ontext(value) { if (!suppressed) parts.push(value); },
      onclosetag(name) {
        if (hidden.has(name)) suppressed--;
        if (!suppressed && blocks.has(name)) parts.push('\n');
      },
    });
    parser.end(raw);
    text = parts.join('');
  }
  return text.replace(/[^\S\n]+/g,' ').replace(/ *\n[ \n]*/g,'\n').trim();
}

function feedKey(tag) {
  if (tag.uri === contentNs && tag.local === 'encoded') return 'content';
  if (tag.uri === dc && tag.local === 'date') return 'published';
  if (tag.uri === '' || tag.uri === atom || tag.uri === rss1) return tag.local;
  return '';
}
export function readFeed(xml,url,limit,query) {
  const parser = new SaxesParser({xmlns:true});
  const stamp = retrieved();
  const stack = [];
  const items = [];
  let item, entryDepth, format, pendingDate, observed = 0;
  const appendBody = (key,s) => {
    const field = item.fields[key] ??= {raw:''};
    if (field.raw.length+s.length > bodySourceLimit) field.clipped = true;
    field.raw = clip(field.raw+s,bodySourceLimit);
  };
  parser.on('doctype',()=>{throw malformed();});
  parser.on('error',()=>{throw malformed();});
  parser.on('opentag',tag=>{
    const key = feedKey(tag);
    stack.push(key);
    const depth = stack.length;
    if (depth > 48) throw malformed();
    if (depth===1) {
      if (tag.local==='feed' && tag.uri===atom) format='atom';
      else if (tag.local==='rss' && !tag.uri) format='rss';
      else if (tag.local==='RDF' && tag.uri===rdf) format='rdf';
      else throw malformed();
    }
    if ((format==='atom' && depth===2 && key==='entry') ||
        (format==='rss' && depth===3 && stack[1]==='channel' && key==='item') ||
        (format==='rdf' && depth===2 && key==='item')) {
      observed++;
      if (observed<=limit) {item={fields:{},dates:[]};entryDepth=depth;}
    }
    if (!item) return;
    if (depth===entryDepth+1) {
      if (key==='link' && format==='atom') {
        const rel=tag.attributes.rel?.value;
        if (!rel || rel==='alternate') item.link ||= tag.attributes.href?.value ?? '';
      }
      if (key==='published' || key==='pubDate') pendingDate = '';
      if (bodyFields.includes(key)) {
        const field = item.fields[key] ??= {raw:''};
        field.type = format==='atom' ? (tag.attributes.type?.value ?? 'text') : undefined;
      }
    } else if (depth>entryDepth+1 && item.fields[stack[entryDepth]]?.type==='xhtml') {
      appendBody(stack[entryDepth],'<'+tag.local+'>');
    }
  });
  const text = s=>{
    if (!item || stack.length<=entryDepth) return;
    const key=stack[entryDepth];
    if (key==='title' || key==='link') item[key]=clip((item[key]??'')+s, key==='title' ? 301 : 2049);
    else if (pendingDate!==undefined) pendingDate=clip(pendingDate+s,121);
    else if (bodyFields.includes(key)) {
      appendBody(key,item.fields[key]?.type==='xhtml' ? s.replaceAll('&','&amp;').replaceAll('<','&lt;') : s);
    }
  };
  parser.on('text',text);
  parser.on('cdata',text);
  parser.on('closetag',tag=>{
    const key = stack[entryDepth];
    if (item && stack.length>entryDepth+1 && item.fields[key]?.type==='xhtml') {
      appendBody(key,'</'+tag.local+'>');
    } else if (item && stack.length===entryDepth+1 && pendingDate!==undefined) {
      item.dates.push(date(pendingDate));
      pendingDate = undefined;
    } else if (item && stack.length===entryDepth) {
      let body = '', sourceClipped = false;
      for (const field of bodyFields.map(k=>item.fields[k]).filter(Boolean)) {
        const html = field.type===undefined
          ? /<(?:\/?[a-z][\w-]*(?:\s|\/?>)|!--)/i.test(field.raw)
          : field.type==='html' || field.type==='xhtml';
        body=feedBody(field.raw,html);
        sourceClipped ||= Boolean(field.clipped);
        if (body) break;
      }
      items.push({source_url:safeUrl(item.link?.trim(),url),
        ...publication(item.dates),retrieved_at:stamp,
        title:clip(item.title?.trim(),300)||null,body:clip(body,bodyLimit),
        truncated:sourceClipped || body.length>bodyLimit,media:[]});
      item=undefined;
    }
    stack.pop();
  });
  parser.write(xml).close();
  if (!format) throw malformed();
  const result={source_url:url.href,published_at:null,retrieved_at:stamp,items,truncated:observed>limit};
  if(query===undefined)return result;
  const literal=query.toLowerCase();
  const matches=items.filter(({title,body})=>title?.toLowerCase().includes(literal)||body.toLowerCase().includes(literal));
  return {...result,items:matches,query,entries_scanned:items.length};
}
