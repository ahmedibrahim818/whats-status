import test from 'node:test';import assert from 'node:assert/strict';import {Store} from '../src/store.js';
test('watchdog detects stale sends and progress never overwrites terminal outcomes',t=>{
 const store=new Store(':memory:');t.after(()=>store.close());const id=store.claim('watchdog','2026-12-25T00:00:00Z');store.progress(id,'uploading','test-id');let run=store.runs()[0];assert.equal(run.message_id,'test-id');assert.equal(store.staleSending(Date.parse(run.started)+239000),false);assert.equal(store.staleSending(Date.parse(run.started)+241000),true);store.finish(id,'uncertain','timeout');store.progress(id,'late phase');assert.equal(store.runs()[0].detail,'timeout');assert.equal(store.staleSending(Date.parse(run.started)+300000),false);
});
