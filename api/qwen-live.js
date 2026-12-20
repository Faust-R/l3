// Server-only WebSocket bridge for Qwen3 ASR Flash Realtime.
// Holds the DASHSCOPE_API_KEY only in Vercel; browser first authenticates using LINGUA_ACCESS_CODE.
// Independent of the PeerJS/WebRTC camera+audio call. No audio/transcript logging.
import { createServer } from 'node:http';
import { createHash, timingSafeEqual } from 'node:crypto';
import { WebSocket, WebSocketServer } from 'ws';

export const config={maxDuration:300};
const server=createServer((request,response)=>{
 response.writeHead(426,{'content-type':'application/json','cache-control':'no-store'});
 response.end(JSON.stringify({error:'websocket-required'}));
});
const wss=new WebSocketServer({server,maxPayload:8192,perMessageDeflate:false});
const LIVE_MODEL='qwen3-asr-flash-realtime';
const allowed=new Set(['ru','vi','en']);
const safeEqual=(a,b)=>{const aHash=createHash('sha256').update(a).digest(),bHash=createHash('sha256').update(b).digest();return timingSafeEqual(aHash,bHash);};
function qwenWsUrl(){
 const id=String(process.env.DASHSCOPE_WORKSPACE_ID||'').trim();
 const host=/^[a-zA-Z0-9_-]{1,100}$/.test(id)?id+'.ap-southeast-1.maas.aliyuncs.com':'dashscope-intl.aliyuncs.com';
 return 'wss://'+host+'/api-ws/v1/realtime?model='+encodeURIComponent(LIVE_MODEL);
}
wss.on('connection',(client,req)=>{
 // A valid access code is still required: a third-party WebSocket cannot use the Qwen key.
 const origin=req.headers.origin||'';
 if(origin){let host='';try{host=new URL(origin).host.toLowerCase();}catch{}if(host!==String(req.headers.host||'').toLowerCase()){client.close(1008,'origin');return;}}
 let upstream=null,authed=false,ready=false,closed=false;
 const safeSend=m=>{if(client.readyState===WebSocket.OPEN)client.send(JSON.stringify(m));};
 const reject=code=>{safeSend({type:'error',code});cleanup();};
 const cleanup=()=>{if(closed)return;closed=true;clearTimeout(authTimer);clearTimeout(maxTimer);if(upstream){upstream.removeAllListeners();try{upstream.close();}catch{}upstream=null;}try{client.close();}catch{}};
 const authTimer=setTimeout(()=>reject('access'),8000);
 const maxTimer=setTimeout(()=>reject('connection'),240000); // rotate before Vercel's 300-s limit
 client.on('message',(data,binary)=>{
  if(closed)return;
  if(!authed){
   if(binary||data.length>2048)return reject('access');
   let message;try{message=JSON.parse(String(data));}catch{return reject('access');}
   const code=String(message?.code||''),expected=process.env.LINGUA_ACCESS_CODE||'';
   if(!expected||!code||code.length>512||!safeEqual(code,expected))return reject('access');
   if(!process.env.DASHSCOPE_API_KEY)return reject('not-configured');
   const language=String(message?.language||'');if(language&&!allowed.has(language))return reject('language');
   authed=true;clearTimeout(authTimer);
   upstream=new WebSocket(qwenWsUrl(),{headers:{Authorization:'Bearer '+process.env.DASHSCOPE_API_KEY,'OpenAI-Beta':'realtime=v1'},perMessageDeflate:false,handshakeTimeout:12000,maxPayload:65536});
   upstream.on('open',()=>{
    const session={modalities:['text'],input_audio_format:'pcm',sample_rate:16000,turn_detection:{type:'server_vad',threshold:0.2,silence_duration_ms:400}};
    if(language)session.input_audio_transcription={language};
    upstream.send(JSON.stringify({event_id:'lingua-config',type:'session.update',session}));
   });
   upstream.on('message',payload=>{
    if(closed)return;let event;try{event=JSON.parse(String(payload));}catch{return;}
    if(event.type==='session.updated'){if(!ready){ready=true;safeSend({type:'ready'});}return;}
    if(event.type==='conversation.item.input_audio_transcription.completed'&&typeof event.transcript==='string'){
     safeSend({type:'transcript',text:event.transcript.slice(0,8000)});
    }
    if(event.type==='error')reject(['Unauthorized','InvalidApiKey'].includes(event.error?.code)?'auth':'provider');
   });
   upstream.on('error',()=>reject('connection'));
   upstream.on('close',()=>reject('connection'));
   return;
  }
  if(!ready||!binary||data.length<2||data.length>8192||!upstream||upstream.readyState!==WebSocket.OPEN)return;
  if(upstream.bufferedAmount>128000)return; // avoid runaway memory use on slow uplinks
  upstream.send(JSON.stringify({event_id:'pcm',type:'input_audio_buffer.append',audio:Buffer.from(data).toString('base64')}));
 });
 client.on('close',cleanup);client.on('error',cleanup);
});
export default server;
