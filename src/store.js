import { DatabaseSync } from 'node:sqlite';
import { randomUUID } from 'node:crypto';
import { Ledger } from '../cloudflare/ledger.js';
// Local and Cloudflare storage share the same collection and migration rules.
export class Store extends Ledger {
  constructor(path) {
    const db=new DatabaseSync(path);
    db.exec('PRAGMA journal_mode=WAL; PRAGMA busy_timeout=5000;');
    const sql={exec(query,...args){
      const stmt=db.prepare(query),values=args.map(v=>v instanceof ArrayBuffer?new Uint8Array(v):v);
      if(stmt.columns().length)return{toArray:()=>stmt.all(...values)};
      stmt.run(...values);return{toArray:()=>[]};
    }};
    const transaction=fn=>{db.exec('BEGIN IMMEDIATE');try{const value=fn();db.exec('COMMIT');return value;}catch(e){db.exec('ROLLBACK');throw e;}};
    super(sql,transaction);this.db=db;this.recover(randomUUID());
  }
  settings(){return this.config();}
  close(){this.db.close();}
}
