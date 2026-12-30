import { ChevronLeft, ChevronRight, ClipboardCheck, ClipboardList, Scale, FileText, Flame, Truck, Factory, Boxes, Gauge } from 'lucide-react';
import { Status, primaryKg } from './detail';
import { displayKg, kindNames, openingNames, pkStamp, pkTime, purityName } from './model';
import type { Doc, OpeningAccount } from './model';
import { useWell } from './ui-presence';

const icons = { slip:FileText, batch:Flame, weigh:Gauge, issue:Truck, sarya:Boxes, draw:Factory, wire:Truck, sale:Truck, order:ClipboardCheck, opening:Scale };
const list = (...parts:unknown[]) => parts.filter(Boolean).join(' · ');
const poLeft = ({kind,data,status}:Doc) => kind==='order'&&status!=='closed' ? Number(data.kg)-Number(data.sent) : 0;
const about = ({kind,data}:Doc) => {
  const purity=data.purity&&purityName(data.purity);
  if(kind==='opening')return list(openingNames[data.account as OpeningAccount],data.supplier??data.party??data.mill_name??data.scrap_type,purity);
  if(kind==='draw')return list(purity,data.source_number);
  if(kind==='order')return list(data.supplier??data.party,purity);
  if(kind==='wire'||kind==='sale')return list(data.supplier,data.party,purity,kind==='sale'&&data.source_number);
  return String(data.supplier??data.source_number??'');
};

export function Records({rows,loading,onOpen,compact=false}: {
  rows:Doc[];loading:boolean;onOpen:(id:string)=>void;compact?:boolean;
}) {
  return <div className={'table-wrap document-table '+(compact?'compact':'')} tabIndex={0} role="region" aria-label={compact?'Recent activity documents':'Document register'} aria-busy={loading}><table className="records"><thead><tr><th scope="col">Document</th><th scope="col">Stage</th><th scope="col" className="numeric-cell">Weight (kg)</th>
    <th scope="col">Physical status</th><th scope="col">Recorded</th></tr></thead>
    <tbody>{rows.map(doc=>{
      const Icon=icons[doc.kind];
      return <tr key={doc.id} className="record-row"><td><button className="doc-button" aria-label={'Open '+doc.number} onClick={()=>onOpen(doc.id)}><span className={'doc-icon kind-'+doc.kind}><Icon size={16} aria-hidden="true"/></span>
        <span><strong>{doc.number}</strong>{!compact&&<small>{doc.actor_name}</small>}</span><ChevronRight className="doc-open-chevron" size={14} aria-hidden="true"/></button></td>
        <td data-label="Stage">{kindNames[doc.kind]}{!compact&&about(doc)?<small>{about(doc)}</small>:null}</td>
        <td data-label="Weight (kg)" className="number numeric-cell">{displayKg(primaryKg(doc))}{!compact&&poLeft(doc)>0&&<small>{displayKg(poLeft(doc))} left</small>}</td><td data-label="Physical status"><Status status={doc.status}/></td>
        <td data-label="Recorded">{compact?pkTime(doc.occurred_at):pkStamp(doc.occurred_at)}</td></tr>;
    })}</tbody></table>
    {!rows.length&&<div className="empty" role="status"><ClipboardList size={25} aria-hidden="true"/><strong>{loading?'Loading documents…':'No matching documents'}</strong>{!loading&&<p>Try clearing the search or filters.</p>}</div>}
  </div>;
}
export function Pagination({offset,count,setOffset,hasNext=count===50}:{offset:number;count:number;setOffset:(value:number)=>void;hasNext?:boolean}) {
  return <div className="pagination"><span>{count?(offset+1)+'–'+(offset+count):'0'} records on this page</span>
    <button className="icon-button" aria-label="Previous page" disabled={offset===0} onClick={()=>setOffset(offset-50)}><ChevronLeft size={18}/></button>
    <button className="icon-button" aria-label="Next page" disabled={!hasNext} onClick={()=>setOffset(offset+50)}><ChevronRight size={18}/></button></div>;
}
export function Tabs({items,value,onChange}:{items:[string,string][];value:string;onChange:(v:string)=>void}) {
  const {track,well}=useWell<HTMLDivElement>(value);
  return <div className="tabs" role="group" aria-label="Choose a view" ref={track}><span className="well" ref={well} aria-hidden="true"/>
    {items.map(([key,name])=><button type="button" key={key} data-well={key} data-label={name} className={key===value?'selected':''} aria-pressed={key===value} onClick={()=>onChange(key)}>{name}</button>)}</div>;
}

