import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as zhihu from '../zhihu-answers.mjs';

const config={enabled:true,accessSecret:'synthetic-fixture'};
const args={question:'https://www.zhihu.com/question/123',limit:5};

test('Zhihu requires an exact public question URL and explicit server opt-in',async()=>{
  const fetchPage=async()=>assert.fail('unexpected metered request');
  await assert.rejects(zhihu.listZhihuQuestionAnswers(args,{enabled:false,accessSecret:config.accessSecret,fetchPage}),{kind:'not_configured'});
  await assert.rejects(zhihu.listZhihuQuestionAnswers({...args,question:'https://zhihu.com.example/question/123'},{...config,fetchPage}),{kind:'invalid_input'});
});

test('Zhihu preserves a bounded question observation through filtered and mismatched answer rows',async()=>{
  const page=await zhihu.listZhihuQuestionAnswers(args,{...config,fetchPage:async url=>{
    assert.equal(url.searchParams.get('QuestionUrl'),args.question);
    return {Code:0,Data:{Items:[
      {ContentType:'answer',ContentToken:'345',Url:args.question+'/answer/345?ref=fixture',Summary:'Synthetic summary'},
      {ContentType:'answer',ContentToken:'678',Url:'https://www.zhihu.com/question/789/answer/678'},
    ],Paging:{IsEnd:false,NextOffset:10,Totals:20}}};
  }});
  assert.equal(page.status,'partial');
  assert.equal(page.skipped.invalid,1);
  assert.deepEqual(page.items,[{answer_id:'345',source_url:args.question+'/answer/345'}]);
  assert.equal(page.next_offset,10);
  assert.equal(page.provider_reported_total,20);
});

test('Zhihu distinguishes throttling and a continuation without a provider offset',async()=>{
  await assert.rejects(zhihu.listZhihuQuestionAnswers(args,{...config,fetchPage:async()=>({Code:30001})}),{kind:'rate_limited'});
  await assert.rejects(zhihu.listZhihuQuestionAnswers(args,{...config,fetchPage:async()=>({Code:10001})}),{kind:'upstream_error'});
  const result=await zhihu.listZhihuQuestionAnswers(args,{...config,
    fetchPage:async()=>({Code:0,Data:{Items:[],Paging:{IsEnd:false}}}),
  });
  assert.equal(result.status,'partial');
  assert.equal(result.next_offset,null);
  assert.equal(result.paging,'continuation_unavailable');
});
