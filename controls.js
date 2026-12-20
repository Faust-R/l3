'use strict';
(()=>{
 const checks=new Map();let revision=0;
 const buttons=kind=>kind==='voice'?[$('checkVoice'),$('checkQwen')]:[$('checkChat'),$('checkDeepseek')];
 function cancel(kind){const old=checks.get(kind);if(old){old.cancelled=true;old.provider?.close();old.translator?.close();old.cancel?.();checks.delete(kind);}buttons(kind).forEach(b=>b.disabled=false);$(kind+'KeyStatus').textContent='';}
 function probeLive(job,mode,key){return new Promise((resolve,reject)=>{job.cancel=()=>reject(Error('cancelled'));job.provider=TranslationProviders.create(mode,{key,target:'vi',onReady:resolve,onCaption(){},onError:code=>reject(Error(code)),onEnding:()=>reject(Error('connection'))});job.provider.connect();});}
 async function check(kind){cancel(kind);const job={cancelled:false,revision};checks.set(kind,job);const out=$(kind+'KeyStatus');
 const deepseek=kind==='chat'&&$('chatProvider').value==='deepseek',qwen=kind==='voice'&&$('provider').value.startsWith('qwen-');const key=qwen?ServerAI.resolve('','qwen'):kind==='voice'?ServerAI.resolve($('credential').value,'gemini'):deepseek?ServerAI.resolve($('deepseekKey').value,'deepseek'):ServerAI.resolve($('chatGeminiKey').value.trim()||$('credential').value,'gemini');
 if(!key){out.textContent=qwen?'Проверьте DASHSCOPE_API_KEY на Vercel и код доступа.':'Введите ключ';out.dataset.state='error';checks.delete(kind);return;}buttons(kind).forEach(b=>b.disabled=true);out.textContent='Проверяем…';out.dataset.state='pending';
 try{if(kind==='voice'){if(qwen){await ServerAI.call('qwen-mt',{text:'Hello',target:'vi'});}else{await probeLive(job,$('provider').value,key);job.provider.close();if($('provider').value==='gemini-text'){job.translator=new GeminiTextTranslator(key,'vi');await job.translator.translate('Hello');}}}else{job.translator=deepseek?new DeepSeekTextTranslator(key,'vi'):new GeminiTextTranslator(key,'vi');await job.translator.translate('Hello');}
 if(!job.cancelled&&job.revision===revision){out.textContent=qwen?'Qwen MT доступен. ASR и Realtime проверьте в звонке.':'Ключ и модель доступны';out.dataset.state='ok';}
 }catch(error){if(!job.cancelled&&job.revision===revision){out.textContent=deepseek?chatError(error.message):'Ошибка проверки: ключ, доступ к модели или сеть';out.dataset.state='error';}}
 finally{job.provider?.close();job.translator?.close();if(checks.get(kind)===job){checks.delete(kind);buttons(kind).forEach(b=>b.disabled=false);}}
 }
 const voiceProvider=()=>{const qwen=$('provider').value.startsWith('qwen-');$('hostKey').hidden=qwen;$('qwenKeyBox').hidden=!qwen;};
 voiceProvider();
 for(const id of ['credential','provider'])$(id).addEventListener(id==='provider'?'change':'input',()=>{cancel('voice');if(id==='provider')voiceProvider();if(id==='credential')cancel('chat');});
 $('checkQwen').onclick=()=>check('voice');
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
