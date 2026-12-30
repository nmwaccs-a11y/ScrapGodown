import type { Account } from './model';

/** Green is done or in stock, blue is under way, red is lost or needs attention. */
export type Tone='blue'|'green'|'red';
/** How a report column is colored: one tone for the column, or by the sign of each change. */
export type ColumnTone=Tone|'signed'|undefined;

const statusTones:Record<string,Tone>={
  pre_tare:'red',melted_no_danda:'red',melting:'blue',sent_to_mill:'blue',partial_return:'blue',
  final:'green',danda_ready:'green',weighed:'green',returned:'green',finished:'green',sent:'blue',partly_sent:'blue',completed:'green',active:'green',
};
export const statusTone=(status:string):Tone|undefined=>statusTones[status];

export const accountTone:Partial<Record<Account,Tone>>={
  scrap:'green',godown_danda:'green',godown_sarya:'green',finished_wire:'green',furnace_scrap:'blue',mill_danda:'blue',
  melting_loss:'red',rolling_loss:'red',drawing_loss:'red',
};

/** Zero is never colored, so color always points at a real weight. */
export const kgTone=(tone:ColumnTone,kg:unknown):Tone|undefined=>{
  const value=Number(kg);
  if(!value)return undefined;
  return tone==='signed'?(value<0?'red':'green'):tone;
};
/** The same rule for a weight already formatted for a report. */
export const cellTone=(tone:ColumnTone,text:string)=>tone&&kgTone(tone,text.replaceAll(',',''));
