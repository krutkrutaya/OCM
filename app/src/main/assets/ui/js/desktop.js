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
    // плавное перетекание колонок при открытии/закрытии панелей (transition живёт только во время анимации)
    const colAnim=()=>{root.classList.add('pc-cols-anim');clearTimeout(colAnim._t);colAnim._t=setTimeout(()=>root.classList.remove('pc-cols-anim'),460)};
    // ---- перетаскиваемые границы колонок (сессии | иерархия | чат | команды) с лимитами ----
    const WLIM={sess:[180,320],files:[160,320],side:[260,460]};
    const widths={sess:Number(store.get('wSess',0))||0,files:Number(store.get('wFiles',0))||0,side:Number(store.get('wSide',0))||0};
    const clampW=(k,v)=>Math.max(WLIM[k][0],Math.min(WLIM[k][1],Math.round(v)));
    const applyWidths=()=>{
      root.style.setProperty('--pc-sess',widths.sess?clampW('sess',widths.sess)+'px':'');
      root.style.setProperty('--pc-files',root.dataset.pcFiles==='0'?'0px':(widths.files?clampW('files',widths.files)+'px':''));
      root.style.setProperty('--pc-side',root.dataset.pcSide==='0'?'0px':(widths.side?clampW('side',widths.side)+'px':''));
    };
    applyWidths();
    const makeGrip=(host,side,key,sign)=>{
      if(!host||host.querySelector(':scope > .pc-grip'))return;
      const g=document.createElement('div');g.className='pc-grip '+(side==='right'?'rt':'lf');g.title=O_tr('Drag to resize','Потяните, чтобы изменить ширину');
      host.append(g);
      g.addEventListener('pointerdown',e=>{
        if(e.button!==0)return;e.preventDefault();e.stopPropagation();
        const startX=e.clientX,startW=host.getBoundingClientRect().width;
        g.classList.add('drag');root.classList.remove('pc-cols-anim');
        try{g.setPointerCapture(e.pointerId)}catch(_){}
        const move=ev=>{
          const w=clampW(key,startW+(ev.clientX-startX)*sign);
          widths[key]=w;root.style.setProperty('--pc-'+key,w+'px');
        };
        const up=()=>{g.classList.remove('drag');store.set('w'+key[0].toUpperCase()+key.slice(1),widths[key]);g.removeEventListener('pointermove',move);g.removeEventListener('pointerup',up);g.removeEventListener('pointercancel',up)};
        g.addEventListener('pointermove',move);g.addEventListener('pointerup',up);g.addEventListener('pointercancel',up);
      });
    };
    function O_tr(en,ru){try{return window.OCM&&window.OCM.tr?window.OCM.tr(en,ru):ru}catch(e){return ru}}
    // fast / persistent режимы (переключатели в поповере reasoning)
    try{
      root.dataset.pcPersist=store.get('pcPersist',false)?'1':'0';
    }catch(e){}

    const st=document.createElement('style');
    st.textContent=[
      'html[data-liry-pc][data-theme]{',
      '  --sai-t:34px !important;',
      '  --pc-rail:0px; --pc-sess:clamp(204px,16vw,264px); --pc-files:clamp(188px,15vw,244px); --pc-side:clamp(280px,24vw,384px);',
      '  --pc-ease:cubic-bezier(.2,.7,.2,1);',
      '  --pc-spring:cubic-bezier(.3,1.35,.5,1);',
      '}',
      'html[data-liry-pc][data-theme] *{scrollbar-width:thin;scrollbar-color:var(--line) transparent}',
      '@keyframes pcInL{from{opacity:0;transform:translateX(-14px)}to{opacity:1;transform:none}}',
      '@keyframes pcInR{from{opacity:0;transform:translateX(14px)}to{opacity:1;transform:none}}',
      '@keyframes pcFade{from{opacity:0}to{opacity:1}}',
      '@keyframes pcRise{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}',
      'html[data-liry-pc][data-theme][data-pc-files="0"]{--pc-files:0px}',
      'html[data-liry-pc][data-theme][data-pc-side="0"]{--pc-side:0px}',
      // Tauri: своя шапка окна (без рамки ОС) — 40px под бренд и кнопки окна
      'html[data-liry-tauri][data-theme]{--sai-t:34px !important}',
      'html[data-liry-tauri][data-theme] #pane-side{padding-top:44px !important}',
      'html[data-liry-tauri][data-theme] #pane-files{padding-top:42px !important}',
      'html[data-liry-tauri][data-theme] #pc-sessions{padding-top:46px}',
      'html[data-liry-tauri] #pc-title{position:fixed;top:0;left:0;right:0;height:40px;z-index:60;display:flex;align-items:center;user-select:none;-webkit-user-select:none}',
      'html[data-liry-tauri] #pc-title .pc-brand{position:absolute;left:16px;top:0;height:40px;display:flex;align-items:center;gap:7px;font:700 13.5px var(--lc-font,inherit);color:var(--lc-t,var(--fg));letter-spacing:.01em;pointer-events:none}',
      'html[data-liry-tauri] #pc-title .pc-brand .ic{width:16px;height:16px;color:var(--lc-pr,var(--fg))}',
      'html[data-liry-tauri] #pc-title .pc-win{position:absolute;right:10px;top:6px;display:flex;gap:4px}',
      'html[data-liry-tauri] #pc-title .pc-winbtn{width:30px;height:28px;display:grid;place-items:center;border:0;border-radius:9px;background:transparent;color:var(--mut);cursor:pointer;transition:background .15s,color .15s,transform .15s var(--pc-ease)}',
      'html[data-liry-tauri] #pc-title .pc-winbtn:hover{background:var(--bg3);color:var(--fg)}',
      'html[data-liry-tauri] #pc-title .pc-winbtn:active{transform:scale(.9)}',
      'html[data-liry-tauri] #pc-title .pc-winbtn.x:hover{background:#e5484d;color:#fff}',
      'html[data-liry-tauri] #pc-title .pc-winbtn svg{display:block;pointer-events:none}',
      // невидимые края окна для ресайза без системной рамки
      'html[data-liry-tauri] .pc-rs{position:fixed;z-index:70}',
      'html[data-liry-tauri] .pc-rs-w{left:0;top:8px;bottom:8px;width:5px;cursor:ew-resize}',
      'html[data-liry-tauri] .pc-rs-e{right:0;top:8px;bottom:8px;width:5px;cursor:ew-resize}',
      'html[data-liry-tauri] .pc-rs-n{top:0;left:8px;right:8px;height:4px;cursor:ns-resize}',
      'html[data-liry-tauri] .pc-rs-s{bottom:0;left:8px;right:8px;height:5px;cursor:ns-resize}',
      'html[data-liry-tauri] .pc-rs-nw{left:0;top:0;width:12px;height:10px;cursor:nwse-resize}',
      'html[data-liry-tauri] .pc-rs-ne{right:0;top:0;width:12px;height:10px;cursor:nesw-resize}',
      'html[data-liry-tauri] .pc-rs-sw{left:0;bottom:0;width:12px;height:10px;cursor:nesw-resize}',
      'html[data-liry-tauri] .pc-rs-se{right:0;bottom:0;width:12px;height:10px;cursor:nwse-resize}',

      // перф: без снега и тяжёлого blur, анимации только там, где нужны
      'html[data-liry-pc][data-theme] *{-webkit-backdrop-filter:none !important;backdrop-filter:none !important}',

      // зона перетаскивания окна — отдельная полоска под кнопками окна
      'html[data-liry-pc][data-theme] #pc-drag{position:fixed;top:0;left:0;right:0;height:34px;z-index:5;-webkit-app-region:drag;pointer-events:auto}',
      'html[data-liry-pc][data-theme] #top.liry-top{pointer-events:none;left:calc(var(--pc-rail) + var(--pc-sess) + var(--pc-files));right:var(--pc-side)}',
      'html[data-liry-pc][data-theme] #top.liry-top>*{pointer-events:auto}',
      // центральный слот Лири не должен перехватывать клики у кнопок справа
      'html[data-liry-pc][data-theme] .liry-slot{pointer-events:none !important}',
      'html[data-liry-pc][data-theme] .liry{pointer-events:auto}',
      'html[data-liry-pc][data-theme] #top .top-left-box{display:none}',
      'html[data-liry-pc][data-theme] #top .top-right-pill{-webkit-app-region:no-drag;position:relative;z-index:5}',
      'html[data-liry-pc][data-theme][data-pc-side="0"]:not(.pc-fullscreen) #top .top-right-pill{margin-right:150px}',
      'html[data-liry-pc][data-theme].pc-fullscreen #top .top-right-pill{margin-right:8px}',
      // в Tauri заголовок окна нативный — отступ под кнопки окна не нужен
      'html[data-liry-tauri][data-theme] #top .top-right-pill{margin-right:0 !important}',
      'html[data-liry-pc][data-theme] #banner{left:calc(var(--pc-rail) + var(--pc-sess) + var(--pc-files));right:var(--pc-side)}',

      // рейка убрана (как в мокапе): навигация — через «Ещё» и сайдбар
      'html[data-liry-pc][data-theme] #bottom-bar{display:none !important}',

      // сетка: [сессии | иерархия | чат | команды]
      'html[data-liry-pc][data-theme] #main{display:grid !important;grid-template-columns:var(--pc-sess) var(--pc-files) minmax(0,1fr) var(--pc-side);grid-template-rows:minmax(0,1fr);margin-left:var(--pc-rail);height:100%;width:100%}',
      'html[data-liry-pc][data-theme] #pc-sessions{grid-column:1;grid-row:1;min-width:0;display:flex;flex-direction:column;overflow:hidden;border-right:1px solid var(--line);padding:46px 14px 14px;animation:pcFade .22s ease both}',
      'html[data-liry-pc][data-theme] #app #pane-files{grid-column:2;grid-row:1;display:flex !important;flex-direction:column !important;align-items:stretch !important;width:auto !important;max-width:none !important;min-width:0;min-height:0;overflow:hidden;border-right:1px solid var(--line);padding-top:40px !important;animation:pcInL .24s var(--pc-ease) both}',
      'html[data-liry-pc][data-theme] #pane-files>*{width:auto !important;align-self:stretch !important;max-width:none !important;min-width:0}',
      'html[data-liry-pc][data-theme][data-pc-files="0"] #app #pane-files{display:none !important}',
      'html[data-liry-pc][data-theme] #app #pane-chat{grid-column:3;grid-row:1;display:flex !important;min-width:0;min-height:0;overflow:hidden}',
      'html[data-liry-pc][data-theme] #app #pane-news{grid-column:3;grid-row:1;min-width:0;min-height:0;display:none !important}',
      'html[data-liry-pc][data-theme][data-tab="news"] #app #pane-news{display:flex !important}',
      'html[data-liry-pc][data-theme][data-tab="news"] #app #pane-chat{display:none !important}',
      'html[data-liry-pc][data-theme] #app #pane-side{grid-column:4;grid-row:1;display:flex !important;flex-direction:column !important;align-items:stretch !important;width:auto !important;max-width:none !important;min-width:0;min-height:0;overflow:hidden;border-left:1px solid var(--line);padding-top:10px !important;animation:pcInR .24s var(--pc-ease) both}',
      'html[data-liry-pc][data-theme][data-pc-side="0"] #app #pane-side{display:none !important}',
      'html[data-liry-pc][data-theme] #pane-side>*{width:auto !important;align-self:stretch !important;max-width:none !important;min-width:0}',

      // иерархия файлов: компактная десктопная колонка на всю высоту (не мобильный вид)
      'html[data-liry-pc][data-theme] #pane-files .pane-h{padding:0 8px 6px !important;min-height:0 !important;gap:2px;border:0 !important}',
      'html[data-liry-pc][data-theme] #pane-files .pane-h b,html[data-liry-pc][data-theme] #pane-files .pane-h .t{font:700 13.5px var(--lc-font,inherit) !important;letter-spacing:0 !important}',
      'html[data-liry-pc][data-theme] #pane-files .pane-h .ibtn{width:26px;height:26px;padding:0;border-radius:8px;flex:none}',
      'html[data-liry-pc][data-theme] #pane-files .pane-h .ibtn .ic{width:14px;height:14px}',
      'html[data-liry-pc][data-theme] #pane-files .files-path-bar{margin:2px 10px 8px 8px !important;padding:4px 6px 4px 10px !important;border-radius:10px !important;min-height:0}',
      'html[data-liry-pc][data-theme] #pane-files .files-path-inp{font-size:12px !important;padding:2px 0 !important;min-width:0}',
      'html[data-liry-pc][data-theme] #pane-files .files-path-bar .btn{flex:none;white-space:nowrap;padding:2px 9px !important;font-size:11.5px !important;border-radius:7px !important}',
      'html[data-liry-pc][data-theme] #tree{padding:0 6px 10px !important}',
      'html[data-liry-pc][data-theme] #tree .tn,html[data-liry-pc][data-theme] #tree .modern-tree .li{min-height:30px !important;padding-top:4px !important;padding-bottom:4px !important;padding-right:8px !important;border-radius:8px !important;margin:0 !important;font-size:13px !important;gap:6px !important}',
      'html[data-liry-pc][data-theme] #tree .tn .ic,html[data-liry-pc][data-theme] #tree .modern-tree .li .ic{width:15px;height:15px;flex:none}',
      'html[data-liry-pc][data-theme] #pane-files .files-search-wrap{margin:0 8px 6px;padding:2px 6px;border-radius:10px}',
      'html[data-liry-pc][data-theme] #pane-files .files-search-inp{font-size:12.5px;height:26px}',
      // правая панель не должна обрезать вкладки и командную строку
      'html[data-liry-pc][data-theme] #pane-side :is(.tsub,.cmdline,#side-tabs){flex-wrap:nowrap !important;gap:6px;min-width:0;max-width:100%}',
      'html[data-liry-pc][data-theme] #pane-side :is(.tsub,#side-tabs) button{min-width:0;white-space:nowrap}',
      'html[data-liry-pc][data-theme] #pane-side .tsub{padding:0 12px 10px !important}',
      'html[data-liry-pc][data-theme] #pane-side .cmdline{padding:10px 12px 12px !important}',
      'html[data-liry-pc][data-theme] #pane-side .cmdline input{min-width:0;flex:1 1 auto}',
      'html[data-liry-pc][data-theme] #pane-side :is(#agentlog,#xwrap){margin:0 12px !important}',
      'html[data-liry-pc][data-theme] #top .top-right-pill{margin-left:auto}',

      // чат по центру, читаемая колонка; ничего не обрезается при открытых панелях.
      // композер и лента — почти на всю ширину чата (10–15 px от краёв колонки/панелей)
      'html[data-liry-pc][data-theme] #msgs{max-width:none;margin:0;width:100%;padding-left:8px;padding-right:8px;overflow-x:hidden}',
      'html[data-liry-pc][data-theme] #composer{max-width:none;margin:0;width:100%;padding:0 8px 16px !important}',
      'html[data-liry-pc][data-theme] #composer .cbox{width:100%;max-width:none !important;margin:0 !important}',
      // persistent: мягкое переливание фона, пока включён режим (!important — flat.css бьёт фон композера)
      'html[data-liry-pc][data-pc-persist="1"] #composer .cbox{background-image:linear-gradient(110deg,transparent 30%,color-mix(in srgb,var(--fg) 6%,transparent) 45%,color-mix(in srgb,var(--fg) 11%,transparent) 50%,color-mix(in srgb,var(--fg) 6%,transparent) 55%,transparent 70%) !important;background-size:200% 100% !important;animation:pcPersistFlow 3.4s ease-in-out infinite !important}',
      '@keyframes pcPersistFlow{0%{background-position:200% 0}100%{background-position:-200% 0}}',
      'html[data-liry-pc][data-theme] #msgs .empty.hub{padding:0 8px 6px !important}',
      'html[data-liry-pc][data-theme] .hub-title{font-size:clamp(22px,2.2vw,30px) !important;line-height:1.15;overflow-wrap:anywhere}',
      'html[data-liry-pc][data-theme] .hub-sub{font-size:clamp(14px,1.2vw,17px) !important}',
      'html[data-liry-pc][data-theme] .hub-grid{grid-template-columns:1fr 1fr !important;gap:10px}',
      'html[data-liry-pc][data-theme] .hub-card{min-width:0;transition:transform .16s var(--pc-ease),background .16s}',
      'html[data-liry-pc][data-theme] .hub-card:hover{transform:translateY(-2px) !important}',
      'html[data-liry-pc][data-theme] .hub-card:active{transform:scale(.96) !important}',
      // на ПК композер в потоке — градиентная «шторка» над ним не нужна (это она висела белой полосой над Tasks)
      'html[data-liry-pc][data-theme] #composer::before{display:none !important}',
      'html[data-liry-pc][data-theme] #pane-chat :is(.cbox,.hub-hello){animation:pcRise .22s ease both}',
      // сообщения появляются с лёгким подъёмом и масштабом
      '@keyframes pcMsgIn{from{opacity:0;transform:translateY(10px) scale(.985)}to{opacity:1;transform:none}}',
      'html[data-liry-pc][data-theme] #msgs>.msg,html[data-liry-pc][data-theme] #msgs>.empty{animation:pcMsgIn .28s var(--pc-ease) both}',

      // сессии (как в мокапе: поиск, чёрная кнопка, профиль внизу)
      'html[data-liry-pc][data-theme] .pc-s-search{display:flex;align-items:center;gap:8px;padding:9px 12px;border-radius:999px;background:var(--bg2);color:var(--mut);font:500 13px var(--lc-font,inherit);margin-bottom:10px}',
      'html[data-liry-pc][data-theme] .pc-s-search input{flex:1;min-width:0;border:0;background:none;color:var(--fg);font:500 13px var(--lc-font,inherit);outline:none}',
      'html[data-liry-pc][data-theme] .pc-s-new{display:flex;align-items:center;justify-content:center;gap:8px;width:100%;padding:11px 12px;border-radius:999px;border:0;background:#111;color:#fff;font:600 13px var(--lc-font,inherit);cursor:pointer;margin-bottom:10px;transition:transform .14s var(--pc-ease),background .16s}',
      'html[data-liry-pc][data-theme] .pc-s-new:hover{background:#000}',
      'html[data-liry-pc][data-theme] .pc-s-new:active{transform:scale(.97)}',
      'html[data-liry-pc][data-theme] .pc-s-list{flex:1;min-height:0;overflow-y:auto;display:flex;flex-direction:column;gap:2px;padding:2px 0}',
      'html[data-liry-pc][data-theme] .pc-s-day{font-size:10.5px;letter-spacing:.08em;color:var(--mut);padding:10px 10px 4px;text-transform:uppercase}',
      'html[data-liry-pc][data-theme] .pc-sess{display:flex;align-items:center;gap:8px;width:100%;padding:9px 10px;border:0;border-radius:10px;background:none;color:var(--fg);font:500 13px var(--lc-font,inherit);cursor:pointer;text-align:left;transition:background .15s,transform .15s var(--pc-ease)}',
      'html[data-liry-pc][data-theme] .pc-sess:hover{background:var(--bg3);transform:translateX(2px)}',
      'html[data-liry-pc][data-theme] .pc-sess:active{transform:scale(.98)}',
      'html[data-liry-pc][data-theme] .pc-sess.on{background:var(--bg3);font-weight:600}',
      'html[data-liry-pc][data-theme] .pc-sess{position:relative}',
      'html[data-liry-pc][data-theme] .pc-sess .pc-s-t{flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      'html[data-liry-pc][data-theme] .pc-sess .pc-dot{flex:none;width:7px;height:7px;border-radius:50%;background:var(--acc)}',
      'html[data-liry-pc][data-theme] .pc-s-ren{flex:none;display:grid;place-items:center;width:24px;height:24px;padding:0;border:0;border-radius:7px;background:transparent;color:var(--mut);cursor:pointer;opacity:0;transition:opacity .15s,background .15s,color .15s}',
      'html[data-liry-pc][data-theme] .pc-sess:hover .pc-s-ren,html[data-liry-pc][data-theme] .pc-s-ren:focus-visible{opacity:1}',
      'html[data-liry-pc][data-theme] .pc-s-ren:hover{background:var(--line);color:var(--fg)}',
      'html[data-liry-pc][data-theme] .pc-s-ren .ic{width:14px;height:14px}',
      'html[data-liry-pc][data-theme] .pc-s-empty{color:var(--mut);font-size:12px;padding:8px 10px}',
      'html[data-liry-pc][data-theme] .pc-s-prof{display:flex;align-items:center;gap:10px;margin-top:8px;padding:9px 10px;border-radius:12px;border:1px solid var(--line);background:var(--bg2);cursor:pointer}',
      'html[data-liry-pc][data-theme] .pc-s-prof:hover{background:var(--bg3)}',
      'html[data-liry-pc][data-theme] .pc-s-prof img{width:28px;height:28px;border-radius:50%}',
      'html[data-liry-pc][data-theme] .pc-s-prof b{display:block;font-size:13px}',
      'html[data-liry-pc][data-theme] .pc-s-prof span{font-size:11px;color:var(--mut)}',
      'html[data-liry-pc][data-theme] .pc-s-tools{display:flex;gap:6px;margin-top:8px}',
      'html[data-liry-pc][data-theme] .pc-s-tools button{flex:1;display:flex;align-items:center;justify-content:center;padding:8px 4px;border-radius:10px;border:1px solid var(--line);background:none;color:var(--fg);cursor:pointer}',
      'html[data-liry-pc][data-theme] .pc-s-tools button:hover{background:var(--bg3)}',
      'html[data-liry-pc][data-theme] .pc-s-tools .ic{width:16px;height:16px}',

      // «Что делает Лири» над терминалом
      'html[data-liry-pc][data-theme] #pc-activity{display:flex;flex-direction:column;gap:6px;padding:14px 16px 12px;border-bottom:1px solid var(--line)}',
      'html[data-liry-pc][data-theme] #pc-activity .pc-a-h{font:700 15px var(--lc-font,inherit);white-space:nowrap}',
      'html[data-liry-pc][data-theme] #pc-activity .pc-a-row{display:flex;align-items:center;gap:9px;font:500 12.5px var(--lc-font,inherit);color:var(--fg)}',
      'html[data-liry-pc][data-theme] #pc-activity .pc-a-row .pc-a-t{margin-left:auto;color:var(--mut);font-size:11px}',
      'html[data-liry-pc][data-theme] #pc-activity .pc-a-row span{overflow:hidden;text-overflow:ellipsis;white-space:nowrap}',
      'html[data-liry-pc][data-theme] #pc-activity .pc-a-bar{height:4px;border-radius:2px;background:var(--bg3);overflow:hidden;margin-top:4px}',
      'html[data-liry-pc][data-theme] #pc-activity .pc-a-bar i{display:block;height:100%;background:var(--fg);border-radius:2px;transition:width .3s}',

      // кнопки панелей в шапке
      'html[data-liry-pc][data-theme] .pc-tgl.on{color:var(--acc) !important}',
      'html[data-liry-pc][data-theme] .pc-tgl{transition:transform .16s var(--pc-ease),color .18s,background .18s}',
      'html[data-liry-pc][data-theme] .pc-tgl:active{transform:scale(.88)}',
      'html[data-liry-pc][data-theme] .liry{transition:transform .32s var(--pc-spring)}',
      'html[data-liry-pc][data-theme] .liry:hover{transform:scale(1.04)}',
      // лёгкий намёк на анимацию появления терминала/консоли
      'html[data-liry-pc][data-theme] #agentlog>*,html[data-liry-pc][data-theme] #xwrap>*{animation:pcRise .18s ease both}',
      // анимации: только transform/opacity — без layout-скачков и blur
      'html[data-liry-pc][data-theme] :is(#send,.pc-s-new,.pc-tgl,.hub-card){will-change:transform}',
      'html[data-liry-pc][data-theme] #composer .cbox{transition:transform .2s var(--pc-ease),box-shadow .2s var(--pc-ease)}',
      'html[data-liry-pc][data-theme] #composer .cbox:focus-within{transform:translateY(-1px)}',
      'html[data-liry-pc][data-theme] #composer #send{transition:transform .16s var(--pc-ease),opacity .16s}',
      'html[data-liry-pc][data-theme] #composer #send:hover{transform:scale(1.06)}',
      'html[data-liry-pc][data-theme] #composer #send:active{transform:scale(.92)}',
      'html[data-liry-pc][data-theme] .pc-s-search{transition:background .18s,box-shadow .18s}',
      'html[data-liry-pc][data-theme] .pc-s-search:focus-within{background:var(--bg3)}',
      'html[data-liry-pc][data-theme] .pc-s-prof{transition:transform .16s var(--pc-ease),background .16s}',
      'html[data-liry-pc][data-theme] .pc-s-prof:hover{transform:translateY(-1px)}',
      'html[data-liry-pc][data-theme] #tree .tn,html[data-liry-pc][data-theme] #tree .modern-tree .li{transition:background .14s,transform .14s var(--pc-ease)}',
      'html[data-liry-pc][data-theme] #tree .tn:hover,html[data-liry-pc][data-theme] #tree .modern-tree .li:hover{background:var(--bg3);transform:translateX(1px)}',
      'html[data-liry-pc][data-theme] #pane-side .side-pane.show{animation:pcFade .2s ease both}',
      'html[data-liry-pc][data-theme] #side-tabs button{transition:color .16s,box-shadow .2s var(--pc-ease)}',
      // кнопка раскладки в шапке
      'html[data-liry-pc][data-theme] .pc-kbd{height:28px;padding:0 9px;margin-right:2px;display:grid;place-items:center;border:0;border-radius:9px;background:transparent;color:var(--mut);font:700 10.5px var(--lc-font,inherit);letter-spacing:.05em;cursor:pointer;transition:background .15s,color .15s,transform .15s var(--pc-ease)}',
      'html[data-liry-pc][data-theme] .pc-kbd:hover{background:var(--bg3);color:var(--fg)}',
      'html[data-liry-pc][data-theme] .pc-kbd:active{transform:scale(.94)}',
      // «Лири печатает» — точки в чате скрыты: статус показывает сфера Лири
      'html[data-liry-pc][data-theme] .status-line.pending-line{display:none !important}',
      // отступы вкладок Context/MCP
      'html[data-liry-pc][data-theme] :is(#sp-context,#sp-mcp){padding:0 12px 14px !important}',
      'html[data-liry-pc][data-theme] .cx-cards{grid-template-columns:repeat(auto-fill,minmax(112px,1fr))}',
      // hover как в opencode: подсветка категории (карточка + её строка), остальное тускнеет,
      // но цветные точки-маркеры категорий остаются яркими и не «уходят»
      'html[data-liry-pc][data-theme] :is(.cx-rows,.cx-cards) :is(.cx-row,.cx-card){transition:opacity .18s ease,background .18s,border-color .18s,transform .18s var(--pc-spring)}',
      'html[data-liry-pc][data-theme] #sp-context.cx-hot .cx-chart{opacity:.32}',
      'html[data-liry-pc][data-theme] #sp-context.cx-hot :is(.cx-row,.cx-card):not(.hot) :is(b,em,svg),html[data-liry-pc][data-theme] #sp-context.cx-hot :is(.cx-row,.cx-card):not(.hot) span:not(.cx-dot),html[data-liry-pc][data-theme] #sp-context.cx-hot :is(.cx-row,.cx-card):not(.hot) .cx-mini{opacity:.3}',
      'html[data-liry-pc][data-theme] #sp-context :is(.cx-row,.cx-card).hot{background:var(--bg3) !important;border-color:color-mix(in srgb,var(--fg) 55%,transparent);transform:translateY(-1px);box-shadow:0 0 0 1px color-mix(in srgb,var(--fg) 45%,transparent),0 6px 18px rgba(0,0,0,.35)}',
      'html[data-liry-pc][data-theme] :is(#sp-context,#sp-mcp){padding:0 12px 14px !important}',
      // общие анимации: пружинистое нажатие и подъём при наведении для всех кнопок интерфейса
      'html[data-liry-pc][data-theme] button{transition:transform .2s var(--pc-spring),background-color .18s,color .18s,border-color .18s,opacity .18s}',
      'html[data-liry-pc][data-theme] :is(.btn,.ibtn,.attach-btn,.hud-pill,.hud-icon-btn,.pc-s-ren):hover{transform:translateY(-1.5px)}',
      'html[data-liry-pc][data-theme] button:not(.pc-winbtn):not(.pc-sess):not(.pc-tgl):not(.hub-card):not(#send):active{transform:scale(.93)}',
      'html[data-liry-pc][data-theme] #top .pill-ibtn:hover{transform:translateY(-1.5px) scale(1.08)}',
      'html[data-liry-pc][data-theme] #top .pill-ibtn:active{transform:scale(.86) !important}',
      'html[data-liry-pc][data-theme] #side-tabs button:hover,html[data-liry-pc][data-theme] .pc-s-tools button:hover{color:var(--fg)}',
      'html[data-liry-pc][data-theme] .pc-s-tools button:active{transform:scale(.9)}',
      'html[data-liry-pc][data-theme] .pc-s-new:hover{transform:translateY(-2px)}',
      'html[data-liry-pc][data-theme] .pc-s-new:active{transform:scale(.96)}',
      // карточки: подъём и лёгкий поворот иконки
      'html[data-liry-pc][data-theme] .hub-card:hover{transform:translateY(-3px) scale(1.012) !important}',
      'html[data-liry-pc][data-theme] .hub-card:hover .hub-ic{transform:scale(1.1) rotate(-6deg)}',
      'html[data-liry-pc][data-theme] .hub-ic{transition:transform .22s var(--pc-spring)}',
      // Лири тихонько «дышит» в ожидании
      '@keyframes pcBreathe{0%,100%{transform:translateY(0)}50%{transform:translateY(-3px)}}',
      'html[data-liry-pc][data-theme] .liry .liry-ring{animation:pcBreathe 4.5s ease-in-out infinite}',
      'html[data-liry-pc][data-theme] .liry:hover .liry-ring{animation-play-state:paused}',
      // кнопка отправки «выпрыгивает», когда появляется текст
      '@keyframes pcSendPop{0%{transform:scale(.7);opacity:.4}60%{transform:scale(1.12)}100%{transform:scale(1);opacity:1}}',
      'html[data-liry-pc][data-theme] #composer #send.ready{animation:pcSendPop .3s var(--pc-spring)}',
      // появление иерархии/команд — заметный пружинистый выезд сбоку + перетекание колонок
      '@keyframes pcPanelL{from{opacity:0;transform:translateX(-56px)}to{opacity:1;transform:none}}',
      '@keyframes pcPanelR{from{opacity:0;transform:translateX(56px)}to{opacity:1;transform:none}}',
      '@keyframes pcPanelIn{from{opacity:0;transform:scale(.96)}to{opacity:1;transform:none}}',
      'html[data-liry-pc][data-theme] #pane-files{animation:pcPanelL .36s cubic-bezier(.22,.9,.24,1.02) both !important}',
      'html[data-liry-pc][data-theme] #pane-side{animation:pcPanelR .36s cubic-bezier(.22,.9,.24,1.02) both !important}',
      '@keyframes pcColsIn{from{opacity:0;transform:scale(.97)}to{opacity:1;transform:none}}',
      'html[data-liry-pc].pc-cols-anim #main{transition:grid-template-columns .32s var(--pc-ease)}',
      'html[data-liry-pc].pc-cols-anim #top.liry-top,html[data-liry-pc].pc-cols-anim #banner{transition:left .32s var(--pc-ease),right .32s var(--pc-ease)}',
      // нажатие кнопок-переключателей панелей: подпрыгивание и «нажатое» состояние
      '@keyframes pcTglPop{0%{transform:scale(1)}35%{transform:scale(.8)}70%{transform:scale(1.14)}100%{transform:scale(1)}}',
      'html[data-liry-pc][data-theme] .pc-tgl.pc-pop{animation:pcTglPop .34s var(--pc-spring)}',
      'html[data-liry-pc][data-theme] .pc-tgl.on{background:var(--fg) !important;color:var(--bg) !important;box-shadow:0 4px 14px color-mix(in srgb,var(--fg) 28%,transparent)}',
      // меню сообщения на ПК — компактный поповер у сообщения, а не шторка на весь экран
      'html[data-liry-pc][data-theme] .mm{background:transparent}',
      'html[data-liry-pc][data-theme] .mm-col{width:300px;max-width:calc(100vw - 16px);max-height:calc(100vh - 16px);gap:6px}',
      'html[data-liry-pc][data-theme] .mm-msg{max-width:100%;max-height:none;display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;padding:8px 12px;border-radius:14px;font-size:12.5px;line-height:1.4;box-shadow:0 6px 22px rgba(0,0,0,.12)}',
      'html[data-liry-pc][data-theme] .mm-react{gap:0;padding:4px 6px}',
      'html[data-liry-pc][data-theme] .mm-r{width:34px;height:34px;font-size:19px}',
      'html[data-liry-pc][data-theme] .mm-r:hover{transform:scale(1.18);background:color-mix(in srgb,var(--lc-t) 8%,transparent)}',
      'html[data-liry-pc][data-theme] .mm-card{width:100%;box-shadow:0 14px 40px rgba(0,0,0,.2)}',
      'html[data-liry-pc][data-theme] .mm-it{padding:8px 12px;font-size:13.5px;border-radius:11px}',
      'html[data-liry-pc][data-theme] .mm-it:hover{background:var(--bg3)}',
      'html[data-liry-pc][data-theme] .mm-it .ic{width:16px;height:16px}',
      'html[data-liry-pc][data-theme] .mm-sep{height:1px;background:var(--line);margin:4px 8px}',
      // плюс-меню: слева, у левого края текстбокса
      'html[data-liry-pc][data-theme] .plus-menu{position:fixed !important;left:0;top:0;bottom:auto !important;transform:translateY(10px) scale(.96);transform-origin:bottom left;width:min(340px,calc(100vw - 24px)) !important;max-height:min(60vh,460px);border-radius:20px;box-shadow:0 18px 48px rgba(0,0,0,.32)}',
      'html[data-liry-pc][data-theme] .plus-menu.on{transform:translateY(0) scale(1) !important}',
      // закрытие плюс-меню — плавное растворение (класс ставит closePlus в chat.js)
      'html[data-liry-pc][data-theme] .plus-menu{transition:opacity .18s ease,transform .22s var(--pc-spring)}',
      'html[data-liry-pc][data-theme] .plus-menu.closing{opacity:0 !important;transform:translateY(8px) scale(.97) !important;pointer-events:none}',
      'html[data-liry-pc][data-theme] .plus-row{padding:8px 10px;border-radius:14px;transition:background .16s,transform .16s var(--pc-spring)}',
      'html[data-liry-pc][data-theme] .plus-row:hover{background:var(--bg3);transform:translateX(2px)}',
      // тосты — поверх любых поповеров (сообщение «Model limits saved» больше не прячется под меню)
      'html[data-liry-pc][data-theme] #toast{z-index:2000 !important}',
      // сегмент-переключатели (All models / Free, тема и т.п.) на всю ширину, без переноса букв
      'html[data-liry-pc][data-theme] .lc-choice{display:flex !important;width:100% !important;min-width:0 !important;padding:4px !important;border:0 !important;border-radius:22px !important;background:var(--bg2) !important;margin:8px 0 !important;gap:3px !important}',
      'html[data-liry-pc][data-theme] .lc-choice button{flex:1;min-width:0;white-space:nowrap;padding:9px 3px;border-radius:18px;font:550 13px var(--lc-font,inherit);color:var(--mut);transition:background .2s,color .2s,transform .16s var(--pc-spring)}',
      'html[data-liry-pc][data-theme] .lc-choice button:hover{color:var(--fg);transform:translateY(-1px)}',
      'html[data-liry-pc][data-theme] .lc-choice button[aria-pressed=true]{background:var(--fg) !important;color:var(--bg) !important;box-shadow:none}',
      // все шиты/меню на ПК — по центру окна, а не на весь экран и не снизу
      'html[data-liry-pc][data-theme] .sh-root{align-items:center !important;justify-content:center !important;padding:24px !important}',
      'html[data-liry-pc][data-theme] .sh-root .sheet{position:relative !important;left:auto !important;right:auto !important;bottom:auto !important;top:auto !important;margin:auto !important;width:min(520px,calc(100vw - 48px)) !important;max-width:520px !important;max-height:min(86vh,880px) !important;border-radius:24px !important;transform:translateY(14px) scale(.97) !important;opacity:0;transition:transform .26s cubic-bezier(.2,.9,.25,1.05),opacity .2s ease}',
      'html[data-liry-pc][data-theme] .sh-root.on .sheet{transform:none !important;opacity:1}',
      // плотное затемнение под диалогом: фон не должен просвечивать и отвлекать
      'html[data-liry-pc][data-theme] .sh-back{background:rgba(3,5,9,.6) !important;backdrop-filter:blur(3px)}',
      // широкие CTA на ПК — центрированная кнопка разумной ширины, а не плацкард на весь шит
      'html[data-liry-pc][data-theme] .btn.wide{width:auto !important;min-width:190px;max-width:360px;margin-left:auto !important;margin-right:auto !important}',
      'html[data-liry-pc][data-theme] .sh-root .sheet.full,html[data-liry-pc][data-theme] .sh-root .sheet.page,html[data-liry-pc][data-theme] .sh-root .sheet.model-sheet{width:min(720px,calc(100vw - 48px)) !important;max-width:720px !important;height:auto !important;max-height:min(86vh,880px) !important}',
      'html[data-liry-pc][data-theme] .sheet .sh-b{overflow-y:auto}',
      'html[data-liry-pc][data-theme] .sh-drag-handle{display:none !important}',
      'html[data-liry-pc][data-theme] .lc-drop-root{display:flex !important;align-items:center !important;justify-content:center !important;padding:24px !important}',
      'html[data-liry-pc][data-theme] .lc-drop-root .lc-scrim{position:absolute !important;inset:0 !important}',
      'html[data-liry-pc][data-theme] .lc-drop-root .lc-sheet.lc-drop{position:relative !important;left:auto !important;right:auto !important;bottom:auto !important;top:auto !important;margin:0 !important;width:min(680px,calc(100vw - 48px)) !important;max-width:680px !important;max-height:min(86vh,880px) !important;border-radius:24px !important}',
      'html[data-liry-pc][data-theme] .lc-sheet.lc-drop{position:relative !important;left:auto !important;right:auto !important;bottom:auto !important;top:auto !important;margin:auto !important;width:min(700px,calc(100vw - 48px)) !important;max-width:700px !important;max-height:min(86vh,880px) !important;border-radius:24px !important;overflow-y:auto !important;animation:pcRise .22s ease both}',
      'html[data-liry-pc][data-theme] .lc-drop .lc-grab{display:none !important}',
      // правая панель: вкладки/кнопки чуть ниже + hover-анимации
      'html[data-liry-pc][data-theme] #pane-side .tsub{padding-top:14px !important}',
      'html[data-liry-pc][data-theme] #pane-side .tsub button:not(.on):hover{transform:translateY(-1px);background:var(--bg3) !important;color:var(--fg)}',
      'html[data-liry-pc][data-theme] #pane-side .tsub .ibtn:hover{transform:translateY(-1px) scale(1.08);background:var(--bg3) !important}',
      'html[data-liry-pc][data-theme] #pane-side .tsub .ibtn:active{transform:scale(.88)}',
      'html[data-liry-pc][data-theme] #side-tabs button:hover{color:var(--fg)}',
      'html[data-liry-pc][data-theme] #agentlog .log-empty{padding:26px 18px;text-align:center}',
      // ресайз колонок: невидимые ручки-разделители с подсветкой
      'html[data-liry-pc][data-theme] .pc-grip{position:absolute;top:0;bottom:0;width:12px;cursor:col-resize;z-index:25;touch-action:none}',
      'html[data-liry-pc][data-theme] .pc-grip.rt{right:0}',
      'html[data-liry-pc][data-theme] .pc-grip.lf{left:0}',
      'html[data-liry-pc][data-theme] #winter{z-index:1600 !important}',
      'html[data-liry-pc][data-theme] .effort-pop{z-index:1650 !important}',
      'html[data-liry-pc][data-theme] .model-ctx{z-index:1640 !important}',
      // короткая сводка контекста/расходов слева от иконок в шапке
      'html[data-liry-pc][data-theme] .pc-usage{display:inline-flex;align-items:center;height:28px;margin-right:8px;padding:0 10px;border-radius:999px;background:color-mix(in srgb,var(--fg) 7%,transparent);color:var(--mut);font:600 11px var(--lc-font,inherit);white-space:nowrap;overflow:hidden;transition:opacity .2s ease,transform .2s var(--pc-spring)}',
      'html[data-liry-pc][data-theme] .pc-usage:hover{transform:translateY(-1px);color:var(--fg)}',
      'html[data-liry-pc][data-theme] .pc-grip:before{content:"";position:absolute;top:0;bottom:0;left:5px;width:3px;border-radius:2px;background:transparent;transition:background .18s,box-shadow .18s}',
      'html[data-liry-pc][data-theme] .pc-grip:hover:before,html[data-liry-pc][data-theme] .pc-grip.drag:before{background:var(--fg);box-shadow:0 0 10px color-mix(in srgb,var(--fg) 45%,transparent)}',
      'html[data-liry-pc][data-theme] .pc-grip.drag{background:color-mix(in srgb,var(--fg) 6%,transparent)}',
      'html[data-liry-pc][data-theme] .pc-grip.lf:before{left:0 !important;right:auto !important}',
      'html[data-liry-pc][data-theme] .pc-grip.rt:before{left:auto !important;right:0 !important}',
      'html[data-liry-pc][data-theme] #pc-sessions,html[data-liry-pc][data-theme] #pane-files,html[data-liry-pc][data-theme] #pane-side{position:relative}',
      // голосовой ввод на ПК — внутри композера (композер растёт вверх, чат не перекрывается)
      'html[data-liry-pc][data-theme] #composer{display:flex;flex-direction:column;gap:8px}',
      'html[data-liry-pc][data-theme] .voice-dock{position:static !important;inset:auto !important;background:transparent !important;pointer-events:auto !important;display:block !important;width:100% !important}',
      'html[data-liry-pc][data-theme] .voice-dock .voice-modal-card{width:100% !important;max-width:none !important;margin:0 !important;border-radius:22px !important;padding:12px 14px 10px !important;background:var(--sheet,var(--bg2)) !important;box-shadow:0 8px 28px rgba(0,0,0,.12) !important;animation:pcVoiceIn .32s cubic-bezier(.2,.9,.25,1.05) both}',
      '@keyframes pcVoiceIn{from{opacity:0;transform:translateY(12px) scale(.985)}to{opacity:1;transform:none}}',
      'html[data-liry-pc][data-theme] .voice-dock .voice-actions{margin-top:4px}',
      // «дышащая» сфера Лири во время записи голоса
      '@keyframes pcVoicePulse{0%,100%{box-shadow:0 0 0 0 color-mix(in srgb,var(--fg) 28%,transparent)}50%{box-shadow:0 0 0 12px transparent}}',
      'html[data-liry-pc][data-pc-voice="1"] .liry .liry-ring{animation:pcVoicePulse 1.2s ease-in-out infinite;transform:scale(1.05)}',
      // fast/persistent режимы: переливающийся фон композера
      // быстрый режим влияет и на ползунок reasoning: подпись/полоса пульсируют
      'html[data-liry-pc][data-pc-fast="1"] .effort-pill.on{animation:pcTglPop .34s var(--pc-spring)}',
      'html[data-liry-pc][data-theme] #composer #send.ready{animation:pcSendPop .3s var(--pc-spring)}',
      'html[data-liry-pc][data-theme] #tree .tn:hover,html[data-liry-pc][data-theme] #tree .modern-tree .li:hover{transform:translateX(2px)}',
    ].join('\n');
    document.head.append(st);

    // полоска перетаскивания + двойной клик = развернуть/свернуть
    if(!root.hasAttribute('data-liry-tauri')){
      const drag=document.createElement('div');
      drag.id='pc-drag';
      document.body.append(drag);
      drag.addEventListener('dblclick',()=>D.send('win:maximize',{}));
    } else {
      // Tauri: окно без системной рамки — своя шапка: бренд «Liry Code» над поиском,
      // кнопки свернуть/развернуть/закрыть в стиле Liry, перетаскивание и ресайз за края
      try{
        const O=window.OCM;
        const SVG={
          min:'<svg viewBox="0 0 16 16" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M3.5 8h9"/></svg>',
          max:'<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.5" stroke-linejoin="round"><rect x="3" y="3" width="10" height="10" rx="2.2"/></svg>',
          x:'<svg viewBox="0 0 16 16" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M4 4l8 8M12 4l-8 8"/></svg>'
        };
        const bar=document.createElement('div');
        bar.id='pc-title';
        const brand=document.createElement('div');
        brand.className='pc-brand';
        try{
          // фирменная иконка Лири: белый градиентный скруглённый квадрат с >_ (единая для обеих тем)
          const _sp=document.createElement('span');
          _sp.innerHTML='<svg viewBox="0 0 24 24" width="20" height="20" style="display:block"><defs><linearGradient id="liryIconG" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="#ffffff"/><stop offset="1" stop-color="#dcdcdc"/></linearGradient></defs><rect x="2" y="2" width="20" height="20" rx="5.5" fill="url(#liryIconG)"/><path d="M7 8.2 11.3 12 7 15.8" fill="none" stroke="#141414" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round"/><path d="M12.4 15.8h5" stroke="#8f8f8f" stroke-width="2.1" stroke-linecap="round"/></svg>';
          _sp.style.cssText='display:inline-flex;flex:none';
          brand.append(_sp);
        }catch(e){}
        brand.append(document.createTextNode('Liry Code'));
        const kbdBtn=document.createElement('button');
        kbdBtn.type='button';kbdBtn.className='pc-kbd';kbdBtn.title=O.tr('Switch keyboard layout (Alt+Shift)','Сменить раскладку (Alt+Shift)');kbdBtn.textContent='РУ';
        let lastKbdClick=0;
        kbdBtn.addEventListener('click',e=>{e.stopPropagation();lastKbdClick=Date.now();try{const r=JSON.parse(D.send('win:kbd',{})||'{}');kbdBtn.textContent=r&&r.lang==='ru'?'РУ':'EN'}catch(_){kbdBtn.textContent=kbdBtn.textContent==='РУ'?'EN':'РУ'}});
        // кнопка показывает РЕАЛЬНУЮ раскладку: юзер может менять её своим системным кейбиндом.
        // Пауза после клика: ответ RPC авторитетен, поллер не должен его перебивать чтением в гонке.
        setInterval(()=>{if(Date.now()-lastKbdClick<1500)return;try{const r=JSON.parse(D.send('win:lang',{})||'{}');if(r&&r.lang){const t=r.lang==='ru'?'РУ':'EN';if(kbdBtn.textContent!==t)kbdBtn.textContent=t}}catch(_){}},800);
        const winBox=document.createElement('div');
        winBox.className='pc-win';
        winBox.append(kbdBtn);
        const wbtn=(cls,svg,label,fn)=>{
          const b=document.createElement('button');
          b.type='button';b.className='pc-winbtn '+cls;b.title=label;b.setAttribute('aria-label',label);
          b.innerHTML=svg;
          b.addEventListener('click',e=>{e.stopPropagation();fn()});
          return b;
        };
        winBox.append(
          wbtn('min',SVG.min,O.tr('Minimize','Свернуть'),()=>D.send('win:minimize',{})),
          wbtn('max',SVG.max,O.tr('Maximize','Развернуть'),()=>D.send('win:maximize',{})),
          wbtn('x',SVG.x,O.tr('Close','Закрыть'),()=>D.send('win:close',{}))
        );
        bar.append(brand,winBox);
        bar.addEventListener('mousedown',e=>{
          if(e.button!==0)return;
          if(e.target&&e.target.closest&&e.target.closest('.pc-winbtn'))return;
          D.send('win:drag',{});
        });
        bar.addEventListener('dblclick',e=>{
          if(e.target&&e.target.closest&&e.target.closest('.pc-winbtn'))return;
          D.send('win:maximize',{});
        });
        document.body.append(bar);
        ['w','e','n','s','nw','ne','sw','se'].forEach(dir=>{
          const el=document.createElement('div');
          el.className='pc-rs pc-rs-'+dir;
          el.addEventListener('mousedown',e=>{ if(e.button===0){ e.preventDefault(); D.send('win:resize',{dir:dir.toUpperCase()}); } });
          document.body.append(el);
        });
      }catch(e){}
    }

    // Стилизованное выделение текста: вместо системной синей заливки — ч/б капсулы
    // со скруглёнными углами и тонким контуром, в тон теме (светлая/тёмная).
    // Реальный ::selection в Chromium не умеет border-radius/outline, поэтому рисуем
    // подложку по client-rect'ам выделения, а нативное выделение делаем прозрачным.
    try{
      const selStyle=document.createElement('style');
      selStyle.textContent=[
        // поля ввода оставляем с обычным (но ч/б) выделением, чтобы было видно, что выделено
        'html[data-liry-pc] ::selection{background:transparent !important;color:inherit !important;text-shadow:none !important}',
        'html[data-liry-pc] :is(input,textarea,[contenteditable="true"])::selection{background:color-mix(in srgb,var(--fg) 22%,transparent) !important;color:inherit !important}',
        'html[data-liry-pc][data-pc-input-sel="1"] input::selection{background:transparent !important;color:inherit !important}',
        // страховка: если капсулы почему-то не нарисовались — возвращаем обычное ч/б выделение
        'html[data-liry-pc].pc-sel-fallback :is(#msgs,#agentlog,#pane-news,#pc-sessions,#pane-side,#pane-files,#top) ::selection{background:color-mix(in srgb,var(--fg) 20%,transparent) !important;color:inherit !important}',
        '#pc-sel{position:fixed;inset:0;pointer-events:none;z-index:35;overflow:hidden}',
        '#pc-sel i{position:absolute;display:block;border-radius:7px;background:color-mix(in srgb,var(--fg) 12%,transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--fg) 46%,transparent)}',
        'html[data-theme="opencode"] #pc-sel i,#pc-sel i.pc-sel-dark{background:color-mix(in srgb,var(--fg) 13%,transparent);box-shadow:inset 0 0 0 1px color-mix(in srgb,var(--fg) 58%,transparent)}',
      ].join('\n');
      document.head.append(selStyle);
      const layer=document.createElement('div');
      layer.id='pc-sel';layer.setAttribute('aria-hidden','true');
      document.body.append(layer);
      let selRaf=0,lastKey='';
      const drawSel=()=>{
        selRaf=0;
        const rootEl=document.documentElement;
        const dark=rootEl.dataset.theme==='opencode';
        const hideLayer=()=>{if(layer.childNodes.length)layer.textContent='';lastKey=''};
        const paint=(rects,key)=>{
          if(key===lastKey)return;
          lastKey=key;
          const frag=document.createDocumentFragment();
          for(const r of rects){
            const i=document.createElement('i');
            if(dark)i.className='pc-sel-dark';
            i.style.left=(r.left-2)+'px';
            i.style.top=(r.top+.5)+'px';
            i.style.width=(r.width+4)+'px';
            i.style.height=(r.height-1)+'px';
            frag.append(i);
          }
          layer.textContent='';
          layer.append(frag);
        };
        // 1) выделение в однострочном поле ввода — та же скруглённая капсула с контуром
        const ae=document.activeElement;
        const singleInput=ae&&ae.tagName==='INPUT'&&/^(text|search|email|url|tel|)$/i.test(ae.type||'text');
        if(singleInput&&typeof ae.selectionStart==='number'&&ae.selectionEnd>ae.selectionStart){
          try{
            const cs=getComputedStyle(ae),rc=ae.getBoundingClientRect();
            const cv=document.createElement('canvas').getContext('2d');
            cv.font=(cs.fontStyle||'normal')+' '+(cs.fontWeight||'400')+' '+(cs.fontSize||'13px')+' '+(cs.fontFamily||'sans-serif');
            const padL=parseFloat(cs.paddingLeft)||0,padR=parseFloat(cs.paddingRight)||0,padT=parseFloat(cs.paddingTop)||0,padB=parseFloat(cs.paddingBottom)||0;
            const val=String(ae.value||'');
            const pre=cv.measureText(val.slice(0,ae.selectionStart)).width;
            const selW=cv.measureText(val.slice(ae.selectionStart,ae.selectionEnd)).width;
            const maxW=Math.max(0,rc.width-padL-padR);
            const s0=pre-(ae.scrollLeft||0),s1=s0+selW;
            const c0=Math.max(0,Math.min(maxW,s0)),c1=Math.max(0,Math.min(maxW,s1));
            if(rc.width>10&&rc.height>8&&c1-c0>1){
              const fs=parseFloat(cs.fontSize)||13;
              const innerH=rc.height-padT-padB;
              const lh=Math.min(innerH,Math.max(fs*1.32,padT+fs*1.2));
              const left=rc.left+padL+c0,top=rc.top+padT+Math.max(0,(innerH-lh)/2),w=c1-c0;
              const key='i'+Math.round(left)+','+Math.round(top)+','+Math.round(w)+','+Math.round(lh);
              rootEl.dataset.pcInputSel='1';
              rootEl.classList.remove('pc-sel-fallback');
              paint([{left:left+2,top:top,w:w-4,height:lh}],key);
              return;
            }
          }catch(e){}
        }
        if(rootEl.dataset.pcInputSel)delete rootEl.dataset.pcInputSel;
        // 2) выделение обычного текста в контенте — по client-rect'ам диапазона
        const sel=window.getSelection?window.getSelection():null;
        if(!sel||sel.isCollapsed||!sel.rangeCount){hideLayer();rootEl.classList.remove('pc-sel-fallback');return}
        const range=sel.getRangeAt(0);
        const anc=range.commonAncestorContainer;
        const hostEl=anc.nodeType===1?anc:anc.parentElement;
        if(!hostEl||hostEl.closest('input,textarea,[contenteditable="true"],.sh-root,.lc-drop-root,.mm,.xterm')){hideLayer();rootEl.classList.remove('pc-sel-fallback');return}
        if(!hostEl.closest('#msgs,#agentlog,#pane-news,#pc-sessions,#pane-side,#pane-files,#top')){hideLayer();rootEl.classList.remove('pc-sel-fallback');return}
        if(hostEl.closest('code,pre')){hideLayer();rootEl.classList.add('pc-sel-fallback');return}
        let rects=[];
        try{rects=range.getClientRects()}catch(e){rects=[]}
        let key=dark?'d':'l';
        const smooth=[];
        for(let k=0;k<rects.length&&smooth.length<400;k++){
          const r=rects[k];
          if(r.width<2||r.height<2)continue;
          if(r.bottom<-20||r.top>innerHeight+20||r.right<0||r.left>innerWidth)continue;
          smooth.push(r);
          key+='|'+Math.round(r.left)+','+Math.round(r.top)+','+Math.round(r.width)+','+Math.round(r.height);
        }
        if(!smooth.length){hideLayer();rootEl.classList.add('pc-sel-fallback');return}
        rootEl.classList.remove('pc-sel-fallback');
        paint(smooth,key);
      };
      const queueSel=()=>{if(!selRaf)selRaf=requestAnimationFrame(drawSel)};
      document.addEventListener('selectionchange',queueSel);
      window.addEventListener('scroll',queueSel,true);
      window.addEventListener('resize',queueSel);
      // виртуальные списки/стриминг текста могут менять выделение без selectionchange
      setInterval(queueSel,450);
    }catch(e){}

    // полный экран: main шлёт событие, прячем отступ от кнопок окна
    if(window.OCM&&window.OCM.on)window.OCM.on('pc-fullscreen',d=>root.classList.toggle('pc-fullscreen',!!(d&&d.on)));

    // зимнее оформление (снег) включено по умолчанию — как в мобильной Liry Code;
    // один раз принудительно включаем, даже если прошлые сборки ПК сохранили winter=false
    setTimeout(()=>{
      try{
        const O=window.OCM;
        if(O&&O.S&&O.S.opts&&O.saveOpts&&!store.get('winterOn',false)){
          O.S.opts.winter=true;O.saveOpts();store.set('winterOn',true);
          if(O.winter&&O.winter.sync)O.winter.sync();
        }
      }catch(e){}
    },700);

    // ---- тултипы в стиле Liry: нативный title заменяем на стилизованный поповер ----
    try{
      const tip=document.createElement('div');
      tip.className='pc-tip';
      document.body.append(tip);
      let tipCur=null;
      // title переносится в data-tip навсегда: нативный тултип больше никогда не появится
      const grabTitle=el=>{if(el._tipMoved)return;el._tipMoved=1;el.dataset.tip=el.getAttribute('title')||'';el.removeAttribute('title')};
      document.addEventListener('mouseover',e=>{
        if(document.querySelector('.effort-pop,.model-ctx')){tip.classList.remove('on');tipCur=null;return}
        const el=e.target&&e.target.closest?e.target.closest('[title],[data-tip]'):null;
        if(!el||el.closest('.xterm')){tip.classList.remove('on');tipCur=null;return}
        if(tipCur===el&&tip.classList.contains('on'))return;
        tipCur=el;grabTitle(el);
        const t=el.dataset.tip||'';
        if(!t){tip.classList.remove('on');return}
        tip.textContent=t;tip.classList.add('on');
        requestAnimationFrame(()=>{
          const r=el.getBoundingClientRect();
          const w=tip.offsetWidth,h0=tip.offsetHeight;
          let left=r.left+r.width/2-w/2;left=Math.max(8,Math.min(left,innerWidth-w-8));
          let top=r.bottom+8;if(top+h0>innerHeight-8)top=r.top-h0-8;
          tip.style.left=left+'px';tip.style.top=top+'px';
        });
      });
      document.addEventListener('mouseout',e=>{
        if(tipCur&&(!e.relatedTarget||!tipCur.contains(e.relatedTarget))){
          tipCur=null;tip.classList.remove('on');
        }
      });
      window.addEventListener('scroll',()=>{tip.classList.remove('on')},true);
    }catch(e){}

    // ---- сессии: постоянная левая колонка (как в мокапе) ----
    function buildSidebar(){
      const O=window.OCM;
      if(!O||!O.h||!O.S)return false;
      const main=O.$('#main');
      if(!main)return false;
      if(O.$('#pc-sessions'))return true;
      const h=O.h,S=O.S;
      const list=h('div',{class:'pc-s-list'});
      const q=h('input',{type:'text',placeholder:O.tr?O.tr('Search','Поиск'):'Поиск',autocomplete:'off',oninput:()=>draw()});
      const search=h('label',{class:'pc-s-search'},O.icon?O.icon('search'):null,q);
      const newBtn=h('button',{class:'pc-s-new',onclick:()=>{try{if(O.setTab)O.setTab('chat');O.newSession&&O.newSession()}catch(e){}}},
        O.icon?O.icon('plus'):null,h('span',null,O.tr?O.tr('New chat','Новый чат'):'Новый чат'));
      const prof=h('div',{class:'pc-s-prof',onclick:()=>O.openSettings&&O.openSettings()},
        (window.OCM_LIRY_ASSETS&&window.OCM_LIRY_ASSETS.poster)?h('img',{src:window.OCM_LIRY_ASSETS.poster,alt:''}):null,
        h('div',{class:'pc-s-prof-t'},
          h('b',null,'Liry Code'),
          h('span',null,O.tr('Local project','Локальный проект')),
          h('span',{class:'pc-s-set'},O.icon?O.icon('sliders'):null,O.tr('Settings','Настройки'))));
      const tools=h('div',{class:'pc-s-tools'},
        h('button',{title:O.tr('File hierarchy','Иерархия файлов'),onclick:()=>{try{if(O.setTab)O.setTab('files')}catch(e){}}},O.icon?O.icon('folder'):null),
        h('button',{title:O.tr('Feed','Лента'),onclick:()=>{try{if(O.setTab)O.setTab('news')}catch(e){}}},O.icon?O.icon('chat'):null),
        h('button',{title:O.tr('Commands & terminal','Команды и терминал'),onclick:()=>{try{if(O.setTab)O.setTab('term')}catch(e){}}},O.icon?O.icon('terminal'):null),
        h('button',{title:O.tr('Open current session in chat','Открыть текущую сессию в чате'),onclick:()=>{
          try{
            // самая свежая сессия (или открытая сейчас) возвращается в чат
            const arr=Array.isArray(S.sessions)?S.sessions.slice():[];
            arr.sort((a,b)=>((b.time&&b.time.updated)||0)-((a.time&&a.time.updated)||0));
            const id=S.sid||(arr[0]&&arr[0].id);
            if(O.setTab)O.setTab('chat');
            if(id&&O.openSession)O.openSession(id);
            const ta=O.$('#composer textarea');if(ta)ta.focus();
          }catch(e){}
        }},O.icon?O.icon('play'):null));
      const box=h('div',{id:'pc-sessions'},search,newBtn,list,prof,tools);
      main.insertBefore(box,main.firstChild);

      const busyCheck=id=>O.isSessionBusy?O.isSessionBusy(id):!!(S.status&&S.status[id]&&S.status[id].type!=='idle');
      const unreadCheck=id=>O.hasUnreadMessages?O.hasUnreadMessages(id):Number((S.unread&&S.unread[id])||0);
      const dayKey=t=>{const d=new Date(t),n=new Date(),a=new Date(n.getFullYear(),n.getMonth(),n.getDate()).getTime(),b=new Date(d.getFullYear(),d.getMonth(),d.getDate()).getTime(),diff=Math.round((a-b)/864e5);return diff<=0?0:diff===1?1:2};
      const DAYS=[O.tr?O.tr('TODAY','СЕГОДНЯ'):'СЕГОДНЯ',O.tr?O.tr('YESTERDAY','ВЧЕРА'):'ВЧЕРА',O.tr?O.tr('EARLIER','РАНЬШЕ'):'РАНЬШЕ'];
      let raf=0;
      // переименование чата: правый клик по строке или карандаш при наведении
      const renameChat=async x=>{
        try{
          const O2=window.OCM;
          const cur=O2.sessionTitle?O2.sessionTitle(x):(x.title||'');
          const v=await O2.ask(O2.tr('Rename chat','Переименовать чат'),O2.tr('Chat title','Название чата'),cur);
          const t=(v==null?'':String(v)).trim();
          if(!t||t===cur)return;
          await O2.api('PATCH','/session/'+encodeURIComponent(x.id),{title:t});
          if(Array.isArray(S.sessions)){const i=S.sessions.findIndex(s=>s.id===x.id);if(i>=0)S.sessions[i]=Object.assign({},S.sessions[i],{title:t})}
          draw();
          O2.toast&&O2.toast(O2.tr('Chat renamed','Чат переименован'),1200);
        }catch(e){const O2=window.OCM;O2.toast&&O2.toast((e&&e.message)||O2.tr('Could not rename','Не удалось переименовать'),2500)}
      };
      function draw(){
        raf=0;
        const f=(q.value||'').trim().toLowerCase();
        const items=(S.sessions||[]).filter(x=>!f||String(O.sessionTitle?O.sessionTitle(x):(x.title||'')).toLowerCase().includes(f)).slice().sort((a,b)=>((b.time&&b.time.updated)||0)-((a.time&&a.time.updated)||0));
        list.textContent='';
        if(!items.length){list.append(h('div',{class:'pc-s-empty'},O.tr?O.tr('No chats yet','Чатов пока нет'):'Чатов пока нет'));return}
        let last=-1;
        for(const x of items){
          const g=dayKey((x.time&&x.time.updated)||Date.now());
          if(g!==last){last=g;list.append(h('div',{class:'pc-s-day'},DAYS[g]))}
          const cur=x.id===S.sid,busy=busyCheck(x.id),unread=unreadCheck(x.id);
          const open=()=>{try{if(O.setTab)O.setTab('chat');O.openSession&&O.openSession(x.id)}catch(e){}};
          const row=h('div',{class:'pc-sess'+(cur?' on':''),role:'button',tabindex:'0',
            onclick:open,
            onkeydown:e=>{if(e.key==='Enter'||e.key===' '){e.preventDefault();open()}},
            oncontextmenu:e=>{e.preventDefault();e.stopPropagation();renameChat(x)}},
            busy?h('span',{class:'spin sess-spin'}):null,
            h('span',{class:'pc-s-t'},O.sessionTitle?O.sessionTitle(x):(x.title||O.tr('Chat','Чат'))),
            unread>0&&!busy?h('i',{class:'pc-dot'}):null,
            h('button',{class:'pc-s-ren',type:'button',title:O.tr('Rename chat','Переименовать чат'),'aria-label':O.tr('Rename chat','Переименовать чат'),
              onclick:e=>{e.stopPropagation();renameChat(x)}},O.icon?O.icon('edit'):null));
          list.append(row);
        }
      }
      const redraw=()=>{if(!raf)raf=requestAnimationFrame(draw)};
      if(O.bus&&O.bus.on){['sessions','status','open','session'].forEach(e=>O.bus.on(e,redraw))}
      // иерархия файлов должна быть заполнена сразу, а не пустым белым столбцом
      if(O.refreshFiles){
        const rf=()=>{if(S.dir){try{O.refreshFiles(false)}catch(e){}}};
        if(O.bus&&O.bus.on)['open','files','session'].forEach(e=>O.bus.on(e,rf));
        // 'server' приходит каждые 5с: дёргаем файлы только пока дерево пустое
        if(window.OCM&&O.on&&O.on('server',()=>{const t=O.$('#tree');if(!t||!t.children.length)rf()}));
        // ядро могло быть ещё не готово на первом запросе — добираем до 10 раз, пока дерево пустое
        let tries=0;
        const tick=setInterval(()=>{
          tries++;
          const tree=O.$('#tree');
          if(tries>10||(tree&&tree.children.length)){clearInterval(tick);return}
          rf();
        },1500);
        setTimeout(rf,600);
      }
      draw();
      return true;
    }

    // ---- «Что делает Лири» над терминалом (по последним tool-шагам сессии) ----
    function buildActivity(){
      const O=window.OCM;
      if(!O||!O.$||!O.h)return false;
      const side=O.$('#pane-side');
      if(!side)return false;
      if(O.$('#pc-activity'))return true;
      const h=O.h,S=O.S;
      const box=h('div',{id:'pc-activity'});
      const tabs=side.querySelector('#side-tabs');
      if(tabs)side.insertBefore(box,tabs); else side.insertBefore(box,side.firstChild);
      const ICON={bash:'terminal',read:'doc',edit:'edit',write:'edit',patch:'edit',multiedit:'edit',grep:'search',glob:'search',list:'folder',webfetch:'globe',websearch:'search',codesearch:'search',task:'bot',todowrite:'check',question:'help'};
      let raf=0;
      function draw(){
        raf=0;
        box.textContent='';
        box.append(h('div',{class:'pc-a-h'},O.tr?O.tr('What Liry is doing','Что делает Лири'):'Что делает Лири'));
        let steps=[];
        try{
          const msgs=O.visibleMsgs?O.visibleMsgs(S.sid):[];
          for(let i=msgs.length-1;i>=0&&steps.length<6;i--){
            const m=msgs[i]; if(!m.info||m.info.role!=='assistant')continue;
            for(const p of (m.parts||[])){
              if(p.type==='tool'){
                const st=p.state||{};
                let name=p.tool||'tool';
                let arg2='';
                try{const inp=st.input||{};arg2=inp.filePath||inp.path||inp.command||inp.pattern||inp.url||inp.query||'';}catch(e){}
                steps.push({name,arg2,done:st.status==='completed'||st.status==='error',running:st.status==='running'||st.status==='pending',err:st.status==='error'});
              }
            }
          }
        }catch(e){}
        steps=steps.slice(0,5);
        if(!steps.length){ box.append(h('div',{class:'pc-a-row',style:{color:'var(--mut)'}},O.tr('Quiet — Liry is waiting for a task','Пока тихо — Лири ждёт задачу'))); return; }
        for(const s of steps){
          const ok=s.done&&!s.err;
          box.append(h('div',{class:'pc-a-row'},
            h('span',{class: ok?'pc-a-ok':'pc-a-run',style:{width:'16px',display:'inline-flex',justifyContent:'center'}}, ok?'✓':(s.err?'!':'•')),
            h('span',null,(s.name.charAt(0).toUpperCase()+s.name.slice(1))+(s.arg2?' '+String(s.arg2).replace(/\\/g,'/').split('/').slice(-2).join('/'):'')),
            h('span',{class:'pc-a-t'}, ok?O.tr('done','готово'):(s.running?O.tr('running','идёт'):''))));
        }
      }
      const redraw=()=>{if(!raf)raf=requestAnimationFrame(draw)};
      if(O.bus&&O.bus.on){['open','msg','part','session','status'].forEach(e=>O.bus.on(e,redraw))}
      draw();
      return true;
    }

    // ---- вкладка «Контекст»: расход контекста как в opencode, в стиле Liry ----
    const fmtTok=n=>n>=1e6?(n/1e6).toFixed(1)+'M':n>=1000?Math.round(n/1000)+'k':String(Math.round(n||0));
    const CAT_RU={Files:'Файлы',Images:'Картинки',Shell:'Терминал',Messages:'Сообщения',Thinking:'Размышления',Tools:'Инструменты'};
    const CAT_COL={Files:'#8b93ff',Images:'#59c3c3',Shell:'#6fbf8b',Messages:'#c8a2ff',Thinking:'#f0b86e',Tools:'#9aa0a6'};
    function buildContext(){
      const O=window.OCM;const host=O&&O.$('#sp-context');if(!host)return false;
      const h=O.h;
      if(host._built)return true;host._built=1;
      O.renderContextTab=()=>{
        try{
        const S=O.S;const msgs=O.visibleMsgs(S.sid)||[];
        const cats={Files:0,Images:0,Shell:0,Messages:0,Thinking:0,Tools:0};
        const outSeries=[];
        for(const m of msgs){
          const i=m.info||{};const t=i.tokens||{};
          if(i.role==='assistant'){outSeries.push((t.output||0));cats.Thinking+=(t.reasoning||0)}
          for(const p of (m.parts||[])){
            const len=String(p.text||p.reasoning||'').length;
            if(p.type==='text')cats.Messages+=len/4;
            else if(p.type==='file'&&(p.mime||'').startsWith('image/'))cats.Images+=Math.max(200,(p.url||'').length/4);
            else if(p.type==='tool'){
              const st=p.state||{};const outS=String(st.output||(st.metadata&&st.metadata.output)||'');
              const tk=outS.length/4||0;
              if(['bash','shell','webfetch','websearch','codesearch'].includes(p.tool))cats.Shell+=tk;else cats.Files+=tk;
            }
          }
        }
        const last=[...msgs].reverse().find(x=>x.info&&x.info.role==='assistant');
        const lt=(last&&last.info.tokens)||{};
        const cr=(lt.cache&&lt.cache.read)||0,cw=(lt.cache&&lt.cache.write)||0;
        let used=(lt.input||0)+(lt.output||0)+(lt.reasoning||0)+cr+cw;
        // лимит контекста — из конфига текущей модели (напр. 256k для glm-5-3-flash), fallback — usage ядра
        const u=O.contextUsage?O.contextUsage(S.sid):null;
        const mi=S.model&&O.modelInfo(S.model.providerID,S.model.modelID);
        let lim=(mi&&mi.limit&&mi.limit.context)||(u&&u.lim)||0;
        let pct=lim?Math.min(100,Math.round(used*100/lim)):((u&&u.pct)||0);
        // реальный cache hit по всем ответам сессии: sum(cache.read) / (input + cache.read + write)
        let sumIn=0,sumRead=0,sumWrite=0;
        for(const m of msgs){const t=(m.info&&m.info.tokens)||{};
          if(m.info.role==='assistant'){sumIn+=(t.input||0);sumRead+=((t.cache&&t.cache.read)||0);sumWrite+=((t.cache&&t.cache.write)||0)}}
        const hit=(sumIn+sumRead+sumWrite)>0?Math.min(100,Math.round(sumRead*100/(sumIn+sumRead+sumWrite))):0;
        const total=Object.values(cats).reduce((a,b)=>a+b,0)||1;
        // без рефреша, если данные не изменились — иначе вкладка мигает
        const sig=pct+'|'+hit+'|'+fmtTok(used)+'|'+Object.values(cats).map(v=>Math.round(v)).join(',');
        if(host._lastSig===sig){const bf=host.querySelector('.cx-bar i');if(bf)bf.style.width=pct+'%';return}
        host._lastSig=sig;
        // оценка, когда токенной статистики ещё нет — вкладка не должна быть пустой при живом чате
        if(!used){const est=Math.round(total);if(est){used=est;if(lim)pct=Math.min(100,Math.round(used*100/lim));else pct=0}}
        if(window.__cxDbg)window.__cxDbg={msgs:msgs.length,used:used,pct:pct,lim:lim,cats:cats,sid:S.sid};
        host.textContent='';
        const head=h('div',{class:'cx-head'},
          h('div',{class:'cx-big'},h('b',null,pct+'%'),h('span',null,' · '+fmtTok(used)+' / '+(lim?fmtTok(lim):'—'))),
          h('div',{class:'cx-sub'},'Cache hit '+hit+'%'));
        const barFill=h('i',{style:{width:'0%'}});
        const bar=h('div',{class:'cx-bar'},barFill);
        const cards=h('div',{class:'cx-cards'});
        let idx=0;
        Object.keys(cats).forEach(k=>{
          const v=Math.round(cats[k]);if(v<=0)return;
          const w=Math.max(4,Math.round(v*100/total));
          cards.append(h('div',{class:'cx-card','data-v':String(v),'data-lim':String(lim||0),'data-k':k,style:{animationDelay:(idx++*60)+'ms'}},
            h('span',{class:'cx-dot',style:{background:CAT_COL[k]}}),
            h('b',null,O.tr(k,CAT_RU[k])),
            h('em',null,fmtTok(v)+' · '+w+'%')));
        });
        const max=Math.max(1,...outSeries);
        const chart=h('div',{class:'cx-chart'});
        const bars=[];
        outSeries.slice(-24).forEach((v,i)=>{const b=h('i',{'data-v':String(v),'data-i':String(i),style:{height:'0%',animationDelay:(i*22)+'ms'}});bars.push([b,v]);chart.append(b)});
        // мало точек — узкие бары слева (как в opencode), много — на всю ширину
        if(outSeries.length<=28){bars.forEach(([b])=>{b.style.flex='0 0 6px'})}
        const chartTip=h('span',{class:'cx-chart-tip'});
        chart.append(chartTip);
        if(!chart._cxBarWired){chart._cxBarWired=1;
          chart.addEventListener('mouseover',e=>{
            const b=e.target&&e.target.closest?e.target.closest('i[data-v]'):null;
            const tip=chart.querySelector('.cx-chart-tip');
            if(!b||!tip)return;
            chart.classList.add('ax');
            chart.querySelectorAll('i.hot').forEach(x=>x.classList.remove('hot'));
            b.classList.add('hot');
            tip.textContent='#'+(Number(b.dataset.i)+1)+' · +'+fmtTok(Number(b.dataset.v));
            tip.style.left=b.offsetLeft+'px';
            tip.classList.add('on');
          });
          chart.addEventListener('mouseleave',()=>{
            chart.classList.remove('ax');
            chart.querySelectorAll('i.hot').forEach(x=>x.classList.remove('hot'));
            const tip=chart.querySelector('.cx-chart-tip');if(tip)tip.classList.remove('on');
          });
        }
        const rows=h('div',{class:'cx-rows'});
        Object.keys(cats).forEach((k,i)=>{
          const v=Math.round(cats[k]);if(v<=0)return;
          const p=Math.round(v*100/total);
          rows.append(h('div',{class:'cx-row','data-v':String(v),'data-lim':String(lim||0),'data-k':k,style:{animationDelay:(i*40)+'ms'}},O.icon(CAT_COL[k]==='#6fbf8b'?'terminal':'doc'),
            h('span',null,O.tr(k,CAT_RU[k])),h('i',{class:'cx-mini'},h('u',{style:{width:p+'%'}})),h('b',null,fmtTok(v)),h('em',null,p+'%')));
        });
        // hover как в opencode: только фон-подсветка категории (карточка + её строка),
        // остальное тускнеет, текст не меняется, точки-маркеры остаются яркими
        if(!host._cxWired){host._cxWired=1;
          const clear=()=>{
            host.classList.remove('cx-hot');
            host.querySelectorAll('.hot').forEach(x=>x.classList.remove('hot'));
          };
          host.addEventListener('mouseover',e=>{
            const r=e.target&&e.target.closest?e.target.closest('.cx-row,.cx-card'):null;
            if(!r||!host.contains(r)){clear();return}
            host.classList.add('cx-hot');
            host.querySelectorAll('.hot').forEach(x=>x.classList.remove('hot'));
            const k=r.dataset.k;
            host.querySelectorAll('[data-k="'+k+'"]').forEach(x=>x.classList.add('hot'));
          });
          host.addEventListener('mouseleave',clear);
        }
        host.append(head,bar,
          h('div',{class:'cx-sec'},O.tr('Context used','Занято контекстом')),cards,
          h('div',{class:'cx-sec'},O.tr('Added over time','Добавлено со временем')),chart,
          h('div',{class:'cx-chart-cap'},h('span',null,'#1 · '+fmtTok(outSeries[0]||0)),h('span',null,'#'+outSeries.length+' · '+fmtTok(used))),
          h('div',{class:'cx-sec'},O.tr('Session','Сессия')),rows);
        requestAnimationFrame(()=>{
          barFill.style.width=pct+'%';
          bars.forEach(([b,v])=>{b.style.height=Math.max(8,Math.round(v*100/max))+'%'});
        });
        }catch(e){try{window.LiryDesktop&&window.LiryDesktop.send('log',{kind:'cxerr',detail:(e&&e.stack||String(e)).slice(0,500)})}catch(_){}}
      };
      O.renderContextTab();
      const redraw=()=>{if(O.$('#sp-context')&&O.$('#sp-context').classList.contains('show'))try{O.renderContextTab()}catch(e){}};
      if(O.bus&&O.bus.on)['open','msg','part','status','session'].forEach(e=>O.bus.on(e,()=>{if(!redraw._t)redraw._t=setTimeout(()=>{redraw._t=0;redraw()},700)}));
      return true;
    }
    // ---- вкладка MCP: серверы, статус, точка (белая — connected, серая — disconnected) ----
    function buildMcp(){
      const O=window.OCM;const host=O&&O.$('#sp-mcp');if(!host)return false;
      const h=O.h;
      if(host._built)return true;host._built=1;
      O.renderMcpTab=()=>{
        const S=O.S;const m=S.mcp||{};const names=Object.keys(m);
        host.textContent='';
        host.append(h('div',{class:'mcp-head'},O.icon('plug'),h('b',null,'MCP'),h('span',null,names.length?names.length+' '+O.tr('servers','серверов'):'')));
        if(!names.length){host.append(h('div',{class:'mcp-empty'},O.tr('No MCP servers connected. Add them in Connectors or opencode.json.','Нет подключённых MCP-серверов. Добавьте их в Коннекторах или opencode.json.')));return}
        const list=h('div',{class:'mcp-list'});
        names.forEach((n,i)=>{
          const it=m[n]||{};const st=String(it.status||'unknown');const on=st==='connected';
          list.append(h('div',{class:'mcp-row'+(on?' on':''),style:{animationDelay:(i*45)+'ms'}},
            h('i',{class:'mcp-dot'+(on?' on':'')}),
            h('div',{class:'mcp-txt'},h('b',null,it.name||n),h('span',null,(it.tools&&it.tools.length)?it.tools.length+' '+O.tr('tools','инструментов'):(it.error||''))),
            h('em',{class:'mcp-st'+(on?' on':'')},on?O.tr('connected','подключён'):st)));
        });
        host.append(list);
      };
      O.renderMcpTab();
      if(O.bus&&O.bus.on)['statuspanel','open','session'].forEach(e=>O.bus.on(e,()=>{try{O.renderMcpTab()}catch(e){}}));
      setInterval(()=>{const el=O.$('#sp-mcp');if(!el)return;if(el.classList.contains('show')&&O.$('#pane-side').offsetParent)try{O.renderMcpTab()}catch(e){}},4500);
      return true;
    }

    // ---- сводка у бейджа со сферой: контекст сессии + расходы по API ----
    function buildUsage(){
      const O=window.OCM;if(!O||!O.$)return false;
      // пилюля живёт в бейдже рядом со сферой Лири (там же кнопки панелей)
      const pill=O.$('#top .top-right-pill');
      if(!pill)return false;
      if(O.$('.pc-usage'))return true;
      const h=O.h;
      const fmtTok=n=>n>=1e6?(n/1e6).toFixed(1)+'M':n>=1000?Math.round(n/1000)+'k':String(Math.round(n||0));
      const el=h('span',{class:'pc-usage',title:O.tr('Session context · API spend','Контекст сессии · расход по API')},'◦ —');
      pill.insertBefore(el,pill.firstChild);
      const upd=()=>{
        try{
          const S=O.S;const msgs=O.visibleMsgs(S.sid)||[];
          // контекст = токены последнего ответа — ровно как во вкладке Context
          let used=0,cost=0;
          for(const m of msgs){const i=m.info||{};
            if(i.role==='assistant'&&i.cost)cost+=i.cost;
            if(i.role==='assistant'&&i.tokens){
              const t=i.tokens;
              used=(t.input||0)+(t.output||0)+(t.reasoning||0)+((t.cache&&t.cache.read)||0)+((t.cache&&t.cache.write)||0);
            }
          }
          el.textContent='◦ '+(used?fmtTok(used):'—')+(cost>0?' · $'+cost.toFixed(2):'');
          if(window.liryAvoid)window.liryAvoid();
        }catch(e){}
      };
      upd();
      if(O.bus&&O.bus.on)['meta','msg','part','status','session','open'].forEach(e=>O.bus.on(e,()=>{if(!upd._t)upd._t=setTimeout(()=>{upd._t=0;upd()},600)}));
      return true;
    }

    // ---- сфера Лири уступает дорогу бейджу: при пересечении уезжает чуть левее, с анимацией ----
    let liryShift=0;
    function liryAvoid(){
      const O=window.OCM;const l=O&&O.$('#top .liry');const ring=O&&O.$('#top .liry-ring');const p=O&&O.$('#top .top-right-pill');
      if(!l||!ring||!p)return;
      if(!ring.offsetWidth||!p.offsetWidth){liryShift=0;l.style.transform='';return}
      // база = текущая позиция минус УЖЕ применённый наш сдвиг: без сбросов и без осцилляций
      const rr=ring.getBoundingClientRect(),pr=p.getBoundingClientRect();
      const baseRight=rr.right-liryShift;
      const over=(baseRight+10)-pr.left; // сколько не хватает до зазора 10px
      const next=over>0?-Math.ceil(over+6):0;
      if(next!==liryShift){liryShift=next;l.style.transform=next?('translateX('+next+'px)'):''}
    }
    window.liryAvoid=liryAvoid;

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
      // плавно перетекаем колонки при открытии/закрытии панели (transition включается только на время анимации)
      const pop=b=>{if(!b)return;b.classList.remove('pc-pop');void b.offsetWidth;b.classList.add('pc-pop');setTimeout(()=>b.classList.remove('pc-pop'),380)};
      const tFiles=mk('folder',O.tr('File hierarchy','Иерархия файлов'),'Files',()=>{
        const v=root.dataset.pcFiles==='1';
        colAnim();pop(tFiles);
        root.dataset.pcFiles=v?'0':'1';store.set('files',!v);applyWidths();
        tFiles.classList.toggle('on',!v);
        if(!v){if(O.setTab)O.setTab('files');if(O.refreshFiles)O.refreshFiles(false);setTimeout(()=>{const s=document.querySelector('#pane-files .files-search-inp');if(s)s.focus()},260)}
      });
      const tSide=mk('terminal',O.tr('Commands & terminal','Команды и терминал'),'Side',()=>{
        const v=root.dataset.pcSide==='1';
        colAnim();pop(tSide);
        if(!v){
          root.dataset.pcSide='1';store.set('side',true);applyWidths();
          tSide.classList.add('on');
          if(O.setTab)O.setTab('term');
        }else{
          root.dataset.pcSide='0';store.set('side',false);applyWidths();
          tSide.classList.remove('on');
          if(O.setTab)O.setTab('chat');
        }
      });
      pill.insertBefore(tFiles,pill.firstChild);
      pill.insertBefore(tSide,tFiles);
      return true;
    }

    // вкладки рейки: файлы — это панель-иерархия, смена чата/ленты — как было
    const wrap=setInterval(()=>{
      const O=window.OCM;
      // каждая сборка панели — под своим try: одна ошибка не должна глушить остальные
      const safe=(name,fn)=>{try{return fn()}catch(e){try{if(window.LiryDesktop&&window.LiryDesktop.send)window.LiryDesktop.send('log',{kind:'pcbuild',detail:name+': '+(e&&e.stack||e)})}catch(_){}return false}};
      if(O&&O.setTab&&!O.setTab.__pc&&O.h){
        safe('wrapSetTab',()=>{
          const orig=O.setTab.bind(O);
          const wrapped=t=>{
            if(t==='files'){
              if(root.dataset.pcFiles!=='1'){colAnim();root.dataset.pcFiles='1';store.set('files',true);applyWidths()}
              const b=O.$('#top .top-right-pill .pc-tgl');if(b)b.classList.add('on');
              if(O.refreshFiles)O.refreshFiles(false);
              orig('chat');root.dataset.tab='chat';
              return;
            }
            if(t==='term'||t==='changes'){
              if(root.dataset.pcSide!=='1'){colAnim();root.dataset.pcSide='1';store.set('side',true);applyWidths()}
              const bs=O.$('#top .top-right-pill .pc-tgl');if(bs)bs.classList.add('on');
            }
            orig(t);
            root.dataset.tab=(t==='news')?'news':'chat';
          };
          wrapped.__pc=1;
          O.setTab=wrapped;
        });
      }
      safe('sidebar',buildSidebar);
      safe('toggles',buildToggles);
      safe('activity',buildActivity);
      safe('context',buildContext);
      safe('mcp',buildMcp);
      safe('usage',buildUsage);
      safe('avoid',()=>{setInterval(liryAvoid,350);addEventListener('resize',liryAvoid);setTimeout(liryAvoid,900)});
      safe('grips',()=>{const a=O&&O.$('#pc-sessions');if(a)makeGrip(a,'right','sess',1);const b=O&&O.$('#pane-files');if(b)makeGrip(b,'right','files',1);const c=O&&O.$('#pane-side');if(c)makeGrip(c,'left','side',-1);});
      if(O&&O.setTab&&O.setTab.__pc&&O.$('#pc-sessions')&&O.$('#top .pc-tgl')&&O.$('#pc-activity')&&O.renderContextTab&&O.renderMcpTab)clearInterval(wrap);
    },250);
    setTimeout(()=>clearInterval(wrap),60000);
  }catch(e){console.error('pc layout',e);try{if(window.LiryDesktop&&window.LiryDesktop.send)window.LiryDesktop.send('log',{kind:'pcsetup',detail:e&&e.stack||String(e)})}catch(_){}}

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
      window.OCEvent&&OCEvent('voice_error',{message:O.tr('No microphone access','Нет доступа к микрофону')});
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
