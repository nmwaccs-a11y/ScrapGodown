import { useState } from 'react';
import { Plus } from 'lucide-react';
import { getDocs, useFeed } from './data';
import { Status } from './detail';
import { operationLabels } from './forms';
import type { FormSpec, MasterData } from './forms';
import { displayKg, pkStamp, roleNames } from './model';
import type { Audit, Backend, Profile } from './model';
import { Pagination, Tabs } from './records';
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

export function Settings({data,form,user}:Props) {
  const [tab,setTab]=useState<keyof MasterData>('suppliers');
  const entries=data[tab];
  return <><Tabs items={user.role==='admin'?[['suppliers','Suppliers'],['parties','Other parties'],['scrap_types','Scrap types'],['mills','Mills'],['staff','Staff users']]:[['suppliers','Suppliers'],['parties','Other parties'],['scrap_types','Scrap types'],['mills','Mills']]} value={tab} onChange={v=>setTab(v as keyof MasterData)}/>
    <section className="panel"><div className="panel-heading"><div>
      <h2>{({suppliers:'Suppliers',parties:'Other parties',scrap_types:'Scrap types',mills:'Mills',staff:'Staff profiles'})[tab]}</h2>
      <p>{user.role==='admin'?'Manage the records and access used across the operation.':'Review master data and edit existing records where permitted.'}</p></div>
      {user.role==='admin'&&<button className="button primary" onClick={()=>form({operation:'master',master:{table:tab}})}><Plus size={17}/> Add {tab==='staff'?'staff':'record'}</button>}</div>
      <div className="table-wrap" role="region" aria-label="Master data table" tabIndex={0}><table className="records"><thead><tr><th>Name</th><th>Status</th>{tab==='staff'&&<th>Role</th>}
        {tab==='scrap_types'&&<><th>Melting wastage (%)</th><th>Description</th></>}{tab==='mills'&&<th>Rolling wastage (%)</th>}<th className="row-action"><span className="sr-only">Edit</span></th></tr></thead><tbody>
        {entries.map(entry=><tr key={entry.id}><td>{entry.name}</td><td data-label="Status"><Status status={entry.active?'active':'inactive'}/></td>
          {tab==='staff'&&<td data-label="Role">{entry.role?roleNames[entry.role]:'—'}</td>}
          {tab==='scrap_types'&&<><td data-label="Melting wastage (%)">{displayKg(entry.loss_pct)}</td><td data-label="Description">{entry.description||'—'}</td></>}{tab==='mills'&&<td data-label="Rolling wastage (%)">{displayKg(entry.rolling_wastage_pct)}</td>}<td className="row-action">{(user.role==='admin'||tab!=='scrap_types')&&<button className="text-button" onClick={()=>form({operation:'master',master:{table:tab,entry}})}>Edit</button>}</td></tr>)}
      </tbody></table>{!entries.length&&<div className="empty">No entries yet.</div>}</div></section>
  </>;
}




