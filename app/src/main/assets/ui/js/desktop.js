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
      '  --pc-rail:0px; --pc-sess:clamp(204px,16vw,264px); --pc-files:clamp(188px,15vw,244px); --pc-side:clamp(280px,24vw,384px);',
      '  --pc-ease:cubic-bezier(.2,.7,.2,1);',
      '}',
      'html[data-liry-pc][data-theme] *{scrollbar-width:thin;scrollbar-color:var(--line) transparent}',
      '@keyframes pcInL{from{opacity:0;transform:translateX(-14px)}to{opacity:1;transform:none}}',
      '@keyframes pcInR{from{opacity:0;transform:translateX(14px)}to{opacity:1;transform:none}}',
      '@keyframes pcFade{from{opacity:0}to{opacity:1}}',
      '@keyframes pcRise{from{opacity:0;transform:translateY(6px)}to{opacity:1;transform:none}}',
      'html[data-liry-pc][data-theme][data-pc-files="0"]{--pc-files:0px}',
      'html[data-liry-pc][data-theme][data-pc-side="0"]{--pc-side:0px}',
      // Tauri: нативный заголовок окна, отступ под кнопки окна не нужен
      'html[data-liry-tauri][data-theme]{--sai-t:8px !important}',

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
      'html[data-liry-pc][data-theme] #pane-files{grid-column:2;grid-row:1;display:flex !important;flex-direction:column !important;align-items:stretch !important;width:auto !important;max-width:none !important;min-width:0;min-height:0;overflow:hidden;border-right:1px solid var(--line);padding-top:40px !important;animation:pcInL .24s var(--pc-ease) both}',
      'html[data-liry-pc][data-theme] #pane-files>*{width:auto !important;align-self:stretch !important;max-width:none !important;min-width:0}',
      'html[data-liry-pc][data-theme][data-pc-files="0"] #pane-files{display:none !important}',
      'html[data-liry-pc][data-theme] #pane-chat{grid-column:3;grid-row:1;display:flex !important;min-width:0;min-height:0;overflow:hidden}',
      'html[data-liry-pc][data-theme] #pane-news{grid-column:3;grid-row:1;min-width:0;min-height:0;display:none !important}',
      'html[data-liry-pc][data-theme][data-tab="news"] #pane-news{display:flex !important}',
      'html[data-liry-pc][data-theme][data-tab="news"] #pane-chat{display:none !important}',
      'html[data-liry-pc][data-theme] #pane-side{grid-column:4;grid-row:1;display:flex !important;flex-direction:column !important;align-items:stretch !important;width:auto !important;max-width:none !important;min-width:0;min-height:0;overflow:hidden;border-left:1px solid var(--line);padding-top:10px !important;animation:pcInR .24s var(--pc-ease) both}',
      'html[data-liry-pc][data-theme][data-pc-side="0"] #pane-side{display:none !important}',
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
      'html[data-liry-pc][data-theme] #tree .tn,html[data-liry-pc][data-theme] #tree .modern-tree .li{min-height:30px !important;padding:4px 8px !important;border-radius:8px !important;margin:0 !important;font-size:13px !important;gap:6px !important}',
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

      // чат по центру, читаемая колонка; ничего не обрезается при открытых панелях
      'html[data-liry-pc][data-theme] #msgs{max-width:920px;margin:0 auto;width:100%;overflow-x:hidden}',
      'html[data-liry-pc][data-theme] #composer{max-width:920px;margin:0 auto;width:100%}',
      'html[data-liry-pc][data-theme] #msgs .empty.hub{padding:0 14px 6px !important}',
      'html[data-liry-pc][data-theme] .hub-title{font-size:clamp(22px,2.2vw,30px) !important;line-height:1.15;overflow-wrap:anywhere}',
      'html[data-liry-pc][data-theme] .hub-sub{font-size:clamp(14px,1.2vw,17px) !important}',
      'html[data-liry-pc][data-theme] .hub-grid{grid-template-columns:1fr 1fr !important;gap:10px}',
      'html[data-liry-pc][data-theme] .hub-card{min-width:0;transition:transform .16s var(--pc-ease),background .16s}',
      'html[data-liry-pc][data-theme] .hub-card:hover{transform:translateY(-2px) !important}',
      'html[data-liry-pc][data-theme] .hub-card:active{transform:scale(.96) !important}',
      'html[data-liry-pc][data-theme] #pane-chat :is(.msg,.cbox,.hub-hello){animation:pcRise .22s ease both}',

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
      'html[data-liry-pc][data-theme] .liry{transition:transform .2s var(--pc-ease)}',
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
        h('div',null,h('b',null,'Liry Code'),h('span',null,O.tr?O.tr('Local project','Локальный проект'):'Локальный проект')));
      const tools=h('div',{class:'pc-s-tools'},
        h('button',{title:O.tr('File hierarchy','Иерархия файлов'),onclick:()=>{try{if(O.setTab)O.setTab('files')}catch(e){}}},O.icon?O.icon('folder'):null),
        h('button',{title:O.tr('Feed','Лента'),onclick:()=>{try{if(O.setTab)O.setTab('news')}catch(e){}}},O.icon?O.icon('chat'):null),
        h('button',{title:O.tr('Commands & terminal','Команды и терминал'),onclick:()=>{try{if(O.setTab)O.setTab('term')}catch(e){}}},O.icon?O.icon('terminal'):null),
        h('button',{title:O.tr('Settings','Настройки'),onclick:()=>O.openSettings&&O.openSettings()},O.icon?O.icon('sliders'):null));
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
      const ICON={bash:'terminal',read:'doc',edit:'edit',write:'edit',grep:'search',glob:'search',list:'folder',webfetch:'globe',task:'bot',todowrite:'check'};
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
                try{const inp=st.input||{};arg2=inp.filePath||inp.path||inp.command||inp.pattern||'';}catch(e){}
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
      // каждая сборка панели — под своим try: одна ошибка не должна глушить остальные
      const safe=(name,fn)=>{try{return fn()}catch(e){try{if(window.LiryDesktop&&window.LiryDesktop.send)window.LiryDesktop.send('log',{kind:'pcbuild',detail:name+': '+(e&&e.stack||e)})}catch(_){}return false}};
      if(O&&O.setTab&&!O.setTab.__pc&&O.h){
        safe('wrapSetTab',()=>{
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
        });
      }
      safe('sidebar',buildSidebar);
      safe('toggles',buildToggles);
      safe('activity',buildActivity);
      if(O&&O.setTab&&O.setTab.__pc&&O.$('#pc-sessions')&&O.$('#top .pc-tgl')&&O.$('#pc-activity'))clearInterval(wrap);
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
