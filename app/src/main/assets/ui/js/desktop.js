// Платформенный слой десктопа внутри рендерера. Две задачи:
//  1) проигрывание PCM/чимов через AudioContext (main-процесс не умеет в звук);
//  2) микрофон: getUserMedia + AudioWorklet, PCM 16k в main — там распознавание
//     и детектор barge-in (порты SpeechRecognizer и AudioRecord из MainActivity).
// Всё общение через LiryDesktop (белые списки каналов в preload.js).
(function(){
  if(!window.LiryDesktop)return;
  const D=window.LiryDesktop;

  // События main-процесса: preload живёт в изолированном мире и сам не видит
  // window.OCEvent — регистрируем себя обработчиком через OCEvents.
  if(window.OCEvents)window.OCEvents.setHandler((n,d)=>{try{window.OCEvent(n,d)}catch(e){console.error(n,e)}});

  // Оконная механика ПК: контент съезжает под кнопки окна (как safe-area на
  // андроиде), шапка становится зоной перетаскивания, двойной клик — максимум.
  try{
    document.documentElement.setAttribute('data-liry-pc','1');
    document.documentElement.dataset.tab='chat';
    const st=document.createElement('style');
    st.textContent=[
      'html[data-liry-pc]{--sai-t:40px !important}',
      'html[data-liry-pc] #top.liry-top{-webkit-app-region:drag;pointer-events:auto;left:72px}',
      'html[data-liry-pc] #top.liry-top :is(button,input,a,textarea,select){-webkit-app-region:no-drag}',
      'html[data-liry-pc] #banner{-webkit-app-region:no-drag;left:72px}',

      // ---- раскладка ПК: рейка слева, чат по центру, док справа ----
      'html[data-liry-pc] #bottom-bar{left:8px;top:50%;bottom:auto;transform:translateY(-50%);flex-direction:column;padding:8px 5px;width:56px;border-radius:20px;border:1px solid var(--line);box-shadow:0 8px 28px rgba(0,0,0,.16)}',
      'html[data-liry-pc] .glass-tabs{flex-direction:column;width:46px;gap:2px;max-width:none}',
      'html[data-liry-pc] .glass-tab{padding:11px 0;justify-content:center}',
      'html[data-liry-pc] .glass-tab .tab-dot{left:50%;transform:translateX(-50%);bottom:6px}',
      'html[data-liry-pc] #main{margin-left:72px;display:flex !important;align-items:stretch}',
      'html[data-liry-pc] #pane-chat{display:flex !important;flex:1 1 auto;min-width:0}',
      'html[data-liry-pc] #pane-side{display:flex !important;flex:0 0 clamp(320px,34%,520px);border-left:1px solid var(--line)}',
      'html[data-liry-pc] #pane-files,html[data-liry-pc] #pane-news{flex:1 1 auto;min-width:0}',
      'html[data-liry-pc][data-tab="files"] #pane-files{display:flex !important}',
      'html[data-liry-pc][data-tab="files"] #pane-chat{display:none !important}',
      'html[data-liry-pc][data-tab="news"] #pane-news{display:flex !important}',
      'html[data-liry-pc][data-tab="news"] #pane-chat{display:none !important}',

      // ---- чат по центру, шире и читабельнее, как на десктопных мессенджерах ----
      'html[data-liry-pc] #msgs{max-width:900px;margin:0 auto;width:100%}',
      'html[data-liry-pc] #composer{max-width:900px;margin:0 auto;width:100%}',
    ].join('\n');
    document.head.append(st);
    document.addEventListener('dblclick',e=>{
      if(e.target.closest&&e.target.closest('#top.liry-top')&&!e.target.closest('button,input,a'))D.send('win:maximize',{});
    });

    // вкладка для раскладки: оборачиваем OCM.setTab, когда он появится
    const wrapTab=setInterval(()=>{
      const O2=window.OCM;
      if(O2&&O2.setTab&&!O2.setTab.__pc){
        const orig=O2.setTab.bind(O2);
        const wrapped=t=>{orig(t);document.documentElement.dataset.tab=t||'chat'};
        wrapped.__pc=1;
        O2.setTab=wrapped;
        clearInterval(wrapTab);
      }
    },300);
    setTimeout(()=>clearInterval(wrapTab),30000);
  }catch(e){}

  // События main-процесса: preload живёт в изолированном мире и сам не видит
  // window.OCEvent — регистрируем себя обработчиком через OCEvents.
  if(window.OCEvents)window.OCEvents.setHandler((n,d)=>{try{window.OCEvent(n,d)}catch(e){console.error(n,e)}});
  let ctx=null;
  const ac=()=>{if(!ctx){try{ctx=new (window.AudioContext||window.webkitAudioContext)()}catch(e){return null}}if(ctx&&ctx.state==='suspended')ctx.resume().catch(()=>{});return ctx};

  // ---- воспроизведение TTS: очередь фраз, остановка мгновенная ----
  const playQ=[];
  let playing=false,stopFlag=0,curSrc=null;

  function playPcm(msg){
    playQ.push(msg);
    pump();
  }
  function pump(){
    if(playing)return;
    const msg=playQ.shift();
    if(!msg)return;
    const c=ac();
    if(!c){D.send('tts:done',{});return}
    playing=true;
    const myStop=stopFlag;
    const bin=atob(msg.b64),n=bin.length>>1;
    const samples=new Float32Array(n);
    for(let i=0;i<n;i++){let v=(bin.charCodeAt(2*i)|(bin.charCodeAt(2*i+1)<<8))<<0;if(v>32767)v-=65536;samples[i]=v/32768}
    const buf=c.createBuffer(1,Math.max(1,n),msg.rate||22050);
    buf.copyToChannel(samples,0);
    const src=c.createBufferSource();
    src.buffer=buf;
    src.connect(c.destination);
    curSrc=src;
    src.onended=()=>{
      if(curSrc===src)curSrc=null;
      playing=false;
      D.send('tts:done',{});
      if(myStop===stopFlag&&!playQ.length)return;
      pump();
    };
    D.send('tts:started',{gen:msg.gen,id:msg.id});
    try{src.start()}catch(e){playing=false;D.send('tts:done',{})}
  }
  function stopPcm(){
    stopFlag++;
    playQ.length=0;
    if(curSrc){try{curSrc.stop()}catch(e){};curSrc=null}
    playing=false;
  }

  D.on('tts_audio_play',playPcm);
  D.on('tts_audio_stop',stopPcm);
  D.on('chime',m=>{
    const c=ac();
    if(!c)return;
    const bin=atob(m.b64),n=bin.length>>1;
    const samples=new Float32Array(n);
    for(let i=0;i<n;i++){let v=(bin.charCodeAt(2*i)|(bin.charCodeAt(2*i+1)<<8))<<0;if(v>32767)v-=65536;samples[i]=v/32768}
    const buf=c.createBuffer(1,Math.max(1,n),m.rate||44100);
    buf.copyToChannel(samples,0);
    const src=c.createBufferSource();
    src.buffer=buf;
    src.connect(c.destination);
    try{src.start()}catch(e){}
  });

  // ---- микрофон: общий поток для распознавания и barge-in ----
  let stream=null,asrOn=false,bargeOn=false,workletAdded=false,syncBusy=false;

  const WORKLET=[
    'class Capture extends AudioWorkletProcessor{',
    '  constructor(){super();this._acc=0;this._last=0;this._out=[]}',
    '  process(inputs){',
    '    const ch=inputs[0]&&inputs[0][0];',
    '    if(!ch)return true;',
    '    const ratio=sampleRate/16000;',
    '    for(let i=0;i<ch.length;i++){',
    '      this._acc+=ratio;',
    '      if(this._acc>=1){',
    '        this._acc-=1;',
    '        this._last=ch[i];',
    '      } else {',
    '        continue;',
    '      }',
    '      const v=Math.max(-1,Math.min(1,this._last));',
    '      this._out.push(v<0?v*32768:v*32767);',
    '    }',
    '    if(this._out.length>=1600){',
    '      const pcm=new Int16Array(this._out.splice(0,this._out.length));',
    '      this.port.postMessage(pcm.buffer, [pcm.buffer]);',
    '    }',
    '    return true;',
    '  }',
    '}',
    'registerProcessor("liry-capture",Capture);',
  ].join('\n');

  async function syncCapture(){
    if(syncBusy)return;
    if((asrOn||bargeOn)&&stream)return;
    if(!(asrOn||bargeOn)){
      if(stream){
        try{node&&node.disconnect()}catch(e){}
        node=null;
        stream.getTracks().forEach(t=>{try{t.stop()}catch(e){}});
        stream=null;
      }
      return;
    }
    syncBusy=true;
    try{
      const c=ac();
      if(!c)return;
      stream=await navigator.mediaDevices.getUserMedia({audio:{echoCancellation:true,noiseSuppression:true,autoGainControl:true}});
      if(!workletAdded){
        const blob=new Blob([WORKLET],{type:'application/javascript'});
        const url=URL.createObjectURL(blob);
        await c.audioWorklet.addModule(url);
        URL.revokeObjectURL(url);
        workletAdded=true; // повторный addModule того же кода кидает «already registered»
      }
      node=new AudioWorkletNode(c,'liry-capture');
      node.port.onmessage=(e)=>{
        const buf=new Uint8Array(e.data);
        let s='';
        for(let i=0;i<buf.length;i++)s+=String.fromCharCode(buf[i]);
        D.send('voice:pcm',btoa(s));
      };
      const source=c.createMediaStreamSource(stream);
      source.connect(node);
      // node сам никуда не подключен: захват идёт, в колонки ничего не попадает
    }catch(e){
      if(stream){stream.getTracks().forEach(t=>{try{t.stop()}catch(e2){}});stream=null}
      window.OCEvent&&OCEvent('voice_error',{message:'Нет доступа к микрофону'});
    }finally{
      syncBusy=false;
      // состояние могло измениться, пока ждали getUserMedia — досинхронизируем
      if(!(asrOn||bargeOn)&&stream){stream.getTracks().forEach(t=>{try{t.stop()}catch(e2){}});stream=null}
      else if((asrOn||bargeOn)&&!stream){syncCapture()}
    }
  }

  D.on('voice_capture_start',()=>{asrOn=true;syncCapture()});
  D.on('voice_capture_stop',()=>{asrOn=false;syncCapture()});
  D.on('barge_start',()=>{bargeOn=true;syncCapture()});
  D.on('barge_stop',()=>{bargeOn=false;syncCapture()});
})();
