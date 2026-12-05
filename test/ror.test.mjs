import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ReaderError } from '../network.mjs';
import { searchResearchOrganizations } from '../ror.mjs';

const item={id:'https://ror.org/012345678',status:'active',
  names:[{types:['alias'],value:'Synthetic alias'},{types:['ror_display'],value:'Synthetic Institute'}],
  types:['education'],locations:[{geonames_details:{name:'Example City',country_code:'JP'}}]};

test('ROR produces unverified name candidates and validates an exact organization lookup',async()=>{
  const query=`Synthetic's "Institute"`;
  const search=await searchResearchOrganizations({query,limit:2},async url=>{
    assert.equal(url.origin,'https://api.ror.org');
    assert.equal(url.pathname,'/v2/organizations');
    assert.equal(url.searchParams.get('query'),JSON.stringify(query));
    return {number_of_results:2,items:[item]};
  });
  assert.equal(search.status,'partial');
  assert.equal(search.identity_verified,false);
  assert.equal(search.records[0].name,'Synthetic Institute');
  assert.deepEqual(search.records[0].locations,[{city:'Example City',country_code:'JP'}]);
  const exact=await searchResearchOrganizations({query:item.id},async url=>{
    assert.equal(url.pathname,'/v2/organizations/012345678');
    return {...item,status:'inactive'};
  });
  assert.equal(exact.coverage,'exact_ror_id');
  assert.equal(exact.records[0].status,'inactive');
  await assert.rejects(searchResearchOrganizations({query:'012345679'},async()=>item),{kind:'identity_mismatch'});
  assert.equal((await searchResearchOrganizations({query:'Synthetic',limit:1},async()=>({number_of_results:0,items:[]}))).status,'empty');
  await assert.rejects(searchResearchOrganizations({query:'Synthetic'},async()=>{throw new ReaderError('rate_limited','Rate limit',429);}),
    {kind:'rate_limited',upstreamStatus:429});
});
