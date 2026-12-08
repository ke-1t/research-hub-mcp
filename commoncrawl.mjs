import { domainToASCII } from 'node:url';
import { isIP } from 'node:net';
import { getBytes, pace, ReaderError } from './network.mjs';

const endpoint = 'https://index.commoncrawl.org';
const pageLimit = 10;
export const commonCrawlCollectionId = /^CC-MAIN-[0-9]{4}(?:-(?:[0-9]{2}|[0-9]{4}))?$/;
const invalidInput = () => new ReaderError('invalid_input',
  'Supply one exact public host, a CC-MAIN collection ID, a limit from 1 to 10, and acknowledge the Common Crawl Terms of Use.');
const malformed = () => new ReaderError('invalid_upstream_response',
  'The Common Crawl index returned an unexpected response.');

function normalizeInput(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw invalidInput();
  const {host,collection_id,limit=5,acknowledge_common_crawl_terms} = input;
  if (acknowledge_common_crawl_terms !== true || typeof host !== 'string' ||
      host.length > 253 || !host || host !== host.trim() || /[\s\\/:?#@\u0000-\u001f\u007f]/.test(host) ||
      typeof collection_id !== 'string' || !commonCrawlCollectionId.test(collection_id) ||
      !Number.isInteger(limit) || limit < 1 || limit > pageLimit) throw invalidInput();
  const asciiHost = domainToASCII(host);
  if (!asciiHost || asciiHost.length > 253 || isIP(asciiHost) ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]{0,62}$/i.test(asciiHost)) {
    throw invalidInput();
  }
  return {host:asciiHost.toLowerCase(),collection_id,limit};
}

function captureTimestamp(value) {
  return typeof value === 'string' && /^\d{14}$/.test(value) ? value : null;
}

function projectRecord(value, host) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return {reason:'invalid_record'};
  const timestamp = captureTimestamp(value.timestamp);
  if (typeof value.url !== 'string' || !value.url || /[\u0000-\u001f\u007f]/.test(value.url)) {
    return {reason:'invalid_url',timestamp};
  }
  if (value.url.length > 2048) return {reason:'url_too_long',timestamp};
  const queryIndex = value.url.indexOf('?');
  const fragmentIndex = value.url.indexOf('#');
  if (queryIndex !== -1 && (fragmentIndex === -1 || queryIndex < fragmentIndex)) {
    return {reason:'query_string_present',timestamp};
  }
  if (!timestamp) return {reason:'invalid_capture_timestamp'};
  if (!/^https?:\/\//i.test(value.url)) return {reason:'unsupported_scheme',timestamp};
  let parsed;
  try { parsed = new URL(value.url); } catch { return {reason:'invalid_url',timestamp}; }
  if (!['http:','https:'].includes(parsed.protocol)) return {reason:'unsupported_scheme',timestamp};
  if (parsed.username || parsed.password) return {reason:'url_credentials',timestamp};
  if (parsed.port) return {reason:'nonstandard_port',timestamp};
  if (parsed.hostname.toLowerCase() !== host) return {reason:'outside_selected_host',timestamp};
  const status = typeof value.status === 'number' && Number.isInteger(value.status) && value.status >= 100 && value.status <= 599
    ? value.status
    : typeof value.status === 'string' && /^[1-5]\d\d$/.test(value.status) ? Number(value.status) : null;
  const mime = typeof value.mime === 'string' && value.mime.length <= 128 && !/[\u0000-\u001f\u007f]/.test(value.mime)
    ? value.mime
    : null;
  return {record:{url:value.url,capture_timestamp:timestamp,http_status:status,mime_type:mime}};
}

function parseRows(response) {
  if (!response || response.location || !Buffer.isBuffer(response.body) ||
      ![200,404].includes(response.status)) throw malformed();
  const mediaType = String(response.type ?? '').split(';',1)[0].trim().toLowerCase();
  if (!['text/plain','application/json','application/x-ndjson','application/jsonl'].includes(mediaType)) throw malformed();
  let text;
  try { text = new TextDecoder('utf-8',{fatal:true}).decode(response.body); }
  catch { throw malformed(); }
  if (response.status===404) {
    let message=text.trim();
    if (mediaType==='application/json') {
      try { message=JSON.parse(message)?.message; }
      catch { message=undefined; }
    }
    if (typeof message==='string' && /^No Captures found for:/i.test(message)) {
      return {rows:[],invalidLines:[]};
    }
    throw new ReaderError('not_found','The Common Crawl collection or index route was not found.',404);
  }
  if (!text) return {rows:[],invalidLines:[]};
  const lines = text.split(/\r?\n/);
  const rows = [];
  const invalidLines = [];
  for (const [index,line] of lines.entries()) {
    if (!line) continue;
    try { rows.push({record_index:index+1,value:JSON.parse(line)}); }
    catch { invalidLines.push({record_index:index+1}); }
  }
  return {rows,invalidLines};
}

export function createCommonCrawlClient({bytes=getBytes,interval=1000,now=()=>new Date()}={}) {
  const schedule = pace(interval,{waitAfterRequest:true});
  return {
    async discover(input={}) {
      const {host,collection_id,limit} = normalizeInput(input);
      const apiUrl = new URL(`/${collection_id}-index`,endpoint);
      apiUrl.searchParams.set('url',host);
      apiUrl.searchParams.set('matchType','host');
      const exactHost=host.replaceAll('.', '\\.');
      apiUrl.searchParams.set('filter',`~url:(?i)^https?://${exactHost}(?::(?:80|443))?(?:[/?#]|$)`);
      apiUrl.searchParams.set('output','json');
      apiUrl.searchParams.set('fl','url,timestamp,status,mime');
      apiUrl.searchParams.set('limit',String(limit+1));
      const signal = AbortSignal.timeout(12_000);
      const response = await schedule(signal,()=>bytes(apiUrl,{
        signal,
        readNotFound:true,
        accept:'application/json, application/x-ndjson, text/plain',
        userAgent:'ResearchHubMCP/1.17 (+https://github.com/ke-1t/research-hub-mcp)',
      }));
      const {rows,invalidLines} = parseRows(response);
      const records = [];
      const omitted_records = invalidLines.map(({record_index})=>({
        source:'common_crawl',source_url:apiUrl.href,host,collection_id,record_index,
        capture_timestamp:null,reason:'invalid_json_line',url_omitted:true,
      }));
      for (const {record_index,value} of rows) {
        const projected = projectRecord(value,host);
        if (projected.record) records.push({record_index,...projected.record});
        else omitted_records.push({
          source:'common_crawl',source_url:apiUrl.href,host,collection_id,record_index,
          capture_timestamp:projected.timestamp??null,reason:projected.reason,url_omitted:true,
        });
      }
      const truncated = records.length > limit;
      const items = records.slice(0,limit).map(({record_index,...record})=>record);
      for (const {record_index,capture_timestamp} of records.slice(limit)) omitted_records.push({
        source:'common_crawl',source_url:apiUrl.href,host,collection_id,record_index,
        capture_timestamp,reason:'result_limit',url_omitted:true,
      });
      const skipped_count = omitted_records.length;
      const status = skipped_count || truncated ? 'partial' : items.length ? 'ok' : 'empty';
      return {
        status,
        provider:'common_crawl',
        coverage:'one_exact_host_in_one_selected_collection',
        host,
        collection_id,
        source_url:apiUrl.href,
        retrieved_at:now().toISOString(),
        returned_count:items.length,
        records_received:rows.length+invalidLines.length,
        skipped_count,
        truncated,
        items,
        omitted_records,
        rights_notice:'Common Crawl terms, including their AI-related indemnity, apply. A capture and its URL metadata do not establish current access, permission, or reuse rights; third-party terms may apply.',
      };
    },
  };
}

const client = createCommonCrawlClient();
export const discoverCommonCrawlUrls = input => client.discover(input);
