import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { openDatabase } from './support/database.mjs';
import { asStaff, clean, command, fixtures, mill, supplier } from '../scripts/fixtures.mjs';

let db;
before(async()=>{db=await openDatabase();});
after(async()=>{await db?.close();});

const rows=async(text,args=[])=>(await db.query(text,args)).rows;
const readAs=(role,text,args=[])=>asStaff(db,role,async tx=>(await tx.query(text,args)).rows);
const claims=(value,role,text,args=[])=>db.transaction(async tx=>{
  await tx.exec('set local role '+role);
  await tx.query("select set_config('request.jwt.claims',$1,true)",[value?JSON.stringify(value):'']);
  return (await tx.query(text,args)).rows;
});
const slip={supplier_id:supplier,scrap_type_id:clean,gross:'10',tare:'1'};
const unload=(extra={},role='unloader')=>command(db,role,'unload',{...slip,...extra});
const invite=(email,role='admin')=>readAs(role,'select public.begin_staff_invite($1) id',[email]);
const register=(email,extra='')=>db.query(
  `insert into auth.users(id,email${extra&&',email_confirmed_at'}) values(gen_random_uuid(),$1${extra&&',now()'}) returning id`,[email]);

test('API roles hold no privilege beyond staff reads and the published functions',async()=>{
  assert.deepEqual(await rows(`select table_schema,table_name,grantee,privilege_type from information_schema.role_table_grants
    where table_schema in ('public','custody_private') and grantee in ('anon','service_role','PUBLIC')`),[]);
  const staff=await rows(`select distinct table_schema,privilege_type from information_schema.role_table_grants
    where table_schema in ('public','custody_private','custody_api') and grantee='authenticated'`);
  assert.deepEqual(staff,[{table_schema:'public',privilege_type:'SELECT'}]);
  assert.deepEqual(await rows(`select n.nspname,p.proname,r.rolname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    cross join pg_roles r where n.nspname in ('public','custody_api','custody_private') and r.rolname in ('anon','service_role')
    and has_function_privilege(r.oid,p.oid,'execute')`),[]);
  assert.deepEqual((await rows(`select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and has_function_privilege('authenticated',p.oid,'execute') order by 1`)).map(r=>r.proname),
    ['begin_staff_invite','ledger_report','my_role','operation_report','record_operation','search_documents','verify_slip','wire_report']);
  assert.deepEqual(await rows(`select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace,
    unnest(array['anon','authenticated','service_role']) r
    where n.nspname in ('public','custody_private') and c.relkind='S' and has_sequence_privilege(r,c.oid,'usage,update')`),[]);
});

test('RLS covers every table, views use caller rights, and exposed functions never run as owner',async()=>{
  assert.deepEqual(await rows(`select n.nspname,c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname in ('public','custody_private') and c.relkind='r' and not c.relrowsecurity`),[]);
  assert.deepEqual(await rows(`select c.relname from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='public' and c.relkind='v' and not coalesce('security_invoker=true'=any(c.reloptions),false)`),[]);
  assert.deepEqual(await rows(`select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='public' and p.prosecdef`),[]);
  assert.deepEqual(await rows(`select p.proname from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname in ('public','custody_api','custody_private')
    and not exists(select 1 from unnest(p.proconfig) c where c like 'search_path=%')`),[]);
});

test('objects added later start closed to API roles',async()=>{
  await db.exec('create table public.later(id int); create function public.later_fn() returns int language sql as $$select 1$$');
  const [grants]=await rows(`select has_table_privilege('anon','public.later','select') a,has_table_privilege('authenticated','public.later','insert') b,
    has_table_privilege('service_role','public.later','select') c,has_function_privilege('anon','public.later_fn()','execute') d,
    has_function_privilege('authenticated','public.later_fn()','execute') e`);
  await db.exec('drop table public.later; drop function public.later_fn()');
  assert.deepEqual(Object.values(grants),[false,false,false,false,false]);
});

test('anonymous, unknown, signed-out and expired callers see nothing and cannot write',async()=>{
  await unload();
  const id=fixtures.unloader.id;
  await assert.rejects(claims(null,'anon','select * from public.documents'),/permission denied/);
  await assert.rejects(claims(null,'anon','select public.my_role()'),/permission denied/);
  const stranger=crypto.randomUUID(),signedOut={sub:id,session_id:crypto.randomUUID()},borrowed={sub:id,session_id:fixtures.admin.id};
  for(const jwt of [null,{sub:stranger,session_id:stranger},{sub:id},signedOut,borrowed]){
    for(const table of ['documents','movements','audit','suppliers','mills','parties','scrap_types','slip_versions','document_links','stock_totals','reconciliation'])
      assert.deepEqual(await claims(jwt,'authenticated','select * from public.'+table),[],table);
    await assert.rejects(claims(jwt,'authenticated','select public.record_operation($1,$2,$3)',[crypto.randomUUID(),'unload',JSON.stringify(slip)]),/Staff access required/);
    await assert.rejects(claims(jwt,'authenticated','select public.verify_slip($1,1,$2)',[stranger,'x']),/denied/);
    await assert.rejects(claims(jwt,'authenticated',"select public.begin_staff_invite('a@b.co')"),/Admin access/);
  }
  await db.query("update auth.sessions set not_after=now()-interval '1 second' where id=$1",[id]);
  assert.deepEqual(await readAs('unloader','select * from public.documents'),[]);
  await db.query('update auth.sessions set not_after=null where id=$1',[id]);
  assert.ok((await readAs('unloader','select * from public.documents')).length);
});

test('claims a user can edit never grant a role',async()=>{
  const id=fixtures.unloader.id;
  const [row]=await claims({sub:id,session_id:id,role:'authenticated',user_metadata:{role:'admin'},app_metadata:{role:'admin'}},
    'authenticated','select public.my_role() role');
  assert.equal(row.role,'unloader');
});

test('deactivation ends access at once',async()=>{
  const id=fixtures.unloader2.id;
  await command(db,'admin','master',{table:'staff',source_id:id,name:'Bilal Ahmed',role:'unloader',active:false});
  assert.deepEqual(await readAs('unloader2','select * from public.documents'),[]);
  await assert.rejects(unload({},'unloader2'),/Staff access required/);
  await command(db,'admin','master',{table:'staff',source_id:id,name:'Bilal Ahmed',role:'unloader',active:true});
});

test('unloaders cannot read staff changes through the audit history',async()=>{
  assert.ok((await readAs('admin',"select 1 from public.audit where details->>'table'='staff'")).length);
  assert.equal((await readAs('unloader',"select 1 from public.audit where details->>'table'='staff'")).length,0);
  assert.ok((await readAs('unloader','select 1 from public.audit')).length);
  assert.deepEqual((await readAs('unloader','select id from public.staff')).map(r=>r.id),[fixtures.unloader.id]);
});

test('staff cannot write tables or reach internal functions directly',async()=>{
  for(const statement of ["insert into public.suppliers(name) values('x')","update public.staff set role='admin'",
    'delete from public.audit','truncate public.movements','select * from custody_private.commands','select * from custody_private.staff_invites',
    "select custody_private.apply_operation(gen_random_uuid(),'unload','{}')","select custody_private.grant_first_admin('a','b')",
    'select * from auth.sessions'])
    await assert.rejects(readAs('admin',statement),/permission denied/,statement);
});

test('posted history is permanent even for the database owner',async()=>{
  const {id}=await unload();
  for(const statement of ['update public.audit set action=action','delete from public.audit','update public.movements set kg=kg+1',
    'delete from public.movements','truncate public.movements','update public.slip_versions set seal=seal','delete from public.document_links',
    'update custody_private.commands set operation=operation','update custody_private.signing_keys set secret=secret',
    'truncate public.audit','delete from public.documents',"update public.documents set number='X-'||number","update public.documents set actor_name='Someone'"]) {
    if(statement.includes('document_links')){
      const batch=await command(db,'admin','charge',{slip_ids:[id]});assert.ok(batch.id);
    }
    await assert.rejects(db.query(statement),/permanent|identity|cannot truncate/,statement);
  }
});

test('commands reject oversized, unexpected, nested and future input',async()=>{
  await assert.rejects(unload({notes:'x'.repeat(40000)}),/too large/);
  await assert.rejects(unload({actor_name:'Someone else'}),/unexpected field/);
  await assert.rejects(unload({notes:{html:'x'}}),/invalid value/);
  await assert.rejects(unload({occurred_at:new Date(Date.now()+7200_000).toISOString()}),/future/);
  await assert.rejects(unload({occurred_at:'infinity'}),/future/);
  await assert.rejects(unload({occurred_at:'1999-12-31T00:00:00Z'}),/before 2000/);
  for(const gross of ['NaN','-5','1e9','Infinity','5; drop table staff',' '])await assert.rejects(unload({gross}),/decimal places/);
  await assert.rejects(unload({supplier_id:"' or 1=1 --"}),/uuid/);
  await assert.rejects(readAs('unloader','select public.record_operation(gen_random_uuid(),$1,$2)',['unload','[]']),/Invalid command/);
  await assert.rejects(command(db,'admin','master',{table:'suppliers',name:'Demo Copper Traders',active:true}),/already in use/);
  await unload({occurred_at:new Date(Date.now()+1800_000).toISOString()});
});

test('one person cannot replay or read back another person’s command',async()=>{
  const key=crypto.randomUUID();
  const first=await command(db,'unloader','unload',slip,key);
  assert.deepEqual(await command(db,'unloader','unload',slip,key),first);
  await assert.rejects(command(db,'admin','unload',slip,key),/already in use/);
  await assert.rejects(command(db,'unloader','unload',{...slip,gross:'11'},key),/already in use/);
});

test('concurrent draws cannot overspend a lot',async()=>{
  const s=await unload({gross:'100',tare:'0'});
  const batch=await command(db,'admin','charge',{slip_ids:[s.id]});
  await command(db,'admin','weigh',{source_id:batch.id,actual_danda:'100'});
  await command(db,'admin','issue',{source_id:batch.id,mill_id:mill,reference:'T1'});
  const lot=await command(db,'admin','return_sarya',{source_id:batch.id,gross:'100',tare:'0',reference:'T1'});
  const results=await Promise.allSettled(Array.from({length:8},()=>command(db,'unloader','draw',{source_id:lot.id,input_kg:'30',net:'30',purity:'pass'})));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,3);
  const [{kg}]=await rows("select sum(kg) kg from public.movements where account='godown_sarya' and lot_id=$1",[lot.id]);
  assert.equal(Number(kg),10);
});

test('evidence is limited to the caller’s own folder, valid names and a daily cap',async()=>{
  const put=(role,name)=>readAs(role,"insert into storage.objects(bucket_id,name) values('custody-evidence',$1)",[name]);
  const mine=fixtures.unloader.id+'/'+crypto.randomUUID();
  await put('unloader',mine+'/0.jpg');
  for(const name of [mine+'/0.svg',mine+'/4.jpg',mine+'/../0.png',mine+'/0.jpg/x.png',fixtures.admin.id+'/'+crypto.randomUUID()+'/0.jpg'])
    await assert.rejects(put('unloader',name),/row-level security/,name);
  await assert.rejects(readAs('unloader',"insert into storage.objects(bucket_id,name) values('other',$1)",[mine+'/1.jpg']),/violates/);
  assert.equal((await readAs('unloader2','select name from storage.objects')).length,0);
  await assert.rejects(unload({photos:[mine+'/0.jpg']}),/unavailable/);
  await db.query(`insert into storage.objects(bucket_id,name) select 'custody-evidence',$1||'/'||gen_random_uuid()||'/0.jpg' from generate_series(1,499)`,[fixtures.unloader.id]);
  await assert.rejects(put('unloader',mine+'/1.jpg'),/row-level security/);
});

test('accounts need a live invitation, which works once',async()=>{
  await assert.rejects(register('stranger@example.com'),/invitation only/);
  await assert.rejects(register(null),/invitation only/);
  await assert.rejects(invite('new@example.com','unloader'),/Admin access/);
  await assert.rejects(invite('not-an-email'),/valid email/);
  assert.equal((await invite(' New@Example.com '))[0].id,null);
  const {rows:[account]}=await register('new@example.com');
  await assert.rejects(register('new@example.com'),/invitation only/);
  await assert.rejects(invite('new@example.com'),/unverified account/);
  await db.query('update auth.users set invited_at=now() where id=$1',[account.id]);
  assert.equal((await invite('new@example.com'))[0].id,account.id);
  assert.equal((await claims({sub:account.id,session_id:account.id},'authenticated','select public.my_role() role'))[0].role,null);
  await invite('late@example.com');
  await db.query("update custody_private.staff_invites set expires_at=now() where email='late@example.com'");
  await assert.rejects(register('late@example.com'),/invitation only/);
  assert.equal((await readAs('admin',"select 1 from public.audit where action='invite_staff'")).length,2);
  for(let i=0;i<18;i++)await invite(`bulk${i}@example.com`);
  await assert.rejects(invite('bulk-last@example.com'),/Too many invitations/);
});

test('the first Admin can be granted once, from the SQL editor only',async()=>{
  await assert.rejects(db.query("select custody_private.allow_first_admin('owner@example.com')"),/already exists/);
  const undo=new Error('undo');
  await assert.rejects(db.transaction(async tx=>{
    await tx.query("update public.staff set active=false where role='admin'");
    await tx.query("select custody_private.allow_first_admin('Owner@Example.com')");
    await tx.query("insert into auth.users(id,email,email_confirmed_at) values(gen_random_uuid(),'owner@example.com',now())");
    const result=await tx.query("select custody_private.grant_first_admin('owner@example.com','Owner') id");
    assert.ok(result.rows[0].id);
    throw undo;
  }),error=>error===undo);
});
