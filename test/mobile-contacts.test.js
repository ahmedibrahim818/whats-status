import test from 'node:test';import assert from 'node:assert/strict';
import {normalizePickedContacts} from '../src/contacts.js';
test('mobile selection normalizes Egyptian numbers and deduplicates aliases',()=>{
 const rows=normalizePickedContacts([{name:['A'],tel:['01000000001','+20 100 000 0001']}]);assert.equal(rows.length,1);assert.equal(rows[0].jid,'201000000001@s.whatsapp.net');
});
test('empty and invalid mobile contact snapshots are rejected',()=>{
 for(const input of [[],null,[{tel:['abc']}],[{tel:'01000000001'}]])assert.throws(()=>normalizePickedContacts(input));
});
