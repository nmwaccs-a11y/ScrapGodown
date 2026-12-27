import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import bootstrap from '../scripts/embedded-bootstrap.sql?raw';
import seed from '../supabase/seed.sql?raw';
import { asStaff, command, seedStaff, reconcile, fixtures, demoPassword } from '../scripts/fixtures.mjs';
import { SaveError } from './backend';
import type { Backend, Query } from './model';

const sql = import.meta.glob('../supabase/migrations/*.sql', { eager: true, query: '?raw', import: 'default' }) as Record<string, string>;
let opening: Promise<Backend> | undefined;
const tables = new Set(['staff','suppliers','scrap_types','mills','documents','lot_balances','stock_totals','production_totals','running_ledger',
  'slip_versions','document_links','parties','untared_loads','reconciliation','audit']);
export const connectDemo = () => opening ??= openDemo();

async function openDemo(): Promise<Backend> {
  const db = new PGlite('idb://scrap-mazdoori-demo-v2', { extensions: { pgcrypto } });
  const schema = await db.query("select to_regclass('public.documents') as installed");
  if (!schema.rows[0] || !(schema.rows[0] as { installed: string }).installed) {
    await db.transaction(async tx=>{
      await tx.exec(bootstrap);
      for(const key of Object.keys(sql).sort())await tx.exec(sql[key]);
      await tx.exec(seed);
      await seedStaff(tx);
      await reconcile({
        transaction:async (run:(session:typeof tx)=>Promise<unknown>)=>{
          const result=await run(tx);
          await tx.exec('reset role');
          return result;
        },
      });
    });
  }
  const updated=await db.query<{tracking:boolean;totals:boolean;reports:boolean;trace:boolean}>(`
    select exists(select 1 from information_schema.columns
      where table_schema='public' and table_name='mills' and column_name='rolling_wastage_pct') as tracking,
      to_regclass('public.production_totals') is not null as totals,
      to_regprocedure('public.operation_report(text,date,date,text,uuid,uuid)') is not null as reports,
      to_regclass('public.movement_document_order') is not null as trace`);
  for(const [present,file] of [
    [updated.rows[0].tracking,'20261208000100_tracking_ledgers.sql'],
    [updated.rows[0].totals,'20261208000200_production_totals.sql'],
    [updated.rows[0].reports,'20261227000100_operation_reports.sql'],
    [updated.rows[0].trace,'20261227000200_document_trace.sql'],
  ] as const) {
    if(present)continue;
    const migration=sql['../supabase/migrations/'+file];
    if(!migration)throw new Error('A demo database upgrade is unavailable.');
    await db.transaction(tx=>tx.exec(migration));
  }
  const key = 'mazdoori-demo-user';
  let uid = sessionStorage.getItem(key);
  const events = new EventTarget();
  const refresh = () => events.dispatchEvent(new Event('change'));
  const secured = <T,>(fn: (tx: any) => Promise<T>): Promise<T> => {
    if (!uid) return Promise.reject(new Error('Sign in first'));
    return asStaff(db, uid, fn);
  };
  const identifier = (value: string) => {
    if (!/^[a-z_][a-z_0-9]*$/.test(value)) throw new Error('Invalid field');
    return '"' + value + '"';
  };
  return {
    async user() { return uid; },
    async login(email, password) {
      const role = email.toLowerCase().split('@')[0] as keyof typeof fixtures;
      if (email.toLowerCase().split('@')[1] !== 'demo.local' || !Object.hasOwn(fixtures, role) || password !== demoPassword) {
        throw new Error('Use a demo account or connect your Supabase project.');
      }
      uid = fixtures[role].id;
      sessionStorage.setItem(key, uid);
      return uid;
    },
    async logout() { uid = null; sessionStorage.removeItem(key); },
    async list<T>(table: string, options: Query = {}) {
      if (!tables.has(table)) throw new Error('Unknown table');
      const values: unknown[] = [];
      const predicates = (options.filters ?? []).map(({ column, operator, value }) => {
        if (operator === 'in' && Array.isArray(value)) {
          return value.length ? identifier(column) + ' in (' + value.map(item => '$' + values.push(item)).join(',') + ')' : 'false';
        }
        return identifier(column) + (operator === 'gt' ? ' > $' : ' = $') + values.push(value);
      });
      let statement = 'select * from public.' + identifier(table);
      if (predicates.length) statement += ' where ' + predicates.join(' and ');
      if (options.order) statement += ' order by ' + identifier(options.order) + (options.descending ? ' desc' : ' asc');
      if (options.order && options.thenOrder) statement += ', ' + identifier(options.thenOrder) + ' asc';
      if (!options.all) statement += ' limit $' + values.push(options.limit ?? 500);
      statement += ' offset $' + values.push(options.offset ?? 0);
      return secured<T[]>(async tx => (await tx.query(statement, values)).rows);
    },
    async rpc<T>(name: string, args: Record<string, unknown>) {
      if (!uid) throw new Error('Sign in first');
      try {
        if (name === 'record_operation') {
          const response = await command(db, uid, String(args.p_operation), args.p_body, String(args.p_key));
          refresh();
          return response as T;
        }
        if (name === 'verify_slip') return secured<T>(async tx =>
          (await tx.query('select public.verify_slip($1,$2,$3) as result', [args.p_id,args.p_version,args.p_seal])).rows[0].result);
        if (name === 'operation_report') return secured<T>(async tx =>
          (await tx.query('select public.operation_report($1,$2,$3,$4,$5,$6) as result',
            [args.p_kind,args.p_from,args.p_through,args.p_account,args.p_mill,args.p_batch])).rows[0].result);
        if (name === 'ledger_report') return secured<T>(async tx =>
          (await tx.query('select public.ledger_report($1,$2,$3,$4) as result',[args.p_kind,args.p_id,args.p_from,args.p_through])).rows[0].result);
        if (name === 'search_documents') return secured<T>(async tx =>
          (await tx.query('select * from public.search_documents($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
            [args.p_kind,args.p_number,args.p_supplier,args.p_type,args.p_mill,args.p_status,args.p_from,args.p_until,args.p_offset ?? 0,args.p_posting]
              .map(value => value ?? null))).rows);
      } catch (error) {
        throw new SaveError(error instanceof Error ? error.message : String(error));
      }
      throw new Error('Unknown RPC');
    },
    async upload(path, file) {
      const contents = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = reject;
        reader.readAsDataURL(file);
      });
      await secured(async tx => {
        const existing = await tx.query("select id from storage.objects where bucket_id='custody-evidence' and name=$1", [path]);
        if (!existing.rows.length) await tx.query("insert into storage.objects(bucket_id,name,contents) values('custody-evidence',$1,$2)", [path,contents]);
      });
    },
    async evidence(path) {
      return secured(async tx => {
        const result = await tx.query("select contents from storage.objects where bucket_id='custody-evidence' and name=$1", [path]);
        if (!result.rows.length) throw new Error('Evidence is unavailable');
        return result.rows[0].contents;
      });
    },
    async invite() { throw new Error('Email invitations require a connected Supabase project.'); },
    listen(fn) { events.addEventListener('change', fn); return () => events.removeEventListener('change', fn); },
  };
}


