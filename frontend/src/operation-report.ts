import { accountNames, displayKg, kindNames, pkStamp, statusNames } from './model.ts';
import type { Account, Kind } from './model';
import { reportNote, reportTable, reportTitles, reportTotals } from './ledger-report.ts';
import type { LedgerReport } from './ledger-report';
import { accountTone } from './tone.ts';
import type { ColumnTone, Tone } from './tone';

export const operationTitles = {
  production:'Production', slips:'Scrap register', godown:'Godown stock', untared:'Untared loads',
  movements:'Mill movements', losses:'Stage losses', reconcile:'Reconciliation',
};
export type OperationKind=keyof typeof operationTitles;
export const stockAccounts:Account[]=['scrap','furnace_scrap','melted_scrap','godown_danda','godown_sarya','finished_wire'];
export const lossAccounts:Account[]=['melting_loss','rolling_loss','drawing_loss'];
type BaseRow={id:string;at:string;number:string};
type SlipRow=BaseRow & {supplier:string;scrap_type:string;status:string;gross:number;tare:number|null;net:number|null};
type MovementRow=BaseRow & {seq:number;lot:string;lot_id:string;entry:string;account:Account;mill:string|null;kg:number;running_kg:number;batch_kg:number};
type ProductionRow=BaseRow & {source:string;kind:Kind;mill:string|null;input:number|null;output:number;loss:number|null};
type BalanceRow={account:Account;opening:number;added:number;removed:number;closing:number};
export type OperationReport={from:string|null;through:string;summary:Record<string,number>} & (
  {kind:'production';rows:ProductionRow[]} | {kind:'slips'|'untared';rows:SlipRow[]} |
  {kind:'movements'|'godown'|'losses';rows:MovementRow[]} | {kind:'reconcile';rows:BalanceRow[]}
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
    table:{...reportTable(report),widths:report.kind==='mill'?[174,163,81,87,87,87,87]:[225,270,145,126]},
  };
}

const cardTones:Record<string,Tone>={
  gross:'blue',pending:'red',tare:'red',net:'green',intake:'green',wire:'green',melting:'red',rolling:'red',drawing:'red',difference:'red',
  melted:'blue',produced:'green',dispatched:'blue',received:'green',drawn:'green',danda:'blue',sarya:'green',wastage:'red',
};
const documentCell=(row:BaseRow)=>[row.number,pkStamp(row.at)];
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
    case 'reconcile':
      return {...base,difference:s.difference,
        note:'Opening stock plus net scrap must equal closing stock, wire output and the three losses. Internal transfers appear on both sides of the table. Untared loads and cumulative melted scrap are excluded.',
        cards:cards({opening:'Opening stock',intake:'Net scrap entered',closing:'Closing stock',wire:'Wire No. 8 produced',
          melting:'Melting loss',rolling:'Rolling loss',drawing:'Drawing loss',difference:'Unexplained weight'}),
        table:{headings:['Material in process','Opening','Added','Removed','Closing'],numericStart:1,widths:[266,125,125,125,125],
          rows:report.rows.map(row=>({cells:[[accountNames[row.account]],...weights(row.opening,row.added,row.removed,row.closing)]}))}};
    case 'movements':
      return {...base,note:'Totals cover the selection. Each running mill balance includes all batches at that mill. Batch balances include movements before the selected period.',
        cards:cards({opening:'Opening Danda',danda:'Danda sent',sarya:'Sarya received',wastage:'Actual wastage',closing:'Closing Danda'}),
        table:{headings:['Document / date','Batch / mill','Movement','Change','Mill balance','Batch balance'],numericStart:3,tones:[,,,'signed'],
          widths:[147,157,153,103,103,103],rows:report.rows.map(row=>({id:row.id,lotId:row.lot_id,cells:[
            documentCell(row),[row.lot,row.mill??'—'],[row.entry],...weights(row.kg,row.running_kg,row.batch_kg),
          ]}))}};
    case 'godown':case 'losses':{
      const loss=kind==='losses';
      return {...base,note:loss?
        'Totals show actual losses during the selected dates. Running totals include prior periods and combine all mills for each stage.':
        'Totals show closing balances through the last day. Melted scrap and wire are cumulative production. Finalized weights and corrections use the unloading date.',
        cards:(loss?lossAccounts:stockAccounts).filter(key=>key in s).map(key=>({label:accountNames[key],kg:s[key],tone:accountTone[key]})),
        table:{headings:['Document / date','Lot / mill','Movement / account','Change','Running total'],numericStart:3,tones:[,,,loss?'red':'signed'],
          widths:[155,167,218,113,113],rows:report.rows.map(row=>({id:row.id,lotId:row.lot_id,cells:[
            documentCell(row),row.mill?[row.lot,row.mill]:[row.lot],[row.entry,accountNames[row.account]],...weights(row.kg,row.running_kg),
          ]}))}};
    }
  }
}
