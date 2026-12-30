import { accountNames, displayKg, kindNames, pkStamp, purityName, statusNames } from './model.ts';
import type { Account, Kind } from './model';
import { reportNote, reportTable, reportTitles, reportTotals } from './ledger-report.ts';
import type { LedgerReport } from './ledger-report';
import { accountTone } from './tone.ts';
import type { ColumnTone, Tone } from './tone';

export const operationTitles = {
  production:'Production', slips:'Scrap register', godown:'Godown stock', untared:'Untared loads',
  movements:'Mill movements', losses:'Stage losses', orders:'Wire POs', sent:'Wire sent', reconcile:'Reconciliation',
};
export type OperationKind=keyof typeof operationTitles;
/** These come from the wire report and can be limited to one buyer. */
export const isWireReport=(kind:string)=>kind==='orders'||kind==='sent';
export const stockAccounts:Account[]=['scrap','furnace_scrap','godown_danda','godown_sarya','finished_wire'];
export const lossAccounts:Account[]=['melting_loss','rolling_loss','drawing_loss'];
type BaseRow={id:string;at:string;number:string};
type SlipRow=BaseRow & {supplier:string;scrap_type:string;status:string;gross:number;tare:number|null;net:number|null};
type MovementRow=BaseRow & {seq:number;lot:string;lot_id:string;entry:string;account:Account;mill:string|null;kg:number;running_kg:number;batch_kg:number};
type ProductionRow=BaseRow & {source:string;kind:Kind;mill:string|null;input:number|null;output:number;loss:number|null};
type OrderRow=BaseRow & {status:string;buyer:string;buyer_ref:string|null;purity:string;ordered:number;sent:number;remaining:number};
type SentRow=BaseRow & {kind:'wire'|'sale';buyer:string;order_number:string|null;purity:string|null;vehicle:string;kg:number};
type BalanceRow={account:Account;opening:number;added:number;removed:number;closing:number};
export type OperationReport={from:string|null;through:string;summary:Record<string,number>} & (
  {kind:'production';rows:ProductionRow[]} | {kind:'slips'|'untared';rows:SlipRow[]} |
  {kind:'movements'|'godown'|'losses';rows:MovementRow[]} | {kind:'reconcile';rows:BalanceRow[]} |
  {kind:'orders';rows:OrderRow[]} | {kind:'sent';rows:SentRow[]}
);
export type ReportView={
  title:string;name:string;from:string|null;through:string;note:string;
  cards:{label:string;kg:number;tone?:Tone}[];difference?:number;
  table:{headings:string[];numericStart:number;tones?:ColumnTone[];widths:number[];rows:{id?:string;lotId?:string;cells:string[][]}[]};
};

export function accountView(report:LedgerReport):ReportView {
  return {
    title:reportTitles[report.kind],name:report.name,from:report.from,through:report.through,
    cards:reportTotals(report),note:reportNote(report),
    table:reportTable(report),
  };
}

const cardTones:Record<string,Tone>={
  sent:'blue',gross:'blue',pending:'red',tare:'red',net:'green',intake:'green',wire:'green',melting:'red',rolling:'red',drawing:'red',difference:'red',
  melted:'blue',produced:'green',dispatched:'blue',received:'green',drawn:'green',danda:'blue',total:'blue',remaining:'blue',sarya:'green',wastage:'red',
};
const documentCell=(row:BaseRow)=>[row.number,pkStamp(row.at)];
/** Splits a signed change into its In and Out columns. */
const inOut=(kg:number)=>[Number(kg)>0?kg:null,Number(kg)<0?-kg:null];
const weights=(...values:(number|null)[])=>values.map(kg=>[displayKg(kg)]);
export function operationView(report:OperationReport,selection=''):ReportView {
  const {kind,from,through,summary:s}=report;
  const title=operationTitles[kind];
  const base={title,from,through,name:selection||title};
  function cards(labels:Record<string,string>){
    return Object.entries(labels).map(([key,label])=>({label,kg:s[key],tone:cardTones[key]}));
  }
  switch(report.kind){
    case 'slips':case 'untared':{
      const pending=kind==='untared';
      return {...base,
        note:pending?'Currently awaiting tare, by unloading date. Gross weight is excluded from net stock.':
          'Slips by unloading date with current status and latest weights. Gross includes pending loads. Tare and net totals cover finalized slips only.',
        cards:cards(pending?{pending:'Pending gross'}:{gross:'Gross unloaded',pending:'Pending gross',tare:'Recorded tare',net:'Net scrap'}),
        table:{headings:['Slip / unloaded','Supplier / scrap type','Current status','Gross','Tare','Net'],numericStart:3,tones:[,,,,'red','green'],
          widths:[155,180,143,96,96,96],rows:report.rows.map(row=>({id:row.id,cells:[
            documentCell(row),[row.supplier,row.scrap_type],[statusNames[row.status]],...weights(row.gross,row.tare,row.net),
          ]}))}};
    }
    case 'production':
      return {...base,note:'Each row is a production step. For a Sarya return, input is the Danda accounted for by net Sarya plus actual rolling loss. Dispatch transfers Danda without processing.',
        cards:cards({melted:'Scrap melted',produced:'Danda produced',dispatched:'Danda sent',received:'Sarya received',drawn:'Wire No. 8 drawn'}),
        table:{headings:['Document / date','Stage','Source / mill','Input','Output / sent','Loss'],numericStart:3,tones:[,,,,,'red'],
          widths:[155,140,171,100,100,100],rows:report.rows.map(row=>({id:row.id,cells:[
            documentCell(row),[kindNames[row.kind]],row.mill?[row.source,row.mill]:[row.source],...weights(row.input,row.output,row.loss),
          ]}))}};
    case 'orders':
      return {...base,note:'POs by PO date with their current status. Sent includes wire that left up to the end date. A closed PO has nothing left to send.',
        cards:cards({ordered:'Ordered',sent:'Sent on POs',remaining:'Left to send'}),
        table:{headings:['PO / date','Buyer','Purity','Status','Ordered','Sent','Left'],numericStart:4,tones:[,,,,,'green','blue'],
          widths:[140,176,70,110,90,90,90],rows:report.rows.map(row=>({id:row.id,cells:[
            documentCell(row),row.buyer_ref?[row.buyer,'Their PO: '+row.buyer_ref]:[row.buyer],[purityName(row.purity)],
            Number(row.sent)>Number(row.ordered)?[statusNames[row.status],'Extra '+displayKg(row.sent-row.ordered)+' kg']:[statusNames[row.status]],
            ...weights(row.ordered,row.sent,row.remaining),
          ]}))}};
    case 'sent':
      return {...base,note:'All Wire No. 8 that left. Only wire sent against scrap counts in the material balance of a supplier or party.',
        cards:cards({total:'Total wire sent',scrap:'Against scrap',direct:'On POs',pass:'Pass',special:'Special',fail:'Fail'}),
        table:{headings:['Document / date','Sent to','Sent as','Purity','Vehicle','Weight'],numericStart:5,tones:[,,,,,'blue'],
          widths:[145,190,136,75,110,110],rows:report.rows.map(row=>({id:row.id,cells:[
            documentCell(row),[row.buyer],row.kind==='sale'?['On PO',row.order_number??'']:['Against scrap'],[purityName(row.purity)],[row.vehicle],[displayKg(row.kg)],
          ]}))}};
    case 'reconcile':
      return {...base,difference:s.difference,
        note:'Opening stock plus net scrap must equal closing stock, wire sent and the three losses. Stock includes Danda at mills and unsent wire. Untared loads are excluded.',
        cards:cards({opening:'Opening stock',intake:'Net scrap entered',sent:'Wire No. 8 sent',closing:'Closing stock',
          melting:'Melting loss',rolling:'Rolling loss',drawing:'Drawing loss',difference:'Unexplained weight'}),
        table:{headings:['Material','Opening','Added','Removed','Closing'],numericStart:1,widths:[266,125,125,125,125],
          rows:report.rows.map(row=>({cells:[[accountNames[row.account]],...weights(row.opening,row.added,row.removed,row.closing)]}))}};
    case 'movements':
      return {...base,note:'Totals cover the selection. Each running mill balance includes all batches at that mill. Batch balances include movements before the selected period.',
        cards:cards({opening:'Opening Danda',danda:'Danda sent',sarya:'Sarya received',wastage:'Actual wastage',closing:'Closing Danda'}),
        table:{headings:['Document / date','Batch / mill','Movement','In','Out','Mill balance','Batch balance'],numericStart:3,tones:[,,,'green','blue'],
          widths:[140,140,138,87,87,87,87],rows:report.rows.map(row=>({id:row.id,lotId:row.lot_id,cells:[
            documentCell(row),[row.lot,row.mill??'—'],[row.entry],...weights(...inOut(row.kg),row.running_kg,row.batch_kg),
          ]}))}};
    case 'godown':case 'losses':{
      const loss=kind==='losses';
      return {...base,note:loss?
        'Totals show actual losses during the selected dates. Running totals include prior periods and combine all mills for each stage.':
        'Totals show the stock left at the end of the last day. Each balance is for its own material. Finalized weights and corrections use the unloading date.',
        cards:(loss?lossAccounts:stockAccounts).filter(key=>key in s).map(key=>({label:accountNames[key],kg:s[key],tone:accountTone[key]})),
        table:{headings:['Document / date','Lot / mill','Movement / material',...(loss?['Loss','Running total']:['In','Out','Balance'])],numericStart:3,tones:loss?[,,,'red']:[,,,'green','blue'],
          widths:loss?[155,167,218,113,113]:[145,140,199,94,94,94],rows:report.rows.map(row=>({id:row.id,lotId:row.lot_id,cells:[
            documentCell(row),row.mill?[row.lot,row.mill]:[row.lot],[row.entry,accountNames[row.account]],...weights(...(loss?[row.kg]:inOut(row.kg)),row.running_kg),
          ]}))}};
    }
  }
}
