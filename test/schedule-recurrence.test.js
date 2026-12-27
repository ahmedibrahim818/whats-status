import test from 'node:test';
import assert from 'node:assert/strict';
import { DateTime } from 'luxon';
import { Scheduler, occurrences, validatePost } from '../src/scheduler.js';
import { Store } from '../src/store.js';

const zone='Africa/Cairo';
const base={id:'post-a',title:'Example',times:['10:00','18:00'],caption:'',enabled:true,timezone:zone,updatedAt:'2026-12-20T00:00:00Z'};
const at=(date,time='10:00:20')=>DateTime.fromISO(date+'T'+time,{zone});
test('legacy schedules remain daily; once schedules occur only on the selected local date',()=>{
 assert.equal(occurrences(base,at('2026-12-27')).filter(o=>o.due.toISODate()==='2026-12-27').length,1);
 const once={...base,scheduleMode:'once',scheduleDate:'2026-12-27'};
 assert.equal(occurrences(once,at('2026-12-26')).length,0);
 assert.deepEqual(occurrences(once,at('2026-12-27','18:00:30')).map(o=>o.slot),['post-a:2026-12-27:10:00','post-a:2026-12-27:18:00']);
 assert.equal(occurrences(once,at('2027-01-03')).length,0);
});
test('weekly repeats on the chosen weekday from the selected date, not before or on other days',()=>{
 const weekly={...base,scheduleMode:'weekly',scheduleDate:'2026-12-27'};
 for(const date of ['2026-12-20','2026-12-26','2026-12-29','2027-01-04'])assert.equal(occurrences(weekly,at(date,'20:00:00')).filter(o=>o.due.toISODate()===date).length,0);
 for(const date of ['2026-12-27','2027-01-03','2027-01-10'])assert.equal(occurrences(weekly,at(date,'18:00:30')).filter(o=>o.due.toISODate()===date).length,2);
});
test('weekly recurrence keeps Cairo local time through DST changes',()=>{
 const weekly={...base,scheduleMode:'weekly',scheduleDate:'2026-04-19',updatedAt:'2026-04-01T00:00:00Z',times:['10:00']};
 assert.equal(occurrences(weekly,at('2026-04-19'))[0].due.offset,120);
 assert.equal(occurrences(weekly,at('2026-04-26'))[0].due.offset,180);
});
test('validate and persist all modes; reject malformed date and unknown recurrence',t=>{
 const {times,caption,enabled,title}=base,body={times,caption,enabled,title};
 assert.equal(validatePost(body).scheduleMode,'daily');
 assert.throws(()=>validatePost({...body,scheduleMode:'weekly'}));
 assert.throws(()=>validatePost({...body,scheduleMode:'once',scheduleDate:'2026-02-30'}));
 assert.throws(()=>validatePost({...body,scheduleMode:'monthly'}));
 const store=new Store(':memory:');t.after(()=>store.close());store.putImage('a.jpg',new Uint8Array([1,2,3]));store.saveAudience(['201000000000@s.whatsapp.net'],0);
 const weekly=store.upsertPost({...validatePost({...body,scheduleMode:'weekly',scheduleDate:'2026-12-27'}),id:'weekly',image:'a.jpg'},0);
 assert.equal(store.settings().posts[0].scheduleMode,'weekly');assert.equal(weekly.scheduleDate,'2026-12-27');
 const paused=store.changePost('weekly',weekly.revision,'enabled',false);assert.equal(paused.scheduleMode,'weekly');assert.equal(paused.scheduleDate,'2026-12-27');
});
test('simulated scheduled sends: daily, weekly, once run independently without duplicate claims',async t=>{
 const store=new Store(':memory:');t.after(()=>store.close());store.putImage('a.jpg',new Uint8Array([1,2,3]));store.saveAudience(['201000000000@s.whatsapp.net'],0);
 for(const mode of ['daily','once','weekly'])store.upsertPost({...base,id:mode, times:['10:00'], image:'a.jpg',scheduleMode:mode,scheduleDate:mode==='daily'?null:'2026-12-27'},0);
 store.save({...store.settings(),audienceUpdatedAt:base.updatedAt,posts:store.settings().posts.map(p=>({...p,updatedAt:base.updatedAt}))});
 const sent=[],connector={connected:()=>true,publish:async p=>{sent.push(p.id);return{id:p.id,demo:true};}};
 for(const date of ['2026-12-27','2026-12-28','2027-01-03']){const now=at(date);await new Scheduler(store,connector).tick(now);await new Scheduler(store,connector).tick(now.plus({seconds:15}));}
 assert.deepEqual(sent,['daily','once','weekly','daily','daily','weekly']);assert.equal(store.runs().filter(r=>r.state==='simulated').length,6);
});
