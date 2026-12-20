'use strict';
// API keys are never stored by the site (no localStorage, no server).
// Each key sits in its own small login-style form: a hidden user name («Gemini API» / «DeepSeek API»)
// plus a password field. Safari and the iPhone «Пароли» app treat it as a login for this site:
// tapping the field offers the saved key, and «Проверить» lets Safari offer to save or update it.
// The form is submitted into an about:blank iframe: Safari sees a real form submission,
// while nothing is sent over the network.
(()=>{
 const site=$('keySite');if(site)site.textContent=location.host||'—';
 for(const form of document.querySelectorAll('.key-form[data-check]')){
  form.addEventListener('submit',e=>{
   const input=form.querySelector('input[type=password]');
   const value=input.value.trim();if(value!==input.value)input.value=value;
   window.linguaKeyChecks?.run(form.dataset.check);
   if(!value)e.preventDefault();
  });
 }
 // Access code for the keys stored on the server (Vercel). Remembered on this device; the keys themselves never reach it.
 const access=$('accessForm'),out=$('serverKeyStatus');
 if(access&&!guest){
  const messages={'no-code':'Введите код доступа, чтобы использовать ключи с сервера.',access:'Неверный код доступа.','access-not-configured':'На сервере не задан LINGUA_ACCESS_CODE.',offline:'Сервер недоступен.'};
  const show=s=>{
   if(s.state==='ok'){out.dataset.state=s.gemini||s.deepseek||s.qwen?'ok':'error';out.textContent=s.gemini||s.deepseek||s.qwen?`На сервере: Gemini ${s.gemini?'✓':'—'} · DeepSeek ${s.deepseek?'✓':'—'} · Qwen ${s.qwen?'✓':'—'}`:'Код верный, но на сервере нет ключей GEMINI_API_KEY / DEEPSEEK_API_KEY / DASHSCOPE_API_KEY.';return;}
   out.dataset.state=s.state==='no-code'?'':'error';out.textContent=messages[s.state]||('Ошибка сервера: '+s.state);
  };
  const refresh=async()=>{out.textContent='Проверяем…';out.dataset.state='pending';show(await ServerAI.refresh());};
  $('accessCode').value=ServerAI.code();
  access.addEventListener('submit',e=>{const value=$('accessCode').value.trim();$('accessCode').value=value;if(!value)e.preventDefault();ServerAI.setCode(value);refresh();});
  $('forgetAccess').onclick=()=>{ServerAI.setCode('');$('accessCode').value='';refresh();};
  refresh();
 }
 window.linguaKeyManager={clearSession(){}};
})();
