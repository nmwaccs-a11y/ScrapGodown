import { useEffect, useState } from 'react';
import { Camera, Check, ImagePlus, LoaderCircle, X } from 'lucide-react';
import { z } from 'zod';
import { SaveError } from './backend';
import { useFocusSurface } from './ui-focus';
import { kgTone } from './tone';
import { accountNames, displayKg, errorMessage, openingNames, pkInput, pkStamp, pkUtc, purityName, purityNames, roleNames, weight } from './model';
import type { Backend, Doc, Lot, Master, OpeningAccount, Profile, Purity, Result } from './model';

export const operationLabels: Record<string,string> = {
  unload:'New scrap slip',finalize:'Finalize tare',charge:'Charge furnace',weigh:'Weigh Danda',issue:'Dispatch Danda',
  return_sarya:'Record Sarya return',draw:'Draw Wire No. 8',send_wire:'Send wire against scrap',
  order:'New PO',sell_wire:'Send wire on a PO',correct_order:'Change PO',grade_wire:'Change purity',correct_slip:'Correct slip',
  opening:'Add opening balance',correct_opening:'Correct opening balance',
  master:'Edit master data',invite_staff:'Invite staff',first_admin:'First Admin access',
};
export type FormSpec = { operation:string; source?:Doc; master?:{ table:keyof MasterData; entry?:Master }; opening?:{ account:OpeningAccount; owner?:string } };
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

const sourceLabels:Record<string,string>={finalize:'Pre-tare slip',weigh:'Charged furnace batch',return_sarya:'Dispatched mill batch',sell_wire:'PO'};
// These records take any number of sources, chosen from a list.
const pickers:Record<string,{legend:string;empty:string;total:string}>={
  charge:{legend:'Finalized slips in the Godown',empty:'No finalized slips are available.',total:'Total net scrap'},
  issue:{legend:'Danda-ready batches',empty:'No weighed Danda is ready to dispatch.',total:'Total Danda'},
  draw:{legend:'Returned Sarya lots',empty:'No returned Sarya is available.',total:'Total Sarya used'},
};
const pickLimit=100;
const choose=(label:string)=>z.string('Choose '+label).uuid('Choose '+label);
const scope=choose('an available record');
const reasonHint='Enter a reason of at least five characters';
const reason=z.string(reasonHint).trim().min(5,reasonHint).max(1000);
const required=(label:string)=>z.string().trim().min(1,'Enter '+label);
const common={occurred_at:z.string().min(1,'Choose the date and time'),notes:z.string().max(1000)};
const slip={...common,supplier_id:choose('a supplier'),scrap_type_id:choose('a scrap type'),party_id:scope.optional(),gross:weight('the gross weight')};
const percent=(label:string)=>z.string().trim().refine(v=>!v||/^\d{1,3}(\.\d{1,3})?$/.test(v)&&Number(v)<=100,'Enter '+label+' from 0 to 100').optional().transform(v=>v||undefined);
// Checked after trimming, so a blank tare still means the slip has none yet.
const blankOr=(label:string)=>z.string().trim().refine(v=>!v||weight(label,true).safeParse(v).success,'Enter '+label+' in kg, such as 1200.5').optional().transform(v=>v||undefined);
const purity=z.enum(Object.keys(purityNames) as Purity[],'Choose the purity');
const vehicle=required('a vehicle number').max(120);
const optionalTare=blankOr('the tare weight');
const schemas:Record<string,z.ZodType>={
  unload:z.object({...slip,tare:optionalTare,confirm_pre_tare:z.boolean()}),
  finalize:z.object({source_id:choose('a pre-tare slip'),tare:weight('the tare weight',true)}),
  correct_slip:z.object({...slip,source_id:scope,reason,tare:optionalTare}),
  charge:z.object({...common,slip_ids:z.array(scope).min(1,'Select at least one finalized slip').max(pickLimit)}),
  weigh:z.object({...common,source_id:choose('a charged furnace batch'),actual_danda:weight('the weighed Danda',true)}),
  issue:z.object({...common,source_ids:z.array(scope).min(1,'Select at least one Danda-ready batch').max(pickLimit),mill_id:choose('a rolling mill'),reference:required('a vehicle number').max(120)}),
  return_sarya:z.object({...common,source_id:choose('a dispatched mill batch'),gross:weight('the gross weight',true),tare:weight('the tare weight',true),
    rolling_loss:blankOr('the rolling wastage'),reference:required('a vehicle number').max(120)}),
  draw:z.object({...common,lots:z.array(z.object({id:scope,kg:weight('the Sarya used from each lot')})).min(1,'Select at least one Sarya lot').max(pickLimit),net:weight('the Wire No. 8 produced'),purity}),
  send_wire:z.object({...common,supplier_id:z.string().transform(v=>v||undefined),party_id:scope.optional(),
    purity,kg:weight('the Wire No. 8 sent'),reference:vehicle}),
  order:z.object({...common,supplier_id:scope.optional(),party_id:scope.optional(),purity,kg:weight('the PO weight'),
    buyer_ref:z.string().trim().max(120).optional().transform(v=>v||undefined)}),
  sell_wire:z.object({...common,source_id:choose('a PO'),kg:weight('the Wire No. 8 sent'),reference:vehicle}),
  correct_order:z.object({source_id:scope,kg:weight('the PO weight'),closed:z.boolean(),reason}),
  grade_wire:z.object({source_id:scope,purity,reason}),
  opening:z.object({...common,account:z.enum(Object.keys(openingNames) as OpeningAccount[],'Choose what this opening balance is for'),
    supplier_id:choose('a supplier').optional(),party_id:choose('an other party').optional(),mill_id:choose('a mill').optional(),
    scrap_type_id:choose('a scrap type').optional(),purity:purity.optional(),kg:weight('the opening balance'),advance:z.literal(true).optional()}),
  correct_opening:z.object({...common,source_id:scope,reason,kg:weight('the opening balance',true),advance:z.literal(true).optional()}),
  master:z.object({occurred_at:z.string().optional(),opening_kg:blankOr('the opening balance'),advance:z.literal(true).optional(),source_id:scope.optional(),table:z.enum(['staff','suppliers','parties','mills','scrap_types']),
    name:required('a name').max(120),active:z.boolean(),loss_pct:percent('the melting loss'),rolling_wastage_pct:percent('the rolling wastage'),role:z.enum(['admin','unloader']).optional(),description:z.string().max(1000)}),
};
const masterNames:Record<keyof MasterData,string>={suppliers:'supplier',parties:'other party',scrap_types:'scrap type',mills:'mill',staff:'staff user'};
type OwnerField='supplier_id'|'party_id'|'mill_id'|'scrap_type_id';
const openingOwner:Partial<Record<string,OwnerField>>={supplier:'supplier_id',party:'party_id',mill_danda:'mill_id',scrap:'scrap_type_id',furnace_scrap:'scrap_type_id'};
const masterOpening:Partial<Record<keyof MasterData,OpeningAccount>>={suppliers:'supplier',parties:'party',mills:'mill_danda'};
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
  const fixing=op==='correct_opening';
  const changing=op==='correct_order';
  const grading=op==='grade_wire';
  // A new supplier, party or mill can be saved together with its opening balance.
  const newAccount=master&&!master.entry?masterOpening[master.table]:undefined;
  const originalTime=(editing||fixing)&&source?new Date(Date.parse(source.occurred_at)+5*3600_000).toISOString().slice(0,19):undefined;
  const [form,setForm]=useState<Record<string,string>>({
    occurred_at:originalTime??pkInput(),
    notes:editing||fixing?String(source?.data.notes??''):'', reference:'',
    source_id:source?.id??master?.entry?.id??'', supplier_id:source?.supplier_id??'',scrap_type_id:source?.scrap_type_id??'',party_id:source?.party_id??'',
    gross:editing?String(source?.data.gross??''):'',tare:editing?String(source?.data.tare??''):'',
    purity:grading?String(source?.data.purity??''):'',buyer:'',
    kg:changing?String(source?.data.kg):fixing?String(Math.abs(Number(source?.data.kg))):'',advance:fixing&&Number(source?.data.kg)<0?'yes':'',
    account:spec.opening?.account??'',opening_date:(originalTime??pkInput()).slice(0,10),
    ...(spec.opening?.owner?{[openingOwner[spec.opening.account]!]:spec.opening.owner}:{}),
    name:master?.entry?.name??'',loss_pct:master?.entry?.loss_pct?.toString()??'',description:master?.entry?.description??'',rolling_wastage_pct:user.role==='admin'?String(master?.entry?.rolling_wastage_pct??'0'):'',role:master?.entry?.role??'unloader',
  });
  const [active,setActive]=useState(master?.entry?.active??true);
  const [closed,setClosed]=useState(source?.status==='closed');
  const picker=pickers[op];
  const [selected,setSelected]=useState<string[]>(picker&&source?[source.id]:[]);
  const [drawn,setDrawn]=useState<Record<string,string>>({});
  const [photos,setPhotos]=useState<File[]>([]);
  const [key,setKey]=useState(()=>crypto.randomUUID());
  const [choosingSlip,setChoosingSlip]=useState(false);
  const [saving,setSaving]=useState(false);
  const dialogFocus=useFocusSurface<HTMLElement>(!closing,()=>{if(!saving)onClose();});
  const [message,setMessage]=useState('');
  const [retry,setRetry]=useState<Command|null>(null);
  const [inviting,setInviting]=useState(false);
  const current=queues[op]?.find(item=>item.doc.id===form.source_id);
  const choices=picker?queues[op]??[]:[];
  const picked=choices.filter(item=>selected.includes(item.doc.id));
  const available=(item:QueueItem)=>Number(item.total?.kg??item.doc.data.net);
  // A Sarya lot is used in full unless a smaller weight is entered.
  const using=(item:QueueItem)=>op==='draw'?drawn[item.doc.id]??available(item).toFixed(3):String(available(item));
  const grams=(kg:number)=>Math.round(kg*1000)/1000;
  const input=grams(picked.reduce((total,item)=>total+(Number(using(item))||0),0));
  const loss=op!=='charge'?0:picked.reduce((total,item)=>total+available(item)*
    Number(data.scrap_types.find(type=>type.id===item.doc.scrap_type_id)?.loss_pct??0)/100,0);
  const currentDoc=current?.doc??source;
  const relevantGross=op==='finalize'?currentDoc?.data.gross:form.gross;
  const canPreviewNet=['unload','finalize','return_sarya','correct_slip'].includes(op)&&form.tare?.trim()&&relevantGross!=null&&relevantGross!=='';
  const net=canPreviewNet?Number(relevantGross)-Number(form.tare):null;
  const expected=Number(currentDoc?.data.expected_danda);
  const actual=form.actual_danda?Number(form.actual_danda):null;
  // What a return leaves at the mill, so a batch is not left open by mistake.
  const outstanding=op==='return_sarya'?current?.total?.kg:undefined;
  const unaccounted=outstanding==null||net==null?null:grams(Number(outstanding)-net);
  const remaining=unaccounted==null?null:grams(unaccounted-(Number(form.rolling_loss)||0));
  // Wire leaves from the oldest drawings first, so only the total matters here.
  const stockOf=(grade:unknown)=>grams((queues.send_wire??[]).filter(item=>item.doc.data.purity===grade).reduce((total,item)=>total+available(item),0));
  const wireGrade=op==='send_wire'?form.purity:op==='sell_wire'?currentDoc?.data.purity:undefined;
  const wireStock=wireGrade?stockOf(wireGrade):null;
  const ungraded=op==='send_wire'?stockOf(undefined):0;
  const wireLeft=wireStock!==null&&form.kg?.trim()&&Number.isFinite(Number(form.kg))?grams(wireStock-Number(form.kg)):null;
  const orderLeft=op==='sell_wire'&&currentDoc?grams(Number(currentDoc.data.kg)-Number(currentDoc.data.sent)):null;
  const orderAfter=orderLeft!==null&&form.kg?.trim()&&Number.isFinite(Number(form.kg))?grams(orderLeft-Number(form.kg)):null;
  const preTare=editing&&source?.status==='pre_tare';
  const issuingMill=data.mills.find(mill=>mill.id===form.mill_id);
  const rollingPct=op==='issue'?issuingMill?.rolling_wastage_pct:currentDoc?.data.rolling_wastage_pct;

  const openingFor=(newAccount??(fixing?source?.data.account:op==='opening'?form.account:'')) as OpeningAccount|'';
  const ownerField=openingOwner[openingFor];
  const isAccount=openingFor==='supplier'||openingFor==='party';
  const [dated,setDated]=useState(fixing);
  const firstOwner=op==='opening'&&ownerField&&ownerField!=='scrap_type_id'?form[ownerField]:'';
  // Suggest the day of the first record, because an opening has to come before it.
  useEffect(()=>{
    if(op!=='opening'||dated||!openingFor)return;
    let live=true;
    const field=ownerField!=='scrap_type_id'?ownerField:undefined;
    const search=field&&!firstOwner?Promise.resolve([]):api.list<Doc>('documents',{filters:field?[{column:field,value:firstOwner}]:[],order:'occurred_at',limit:1});
    search.then(([doc])=>{if(live)setForm(old=>({...old,opening_date:(doc?new Date(Date.parse(doc.occurred_at)+5*3600_000).toISOString():pkInput()).slice(0,10)}));}).catch(()=>{});
    return()=>{live=false;};
  },[api,op,dated,openingFor,ownerField,firstOwner]);

  function pick(ids:string[]) {setSelected(ids);setMessage('');}
  function change(field:string,value:string) {
    setForm(old=>({...old,[field]:value}));if(field==='tare')setChoosingSlip(false);if(field==='opening_date')setDated(true);setMessage('');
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
      if(op==='send_wire'&&!form.supplier_id&&!form.party_id){setMessage('Choose who the wire goes to');return;}
      if(op==='order'&&!form.buyer){setMessage('Choose the buyer');return;}
      if(op==='opening'&&openingFor==='finished_wire'&&!form.purity){setMessage('Choose the purity');return;}
      const [buyerField,buyer]=form.buyer.split(':');
      const starting=op==='opening'||Boolean(newAccount&&form.opening_kg?.trim()&&Number(form.opening_kg)!==0);
      if(op==='opening'&&ownerField&&!form[ownerField]) {
        setMessage('Choose '+({supplier_id:'a supplier',party_id:'an other party',mill_id:'a mill',scrap_type_id:'a scrap type'})[ownerField]);return;
      }
      if((starting||fixing)&&!form.opening_date){setMessage('Choose the opening date');return;}
      const owner=(field:OwnerField)=>op!=='opening'||field===ownerField?form[field]:undefined;
      const validation=schemas[op].safeParse({...form,...(starting||fixing?{occurred_at:form.opening_date+'T00:00'}:master?{occurred_at:undefined}:{}),
        opening_kg:starting?form.opening_kg:undefined,advance:(starting||fixing)&&isAccount&&form.advance?true:undefined,
        supplier_id:owner('supplier_id'),mill_id:owner('mill_id'),scrap_type_id:owner('scrap_type_id'),tare,confirm_pre_tare:slipChoice==='pre_tare',slip_ids:selected,active,
        source_ids:picked.map(item=>item.doc.id),lots:picked.map(item=>({id:item.doc.id,kg:using(item)})),
        source_id:form.source_id||undefined,party_id:owner('party_id')||undefined,table:master?.table,closed,
        purity:op==='opening'&&openingFor!=='finished_wire'?undefined:form.purity,
        ...(op==='order'?{supplier_id:undefined,party_id:undefined,[buyerField]:buyer}:{})});
      if(!validation.success){setMessage(validation.error.issues[0]?.message??'Check the form');return;}
      if(master?.table==='staff'&&!form.source_id){setMessage('Invite an Auth user or enter their existing Auth user ID.');return;}
      if(master?.table==='scrap_types'&&!form.loss_pct.trim()){setMessage('Enter the default melting loss percentage.');return;}
      const over=op==='draw'&&picked.find(item=>Number(using(item))>available(item));
      if(over){setMessage(over.doc.number+' has only '+displayKg(available(over))+' kg of Sarya.');return;}
      const body=validation.data as Record<string,unknown>;
      if(editing&&!preTare&&!body.tare){setMessage('Enter the tare weight in kg, such as 1200.5');return;}
      if(preTare)delete body.tare;
      if(editing&&body.occurred_at===originalTime||fixing&&form.opening_date===originalTime?.slice(0,10))delete body.occurred_at;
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
    <select value={form[field]??''} onChange={e=>change(field,e.target.value)}><option value="">Select {label==='PO'?'a PO':label.toLowerCase()}</option>
      {entries.map(entry=><option key={entry.id} value={entry.id}>{entry.name}</option>)}</select></label>;
  const buyerSelect=<label className="field"><span>Buyer</span><select value={form.buyer} onChange={e=>change('buyer',e.target.value)}><option value="">Select buyer</option>
    {([['Other parties','party_id',data.parties],['Suppliers','supplier_id',data.suppliers]] as const).map(([label,field,entries])=>entries.some(item=>item.active)&&
      <optgroup key={field} label={label}>{entries.filter(item=>item.active).map(item=><option key={item.id} value={field+':'+item.id}>{item.name}</option>)}</optgroup>)}</select></label>;
  const puritySelect=(stock=false)=>select('Purity','purity',Object.entries(purityNames).map(([id,name])=>({id,name:stock?name+' · '+displayKg(stockOf(id))+' kg in stock':name})));
  const openingFields=(field:string,label:string)=><>
    {numeric(label,field)}
    {isAccount&&<label className="field"><span>Balance type</span><select value={form.advance} onChange={e=>change('advance',e.target.value)}>
      <option value="">We still owe them wire</option><option value="yes">We already sent them extra wire</option></select></label>}
    {text('Opening date','opening_date','','date')}
    <p className="field-help">{openingFor==='mill_danda'?'The Danda lying at the mill at the start of this day, not yet returned as Sarya.':
      isAccount?'The material balance at the start of this day, before any slips or wire recorded in the app.':
      'The stock at the start of this day. Leave out anything already recorded in the app.'}</p>
  </>;
  return <div className="overlay" data-closing={closing||undefined} data-swap={swapped||undefined} inert={closing} onClick={()=>!saving&&onClose()}><section ref={dialogFocus} className="dialog operation-dialog" role="dialog" aria-modal="true" aria-labelledby="form-title" aria-busy={saving} tabIndex={-1} onClick={e=>e.stopPropagation()}>
    <header className="dialog-head"><div><h2 id="form-title">
      {master?(master.entry?'Edit ':'Add ')+masterNames[master.table]:operationLabels[op]}</h2></div>
      <button type="button" onClick={onClose} disabled={saving} className="icon-button" aria-label="Close form" data-initial-focus><X size={20}/></button></header>
    <form className="dialog-form" onSubmit={event=>{event.preventDefault();void save();}} noValidate>
      <fieldset disabled={saving||!!retry} className="dialog-body form-fields">
        {source&&!picker&&<div className="form-hint"><strong>{source.number}</strong></div>}
        {sourceLabels[op]&&!source&&select(sourceLabels[op],'source_id',(queues[op]??[]).map(({doc,total})=>({id:doc.id,
          name:op==='sell_wire'?[doc.number,doc.data.supplier??doc.data.party,purityName(doc.data.purity),displayKg(Math.max(0,Number(doc.data.kg)-Number(doc.data.sent)))+' kg left'].join(' · '):
            doc.number+' · '+displayKg(total?.kg??doc.data.gross??doc.data.input_kg)+' kg'})))}
        {!picker&&current?.total&&<div className="form-hint">{accountNames[current.total.account]} <strong>{displayKg(current.total.kg)} kg</strong></div>}
        {['unload','correct_slip'].includes(op)&&<>
          {select('Supplier','supplier_id',data.suppliers.filter(item=>item.active||item.id===source?.supplier_id))}
          {select('Scrap type','scrap_type_id',data.scrap_types.filter(item=>item.active||item.id===source?.scrap_type_id))}
          {data.parties.length>0&&select('Other party (optional)','party_id',data.parties.filter(item=>item.active||item.id===source?.party_id))}
        </>}
        {picker&&<><fieldset className="form-slip-picker"><legend>{picker.legend}</legend>
          {choices.length>1&&<div className="pick-all"><span>{picked.length} of {choices.length} selected</span>
            <button type="button" className="text-button" onClick={()=>pick(picked.length?[]:choices.slice(0,pickLimit).map(item=>item.doc.id))}>{picked.length?'Clear':choices.length>pickLimit?'Select first '+pickLimit:'Select all'}</button></div>}
          {choices.map(item=>{const {doc}=item;const checked=selected.includes(doc.id);return <div key={doc.id} className="pick-row"><label className="check-row">
            <input type="checkbox" checked={checked} onChange={e=>pick(e.target.checked?[...selected,doc.id]:selected.filter(id=>id!==doc.id))}/>
            <span><strong>{doc.number}</strong><small>{op==='charge'?String(doc.data.scrap_type)+' · '+String(doc.data.supplier??'Opening balance'):
              doc.kind==='opening'?'Opening balance':
              op==='draw'?[doc.data.source_number,doc.data.reference].filter(Boolean).join(' · '):pkStamp(doc.occurred_at)}</small></span><b>{displayKg(available(item))} kg</b>
          </label>{op==='draw'&&checked&&<label className="pick-weight"><span>Sarya used<span className="sr-only"> from {doc.number}</span></span>
            <div className="weight-input"><input inputMode="decimal" value={using(item)} onChange={e=>{const {value}=e.target;setDrawn(old=>({...old,[doc.id]:value}));setMessage('');}}/><span>kg</span></div></label>}</div>;})}
          {!choices.length&&<p>{picker.empty}</p>}</fieldset>
          {!!picked.length&&<div className="form-hint">{picker.total} <strong>{displayKg(input)} kg</strong></div>}
          {op==='charge'&&!!picked.length&&<div className="form-hint">Expected Danda <strong>{displayKg(input-Math.round(loss*1000)/1000)} kg</strong></div>}
        </>}
        {op==='opening'&&<>
          <label className="field"><span>Opening balance for</span><select value={form.account} onChange={e=>change('account',e.target.value)}><option value="">Select an account or stock</option>
            <optgroup label="Accounts">{(['supplier','party','mill_danda'] as const).map(id=><option key={id} value={id}>{openingNames[id]}</option>)}</optgroup>
            <optgroup label="Godown stock">{(['scrap','furnace_scrap','godown_danda','godown_sarya','finished_wire'] as const).map(id=><option key={id} value={id}>{openingNames[id]}</option>)}</optgroup></select></label>
          {ownerField==='supplier_id'&&select('Supplier','supplier_id',data.suppliers)}
          {ownerField==='party_id'&&select('Other party','party_id',data.parties)}
          {ownerField==='mill_id'&&select('Mill','mill_id',data.mills)}
          {ownerField==='scrap_type_id'&&select('Scrap type','scrap_type_id',data.scrap_types)}
          {openingFor==='finished_wire'&&puritySelect()}
          {openingFor&&openingFields('kg',isAccount?'Balance':'Weight')}
        </>}
        {fixing&&<><div className="form-hint">{openingNames[openingFor as OpeningAccount]} <strong>{String(source?.data.supplier??source?.data.party??source?.data.mill_name??source?.data.scrap_type??'')}</strong></div>
          {openingFields('kg','Correct balance')}<p className="field-help">Enter 0 to remove this opening balance.</p></>}
        {op==='weigh'&&<>{numeric('Actual weighed Danda','actual_danda')}
          {currentDoc&&<div className="form-hint">Expected Danda <strong>{displayKg(expected)} kg</strong></div>}
          {currentDoc&&actual!==null&&Number.isFinite(actual)&&<>
            <div className="form-hint">Actual melting loss <strong data-tone={kgTone('red',Number(currentDoc.data.input_kg)-actual)}>{displayKg(Number(currentDoc.data.input_kg)-actual)} kg</strong></div>
            <div className="form-hint">Yield variance <strong data-tone={kgTone('signed',actual-expected)}>{displayKg(actual-expected)} kg</strong></div></>}
        </>}
        {op==='send_wire'&&<>
          {select('Supplier','supplier_id',data.suppliers.filter(item=>item.active))}
          {data.parties.length>0&&select('Other party','party_id',data.parties.filter(item=>item.active))}
          <p className="field-help">Choose who the wire goes to. Choose both if their scrap slips name both. This wire counts in their material balance.</p>
          {puritySelect(true)}
          {ungraded>0&&<p className="field-help">Another {displayKg(ungraded)} kg has no purity yet. Open its wire drawing to set one.</p>}
        </>}
        {op==='sell_wire'&&currentDoc&&<>
          <div className="form-hint">Buyer <strong>{String(currentDoc.data.supplier??currentDoc.data.party)}</strong></div>
          <div className="form-hint">Purity <strong>{purityName(currentDoc.data.purity)}</strong></div>
          <div className="form-hint">Left on this PO <strong>{displayKg(orderLeft)} kg</strong></div>
        </>}
        {['send_wire','sell_wire'].includes(op)&&<>
          {numeric('Wire No. 8 sent','kg')}
          {wireStock!==null&&<div className="form-hint">{purityName(wireGrade)} wire in stock <strong data-tone={kgTone('green',wireStock)}>{displayKg(wireStock)} kg</strong></div>}
          {wireLeft!==null&&<div className="form-hint">{wireLeft<0?'More than the wire in stock, by':'Left in stock after this'} <strong data-tone={wireLeft<0?'red':undefined}>{displayKg(Math.abs(wireLeft))} kg</strong></div>}
          {orderAfter!==null&&<div className="form-hint"><span>{orderAfter<0?'More than the PO, by':orderAfter===0?'This completes the PO.':'Left on the PO after this'}</span>
            {orderAfter!==0&&<strong data-tone={orderAfter<0?'red':'blue'}>{displayKg(Math.abs(orderAfter))} kg</strong>}</div>}
        </>}
        {op==='order'&&<>{buyerSelect}{puritySelect()}{numeric('Wire No. 8 ordered','kg')}{text('Buyer’s own PO number (optional)','buyer_ref')}
          <p className="field-help">For wire sold directly, not against scrap. It never enters the buyer’s material balance.</p></>}
        {changing&&<><div className="form-hint">Sent so far <strong>{displayKg(source?.data.sent)} kg</strong></div>{numeric('Wire No. 8 ordered','kg')}
          <label className="checkbox"><input type="checkbox" checked={closed} onChange={e=>{setClosed(e.target.checked);setMessage('');}}/> Close this PO, no more wire will be sent</label></>}
        {grading&&<>{puritySelect()}<p className="field-help">This changes the wire still in stock. Wire already sent keeps its purity.</p></>}
        {op==='issue'&&select('Rolling mill','mill_id',data.mills.filter(item=>item.active))}
        {['issue','return_sarya','send_wire','sell_wire'].includes(op)&&text('Vehicle number','reference','e.g. TRK-042')}
        {['unload','finalize','return_sarya','correct_slip'].includes(op)&&<div className="two-fields">
          {op!=='finalize'?numeric('Gross weight','gross'):null}{!preTare&&numeric(op==='unload'?'Tare (optional)':'Tare weight','tare')}
        </div>}
        {op==='return_sarya'&&numeric('Actual rolling wastage (optional)','rolling_loss')}
        {['issue','return_sarya'].includes(op)&&rollingPct!=null&&<div className="form-hint">Expected rolling wastage <strong>{displayKg(rollingPct)}%</strong></div>}
        {op==='finalize'&&currentDoc&&<div className="form-hint">Gross weight <strong>{displayKg(currentDoc.data.gross)} kg</strong></div>}
        {net!==null&&Number.isFinite(net)&&<div className="form-hint">Net weight <strong data-tone={kgTone('signed',net)}>{displayKg(net)} kg</strong></div>}
        {remaining!==null&&Number.isFinite(remaining)&&<div className="form-hint"><span>{remaining<0?'More than the Danda at the mill, by':remaining===0?'Nothing left at the mill. This closes the batch.':'Still at the mill after this return'}</span>
          {remaining!==0&&<strong data-tone={remaining<0?'red':'blue'}>{displayKg(Math.abs(remaining))} kg</strong>}
          {remaining>0&&<button type="button" className="text-button" onClick={()=>change('rolling_loss',String(unaccounted))}>Last return: record the rest as wastage</button>}</div>}
        {op==='draw'&&<>{puritySelect()}{numeric('Wire No. 8 produced','net')}
          {!!picked.length&&form.net&&Number.isFinite(Number(form.net))&&<div className="form-hint">Drawing loss <strong data-tone={kgTone('red',grams(input-Number(form.net)))}>{displayKg(grams(input-Number(form.net)))} kg</strong></div>}</>}
        {(editing||fixing||changing||grading)&&<label className="field"><span>Reason for {changing||grading?'change':'correction'}</span><textarea value={form.reason??''} onChange={e=>change('reason',e.target.value)} maxLength={1000}/></label>}
        {master&&<>{text('Name','name')}
          {master.table==='scrap_types'&&<>{text('Default melting loss (%)','loss_pct','0.000')}
            <label className="field"><span>Description</span><textarea value={form.description} onChange={e=>change('description',e.target.value)} maxLength={1000}/></label></>}
          {master.table==='mills'&&user.role==='admin'&&numeric('Expected rolling wastage (%)','rolling_wastage_pct','%')}
          {master.table==='staff'&&<>
            {!master.entry&&<>{text('Staff email','email','staff@example.com','email')}<button className="button secondary" type="button"
              onClick={()=>void invite()} disabled={inviting||!form.email}>{inviting?'Contacting Auth…':'Invite or find Auth user'}</button>{text('Auth user ID','source_id')}</>}
            {select('Role','role',Object.entries(roleNames).map(([id,name])=>({id,name})))}
          </>}
          {newAccount&&openingFields('opening_kg',newAccount==='mill_danda'?'Opening Danda at the mill (optional)':'Opening balance (optional)')}
          <label className="checkbox"><input type="checkbox" checked={active} onChange={e=>setActive(e.target.checked)}/> Active</label>
        </>}
        {!master&&!changing&&!grading&&op!=='finalize'&&<>
          {op!=='opening'&&!fixing&&text('Date and time (Karachi)','occurred_at','','datetime-local')}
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

