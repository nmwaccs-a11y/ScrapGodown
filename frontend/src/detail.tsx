import { useEffect, useState } from 'react';
import { Download, ExternalLink, Printer, Share2, ShieldAlert, ShieldCheck, X } from 'lucide-react';
import QRCode from 'qrcode';
import { useFocusSurface } from './ui-focus';
import { kgTone, statusTone } from './tone';
import type { ColumnTone, Tone } from './tone';
import { SlipPaper, slipPng, slipState, slipText } from './slip';
import { displayKg, errorMessage, kindNames, openingNames, pkDate, pkStamp, purityName, statusNames } from './model';
import type { Backend, Doc, Kind, Link, Lot, OpeningAccount, Version } from './model';

const verifyTone = (text:string):Tone|undefined => /^(Signature verified|Valid)/.test(text) ? 'green' : /^(Invalid|The QR)/.test(text) ? 'red' : undefined;

export function Status({ status }: { status: string }) {
  const shape = status==='pre_tare' ? 'pending' : status==='melted_no_danda' ? 'lost' :
    ['melting','sent_to_mill','partial_return','sent','partly_sent'].includes(status) ? 'in-transit' :
    ['finished','returned','active','final','danda_ready','weighed','completed'].includes(status) ? 'ready' :
    ['inactive','removed','closed'].includes(status) ? 'inactive' : 'neutral';
  return <span className={'status ' + shape} data-tone={statusTone(status)}><i aria-hidden="true"/>{statusNames[status] ?? status.replaceAll('_',' ')}</span>;
}

export function primaryKg(doc: Doc) {
  return doc.data.net ?? doc.data.actual_danda ?? doc.data.kg ?? doc.data.input_kg ?? doc.data.gross ?? null;
}
const weightFields = ['gross','tare','net','kg','input_kg','actual_danda','expected_danda','actual_loss','expected_loss','yield_variance',
  'rolling_loss','drawing_loss','expected_rolling_loss','ordered','sent','left','extra'];
const fieldTones:Record<string,ColumnTone> = {tare:'red',actual_loss:'red',rolling_loss:'red',drawing_loss:'red',net:'green',actual_danda:'green',yield_variance:'signed'};
const labels: Record<string, string> = {
  gross:'Gross weight',tare:'Tare weight',net:'Net weight',kg:'Weight',input_kg:'Input weight',actual_danda:'Actual Danda',
  expected_danda:'Expected Danda',actual_loss:'Actual melting loss',expected_loss:'Expected melting loss',yield_variance:'Yield variance',
  rolling_loss:'Actual rolling wastage',expected_rolling_loss:'Expected rolling wastage',rolling_wastage_pct:'Expected rolling wastage (%)',drawing_loss:'Drawing loss',scrap_type:'Scrap type',source_number:'Source document',reference:'Vehicle number',mill_name:'Mill',supplier:'Supplier',party:'Other party',
  account:'Opening balance for',purity:'Purity',ordered:'Ordered',sent:'Sent so far',left:'Left to send',extra:'Extra sent',buyer:'Buyer',notes:'Notes',buyer_ref:'Buyer’s own PO number',loss_pct:'Expected melting loss (%)',
};
// Opening stock takes the next step of the document that normally holds it.
const openingKinds:Partial<Record<OpeningAccount,Kind>> = {scrap:'slip',furnace_scrap:'batch',godown_danda:'batch',mill_danda:'batch',godown_sarya:'sarya'};
/** A PO reads as what was ordered, sent and left. */
export function orderFields({data,status}:Doc):Record<string,unknown> {
  const left=Number(data.kg)-Number(data.sent);
  return {buyer:data.supplier??data.party,purity:data.purity,ordered:data.kg,sent:data.sent,
    ...(left<0?{extra:-left}:{left:status==='closed'?0:left}),buyer_ref:data.buyer_ref,notes:data.notes};
}
export type SlipScan = { version:number; seal:string; details:string|null };
// Slips printed before the QR held plain text carry a link with these details.
function encodedDetails(version:Version) {
  const payload=version.payload;
  const fields:Record<string,string>={
    number:String(payload.number),date:new Date(String(payload.occurred_at)).toISOString(),
    supplier:String(payload.supplier),type:String(payload.scrap_type),status:slipState(payload.status),
  };
  for(const key of ['gross','tare','net']) {
    if(payload[key]!=null) fields[key]=Number(payload[key]).toFixed(3);
  }
  const bytes=new TextEncoder().encode(JSON.stringify(fields));
  return btoa(String.fromCharCode(...bytes)).replaceAll('+','-').replaceAll('/','_').replace(/=+$/,'');
}
export function DocumentDetail({ api, doc, onClose, onOpen, onAction, scan, admin=false, closing=false, swapped=false }:
  { api: Backend; doc: Doc; admin?: boolean; closing?: boolean; swapped?: boolean; onClose: () => void; onOpen: (id: string) => void;
    onAction: (operation:string) => void; scan?: SlipScan }) {
  const dialogFocus=useFocusSurface<HTMLElement>(!closing,onClose);
  const [versions,setVersions] = useState<Version[]>([]);
  const [selection,setSelection] = useState(scan?.version);
  const [sources,setSources] = useState<Doc[]>([]);
  const [children,setChildren] = useState<Doc[]>();
  const [stock,setStock] = useState(0);
  const [printFile,setPrintFile] = useState('');
  const [qr,setQr] = useState('');
  const [verification,setVerification] = useState('');
  const [error,setError] = useState('');
  const [image,setImage] = useState('');
  const version = versions.find(v => v.version === selection) ?? versions[0];
  const scanned=scan && (selection??scan.version)===scan.version;
  const seal=scanned?scan.seal:version?.seal;
  const mismatch=scanned&&version&&scan.details!==encodedDetails(version);
  useEffect(() => {
    let alive = true;
    async function load() {
      const [chain, down, slips, lots] = await Promise.all([
        api.list<Link>('document_links',{ filters:[{column:'document_id',value:doc.id}],order:'source_id',all:true }),
        api.list<Link>('document_links',{ filters:[{column:'source_id',value:doc.id}],order:'document_id',all:true }),
        doc.kind === 'slip' ? api.list<Version>('slip_versions',{ filters:[{column:'slip_id',value:doc.id}],order:'version',descending:true,all:true }) : Promise.resolve([]),
        doc.kind==='draw'||doc.data.account==='finished_wire' ? api.list<Lot>('lot_balances',{ filters:[{column:'lot_id',value:doc.id},{column:'account',value:'finished_wire'}] }) : Promise.resolve([]),
      ]);
      const ids = [...chain.map(row=>row.source_id),...down.map(row=>row.document_id)];
      const related: Doc[] = [];
      for (let start=0; start<ids.length; start+=40) {
        related.push(...await api.list<Doc>('documents',{filters:[{column:'id',operator:'in',value:ids.slice(start,start+40)}]}));
      }
      if (alive) { setSources(related.filter(d=>chain.some(l=>l.source_id===d.id))); setChildren(related.filter(d=>down.some(l=>l.document_id===d.id))); setVersions(slips);setStock(Number(lots[0]?.kg??0)); }
    }
    load().catch(e => { if (alive) setError(errorMessage(e)); });
    return () => { alive = false; };
  },[api,doc]);
  useEffect(() => {
    if (!version || !seal) return;
    let alive = true;
    setQr(''); setVerification('Checking signature…');
    QRCode.toDataURL(slipText(version),{width:720,margin:4,errorCorrectionLevel:'M'})
      .then(url=>{if(alive)setQr(url);}).catch(()=>{if(alive)setError('QR generation failed.');});
    api.rpc<string>('verify_slip',{p_id:doc.id,p_version:scanned?scan.version:version.version,p_seal:seal})
      .then(value=>{if(alive)setVerification(value!=='invalid'&&mismatch?'The QR details do not match the signed slip.':
        ({verified:'Signature verified',superseded:'Valid signature · superseded',invalid:'Invalid seal or missing signature'})[value] ?? value);})
      .catch(()=>{if(alive)setVerification('Signature lookup unavailable');});
    return () => { alive=false; };
  },[api,doc.id,version,seal,scan,scanned,mismatch]);

  async function makePng() {
    if (!version || !qr) throw new Error('Wait for the slip QR to finish loading.');
    return slipPng(version,qr);
  }
  function download(file: File) {
    const href=URL.createObjectURL(file);
    const link=document.createElement('a');
    link.href=href;link.download=file.name;link.click();setTimeout(()=>URL.revokeObjectURL(href),3000);
  }
  async function share() {
    if (!version) return;
    const popup = typeof navigator.canShare === 'function' ? null : window.open('about:blank','_blank');
    if (popup) popup.opener=null;
    try {
      const file=await makePng();
      if (navigator.canShare?.({files:[file]})) {
        await navigator.share({files:[file],title:doc.number,text:slipText(version)});
      } else {
        download(file);
        const url='https://wa.me/?text='+encodeURIComponent(slipText(version));
        if (popup) popup.location.href=url;
        else window.open(url,'_blank','noopener,noreferrer');
        setImage('The PNG was downloaded. Attach it in WhatsApp to share the slip image.');
      }
    } catch(e) {
      popup?.close();
      if (!(e instanceof DOMException && e.name==='AbortError')) setError(errorMessage(e));
    }
  }
  useEffect(()=>()=>{if(printFile)URL.revokeObjectURL(printFile);},[printFile]);
  async function orderPdf(print:boolean) {
    const preview=print?window.open('about:blank','_blank'):null;
    if(preview)preview.opener=null;
    setError('');
    try {
      const {poPdf}=await import('./order-pdf');
      const pdf=poPdf(doc,children??[]);
      if(!print){pdf.save(doc.number+'.pdf');return;}
      pdf.autoPrint();
      const url=pdf.output('bloburl').toString();
      setPrintFile(url);
      if(preview)preview.location.href=url;
    }catch(e){preview?.close();setError(errorMessage(e));}
  }
  const isOrder=doc.kind==='order';
  const canCorrect=doc.kind==='slip'&&['pre_tare','final'].includes(doc.status);
  const openingFor=doc.kind==='opening'?doc.data.account as OpeningAccount:undefined;
  const kind=openingFor?openingKinds[openingFor]:doc.kind;
  // Opening stock can be corrected until a later step uses it.
  const canCorrectOpening=admin&&openingFor&&(['supplier','party'].includes(openingFor)||children?.length===0);
  const action=kind==='slip'&&doc.status==='pre_tare'?'finalize':
    kind==='batch'&&doc.status==='melting'?'weigh':
    kind==='batch'&&doc.status==='danda_ready'?'issue':
    kind==='batch'&&['sent_to_mill','partial_return'].includes(doc.status)?'return_sarya':
    kind==='sarya'&&doc.status==='returned'&&Number(doc.data.net??doc.data.kg)>0?'draw':
    isOrder&&['open','partly_sent'].includes(doc.status)?'sell_wire':null;
  const actionName:Record<string,string>={finalize:'Finalize tare',weigh:'Weigh Danda',issue:'Dispatch Danda',
    return_sarya:'Record Sarya return',draw:'Draw Wire No. 8',sell_wire:'Send wire'};
  const progress=Number(doc.data.kg)>0?Math.min(1,Number(doc.data.sent)/Number(doc.data.kg)):0;
  return <div className="overlay" data-closing={closing||undefined} data-swap={swapped||undefined} inert={closing} onClick={onClose}><section ref={dialogFocus} role="dialog" aria-modal="true" aria-labelledby="detail-title" tabIndex={-1}
    className="dialog detail-dialog" onClick={e=>e.stopPropagation()}>
    <header className="dialog-head"><div><h2 id="detail-title">{doc.number}</h2><p className="detail-kind">{kindNames[doc.kind]}</p></div>
      <button className="icon-button" type="button" onClick={onClose} aria-label="Close detail" data-initial-focus><X size={20}/></button></header>
    <div className="dialog-body document-detail">
      <div className="detail-meta"><Status status={doc.status}/><span>{pkStamp(doc.occurred_at)} PKT</span><span>{doc.actor_name}</span></div>
      {doc.kind === 'slip' && version ? <>
        {versions.length>1 && <label className="field"><span>Slip version</span><select value={version.version} onChange={e=>setSelection(Number(e.target.value))}>
          {versions.map(v=><option key={v.version} value={v.version}>Version {v.version} · {slipState(v.payload.status)}</option>)}</select></label>}
        {scan && !versions.some(v=>v.version===scan.version) && <p className="notice" role="alert">The requested slip version could not be found.</p>}
        <SlipPaper version={version} qr={qr}/>
        <div className="verify-line" data-tone={verifyTone(verification)}>{verifyTone(verification)==='red'?<ShieldAlert size={17}/>:<ShieldCheck size={17}/>}<span>{verification}</span></div>
        <div className="detail-actions">
          <button className="button secondary" onClick={()=>window.print()} disabled={!qr}><Printer size={16}/> Print</button>
          <button className="button secondary" onClick={()=>void makePng().then(download).catch(e=>setError(errorMessage(e)))} disabled={!qr}><Download size={16}/> PNG</button>
          <button className="button secondary" onClick={()=>void share()} disabled={!qr}><Share2 size={16}/> WhatsApp</button>
        </div>
        {image && <p className="notice">{image}</p>}
      </> : doc.kind === 'slip' ? !error && <div className="slip-waiting" role="status"><span className="sr-only">Loading slip…</span></div> : <dl className="document-fields">{Object.entries(isOrder?orderFields(doc):doc.data).filter(([key,value])=>key!=='items'&&key!=='photos'&&!(openingFor&&key==='input_kg')&&value!=null&&value!=='').map(([key,value])=>
        <div key={key}><dt>{doc.kind==='sale'&&key==='source_number'?'PO':labels[key]??key.replaceAll('_',' ')}</dt><dd data-tone={kgTone(fieldTones[key],value)}>{weightFields.includes(key)?displayKg(value)+' kg':key==='rolling_wastage_pct'||key==='loss_pct'?displayKg(value)+'%':key==='account'?openingNames[value as OpeningAccount]:key==='purity'?purityName(value):String(value)}</dd></div>)}</dl>}
      {isOrder&&<><div className="order-progress" role="img" aria-label={Math.floor(progress*100)+'% of this PO is sent'}><i style={{width:progress*100+'%'}}/></div>
        <div className="detail-actions">
          <button className="button secondary" onClick={()=>void orderPdf(true)} disabled={!children}><Printer size={16}/> Print PO</button>
          <button className="button secondary" onClick={()=>void orderPdf(false)} disabled={!children}><Download size={16}/> Download PDF</button>
        </div>
        {printFile&&<p className="notice" role="status">If the preview didn't open, <a className="link-button" target="_blank" rel="noopener" href={printFile}>open the printable PDF</a>.</p>}</>}
      {Array.isArray(doc.data.items) && <div className="trace"><h3>{doc.kind==='issue'?'Danda batches dispatched':doc.kind==='draw'?'Sarya lots used':doc.kind==='wire'||doc.kind==='sale'?'Wire drawings sent':'Charged slips and loss snapshots'}</h3>{doc.data.items.map(item=>
        <button key={item.id} onClick={()=>onOpen(item.id)}><b>{item.number}</b><span>{displayKg(item.kg)} kg{item.loss_pct!=null&&' · '+displayKg(item.loss_pct)+'%'}</span><ExternalLink size={15}/></button>)}</div>}
      {[['Source records',sources.filter(entry=>!Array.isArray(doc.data.items)||!doc.data.items.some(item=>item.id===entry.id))],[isOrder?'Wire sent on this PO':'Downstream records',children??[]]].map(([title, entries])=>Array.isArray(entries) && entries.length>0 &&
        <div className="trace" key={String(title)}><h3>{String(title)}</h3>{(entries as Doc[]).map(entry=>
          <button key={entry.id} onClick={()=>onOpen(entry.id)}><b>{entry.number}</b><span>{isOrder?displayKg(entry.data.kg)+' kg · '+pkDate(entry.occurred_at):kindNames[entry.kind]}</span><ExternalLink size={15}/></button>)}</div>)}
      {Array.isArray(doc.data.photos) && doc.data.photos.length>0 && <div className="trace"><h3>Private evidence</h3>{doc.data.photos.map((path,index)=>
        <button key={String(path)} onClick={async()=>{
          const tab=window.open('about:blank','_blank');
          if(!tab){setError('Allow pop-ups to view evidence.');return;}
          tab.opener=null;
          try{const url=await api.evidence(String(path));
            if(url.startsWith('data:')){const photo=tab.document.createElement('img');photo.src=url;photo.style.maxWidth='100%';tab.document.body.append(photo);}
            else tab.location.href=url;
          }catch(e){tab.close();setError(errorMessage(e));}
        }}><b>Evidence photo {index+1}</b><ExternalLink size={15}/></button>)}</div>}
      {error && <div className="notice" role="alert">{error}</div>}
    </div>
    {(action||canCorrect||canCorrectOpening||stock>0||isOrder&&admin)&&<footer className="dialog-foot"><div>
      {canCorrect&&<button className="button secondary" onClick={()=>onAction('correct_slip')}>Correct slip</button>}
      {canCorrectOpening&&<button className="button secondary" onClick={()=>onAction('correct_opening')}>Correct opening balance</button>}
      {stock>0&&<button className="button secondary" onClick={()=>onAction('grade_wire')}>{doc.data.purity?'Change purity':'Set purity'}</button>}
      {isOrder&&admin&&<button className="button secondary" onClick={()=>onAction('correct_order')}>Change PO</button>}
      {action&&<button className="button primary" onClick={()=>onAction(action)}>{actionName[action]}</button>}
    </div></footer>}
  </section></div>;
}


