import { displayKg, pkStamp, purityName } from './model.ts';
import type { ColumnTone, Tone } from './tone';

export type ReportKind = 'supplier'|'party'|'mill';
type MillRow = {
  id:string; at:string; number:string; batches:string|null; kind:'issue'|'sarya'|'opening'; vehicle:string|null;
  danda:number; sarya:number; wastage:number; balance:number; expected:number|null; wastage_pct:number|null;
};
type PartyRow = { id:string; at:string; number:string; kind:'slip'|'wire'|'opening'; scrap_type:string|null; purity:string|null; vehicle:string|null; counterpart:string|null;
  gross:number|null; tare:number|null; received:number|null; sent:number|null; balance:number };
type BaseReport = { id:string; name:string; from:string; through:string };
export type LedgerReport = BaseReport & (
  { kind:'mill'; rolling_wastage_pct:number; summary:{opening:number;danda:number;sarya:number;wastage:number;closing:number}; rows:MillRow[] } |
  { kind:'party'|'supplier'; summary:{opening:number;received:number;sent:number;sold:number;pending:number;closing:number}; rows:PartyRow[] }
);

export const reportTitles:Record<ReportKind,string> = { supplier:'Supplier ledger',party:'Party ledger',mill:'Mill ledger' };
export const reportNote = (report:LedgerReport) => report.kind==='mill'?
  'Balance is the Danda still at the mill: opening balance and Danda sent, less Sarya received and wastage.':
  'Balance is the opening balance and net scrap received, less Wire No. 8 sent. '+(report.summary.closing<0?'A minus balance means more wire was sent than scrap received.':
    'It is the material still to be sent, before any process loss.')+
  (report.summary.pending>0?' Untared loads count once their tare is entered.':'')+
  (report.summary.sold>0?' Another '+displayKg(report.summary.sold)+' kg was sent on POs. That wire is not part of this balance.':'');

export function reportTotals(report:LedgerReport): { label:string; kg:number; tone?:Tone }[] {
  const pairs:[string,number,Tone?][] = report.kind==='mill' ? [
    ['Opening balance',report.summary.opening],['Danda sent',report.summary.danda,'blue'],['Sarya received',report.summary.sarya,'green'],
    ['Wastage',report.summary.wastage,'red'],['Closing balance',report.summary.closing],
  ] : [
    ['Opening balance',report.summary.opening],['Scrap received',report.summary.received,'green'],
    ['Wire No. 8 sent',report.summary.sent,'blue'],['Closing balance',report.summary.closing],
    ...(report.summary.pending>0?[['Awaiting tare (gross)',report.summary.pending,'red'] as [string,number,Tone]]:[]),
  ];
  return pairs.map(([label,kg,tone])=>({label,kg,tone}));
}

export function reportTable(report:LedgerReport):{headings:string[];numericStart:number;tones?:ColumnTone[];widths:number[];rows:{id:string;cells:string[][]}[]} {
  if(report.kind==='mill')return {
    headings:['Document / date','Details','Danda sent','Sarya received','Wastage','Balance'],
    numericStart:2,tones:[,,'blue','green','red'],widths:[160,234,93,93,93,93],
    rows:report.rows.map(row=>({id:row.id,cells:[
      [row.number,pkStamp(row.at)],
      [row.kind==='opening'?'Opening balance':row.kind==='issue'?'Danda sent to mill':'Sarya received',[row.batches,row.vehicle].filter(Boolean).join(' · '),
        ...(row.expected&&row.wastage_pct?['Expected wastage '+displayKg(row.expected)+' kg ('+displayKg(row.wastage_pct)+'%)']:[])].filter(Boolean),
      [row.kind==='issue'?displayKg(row.danda):'—'],[row.kind==='sarya'?displayKg(row.sarya):'—'],
      [row.kind==='sarya'?displayKg(row.wastage):'—'],[displayKg(row.balance)],
    ]})),
  };
  return {
    headings:['Document / date','Details','Scrap received','Wire No. 8 sent','Balance'],
    numericStart:2,tones:[,,'green','blue'],widths:[170,266,110,110,110],
    rows:report.rows.map(row=>({id:row.id,cells:[
      [row.number,pkStamp(row.at)],
      row.kind==='opening'?['Opening balance']:[row.kind==='wire'?'Wire No. 8 · '+purityName(row.purity):row.scrap_type||'Scrap',
        row.kind==='wire'?row.vehicle??'':row.received==null?'Untared · Gross '+displayKg(row.gross)+' kg':'Gross '+displayKg(row.gross)+' kg · Tare '+displayKg(row.tare)+' kg',
        row.counterpart?(report.kind==='supplier'?'Other party: ':'Supplier: ')+row.counterpart:''].filter(Boolean),
      [displayKg(row.received)],[displayKg(row.sent)],[displayKg(row.balance)],
    ]})),
  };
}
