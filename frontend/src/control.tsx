import { useState } from 'react';
import { Plus } from 'lucide-react';
import { getDocs, useFeed } from './data';
import { Status } from './detail';
import { operationLabels } from './forms';
import type { FormSpec, MasterData } from './forms';
import { displayKg, pkStamp, roleNames } from './model';
import type { Audit, Backend, Doc, Profile } from './model';
import { Pagination, Records, Tabs } from './records';
export { Ledger } from './ledger-reports';

type Props={api:Backend;user:Profile;data:MasterData;revision:number;open:(id:string)=>void;form:(spec:FormSpec)=>void};
export function AuditHistory({api,revision,open}:Props) {
  const [offset,setOffset]=useState(0);
  const rows=useFeed<Audit[]>([],()=>api.list('audit',{order:'id',descending:true,limit:50,offset}),[api,revision,offset]);
  const docs=useFeed([],()=>getDocs(api,rows.data.map(row=>row.target_id)),[api,rows.data]);
  return <section className="panel"><div className="panel-heading"><div><h2>Audit events</h2><p>See who made each change, when it happened, and what they entered.</p></div></div>
    <div className="table-wrap" role="region" aria-label="Audit events table" tabIndex={0} aria-busy={rows.loading}><table className="records"><thead><tr><th>Action</th><th>Actor</th><th>Target</th><th>Timestamp</th><th>Submitted details</th></tr></thead><tbody>
      {rows.data.map(row=>{const doc=docs.data.find(d=>d.id===row.target_id);return <tr key={row.id}><td>{operationLabels[row.action]??row.action}</td>
        <td data-label="Actor">{String(row.details.actor_name??'—')}</td><td data-label="Target">{doc?<button className="link-button" onClick={()=>open(doc.id)}>{doc.number}</button>:String(row.details.name??row.target_id)}</td>
        <td data-label="Timestamp">{pkStamp(row.occurred_at)}</td><td><details><summary>View details</summary><pre>{JSON.stringify(row.details,null,2)}</pre></details></td></tr>;})}
    </tbody></table>{(!rows.data.length||rows.issue)&&<div className="empty">{rows.issue||(rows.loading?'Loading audit history…':'No audit events.')}</div>}</div>
    <Pagination count={rows.data.length} offset={offset} setOffset={setOffset}/></section>;
}

const accounts={suppliers:['supplier','supplier_id'],parties:['party','party_id'],mills:['mill_danda','mill_id']} as const;
export function Settings({api,data,form,user,revision,open}:Props) {
  const [tab,setTab]=useState<keyof MasterData|'openings'>('suppliers');
  const admin=user.role==='admin';
  const openings=useFeed<Doc[]>([],()=>api.list('documents',{filters:[{column:'kind',value:'opening'}],order:'created_at',descending:true,all:true}),[api,revision]);
  const tabs=<Tabs items={[['suppliers','Suppliers'],['parties','Other parties'],['mills','Mills'],['openings','Opening balances'],['scrap_types','Scrap types'],
    ...(admin?[['staff','Staff users'] as [string,string]]:[])]} value={tab} onChange={v=>setTab(v as typeof tab)}/>;
  if(tab==='openings')return <>{tabs}<section className="panel"><div className="panel-heading"><div><h2>Opening balances</h2>
      <p>What you already had before using the app: account balances, Danda at mills and stock in the Godown.</p></div>
      {admin&&<button className="button primary" onClick={()=>form({operation:'opening'})}><Plus size={17}/> Add opening balance</button>}</div>
    {openings.issue?<div className="empty">{openings.issue}</div>:openings.loading||openings.data.length?<Records rows={openings.data} loading={openings.loading} onOpen={open}/>:
      <div className="empty">No opening balances yet.</div>}</section></>;
  const entries=data[tab];
  const account=tab in accounts?accounts[tab as keyof typeof accounts]:undefined;
  const opened=(id:string)=>account?openings.data.filter(doc=>doc.data.account===account[0]&&doc[account[1]]===id):[];
  // A mill can have several opening lots. A supplier or party has one balance to correct.
  const editOpening=(id:string)=>{
    const [doc]=opened(id);
    if(doc&&tab!=='mills')form({operation:'correct_opening',source:doc});
    else form({operation:'opening',opening:{account:account![0],owner:id}});
  };
  return <>{tabs}
    <section className="panel"><div className="panel-heading"><div>
      <h2>{({suppliers:'Suppliers',parties:'Other parties',scrap_types:'Scrap types',mills:'Mills',staff:'Staff profiles'})[tab]}</h2>
      <p>{admin?'Manage the records and access used across the operation.':'Review master data and edit existing records where permitted.'}</p></div>
      {admin&&<button className="button primary" onClick={()=>form({operation:'master',master:{table:tab}})}><Plus size={17}/> Add {tab==='staff'?'staff':'record'}</button>}</div>
      <div className="table-wrap" role="region" aria-label="Master data table" tabIndex={0}><table className="records"><thead><tr><th>Name</th><th>Status</th>{tab==='staff'&&<th>Role</th>}
        {tab==='scrap_types'&&<><th>Melting wastage (%)</th><th>Description</th></>}{tab==='mills'&&<th>Rolling wastage (%)</th>}{account&&<th>{tab==='mills'?'Opening Danda (kg)':'Opening balance (kg)'}</th>}<th className="row-action"><span className="sr-only">Edit</span></th></tr></thead><tbody>
        {entries.map(entry=><tr key={entry.id}><td>{entry.name}</td><td data-label="Status"><Status status={entry.active?'active':'inactive'}/></td>
          {tab==='staff'&&<td data-label="Role">{entry.role?roleNames[entry.role]:'—'}</td>}
          {tab==='scrap_types'&&<><td data-label="Melting wastage (%)">{displayKg(entry.loss_pct)}</td><td data-label="Description">{entry.description||'—'}</td></>}{tab==='mills'&&<td data-label="Rolling wastage (%)">{displayKg(entry.rolling_wastage_pct)}</td>}
          {account&&<td data-label={tab==='mills'?'Opening Danda (kg)':'Opening balance (kg)'}>{opened(entry.id).some(doc=>doc.status!=='removed')?displayKg(opened(entry.id).reduce((sum,doc)=>sum+Number(doc.data.kg),0)):'—'}
            {admin&&!openings.loading&&!openings.issue&&<button className="text-button opening-link" aria-label={(opened(entry.id).length&&tab!=='mills'?'Correct':'Add')+' opening balance for '+entry.name} onClick={()=>editOpening(entry.id)}>{opened(entry.id).length&&tab!=='mills'?'Correct':'Add'}</button>}</td>}
          <td className="row-action">{(admin||tab!=='scrap_types')&&<button className="text-button" onClick={()=>form({operation:'master',master:{table:tab,entry}})}>Edit</button>}</td></tr>)}
      </tbody></table>{!entries.length&&<div className="empty">No entries yet.</div>}</div></section>
  </>;
}




