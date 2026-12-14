import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {forCodex} from './catalog.mjs';

const bootstrap=JSON.parse(await readFile(new URL('../tool-catalog.json',import.meta.url),'utf8')).tools;
assert.deepEqual(forCodex(bootstrap),bootstrap);
const rate=' 共享 5 QPS。见 agent_guide.query_rate_limits。按 retry_after_ms 等待。';
const schema={type:'object',properties:{action:{enum:['read','save']},id:{type:'string'},note:{type:'string'}},
  required:['action'],additionalProperties:false};
const rule={if:{properties:{action:{const:'save'}}},then:{required:['id']},else:{required:['note']}};
const alt={type:'object',properties:{uri:{type:'string'},code:{type:'string'}},anyOf:[{required:['uri']},{required:['code']}]};
const sample=[
  ...bootstrap.map(t=>({...t,description:t.description+rate})),
  {name:'example_one',description:'按键查询。',inputSchema:{...schema,allOf:[rule]}},
  {name:'example_many',description:'按键查询。支持批量。返回字段 items。'+rate,
   inputSchema:{...schema,allOf:[rule,{if:{properties:{action:{const:'read'}}},then:{required:['note']}}]}},
  {name:'example_inner',inputSchema:{...schema,properties:{...schema.properties,values:{type:'array',items:alt}}}},
  {name:'existing_if',inputSchema:{...schema,if:{required:['id']},then:{required:['note']},allOf:[rule]}},
  {name:'complex',inputSchema:{...schema,allOf:[{required:['id']},rule]}},
  {name:'variants',inputSchema:{...schema,anyOf:[{properties:{id:{const:'a'}}},{properties:{id:{const:'b'}}}]}}
];
const original=structuredClone(sample);
const mapped=forCodex(sample);
assert.deepEqual(sample,original);
assert.deepEqual(forCodex(mapped),mapped);
assert.deepEqual(mapped.map(t=>t.name),sample.map(t=>t.name));
assert.equal(mapped[1].description,bootstrap[1].description+rate);
assert.equal(mapped[4].description,'按键查询。支持批量。返回字段 items。');
assert.deepEqual(mapped[3].inputSchema,{...schema,...rule});
assert.deepEqual(mapped[4].inputSchema,{...schema,if:{type:'object'},then:{allOf:sample[4].inputSchema.allOf}});
assert.deepEqual(mapped[5].inputSchema.properties.values.items.then,{anyOf:alt.anyOf});
assert.deepEqual(mapped.slice(6),sample.slice(6));
assert.deepEqual(forCodex([sample[4]])[0].description,sample[4].description);
const nearby=sample.map(t=>t.name==='polaris_source_status'?{...t,description:'不同说明。'}:t);
assert.equal(forCodex(nearby)[4].description,nearby[4].description);
console.log('PASS conditional schema compatibility, nested alternatives, unchanged fields, shared notes, and idempotency.');
