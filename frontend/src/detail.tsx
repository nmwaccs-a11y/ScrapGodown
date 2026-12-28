import { useEffect, useState } from 'react';
import { Download, ExternalLink, Printer, Share2, ShieldCheck, X } from 'lucide-react';
import QRCode from 'qrcode';
import { useFocusSurface } from './ui-focus';
import { displayKg, errorMessage, kindNames, pkStamp, statusNames } from './model';
import type { Backend, Doc, Link, Version } from './model';

export function Status({ status }: { status: string }) {
  const tone = ['pre_tare','partial_return'].includes(status) ? 'pending' :
    ['melting','sent_to_mill'].includes(status) ? 'in-transit' :
    ['finished','returned','active','final','danda_ready','weighed'].includes(status) ? 'ready' :
    status==='inactive' ? 'inactive' : 'neutral';
  return <span className={'status ' + tone}><i aria-hidden="true"/>{statusNames[status] ?? status.replaceAll('_',' ')}</span>;
}

export function primaryKg(doc: Doc) {
  return doc.data.net ?? doc.data.actual_danda ?? doc.data.kg ?? doc.data.input_kg ?? doc.data.gross ?? null;
}
const weightFields = ['gross','tare','net','kg','input_kg','actual_danda','expected_danda','actual_loss','expected_loss','yield_variance',
  'rolling_loss','drawing_loss','expected_rolling_loss'];
const labels: Record<string, string> = {
  gross:'Gross weight',tare:'Tare weight',net:'Net weight',kg:'Weight',input_kg:'Input weight',actual_danda:'Actual Danda',
  expected_danda:'Expected Danda',actual_loss:'Actual melting loss',expected_loss:'Expected melting loss',yield_variance:'Yield variance',
  rolling_loss:'Actual rolling wastage',expected_rolling_loss:'Expected rolling wastage',rolling_wastage_pct:'Expected rolling wastage (%)',drawing_loss:'Drawing loss',scrap_type:'Scrap type',source_number:'Source document',reference:'Vehicle number',
};
const slipState = (status:unknown) => status==='pre_tare'?'TARE PENDING':'FINAL';
export type SlipScan = { version:number; seal:string; details:string|null };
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
const slipUrl = (version: Version) => {
  const url = new URL(window.location.pathname, window.location.origin);
  url.searchParams.set('slip',version.slip_id);
  url.searchParams.set('version',String(version.version));
  url.searchParams.set('seal',version.seal);
  url.searchParams.set('data',encodedDetails(version));
  return url.toString();
};

export function DocumentDetail({ api, doc, onClose, onOpen, onAction, scan, closing=false, swapped=false }:
  { api: Backend; doc: Doc; closing?: boolean; swapped?: boolean; onClose: () => void; onOpen: (id: string) => void;
    onAction: (operation:string) => void; scan?: SlipScan }) {
  const dialogFocus=useFocusSurface<HTMLElement>(!closing,onClose);
  const [versions,setVersions] = useState<Version[]>([]);
  const [selection,setSelection] = useState(scan?.version);
  const [sources,setSources] = useState<Doc[]>([]);
  const [children,setChildren] = useState<Doc[]>([]);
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
      const [chain, down, slips] = await Promise.all([
        api.list<Link>('document_links',{ filters:[{column:'document_id',value:doc.id}],order:'source_id',all:true }),
        api.list<Link>('document_links',{ filters:[{column:'source_id',value:doc.id}],order:'document_id',all:true }),
        doc.kind === 'slip' ? api.list<Version>('slip_versions',{ filters:[{column:'slip_id',value:doc.id}],order:'version',descending:true,all:true }) : Promise.resolve([]),
      ]);
      const ids = [...chain.map(row=>row.source_id),...down.map(row=>row.document_id)];
      const related: Doc[] = [];
      for (let start=0; start<ids.length; start+=40) {
        related.push(...await api.list<Doc>('documents',{filters:[{column:'id',operator:'in',value:ids.slice(start,start+40)}]}));
      }
      if (alive) { setSources(related.filter(d=>chain.some(l=>l.source_id===d.id))); setChildren(related.filter(d=>down.some(l=>l.document_id===d.id))); setVersions(slips); }
    }
    load().catch(e => { if (alive) setError(errorMessage(e)); });
    return () => { alive = false; };
  },[api,doc]);
  useEffect(() => {
    if (!version || !seal) return;
    let alive = true;
    setQr(''); setVerification('Checking signature…');
    QRCode.toDataURL(slipUrl(version),{width:360,margin:4,errorCorrectionLevel:'M'})
      .then(url=>{if(alive)setQr(url);}).catch(()=>{if(alive)setError('QR generation failed.');});
    api.rpc<string>('verify_slip',{p_id:doc.id,p_version:scanned?scan.version:version.version,p_seal:seal})
      .then(value=>{if(alive)setVerification(value!=='invalid'&&mismatch?'The QR details do not match the signed slip.':
        ({verified:'Signature verified',superseded:'Valid signature · superseded',invalid:'Invalid seal or missing signature'})[value] ?? value);})
      .catch(()=>{if(alive)setVerification('Signature lookup unavailable');});
    return () => { alive=false; };
  },[api,doc.id,version,seal,scan,scanned,mismatch]);

  async function makePng() {
    if (!version || !qr) throw new Error('Wait for the slip QR to finish loading.');
    const canvas = document.createElement('canvas');
    canvas.width=1120; canvas.height=760;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('PNG generation is unavailable.');
    const p = version.payload;
    ctx.fillStyle='#ffffff';ctx.fillRect(0,0,1120,760);
    ctx.fillStyle='#2f2f2f';ctx.fillRect(0,0,1120,18);
    ctx.font='700 37px system-ui';ctx.fillText('SCRAP GODOWN & MILL',52,83);
    ctx.font='600 28px system-ui';ctx.fillText(String(p.number)+'  /  '+slipState(p.status),52,137);
    ctx.font='24px system-ui';ctx.fillText(pkStamp(String(p.occurred_at))+' PKT',52,179);
    const qrImage = new Image();
    qrImage.src=qr; await qrImage.decode();
    ctx.drawImage(qrImage,912,29,164,164);
    ctx.font='21px monospace';ctx.fillText(version.seal,917,213);
    const wrap = (text: string, x: number, y: number, width: number) => {
      let current='';
      for (const character of text) {
        if (ctx.measureText(current + character).width > width) { ctx.fillText(current,x,y); current=''; y+=31; }
        current+=character;
      }
      ctx.fillText(current,x,y);
    }
    ctx.fillStyle='#232323';ctx.font='600 23px system-ui';
    ctx.fillText('SUPPLIER',52,255);ctx.fillText('SCRAP TYPE',580,255);
    ctx.font='24px system-ui';wrap(String(p.supplier),52,297,490);wrap(String(p.scrap_type),580,297,490);
    ctx.fillStyle='#efefef';ctx.fillRect(52,422,1016,112);
    ['gross','tare','net'].forEach((field,index)=>{
      const x=75+index*331;ctx.fillStyle='#474747';ctx.font='600 20px system-ui';ctx.fillText(field.toUpperCase(),x,465);
      ctx.fillStyle='#2f2f2f';ctx.font=field==='net'?'800 32px system-ui':'650 28px system-ui';
      ctx.fillText(displayKg(p[field])+(p[field]==null?'':' kg'),x,506);
    });
    ctx.fillStyle='#474747';ctx.font='23px system-ui';wrap('Generated by '+p.generated_by,52,580,1016);
    if (p.signed_by_id !== p.generated_by_id) wrap('Signed by '+p.signed_by,52,650,1016);
    ctx.font='19px system-ui';ctx.fillText('Version '+version.version+' · Signed '+pkStamp(version.signed_at)+' PKT',52,728);
    const blob = await new Promise<Blob|null>(resolve=>canvas.toBlob(resolve,'image/png'));
    if (!blob) throw new Error('PNG generation failed.');
    return new File([blob],String(p.number)+'-v'+version.version+'.png',{type:'image/png'});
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
        await navigator.share({files:[file],title:doc.number,text:slipUrl(version)});
      } else {
        download(file);
        const url='https://wa.me/?text='+encodeURIComponent(doc.number+' · '+slipUrl(version));
        if (popup) popup.location.href=url;
        else window.open(url,'_blank','noopener,noreferrer');
        setImage('The PNG was downloaded. Attach it in WhatsApp to share the slip image.');
      }
    } catch(e) {
      popup?.close();
      if (!(e instanceof DOMException && e.name==='AbortError')) setError(errorMessage(e));
    }
  }
  const canCorrect=doc.kind==='slip'&&doc.status==='final';
  const action=doc.kind==='slip'&&doc.status==='pre_tare'?'finalize':
    doc.kind==='batch'&&doc.status==='melting'?'weigh':
    doc.kind==='batch'&&doc.status==='danda_ready'?'issue':
    doc.kind==='batch'&&['sent_to_mill','partial_return'].includes(doc.status)?'return_sarya':
    doc.kind==='sarya'&&doc.status==='returned'&&Number(doc.data.net)>0?'draw':null;
  const actionName:Record<string,string>={finalize:'Finalize tare',weigh:'Weigh Danda',issue:'Dispatch Danda',
    return_sarya:'Record Sarya return',draw:'Draw Wire No. 8'};
  return <div className="overlay" data-closing={closing||undefined} data-swap={swapped||undefined} inert={closing} onClick={onClose}><section ref={dialogFocus} role="dialog" aria-modal="true" aria-labelledby="detail-title" tabIndex={-1}
    className="dialog detail-dialog" onClick={e=>e.stopPropagation()}>
    <header className="dialog-head"><div><h2 id="detail-title">{doc.number}</h2><p className="detail-kind">{kindNames[doc.kind]}</p></div>
      <button className="icon-button" type="button" onClick={onClose} aria-label="Close detail" data-initial-focus><X size={20}/></button></header>
    <div className="dialog-body document-detail">
      <div className="detail-meta"><Status status={doc.status}/><span>{pkStamp(doc.occurred_at)} PKT</span><span>{doc.actor_name}</span></div>
      {doc.kind === 'slip' && version ? <>
        {versions.length>1 && <label className="field"><span>Slip version</span><select value={version.version} onChange={e=>setSelection(Number(e.target.value))}>
          {versions.map(v=><option key={v.version} value={v.version}>Version {v.version} · {slipState(v.payload.status)}</option>)}</select></label>}
        {scan && !versions.some(v=>v.version===scan.version) && <p className="notice">The requested slip version could not be found.</p>}
        <div className="slip-paper" id="print-slip">
          <header><div><span>{version.payload.status==='pre_tare'?'PRE-TARE SLIP':'FINAL SCRAP SLIP'}</span>
            <h3>{String(version.payload.number)}</h3><strong className={'slip-state '+(version.payload.status==='pre_tare'?'tare-pending':'')}>{slipState(version.payload.status)}</strong></div>
            <div className="slip-qr">{qr && <img src={qr} alt="Slip verification QR"/>}<code>{version.seal}</code></div></header>
          <p>{pkStamp(String(version.payload.occurred_at))} PKT</p>
          <dl><div><dt>Supplier</dt><dd>{String(version.payload.supplier)}</dd></div><div><dt>Scrap type</dt><dd>{String(version.payload.scrap_type)}</dd></div></dl>
          <dl className="slip-weights">{['gross','tare','net'].map(key=><div key={key}><dt>{labels[key]}</dt>
            <dd className={key==='net'?'slip-net':undefined}>{displayKg(version.payload[key])}{version.payload[key]!=null?' kg':''}</dd></div>)}</dl>
          <footer><div>Generated by {String(version.payload.generated_by)}</div>
            {version.payload.signed_by_id!==version.payload.generated_by_id && <div>Signed by {String(version.payload.signed_by)}</div>}
            {Boolean(version.payload.finalized_at)&&<div>Finalized by {String(version.payload.finalized_by)} · {pkStamp(String(version.payload.finalized_at))} PKT</div>}
            <div>Version {version.version} · Signed {pkStamp(version.signed_at)} PKT</div></footer>
        </div>
        <div className="verify-line"><ShieldCheck size={17}/><span>{verification}</span></div>
        <div className="detail-actions">
          <button className="button secondary" onClick={()=>window.print()} disabled={!qr}><Printer size={16}/> Print</button>
          <button className="button secondary" onClick={()=>void makePng().then(download).catch(e=>setError(errorMessage(e)))} disabled={!qr}><Download size={16}/> PNG</button>
          <button className="button secondary" onClick={()=>void share()} disabled={!qr}><Share2 size={16}/> WhatsApp</button>
        </div>
        {image && <p className="notice">{image}</p>}
      </> : doc.kind === 'slip' ? !error && <div className="slip-waiting" role="status"><span className="sr-only">Loading slip…</span></div> : <dl className="document-fields">{Object.entries(doc.data).filter(([key,value])=>key!=='items'&&key!=='photos'&&value!=null&&value!=='').map(([key,value])=>
        <div key={key}><dt>{labels[key]??key.replaceAll('_',' ')}</dt><dd>{weightFields.includes(key)?displayKg(value)+' kg':key==='rolling_wastage_pct'?displayKg(value)+'%':String(value)}</dd></div>)}</dl>}
      {Array.isArray(doc.data.items) && <div className="trace"><h3>Charged slips and loss snapshots</h3>{doc.data.items.map(item=>
        <button key={item.id} onClick={()=>onOpen(item.id)}><b>{item.number}</b><span>{displayKg(item.kg)} kg · {displayKg(item.loss_pct)}%</span><ExternalLink size={15}/></button>)}</div>}
      {[['Source records',sources],['Downstream records',children]].map(([title, entries])=>Array.isArray(entries) && entries.length>0 &&
        <div className="trace" key={String(title)}><h3>{String(title)}</h3>{(entries as Doc[]).map(entry=>
          <button key={entry.id} onClick={()=>onOpen(entry.id)}><b>{entry.number}</b><span>{kindNames[entry.kind]}</span><ExternalLink size={15}/></button>)}</div>)}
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
    {(action||canCorrect)&&<footer className="dialog-foot"><div>
      {canCorrect&&<button className="button secondary" onClick={()=>onAction('correct_slip')}>Correct final slip</button>}
      {action&&<button className="button primary" onClick={()=>onAction(action)}>{actionName[action]}</button>}
    </div></footer>}
  </section></div>;
}


