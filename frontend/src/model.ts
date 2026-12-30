import { z } from 'zod';

export type Role = 'admin' | 'unloader';
export type Kind = 'slip' | 'batch' | 'weigh' | 'issue' | 'sarya' | 'draw' | 'wire' | 'sale' | 'order' | 'opening';
export type Account = 'scrap' | 'furnace_scrap' | 'melted_scrap' | 'godown_danda' | 'mill_danda' | 'godown_sarya' |
  'finished_wire' | 'melting_loss' | 'rolling_loss' | 'drawing_loss';
export type Profile = { id: string; name: string; role: Role; active: boolean };
export type Master = { id: string; name: string; active: boolean; loss_pct?: number; rolling_wastage_pct?: number; description?: string; role?: Role };
export type Doc = {
  id: string; number: string; kind: Kind; occurred_at: string; created_at: string; actor_name: string; status: string;
  mill_id: string | null; supplier_id: string | null; scrap_type_id: string | null; party_id:string|null;
  data: Record<string, unknown>;
};
export type Version = { slip_id: string; version: number; seal: string; payload: Record<string, unknown>; signed_at: string };
export type Lot = { lot_id: string; mill_id: string | null; account: Account; kg: number | string };
export type Total = Omit<Lot, 'lot_id'>;
export type Movement = Lot & { id: number; document_id: string; running_kg: string | number; batch_kg: string | number; entry: string; created_at: string };
export type UntaredLoad = { id:string; number:string; occurred_at:string; supplier:string; gross:number };
export type Audit = { id: number; action: string; target_id: string; occurred_at: string; details: Record<string, unknown> };
export type Link = { document_id: string; source_id: string };
export type Result = { id: string; number?: string; status?: string };
export type Rule = { column: string; operator?: 'eq' | 'gt' | 'in'; value: string | number | readonly string[] };
export type Query = { filters?: Rule[]; order?: string; thenOrder?: string; descending?: boolean; limit?: number; offset?: number; all?: boolean };
export type Backend = {
  user: () => Promise<string | null>;
  login: (email: string, password: string) => Promise<string>;
  demoLogin?: (role: Role) => Promise<string>;
  logout: () => Promise<void>;
  list: <T>(table: string, query?: Query) => Promise<T[]>;
  rpc: <T>(name: string, args: Record<string, unknown>) => Promise<T>;
  upload: (path: string, file: File) => Promise<void>;
  evidence: (path: string) => Promise<string>;
  invite: (email: string) => Promise<string>;
  listen: (refresh: () => void) => () => void;
  resetPassword?: (email: string) => Promise<void>;
  setPassword?: (password: string) => Promise<void>;
};

export const roleNames: Record<Role, string> = { admin:'Admin', unloader:'Scrap Unloader' };
/** The statuses each kind of document can have, in order. */
export const kindStatuses: Record<Kind, string[]> = {
  slip:['pre_tare','final','melting','melted'],batch:['melting','danda_ready','melted_no_danda','sent_to_mill','partial_return','returned'],
  weigh:['weighed'],issue:['sent_to_mill','partial_return','returned'],sarya:['returned','used'],draw:['finished'],wire:['sent'],sale:['sent'],
  order:['open','partly_sent','completed','closed'],
  opening:['recorded','final','melting','danda_ready','sent_to_mill','partial_return','returned','melted','used','finished','removed'],
};
export const kindNames: Record<Kind, string> = {
  slip:'Scrap slip',batch:'Furnace batch',weigh:'Danda weighing',issue:'Danda dispatch',sarya:'Sarya return',draw:'Wire drawing',wire:'Wire sent against scrap',sale:'Wire sent on PO',order:'Wire PO',opening:'Opening balance',
};
export const purityNames = { fail:'Fail',pass:'Pass',special:'Special' };
export type Purity = keyof typeof purityNames;
export const purityName = (value:unknown) => purityNames[value as Purity] ?? 'No purity';
/** What an opening balance can be for. The first two are ledger balances, the rest are stock. */
export const openingNames = {
  supplier:'Supplier balance',party:'Other party balance',mill_danda:'Danda at a mill',scrap:'Scrap in the Godown',furnace_scrap:'Scrap in the furnace',
  godown_danda:'Danda ready to dispatch',godown_sarya:'Sarya available to draw',finished_wire:'Wire No. 8 in stock',
};
export type OpeningAccount = keyof typeof openingNames;
export const accountNames: Record<Account, string> = {
  scrap:'Tared scrap in Godown',furnace_scrap:'Scrap in furnace',melted_scrap:'Melted scrap to date',
  godown_danda:'Danda ready to dispatch',mill_danda:'Danda outstanding at mill',godown_sarya:'Sarya available to draw',
  finished_wire:'Wire No. 8 in stock',melting_loss:'Melting loss',rolling_loss:'Rolling loss',drawing_loss:'Drawing loss',
};
export const statusNames: Record<string,string> = {
  pre_tare:'Untared',final:'Tared in Godown',melting:'Sent to Melting',melted:'Melted',danda_ready:'Danda Ready',
  melted_no_danda:'Melted · no Danda',weighed:'Weighed',sent_to_mill:'Sent to Mill',partial_return:'Partial Sarya return',
  returned:'Returned',used:'Used',finished:'Finished',sent:'Sent',open:'Open',partly_sent:'Partly sent',completed:'Completed',closed:'Closed',recorded:'Recorded',removed:'Removed',active:'Active',inactive:'Inactive',
};
export const displayKg = (weight: unknown) => weight == null ? '—' :
  Number(weight).toLocaleString('en-GB', { minimumFractionDigits: 3, maximumFractionDigits: 3 });
const dateFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Karachi', day: '2-digit', month: 'short', year: 'numeric' });
const timeFormat = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Karachi', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
export const pkDate = (date: string | Date) => dateFormat.format(new Date(date));
export const pkTime = (date: string | Date) => timeFormat.format(new Date(date));
export const pkStamp = (date: string | Date) => [pkDate(date), pkTime(date)].join(' · ');
export const pkInput = () => new Date(Date.now() + 5 * 3600_000).toISOString().slice(0,16);
export const pkUtc = (value: string) => new Date(value + '+05:00').toISOString();
export const errorMessage = (error: unknown) => error instanceof Error ? error.message : String(error);

export const weight = (label: string, zero = false) => {
  const hint = 'Enter ' + label + ' in kg, such as 1200.5';
  return z.string(hint).trim().regex(/^\d{1,12}(\.\d{1,3})?$/, hint)
    .refine(value => zero || Number(value) > 0, 'Enter ' + label + ' above zero');
};


