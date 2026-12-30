import { useEffect, useState } from 'react';
import { AlertCircle, CheckCircle2, Download, FileText, Printer } from 'lucide-react';
import { useFeed } from './data';
import { accountNames, displayKg, errorMessage, pkDate, pkInput } from './model';
import { Pagination, Tabs } from './records';
import { reportTitles } from './ledger-report';
import { accountView, isWireReport, lossAccounts, operationTitles, operationView, stockAccounts } from './operation-report';
import { cellTone, kgTone } from './tone';
import type { Backend, Doc } from './model';
import type { MasterData } from './forms';
import type { LedgerReport, ReportKind } from './ledger-report';
import type { OperationKind, OperationReport, ReportView } from './operation-report';

type Group='reports'|OperationKind;
type Props={api:Backend;data:MasterData;revision:number;open:(id:string)=>void};
const tabs:[string,string][]=[['reports','Ledgers'],...Object.entries(operationTitles)];
const dateLabel=(value:string)=>pkDate(value+'T00:00:00+05:00');

export function Ledger(props:Props) {
  const [group,setGroup]=useState<Group>('reports');
  return <><Tabs items={tabs} value={group} onChange={value=>setGroup(value as Group)}/>
    <LedgerReports key={group} group={group} {...props}/></>;
}

function LedgerReports({api,data,revision,open,group}:Props & {group:Group}) {
  const today=pkInput().slice(0,10);
  const byParty=group==='reports';
  const [kind,setKind]=useState<ReportKind>('supplier');
  const [entity,setEntity]=useState('');
  const [from,setFrom]=useState(byParty?today.slice(0,7)+'-01':'');
  const [through,setThrough]=useState(today);
  const [mill,setMill]=useState('');
  const [batch,setBatch]=useState('');
  const [account,setAccount]=useState('');
  const [buyer,setBuyer]=useState('');
  const [offset,setOffset]=useState(0);
  const [exporting,setExporting]=useState(false);
  const [exportError,setExportError]=useState('');
  const [printFile,setPrintFile]=useState<{url:string;key:string}>();
  useEffect(()=>()=>{if(printFile)URL.revokeObjectURL(printFile.url);},[printFile]);
  const accounts=group==='godown'?stockAccounts:group==='losses'?lossAccounts:[];
  const choices=data[kind==='mill'?'mills':kind==='supplier'?'suppliers':'parties'];
  const selected=entity||choices[0]?.id||'';
  const batches=useFeed<Doc[]>([],()=>group==='movements'?api.list<Doc>('documents',{filters:[
    {column:'kind',operator:'in',value:['batch','opening']},{column:'status',operator:'in',value:['sent_to_mill','partial_return','returned']},
    ...(mill?[{column:'mill_id',value:mill}]:[])],order:'number',descending:true,all:true}).then(rows=>rows.filter(doc=>doc.data.account!=='godown_sarya')):Promise.resolve([]),[api,group,mill,revision]);
  const byBuyer=isWireReport(group);
  const selection=byBuyer?[...data.suppliers,...data.parties].find(item=>item.id===buyer)?.name||'All customers':accounts.length?accountNames[account as keyof typeof accountNames]||'All accounts':
    group==='movements'?[data.mills.find(m=>m.id===mill)?.name||'All mills',batches.data.find(d=>d.id===batch)?.number].filter(Boolean).join(' · '):'';
  const dateError=(!from&&byParty)||!through?'Select both dates.':from>through?'The start date must be on or before the end date.':'';
  const key=JSON.stringify([group,kind,selected,from,through,account,mill,batch,buyer,selection]);
  const feed=useFeed<{key:string;view:ReportView}|null>(null,async()=>{
    if(dateError||(byParty&&!selected))return null;
    const view=byParty?accountView(await api.rpc<LedgerReport>('ledger_report',{
      p_kind:kind,p_id:selected,p_from:from,p_through:through,
    })):byBuyer?operationView(await api.rpc<OperationReport>('wire_report',{p_kind:group,p_from:from||null,p_through:through,p_buyer:buyer||null}),selection):
    operationView(await api.rpc<OperationReport>('operation_report',{
      p_kind:group,p_from:from||null,p_through:through,p_account:account||null,p_mill:mill||null,p_batch:batch||null,
    }),selection);
    return {key,view};
  },[api,key,revision]);
  const issue=dateError||feed.issue||batches.issue;
  const report=!issue&&feed.data?.key===key?feed.data.view:null;
  const table=report?.table;
  const page=table&&offset>=table.rows.length?0:offset;
  function resetPage(){setOffset(0);setExportError('');setPrintFile(undefined);}
  async function exportReport(print:boolean) {
    if(!report||exporting||feed.loading)return;
    const preview=print?window.open('about:blank','_blank'):null;
    if(preview)preview.opener=null;
    setExportError('');setExporting(true);
    try {
      const {ledgerPdf}=await import('./ledger-pdf');
      const pdf=ledgerPdf(report);
      if(print) {
        pdf.autoPrint();
        const url=pdf.output('bloburl').toString();
        setPrintFile({url,key});
        if(preview)preview.location.href=url;
      } else {
        const name=[...new Set([report.title,report.name])].join(' ').toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/-$/,'');
        pdf.save(name+'-'+(report.from||'start')+'-to-'+report.through+'.pdf');
      }
    }catch(e){preview?.close();setExportError(errorMessage(e));}finally{setExporting(false);}
  }
  return <section className="panel report-panel">
    <header className="panel-heading"><div><h2>{byParty?'Supplier, party and mill ledgers':operationTitles[group]}</h2>
      <p>Dates include both days in Karachi time.{!byParty?' Leave the start date blank for all earlier records.':''}</p></div></header>
    <div className="filters report-filters">
      {byParty&&<>
        <label className="filter"><span>Ledger type</span><select value={kind} onChange={e=>{setKind(e.target.value as ReportKind);setEntity('');resetPage();}}>
          {Object.entries(reportTitles).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
        <label className="filter"><span>{kind==='mill'?'Mill':kind==='supplier'?'Supplier':'Other party'}</span>
          <select value={selected} onChange={e=>{setEntity(e.target.value);resetPage();}}>
            {!choices.length&&<option value="">No accounts available</option>}
            {choices.map(choice=><option key={choice.id} value={choice.id}>{choice.name}{choice.active?'':' (inactive)'}</option>)}
          </select></label>
      </>}
      {!!accounts.length&&<label className="filter"><span>Account</span><select value={account} onChange={e=>{setAccount(e.target.value);resetPage();}}>
        <option value="">All accounts</option>{accounts.map(a=><option value={a} key={a}>{accountNames[a]}</option>)}</select></label>}
      {byBuyer&&<label className="filter"><span>Customer</span><select value={buyer} onChange={e=>{setBuyer(e.target.value);resetPage();}}>
        <option value="">All customers</option>
        {([['Suppliers',data.suppliers],['Other parties',data.parties]] as const).map(([label,entries])=>entries.length>0&&<optgroup key={label} label={label}>
          {entries.map(item=><option key={item.id} value={item.id}>{item.name}</option>)}</optgroup>)}</select></label>}
      {group==='movements'&&<>
        <label className="filter"><span>Mill</span><select value={mill} onChange={e=>{setMill(e.target.value);setBatch('');resetPage();}}>
          <option value="">All mills</option>{data.mills.map(m=><option key={m.id} value={m.id}>{m.name}</option>)}</select></label>
        <label className="filter"><span>Batch</span><select value={batch} onChange={e=>{setBatch(e.target.value);resetPage();}}>
          <option value="">All dispatched batches</option>{batches.data.filter(d=>!mill||mill===d.mill_id).map(d=><option key={d.id} value={d.id}>{d.number}</option>)}</select></label>
      </>}
      <label className="filter"><span>From date</span><input type="date" value={from} onInput={e=>{setFrom(e.currentTarget.value);resetPage();}}/></label>
      <label className="filter"><span>Through date</span><input type="date" value={through} onInput={e=>{setThrough(e.currentTarget.value);resetPage();}}/></label>
    </div>
    {(issue||exportError)&&<p className="notice report-notice" role="alert">{issue||exportError}</p>}
    {report&&table?<div className="report-content">
      <div className="report-title"><div><h3>{report.name}</h3>
        <p>{report.from?dateLabel(report.from)+' to ':'Through '}{dateLabel(report.through)} · PKT</p></div>
        <div className="report-buttons"><button className="button primary" disabled={feed.loading||exporting} onClick={()=>void exportReport(false)}><Download size={17}/> Download PDF</button>
          <button className="button secondary" disabled={feed.loading||exporting} onClick={()=>void exportReport(true)}><Printer size={17}/> Print PDF</button></div></div>
      {printFile?.key===key&&<p role="status" className="report-note">If the preview didn't open, <a className="link-button" target="_blank" rel="noopener" href={printFile.url}>open the printable PDF</a> and use your viewer’s Print command.</p>}
      {report.difference!=null&&<div className="reconcile-content"><div className={'reconcile-result '+(report.difference===0?'balanced':'mismatch')}>
        {report.difference===0?<CheckCircle2 size={22}/>:<AlertCircle size={22}/>}
        <strong>{report.difference===0?'Weights reconcile':'Weight difference found'}</strong><b>{displayKg(report.difference)} kg</b></div></div>}
      <dl className="report-totals">{report.cards.map(({label,kg,tone})=><div key={label} data-tone={kgTone(tone,kg)}><dt>{label}</dt><dd>{displayKg(kg)} <small>kg</small></dd></div>)}</dl>
      <p className="report-note">{report.note}</p>
      <div className="table-wrap" role="region" aria-label="Selected ledger report table" tabIndex={0} aria-busy={feed.loading}>
        <table className="records report-table"><thead><tr>{table.headings.map((heading,index)=>
          <th key={heading} scope="col" className={index>=table.numericStart?'report-number':undefined}>{heading}</th>)}</tr></thead><tbody>
        {table.rows.slice(page,page+50).map((row,i)=><tr key={i}>{row.cells.map((lines,index)=><td key={index} data-label={table.headings[index]} data-tone={cellTone(table.tones?.[index],lines[0])} className={index>=table.numericStart?'report-number number':undefined}>
          {index===0&&row.id?<button className="link-button" onClick={()=>open(row.id!)}>{lines[0]}</button>:
           index===1&&row.lotId?<button className="link-button" onClick={()=>open(row.lotId!)}>{lines[0]}</button>:<span>{lines[0]}</span>}
          {lines.slice(1).map((line,n)=><small key={n}>{line}</small>)}</td>)}</tr>)}
      </tbody></table>{!table.rows.length&&<div className="empty"><FileText size={23}/>No activity in this date range.</div>}</div>
      {table.rows.length>50&&<Pagination offset={page} count={Math.min(50,table.rows.length-page)}
        hasNext={page+50<table.rows.length} setOffset={setOffset}/>}
    </div>:!issue&&<div className="empty report-waiting">{feed.loading?'Loading report…':'Select an available account to see its ledger.'}</div>}
  </section>;
}
