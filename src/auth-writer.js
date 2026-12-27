// Coalesce concurrent persistence requests while preserving durable write order.
// Values are already serialized by the established auth adapter.
export function authWriter(sendRows,maxRows=100){
 let pending=[],scheduled=false,chain=Promise.resolve(),last=Promise.resolve();
 function enqueue(entry){
  const result=new Promise((resolve,reject)=>pending.push({...entry,resolve,reject}));last=result;
  if(!scheduled){scheduled=true;queueMicrotask(()=>{
   const batch=pending;pending=[];scheduled=false;
   const work=chain.then(async()=>{
    let rows=[];
    const flush=async()=>{for(let i=0;i<rows.length;i+=maxRows)await sendRows(rows.slice(i,i+maxRows));rows=[];};
    for(const item of batch){if(item.operation){await flush();await item.operation();}else for(const row of item.rows)rows.push(row);}await flush();
   });
   chain=work.catch(()=>{});work.then(()=>batch.forEach(x=>x.resolve()),error=>batch.forEach(x=>x.reject(error)));
  });}
  return result;
 }
 return{rows:rows=>enqueue({rows}),operation:operation=>enqueue({operation}),wait:()=>last};
}
