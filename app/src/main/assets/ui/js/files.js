(function(){
const O=window.OCM,h=O.h,S=O.S,api=O.api,bus=O.bus;
let treeEl,titleEl,exp=new Set(),cache=new Map(),gst={},filterQuery='';
const sortN=a=>a.sort((x,y)=>(x.type===y.type?0:x.type==='directory'?-1:1)||x.name.localeCompare(y.name));
const absOf=n=>n.absolute||(S.dir+'/'+n.path);
const DK=window.LiryDesktop;
const PRESET_DIRS=DK?[
  {label:'Мои проекты',icon:'folder',path:DK.projects},
  {label:'Загрузки',icon:'download',path:DK.home+'/Downloads'},
  {label:'Документы',icon:'document',path:DK.home+'/Documents'},
  {label:'Домашняя',icon:'folder',path:DK.home}
]:[
  {label:'Загрузки',icon:'download',path:'/storage/emulated/0/Download'},
  {label:'Документы',icon:'document',path:'/storage/emulated/0/Documents'},
  {label:'Галерея',icon:'image',path:'/storage/emulated/0/DCIM'},
  {label:'Liry Code',icon:'bot',path:'/storage/emulated/0/OpenCode'},
  {label:'Дом (/root)',icon:'folder',path:'/root'},
  {label:'SD-карта',icon:'folder',path:'/storage/emulated/0'}
];
O.filesInit=root=>{
  titleEl=h('b',{class:'grow',style:{overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap'}},O.tr('Files','Файлы'));
  treeEl=h('div',{id:'tree',class:'modern-tree'});
  const searchInp=h('input',{class:'files-search-inp',placeholder:O.tr('Search in project…','Поиск в проекте...'),oninput:e=>{filterQuery=e.target.value.toLowerCase().trim();draw()}});
  const searchWrap=h('div',{class:'files-search-wrap hide'},O.icon('search'),searchInp,
    h('button',{class:'ibtn s',style:{marginLeft:'auto'},onclick:()=>{searchInp.value='';filterQuery='';search()}},O.icon('x')));
  const toggleSearch=()=>{searchWrap.classList.toggle('hide');if(!searchWrap.classList.contains('hide'))setTimeout(()=>searchInp.focus(),50);else{searchInp.value='';filterQuery='';search()}};

  const pathInp=h('input',{
    class:'files-path-inp mono',
    placeholder:O.tr('Type a path (e.g. /sdcard/Download)...','Введите путь (напр. /sdcard/Download)...'),
    value:S.dir||'/root',
    onkeydown:e=>{if(e.key==='Enter')applyPath(pathInp.value)}
  });
  const pathApplyBtn=h('button',{
    class:'btn sm pri',
    style:{padding:'3px 10px',fontSize:'12px',borderRadius:'8px',marginLeft:'auto',flexShrink:0},
    onclick:()=>applyPath(pathInp.value)
  },O.tr('Go','Перейти'));

  const pathBar=h('div',{class:'files-path-bar'},
    O.icon('folder'),
    pathInp,
    pathApplyBtn
  );

  const syncPathUi=()=>{
    const d=S.dir||'/root';
    pathInp.value=d;
    titleEl.textContent=O.basename(d)||'/';
  };

  const applyPath=async p=>{
    let target=String(p||'').trim();
    const home=DK?DK.home:'/root';
    if(!target)target=home;
    if(target.startsWith('~/'))target=home+'/'+target.slice(2);
    target=target.replace(/[\\/]+$/,'')||'/';
    if(!O.isAbs(target))target='/'+target;
    const probe=O.native.ls&&O.native.ls(target);
    if(probe&&probe.ok===false){O.toast('Нет такой папки: '+target,3000);return}
    try{
      await O.setDir(target);
      syncPathUi();
      O.toast(O.tr('Working folder: ','Рабочая папка: ')+target,1500);
    }catch(e){
      O.toast(O.tr('Could not change folder: ','Ошибка смены папки: ')+e.message,3000);
    }
  };

  root.append(
    h('div',{class:'pane-h'},
      h('button',{class:'ibtn s',title:O.tr('Quick folders','Быстрые папки'),onclick:()=>O.actions(O.tr('Quick folders','Быстрые папки'),PRESET_DIRS.map(pd=>({icon:pd.icon,label:pd.label,sub:pd.path,fn:()=>applyPath(pd.path)})))},O.icon('folder')),
      titleEl,
      h('button',{class:'ibtn s',title:O.tr('Search','Поиск'),onclick:toggleSearch},O.icon('search')),
      h('button',{class:'ibtn s',title:O.tr('Web preview','Веб-предпросмотр'),onclick:()=>O.openPreview&&O.openPreview(S.dir)},O.icon('globe')),
      h('button',{class:'ibtn s',title:O.tr('Create new','Создать'),onclick:()=>newEntryDialog()},O.icon('plus')),
      h('button',{class:'ibtn s',title:O.tr('Refresh','Обновить'),onclick:()=>O.refreshFiles(true)},O.icon('refresh'))
    ),
    pathBar,
    searchWrap,
    treeEl
  );
  bus.on('files',O.debounce(()=>O.refreshFiles(false),600));
  bus.on('dir',()=>{exp.clear();cache.clear();treeEl.textContent='';syncPathUi()});
  bus.on('idle',()=>O.refreshFiles(false))};
async function list(p){
  const tries=p==='.'?['.','']:[p];
  for(const t of tries){try{const n=await api('GET','/file?path='+encodeURIComponent(t));cache.set(p,sortN(n));O.kv.set('files:'+S.dir+':'+p,n);return}catch(e){}}
  const c=await O.kv.get('files:'+S.dir+':'+p);if(c)cache.set(p,sortN(c))}
O.refreshFiles=async force=>{titleEl.textContent=O.basename(S.dir)||'/';
  if(force)cache.clear();
  await list('.');for(const p of exp)if(!cache.has(p)||force)await list(p);
  try{const st=await api('GET','/file/status');gst={};(st||[]).forEach(f=>gst[f.path]=f.status);S.gstatus=gst}catch{}
  draw()};
const JUNK_DIRS=new Set(['.cache','.config','.local','.rustup','npm-cache','tmp','%SystemDrive%','AppData','Microsoft']);
const skipJunk=(p,n)=>p==='.'&&n.type==='directory'&&JUNK_DIRS.has(n.name);
function draw(){
  const fr=document.createDocumentFragment();
  if(filterQuery){
    let matches=found;
    if(!matches){matches=[];const searchWalk=p=>{(cache.get(p)||[]).forEach(n=>{
      if(n.name.toLowerCase().includes(filterQuery))matches.push(n);
      if(n.type==='directory')searchWalk(n.path);
    })};searchWalk('.')}
    if(!matches.length){
      fr.append(h('div',{class:'mut',style:{padding:'24px',textAlign:'center'}},O.tr('Nothing found for "','Ничего не найдено по запросу "')+filterQuery+'"'));
    }else{
      matches.forEach(n=>{
        const isDir=n.type==='directory',st=gst[n.path],isHtml=!isDir&&(n.name.endsWith('.html')||n.name.endsWith('.htm'));
        const row=h('div',{class:'tn file-row-modern'+(n.ignored?' ign':'')+(st==='modified'?' m':st==='added'?' a':''),style:{paddingLeft:'12px'}},
          O.fileIcon(n.name,isDir,false),
          h('div',{class:'grow',style:{overflow:'hidden',textOverflow:'ellipsis',whiteSpace:'nowrap',marginLeft:'6px'}},
            h('span',{class:'nm'},n.name),
            h('span',{class:'mut s',style:{display:'block',fontSize:'11px'}},n.path)
          ),
          isHtml?h('button',{class:'ibtn s file-preview-quick-btn',title:O.tr('Web preview','Веб-предпросмотр'),onclick:e=>{e.stopPropagation();O.openPreview(absOf(n))}},O.icon('globe')):null,
          st?h('span',{class:'s'},st==='added'?'A':st==='deleted'?'D':'M'):null
        );
        press(row,n,()=>{if(isDir)nodeActions(n);else O.openFile(n)});
        fr.append(row);
      });
    }
    treeEl.textContent='';treeEl.append(fr);
    return;
  }
  const walk=(p,depth)=>{(cache.get(p)||[]).forEach(n=>{
    if(skipJunk(p,n))return;
    const isDir=n.type==='directory',isOpen=isDir&&exp.has(n.path),st=gst[n.path];
    const isHtml=!isDir&&(n.name.endsWith('.html')||n.name.endsWith('.htm'));
    const row=h('div',{class:'tn file-row-modern'+(n.ignored?' ign':'')+(st==='modified'?' m':st==='added'?' a':''),style:{paddingLeft:(10+depth*19)+'px'}},
      isDir?O.icon(isOpen?'chevD':'chevR'):h('span',{style:{width:'20px',flex:'none'}}),
      O.fileIcon(n.name,isDir,isOpen),
      h('span',{class:'nm grow'},n.name),
      isHtml?h('button',{class:'ibtn s file-preview-quick-btn',title:O.tr('Web preview','Веб-предпросмотр'),onclick:e=>{e.stopPropagation();O.openPreview(absOf(n))}},O.icon('globe')):null,
      st?h('span',{class:'s'},st==='added'?'A':st==='deleted'?'D':'M'):null);
    press(row,n,async()=>{
      if(isDir){if(exp.has(n.path))exp.delete(n.path);else{exp.add(n.path);if(!cache.has(n.path))await list(n.path)}draw()}else O.openFile(n)});
    fr.append(row);if(isOpen)walk(n.path,depth+1)})};
  walk('.',0);treeEl.textContent='';treeEl.append(fr);
  if(!treeEl.firstChild)treeEl.append(h('div',{class:'mut',style:{padding:'24px',textAlign:'center'}},'Файлов пока нет'))}
// нажатие — открыть, удержание — меню; мелкая дрожь пальца удержание не отменяет
function press(row,n,tap){let lp=null,fired=false,x=0,y=0;const stop=()=>clearTimeout(lp);
  row.addEventListener('pointerdown',e=>{fired=false;x=e.clientX;y=e.clientY;stop();lp=setTimeout(()=>{fired=true;nodeActions(n)},480)});
  row.addEventListener('pointermove',e=>{if(Math.abs(e.clientX-x)>10||Math.abs(e.clientY-y)>10)stop()});
  ['pointerup','pointerleave','pointercancel'].forEach(ev=>row.addEventListener(ev,stop));
  row.addEventListener('contextmenu',e=>e.preventDefault());
  row.addEventListener('click',()=>{if(!fired)tap()})}
// поиск по всему проекту: раньше находились только файлы из уже открытых папок
let searchT=0,searchSeq=0,found=null;
function search(){clearTimeout(searchT);const q=filterQuery,seq=++searchSeq;found=null;draw();if(!q)return;
  searchT=setTimeout(async()=>{try{const r=await api('GET','/find/file?query='+encodeURIComponent(q)+'&limit=80');
    if(seq!==searchSeq)return;found=(r||[]).map(p=>{const dir=p.endsWith('/'),path=p.replace(/\/$/,'');return{path,name:O.basename(path),type:dir?'directory':'file'}})}catch(e){}
    if(seq===searchSeq)draw()},220)}
function nodeActions(n){const isDir=n.type==='directory',abs=absOf(n);
  const isHtml=!isDir&&(n.name.endsWith('.html')||n.name.endsWith('.htm'));
  O.actions(n.name,[
    {label:'Спросить агента об этом',icon:'at',fn:()=>O.addMention(abs,isDir)},
    (isDir||isHtml)?{label:'Веб-предпросмотр (внутри)',icon:'globe',fn:()=>O.openPreview(abs)}:null,
    isDir?{label:'Новый файл здесь',icon:'plus',fn:()=>newEntry(n.path,false)}:null,
    isDir?{label:'Новая папка здесь',icon:'folder',fn:()=>newEntry(n.path,true)}:null,
    {label:O.tr('Rename','Переименовать'),icon:'edit',fn:async()=>{const v=await O.ask(O.tr('Renaming','Переименование'),null,n.name);if(!v||v===n.name)return;const r=O.native.fs('rename',abs,v);r.ok?O.refreshFiles(true):O.toast(r.err||O.tr('Failed','Не удалось'))}},
    {label:'Копировать путь',icon:'copy',fn:()=>O.native.copy(abs)},
    {label:O.tr('Delete','Удалить'),icon:'trash',danger:true,fn:async()=>{if(await O.confirm(O.tr('Delete ','Удалить ')+n.name+'?',O.tr('This cannot be undone.','Это действие нельзя отменить.'),O.tr('Delete','Удалить'),true)){const r=O.native.fs('delete',abs);r.ok?O.refreshFiles(true):O.toast(r.err||O.tr('Failed','Не удалось'))}}}].filter(Boolean))}
async function newEntry(dirRel,isDir){const name=await O.ask(isDir?O.tr('New folder','Новая папка'):O.tr('New file','Новый файл'),O.tr('Name','Название'));if(!name)return;
  const base=dirRel&&dirRel!=='.'?S.dir+'/'+dirRel:S.dir;const r=O.native.fs(isDir?'mkdir':'create',base+'/'+name);
  if(!r.ok)return O.toast(r.err||O.tr('Failed','Не удалось'));if(dirRel)exp.add(dirRel);O.refreshFiles(true)}
// «+» в иерархии: сначала выбираем что создать, потом имя — с живой иконкой типа,
// автодополнением расширения (.txt по умолчанию) и dropdown-списком популярных форматов.
const EXTS=[['txt',O.tr('Plain text','Текст')],['md','Markdown'],['py','Python'],['js','JavaScript'],['ts','TypeScript'],['jsx','React JSX'],['tsx','React TSX'],
  ['rs','Rust'],['c','C'],['cpp','C++'],['h',O.tr('C/C++ header','Заголовок C/C++')],['cs','C#'],['go','Go'],['java','Java'],['kt','Kotlin'],['swift','Swift'],
  ['php','PHP'],['rb','Ruby'],['lua','Lua'],['sh','Shell'],['ps1','PowerShell'],['bat','Batch'],['json','JSON'],['yaml','YAML'],['toml','TOML'],
  ['xml','XML'],['html','HTML'],['css','CSS'],['scss','SCSS'],['sql','SQL'],['csv','CSV'],['svg','SVG'],['ini','INI'],['env','ENV']];
function newEntryDialog(){
  const opt=(icon,title,sub,fn)=>h('button',{class:'settings-row',onclick:fn},O.icon(icon),h('div',{class:'settings-row-text'},h('b',null,title),sub?h('span',null,sub):null));
  const sh=O.sheet(O.tr('Create new','Создать'),h('div',{class:'group-card'},
    opt('doc',O.tr('File','Файл'),O.tr('Text or code file with a chosen extension','Текстовый или кодовый файл с выбором расширения'),()=>{sh.close();setTimeout(()=>newEntryName('file'),170)}),
    opt('folder',O.tr('Folder','Папка'),O.tr('A folder in the current directory','Папка в текущей директории'),()=>{sh.close();setTimeout(()=>newEntryName('folder'),170)}),
    opt('sparkles',O.tr('Markdown note','Заметка Markdown'),O.tr('note.md — a quick note','note.md — быстрая заметка'),()=>{sh.close();setTimeout(()=>newEntryName('note'),170)})
  ),{hud:true});
  return sh;
}
function newEntryName(kind){
  let ext=kind==='note'?'md':'txt';
  const nameInp=h('input',{type:'text',class:'ne-inp',placeholder:kind==='folder'?O.tr('Folder name','Имя папки'):O.tr('Name, e.g. main or lib.rs','Имя, напр. main или lib.rs'),autocomplete:'off',spellcheck:'false'});
  const iconBox=h('span',{class:'ne-ic'});
  const extLabel=h('span',{class:'ne-ext'});
  const refresh=()=>{
    const v=nameInp.value.trim();
    const hasExt=/\.[A-Za-z0-9]{1,12}$/.test(v);
    const shown=kind==='folder'?(v||'folder'):(v?(hasExt?v:v+'.'+ext):'file.'+ext);
    iconBox.textContent='';
    try{iconBox.append(O.fileIcon(shown,kind==='folder'))}catch(e){}
    extLabel.textContent=kind==='folder'?O.tr('folder','папка'):('.'+O.ext(shown));
  };
  nameInp.addEventListener('input',()=>{
    if(kind!=='folder'){
      const m=nameInp.value.trim().match(/\.([A-Za-z0-9]{1,12})$/);
      if(m){const e2=m[1].toLowerCase();if(EXTS.some(x=>x[0]===e2))ext=e2}
    }
    refresh();
  });
  const ddList=h('div',{class:'ne-dd-list hide'});
  EXTS.forEach(([e,label])=>ddList.append(h('button',{type:'button',class:'ne-dd-item'+(e===ext?' on':''),onclick:()=>{ext=e;ddList.querySelectorAll('.ne-dd-item').forEach(b=>b.classList.toggle('on',b.textContent.trim().startsWith('.'+e)));ddList.classList.add('hide');refresh()}},
    h('span',{class:'ne-dd-ic',html:''}),h('b',{class:'mono'},'.'+e),h('span',null,label))));
  ddList.querySelectorAll('.ne-dd-ic').forEach((box,i)=>{box.textContent='';try{box.append(O.fileIcon('x.'+EXTS[i][0],false))}catch(e){}});
  const ddBtn=h('button',{type:'button',class:'ne-dd-btn',onclick:e=>{e.stopPropagation();ddList.classList.toggle('hide')}},extLabel,O.icon('chevD'));
  const submit=()=>{
    let name=nameInp.value.trim();
    if(!name)return O.toast&&O.toast(O.tr('Enter a name','Введите имя'),1800);
    name=name.replace(/[\\/:*?"<>|]/g,'-');
    if(kind!=='folder'&&!/\.[A-Za-z0-9]{1,12}$/.test(name))name+='.'+(ext||'txt');
    const r=O.native.fs(kind==='folder'?'mkdir':'create',S.dir+'/'+name);
    if(!r.ok)return O.toast&&O.toast(r.err||O.tr('Failed','Не удалось'),2200);
    sh.close();
    if(kind!=='folder'&&O.openFile)setTimeout(()=>{try{O.openFile(S.dir+'/'+name)}catch(e){}},180);
    if(O.refreshFiles)O.refreshFiles(true);
    O.toast&&O.toast(O.tr('Created: ','Создано: ')+name,1400);
  };
  nameInp.addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();submit()}});
  const sh=O.sheet(kind==='folder'?O.tr('New folder','Новая папка'):O.tr('New file','Новый файл'),
    h('div',null,
      h('div',{class:'ne-row'},iconBox,nameInp,kind!=='folder'?ddBtn:null),
      kind!=='folder'?ddList:null,
      h('div',{class:'ne-hint'},kind==='folder'?O.tr('The folder will be created in the current directory.','Папка будет создана в текущей директории.'):O.tr('The extension is added automatically — type a name and pick the format.','Расширение добавится автоматически — введите имя и выберите формат.')),
      h('div',{style:{display:'flex',gap:'8px',marginTop:'10px'}},
        h('button',{class:'btn grow',type:'button',onclick:()=>sh.close()},O.tr('Cancel','Отмена')),
        h('button',{class:'btn pri grow',type:'button',onclick:submit},O.icon('check'),O.tr('Create','Создать')))),
    {hud:true});
  setTimeout(()=>{
    document.addEventListener('pointerdown',function out(e){
      if(!sh.root.isConnected){document.removeEventListener('pointerdown',out,true);return}
      if(!ddList.contains(e.target)&&!ddBtn.contains(e.target))ddList.classList.add('hide');
    },true);
    nameInp.focus();refresh();
  },180);
  return sh;
}

// ---- viewer / editor ----
O.openFile=async n=>{const rel=typeof n==='string'?n:n.path,abs=typeof n==='string'?(O.isAbs(n)?n:S.dir+'/'+n):absOf(n);
  const body=h('div',{style:{display:'flex',flexDirection:'column',height:'100%',margin:'-10px -12px -16px'}},h('div',{class:'mut',style:{padding:'20px'}},'Загрузка...'));
  let text=null,editing=false,img=null,area=null,drop=false;
  const actions=h('span',{style:{display:'flex'}});
  const dirty=()=>editing&&area&&area.value!==text;
  const s=O.sheet(O.basename(abs),body,{full:true,actions,guard:sheet=>{
    if(drop||!dirty())return true;
    O.confirm('Выйти без сохранения?','Изменения в файле пропадут.','Выйти',true).then(ok=>{if(ok){drop=true;sheet.close()}});
    return false}});
  const save=()=>{const r=O.native.writeText(abs,area.value);
    if(r.ok){text=area.value;editing=false;O.toast('Сохранено',1200);paint();O.refreshFiles(false)}else O.toast(r.err||'Не удалось сохранить')};
  const stopEdit=async()=>{if(dirty()&&!await O.confirm('Отменить правки?','Изменения в файле пропадут.','Отменить',true))return;editing=false;paint()};
  const paint=()=>{body.textContent='';actions.textContent='';area=null;
    if(text==null){body.append(img?h('div',{style:{padding:'12px',overflow:'auto'}},h('img',{src:img,style:{maxWidth:'100%'}})):h('div',{class:'mut',style:{padding:'20px'}},'Бинарный файл — не отображается'));return}
    const isHtml=abs.endsWith('.html')||abs.endsWith('.htm');
    if(isHtml){
      actions.append(h('button',{class:'ibtn',title:O.tr('Web preview','Веб-предпросмотр'),onclick:()=>O.openPreview(abs)},O.icon('globe')));
    }
    actions.append(h('button',{class:'ibtn',title:'Спросить агента',onclick:()=>{O.addMention(abs,false);s.close()}},O.icon('at')),h('button',{class:'ibtn',title:'Копировать',onclick:()=>{O.native.copy(area?area.value:text);O.toast('Скопировано',1200)}},O.icon('copy')),
      h('button',{class:'ibtn',title:editing?'Сохранить':'Редактировать',onclick:()=>{if(editing)save();else{editing=true;paint()}}},O.icon(editing?'check':'edit')));
    if(editing){area=h('textarea',{class:'editor',spellcheck:'false'});area.value=text;body.append(area,h('div',{class:'cmdline'},h('button',{class:'btn grow',onclick:stopEdit},'Отмена'),h('button',{class:'btn pri grow',onclick:save},'Сохранить')))}
    else body.append(O.codeView(text,abs))};
  try{const r=await api('GET','/file/content?path='+encodeURIComponent(rel));
    if(r.type==='text'||typeof r.content==='string'&&r.encoding!=='base64')text=r.content;else if(r.encoding==='base64'&&(r.mimeType||'').startsWith('image/'))img='data:'+r.mimeType+';base64,'+r.content}
  catch(e){const r=O.native.readText(abs);if(r.ok)text=r.text;else body.textContent=O.tr("Can't open the file: ",'Не удаётся открыть файл: ')+(e.message||'')}
  paint()};

// ---- changes ----
let chEl,chMode='session',chList;
O.changesInit=root=>{
  chList=h('div',{style:{flex:1,overflow:'auto',padding:'6px 8px'}});
  const seg=h('div',{class:'seg',style:{margin:'8px 10px'}},h('button',{class:'on',onclick:e=>{chMode='session';mark(e.target);O.refreshChanges()}},O.tr('This session','Эта сессия')),h('button',{onclick:e=>{chMode='git';mark(e.target);O.refreshChanges()}},O.tr('Git status','Статус Git')));
  const mark=b=>{seg.querySelectorAll('button').forEach(x=>x.classList.toggle('on',x===b))};
  root.append(seg,chList);
  bus.on('diff',sid=>{if(sid===S.sid)O.refreshChanges(true)});bus.on('open',()=>O.refreshChanges(true));bus.on('files',O.debounce(()=>O.refreshChanges(false),800));
  const again=O.debounce(sid=>{if(sid===S.sid&&chMode==='session')O.refreshChanges(true)},600);
  bus.on('msg',again);bus.on('part',again)};
// новое ядро не отдаёт правки всего чата одним списком — они лежат у каждого сообщения пользователя
function sessionDiffs(){
  const whole=S.diffs[S.sid]||[];if(whole.length)return whole;
  const msgs=S.sid?O.visibleMsgs(S.sid):[],by=new Map();
  for(const m of msgs)for(const f of((m.info.summary&&m.info.summary.diffs)||[])){
    const was=by.get(f.file);
    by.set(f.file,was?{file:f.file,additions:(was.additions||0)+(f.additions||0),deletions:(was.deletions||0)+(f.deletions||0),patch:[was.patch,f.patch].filter(Boolean).join('\n')}:f);
  }
  if(by.size)return[...by.values()];
  return O.toolDiffs?O.toolDiffs(msgs):[];
}
O.changesCount=()=>sessionDiffs().length;
O.refreshChanges=async local=>{chList.textContent='';
  if(chMode==='session'){const d=sessionDiffs();
    if(!d.length)chList.append(h('div',{class:'mut',style:{padding:'24px',textAlign:'center'}},O.tr('No changes in this session yet','В этой сессии пока нет изменений')));
    d.forEach(f=>chList.append(h('button',{class:'li',onclick:()=>showDiff(f)},O.fileIcon(O.basename(f.file)),h('div',{class:'t'},h('b',null,O.basename(f.file)),h('span',null,O.dirname(f.file)==='.'?'':O.dirname(f.file))),
      h('span',{class:'s ok'},'+'+(f.additions||0)),h('span',{class:'s err'},'-'+(f.deletions||0)))))}
  else{let st=[];try{st=await api('GET','/file/status')}catch{}
    if(!st.length)chList.append(h('div',{class:'mut',style:{padding:'24px',textAlign:'center'}},O.tr('Working tree is clean','Рабочее дерево чистое')));
    st.forEach(f=>chList.append(h('button',{class:'li',onclick:()=>showGit(f)},O.fileIcon(O.basename(f.path)),h('div',{class:'t'},h('b',null,O.basename(f.path)),h('span',null,f.status+'  '+O.dirname(f.path))),
      h('span',{class:'s ok'},'+'+(f.added||0)),h('span',{class:'s err'},'-'+(f.removed||0)))))}
  O.updateBadges&&O.updateBadges()};
function showDiff(f){const b=h('div');
  if(typeof f.before==='string'||typeof f.after==='string')b.append(O.diffEl(O.diffOps(f.before||'',f.after||''),3));
  else if(typeof f.diff==='string'||typeof f.patch==='string')b.append(O.unifiedEl(f.diff||f.patch));
  else b.append(h('div',{class:'mut'},O.tr('Diff unavailable','Diff недоступен')));
  O.sheet(f.file,b,{full:true})}
async function showGit(f){const b=h('div',null,h('div',{class:'mut'},O.tr('Loading...','Загрузка...')));O.sheet(f.path,b,{full:true});
  try{const r=await api('GET','/file/content?path='+encodeURIComponent(f.path));b.textContent='';
    if(typeof r.diff==='string'&&r.diff)b.append(O.unifiedEl(r.diff));
    else if(r.patch&&r.patch.hunks)b.append(O.unifiedEl(r.patch.hunks.map(x=>'@@ -'+x.oldStart+','+x.oldLines+' +'+x.newStart+','+x.newLines+' @@\n'+x.lines.join('\n')).join('\n')));
    else b.append(O.codeView(r.content||'',f.path))}catch(e){b.textContent=e.message}}
})();
