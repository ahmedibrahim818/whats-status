import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,writeFile,readFile,rm,stat} from 'node:fs/promises';
import {accessSync,chmodSync,constants} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,dirname,delimiter} from 'node:path';
import {createRequire} from 'node:module';
const require=createRequire(import.meta.url),run=promisify(execFile);
export const VIDEO_MAX_INPUT=25*1024*1024, MEDIA_MAX_OUTPUT=10*1024*1024, VIDEO_MAX_SECONDS=30;
const ffmpeg=process.env.FFMPEG_PATH||require.resolve('@defrex/ffmpeg-linux-x64/ffmpeg');
const ffprobe=process.env.FFPROBE_PATH||require.resolve('@ffprobe-installer/linux-x64/ffprobe');
if(!process.env.FFPROBE_PATH){try{accessSync(ffprobe,constants.X_OK);}catch{chmodSync(ffprobe,0o700);}}
// Baileys uses ffmpeg from PATH for generating video thumbnails.
process.env.PATH=dirname(ffmpeg)+delimiter+(process.env.PATH||'');
const inputArgs=['-protocol_whitelist','file,pipe','-f','mov','-enable_drefs','0','-use_absolute_path','0'];
async function probe(file){
 const {stdout}=await run(ffprobe,['-v','error',...inputArgs,'-show_entries','format=duration:stream=codec_type,codec_name,width,height,pix_fmt,duration','-of','json',file],{timeout:15000,maxBuffer:256*1024});
 const info=JSON.parse(stdout),video=info.streams?.find(s=>s.codec_type==='video');
 const duration=Math.max(Number(info.format?.duration)||0,...(info.streams||[]).map(s=>Number(s.duration)||0));
 if(!video||!Number.isFinite(duration)||duration<=0||duration>VIDEO_MAX_SECONDS+0.05||!video.width||!video.height||video.width*video.height>8294400)throw new Error('VIDEO_INVALID');
 return {video,duration,audio:info.streams?.find(s=>s.codec_type==='audio')};
}
export async function normalizeVideo(buffer){
 if(buffer.length>VIDEO_MAX_INPUT||buffer.length<16||buffer.toString('ascii',4,8)!=='ftyp')throw new Error('اختر فيديو MP4 صالحًا، حتى 25 ميجابايت.');
 const dir=await mkdtemp(join(tmpdir(),'status-video-')),input=join(dir,'input.mp4'),output=join(dir,'output.mp4');
 try{
  await writeFile(input,buffer,{mode:0o600});
  let info;try{info=await probe(input);}catch{throw new Error('الفيديو غير صالح أو أطول من 30 ثانية أو دقته أكبر من 4K.');}
  const compress=buffer.length>MEDIA_MAX_OUTPUT-128*1024||info.video.codec_name!=='h264'||info.video.pix_fmt!=='yuv420p'||Math.max(info.video.width,info.video.height)>1280||(info.audio&&info.audio.codec_name!=='aac');
  const encoding=compress?['-vf','scale=1280:1280:force_original_aspect_ratio=decrease:force_divisible_by=2','-c:v','libx264','-pix_fmt','yuv420p','-preset','ultrafast','-threads','1','-b:v','2100k','-maxrate','2200k','-bufsize','2200k','-c:a','aac','-b:a','96k']:['-c','copy'];
  try{
   await run(ffmpeg,['-v','error','-nostdin','-y','-threads','1',...inputArgs,'-i',input,'-map','0:v:0','-map','0:a:0?','-map_metadata','-1','-map_chapters','-1',...encoding,'-movflags','+faststart',output],{timeout:120000,maxBuffer:256*1024});
   const out=await probe(output),size=(await stat(output)).size;
   if(size>MEDIA_MAX_OUTPUT||out.video.codec_name!=='h264'||out.video.pix_fmt!=='yuv420p'||Math.abs(out.duration-info.duration)>0.5)throw new Error('Invalid output');
   return await readFile(output);
  }catch{throw new Error('تعذر تجهيز الفيديو ضمن 10 ميجابايت. جرّب فيديو أقصر أو أقل جودة.');}
 }finally{await rm(dir,{recursive:true,force:true});}
}
