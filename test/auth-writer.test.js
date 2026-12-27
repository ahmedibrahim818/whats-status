import test from 'node:test';import assert from 'node:assert/strict';import {authWriter} from '../src/auth-writer.js';
test('concurrent auth writes are batched and readers wait for durable completion',async()=>{
 const batches=[];let release;const writer=authWriter(async rows=>{batches.push(rows);await new Promise(r=>release=r);});const writes=Array.from({length:30},(_,i)=>writer.rows([{type:'test',id:String(i),value:String(i)}]));let finished=false;const reading=writer.wait().then(()=>finished=true);await new Promise(r=>setImmediate(r));assert.equal(batches.length,1);assert.equal(batches[0].length,30);assert.equal(finished,false);release();await Promise.all(writes);await reading;assert.equal(finished,true);
});
test('operation barriers preserve ordering and writes remain bounded',async()=>{
 const calls=[],writer=authWriter(async rows=>calls.push(rows.map(r=>r.id)),2);await Promise.all([writer.rows([{id:'1'},{id:'2'},{id:'3'}]),writer.operation(async()=>calls.push('barrier')),writer.rows([{id:'4'}])]);assert.deepEqual(calls,[['1','2'],['3'],'barrier',['4']]);
});
test('auth storage errors propagate to all writers and readers',async()=>{
 const writer=authWriter(async()=>{throw new Error('storage offline');});const a=writer.rows([{id:'1'}]),b=writer.rows([{id:'2'}]);const results=await Promise.allSettled([a,b,writer.wait()]);assert.ok(results.every(r=>r.status==='rejected'));
});
