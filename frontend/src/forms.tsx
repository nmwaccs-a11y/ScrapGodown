import { useEffect, useState } from 'react';
import { Camera, Check, ImagePlus, LoaderCircle, X } from 'lucide-react';
import { z } from 'zod';
import { SaveError } from './backend';
import { useFocusSurface } from './ui-focus';
import { kgTone } from './tone';
import { accountNames, displayKg, errorMessage, pkInput, pkUtc, roleNames, weight } from './model';
import type { Backend, Doc, Lot, Master, Profile, Result } from './model';

export const operationLabels: Record<string,string> = {
  unload:'New scrap slip',finalize:'Finalize tare',charge:'Charge furnace',weigh:'Weigh Danda',issue:'Dispatch Danda',
  return_sarya:'Record Sarya return',draw:'Draw Wire No. 8',correct_slip:'Correct final slip',
  master:'Edit master data',invite_staff:'Invite staff',first_admin:'First Admin access',
};
export type FormSpec = { operation:string; source?:Doc; master?:{ table:keyof MasterData; entry?:Master } };
export type Command = { p_key:string; p_operation:string; p_body:Record<string,unknown> };
export type QueueItem = { doc:Doc; total?:Lot };
export type MasterData = Record<'suppliers'|'parties'|'scrap_types'|'mills'|'staff',Master[]>;
type SlipChoice = 'pre_tare'|'final';
export const pendingKey = (id:string) => 'mazdoori-pending-' + id;

export async function submitCommand(api:Backend,id:string,command:Command) {
  localStorage.setItem(pendingKey(id),JSON.stringify(command));
  try {
    const result=await api.rpc<Result>('record_operation',command);
    localStorage.removeItem(pendingKey(id));
    return result;
  } catch (e) {
    if(e instanceof SaveError&&!e.uncertain)localStorage.removeItem(pendingKey(id));
    throw e;
  }
}

const sourceLabels:Record<string,string>={finalize:'Pre-tare slip',weigh:'Charged furnace batch',issue:'Danda-ready batch',
  return_sarya:'Dispatched mill batch',draw:'Returned Sarya lot'};
const scope=z.string().uuid('Choose an available record');
const reason=z.string().trim().min(5,'Enter a reason of at least five characters').max(1000);
const required=(label:string)=>z.string().trim().min(1,'Enter '+label);
const common={occurred_at:z.string().min(1),notes:z.string().max(1000)};
const slip={...common,supplier_id:scope,scrap_type_id:scope,party_id:scope.optional(),gross:weight()};
const optionalKg=z.union([z.literal(''),weight(true)]).optional().transform(v=>v||undefined);
const schemas:Record<string,z.ZodType>={
  unload:z.object({...slip,tare:optionalKg,confirm_pre_tare:z.boolean()}),
  finalize:z.object({source_id:scope,tare:weight(true)}),
  correct_slip:z.object({...slip,source_id:scope,reason,tare:weight(true)}),
  charge:z.object({...common,slip_ids:z.array(scope).min(1,'Select at least one finalized slip').max(100)}),
  weigh:z.object({...common,source_id:scope,actual_danda:weight(true)}),
  issue:z.object({...common,source_id:scope,mill_id:scope,reference:required('a vehicle number').max(120)}),
  return_sarya:z.object({...common,source_id:scope,gross:weight(true),tare:weight(true),
    rolling_loss:optionalKg,reference:required('a vehicle number').max(120)}),
  draw:z.object({...common,source_id:scope,input_kg:weight(),net:weight()}),
  master:z.object({source_id:scope.optional(),table:z.enum(['staff','suppliers','parties','mills','scrap_types']),
    name:required('a name').max(120),active:z.boolean(),loss_pct:optionalKg,rolling_wastage_pct:optionalKg,role:z.enum(['admin','unloader']).optional(),description:z.string().max(1000)}),
};
const takesPhotos=['unload','weigh','return_sarya','draw'];

function PhotoPreview({file,onRemove}:{file:File;onRemove:()=>void}) {
  const [url,setUrl]=useState('');
  useEffect(()=>{const objectUrl=URL.createObjectURL(file);setUrl(objectUrl);return()=>URL.revokeObjectURL(objectUrl);},[file]);
  return <div className="photo-preview">{url&&<img src={url} alt={file.name}/>}
    <button type="button" className="icon-button" aria-label={'Remove '+file.name} onClick={onRemove}><X size={15}/></button></div>;
}

export function OperationForm({api,user,spec,queues,data,onClose,onSaved,closing=false,swapped=false}:
  {closing?:boolean;swapped?:boolean;api:Backend;user:Profile;spec:FormSpec;queues:Record<string,QueueItem[]>;data:MasterData;onClose:()=>void;onSaved:(result:Result)=>void}) {
  const {operation:op,master,source}=spec;
  const editing=op==='correct_slip';
  const originalTime=editing&&source?new Date(Date.parse(source.occurred_at)+5*3600_000).toISOString().slice(0,19):undefined;
  const [form,setForm]=useState<Record<string,string>>({
    occurred_at:originalTime??pkInput(),
    notes:editing?String(source?.data.notes??''):'', reference:'',
    source_id:source?.id??master?.entry?.id??'', supplier_id:source?.supplier_id??'',scrap_type_id:source?.scrap_type_id??'',party_id:source?.party_id??'',
    gross:editing?String(source?.data.gross??''):'',tare:editing?String(source?.data.tare??''):'',
    name:master?.entry?.name??'',loss_pct:master?.entry?.loss_pct?.toString()??'',description:master?.entry?.description??'',rolling_wastage_pct:user.role==='admin'?String(master?.entry?.rolling_wastage_pct??'0'):'',role:master?.entry?.role??'unloader',
  });
  const [active,setActive]=useState(master?.entry?.active??true);
  const [selected,setSelected]=useState<string[]>([]);
  const [photos,setPhotos]=useState<File[]>([]);
  const [key,setKey]=useState(()=>crypto.randomUUID());
  const [choosingSlip,setChoosingSlip]=useState(false);
  const [saving,setSaving]=useState(false);
  const dialogFocus=useFocusSurface<HTMLElement>(!closing,()=>{if(!saving)onClose();});
  const [message,setMessage]=useState('');
  const [retry,setRetry]=useState<Command|null>(null);
  const [inviting,setInviting]=useState(false);
  const current=queues[op]?.find(item=>item.doc.id===form.source_id);
  const selectedSlips=(queues.charge??[]).filter(item=>selected.includes(item.doc.id));
  const input=selectedSlips.reduce((total,item)=>total+Number(item.doc.data.net),0);
  const loss=selectedSlips.reduce((total,item)=>total+Number(item.doc.data.net)*
    Number(data.scrap_types.find(type=>type.id===item.doc.scrap_type_id)?.loss_pct??0)/100,0);
  const currentDoc=current?.doc??source;
  const relevantGross=op==='finalize'?currentDoc?.data.gross:form.gross;
  const canPreviewNet=['unload','finalize','return_sarya','correct_slip'].includes(op)&&form.tare?.trim()&&relevantGross!=null&&relevantGross!=='';
  const net=canPreviewNet?Number(relevantGross)-Number(form.tare):null;
  const expected=Number(currentDoc?.data.expected_danda);
  const actual=form.actual_danda?Number(form.actual_danda):null;
  const issuingMill=data.mills.find(mill=>mill.id===form.mill_id);
  const rollingPct=op==='issue'?issuingMill?.rolling_wastage_pct:currentDoc?.data.rolling_wastage_pct;

  function change(field:string,value:string) {
    setForm(old=>({...old,[field]:value}));if(field==='tare')setChoosingSlip(false);setMessage('');
  }
  function addPhotos(files:File[]) {
    if(!files.length)return;
    if(photos.length+files.length>4||files.some(f=>f.size>6291456||!['image/jpeg','image/png','image/webp'].includes(f.type))) {
      setMessage('Choose up to four JPG, PNG or WebP files up to 6 MB each.');return;
    }
    setPhotos(previous=>[...previous,...files]);setKey(crypto.randomUUID());setMessage('');
  }
  async function save(slipChoice?:SlipChoice) {
    if(saving)return;
    setMessage('');
    if(!retry&&localStorage.getItem(pendingKey(user.id))) {
      setMessage('Resolve the previous save from the workspace before saving another record.');return;
    }
    let command=retry;
    if(!command) {
      const tare=op==='unload'?form.tare?.trim():form.tare;
      const validation=schemas[op].safeParse({...form,tare,confirm_pre_tare:slipChoice==='pre_tare',slip_ids:selected,active,
        source_id:form.source_id||undefined,party_id:form.party_id||undefined,table:master?.table});
      if(!validation.success){setMessage(validation.error.issues[0]?.message??'Check the form');return;}
      if(master?.table==='staff'&&!form.source_id){setMessage('Invite an Auth user or enter their existing Auth user ID.');return;}
      if(master?.table==='scrap_types'&&!form.loss_pct.trim()){setMessage('Enter the default melting loss percentage.');return;}
      const body=validation.data as Record<string,unknown>;
      if(editing&&body.occurred_at===originalTime)delete body.occurred_at;
      if(body.occurred_at) {
        const stamp=Date.parse(String(body.occurred_at)+'+05:00');
        if(!Number.isFinite(stamp)){setMessage('Enter a valid date and time.');return;}
        body.occurred_at=pkUtc(String(body.occurred_at));
      }
      if(op==='unload'&&(!tare||Number(tare)===0)) {
        if(!slipChoice){setChoosingSlip(true);return;}
        if(slipChoice==='pre_tare')delete body.tare;
        else body.tare='0';
      }
      command={p_operation:op,p_key:key,p_body:body};
    }
    setSaving(true);
    try {
      if(!retry&&photos.length) {
        const paths:string[]=[];
        for(const [index,file] of photos.entries()) {
          const extension=file.type==='image/jpeg'?'jpg':file.type.slice(6);
          const path=user.id+'/'+command.p_key+'/'+index+'.'+extension;
          await api.upload(path,file);paths.push(path);
        }
        command.p_body.photos=paths;
      }
      onSaved(await submitCommand(api,user.id,command));
    } catch(e) {
      const uncertain=Boolean(localStorage.getItem(pendingKey(user.id)));
      if(uncertain)setRetry(command);else setRetry(null);
      setMessage(uncertain?'The server did not confirm the save. Retry the same request to avoid duplicates.':errorMessage(e));
    } finally {setSaving(false);}
  }
  async function invite() {
    const parsed=z.email().safeParse(form.email?.trim());
    if(!parsed.success){setMessage('Enter a valid email address');return;}
    setInviting(true);setMessage('');
    try{change('source_id',await api.invite(parsed.data));setMessage('Auth user ready. Save the profile to grant access.');}
    catch(e){setMessage(errorMessage(e));}finally{setInviting(false);}
  }
  const text=(label:string,field:string,placeholder='',type='text')=><label className="field" key={field}><span>{label}</span>
    <input type={type} step={type==='datetime-local'?'1':undefined} value={form[field]??''} onChange={e=>change(field,e.target.value)} placeholder={placeholder}/></label>;
  const numeric=(label:string,field:string,unit='kg')=><label className="field" key={field}><span>{label}</span>
    <div className="weight-input"><input inputMode="decimal" value={form[field]??''} onChange={e=>change(field,e.target.value)} placeholder={unit==='PKR'?'0.00':'0.000'}/><span>{unit}</span></div></label>;
  const select=(label:string,field:string,entries:{id:string;name:string}[])=><label className="field" key={field}><span>{label}</span>
    <select value={form[field]??''} onChange={e=>change(field,e.target.value)}><option value="">Select {label.toLowerCase()}</option>
      {entries.map(entry=><option key={entry.id} value={entry.id}>{entry.name}</option>)}</select></label>;
  return <div className="overlay" data-closing={closing||undefined} data-swap={swapped||undefined} inert={closing} onClick={()=>!saving&&onClose()}><section ref={dialogFocus} className="dialog operation-dialog" role="dialog" aria-modal="true" aria-labelledby="form-title" aria-busy={saving} tabIndex={-1} onClick={e=>e.stopPropagation()}>
    <header className="dialog-head"><div><h2 id="form-title">
      {master?(master.entry?'Edit ':'Add ')+master.table.replace('_',' '):operationLabels[op]}</h2></div>
      <button type="button" onClick={onClose} disabled={saving} className="icon-button" aria-label="Close form" data-initial-focus><X size={20}/></button></header>
    <form className="dialog-form" onSubmit={event=>{event.preventDefault();void save();}} noValidate>
      <fieldset disabled={saving||!!retry} className="dialog-body form-fields">
        {source&&<div className="form-hint"><strong>{source.number}</strong></div>}
        {sourceLabels[op]&&!source&&select(sourceLabels[op],'source_id',(queues[op]??[]).map(({doc,total})=>({id:doc.id,
          name:doc.number+' · '+displayKg(total?.kg??doc.data.gross??doc.data.input_kg)+' kg'})))}
        {current?.total&&<div className="form-hint">{accountNames[current.total.account]} <strong>{displayKg(current.total.kg)} kg</strong></div>}
        {['unload','correct_slip'].includes(op)&&<>
          {select('Supplier','supplier_id',data.suppliers.filter(item=>item.active||item.id===source?.supplier_id))}
          {select('Scrap type','scrap_type_id',data.scrap_types.filter(item=>item.active||item.id===source?.scrap_type_id))}
          {data.parties.length>0&&select('Other party (optional)','party_id',data.parties.filter(item=>item.active||item.id===source?.party_id))}
        </>}
        {op==='charge'&&<><fieldset className="form-slip-picker"><legend>Finalized slips in the Godown</legend>
          {(queues.charge??[]).map(({doc})=><label key={doc.id} className="check-row">
            <input type="checkbox" checked={selected.includes(doc.id)} onChange={e=>setSelected(e.target.checked?[...selected,doc.id]:selected.filter(id=>id!==doc.id))}/>
            <span><strong>{doc.number}</strong><small>{String(doc.data.scrap_type)} · {String(doc.data.supplier)}</small></span><b>{displayKg(doc.data.net)} kg</b>
          </label>)}
          {!queues.charge?.length&&<p>No finalized slips are available.</p>}</fieldset>
          {!!selectedSlips.length&&<><div className="form-hint">Total net scrap <strong>{displayKg(input)} kg</strong></div>
            <div className="form-hint">Expected Danda <strong>{displayKg(input-Math.round(loss*1000)/1000)} kg</strong></div></>}
        </>}
        {op==='weigh'&&<>{numeric('Actual weighed Danda','actual_danda')}
          {currentDoc&&<div className="form-hint">Expected Danda <strong>{displayKg(expected)} kg</strong></div>}
          {currentDoc&&actual!==null&&Number.isFinite(actual)&&<>
            <div className="form-hint">Actual melting loss <strong data-tone={kgTone('red',Number(currentDoc.data.input_kg)-actual)}>{displayKg(Number(currentDoc.data.input_kg)-actual)} kg</strong></div>
            <div className="form-hint">Yield variance <strong data-tone={kgTone('signed',actual-expected)}>{displayKg(actual-expected)} kg</strong></div></>}
        </>}
        {op==='issue'&&select('Rolling mill','mill_id',data.mills.filter(item=>item.active))}
        {['issue','return_sarya'].includes(op)&&text('Vehicle number','reference','e.g. TRK-042')}
        {['unload','finalize','return_sarya','correct_slip'].includes(op)&&<div className="two-fields">
          {op!=='finalize'?numeric('Gross weight','gross'):null}{numeric(op==='unload'?'Tare (optional)':'Tare weight','tare')}
        </div>}
        {op==='return_sarya'&&numeric('Actual rolling wastage (optional)','rolling_loss')}
        {['issue','return_sarya'].includes(op)&&rollingPct!=null&&<div className="form-hint">Expected rolling wastage <strong>{displayKg(rollingPct)}%</strong></div>}
        {net!==null&&Number.isFinite(net)&&<div className="form-hint">Net weight <strong data-tone={kgTone('signed',net)}>{displayKg(net)} kg</strong></div>}
        {op==='draw'&&<><div className="two-fields">{numeric('Sarya used','input_kg')}{numeric('Wire No. 8 produced','net')}</div>
          {form.input_kg&&form.net&&<div className="form-hint">Drawing loss <strong data-tone={kgTone('red',Number(form.input_kg)-Number(form.net))}>{displayKg(Number(form.input_kg)-Number(form.net))} kg</strong></div>}</>}
        {editing&&<label className="field"><span>Reason for correction</span><textarea value={form.reason??''} onChange={e=>change('reason',e.target.value)} maxLength={1000}/></label>}
        {master&&<>{text('Name','name')}
          {master.table==='scrap_types'&&<>{text('Default melting loss (%)','loss_pct','0.000')}
            <label className="field"><span>Description</span><textarea value={form.description} onChange={e=>change('description',e.target.value)} maxLength={1000}/></label></>}
          {master.table==='mills'&&user.role==='admin'&&numeric('Expected rolling wastage (%)','rolling_wastage_pct','%')}
          {master.table==='staff'&&<>
            {!master.entry&&<>{text('Staff email','email','staff@example.com','email')}<button className="button secondary" type="button"
              onClick={()=>void invite()} disabled={inviting||!form.email}>{inviting?'Contacting Auth…':'Invite or find Auth user'}</button>{text('Auth user ID','source_id')}</>}
            {select('Role','role',Object.entries(roleNames).map(([id,name])=>({id,name})))}
          </>}
          <label className="checkbox"><input type="checkbox" checked={active} onChange={e=>setActive(e.target.checked)}/> Active</label>
        </>}
        {!master&&op!=='finalize'&&<>
          {text('Date and time (Karachi)','occurred_at','','datetime-local')}
          <label className="field"><span>Notes (optional)</span><textarea value={form.notes} onChange={e=>change('notes',e.target.value)} maxLength={1000}/></label>
        </>}
        {takesPhotos.includes(op)&&<div className="evidence-picker">
          <strong>Evidence photos (optional)</strong>
          <div className="photo-actions">
            <label className="button secondary"><Camera size={17}/> Take photo<input type="file" accept="image/*" capture="environment"
              onChange={e=>{addPhotos(Array.from(e.target.files??[]));e.target.value='';}}/></label>
            <label className="button secondary"><ImagePlus size={17}/> Choose photos<input type="file" accept="image/jpeg,image/png,image/webp" multiple
              onChange={e=>{addPhotos(Array.from(e.target.files??[]));e.target.value='';}}/></label>
          </div>
          {!!photos.length&&<div className="photo-previews">{photos.map((file,index)=><PhotoPreview key={file.name+index} file={file}
            onRemove={()=>{setPhotos(items=>items.filter((_,i)=>i!==index));setKey(crypto.randomUUID());}}/>)}</div>}
        </div>}
      </fieldset>
      <footer className="dialog-foot">
        {choosingSlip&&!retry&&<div className="notice" role="status">
          Choose a slip type. A pre-tare slip goes to Finalize Tare. A final slip uses 0.000 kg tare.
        </div>}
        {message&&<div className="notice" role="alert">{message}</div>}
        <div className="slip-save-actions"><button type="button" className="button secondary" disabled={saving} onClick={onClose}>{retry?'Close':'Cancel'}</button>
          {choosingSlip&&!retry&&!saving?<>
            <button className="button secondary" type="button" onClick={()=>void save('pre_tare')}>Save Pre-Tare Slip</button>
            <button className="button primary" type="button" onClick={()=>void save('final')}>Save Final Slip</button>
          </>:<button className="button primary save-button" disabled={saving||inviting} type="submit">{saving?<><LoaderCircle size={17} className="spin"/> Saving…</>:
            retry?'Retry same save':<><Check size={17}/> Save record</>}</button>}</div>
      </footer>
    </form>
  </section></div>;
}

