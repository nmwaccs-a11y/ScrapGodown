import { displayKg, kindNames, pkStamp } from './model.ts';
import type { Kind } from './model';
import type { ColumnTone, Tone } from './tone';

export type ReportKind = 'mill'|'supplier'|'party';
type MillRow = {
  id:string; at:string; number:string; batch:string; kind:'issue'|'sarya'; vehicle:string;
  danda:number; sarya:number; wastage:number; balance:number; mill_balance:number; expected:number|null; wastage_pct:number|null;
};
type PartyRow = { id:string; at:string; number:string; batch:string|null; kind:Kind; kg:number; detail:string;
  scrap_type?:string; gross?:number; tare?:number; mill?:string; loss?:number };
type BaseReport = { id:string; name:string; from:string; through:string };
export type LedgerReport = BaseReport & (
  { kind:'mill'; rolling_wastage_pct:number; summary:{opening:number;danda:number;sarya:number;wastage:number;closing:number}; rows:MillRow[] } |
  { kind:'party'|'supplier'; summary:{unloaded:number;tared:number;charged:number;melted:number}; rows:PartyRow[] }
);

export const reportTitles:Record<ReportKind,string> = { mill:'Mill ledger',supplier:'Supplier ledger',party:'Party ledger' };
export const reportNote = (report:LedgerReport) => report.kind==='mill'?
  'Outstanding Danda equals dispatches less net Sarya and actual rolling wastage. Current expected wastage is '+displayKg(report.rolling_wastage_pct)+'%. Dispatch rows show the rate in effect when sent.':
  'Unloading totals use the slip date and latest measured weight. Downstream weights are for the whole linked batch, return or drawing, which can contain scrap from other parties.';

export function reportTotals(report:LedgerReport): { label:string; kg:number; tone?:Tone }[] {
  const pairs:[string,number,Tone?][] = report.kind==='mill' ? [
    ['Opening Danda',report.summary.opening],['Danda sent',report.summary.danda,'blue'],['Sarya received',report.summary.sarya,'green'],
    ['Actual wastage',report.summary.wastage,'red'],['Closing Danda',report.summary.closing],
  ] : [
    ['Gross unloaded',report.summary.unloaded,'blue'],['Net scrap',report.summary.tared,'green'],['Scrap charged',report.summary.charged],['Scrap melted',report.summary.melted],
  ];
  return pairs.map(([label,kg,tone])=>({label,kg,tone}));
}

export function reportTable(report:LedgerReport):{headings:string[];numericStart:number;tones?:ColumnTone[];rows:{id:string;cells:string[][]}[]} {
  if(report.kind==='mill'){
    return {
    headings:['Movement / date','Batch / vehicle','Danda sent','Sarya received','Actual wastage','Batch balance','Mill balance'],
    numericStart:2,tones:[,,'blue','green','red'],
    rows:report.rows.map(row=>({id:row.id,cells:[
      [row.number+' · '+(row.kind==='issue'?'Danda dispatch':'Sarya return'),pkStamp(row.at)],
      [row.batch,row.vehicle,...(row.expected!=null&&row.wastage_pct!=null?
        ['Expected wastage '+displayKg(row.expected)+' kg ('+displayKg(row.wastage_pct)+'%)']:[])].filter(Boolean),
      [row.kind==='issue'?displayKg(row.danda):'—'],[row.kind==='sarya'?displayKg(row.sarya):'—'],
      [row.kind==='sarya'?displayKg(row.wastage):'—'],[displayKg(row.balance)],[displayKg(row.mill_balance)],
    ]})),
    };
  }
  return {
    headings:['Document / date','Stage / measurement','Batch / mill','Weight (kg)'],
    numericStart:3,
    rows:report.rows.map(row=>({id:row.id,cells:[
      [row.number,pkStamp(row.at)],[row.scrap_type||kindNames[row.kind],row.detail,
        ...(row.gross!=null?['Gross '+displayKg(row.gross)+' kg'+(row.tare!=null?' · Tare '+displayKg(row.tare)+' kg':'')]:[]),
        ...(row.loss!=null?['Actual loss '+displayKg(row.loss)+' kg']:[])],
      [row.batch??'—',...(row.mill?[row.mill]:[])],[displayKg(row.kg)],
    ]})),
  };
}
