import { useEffect, useState } from 'react';
import { Archive, Boxes, CalendarDays, ChevronDown, ChevronRight, Factory, FileText, Flame, Gauge, History, LayoutDashboard,
  LogOut, Menu, PanelLeftClose, PanelLeftOpen, Plus, RefreshCcw, Search, Settings2, Truck, WifiOff, X } from 'lucide-react';
import { demo } from './backend';
import { SoundToggle } from './button-sounds';
import { MaterialSymbol } from './material-symbol';
import { getDocs, getQueues, useFeed, visibleWork } from './data';
import { DocumentDetail } from './detail';
import type { SlipScan } from './detail';
import { AuditHistory, Ledger, Settings } from './control';
import { OperationForm, operationLabels, pendingKey, submitCommand } from './forms';
import type { Command, FormSpec, MasterData, QueueItem } from './forms';
import { displayKg, errorMessage, pkDate, pkUtc, roleNames, statusNames } from './model';
import type { Account, Backend, Doc, Kind, Profile, Result, Total } from './model';
import { Pagination, Records, Tabs } from './records';
import { useFocusSurface } from './ui-focus';
import { DESKTOP_RAIL_QUERY, readRailPreference, writeRailPreference } from './rail-preference';

const nav = [
  ['overview','Overview',LayoutDashboard],['slips','Scrap slips',FileText],['production','Godown production',Flame],
  ['mills','Mill operations',Truck],['ledgers','Reports & ledgers',Boxes],
  ['audit','Audit history',History],['settings','Master data & users',Settings2],
] as const;
type Page = typeof nav[number][0];
const kinds:Partial<Record<Page,Kind[]>> = {slips:['slip'],production:['batch','weigh','draw'],mills:['batch','issue','sarya']};
const registerNames:Record<Kind,string>={slip:'Scrap slips',batch:'Furnace batches',weigh:'Danda weighings',
  issue:'Danda dispatches',sarya:'Sarya returns',draw:'Wire drawings'};
const actions:Partial<Record<Page,string[]>> = {
  overview:['unload','charge'],slips:['unload','finalize'],production:['charge','weigh','draw'],mills:['issue','return_sarya'],
};
const description:Record<Page,string> = {
  overview:'Track scrap, mill handoffs, and finished wire across your operation.',
  slips:'Create unloading slips, finalize tare, and retrieve signed versions.',
  production:'Follow furnace charges, weighed Danda, and finished Wire No. 8.',
  mills:'Dispatch Danda and record Sarya directly against the dispatched batch.',
  ledgers:'Review material movements and balances. Download or print the full selection as a PDF.',

  audit:'Review changes recorded by the server.',settings:'Manage staff access and operational master data.',
};
const empty:MasterData={suppliers:[],parties:[],scrap_types:[],mills:[],staff:[]};
const blank={number:'',kind:'',status:'',supplier:'',type:'',mill:'',from:'',until:''};
type FilterKey = keyof typeof blank;
const balanceAccounts=['scrap','furnace_scrap','godown_danda','mill_danda','godown_sarya','finished_wire'] as const;
const balanceLabels:Record<typeof balanceAccounts[number],string>={
  scrap:'Tared scrap',furnace_scrap:'In furnace',godown_danda:'Danda ready',mill_danda:'Danda at mill',godown_sarya:'Sarya available',finished_wire:'Wire No. 8',
};
const productionLabels={scrap_melted:'Scrap melted',danda_produced:'Danda produced',danda_dispatched:'Danda sent to mills',
  sarya_received:'Sarya received',wire_produced:'Wire No. 8 drawn'};
const workIcons:Record<string,typeof Boxes>={finalize:FileText,charge:Flame,weigh:Gauge,issue:Truck,return_sarya:Archive,draw:Factory};
const productionStages:Account[]=['furnace_scrap','godown_danda','mill_danda','godown_sarya','finished_wire'];
const initial = (name:string)=>name.trim().split(/\s+/).slice(0,2).map(word=>word[0]).join('').toUpperCase();

export function Brand() {
  return <div className="brand"><span className="brand-icon" aria-hidden="true"><Boxes size={24} strokeWidth={1.65}/></span><strong className="brand-name">Scrap Godown &amp; Mill</strong></div>;
}

export function Workspace({api,user,onLogout}:{api:Backend;user:Profile;onLogout:()=>void}) {
  const [page,setPage]=useState<Page>('overview');
  const [menu,setMenu]=useState(false);
  const [profileMenu,setProfileMenu]=useState(false);
  const [compactRail,setCompactRail]=useState(readRailPreference);
  const [railMotion,setRailMotion]=useState(false);
  const [railHint,setRailHint]=useState<{label:string;top:number;left:number}>();
  const navFocus=useFocusSurface<HTMLElement>(menu,()=>setMenu(false));
  useEffect(()=>{
    const desktop=window.matchMedia(DESKTOP_RAIL_QUERY);
    const close=()=>{if(desktop.matches)setMenu(false);setRailHint(undefined);};
    desktop.addEventListener('change',close);
    window.addEventListener('resize',close);
    return ()=>{desktop.removeEventListener('change',close);window.removeEventListener('resize',close);};
  },[]);
  useEffect(()=>{if(railMotion)writeRailPreference(compactRail);},[compactRail,railMotion]);
  function toggleRail(){setRailHint(undefined);setRailMotion(true);setCompactRail(value=>!value);}
  function showRailHint(label:string,button:HTMLButtonElement){
    if(!compactRail||menu||!window.matchMedia(DESKTOP_RAIL_QUERY).matches)return;
    const box=button.getBoundingClientRect();
    setRailHint({label,top:box.top+box.height/2,left:box.right+10});
  }
  function hintEvents(label:string){
    return {
      onFocus:(event:React.FocusEvent<HTMLButtonElement>)=>{
        if(event.currentTarget.matches(':focus-visible'))showRailHint(label,event.currentTarget);
      },
      onBlur:()=>setRailHint(undefined),
      onPointerEnter:(event:React.PointerEvent<HTMLButtonElement>)=>{
        if(event.pointerType==='mouse')showRailHint(label,event.currentTarget);
      },
      onPointerLeave:(event:React.PointerEvent<HTMLButtonElement>)=>{
        if(!event.currentTarget.matches(':focus-visible'))setRailHint(undefined);
      },
    };
  }
  const [revision,setRevision]=useState(0);
  const [online,setOnline]=useState(navigator.onLine);
  const [filters,setFilters]=useState(blank);
  const [search,setSearch]=useState('');
  const [offset,setOffset]=useState(0);
  const [form,setForm]=useState<FormSpec>();
  const [detail,setDetail]=useState<Doc>();
  const [scan,setScan]=useState<SlipScan & {id:string}>();
  const [toast,setToast]=useState('');
  const [retrying,setRetrying]=useState(false);
  const pending=localStorage.getItem(pendingKey(user.id));
  const refresh=()=>setRevision(value=>value+1);
  useEffect(()=>{
    let timer=0;
    const later=()=>{window.clearTimeout(timer);timer=window.setTimeout(refresh,200);};
    const network=()=>{setOnline(navigator.onLine);if(navigator.onLine)later();};
    const stop=api.listen(later);
    const poll=window.setInterval(()=>{if(document.visibilityState==='visible'&&navigator.onLine)later();},25000);
    window.addEventListener('online',network);window.addEventListener('offline',network);window.addEventListener('focus',later);
    return ()=>{stop();clearInterval(poll);clearTimeout(timer);window.removeEventListener('online',network);
      window.removeEventListener('offline',network);window.removeEventListener('focus',later);};
  },[api]);
  useEffect(()=>{if(toast){const timer=setTimeout(()=>setToast(''),6300);return()=>clearTimeout(timer);}},[toast]);
  useEffect(()=>{const timer=setTimeout(()=>change('number',search),260);return()=>clearTimeout(timer);},[search]);
  const master=useFeed(empty,async()=>{
    const [suppliers,scrap_types,mills,staff,parties]=await Promise.all([
      api.list<MasterData['suppliers'][number]>('suppliers',{order:'name',all:true}),
      api.list<MasterData['scrap_types'][number]>('scrap_types',{order:'name',all:true}),
      api.list<MasterData['mills'][number]>('mills',{order:'name',all:true}),
      user.role==='admin'?api.list<Profile>('staff',{order:'name',all:true}):Promise.resolve([]),
      api.list<MasterData['parties'][number]>('parties',{order:'name',all:true}),
    ]);return {suppliers,scrap_types,mills,staff,parties};
  },[api,user,revision]);
  const totals=useFeed<Total[]>([],()=>api.list('stock_totals',{order:'account',all:true}),[api,user.role,revision]);
  const production=useFeed<Partial<Record<keyof typeof productionLabels,number>>[]>([],()=>page==='production'?
    api.list('production_totals',{limit:1}):Promise.resolve([]),[api,page,revision]);
  const queues=useFeed<Record<string,QueueItem[]>>({},()=>getQueues(api),[api,user,revision]);
  const category=filters.kind||kinds[page]?.[0]||'';
  const docs=useFeed<Doc[]>([],async()=>page==='overview'||kinds[page]?api.rpc('search_documents',{
    p_kind:category||null,p_number:filters.number||null,p_status:filters.status||null,p_supplier:filters.supplier||null,
    p_type:filters.type||null,p_mill:filters.mill||null,p_from:filters.from?pkUtc(filters.from+'T00:00'):null,
    p_until:filters.until?new Date(Date.parse(pkUtc(filters.until+'T00:00'))+86400_000).toISOString():null,p_offset:offset,
  }):[],[api,page,revision,filters,category,offset]);
  function go(target:Page){setPage(target);setMenu(false);setRailHint(undefined);setSearch('');setFilters(blank);setOffset(0);window.scrollTo(0,0);}
  function viewPendingTare(){go('slips');setFilters({...blank,status:'pre_tare'});}
  function change(key:FilterKey,value:string){setFilters(current=>({...current,[key]:value}));setOffset(0);}
  async function open(id:string) {
    try{const [doc]=await getDocs(api,[id]);if(!doc)throw new Error('This document is unavailable for your role.');setDetail(doc);}
    catch(e){setToast(errorMessage(e));}
  }
  function closeDetail(){setDetail(undefined);if(scan){setScan(undefined);history.replaceState(null,'',location.pathname);}}
  useEffect(()=>{
    const url=new URLSearchParams(location.search);const id=url.get('slip');const version=Number(url.get('version'));const seal=url.get('seal');
    if(id&&Number.isInteger(version)&&version>0&&seal){setScan({id,version,seal,details:url.get('data')});void open(id);}
  },[api]);
  useEffect(()=>{
    const escape=(event:KeyboardEvent)=>{if(event.key==='Escape'){setProfileMenu(false);setRailHint(undefined);}};
    window.addEventListener('keydown',escape);return()=>window.removeEventListener('keydown',escape);
  },[]);
  function saved(result:Result,op:string) {
    setForm(undefined);refresh();setToast(result.number?result.number+' saved.':'Record saved.');
    if(op==='unload'&&result.status==='pre_tare')viewPendingTare();
    if(op!=='master')void open(result.id);
  }
  async function retry() {
    if(!pending||retrying)return;
    setRetrying(true);
    try{const command=JSON.parse(pending) as Command;saved(await submitCommand(api,user.id,command),command.p_operation);}
    catch(e){setToast(errorMessage(e));}
    finally{setRetrying(false);}
  }
  const name=nav.find(([id])=>id===page)?.[1]??'Overview';
  const access=nav;
  const filterCount=Object.entries(filters).filter(([key,value])=>key!=='kind'&&value).length;
  function clearFilters(){setSearch('');setFilters({...blank,kind:filters.kind});setOffset(0);}
  const quantity=(account:Account)=>totals.data.filter(item=>item.account===account).reduce((sum,row)=>sum+Number(row.kg),0);
  const select=(label:string,key:FilterKey,entries:{id:string;name:string}[]) => <label className="filter"><span>{label}</span>
    <select value={filters[key]} onChange={e=>change(key,e.target.value)}><option value="">All</option>
      {entries.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</select></label>;
  const controls={api,user,revision,data:master.data,open:(id:string)=>void open(id),form:setForm};
  const failed=master.issue||totals.issue||queues.issue||docs.issue||production.issue;
  return <div className="shell" data-rail={compactRail?'compact':'expanded'} data-rail-motion={railMotion||undefined}>
    <a className="skip-link" href="#workspace-content">Skip to content</a>
    {menu&&<div className="mobile-dim" aria-hidden="true" onClick={()=>setMenu(false)}/>}
    <aside id="workspace-navigation" ref={navFocus} className={'sidebar '+(menu?'mobile-open':'')} onScroll={()=>{if(railHint)setRailHint(undefined);}}
      role={menu?'dialog':undefined} aria-modal={menu||undefined} aria-label="Workspace navigation" tabIndex={menu?-1:undefined}>
      <div className="rail-heading"><Brand/>{menu&&<button className="icon-button drawer-close" data-initial-focus
        type="button" aria-label="Close navigation" onClick={()=>setMenu(false)}><X size={21}/></button>}</div>
      {[['Operations',access.filter(([id])=>!['audit','settings'].includes(id))],['Administration',access.filter(([id])=>['audit','settings'].includes(id))]]
        .map(([label,items])=>typeof items!=='string'&&items.length>0&&<div key={String(label)} className="rail-group"><div className="nav-title"><span className="rail-caption">{String(label)}</span></div>
          <nav aria-label={String(label)}>{items.map(([id,title,Icon])=><button type="button" key={id} aria-label={title} aria-current={page===id?'page':undefined}
            className={page===id?'active':''} {...hintEvents(title)} onClick={()=>go(id)}><Icon className="rail-glyph" size={17} aria-hidden="true"/><span className="rail-label">{title}</span></button>)}</nav></div>)}
      <div className="sidebar-bottom"><div className="sidebar-clock"><i className={online?'':'offline'} aria-hidden="true"/><span className="rail-status">{online?'Workspace online':'Working offline'}</span><small className="rail-time">PKT · UTC+05:00</small></div>
        <button className="sidebar-user" type="button" onClick={onLogout} aria-label="Sign out" {...hintEvents('Sign out')}>
          <span className="rail-exit" aria-hidden="true"><LogOut size={17}/></span><span className="rail-user-text"><strong>{user.name}</strong><small>{roleNames[user.role]}</small></span>
        </button></div>
    </aside>
    <div className="workspace"><header className="topbar"><div className="topbar-inner"><div className="breadcrumbs">
      <button className="icon-button mobile-menu" type="button" aria-label="Open navigation" aria-controls="workspace-navigation" aria-expanded={menu} onClick={()=>{setRailHint(undefined);setMenu(!menu);}}><Menu size={22} aria-hidden="true"/></button>
      <button type="button" className="icon-button desktop-rail-toggle" aria-label={compactRail?'Expand sidebar':'Collapse sidebar'}
        title={compactRail?'Expand sidebar':'Collapse sidebar'} aria-controls="workspace-navigation" aria-expanded={!compactRail} onClick={toggleRail}>
        <PanelLeftClose className="rail-toggle-open" size={18} aria-hidden="true"/>
        <PanelLeftOpen className="rail-toggle-compact" size={18} aria-hidden="true"/>
      </button>
      <span>Workspace</span><ChevronRight size={15} aria-hidden="true"/><strong>{name}</strong></div>
      <div className="top-actions">{demo&&<span className="demo-badge"><span>Synthetic </span>demo</span>}
        <button className="icon-button sync-button" aria-label="Refresh records" onClick={refresh}><RefreshCcw size={17} aria-hidden="true"/></button>
        <div className="profile-menu"><button className="profile-control" aria-label="Account menu" aria-expanded={profileMenu} onClick={()=>setProfileMenu(!profileMenu)}>
          <span className="avatar" aria-hidden="true">{initial(user.name)}</span><span className="profile-role">{roleNames[user.role]}</span><ChevronDown size={14} aria-hidden="true"/></button>
          {profileMenu&&<div className="profile-popover"><strong>{user.name}</strong><small>{roleNames[user.role]}</small>
            <SoundToggle/>
            <button onClick={onLogout}><LogOut size={16}/> Sign out</button></div>}</div>
      </div></div></header>
      <main className="content" id="workspace-content" tabIndex={-1}>
        {(!online||pending)&&<div className="sync-notice" role="status"><WifiOff size={17}/><span>{pending?'A save is awaiting confirmation.':'Connection lost. Showing the last loaded records.'}</span>
          {pending&&<button className="button secondary" onClick={()=>void retry()} disabled={retrying||!online}>{retrying?'Retrying…':'Retry save'}</button>}</div>}
        <div className="page-view" key={page}>
        <header className="page-heading"><div>
          <h1>{page==='overview'?'Operations overview':name}</h1>
          {page==='overview'?<p className="page-date"><CalendarDays size={15} aria-hidden="true"/>{pkDate(new Date())} <span aria-label="Pakistan Standard Time">PKT</span></p>:<p>{description[page]}</p>}</div>
          <div className="page-actions">
            {(actions[page]??[]).map((op,index)=>{
              const ActionIcon=op==='unload'?Plus:workIcons[op];
              return <button type="button" className={'button '+(index===0?'primary':'secondary')} key={op} onClick={()=>setForm({operation:op})}>
                <ActionIcon size={18} aria-hidden="true"/> {operationLabels[op]}</button>;
            })}</div></header>
        {failed&&<div className="notice" role="alert">{failed}</div>}
        {page==='overview'&&<>
          <section className="panel custody-panel" aria-labelledby="custody-title">
            <div className="panel-heading"><div><h2 id="custody-title">Material balances</h2></div></div>
            <dl className="metrics custody-metrics" aria-busy={totals.loading}>
              {balanceAccounts.map(account=><div className="metric" key={account}>
                <dt><MaterialSymbol account={account}/>{balanceLabels[account]}</dt>
                <dd>{totals.loading&&!totals.data.length?<span className="loading-value">Loading…</span>:
                  totals.issue&&!totals.data.length?<span className="loading-value">Unavailable</span>:<><span className="weight-number">{displayKg(quantity(account))}</span> <small>kg</small></>}</dd>
              </div>)}
            </dl>
          </section>
          <div className="overview-grid overview-register">
            <section className="queue-panel" aria-labelledby="queue-title">
              <div className="panel-heading"><div><h2 id="queue-title">Work queues</h2></div></div>
              <div className="queue-list" aria-busy={queues.loading}>
                {visibleWork().map(([op,spec])=>{const Icon=workIcons[op];return <button type="button" className="queue-row" key={op}
                  onClick={()=>{if(op==='finalize')viewPendingTare();else setForm({operation:op});}}>
                  <Icon className="queue-symbol" size={17} aria-hidden="true"/>
                  <span>{spec.label}</span>
                  <b className={queues.data[op]?.length?'waiting':undefined}>{queues.loading&&!Object.keys(queues.data).length?<><span aria-hidden="true">…</span><span className="sr-only">Loading</span></>:
                    queues.issue&&!Object.keys(queues.data).length?<><span aria-hidden="true">—</span><span className="sr-only">Unavailable</span></>:queues.data[op]?.length??0}</b>
                  <ChevronRight size={15} aria-hidden="true"/>
                </button>;})}
              </div>
            </section>
            <section className="recent-panel" aria-labelledby="recent-title">
              <div className="panel-heading"><div><h2 id="recent-title">Recent activity</h2></div>
                <button className="text-button" type="button" onClick={()=>go('slips')}>View slips <ChevronRight size={15} aria-hidden="true"/></button></div>
              <Records compact rows={docs.data.slice(0,7)} loading={docs.loading} onOpen={controls.open}/>
            </section>
          </div>
        </>}
        {kinds[page]&&<>
          {page==='production'&&<section className="panel production-panel" aria-labelledby="production-summary"><div className="panel-heading"><div><h2 id="production-summary">Cumulative production</h2><p>Total material processed at each stage to date.</p></div></div>
            <div className="metrics" aria-busy={production.loading}>
            {Object.entries(productionLabels).map(([key,label],index)=><div className="metric" key={key}>
              <p><MaterialSymbol account={productionStages[index]}/>{label}</p><strong>{production.loading&&!production.data.length?'…':displayKg(production.data[0]?.[key as keyof typeof productionLabels]??0)}</strong>
              <span className="unit"> kg</span>
            </div>)}
          </div></section>}
          {page!=='slips'&&<Tabs items={kinds[page].map(kind=>[kind,registerNames[kind]])} value={category} onChange={value=>change('kind',value)}/>}
          {page==='slips'&&<Tabs items={[[ '', 'All slips' ],['pre_tare','Awaiting tare']]}
            value={filters.status==='pre_tare'?'pre_tare':''} onChange={value=>change('status',value)}/>}
          <section className="panel"><div className="panel-heading"><div><h2>{page==='slips'?'Unloading register':'Document register'}</h2><p>Open a document to inspect source records and handoffs.</p></div></div>
            <div className="filter-bar"><label className="search-box"><Search size={17} aria-hidden="true"/><input aria-label="Document number" placeholder="Find number" value={search} onChange={e=>setSearch(e.target.value)}/></label>
              <details className="filter-drawer">
                <summary><Settings2 size={17} aria-hidden="true"/> Filters {filterCount>0&&<span className="filter-count">{filterCount}</span>}<ChevronDown size={15} aria-hidden="true"/></summary>
                <div className="filters">
              {select('Physical status','status',Object.entries(statusNames).filter(([id])=>page!=='slips'||['pre_tare','final','melting','melted'].includes(id)).map(([id,name])=>({id,name})))}
              {!!master.data.suppliers.length&&select('Supplier','supplier',master.data.suppliers)}
              {!!master.data.scrap_types.length&&select('Scrap type','type',master.data.scrap_types)}
              {!!master.data.mills.length&&select('Mill','mill',master.data.mills)}
              <label className="filter"><span>From date</span><input type="date" value={filters.from} onChange={e=>change('from',e.target.value)}/></label>
              <label className="filter"><span>Through date</span><input type="date" value={filters.until} onChange={e=>change('until',e.target.value)}/></label>
                </div>
              </details>
              {(filterCount>0||search)&&<button className="text-button clear-filters" type="button" onClick={clearFilters}><X size={15} aria-hidden="true"/> Clear filters</button>}
            </div>
            <Records rows={docs.data} loading={docs.loading} onOpen={controls.open}/><Pagination count={docs.data.length} offset={offset} setOffset={setOffset}/>
          </section>
        </>}
        {page==='ledgers'&&<Ledger {...controls}/>}
        {page==='audit'&&<AuditHistory {...controls}/>}
        {page==='settings'&&<Settings {...controls}/>}
        </div>
      </main>
    </div>
    {compactRail&&railHint&&<div className="rail-hint" aria-hidden="true" style={{top:railHint.top,left:railHint.left}}>{railHint.label}</div>}
    {toast&&<div className="toast" role="status"><span>{toast}</span><button aria-label="Dismiss message" onClick={()=>setToast('')}><X size={16}/></button></div>}
    {detail&&!form&&<DocumentDetail key={detail.id} api={api} doc={detail} scan={scan?.id===detail.id?scan:undefined} onClose={closeDetail}
      onOpen={controls.open} onAction={operation=>setForm({operation,source:detail})}/>}
    {form&&<OperationForm key={form.operation+String(form.source?.id)} api={api} user={user} spec={form} queues={queues.data} data={master.data}
      onClose={()=>setForm(undefined)} onSaved={reply=>saved(reply,form.operation)}/>}
  </div>;
}



