import test from 'node:test';
import assert from 'node:assert/strict';
import {DateTime} from 'luxon';
import {validatePrayer,prayerOccurrences,chooseDaily} from '../src/schedule-options.js';
import {validatePost} from '../src/scheduler.js';
const prayer={prayers:['Isha'],offset:90,timezone:'Africa/Cairo',method:5,location:{kind:'city',city:'Alexandria',country:'Egypt'}};
test('prayer validation and old scheduling compatibility',()=>{
 assert.throws(()=>validatePrayer({...prayer,offset:-1}));assert.throws(()=>validatePrayer({...prayer,location:{kind:'coordinates',latitude:91,longitude:0}}));
 assert.equal(validatePost({times:['10:00'],caption:'',enabled:false}).scheduleMode,'daily');
 assert.equal(validatePost({times:['10:00'],caption:'',enabled:false,scheduleMode:'prayer',prayer}).prayer.offset,90);
});
test('prayer after midnight retains original prayer day and stable slot',async()=>{
 const now=DateTime.fromISO('2026-12-28T00:35:00',{zone:'Africa/Cairo'}),post={id:'p',updatedAt:'2026-12-26T00:00:00Z',prayer};
 const fetcher=async url=>({ok:true,json:async()=>({code:200,data:{date:{gregorian:{date:url.includes('27-12')?'27-12-2026':'28-12-2026'}},timings:{Isha:'23:00'}}})});
 const due=await prayerOccurrences(post,now,fetcher);assert.equal(due.length,1);assert.equal(due[0].due.toFormat('HH:mm'),'00:30');assert.equal(due[0].slot,'p:prayer:2026-12-27:Isha');
});
test('random group keeps selected image and caption together and excludes archived media',()=>{
 const pool=[{id:'a',image:'a.jpg',caption:'A'},{id:'b',image:'b.jpg',caption:'B'}],group={id:'group',randomPostIds:['a','b']};
 const selected=chooseDaily(group,pool,'2026-12-27');assert.deepEqual(chooseDaily(group,pool,'2026-12-27'),selected);assert.equal(selected.caption,selected.id.toUpperCase());
 assert.equal(chooseDaily(group,pool.map(p=>({...p,archived:true})),'2026-12-27'),null);
});
