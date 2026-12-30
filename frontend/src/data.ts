import { useEffect, useState } from 'react';
import type { Account, Backend, Doc, Lot } from './model';
import type { QueueItem } from './forms';
import { errorMessage } from './model';

export const work = {
  finalize: {kind:'slip',status:'pre_tare',tone:'red',label:'Slips awaiting tare'},
  charge: {kind:'slip',account:'scrap',tone:'green',label:'Finalized scrap ready to charge'},
  weigh: {kind:'batch',account:'furnace_scrap',tone:'blue',label:'Batches awaiting Danda weighing'},
  issue: {kind:'batch',account:'godown_danda',tone:'green',label:'Danda ready to dispatch'},
  return_sarya: {kind:'batch',account:'mill_danda',tone:'blue',label:'Batches with outstanding Danda'},
  draw: {kind:'sarya',account:'godown_sarya',tone:'green',label:'Sarya lots available to draw'},
  send_wire: {kind:'draw',account:'finished_wire',tone:'green',label:'Wire drawings ready to send'},
  sell_wire: {kind:'order',status:['open','partly_sent'],tone:'blue',label:'POs with wire left to send'},
} as const;
export const visibleWork = ()=>Object.entries(work);

export async function getDocs(api: Backend, ids: string[]) {
  const unique = [...new Set(ids)];
  const records: Doc[] = [];
  for (let start=0; start<unique.length; start+=45) {
    records.push(...await api.list<Doc>('documents',{filters:[{column:'id',operator:'in',value:unique.slice(start,start+45)}]}));
  }
  return records;
}

export async function getQueues(api: Backend) {
  const plan = visibleWork();
  const accounts = plan.flatMap(([,spec])=>'account' in spec ? [spec.account] : []);
  const balances = accounts.length ? await api.list<Lot>('lot_balances',{ filters:[{column:'kg',operator:'gt',value:0},
    {column:'account',operator:'in',value:accounts}], order:'lot_id',all:true }) : [];
  const records = new Map((await getDocs(api,balances.map(lot=>lot.lot_id))).map(doc=>[doc.id,doc]));
  const entries = await Promise.all(plan.map(async ([op,spec]): Promise<[string,QueueItem[]]> => {
    const items: QueueItem[] = [];
    if ('account' in spec) {
      for (const total of balances.filter(lot=>lot.account===spec.account as Account)) {
        const doc = records.get(total.lot_id);
        if (doc?.kind===spec.kind||doc?.kind==='opening') items.push({doc,total});
      }
    } else {
      const rows = await api.list<Doc>('documents',{filters:[{column:'kind',value:spec.kind},{column:'status',operator:'in',value:[spec.status].flat()}],
        order:'created_at',descending:true,all:true});
      items.push(...rows.map(doc=>({doc})));
    }
    return [op,items];
  }));
  return Object.fromEntries(entries);
}

export function useFeed<T>(initial: T, load: () => Promise<T>, dependencies: React.DependencyList) {
  const [data,setData] = useState(initial);
  const [loading,setLoading] = useState(true);
  const [issue,setIssue] = useState('');
  useEffect(()=>{
    let live=true;
    setLoading(true);
    load().then(value=>{if(live){setData(value);setIssue('');}}).catch(e=>{if(live)setIssue(errorMessage(e));})
      .finally(()=>{if(live)setLoading(false);});
    return ()=>{live=false;};
  },dependencies);
  return {data,loading,issue};
}


