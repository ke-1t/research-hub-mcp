import { getJson, ReaderError } from './network.mjs';

const endpoint = 'https://www.ebi.ac.uk/europepmc/webservices/rest';
const relationLists = { references:'referenceList', citations:'citationList' };
const sourcePattern = /^[A-Z]{2,4}$/;
const idPattern = /^[A-Za-z0-9][A-Za-z0-9._:-]{0,63}$/;
const doiPattern = /^10\.\d{4,9}\/[^\s\\\u0000-\u001f\u007f]+$/i;
export const maxCitationPage = 1000;
const bad = () => new ReaderError('invalid_upstream_response','The source returned an unexpected response.');
const mismatch = () => new ReaderError('identity_mismatch','The source returned a different or conflicting identifier.');
const now = () => new Date().toISOString();

function clip(value, max) {
  if (typeof value !== 'string') return null;
  const clean = value.replace(/\s+/g,' ').trim().slice(0,max).toWellFormed();
  return clean || null;
}

function doi(value) {
  if (typeof value !== 'string' || value.length > 200 || !doiPattern.test(value)) return null;
  const normalized = value.toLowerCase();
  if (normalized.split('/').some(part => !part || part === '.' || part === '..')) return null;
  return normalized;
}

function articleUrl(source, id) {
  return source && id
    ? `https://europepmc.org/article/${encodeURIComponent(source)}/${encodeURIComponent(id)}`
    : null;
}

function bibliographicItem(value, kind) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw bad();
  if (value.source !== undefined && value.source !== null &&
      (typeof value.source !== 'string' || !sourcePattern.test(value.source))) throw bad();
  if (value.id !== undefined && value.id !== null &&
      (typeof value.id !== 'string' || !idPattern.test(value.id))) throw bad();

  const source = value.source ?? null;
  const id = value.id ?? null;
  const title = clip(value.title,500);
  const authors = clip(value.authorString,1000);
  const journal = clip(value.journalTitle ?? value.journalAbbreviation,250);
  const year = Number.isSafeInteger(value.pubYear) && value.pubYear >= 1 && value.pubYear <= 9999
    ? value.pubYear : null;
  const volume = clip(value.volume,80);
  const issue = clip(value.issue,80);
  const pages = clip(value.pageInfo,120);
  const citationType = clip(value.citationType,160);
  const identifier = doi(value.doi);
  const missingFields = [];
  if (!source) missingFields.push('source');
  if (!id) missingFields.push('id');
  if (!title) missingFields.push('title');
  if (!authors) missingFields.push('authors');
  if (!journal) missingFields.push('journal');
  if (year === null) missingFields.push('year');

  const item = {
    source,
    id,
    source_url:articleUrl(source,id),
    doi:identifier,
    title,
    authors,
    journal,
    year,
    volume,
    issue,
    pages,
    citation_type:citationType,
    missing_fields:missingFields,
  };
  if (kind === 'references') {
    item.cited_order = Number.isSafeInteger(value.citedOrder) && value.citedOrder > 0
      ? value.citedOrder : null;
  } else {
    item.cited_by_count = Number.isSafeInteger(value.citedByCount) && value.citedByCount >= 0
      ? value.citedByCount : null;
  }
  return item;
}

function failure(error) {
  if (error instanceof ReaderError) {
    return {kind:error.kind,message:error.message,
      ...(error.upstreamStatus ? {upstream_status:error.upstreamStatus} : {})};
  }
  if (error?.name === 'AbortError' || error?.name === 'TimeoutError') {
    return {kind:'timeout',message:'The provider exceeded the time limit.'};
  }
  return {kind:'invalid_upstream_response',message:'The provider response could not be processed.'};
}

function errorResult(error, relation) {
  return {status:'error',provider:'europe_pmc',relation:relationLists[relation] ? relation : null,
    retrieved_at:now(),error:failure(error)};
}

export async function readEuropePmcRelations({source,id,kind,limit=8,page,signal}={}, request=getJson) {
  try {
    if (typeof source !== 'string' || !sourcePattern.test(source) ||
        typeof id !== 'string' || !idPattern.test(id) ||
        !Object.hasOwn(relationLists,kind) ||
        !Number.isSafeInteger(limit) || limit < 1 || limit > 8 ||
        (page !== undefined && (!Number.isSafeInteger(page) || page < 1 || page > maxCitationPage)) ||
        typeof request !== 'function') {
      throw new ReaderError('invalid_input','Supply a Europe PMC source, ID, relation kind, a limit from 1 to 8 and a page from 1 to 1000.');
    }

    const url = new URL(`${endpoint}/${encodeURIComponent(source)}/${encodeURIComponent(id)}/${kind}`);
    url.search = new URLSearchParams({format:'json',page:String(page??1),pageSize:String(limit)}).toString();
    const data = await request(url,{signal});
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw bad();

    const returnedRequest = data.request;
    if (returnedRequest !== undefined) {
      if (!returnedRequest || typeof returnedRequest !== 'object' || Array.isArray(returnedRequest)) throw bad();
      if ((returnedRequest.source !== undefined && returnedRequest.source !== source) ||
          (returnedRequest.id !== undefined && String(returnedRequest.id) !== id)) throw mismatch();
      if (page !== undefined) {
        // REST accepts one-based page values. These two modules echo different offset bases.
        const expectedOffset = kind === 'references' ? page : page - 1;
        if ((returnedRequest.offSet != null && String(returnedRequest.offSet) !== String(expectedOffset)) ||
            (returnedRequest.pageSize != null && String(returnedRequest.pageSize) !== String(limit))) throw bad();
      }
    }
    if (page > 1 && returnedRequest?.offSet == null) throw bad();

    const total = data.hitCount;
    const list = data[relationLists[kind]]?.[kind === 'references' ? 'reference' : 'citation'];
    if (!Number.isSafeInteger(total) || total < 0 || !Array.isArray(list)) throw bad();
    const start = ((page??1) - 1) * limit;
    const expectedCount = Math.max(0, Math.min(limit, total - start));
    if (list.length > expectedCount || (expectedCount === 0) !== (list.length === 0)) throw bad();

    const items = list.map(item => bibliographicItem(item,kind));
    const retrievedAt = now();
    const incomplete = total > items.length || items.some(item => item.missing_fields.length);
    return {
      status:items.length === 0 ? 'empty' : incomplete ? 'partial' : 'ok',
      provider:'europe_pmc',
      relation:kind,
      target:{source,id,source_url:articleUrl(source,id)},
      total,
      limit,
      returned_count:items.length,
      truncated:total > items.length,
      ...(page !== undefined ? {page,next_page:
        page < maxCitationPage && items.length === limit && start + items.length < total ? page + 1 : null} : {}),
      items,
      retrieved_at:retrievedAt,
    };
  } catch (error) {
    return errorResult(error,kind);
  }
}
