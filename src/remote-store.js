export class Bridge {
  constructor(base = process.env.STATE_BRIDGE_URL || 'http://status.internal', epoch = process.env.STATE_EPOCH) { this.base=base;this.epoch=epoch; }
  async request(path,options={}) {
    const response=await fetch(this.base+path,{...options,headers:{'X-State-Epoch':this.epoch,...options.headers},signal:AbortSignal.timeout(20000)});
    if(!response.ok){const error=new Error(response.status===409?'CONFLICT':'Durable storage unavailable');error.status=response.status;throw error;}
    return response;
  }
  async call(method,...args){const response=await this.request('/rpc',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({method,args})});return response.json();}
}
export class RemoteStore {
  remote=true;
  constructor(bridge=new Bridge()){this.bridge=bridge;}
  async init(){await this.bridge.call('recover');}
  trialConfig(){return this.bridge.call('trialConfig');}
  settings(){return this.bridge.call('config');}
  save(value,expectedRevision){return this.bridge.call('save',value,expectedRevision);}
  followPhonePrivacy(revision){return this.bridge.call('followPhonePrivacy',revision);}
  savePrivacy(policy,revision){return this.bridge.call('savePrivacy',policy,revision);}
  canPublish(){return this.bridge.call('canPublish');}
  saveAudience(audience,revision){return this.bridge.call('saveAudience',audience,revision);}
  upsertPost(post,revision){return this.bridge.call('upsertPost',post,revision);}
  changePost(...args){return this.bridge.call('changePost',...args);}
  pauseAll(){return this.bridge.call('pauseAll');}
  disableAccount(){return this.bridge.call('disableAccount');}
  contacts(){return this.bridge.call('contacts');}
  addContacts(items){return this.bridge.call('addContacts',items);}
  approvePhonebook(items,revision,report){return this.bridge.call('approvePhonebook',items,revision,report);}
  clearContacts(){return this.bridge.call('clearContacts');}
  claim(...args){return this.bridge.call('claim',...args);}
  progress(...args){return this.bridge.call('progress',...args);}
  finish(...args){return this.bridge.call('finish',...args);}
  runs(){return this.bridge.call('runs');}
  sessionGet(token){return this.bridge.call('sessionGet',token);}
  sessionCreate(token,expires){return this.bridge.call('sessionCreate',token,expires);}
  sessionDelete(token){return this.bridge.call('sessionDelete',token);}
  async putImage(name,buffer){await this.bridge.request('/images/'+name,{method:'PUT',body:buffer});}
  async getImage(name){return Buffer.from(await(await this.bridge.request('/images/'+name)).arrayBuffer());}
  async deleteImage(name){await this.bridge.request('/images/'+name,{method:'DELETE'});}
  view(value){return this.bridge.call('view',value);}
  close(){}
}
