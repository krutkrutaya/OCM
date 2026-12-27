// Платформенный слой десктопа внутри рендерера:
//  - раскладка в стиле Antigravity: рейка | сессии | иерархия файлов | чат | команды;
//  - плеер PCM/чимов (AudioContext) и микрофон (AudioWorklet → main);
//  - лёгкий перф-режим (без снега и тяжёлого блюра), горячие точки окна.
// Всё общение через LiryDesktop/OCEvents (белые списки в preload.js).
(function(){
  if(!window.LiryDesktop)return;
  const D=window.LiryDesktop;

  // События main-процесса: preload в изолированном мире не видит window.OCEvent —
  // страница сама регистрирует обработчик через OCEvents (contextBridge).
  if(window.OCEvents)window.OCEvents.setHandler((n,d)=>{try{window.OCEvent(n,d)}catch(e){console.error(n,e)}});

  // ---------------------------------------------------------------- раскладка
  try{
    const root=document.documentElement;
    root.setAttribute('data-liry-pc','1');
    root.dataset.tab='chat';
    const store={
      get(k,d){try{const v=localStorage.getItem('ocm.pc.'+k);return v==null?d:JSON.parse(v)}catch(e){return d}},
      set(k,v){try{localStorage.setItem('ocm.pc.'+k,JSON.stringify(v))}catch(e){}},
    };
    root.dataset.pcFiles=store.get('files',true)?'1':'0';
    root.dataset.pcSide=store.get('side',true)?'1':'0';

    const st=document.createElement('style');
    st.textContent=[
      'html[data-liry-pc][data-theme]{',
      '  --sai-t:34px !important;',
      '  --pc-rail:64px; --pc-sess:232px; --pc-files:256px; --pc-side:360px;',
      '  --pc-ease:cubic-bezier(.2,.7,.2,1);',
      '}',
      'html[data-liry-pc][data-theme][data-pc-files="0"]{--pc-files:0px}',
      'html[data-liry-pc][data-theme][data-pc-side="0"]{--pc-side:0px}',
      // Tauri: нативный заголовок окна, отступ под кнопки окна не нужен
      'html[data-liry-tauri][data-theme]{--sai-t:8px !important}',

      // перф: без снега и тяжёлого blur, анимации только там, где нужны
      'html[data-liry-pc][data-theme] *{-webkit-backdrop-filter:none !important;backdrop-filter:none !important}',
      'html[data-liry-pc][data-theme] #winter{display:none !important}',

      // зона перетаскивания окна — отдельная полоска под кнопками окна
      'html[data-liry-pc][data-theme] #pc-drag{position:fixed;top:0;left:0;right:0;height:34px;z-index:5;-webkit-app-region:drag;pointer-events:auto}',
      'html[data-liry-pc][data-theme] #top.liry-top{pointer-events:none;left:calc(var(--pc-rail) + var(--pc-sess) + var(--pc-files));right:var(--pc-side);transition:left .28s var(--pc-ease),right .28s var(--pc-ease)}',
      'html[data-liry-pc][data-theme] #top.liry-top>*{pointer-events:auto}',
      'html[data-liry-pc][data-theme] #top .top-left-box{display:none}',
      'html[data-liry-pc][data-theme] #top .top-right-pill{-webkit-app-region:no-drag}',
      'html[data-liry-pc][data-theme][data-pc-side="0"]:not(.pc-fullscreen) #top .top-right-pill{margin-right:150px}',
      'html[data-liry-pc][data-theme].pc-fullscreen #top .top-right-pill{margin-right:8px}',
      'html[data-liry-pc][data-theme] #banner{left:calc(var(--pc-rail) + var(--pc-sess) + var(--pc-files));right:var(--pc-side);transition:left .28s var(--pc-ease),right .28s var(--pc-ease)}',

      // рейка слева
      'html[data-liry-pc][data-theme] #bottom-bar{left:8px;top:50%;bottom:auto;transform:translateY(-50%);flex-direction:column;padding:8px 5px;width:56px;border-radius:20px;border:1px solid var(--line)}',
      'html[data-liry-pc][data-theme] .glass-tabs{flex-direction:column;width:46px;gap:2px;max-width:none}',
      'html[data-liry-pc][data-theme] .glass-tab{padding:11px 0;justify-content:center}',
      'html[data-liry-pc][data-theme] .glass-tab .tab-dot{left:50%;transform:translateX(-50%);bottom:6px}',

      // сетка: [сессии | иерархия | чат | команды]
      'html[data-liry-pc][data-theme] #main{display:grid !important;grid-template-columns:var(--pc-sess) var(--pc-files) minmax(0,1fr) var(--pc-side);grid-template-rows:minmax(0,1fr);margin-left:var(--pc-rail);height:100%;width:calc(100% - var(--pc-rail));transition:grid-template-columns .28s var(--pc-ease)}',
      'html[data-liry-pc][data-theme] #pc-sessions{grid-column:1;grid-row:1;min-width:0;display:flex;flex-direction:column;overflow:hidden;border-right:1px solid var(--line);padding:46px 10px 10px}',
      'html[data-liry-pc][data-theme] #pane-files{grid-column:2;grid-row:1;display:flex !important;min-width:0;min-height:0;overflow:hidden;border-right:1px solid var(--line);padding-top:44px !important}',
      'html[data-liry-pc][data-theme][data-pc-files="0"] #pane-files{display:none !important}',
      'html[data-liry-pc][data-theme] #pane-chat{grid-column:3;grid-row:1;display:flex !important;min-width:0;min-height:0}',
      'html[data-liry-pc][data-theme] #pane-news{grid-column:3;grid-row:1;min-width:0;min-height:0;display:none !important}',
      'html[data-liry-pc][data-theme][data-tab="news"] #pane-news{display:flex !important}',
      'html[data-liry-pc][data-theme][data-tab="news"] #pane-chat{display:none !important}',
      'html[data-liry-pc][data-theme] #pane-side{grid-column:4;grid-row:1;display:flex !important;min-width:0;min-height:0;overflow:hidden;border-left:1px solid var(--line);padding-top:10px !important}',
      'html[data-liry-pc][data-theme][data-pc-side="0"] #pane-side{display:none !important}',

      // чат по центру, читаемая колонка
      'html[data-liry-pc][data-theme] #msgs{max-width:900px;margin:0 auto;width:100%}',
      'html[data-liry-pc][data-theme] #composer{max-width:900px;margin:0 auto;width:100%}',

      // сессии
      'html[data-liry-pc][data-theme] .pc-s-head{display:flex;align-items:center;gap:8px;padding:0 4px 10px}',
      'html[data-liry-pc][data-theme] .pc-s-brand{display:flex;align-items:center;gap:8px;font-weight:700;font-size:15px}',
      'html[data-liry-pc][data-theme] .pc-s-brand img{width:24px;height:24px;border-radius:50%}',
      'html[data-liry-pc][data-theme] .pc-s-new{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;padding:10px 12px;border-radius:12px;border:1px solid var(--line);background:var(--bg2);color:var(--fg);font:600 13px var(--lc-font,inherit);cursor:pointer;margin-bottom:8px}',
      'html[data-liry-pc][data-theme] .pc-s-new:hover{background:var(--bg3)}',
      'html[data-liry-pc][data-theme] .pc-s-list{flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:2px;padding:2px 0}',
      'html[data-liry-pc][data-theme] .pc-s-day{font-size:11px;letter-spacing:.06em;color:var(--mut);padding:8px 8px 4px;text-transform:uppercase}',
      'html[data-liry-pc][data-theme] .pc-sess{display:flex;align-items:center;gap:8px;width:100%;padding:8px 9px;border:0;border-radius:10px;background:none;color:var(--fg);font:500 13px var(--lc-font,inherit);cursor:pointer;text-align:left}',
      'html[data-liry-pc][data-theme] .pc-sess:hover{background:var(--bg3)}',
      'html[data-liry-pc][data-theme] .pc-sess.on{background:var(--bg3);font-weight:600}',
      'html[data-liry-pc][data-theme] .pc-sess .ic{flex:none;width:15px;height:15px;opacity:.7}',
      'html[data-liry-pc][data-theme] .pc-sess span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      'html[data-liry-pc][data-theme] .pc-sess .pc-dot{flex:none;width:7px;height:7px;border-radius:50%;background:var(--acc)}',
      'html[data-liry-pc][data-theme] .pc-s-empty{color:var(--mut);font-size:12px;padding:8px}',
      'html[data-liry-pc][data-theme] .pc-s-foot{display:flex;gap:6px;padding-top:8px;border-top:1px solid var(--line)}',
      'html[data-liry-pc][data-theme] .pc-s-foot button{flex:1;display:flex;align-items:center;justify-content:center;gap:6px;padding:8px 6px;border-radius:10px;border:1px solid var(--line);background:none;color:var(--fg);font:500 12px var(--lc-font,inherit);cursor:pointer}',
      'html[data-liry-pc][data-theme] .pc-s-foot button:hover{background:var(--bg3)}',
      'html[data-liry-pc][data-theme] .pc-s-foot .ic{width:16px;height:16px}',

      // кнопки панелей в шапке
      'html[data-liry-pc][data-theme] .pc-tgl.on{color:var(--acc) !important}',
    ].join('\n');
    document.head.append(st);

    // полоска перетаскивания + двойной клик = развернуть/свернуть (в Tauri окно нативное)
    if(!root.hasAttribute('data-liry-tauri')){
      const drag=document.createElement('div');
      drag.id='pc-drag';
      document.body.append(drag);
      drag.addEventListener('dblclick',()=>D.send('win:maximize',{}));
    }

    // полный экран: main шлёт событие, прячем отступ от кнопок окна
    if(window.OCM&&window.OCM.on)window.OCM.on('pc-fullscreen',d=>root.classList.toggle('pc-fullscreen',!!(d&&d.on)));

    // снег на ПК выключен по умолчанию (лаг) — можно включить в настройках
    setTimeout(()=>{
      try{
        const O=window.OCM;
        if(O&&O.S&&O.S.opts&&O.S.opts.winter===undefined&&O.saveOpts){O.S.opts.winter=false;O.saveOpts();const w=document.getElementById('winter');if(w)w.remove()}
      }catch(e){}
    },800);

    // ---- сессии: постоянная левая колонка ----
    function buildSidebar(){
      const O=window.OCM;
      if(!O||!O.h||!O.S)return false;
      const main=O.$('#main');
      if(!main)return false;
      if(O.$('#pc-sessions'))return true;
      const h=O.h,S=O.S;
      const list=h('div',{class:'pc-s-list'});
      const brand=h('div',{class:'pc-s-brand'},
        (window.OCM_LIRY_ASSETS&&window.OCM_LIRY_ASSETS.poster)?h('img',{src:window.OCM_LIRY_ASSETS.poster,alt:''}):null,
        h('span',null,'Liry Code'));
      const head=h('div',{class:'pc-s-head'},brand);
      const newBtn=h('button',{class:'pc-s-new',onclick:()=>{try{O.setTab&&O.setTab('chat');O.newSession&&O.newSession()}catch(e){}}},
        O.icon?O.icon('plus'):null,h('span',null,O.tr?O.tr('New chat','Новый чат'):'Новый чат'));
      const foot=h('div',{class:'pc-s-foot'},
        h('button',{onclick:()=>O.openProjects&&O.openProjects()},O.icon?O.icon('folder'):null,h('span',null,O.tr?O.tr('Projects','Проекты'):'Проекты')),
        h('button',{onclick:()=>O.openSettings&&O.openSettings()},O.icon?O.icon('sliders'):null,h('span',null,O.tr?O.tr('Settings','Настройки'):'Настройки')));
      const box=h('div',{id:'pc-sessions'},head,newBtn,list,foot);
      main.insertBefore(box,main.firstChild);

      const busyCheck=id=>O.isSessionBusy?O.isSessionBusy(id):!!(S.status&&S.status[id]&&S.status[id].type!=='idle');
      const unreadCheck=id=>O.hasUnreadMessages?O.hasUnreadMessages(id):Number((S.unread&&S.unread[id])||0);
      const dayKey=t=>{const d=new Date(t),n=new Date(),a=new Date(n.getFullYear(),n.getMonth(),n.getDate()).getTime(),b=new Date(d.getFullYear(),d.getMonth(),d.getDate()).getTime(),diff=Math.round((a-b)/864e5);return diff<=0?0:diff===1?1:2};
      const DAYS=['Сегодня','Вчера','Раньше'];
      let raf=0;
      function draw(){
        raf=0;
        const items=(S.sessions||[]).slice().sort((a,b)=>((b.time&&b.time.updated)||0)-((a.time&&a.time.updated)||0));
        list.textContent='';
        if(!items.length){list.append(h('div',{class:'pc-s-empty'},O.tr?O.tr('No chats yet','Чатов пока нет'):'Чатов пока нет'));return}
        let last=-1;
        for(const x of items){
          const g=dayKey((x.time&&x.time.updated)||Date.now());
          if(g!==last){last=g;list.append(h('div',{class:'pc-s-day'},DAYS[g]))}
          const cur=x.id===S.sid,busy=busyCheck(x.id),unread=unreadCheck(x.id);
          const row=h('button',{class:'pc-sess'+(cur?' on':'')},
            busy?h('span',{class:'spin sess-spin'}):(O.icon?O.icon('chat'):null),
            h('span',null,O.sessionTitle?O.sessionTitle(x):(x.title||'Чат')),
            unread>0&&!busy?h('i',{class:'pc-dot'}):null);
          row.onclick=()=>{try{if(O.setTab)O.setTab('chat');O.openSession&&O.openSession(x.id)}catch(e){}};
          list.append(row);
        }
      }
      const redraw=()=>{if(!raf)raf=requestAnimationFrame(draw)};
      if(O.bus&&O.bus.on){['sessions','status','open','session'].forEach(e=>O.bus.on(e,redraw))}
      draw();
      return true;
    }

    // ---- переключатели панелей в шапке ----
    function buildToggles(){
      const O=window.OCM;
      if(!O||!O.$)return false;
      const pill=O.$('#top .top-right-pill');
      if(!pill)return false;
      if(pill.querySelector('.pc-tgl'))return true;
      const mk=(ic,label,key,onClick)=>{
        const b=O.h('button',{class:'pill-ibtn pc-tgl'+(root.dataset['pc'+key]==='1'?' on':''),title:label,'aria-label':label,onclick:onClick},O.icon?O.icon(ic):null);
        return b;
      };
      const tFiles=mk('folder','Иерархия файлов','Files',()=>{
        const v=root.dataset.pcFiles==='1';
        root.dataset.pcFiles=v?'0':'1';store.set('files',!v);
        tFiles.classList.toggle('on',!v);
        if(!v&&O.refreshFiles)O.refreshFiles(false);
      });
      const tSide=mk('terminal','Команды и терминал','Side',()=>{
        const v=root.dataset.pcSide==='1';
        root.dataset.pcSide=v?'0':'1';store.set('side',!v);
        tSide.classList.toggle('on',!v);
        if(!v&&O.termShown)setTimeout(()=>O.termShown(),300);
      });
      pill.insertBefore(tFiles,pill.firstChild);
      pill.insertBefore(tSide,tFiles);
      return true;
    }

    // вкладки рейки: файлы — это панель-иерархия, смена чата/ленты — как было
    const wrap=setInterval(()=>{
      const O=window.OCM;
      if(O&&O.setTab&&!O.setTab.__pc&&O.h){
        const orig=O.setTab.bind(O);
        const wrapped=t=>{
          if(t==='files'){
            if(root.dataset.pcFiles!=='1'){root.dataset.pcFiles='1';store.set('files',true)}
            const b=O.$('#top .top-right-pill .pc-tgl');if(b)b.classList.add('on');
            if(O.refreshFiles)O.refreshFiles(false);
            orig('chat');root.dataset.tab='chat';
            return;
          }
          if(t==='term'||t==='changes'){
            if(root.dataset.pcSide!=='1'){root.dataset.pcSide='1';store.set('side',true)}
            const bs=O.$('#top .top-right-pill .pc-tgl');if(bs)bs.classList.add('on');
          }
          orig(t);
          root.dataset.tab=(t==='news')?'news':'chat';
        };
        wrapped.__pc=1;
        O.setTab=wrapped;
      }
      buildSidebar();
      buildToggles();
      if(O&&O.setTab&&O.setTab.__pc&&O.$('#pc-sessions')&&O.$('#top .pc-tgl'))clearInterval(wrap);
    },250);
    setTimeout(()=>clearInterval(wrap),60000);
  }catch(e){console.error('pc layout',e)}

  // ---------------------------------------------------------------- звук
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
