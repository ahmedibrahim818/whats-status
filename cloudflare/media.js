// Existing JPG keys and the /image endpoint remain compatible with old schedules.
export const mediaType=name=>name?.endsWith('.mp4')?'video/mp4':'image/jpeg';
export function mediaResponse(bytes,name,range,headers={}){
 const size=bytes.byteLength,h={...headers,'Content-Type':mediaType(name),'Accept-Ranges':'bytes'};
 if(!range)return new Response(bytes,{headers:{...h,'Content-Length':String(size)}});
 const match=/^bytes=(\d*)-(\d*)$/.exec(range);
 let start=0,end=size-1;
 if(match&&(match[1]||match[2])){
  if(!match[1])start=Math.max(0,size-Number(match[2]));
  else {start=Number(match[1]);if(match[2])end=Math.min(end,Number(match[2]));}
 }else start=size;
 if(!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>=size||end<start)return new Response(null,{status:416,headers:{...h,'Content-Range':'bytes */'+size}});
 return new Response(bytes.subarray(start,end+1),{status:206,headers:{...h,'Content-Length':String(end-start+1),'Content-Range':`bytes ${start}-${end}/${size}`}});
}
