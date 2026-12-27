import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {Ledger} from '../cloudflare/ledger.js';
test('connected heartbeat restores persistent linked marker when credentials emit no new update',()=>{
 const db=new DatabaseSync(':memory:');const sql={exec(query,...args){const st=db.prepare(query);return st.columns().length?{toArray:()=>st.all(...args),[Symbol.iterator]:function*(){yield*st.all(...args);}}:(st.run(...args),{toArray:()=>[]});}};
 const ledger=new Ledger(sql,fn=>fn());ledger.putDoc('epoch','current');ledger.putDoc('linked',false);
 ledger.dispatch('view',[{state:'connected'}],'current');assert.equal(ledger.doc('linked'),true);
 ledger.dispatch('view',[{state:'reconnecting'}],'current');assert.equal(ledger.doc('linked'),true);
 ledger.dispatch('linked',[false],'current');ledger.dispatch('view',[{state:'logged_out'}],'current');assert.equal(ledger.doc('linked'),false);db.close();
});
