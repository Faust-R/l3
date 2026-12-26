'use strict';
(()=>{
 const checks=new Map();let revision=0;
 // Display only controls of the selected caption provider. Soniox always uses
 // Vercel, never accepts a project API key through a browser form.
 const isSoniox=()=>$('provider').value==='soniox';
 const syncProviderControls=()=>{
  $('sonioxSettings').hidden=!isSoniox();$('hostKey').hidden=isSoniox();
  $('voiceKeyStatus').hidden=isSoniox();
 };
 try{$('sonioxRegion').value=localStorage.getItem('lingua.soniox.region.v1')||'us';}catch{}
 if(!['us','eu','jp','in'].includes($('sonioxRegion').value))$('sonioxRegion').value='us';
 $('sonioxRegion').addEventListener('change',()=>{
  try{localStorage.setItem('lingua.soniox.region.v1',$('sonioxRegion').value);}catch{}
  $('sonioxKeyStatus').textContent='';
 });
 $('provider').addEventListener('change',()=>{$('sonioxKeyStatus').textContent='';syncProviderControls();});
 syncProviderControls();
 $('checkSoniox').addEventListener('click',async()=>{
  const button=$('checkSoniox'),out=$('sonioxKeyStatus');button.disabled=true;
  out.textContent='Проверяем Soniox…';out.dataset.state='pending';
  try{
   const result=await ServerAI.call('soniox-check',{region:$('sonioxRegion').value});
   if(!result.ok)throw Error('provider');
   out.textContent='Временный ключ Soniox получен ✓. Распознавание проверьте во время звонка.';
   out.dataset.state='ok';
  }catch(error){
   const message=String(error?.message||'provider');
   out.textContent=message==='access'?'Неверный код доступа L3.':message==='not-configured'?'SONIOX_API_KEY отсутствует на Vercel.':message==='soniox-401'?'Ключ Soniox не принят. Проверьте регион.':message==='soniox-403'?'Soniox запрещает создание временных ключей. Проверьте права ключа и регион.':message==='soniox-429'?'Лимит Soniox.':`Soniox: ${message.slice(0,55)} (проверьте регион и доступ)`;
   out.dataset.state='error';
  }finally{button.disabled=false;}
 });

 const buttons=kind=>kind==='voice'?[$('checkVoice')]:[$('checkChat'),$('checkDeepseek')];
 function cancel(kind){const old=checks.get(kind);if(old){old.cancelled=true;old.provider?.close();old.translator?.close();old.cancel?.();checks.delete(kind);}buttons(kind).forEach(b=>b.disabled=false);$(kind+'KeyStatus').textContent='';}
 function probeLive(job,mode,key){return new Promise((resolve,reject)=>{job.cancel=()=>reject(Error('cancelled'));job.provider=TranslationProviders.create(mode,{key,target:'vi',onReady:resolve,onCaption(){},onError:code=>reject(Error(code)),onEnding:()=>reject(Error('connection'))});job.provider.connect();});}
 async function check(kind){cancel(kind);const job={cancelled:false,revision};checks.set(kind,job);const out=$(kind+'KeyStatus');
 const deepseek=kind==='chat'&&$('chatProvider').value==='deepseek';const key=kind==='voice'?ServerAI.resolve($('credential').value,'gemini'):deepseek?ServerAI.resolve($('deepseekKey').value,'deepseek'):ServerAI.resolve($('chatGeminiKey').value.trim()||$('credential').value,'gemini');
 if(!key){out.textContent='Введите ключ';out.dataset.state='error';checks.delete(kind);return;}buttons(kind).forEach(b=>b.disabled=true);out.textContent='Проверяем…';out.dataset.state='pending';
 try{if(kind==='voice'){await probeLive(job,$('provider').value,key);job.provider.close();if($('provider').value==='gemini-text'){job.translator=new GeminiTextTranslator(key,'vi');await job.translator.translate('Hello');}}else{job.translator=deepseek?new DeepSeekTextTranslator(key,'vi'):new GeminiTextTranslator(key,'vi');await job.translator.translate('Hello');}
 if(!job.cancelled&&job.revision===revision){out.textContent='Ключ и модель доступны';out.dataset.state='ok';}
 }catch(error){if(!job.cancelled&&job.revision===revision){out.textContent=deepseek?chatError(error.message):'Ошибка проверки: ключ, доступ к модели или сеть';out.dataset.state='error';}}
 finally{job.provider?.close();job.translator?.close();if(checks.get(kind)===job){checks.delete(kind);buttons(kind).forEach(b=>b.disabled=false);}}
 }
 for(const id of ['credential','provider'])$(id).addEventListener(id==='provider'?'change':'input',()=>{cancel('voice');if(id==='credential')cancel('chat');});
 for(const id of ['chatProvider','deepseekKey','chatGeminiKey'])$(id).addEventListener(id==='chatProvider'?'change':'input',()=>cancel('chat'));
 // Started by the key forms (key-manager.js), so that the same tap also lets Safari offer to save the key.
 window.linguaKeyChecks={run:check,clear(){revision++;cancel('voice');cancel('chat');}};
})();
(()=>{
 const tile=$('selfPreview'),stage=tile.parentElement;let drag=null,x=1,y=0.15;
 function position(){const w=Math.max(0,stage.clientWidth-tile.offsetWidth-16),h=Math.max(0,stage.clientHeight-tile.offsetHeight-16);tile.style.left=(8+x*w)+'px';tile.style.top=(8+y*h)+'px';tile.style.right='auto';}
 tile.addEventListener('pointerdown',e=>{if(e.button!==0)return;e.preventDefault();drag={id:e.pointerId,startX:e.clientX,startY:e.clientY,x,y};tile.setPointerCapture(e.pointerId);});
 tile.addEventListener('pointermove',e=>{if(!drag||drag.id!==e.pointerId)return;x=Math.max(0,Math.min(1,drag.x+(e.clientX-drag.startX)/Math.max(1,stage.clientWidth-tile.offsetWidth-16)));y=Math.max(0,Math.min(1,drag.y+(e.clientY-drag.startY)/Math.max(1,stage.clientHeight-tile.offsetHeight-16)));position();});
 for(const event of ['pointerup','pointercancel','lostpointercapture'])tile.addEventListener(event,()=>{drag=null;});
 tile.addEventListener('keydown',e=>{const delta={ArrowLeft:[-.05,0],ArrowRight:[.05,0],ArrowUp:[0,-.05],ArrowDown:[0,.05]}[e.key];if(!delta)return;e.preventDefault();x=Math.max(0,Math.min(1,x+delta[0]));y=Math.max(0,Math.min(1,y+delta[1]));position();});
 new ResizeObserver(position).observe(stage);position();
})();
