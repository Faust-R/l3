'use strict';
const $=id=>document.getElementById(id);
const languages=new Set([...$('language').options].map(x=>x.value));
let invitation=null;
try{const h=new URLSearchParams(location.hash.slice(1));if(h.has('call')){if(!/^lingua-[a-f0-9]{32}$/.test(h.get('call')||'')||!/^[a-f0-9]{64}$/.test(h.get('secret')||''))throw Error();invitation={id:h.get('call'),secret:h.get('secret')};}}catch{$('status').textContent='Приглашение повреждено. Попросите новую ссылку.';}
const guest=new URLSearchParams(location.hash.slice(1)).has('call');
function permanentRoom(){let saved;try{saved=JSON.parse(localStorage.getItem('lingua.permanent.room.v1')||'null');}catch{}if(saved&&/^lingua-[a-f0-9]{32}$/.test(saved.id)&&/^[a-f0-9]{64}$/.test(saved.secret))return saved;const value={id:'lingua-'+randomHex(16),secret:randomHex(32)};localStorage.setItem('lingua.permanent.room.v1',JSON.stringify(value));return value;}
async function shareInvitation(url){const data={title:'Lingua — видеозвонок',text:'Приглашаю на видеозвонок Lingua',url};if(navigator.share){try{await navigator.share(data);return true;}catch(e){if(e.name==='AbortError')return false;}}try{await navigator.clipboard.writeText(url);status('Ссылка скопирована. Отправьте её через мессенджер.');return true;}catch{status('Скопируйте ссылку приглашения и отправьте её собеседнику.');$('linkBox').hidden=false;$('inviteLink').hidden=false;$('copy').hidden=false;return false;}}
if(guest)$('language').value='vi';
let hostAudio=null;
let local=null,remote=null,peer=null,channel=null,call=null,expectedGuest=null,secret=null,authorized=false,connected=false,epoch=0;
let cameraFacing='user',cameraSwitching=false,cameraSwitchVersion=0;
let peerPrefs={consent:false,language:'en'},translationEnabled=true,aiEpoch=0,sessions=[],pendingConnections=new Set(),invitationTimer,callTimer,captionTimer,recoveryTimer;
let debugSeq=0;
function debug(stage,detail=''){
 const safe=String(detail).replace(/lingua-[a-f0-9]{32}/g,'[peer-id]').replace(/[a-f0-9]{64}/g,'[secret]').slice(0,110);
 const line=`DEBUG ${++debugSeq} · ${stage}${safe?' · '+safe:''}`;
 const el=$('debugLine');if(el)el.textContent=line;
 console.info('[Lingua]',line);
}
// ICE servers. STUN only discovers public addresses; when the two devices cannot reach each other
// directly (Wi-Fi client isolation, no NAT hairpinning, mobile CGNAT) only a TURN relay works.
// TURN credentials are short-lived and come from /api/turn (middleware.js → Cloudflare Realtime TURN);
// the Cloudflare API token never reaches the browser. STATIC_TURN_SERVERS is an optional manual fallback, e.g.
// {urls:['turn:turn.example.com:3478?transport=udp','turns:turn.example.com:443?transport=tcp'],username:'USER',credential:'PASSWORD'}
const STATIC_TURN_SERVERS=[];
const STUN_SERVERS=[{urls:['stun:stun.l.google.com:19302','stun:stun1.l.google.com:19302']}];
const FALLBACK_STUN=[{urls:'stun:stun.cloudflare.com:3478'}];
let iceServers=[...STUN_SERVERS,...FALLBACK_STUN,...STATIC_TURN_SERVERS];
let turnState=STATIC_TURN_SERVERS.length?'static':'loading',turnFetchedAt=0,turnRefreshMs=2*3600*1000,turnLoading=null;
function hasTurn(){return iceServers.some(s=>[].concat(s.urls).some(u=>/^turns?:/i.test(String(u))));}
function loadTurn(){
 if(turnLoading)return turnLoading;
 turnLoading=(async()=>{
  const ctrl=new AbortController(),timer=setTimeout(()=>ctrl.abort(),6000);
  try{
   const r=await fetch('/api/turn',{cache:'no-store',credentials:'same-origin',signal:ctrl.signal});
   const body=await r.json().catch(()=>({}));
   if(!r.ok||!Array.isArray(body.iceServers))throw Error(String(body.error||'http-'+r.status));
   const fetched=body.iceServers.filter(s=>s&&s.urls&&[].concat(s.urls).length);
   iceServers=[...STUN_SERVERS,...fetched,...STATIC_TURN_SERVERS];
   turnFetchedAt=Date.now();
   if(Number(body.ttl)>0)turnRefreshMs=Math.min(2*3600*1000,Number(body.ttl)*1000/3);
   turnState=hasTurn()?'cloudflare':'none-in-response';
  }catch(e){
   turnState=(STATIC_TURN_SERVERS.length?'static, ':'')+'no ('+String(e?.name==='AbortError'?'timeout':e?.message||'error').slice(0,40)+')';
  }finally{clearTimeout(timer);turnLoading=null;}
  // PeerJS reads peer.options.config for every new RTCPeerConnection, so fresh credentials apply without a new Peer.
  if(peer&&!peer.destroyed&&peer.options?.config)peer.options.config.iceServers=iceServers;
  debug('turn',turnState);updateDiagnostics();
 })();
 return turnLoading;
}
// The organiser's page stays open for a long time: refresh TURN credentials well before they expire.
function turnStale(){return !turnFetchedAt||Date.now()-turnFetchedAt>turnRefreshMs;}
setInterval(()=>{if(peer&&!peer.destroyed&&turnStale())loadTurn();},60*1000);
// iOS pauses timers in the background; check again as soon as the page is visible.
document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible'&&peer&&!peer.destroyed&&turnStale())loadTurn();});
// Diagnostic switch: add "&relay=1" (guest) or "#relay=1" (host) to the address to allow only TURN relay paths.
const RELAY_ONLY=new URLSearchParams(location.hash.slice(1)).get('relay')==='1';
// Live diagnostics. These values are intentionally free of peer IDs, IP addresses, tokens and API keys.
const diagnostics={peer:'idle',data:'idle',ice:'n/a',signal:'n/a',cand:'',fail:''};
const monitoredConnections=new WeakSet(),transportWatches=new WeakMap();
let watchedConnection=null;
function updateDiagnostics(changes={}){
 Object.assign(diagnostics,changes);
 const peerEl=$('debugPeerData'),rtcEl=$('debugRtc'),candEl=$('debugIce'),failEl=$('debugIceFail');
 if(peerEl)peerEl.textContent=`PEER: ${diagnostics.peer} · DATA: ${diagnostics.data}${RELAY_ONLY?' · RELAY-ONLY':''}`;
 if(rtcEl)rtcEl.textContent=`ICE: ${diagnostics.ice} · SIGNAL: ${diagnostics.signal} · TURN: ${turnState}`;
 if(candEl){candEl.textContent=diagnostics.cand;candEl.hidden=!diagnostics.cand;}
 if(failEl){failEl.textContent=diagnostics.fail;failEl.hidden=!diagnostics.fail;}
}
function addressKind(a){if(!a)return 'hidden';if(/\.local$/i.test(a))return 'mdns';if(a.includes(':'))return 'v6';return 'v4';}
function countSdpCandidates(sdp,into){
 for(const line of String(sdp||'').split(/\r?\n/)){
  if(!line.startsWith('a=candidate:'))continue;
  const p=line.split(' '),typ=p[p.indexOf('typ')+1]||'?';
  into[`${typ}/${(p[2]||'?').toLowerCase()}/${addressKind(p[4])}`]=(into[`${typ}/${(p[2]||'?').toLowerCase()}/${addressKind(p[4])}`]||0)+1;
 }
}
// Summarises candidate types, transport, address kind (v4/v6/mdns) and candidate-pair states. No addresses are shown.
async function iceSummary(rtc){
 const fromStats={local:{},remote:{}},fromSdp={local:{},remote:{}},pairs={};let selected=false;
 const add=(o,k)=>{o[k]=(o[k]||0)+1;};
 try{(await rtc.getStats()).forEach(s=>{
  if(s.type==='local-candidate'||s.type==='remote-candidate')add(fromStats[s.type==='local-candidate'?'local':'remote'],`${s.candidateType||'?'}/${(s.protocol||'?').toLowerCase()}/${addressKind(s.address||s.ip)}`);
  else if(s.type==='candidate-pair'){add(pairs,s.state||'?');if(s.state==='succeeded'&&s.nominated)selected=true;}
 });}catch{}
 countSdpCandidates(rtc.localDescription?.sdp,fromSdp.local);countSdpCandidates(rtc.remoteDescription?.sdp,fromSdp.remote);
 const total=o=>Object.values(o).reduce((a,b)=>a+b,0);
 const best=k=>total(fromStats[k])>=total(fromSdp[k])?fromStats[k]:fromSdp[k];
 const fmt=o=>Object.entries(o).map(([k,v])=>v>1?k+'×'+v:k).join(' ')||'none';
 return `L: ${fmt(best('local'))} | R: ${fmt(best('remote'))} | PAIRS: ${fmt(pairs)} | GATHER: ${rtc.iceGatheringState}${selected?' | SELECTED':''}`;
}
function transportFail(c,reason){transportWatches.get(c)?.fail(reason);}
function watchDataTransport(c,tag){
 if(!c||monitoredConnections.has(c))return;
 monitoredConnections.add(c);watchedConnection=c;
 const mine=()=>watchedConnection===c;
 updateDiagnostics({data:'connecting',ice:'pending',signal:'pending',cand:''});
 const started=Date.now();let rtc=null,poll=null,done=false,opened=false,last='';
 const snap=async()=>{
  if(!rtc||rtc.signalingState==='closed')return;
  const text=await iceSummary(rtc);if(rtc.signalingState==='closed')return;
  last=`${rtc.iceConnectionState} · ${text}`;
  if(mine())updateDiagnostics({cand:'CAND '+text});
  console.info('[Lingua] ICE',tag,last);
 };
 const stop=()=>{done=true;clearInterval(poll);};
 let failed=false;
 const fail=reason=>{
  if(failed)return;failed=true;
  if(!opened&&last)updateDiagnostics({fail:`LAST FAIL (${tag}, ${reason}, ${Math.round((Date.now()-started)/1000)}s): ${last}`});
  stop();
 };
 transportWatches.set(c,{fail});
 const attach=()=>{
  if(done)return;
  rtc=c.peerConnection;
  if(!rtc){if(Date.now()-started<15000)setTimeout(attach,200);else if(mine())updateDiagnostics({ice:'not-created',signal:'not-created'});return;}
  const state=()=>{
   if(!mine())return;
   const ice=rtc.iceConnectionState||'unknown';
   // PeerJS closes the connection inside its own "failed" handler; keep "failed" visible instead of "closed".
   if(ice==='closed'&&diagnostics.ice==='failed')return;
   updateDiagnostics({ice,signal:rtc.signalingState||'unknown'});
  };
  state();
  for(const ev of ['iceconnectionstatechange','signalingstatechange','connectionstatechange','icegatheringstatechange'])rtc.addEventListener(ev,()=>{state();snap();});
  poll=setInterval(()=>{if(done||rtc.signalingState==='closed'||Date.now()-started>120000){stop();return;}snap();},1500);
  snap();
 };
 attach();
 c.on('open',()=>{opened=true;if(mine())updateDiagnostics({data:'open',fail:''});snap().finally(stop);});
 c.on('error',e=>{
  const type=e?.type||'unknown';
  if(mine())updateDiagnostics({data:'error',...(type==='negotiation-failed'?{ice:'failed'}:{})});
  fail(type);
 });
 c.on('close',()=>{if(mine())updateDiagnostics({data:'closed'});fail('closed');});
}
function status(t){$('status').textContent=t;}
function aiStatus(t){$('aiStatus').textContent=t;if(!guest)send({type:'ai-status',text:t});}
function send(m){if(channel?.open)channel.send(m);}
function randomHex(n){return [...crypto.getRandomValues(new Uint8Array(n))].map(v=>v.toString(16).padStart(2,'0')).join('');}
// Captions start automatically in a video call: speaking in the call means agreeing to voice processing (see the privacy note).
function prefs(){return {language:$('language').value,consent:true};}
function validPrefs(m){return !!m&&languages.has(m.language)&&typeof m.consent==='boolean';}
let joinAttempt=0;
let dataRetryTimer=null,signalRetryTimer=null,hostConnectionTimer=null;
let dataAttempt=0;
const MAX_DATA_ATTEMPTS=3;
const DATA_NEGOTIATION_TIMEOUT=32000;
let retryGeneration=0;
// The organiser may be briefly offline (e.g. iOS suspends Safari while the link is sent via WhatsApp).
// "peer-unavailable" therefore does not consume a WebRTC attempt; it has its own, longer budget.
const MAX_HOST_MISSING=24;
let hostMissing=0,signalAttempts=0;
function clearConnectionTimers(){clearTimeout(dataRetryTimer);clearTimeout(signalRetryTimer);signalRetryTimer=null;clearTimeout(hostConnectionTimer);}
function peerOnline(p){return !!(p&&!p.destroyed&&!p.disconnected&&p.open);}
// One reconnect schedule per Peer; repeated "disconnected" events do not restart the counter.
function signalReconnect(p){
 if(peer!==p||p.destroyed||signalRetryTimer)return;
 const delay=signalAttempts?Math.min(2500*signalAttempts,10000):1200;
 signalRetryTimer=setTimeout(()=>{
  signalRetryTimer=null;
  if(peer!==p||p.destroyed||peerOnline(p))return;
  if(++signalAttempts>6){debug('peer:reconnect-exhausted');status('Нет связи с сервером PeerJS. Обновите страницу, сохранив прежнюю ссылку.');return;}
  debug('peer:reconnect',String(signalAttempts));if(!authorized)status('Восстанавливаем связь с сервером PeerJS…');
  try{if(p.disconnected)p.reconnect();}catch(e){debug('peer:reconnect-error',e?.type||e?.message||'unknown');}
  signalReconnect(p);
 },delay);
}
// iOS often drops the signaling socket while Safari is in the background; reconnect as soon as the page is visible again.
document.addEventListener('visibilitychange',()=>{
 if(document.visibilityState!=='visible'||!peer||peer.destroyed)return;
 if(!peerOnline(peer)){debug('page:visible-reconnect');signalAttempts=0;clearTimeout(signalRetryTimer);signalRetryTimer=null;try{if(peer.disconnected)peer.reconnect();}catch{}signalReconnect(peer);}
});
function guestDataConnect(p){
 if(!guest||peer!==p||p.destroyed||authorized||connected)return;
 if(!peerOnline(p)){debug('guest:waiting-peer');signalReconnect(p);dataRetryTimer=setTimeout(()=>guestDataConnect(p),3000);return;}
 if(dataAttempt>=MAX_DATA_ATTEMPTS){
  debug('guest:attempts-exhausted');updateDiagnostics({data:'timeout'});
  status(hasTurn()?'Не удалось установить соединение WebRTC даже через TURN. Проверьте настройки TURN-сервера.':'Устройства не смогли соединиться напрямую. Для этой сети нужен TURN-сервер.');
  return;
 }
 dataAttempt++;
 const attemptNo=dataAttempt;
 const generation=++retryGeneration;
 clearTimeout(dataRetryTimer);
 // Crucial: never negotiate two simultaneous data channels to the same host.
 if(channel){const previous=channel;channel=null;try{previous.close();}catch{}}
 debug('guest:data-attempt',String(attemptNo));
 status('Шаг 2/3: согласовываем канал ('+attemptNo+'/'+MAX_DATA_ATTEMPTS+')…');
 let c;
 try{c=p.connect(invitation.id,{reliable:true,serialization:'json'});}catch(e){debug('guest:connect-throw',e?.message||'unknown');dataRetryTimer=setTimeout(()=>guestDataConnect(p),3500);return;}
 channel=c;watchDataTransport(c,'guest');
 const current=()=>channel===c&&peer===p&&generation===retryGeneration&&!authorized&&!connected;
 const retry=(reason)=>{
  if(!current())return;
  debug('guest:retry',reason);
  clearTimeout(dataRetryTimer);
  ++retryGeneration;
  channel=null;
  transportFail(c,reason);
  try{c.close();}catch{}
  updateDiagnostics({data:'retrying',ice:'n/a',signal:'n/a'});
  if(peerOnline(p))dataRetryTimer=setTimeout(()=>guestDataConnect(p),3500);
  else {signalReconnect(p);dataRetryTimer=setTimeout(()=>guestDataConnect(p),5000);}
 };
 c.on('open',()=>{
  if(!current())return;
  hostMissing=0;
  debug('guest:data-open');updateDiagnostics({data:'open'});
  status('Шаг 3/3: организатор найден; ожидаем подтверждения…');
  c.send({type:'hello',secret:invitation.secret,...prefs()});
  clearTimeout(dataRetryTimer);
  dataRetryTimer=setTimeout(()=>retry('no-accept'),18000);
 });
 c.on('data',m=>{
  if(!current()||m?.type!=='accepted'||!validPrefs(m))return;
  clearTimeout(dataRetryTimer);debug('guest:accepted');authorized=true;
  peerPrefs={language:m.language,consent:m.consent};bindChannel(c);
  send({type:'prefs',...prefs()});sessionOnline();
 });
 c.on('error',e=>{
  if(!current())return;
  debug('guest:data-error',(e?.type||e?.name||'unknown')+':'+String(e?.message||'').slice(0,70));
  updateDiagnostics({data:'error'});retry('error');
 });
 c.on('close',()=>{if(!current())return;debug('guest:data-close');retry('closed');});
 // ICE can require substantially longer than 12 s on iOS; never overlap offers.
 dataRetryTimer=setTimeout(()=>retry('negotiation-timeout'),DATA_NEGOTIATION_TIMEOUT);
}

// Captions: two independent histories of up to CAPTION_KEEP lines — the partner's on the left, yours on the right.
// Older lines fade (see CAPTION_OPACITY, newest first). Both directions are shown on both devices.
const CAPTION_KEEP=4;
const CAPTION_OPACITY=[1,.85,.66,.48];
const captionHistory={peer:[],self:[]};
function clearCaption(){clearTimeout(captionTimer);captionHistory.peer.length=0;captionHistory.self.length=0;renderCaptions();}
function captionPlaceholder(mine){try{return uiText(mine?'Здесь появится перевод вашей речи':'Здесь появится перевод речи собеседника');}catch{return mine?'Здесь появится перевод вашей речи':'Здесь появится перевод речи собеседника';}}
function showCaption(text,original='',id='legacy',mine=false){if(typeof text!=='string')return;
 const list=captionHistory[mine?'self':'peer'],last=list[list.length-1];
 if(last&&last.id===id){last.text=text.slice(-1000);last.original=typeof original==='string'?original.slice(-600):'';}
 else{list.push({id,text:text.slice(-1000),original:typeof original==='string'?original.slice(-600):''});if(list.length>CAPTION_KEEP)list.shift();}
 renderCaptions();
}
function renderCaptions(){renderCaptionCol('captionPeer',captionHistory.peer,false);renderCaptionCol('captionSelf',captionHistory.self,true);}
function renderCaptionCol(boxId,list,mine){
 const box=$(boxId);if(!box)return;
 // Let the viewer scroll back to older long captions; follow the latest speech only when
 // the column was already at (or near) the bottom before the transcript changed.
 const nearBottom=box.scrollHeight-box.clientHeight-box.scrollTop<30;
 // Reuse one DOM node per utterance: live 250-ms updates must not flicker or reset the history.
 const existing=new Map([...box.querySelectorAll('.caption-row')].map(row=>[row.dataset.captionId,row]));
 if(!list.length){box.replaceChildren();const empty=document.createElement('div');empty.className='caption-empty';empty.textContent=captionPlaceholder(mine);box.append(empty);return;}
 const rows=list.map((item,index)=>{
  const key=String(item.id),age=list.length-1-index;
  let row=existing.get(key);
  if(!row){row=document.createElement('div');row.className='caption-row';row.dataset.captionId=key;row.append(document.createElement('small'),document.createElement('div'));}
  row.style.opacity=String(CAPTION_OPACITY[Math.min(age,CAPTION_OPACITY.length-1)]);
  const small=row.firstElementChild,line=row.lastElementChild;
  if(small.textContent!==item.original)small.textContent=item.original;
  if(line.textContent!==item.text)line.textContent=item.text;
  return row;
 });
 // Leave existing utterance nodes attached while live text changes; only insert/remove when a turn changes.
 rows.forEach((row,i)=>{if(box.children[i]!==row)box.insertBefore(row,box.children[i]||null);});
 while(box.children.length>rows.length)box.lastElementChild.remove();
 // The browser measures chip heights after the new text is laid out. Scroll only when
 // following live speech, never dragging a reader back to the bottom mid-scroll.
 if(nearBottom){box.scrollTop=box.scrollHeight;requestAnimationFrame(()=>{if(box.isConnected)box.scrollTop=box.scrollHeight;});}
}
window.addEventListener('lingua-ui-language',renderCaptions);

async function prepareAudio(){if(!hostAudio)hostAudio=new AudioContext();await hostAudio.resume();}
function renderRole(){
 $('invite').hidden=guest;$('join').hidden=!guest;$('stopAI').hidden=guest;
 if(guest){$('join').textContent='Chấp nhận lời mời';status('Нажмите «Принять приглашение», чтобы открыть чат. Видео включается кнопкой камеры.');}
 else status('Нажмите «Пригласить» и отправьте ссылку собеседнику.');
}
renderRole();
async function media(){if(local)return local;const e=epoch;const stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true},video:{facingMode:'user',width:{ideal:1280}}});if(e!==epoch){stream.getTracks().forEach(t=>t.stop());throw Error('Подключение отменено');}local=stream;cameraFacing='user';syncCameraMirror();$('local').srcObject=stream;$('mic').disabled=$('cam').disabled=false;return stream;}
function syncCameraMirror(){document.body.classList.toggle('camera-rear',cameraFacing==='environment');}
function refreshCameraPreviews(){for(const id of ['local','miniLocal']){const video=$(id);video.srcObject=null;video.srcObject=local;video.play().catch(()=>{});}}
// Keep the same MediaStream (and audio track). PeerJS callers and the Gemini worklet retain it.
// Only the outbound RTP video sender is replaced; no new call, ICE restart or audio reset.
async function installCameraTrack(track,stream,oldTrack){
 const currentCall=call;
 const sender=currentCall?.peerConnection?.getSenders?.().find(s=>s.track?.kind==='video');
 if(currentCall?.peerConnection&&!sender)throw Error('Видеодорожка недоступна.');
 if(sender)await sender.replaceTrack(track);
 // If PeerJS reconnected while replaceTrack was pending, update the new sender too.
 if(call&&call!==currentCall){const nextSender=call.peerConnection?.getSenders?.().find(s=>s.track?.kind==='video');if(nextSender)await nextSender.replaceTrack(track);}
 stream.removeTrack(oldTrack);stream.addTrack(track);
 refreshCameraPreviews();
}
async function switchCamera(){
 if(cameraSwitching||!videoOpen||!local)return;
 const stream=local,oldTrack=stream.getVideoTracks()[0];if(!oldTrack)return;
 const target=cameraFacing==='user'?'environment':'user',oldFacing=cameraFacing;
 const callEpoch=epoch,version=++cameraSwitchVersion;
 const active=()=>local===stream&&epoch===callEpoch&&videoOpen&&version===cameraSwitchVersion;
 const constraints=facing=>({audio:false,video:{facingMode:{exact:facing},width:{ideal:1280}}});
 cameraSwitching=true;updateVideoUI();videoStatus('Переключаем камеру…');
 let nextTrack=null,releasedOld=false;
 try{
  try{nextTrack=(await navigator.mediaDevices.getUserMedia(constraints(target))).getVideoTracks()[0];}
  catch(error){
   // Some iPhones cannot open the second camera while the first one owns the sensor.
   if(!['NotReadableError','AbortError'].includes(error?.name))throw error;
   if(!active())return;
   oldTrack.stop();releasedOld=true;
   nextTrack=(await navigator.mediaDevices.getUserMedia(constraints(target))).getVideoTracks()[0];
  }
  if(!nextTrack)throw Error('Новая камера недоступна.');
  if(!active())return;
  nextTrack.enabled=oldTrack.enabled;
  await installCameraTrack(nextTrack,stream,oldTrack);
  if(!active())return;
  oldTrack.stop();cameraFacing=target;syncCameraMirror();
  videoStatus('Камера переключена.');
  nextTrack=null; // now owned by local MediaStream
 }catch(error){
  if(nextTrack){nextTrack.stop();nextTrack=null;}
  // On iOS we may have had to release the original camera. Reacquire it on failure.
  if(releasedOld&&active()){
   try{
    const restored=(await navigator.mediaDevices.getUserMedia({audio:false,video:{facingMode:{ideal:oldFacing},width:{ideal:1280}}})).getVideoTracks()[0];
    if(restored){restored.enabled=oldTrack.enabled;
     if(active()){await installCameraTrack(restored,stream,oldTrack);cameraFacing=oldFacing;syncCameraMirror();}
     else restored.stop();}
   }catch(restoreError){debug('camera:restore-failed',restoreError?.name||'error');}
  }
  if(active())videoStatus(error?.name==='NotAllowedError'?'Разрешите использование камеры в браузере.':'Не удалось переключить камеру.');
  debug('camera:switch-failed',error?.name||error?.message||'error');
 }finally{
  // A camera request can finish after leaving the video window; never leave an orphan track running.
  if(nextTrack)nextTrack.stop();
  if(version===cameraSwitchVersion){cameraSwitching=false;updateVideoUI();}
 }
}
function action(id,fn){$(id).onclick=async()=>{const b=$(id);b.disabled=true;$('connectionError').textContent='';try{await fn();}catch(e){status(e.name==='NotAllowedError'?'Разрешите доступ к камере и микрофону в настройках браузера.':e.message||'Не удалось выполнить действие.');}finally{b.disabled=false;}};}
function peerFailure(type){
 const messages={
 'peer-unavailable':'Организатор временно не обнаружен. Ссылка остаётся прежней.',
 'network':'Нет связи с сервером подключения PeerJS. Проверьте интернет или попробуйте другую сеть.',
 'server-error':'Сервер подключения PeerJS недоступен. Попробуйте позже.',
 'socket-error':'Не удалось открыть соединение с PeerJS. Попробуйте другую сеть.',
 'socket-closed':'Соединение с сервером PeerJS закрылось. Попробуйте подключиться снова.',
 'browser-incompatible':'Браузер не поддерживает нужные функции звонка. Откройте ссылку в Safari или Chrome.',
 'webrtc':'Не удалось согласовать прямое соединение WebRTC. Попробуйте другую сеть.',
 'unavailable-id':'Этот идентификатор уже зарегистрирован в другой вкладке.',
 'invalid-id':'Ошибка адреса подключения. Обновите страницу.',
 'invalid-key':'Сервер PeerJS отклонил настройки подключения. Это не ошибка ключа Gemini или DeepSeek.',
 'ssl-unavailable':'Сервер подключения не поддерживает защищённое соединение.'
 };
 return messages[type]||'Не удалось подключиться. Повторите попытку с прежней ссылкой.';
}
function createPeer(id){return new Promise((resolve,reject)=>{
 debug('peer:create',guest?'guest':'host');
 updateDiagnostics({peer:'connecting',data:'idle',ice:'n/a',signal:'n/a'});
 // Shared STUN/TURN settings on both devices. Do not create duplicate Peer instances.
 if(RELAY_ONLY&&!hasTurn())debug('config:relay-only-without-turn');
 const p=new Peer(id,{host:'0.peerjs.com',port:443,path:'/',secure:true,debug:0,
  config:{iceServers,iceTransportPolicy:RELAY_ONLY?'relay':'all'}});
 peer=p;
 let ready=false,finished=false;
 const timer=setTimeout(()=>{
  if(ready||peer!==p)return;
  const message='Сервер PeerJS не подтвердил регистрацию.';
  debug('peer:open-timeout');updateDiagnostics({peer:'timeout'});
  if(!finished){finished=true;reject(Error(message));}
  end(message);
 },18000);
 p.on('open',()=>{
  $('connectionError').textContent='';
  debug('peer:open');updateDiagnostics({peer:'connected'});
  ready=true;clearTimeout(timer);clearTimeout(signalRetryTimer);signalRetryTimer=null;signalAttempts=0;
  if(peer!==p){p.destroy();return;}
  if(!finished){finished=true;resolve(p);}
  else if(guest&&!authorized&&!connected&&!channel){dataRetryTimer=setTimeout(()=>guestDataConnect(p),1000);}
 });
 p.on('error',error=>{
  if(peer!==p)return;
  const type=String(error?.type||error?.name||'unknown');
  debug('peer:error',type+':'+String(error?.message||'').slice(0,80));
  $('connectionError').textContent='Код PeerJS: '+type.slice(0,50);
  // These errors concern one WebRTC/DataConnection attempt, NOT the Peer registration.
  if(type==='negotiation-failed'||type==='webrtc'||type==='peer-unavailable'){
   if(guest&&!authorized&&!connected){
    if(channel){const c=channel;channel=null;++retryGeneration;clearTimeout(dataRetryTimer);transportFail(c,type);try{c.close();}catch{}}
    if(type==='peer-unavailable'){
     // The organiser is not registered right now: this is not a failed WebRTC negotiation.
     dataAttempt=Math.max(0,dataAttempt-1);
     if(++hostMissing>=MAX_HOST_MISSING){debug('guest:host-offline');updateDiagnostics({data:'host-offline'});status('Организатор не в сети. Попросите его открыть Lingua, нажать «Пригласить» и нажмите «Принять приглашение» снова.');return;}
     updateDiagnostics({data:'host-offline'});
     status('Организатор не в сети. Попросите его вернуться на страницу Lingua и не сворачивать Safari. Ищем снова…');
    }else{status('Ошибка согласования WebRTC. Пробуем снова…');updateDiagnostics({data:'retrying'});}
    dataRetryTimer=setTimeout(()=>guestDataConnect(p),type==='peer-unavailable'?5000:4000);
   }else if(!guest&&!authorized){status('Канал гостя не согласован. Организатор остаётся доступен по прежней ссылке.');}
   return;
  }
  if(['network','socket-error','socket-closed'].includes(type)){
   updateDiagnostics({peer:'disconnected'});signalReconnect(p);return;
  }
  if(type==='unavailable-id'&& !guest){
   status('Идентификатор организатора занят. Закройте другие вкладки Lingua и перезагрузите страницу.');
  }else status(peerFailure(type));
  if(!ready){clearTimeout(timer);if(!finished){finished=true;reject(Error(peerFailure(type)));}}
 });
 p.on('disconnected',()=>{
  debug('peer:disconnected');updateDiagnostics({peer:'disconnected'});
  if(peer!==p)return;
  signalReconnect(p);
 });
});}

function watchCall(c){
 debug('media:call',guest?'incoming':'outgoing');call=c;videoDeadline();
 c.on('stream',s=>{debug('media:stream');if(call!==c)return;remote=s;connected=true;videoRetries=0;clearTimeout(callTimer);$('remote').srcObject=s;$('remote').play().catch(()=>videoStatus('Нажмите на видео для воспроизведения звука.'));$('waiting').hidden=true;$('connection').textContent='● Прямое соединение';setTimeout(()=>showRoute(c),1500);videoStatus('Видеосвязь установлена.');updateVideoUI();if(!guest)restartAI();});
 c.on('close',()=>{if(call===c)videoDropped('Видеосвязь завершена.');});
 c.on('error',()=>{if(call===c)videoDropped('Видеосвязь прервалась.');});
 c.peerConnection?.addEventListener('connectionstatechange',()=>{if(call!==c)return;const state=c.peerConnection.connectionState;debug('webrtc:state',state);clearTimeout(recoveryTimer);if(state==='failed')videoDropped('Не удалось установить видеосвязь.');else if(state==='disconnected'){videoStatus('Видеосвязь временно потеряна. Ждём восстановления…');recoveryTimer=setTimeout(()=>{if(call===c&&c.peerConnection.connectionState==='disconnected')videoDropped('Не удалось восстановить видеосвязь.');},12000);}else if(state==='connected')videoStatus('Видеосвязь установлена.');});
}
// Shows whether the media flows directly or through the TURN relay (from the selected ICE candidate pair).
async function showRoute(c){
 const rtc=c?.peerConnection;if(!rtc||call!==c)return;
 try{
  const stats=await rtc.getStats();let pair=null;
  stats.forEach(s=>{if(s.type==='transport'&&s.selectedCandidatePairId)pair=stats.get(s.selectedCandidatePairId);});
  if(!pair)stats.forEach(s=>{if(!pair&&s.type==='candidate-pair'&&s.state==='succeeded'&&s.nominated)pair=s;});
  if(!pair||call!==c)return;
  const relay=[stats.get(pair.localCandidateId),stats.get(pair.remoteCandidateId)].some(x=>x?.candidateType==='relay');
  $('connection').textContent=relay?'● Соединение через TURN':'● Прямое соединение';
  debug('media:route',relay?'relay':'direct');
 }catch{}
}
function bindChannel(c){debug('data:authorized');channel=c;c.on('data',m=>{if(channel!==c||!authorized||!m||typeof m!=='object')return;
 if(m.type==='chat'||m.type==='chat-result'||m.type==='chat-provider'){window.linguaChat?.receive(m);return;}
 if(m.type==='prefs'&&validPrefs(m)){peerPrefs={language:m.language,consent:m.consent};if(!guest)restartAI();}
 if(m.type==='video-ready'){peerVideo=true;if(videoOpen){videoStatus('Собеседник включил камеру. Подключаем видео…');startVideoCall();}updateVideoUI();}
 if(m.type==='video-end'){peerVideo=false;if(call||connected)videoDropped('Собеседник выключил видео.');else if(videoOpen)videoStatus('Собеседник выключил видео.');if(!$('callWindow').classList.contains('open'))status('Собеседник выключил видео. Чат продолжается.');updateVideoUI();}
 if(guest&&m.type==='caption')showCaption(m.text,m.original,typeof m.id==='string'?m.id.slice(0,100):'legacy',m.speaker==='self');
 if(guest&&m.type==='ai-status'&&typeof m.text==='string')$('aiStatus').textContent=m.text.slice(0,180);
 if(m.type==='clear')clearCaption();
 if(m.type==='end')dropPeer('Собеседник завершил разговор.');
 });c.on('close',()=>{if(channel===c)dropPeer('Соединение с собеседником закрыто.',true);});c.on('error',()=>{if(channel===c)dropPeer('Ошибка канала связи. Подключитесь заново.',true);});}
// ---- Chat session and video call are separate: the data channel carries the chat; video is an optional call on top. ----
let videoOpen=false,peerVideo=false,videoRetries=0;
function videoStatus(t){$('videoStatus').textContent=t;}
function sessionOnline(){
 status(guest?'Вы на связи в чате. Для видеозвонка нажмите кнопку камеры.':'Собеседник подключился к чату. Для видеозвонка нажмите кнопку камеры.');
 autoRejoins=0;window.linguaChat?.connected();if(videoOpen)send({type:'video-ready'});updateVideoUI();
}
function updateVideoUI(){
 const win=$('callWindow'),shown=win.classList.contains('open');
 $('camera').classList.toggle('active',videoOpen);$('camera').classList.toggle('ringing',peerVideo&&!videoOpen&&authorized);$('camera').setAttribute('aria-pressed',String(videoOpen));
 $('videoInvite').hidden=!(peerVideo&&!videoOpen&&authorized);
 $('hangup').hidden=!authorized;
 // During a conversation the invite/join buttons are not needed.
 $('invite').hidden=guest||authorized;$('join').hidden=!guest||authorized;
 $('mic').disabled=$('cam').disabled=!local;
 $('flipCamera').disabled=!videoOpen||!local||cameraSwitching;
 if(!shown)$('videoChat').classList.remove('unread');
 // Small tiles at the top of the chat mirror the same call (muted: the sound plays in the main video window).
 const cc=$('chatCamera');cc.classList.toggle('active',videoOpen);cc.classList.toggle('ringing',peerVideo&&!videoOpen&&authorized);cc.setAttribute('aria-pressed',String(videoOpen));
 cc.title=videoOpen?'Выключить видео':'Включить видео';
 if($('miniRemote').srcObject!==remote)$('miniRemote').srcObject=remote||null;
 if($('miniLocal').srcObject!==local)$('miniLocal').srcObject=local||null;
 $('miniWaiting').hidden=!!remote;
 $('chatVideo').hidden=!videoOpen;
 // While the tiles are shown the chat fills the visible screen, so the input stays above the iPhone keyboard.
 document.body.classList.toggle('call-mode',videoOpen&&!shown);syncViewport();
}
function syncViewport(){const v=window.visualViewport,root=document.documentElement.style;root.setProperty('--vvh',(v?v.height:innerHeight)+'px');root.setProperty('--vvtop',(v?v.offsetTop:0)+'px');}
window.visualViewport?.addEventListener('resize',syncViewport);window.visualViewport?.addEventListener('scroll',syncViewport);addEventListener('resize',syncViewport);
function showVideoWindow(show){
 const win=$('callWindow');win.classList.toggle('open',show);if(show)win.removeAttribute('inert');else win.setAttribute('inert','');
 document.body.classList.toggle('video-open',show);if(show)$('videoChat').classList.remove('unread');updateVideoUI();
}
function videoDeadline(){clearTimeout(callTimer);callTimer=setTimeout(()=>{if(!connected&&call)videoDropped('Видео не подключилось за 40 секунд.');},40000);}
// Host side: starts the media call once both participants have opened their video window.
function startVideoCall(){
 if(guest||!authorized||!videoOpen||!peerVideo||call||!local||!peer||peer.destroyed||!expectedGuest)return;
 videoStatus('Подключаем видео…');
 try{watchCall(peer.call(expectedGuest,local));}catch(e){debug('media:call-throw',e?.message||'unknown');videoStatus('Не удалось начать видеозвонок.');}
}
function videoDropped(message){
 clearTimeout(callTimer);clearTimeout(recoveryTimer);
 const c=call;call=null;connected=false;try{c?.close();}catch{}
 stopSessions(true);
 remote?.getTracks().forEach(t=>t.stop());remote=null;$('remote').srcObject=null;$('waiting').hidden=false;
 $('connection').textContent='○ Видео не подключено';$('aiStatus').textContent='Перевод выключен';videoStatus(message);updateVideoUI();
 // Both sides still want video: the host retries a limited number of times.
 if(!guest&&videoOpen&&peerVideo&&authorized&&videoRetries<2){videoRetries++;setTimeout(startVideoCall,3000);}
}
async function openVideo(showWindow=true){
 if(showWindow)showVideoWindow(true);
 if(videoOpen)return;
 videoStatus('Включаем камеру…');
 // iOS allows an AudioContext only during the tap; create it before waiting for the camera prompt.
 if(!guest)prepareAudio().catch(()=>{});
 try{await media();}catch(e){const m=e?.name==='NotAllowedError'?'Разрешите доступ к камере и микрофону в настройках браузера.':'Не удалось включить камеру.';videoStatus(m);status(m);updateVideoUI();return;}
 videoOpen=true;videoRetries=0;translationEnabled=true;
 if(authorized){send({type:'video-ready'});videoStatus(peerVideo?'Подключаем видео…':'Ждём, когда собеседник включит камеру…');startVideoCall();}
 else videoStatus('Видео начнётся после подключения собеседника.');
 updateVideoUI();
}
// Ends only the video: the chat stays open.
function closeVideo(message='Видео выключено. Чат продолжается.'){
 if(videoOpen)send({type:'video-end'});
 videoOpen=false;cameraSwitchVersion++;cameraSwitching=false;cameraFacing='user';syncCameraMirror();clearTimeout(callTimer);clearTimeout(recoveryTimer);
 const c=call;call=null;connected=false;try{c?.close();}catch{}
 stopSessions(true);
 remote?.getTracks().forEach(t=>t.stop());local?.getTracks().forEach(t=>t.stop());remote=local=null;
 $('remote').srcObject=$('local').srcObject=null;$('waiting').hidden=false;$('connection').textContent='○ Видео не подключено';
 $('mic').textContent='Микрофон: вкл.';$('cam').textContent='Видео: вкл.';$('aiStatus').textContent='Перевод выключен';videoStatus('');
 showVideoWindow(false);status(message);updateVideoUI();
}
$('camera').onclick=()=>openVideo();
$('flipCamera').onclick=()=>switchCamera();
// Chat camera button: turns the video on (small tiles in the chat) or off. Tapping a tile opens the main video window.
$('chatCamera').onclick=()=>{if(videoOpen)closeVideo();else openVideo(false);};
$('chatVideo').onclick=()=>showVideoWindow(true);
$('acceptVideo').onclick=()=>openVideo();
$('videoChat').onclick=()=>{showVideoWindow(false);if(videoOpen)status('Видеозвонок продолжается. Нажмите кнопку камеры, чтобы вернуться к видео.');};
$('videoEnd').onclick=()=>closeVideo();
window.addEventListener('lingua-chat-incoming',()=>{if($('callWindow').classList.contains('open'))$('videoChat').classList.add('unread');});
// Debug panel: hidden unless enabled in the settings (remembered on this device only).
function setDebug(on){document.body.classList.toggle('debug-on',on);$('debugToggle').checked=on;try{localStorage.setItem('lingua.debug',on?'1':'0');}catch{}}
setDebug(RELAY_ONLY||(()=>{try{return localStorage.getItem('lingua.debug')==='1';}catch{return false;}})());
$('debugToggle').onchange=()=>setDebug($('debugToggle').checked);
// Guest: a failure ends the session. Host: drop only the guest and keep the PeerJS registration,
// camera and keys, so the permanent link keeps working without pressing «Пригласить» again.
// Guest: after an unexpected break (e.g. iOS suspended Safari) rejoin automatically with the same link, a few times.
const MAX_AUTO_REJOIN=5;let autoRejoins=0,rejoinTimer=null;
function dropPeer(message,recoverable=false){
 if(!guest&&peer){resetHostRoom(message,recoverable);return;}
 if(guest&&recoverable&&autoRejoins<MAX_AUTO_REJOIN){
  autoRejoins++;end('Связь с собеседником прервалась. Переподключаемся…',true);debug('guest:auto-rejoin',String(autoRejoins));
  rejoinTimer=setTimeout(()=>{rejoinTimer=null;if(!peer&&!authorized)$('join').click();},1500*autoRejoins);
  return;
 }
 end(message);
}
function resetHostRoom(message,keepChat=false){
 debug('host:room-reset');
 send({type:'end'});
 clearTimeout(callTimer);clearTimeout(recoveryTimer);
 const c=call,d=channel;call=channel=null;authorized=connected=false;expectedGuest=null;peerVideo=false;videoRetries=0;
 stopSessions(true);if(keepChat)window.linguaChat?.pause();else window.linguaChat?.clear();
 try{c?.close();}catch{}try{d?.close();}catch{}
 pendingConnections.forEach(x=>{try{x.close();}catch{}});pendingConnections.clear();
 remote?.getTracks().forEach(t=>t.stop());remote=null;$('remote').srcObject=null;$('waiting').hidden=false;
 peerPrefs={consent:false,language:'en'};
 $('connection').textContent='○ Видео не подключено';$('aiStatus').textContent='Перевод выключен';
 updateDiagnostics({data:'idle',ice:'n/a',signal:'n/a',cand:''});
 // The guest has left: switch the organiser's camera off too.
 if(videoOpen)closeVideo();
 updateVideoUI();
 status(message+' Ссылка остаётся действительной: гость может подключиться снова.');
}
action('invite',async()=>{
 if(guest)return;if(peer){if($('inviteLink').value)await shareInvitation($('inviteLink').value);return;}
 await prepareAudio().catch(()=>{});const room=permanentRoom();await loadTurn();const p=await createPeer(room.id);secret=room.secret;translationEnabled=true;
 p.on('call',c=>c.close());
 p.on('connection',c=>{
 debug('host:incoming-data');
 if(authorized){debug('host:busy-rejected');c.on('open',()=>c.close());return;}
 // The guest only starts a new attempt after abandoning the previous one, so the newest attempt wins.
 for(const old of pendingConnections){debug('host:stale-replaced');pendingConnections.delete(old);transportFail(old,'superseded');try{old.close();}catch{}}
 pendingConnections.add(c);watchDataTransport(c,'host');
 let settled=false;
 let timer=setTimeout(()=>{debug('host:data-timeout');transportFail(c,'timeout');pendingConnections.delete(c);try{c.close();}catch{}},DATA_NEGOTIATION_TIMEOUT+5000);
 c.on('open',()=>{debug('host:data-open');updateDiagnostics({data:'open'});});
 c.on('error',e=>{debug('host:data-error',(e?.type||'unknown')+':'+String(e?.message||'').slice(0,65));clearTimeout(timer);pendingConnections.delete(c);updateDiagnostics({data:'error'});if(!authorized&&e?.type==='negotiation-failed')status(hasTurn()?'Гость пытался подключиться, но WebRTC не нашёл маршрут даже через TURN. Ожидаем новую попытку.':'Гость пытался подключиться, но устройства не смогли соединиться напрямую. Для этой сети нужен TURN-сервер.');});
 c.on('close',()=>{clearTimeout(timer);pendingConnections.delete(c);if(!authorized&&pendingConnections.size===0)updateDiagnostics({data:'idle',ice:'n/a',signal:'n/a'});});
 c.on('data',m=>{
  debug('host:hello',m?.type||'unknown');if(settled)return;
  if(peer!==p||authorized||!m||m.type!=='hello'||m.secret!==secret||!validPrefs(m)){debug('host:hello-rejected');c.close();return;}
  settled=true;clearTimeout(timer);pendingConnections.delete(c);
  debug('host:accepted-hello');authorized=true;expectedGuest=c.peer;peerPrefs={language:m.language,consent:m.consent};
  clearTimeout(invitationTimer);bindChannel(c);send({type:'accepted',...prefs()});
  $('linkBox').hidden=true;sessionOnline();
 });
 });
 const u=new URL(location.href);u.hash=new URLSearchParams({call:p.id,secret}).toString();$('inviteLink').value=u.href;$('linkBox').hidden=true;status('Приглашение готово. Оставьте страницу открытой.');debug('host:waiting-guest');await shareInvitation(u.href);
});
action('join',async()=>{
 if(!guest)return;
 if(peer&&!authorized){end('Повторяем подключение по прежней ссылке…');}
 if(peer)return;
 const attempt=++joinAttempt;if(!invitation)throw Error('Приглашение повреждено. Попросите новую ссылку.');status('Шаг 1/3: соединяемся с сервером…');await loadTurn();const p=await createPeer('lingua-'+randomHex(16));
 p.on('connection',c=>c.on('open',()=>c.close()));
 p.on('call',c=>{debug('guest:incoming-call');if(c.peer!==invitation.id||call||!videoOpen||!local){c.close();return;}c.answer(local);watchCall(c);});
 dataAttempt=0;hostMissing=0;guestDataConnect(p);
});
action('copy',async()=>{if(!$('inviteLink').value)throw Error('Создайте ссылку.');await navigator.clipboard.writeText($('inviteLink').value);status('Ссылка скопирована. Отправьте её собеседнику.');});
$('mic').onclick=()=>{const t=local?.getAudioTracks()[0];if(t){t.enabled=!t.enabled;$('mic').textContent='Микрофон: '+(t.enabled?'вкл.':'выкл.');}};
$('cam').onclick=()=>{const t=local?.getVideoTracks()[0];if(t){t.enabled=!t.enabled;$('cam').textContent='Видео: '+(t.enabled?'вкл.':'выкл.');}};
$('remote').onclick=()=>$('remote').play().catch(()=>{});
function updatePrefs(){send({type:'prefs',...prefs()});if(!guest)restartAI();}
$('language').onchange=()=>{if(guest)$('join').textContent=({vi:'Chấp nhận lời mời',en:'Accept invitation',ru:'Принять приглашение'})[$('language').value]||'Accept invitation';updatePrefs();};
function stopSessions(clear=false){aiEpoch++;const old=sessions;sessions=[];old.forEach(s=>s.close());if(clear){clearCaption();send({type:'clear'});}updateCaptionToggle();}
function end(message='Разговор завершён.',keepChat=false){
 epoch++;cameraSwitchVersion++;cameraSwitching=false;cameraFacing='user';syncCameraMirror();clearTimeout(rejoinTimer);rejoinTimer=null;videoOpen=peerVideo=false;videoRetries=0;clearConnectionTimers();dataAttempt=0;window.linguaKeyManager?.clearSession?.();window.linguaKeyChecks?.clear();if(keepChat)window.linguaChat?.pause();else window.linguaChat?.clear();clearTimeout(invitationTimer);clearTimeout(callTimer);clearTimeout(recoveryTimer);send({type:'end'});authorized=connected=false;stopSessions(true);hostAudio?.close().catch(()=>{});hostAudio=null;const c=call,p=peer,d=channel;call=peer=channel=null;c?.close();d?.close();pendingConnections.forEach(c=>c.close());pendingConnections.clear();p?.destroy();local?.getTracks().forEach(t=>t.stop());remote?.getTracks().forEach(t=>t.stop());local=remote=null;secret=expectedGuest=null;peerPrefs={consent:false,language:'en'};
 $('local').srcObject=$('remote').srcObject=null;$('inviteLink').value='';$('linkBox').hidden=true;$('waiting').hidden=false;$('mic').textContent='Микрофон: вкл.';$('cam').textContent='Видео: вкл.';$('connection').textContent='○ Видео не подключено';$('aiStatus').textContent='Перевод выключен';$('invite').disabled=$('join').disabled=false;videoStatus('');showVideoWindow(false);status(message);
}
$('hangup').onclick=()=>{if(!guest&&authorized)resetHostRoom('Вы завершили разговор.');else{autoRejoins=0;end();}};window.addEventListener('pagehide',()=>end());
async function startStream(stream,target,toGuest,generation){
 let source=null,node=null,provider=null,gate=null,closed=false;
 const entry={close(){if(closed)return;closed=true;provider?.close();gate?.clear();if(node){node.port.onmessage=null;node.disconnect();}source?.disconnect();}};sessions.push(entry);
 const failure=code=>{if(closed||generation!==aiEpoch)return;stopSessions();translationEnabled=false;const isQwen=$('provider').value.startsWith('qwen-');aiStatus(code==='access'?'Неверный код доступа к ключам на сервере.':code==='not-configured'?('На сервере нет ключа '+(isQwen?'Qwen (DASHSCOPE_API_KEY).':'Gemini.') ):code==='quota'?'Лимит выбранной модели исчерпан. Проверьте квоту и оплату.':code==='slow'?'Перевод не успевает за разговором. Проверьте сеть.':'Перевод остановлен. Проверьте доступ к выбранному провайдеру.');};
 try{
 const audio=hostAudio;if(!audio||audio.state!=='running')throw Error();await audio.audioWorklet.addModule('./pcm.js');if(closed||generation!==aiEpoch)return;
 const qwen=$('provider').value.startsWith('qwen-');
 provider=TranslationProviders.create($('provider').value||'gemini-live',{key:qwen?ServerAI.resolve('', 'qwen'):ServerAI.resolve($('credential').value,'gemini'),sourceLanguage:toGuest?$('language').value:peerPrefs.language,target,onReady(){if(closed)return;entry.ready=true;if(sessions.length&&sessions.every(s=>s.ready))aiStatus('● Перевод включён · один ключ организатора');},onCaption(text,original,turn=0){if(closed||generation!==aiEpoch)return;const id=generation+':'+(toGuest?'mine':'peer')+':'+turn;
  if(toGuest){showCaption(text,original,id,true);send({type:'caption',text,original,id,speaker:'peer'});}
  else{showCaption(text,original,id,false);send({type:'caption',text,original,id,speaker:'self'});}},onError:failure,onEnding(){aiStatus('Gemini скоро закроет сессию. Организатор сможет включить перевод повторно.');}});
 gate=new SilenceGate({enabled:$('provider').value.startsWith('qwen-')||$('vad').checked,threshold:Number($('vadLevel').value)||.004,onAudio:buffer=>provider.audio(buffer),onEnd:()=>provider.endAudio()});
 source=audio.createMediaStreamSource(stream);node=new AudioWorkletNode(audio,'pcm');source.connect(node);node.connect(audio.destination);
 node.port.onmessage=e=>{if(!closed&&provider.ready&&generation===aiEpoch)gate.push(e.data);};provider.connect();
 }catch{failure('provider');}
}
async function restartAI(){
 if(guest)return;stopSessions();if(!translationEnabled||!connected)return;
 const qwen=$('provider').value.startsWith('qwen-');
 if(qwen&&!ServerAI.resolve('', 'qwen')){aiStatus('Для Qwen задайте DASHSCOPE_API_KEY на Vercel и сохраните код доступа.');return;}
 if(!qwen&&!ServerAI.resolve($('credential').value,'gemini')){aiStatus('Организатору нужен ключ Gemini: на сервере или в настройках.');return;}
 const generation=aiEpoch;const jobs=[{stream:remote,language:$('language').value,toGuest:false},{stream:local,language:peerPrefs.language,toGuest:true}].filter(j=>j.stream);
 if(!jobs.length)return;
 aiStatus('Подключаем перевод '+jobs.length+' направлений…');await Promise.all(jobs.map(j=>startStream(j.stream,j.language,j.toGuest,generation)));
}
// The organiser can switch captions off and back on; they are on by default for every new video call.
function updateCaptionToggle(){const b=$('stopAI');b.textContent=translationEnabled?'Выключить субтитры':'Включить субтитры';b.disabled=!connected;}
$('stopAI').onclick=async()=>{if(translationEnabled){translationEnabled=false;stopSessions(true);aiStatus('Организатор выключил субтитры. Видеозвонок продолжается.');}else{await prepareAudio().catch(()=>{});translationEnabled=true;await restartAI();}updateCaptionToggle();};

for(const id of ['provider','vad','vadLevel'])$(id).onchange=()=>{if(!guest)restartAI();};
