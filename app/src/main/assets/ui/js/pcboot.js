// Загрузчик оболочки Tauri: в Electron/Android window.OCG уже есть, здесь его
// создаёт этот файл через синхронный XHR к локальному Rust-серверу.
// Подключается в index.html ПЕРВЫМ, до gate.js.
(function(){
  if(window.OCG) return; // Electron/Android — ничего не делаем
  var host=location.hostname;
  if(host!=='127.0.0.1'&&host!=='localhost') return;
  document.documentElement.setAttribute('data-liry-tauri','1');

  function postSync(url,body){
    try{
      var x=new XMLHttpRequest();
      x.open('POST',url,false);
      x.setRequestHeader('Content-Type','application/json');
      x.send(body||'{}');
      return x.responseText;
    }catch(e){return '';}
  }

  window.OCG={
    claim:function(){ return postSync('/_rpc/claim','{}'); },
    // gate.js передаёт args уже сериализованной строкой (как в Electron-мосте),
    // а Rust-мост ждёт массив — иначе все методы получали пустые аргументы
    run:function(key,name,args){
      var a=[]; try{ a=JSON.parse(args||'[]') }catch(e){ a=[] }
      return postSync('/_rpc/run',JSON.stringify({key:key,name:name,args:a}))||'{}';
    }
  };

  // события из Rust: {name, data}
  try{
    var es=new EventSource('/_events');
    es.onmessage=function(ev){
      try{
        var m=JSON.parse(ev.data);
        if(!m||!m.name) return;
        if(m.name==='_ld'){ dispatch(m.data.channel, m.data.payload); return; }
        if(window.OCEvent) window.OCEvent(m.name, m.data||{});
      }catch(e){}
    };
  }catch(e){}

  // раскладка: Ctrl+Shift (когда Windows-комбинация глотается WebView2) → программная смена раскладки
  try{
    var csDown=0,csOther=false;
    document.addEventListener('keydown',function(e){
      if(e.ctrlKey&&(e.key==='Shift'||e.code==='ShiftLeft'||e.code==='ShiftRight')){
        if(!csDown){csDown=Date.now();csOther=false}
      }else if(e.ctrlKey&&csDown){csOther=true}
    },true);
    document.addEventListener('keyup',function(e){
      if((e.key==='Shift'||e.code==='ShiftLeft'||e.code==='ShiftRight')&&csDown&&!csOther&&Date.now()-csDown<600){
        try{ var x=new XMLHttpRequest(); x.open('POST','/_rpc/ld',false); x.setRequestHeader('Content-Type','application/json'); x.send(JSON.stringify({channel:'win:kbd',payload:{}})); }catch(_){}
      }
      if(e.key==='Shift'||e.code==='ShiftLeft'||e.code==='ShiftRight'){csDown=0;csOther=false}
    },true);
  }catch(e){}

  // LiryDesktop-канал (звук/микрофон/окно)
  var subs={};
  window.LiryDesktop={
    on:function(ch,cb){ (subs[ch]=subs[ch]||[]).push(cb); return function(){}; },
    send:function(ch,payload){ return postSync('/_rpc/ld',JSON.stringify({channel:ch,payload:payload||{}})); }
  };
  function dispatch(ch,payload){
    var list=subs[ch];
    if(list) for(var i=0;i<list.length;i++){ try{list[i](payload)}catch(e){} }
  }

  // диагностика: ошибки рендерера — в файл журнала на стороне Rust
  function report(kind,detail){
    try{ postSync('/_rpc/log',JSON.stringify({kind:kind,detail:String(detail).slice(0,2000)})); }catch(e){}
  }
  window.addEventListener('error',function(e){ report('error',(e&&e.message)+' '+(e&&e.filename)+':'+(e&&e.lineno)+'\n'+(e&&e.error&&e.error.stack||'')) });
  window.addEventListener('unhandledrejection',function(e){ report('rejection',(e&&e.reason&&(e.reason.stack||e.reason.message))||String(e&&e.reason)) });

  // Нативное окно: убираем контекстное меню Edge/WebView2 (Reply, Share, Read aloud…).
  // В полях ввода оставляем родное (вставка/копия), у остального — либо наше меню, либо ничего.
  if(typeof document!=='undefined'&&document.addEventListener){
    document.addEventListener('contextmenu',function(e){
      var t=e.target;
      if(t&&t.closest&&t.closest('input,textarea,[contenteditable="true"]'))return;
      if(e.defaultPrevented)return;
      e.preventDefault();
    },false);
  }

  // перф-диагностика: зависшие кадры рендерера (>300 мс) — в startup.log, не больше 30 записей
  try{
    var slow=0;
    if(window.PerformanceObserver){
      new PerformanceObserver(function(list){
        var es=list.getEntries();
        for(var i=0;i<es.length;i++){
          if(es[i].duration>300&&slow<30){
            slow++;
            var at=(es[i].attribution&&es[i].attribution[0])||{};
            report('longtask',Math.round(es[i].duration)+'ms @'+Math.round(es[i].startTime)+' '+(at.containerType||'')+':'+(at.containerName||'')+' '+(at.containerSrc||''));
          }
        }
      }).observe({entryTypes:['longtask']});
    }
  }catch(e){}
})();
