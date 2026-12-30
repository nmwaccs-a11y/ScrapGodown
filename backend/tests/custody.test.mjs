import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { openDatabase } from './support/database.mjs';
import { asStaff, clean, command, fixtures, mill, mixed, seedStaff, supplier } from '../scripts/fixtures.mjs';

let db;
const chain={};
const execute=(text,args=[])=>db.query(text,args);
const operate=(role,op,body,key)=>command(db,role,op,body,key);
const readAs=(role,text,args=[])=>asStaff(db,role,async tx=>(await tx.query(text,args)).rows);
const load=async id=>(await execute('select * from public.documents where id=$1',[id])).rows[0];
const weight=async (account,lot)=>Number((await execute(
  'select coalesce(sum(kg),0) kg from public.lot_balances where account=$1 and ($2::uuid is null or lot_id=$2)',[account,lot??null]
)).rows[0].kg);
const unload=(extra={},role='unloader')=>operate(role,'unload',{supplier_id:supplier,scrap_type_id:clean,gross:'1',tare:'0',...extra});
const edit=(source_id,tare)=>({source_id,supplier_id:supplier,scrap_type_id:clean,gross:'12',tare,reason:'Rechecked scale entry'});

before(async()=>{db=await openDatabase();});
after(async()=>{await db?.close();});

test('pre-tare and zero tare get sequential slips, and another unloader can sign finalization',async()=>{
  await assert.rejects(unload({tare:undefined}),/Confirm saving/);
  await assert.rejects(unload({tare:'1'}),/less than gross/);
  chain.first=await unload({gross:'50'});
  chain.second=await unload({gross:'55',tare:undefined,scrap_type_id:mixed,confirm_pre_tare:true});
  assert.match(chain.first.number,/^SCR-\d{4}-0001$/);
  assert.match(chain.second.number,/^SCR-\d{4}-0002$/);
  assert.equal((await load(chain.first.id)).data.tare,0);
  assert.equal((await load(chain.second.id)).data.net,null);
  assert.equal(await weight('scrap'),50);
  assert.equal((await readAs('admin','select gross from public.untared_loads')).length,1);
  const final=await operate('unloader2','finalize',{source_id:chain.second.id,tare:'5'});
  assert.equal(final.number,chain.second.number);
  assert.equal((await readAs('admin','select * from public.untared_loads')).length,0);
  const versions=await readAs('unloader','select * from public.slip_versions where slip_id=$1 order by version',[chain.second.id]);
  assert.deepEqual(versions.map(v=>v.payload.status),['pre_tare','final']);
  assert.equal(versions[1].payload.generated_by_id,fixtures.unloader.id);
  assert.equal(versions[1].payload.finalized_by_id,fixtures.unloader2.id);
  assert.ok(versions[1].payload.finalized_at);
  assert.equal(await weight('scrap'),100);
  for(const [version,status] of [[versions[0],'superseded'],[versions[1],'verified']]){
    const [row]=await readAs('unloader','select public.verify_slip($1,$2,$3) result',[version.slip_id,version.version,version.seal]);
    assert.equal(row.result,status);
  }
  const [invalid]=await readAs('unloader','select public.verify_slip($1,2,$2) result',[chain.second.id,'BAD-SEAL']);
  assert.equal(invalid.result,'invalid');
});

test('furnace charge and weighing are separate; a racing duplicate charge is rejected',async()=>{
  const body={slip_ids:[chain.first.id,chain.second.id]};
  const keys=[crypto.randomUUID(),crypto.randomUUID()];
  const race=await Promise.allSettled(keys.map(key=>operate('admin','charge',body,key)));
  const success=race.findIndex(result=>result.status==='fulfilled');
  assert.equal(race.filter(result=>result.status==='fulfilled').length,1);
  assert.match(race.find(result=>result.status==='rejected').reason.message,/already charged/);
  chain.batch=race[success].value;
  assert.deepEqual(await operate('admin','charge',body,keys[success]),chain.batch);
  assert.match(chain.batch.number,/^MLT-\d{4}-0001$/);
  assert.equal((await load(chain.first.id)).status,'melting');
  assert.equal(await weight('furnace_scrap'),100);
  assert.equal(await weight('godown_danda'),0);
  assert.equal(await weight('mill_danda'),0);
  const batch=await load(chain.batch.id);
  assert.deepEqual(batch.data.items.map(item=>item.loss_pct),[3,7]);
  assert.equal(batch.data.expected_loss,5);
  assert.equal(batch.data.expected_danda,95);
  await assert.rejects(operate('admin','issue',{source_id:batch.id,mill_id:mill,reference:'TRK-01'}),/Danda-ready/);
  await operate('admin','master',{source_id:mixed,table:'scrap_types',name:'Mixed copper scrap',loss_pct:'12',active:true,description:'Updated trial rate'});
  await operate('admin','weigh',{source_id:batch.id,actual_danda:'95'});
  assert.equal((await load(chain.first.id)).status,'melted');
  assert.equal((await load(chain.batch.id)).status,'danda_ready');
  assert.equal((await load(chain.batch.id)).data.yield_variance,0);
  assert.equal(await weight('furnace_scrap'),0);
  assert.equal(await weight('melted_scrap'),100);
  assert.equal(await weight('godown_danda'),95);
  assert.equal(await weight('melting_loss'),5);
});

test('Admin handles direct returns and partial drawings, ending with 90 kg finished wire',async()=>{
  await operate('admin','master',{table:'mills',source_id:mill,name:'Demo Rolling Mill',active:true,rolling_wastage_pct:'4'});
  await operate('unloader','issue',{source_id:chain.batch.id,mill_id:mill,reference:'TRK-001'});
  await operate('admin','master',{table:'mills',source_id:mill,name:'Demo Rolling Mill',active:true,rolling_wastage_pct:'7'});
  assert.equal((await load(chain.batch.id)).status,'sent_to_mill');
  assert.equal(await weight('godown_danda'),0);
  assert.equal(await weight('mill_danda'),95);
  const ret=(gross,tare,rolling_loss)=>operate('unloader','return_sarya',{source_id:chain.batch.id,gross,tare,rolling_loss,reference:'TRK-002'});
  const first=await ret('64','2','1');
  assert.equal(await weight('mill_danda',chain.batch.id),32);
  assert.equal((await load(chain.batch.id)).status,'partial_return');
  await assert.rejects(ret('32','0','1'),/exceed outstanding Danda/);
  const second=await ret('32','2','2');
  assert.equal((await load(chain.batch.id)).status,'returned');
  const ledger=(await readAs('admin',"select entry,kg,batch_kg from public.running_ledger where account='mill_danda' order by id"));
  assert.deepEqual(ledger.map(row=>row.entry),['Danda dispatched','Net Sarya returned','Rolling loss accounted','Net Sarya returned','Rolling loss accounted']);
  assert.deepEqual(ledger.map(row=>Number(row.batch_kg)),[95,33,32,2,0]);
  assert.equal(await weight('godown_sarya'),92);
  const draw=(source_id,input_kg,net)=>operate('unloader','draw',{source_id,input_kg,net,purity:'pass'});
  await assert.rejects(draw(first.id,'1','0'),/greater than zero/);
  await assert.rejects(draw(first.id,'1','2'),/cannot exceed/);
  await draw(first.id,'42','40');
  await assert.rejects(draw(first.id,'21','21'),/Insufficient returned Sarya/);
  await draw(first.id,'20','20');
  await draw(second.id,'30','30');
  assert.deepEqual(await Promise.all(['scrap','godown_danda','mill_danda','godown_sarya','finished_wire','melting_loss','rolling_loss','drawing_loss'].map(a=>weight(a))),
    [0,0,0,0,90,5,3,2]);
  const [summary]=await readAs('unloader','select intake_kg,work_in_progress_kg,finished_kg,difference_kg from public.reconciliation');
  assert.deepEqual(Object.values(summary).map(Number),[100,0,90,0]);
  const [production]=await readAs('unloader','select * from public.production_totals');
  assert.deepEqual(Object.values(production).map(Number),[100,95,95,92,90]);
  assert.equal((await readAs('admin',"select count(*)::int count from public.documents where kind='draw' and status='finished'"))[0].count,3);
});

test('both roles can read date-range mill and party ledgers while payments are unavailable',async()=>{
  const issue=(await execute("select * from public.documents where kind='issue' and mill_id=$1",[mill])).rows[0];
  const day=new Date(new Date(issue.occurred_at).getTime()+5*3600_000).toISOString().slice(0,10);
  const next=new Date(Date.parse(day)+86400_000).toISOString().slice(0,10);
  const ledger=async (role,kind,id,from=day,through=day)=>(await readAs(role,
    'select public.ledger_report($1,$2,$3,$4) as report',[kind,id,from,through]))[0].report;
  const millReport=await ledger('unloader','mill',mill);
  assert.deepEqual(millReport,await ledger('admin','mill',mill));
  assert.deepEqual(millReport.summary,{opening:0,danda:95,sarya:92,wastage:3,closing:0});
  assert.equal(millReport.rolling_wastage_pct,7);
  assert.deepEqual(millReport.rows.map(row=>row.balance),[95,32,0]);
  assert.equal(millReport.rows[0].wastage_pct,4);
  assert.equal(millReport.rows[0].expected,3.8);
  assert.deepEqual((await ledger('unloader','mill',mill,next,next)).rows,[]);
  const partyReport=await ledger('unloader','supplier',supplier);
  assert.deepEqual(partyReport.summary,{opening:0,received:100,sent:0,sold:0,pending:0,closing:100});
  assert.deepEqual(partyReport.rows.map(row=>[row.kind,row.received,row.balance]),[['slip',50,50],['slip',50,100]]);
  await assert.rejects(ledger('unloader','mill',mill,next,day),/date range/);
  await assert.rejects(operate('admin','post_slip',{source_id:chain.first.id,rate_pkr:'1'}),/unavailable for this role/);
  await assert.rejects(readAs('admin','select * from custody_private.slip_postings'),/permission denied/);
});

test('Karachi dates include opening outstanding and matching party movements',async()=>{
  const otherMill='30000000-0000-4000-8000-000000000002';
  const party=await operate('admin','master',{table:'parties',name:'Trial yard',active:true});
  const slip=await unload({gross:'10',party_id:party.id,occurred_at:'2026-02-01T17:00:00Z'},'admin');
  const batch=await operate('unloader','charge',{slip_ids:[slip.id],occurred_at:'2026-02-01T18:00:00Z'});
  await operate('unloader','weigh',{source_id:batch.id,actual_danda:'10',occurred_at:'2026-02-01T18:20:00Z'});
  await operate('unloader','issue',{source_id:batch.id,mill_id:otherMill,reference:'TRK-099',occurred_at:'2026-02-01T18:59:59Z'});
  await operate('unloader','return_sarya',{source_id:batch.id,gross:'6',tare:'0',rolling_loss:'1',reference:'TRK-100',occurred_at:'2026-02-01T19:00:00Z'});
  const [result]=await readAs('unloader',"select public.ledger_report('mill',$1,'2026-02-02','2026-02-02') as report",[otherMill]);
  assert.deepEqual(result.report.summary,{opening:10,danda:0,sarya:6,wastage:1,closing:3});
  assert.equal(result.report.rows[0].balance,3);
  const [partyResult]=await readAs('unloader',"select public.ledger_report('party',$1,'2026-02-01','2026-02-02') as report",[party.id]);
  assert.deepEqual(partyResult.report.summary,{opening:0,received:10,sent:0,sold:0,pending:0,closing:10});
  const [nextDay]=await readAs('unloader',"select public.ledger_report('party',$1,'2026-02-02','2026-02-02') as report",[party.id]);
  assert.deepEqual([nextDay.report.summary.opening,nextDay.report.summary.closing,nextDay.report.rows],[10,10,[]]);
});

test('same-number correction records old and new values only while still in Godown',async()=>{
  const original=await unload({gross:'12',tare:'2'});
  const corrected=await operate('unloader','correct_slip',edit(original.id,'1'));
  assert.equal(original.number,corrected.number);
  assert.equal(await weight('scrap',original.id),11);
  const [event]=await readAs('admin',"select actor,details from public.audit where target_id=$1 and action='correct_slip'",[original.id]);
  assert.equal(event.actor,fixtures.unloader.id);
  assert.equal(event.details.before.values.net,10);
  assert.equal(event.details.after.values.net,11);
  const [version]=await readAs('unloader','select payload from public.slip_versions where slip_id=$1 and version=2',[original.id]);
  assert.equal(version.payload.generated_by_id,fixtures.unloader.id);
  assert.equal(version.payload.signed_by_id,fixtures.unloader.id);
  await operate('unloader','charge',{slip_ids:[original.id]});
  await assert.rejects(operate('admin','correct_slip',edit(original.id,'0')),/Only a slip still in the Godown/);
  await assert.rejects(operate('admin','correct_slip',edit(chain.second.id,'0')),/Only a slip still in the Godown/);
  assert.equal((await load(original.id)).status,'melting');
});

test('only two application roles exist, writes stay in RPCs, and evidence remains scoped',async()=>{
  const [roles]=await execute("select enum_range(null::public.staff_role)::text roles").then(result=>result.rows);
  assert.equal(roles.roles,'{admin,unloader}');
  for(const body of [
    {table:'mills',name:'New mill',active:true},{table:'parties',name:'New party',active:true},
    {table:'suppliers',name:'New supplier',active:true},{table:'staff',source_id:fixtures.unloader.id,name:'Promote',role:'admin',active:true},
    {table:'scrap_types',source_id:clean,name:'Changed type',loss_pct:'1',active:true},
    {table:'mills',source_id:mill,name:'Changed mill',rolling_wastage_pct:'1',active:true},
  ]) await assert.rejects(operate('unloader','master',body),/Only Admin/);
  await operate('unloader','master',{table:'mills',source_id:mill,name:'Demo Rolling Mill',active:true});
  assert.equal(Number((await readAs('unloader','select rolling_wastage_pct from public.mills where id=$1',[mill]))[0].rolling_wastage_pct),7);
  await assert.rejects(operate('admin','receive',{}),/unavailable for this role/);
  assert.ok((await readAs('unloader','select distinct kind from public.documents')).some(row=>row.kind==='draw'));
  await assert.rejects(readAs('unloader','delete from public.documents'),/permission denied/);
  await assert.rejects(readAs('admin','select * from custody_private.signing_keys'),/permission denied/);
  await assert.rejects(readAs('90000000-0000-4000-8000-000000000001','insert into custody_private.slip_postings default values'),/permission denied/);
  const key=crypto.randomUUID();
  const path=fixtures.admin.id+'/'+key+'/0.jpg';
  await assert.rejects(readAs('unloader',"insert into storage.objects(bucket_id,name) values('custody-evidence',$1)",[path]),/row-level security/);
  await readAs('admin',"insert into storage.objects(bucket_id,name) values('custody-evidence',$1)",[path]);
  assert.equal((await readAs('unloader','select name from storage.objects where name=$1',[path])).length,0);
  const slip=await unload({gross:'5'});
  const batch=await operate('admin','charge',{slip_ids:[slip.id]});
  await operate('admin','weigh',{source_id:batch.id,actual_danda:'4',photos:[path]},key);
  assert.equal((await readAs('admin','select name from storage.objects where name=$1',[path])).length,1);
  assert.equal((await readAs('unloader','select name from storage.objects where name=$1',[path])).length,1);
});


const operationReport=async(kind,from,through,account=null,millId=null,batch=null,role='unloader')=>
  (await readAs(role,'select public.operation_report($1,$2,$3,$4,$5,$6) report',[kind,from,through,account,millId,batch]))[0].report;

test('handoffs reject reversed dates atomically and preserve the available quantity',async()=>{
  const time=h=>'2025-02-01T'+h+':00:00Z';
  const slip=await unload({occurred_at:time('09'),gross:'50'});
  const charge=hour=>operate('unloader','charge',{slip_ids:[slip.id],occurred_at:time(hour)});
  await assert.rejects(charge('08'),/cannot be before/);
  assert.equal(await weight('scrap',slip.id),50);
  const batch=await charge('10');
  const run=(op,h,data)=>operate('unloader',op,{source_id:batch.id,occurred_at:time(h),...data});
  await assert.rejects(run('weigh','09',{actual_danda:'46'}),/cannot be before/);
  await run('weigh','11',{actual_danda:'46'});
  const dispatch={mill_id:mill,reference:'V1'};
  await assert.rejects(run('issue','10',dispatch),/cannot be before/);
  await run('issue','12',dispatch);
  const receipt={gross:'12',tare:'2',rolling_loss:'1',reference:'V2'};
  await assert.rejects(run('return_sarya','11',receipt),/before dispatch/);
  const late=await run('return_sarya','15',receipt);
  await run('return_sarya','13',{...receipt,gross:'22'});
  const draw=h=>operate('unloader','draw',{source_id:late.id,input_kg:'8',net:'7.999',purity:'pass',occurred_at:time(h)});
  await assert.rejects(draw('14'),/cannot be before/);
  await draw('16');
  assert.equal(await weight('godown_sarya',late.id),2);
  const day='2025-02-01';
  const movements=await operationReport('movements',day,day,null,mill,batch.id);
  assert.deepEqual(movements.summary,{opening:0,danda:46,sarya:30,wastage:2,closing:14});
  assert.deepEqual(movements.rows.map(r=>r.batch_kg),[46,26,25,15,14]);
  const [ledger]=await readAs('admin',"select public.ledger_report('mill',$1,$2,$2) as report",[mill,day]);
  assert.deepEqual(movements.summary,ledger.report.summary);
  const production=await operationReport('production',day,day);
  assert.deepEqual(production.summary,{melted:50,produced:46,dispatched:46,received:30,drawn:7.999});
  assert.equal(production.rows.length,5);
  const reconciliation=await operationReport('reconcile',day,day);
  assert.deepEqual(reconciliation.summary,{opening:0,intake:50,closing:43.999,wire:7.999,sent:0,melting:4,rolling:2,drawing:0.001,difference:0});
  assert.deepEqual((await operationReport('losses',day,day)).summary,{melting_loss:4,rolling_loss:2,drawing_loss:0.001});
  assert.deepEqual((await operationReport('godown',day,day,'godown_sarya')).summary,{godown_sarya:22});
});

test('operating reports carry balances across PKT midnight, include corrections and isolate pending loads',async()=>{
  const day='2026-02-02';
  const rec=await operationReport('reconcile',day,day);
  assert.equal(rec.summary.opening,53.999);
  assert.equal(rec.summary.closing,52.999);
  assert.equal(rec.summary.rolling,1);
  assert.equal(rec.summary.difference,0);
  assert.equal(rec.rows.find(row=>row.account==='mill_danda').removed,7);
  const other='30000000-0000-4000-8000-000000000002';
  const moves=await operationReport('movements',day,day,null,other);
  assert.deepEqual(moves.summary,{opening:10,danda:0,sarya:6,wastage:1,closing:3});
  const date='2024-01-01',occurred_at=date+'T00:00:00Z';
  const pending=await unload({occurred_at,gross:'120',tare:undefined,confirm_pre_tare:true});
  const final=await unload({occurred_at,gross:'12'});
  await operate('admin','correct_slip',edit(final.id,'2'));
  assert.deepEqual((await operationReport('slips',date,date)).summary,{gross:132,tare:2,pending:120,net:10});
  assert.equal((await operationReport('untared',date,date)).rows[0].id,pending.id);
  assert.equal((await operationReport('reconcile',date,date)).summary.intake,10);
  assert.equal((await operationReport('godown',null,date)).summary.scrap,10);
  await assert.rejects(operationReport('production',day,date),/date range/);
  await assert.rejects(operationReport('godown',null,date,'rolling_loss'),/valid account/);
  await assert.rejects(operationReport('godown',null,date,null,null,null,crypto.randomUUID()),/Staff access/);
  for(const kind of ['production','slips','untared','godown','movements','losses','reconcile']){
    const report=await operationReport(kind,null,'2100-01-01');
    assert.deepEqual(report,await operationReport(kind,null,'2100-01-01',null,null,null,'admin'));
    assert.ok(report.rows.length>0);
  }
});

test('mixed batches match one source for combined filters and keep shared output distinct',async()=>{
  const otherSupplier='10000000-0000-4000-8000-000000000002';
  const day='2023-11-01',occurred_at=day+'T11:00:00Z';
  const a=await unload({occurred_at,gross:'20'});
  const b=await unload({occurred_at,gross:'30',supplier_id:otherSupplier,scrap_type_id:mixed});
  const batch=await operate('unloader','charge',{occurred_at,slip_ids:[a.id,b.id]});
  const weighed=await operate('admin','weigh',{occurred_at,source_id:batch.id,actual_danda:'48'});
  await operate('unloader','issue',{occurred_at,source_id:batch.id,reference:'MIX',mill_id:mill});
  await operate('admin','return_sarya',{occurred_at,source_id:batch.id,reference:'MIX',gross:'49',tare:'2',rolling_loss:'1'});
  const search=type=>readAs('unloader',"select id from public.search_documents(p_kind=>'weigh',p_supplier=>$1,p_type=>$2,p_mill=>$3)",[supplier,type,mill]);
  assert.ok((await search(clean)).some(row=>row.id===weighed.id));
  assert.ok(!(await search(mixed)).some(row=>row.id===weighed.id));
  const [{report}]=await readAs('unloader',"select public.ledger_report('supplier',$1,$2,$2) report",[supplier,day]);
  // The ledger holds only this supplier's scrap, not what became of the batch.
  assert.deepEqual(report.summary,{opening:0,received:20,sent:0,sold:0,pending:0,closing:20});
  assert.deepEqual(report.rows.map(row=>[row.number,row.gross,row.received]),[[a.number,20,20]]);
});

test('one dispatch carries several batches, and each keeps its own balance and returns',async()=>{
  const day='2023-06-01',at=h=>day+'T'+h+':00:00Z';
  const otherSupplier='10000000-0000-4000-8000-000000000002',otherMill='30000000-0000-4000-8000-000000000002';
  const make=async(gross,danda,supplier_id)=>{
    const slip=await unload({occurred_at:at('01'),gross,supplier_id});
    const batch=await operate('unloader','charge',{occurred_at:at('02'),slip_ids:[slip.id]});
    await operate('unloader','weigh',{occurred_at:at('03'),source_id:batch.id,actual_danda:danda});
    return batch;
  };
  const a=await make('100','90',supplier),b=await make('60','50',otherSupplier),c=await make('40','30',supplier);
  const issue=(source_ids,extra={})=>operate('unloader','issue',{occurred_at:at('04'),source_ids,mill_id:mill,reference:'TRK-M',...extra});
  await assert.rejects(issue([]),/1 to 100 distinct/);
  await assert.rejects(issue([a.id,a.id]),/1 to 100 distinct/);
  await assert.rejects(issue([a.id],{source_id:b.id}),/Choose the Danda-ready/);
  await assert.rejects(issue([a.id,b.id],{occurred_at:at('02')}),/cannot be before/);
  await issue([c.id],{mill_id:otherMill});
  // One unavailable batch stops the whole dispatch.
  await assert.rejects(issue([a.id,c.id]),/Danda-ready batch can be dispatched/);
  assert.equal(await weight('godown_danda',a.id),90);
  const key=crypto.randomUUID();
  const sent=await command(db,'unloader','issue',{occurred_at:at('04'),source_ids:[a.id,b.id],mill_id:mill,reference:'TRK-M'},key);
  assert.deepEqual(await command(db,'unloader','issue',{occurred_at:at('04'),source_ids:[a.id,b.id],mill_id:mill,reference:'TRK-M'},key),sent);
  const doc=await load(sent.id);
  assert.equal(Number(doc.data.kg),140);
  assert.equal(doc.data.source_number,a.number+' + 1 more');
  assert.deepEqual(doc.data.items.map(i=>[i.number,Number(i.kg)]),[[a.number,90],[b.number,50]]);
  assert.equal(doc.data.items.reduce((sum,i)=>sum+Number(i.expected_rolling_loss),0),Number(doc.data.expected_rolling_loss));
  assert.deepEqual([await weight('mill_danda',a.id),await weight('mill_danda',b.id)],[90,50]);

  const ret=(source_id,gross,rolling_loss)=>operate('unloader','return_sarya',{occurred_at:at('05'),source_id,gross,tare:'0',rolling_loss,reference:'R'});
  await assert.rejects(ret(b.id,'51','0'),/exceed outstanding/);
  const sa=await ret(a.id,'88','2'),sb=await ret(b.id,'49','1'),sc=await ret(c.id,'30','0');
  const report=async(kind,id)=>(await readAs('unloader','select public.ledger_report($1,$2,$3,$3) report',[kind,id,day]))[0].report;
  const ledger=await report('mill',mill);
  assert.deepEqual(ledger.summary,{opening:0,danda:140,sarya:137,wastage:3,closing:0});
  assert.deepEqual(ledger.rows.map(r=>[r.batches,r.danda,r.sarya,r.wastage,r.balance]),
    [[a.number+', '+b.number,140,0,0,140],[a.number,0,88,2,50],[b.number,0,49,1,0]]);
  assert.deepEqual((await operationReport('movements',day,day,null,mill)).summary,ledger.summary);

  // The dispatch must not make batch A a source of batch B's Sarya.
  const found=async args=>(await readAs('unloader','select id from public.search_documents('+args+')')).map(r=>r.id);
  const bySupplier=await found(`p_kind=>'sarya',p_supplier=>'${otherSupplier}',p_from=>'${at('00')}',p_until=>'${at('23')}'`);
  assert.deepEqual(bySupplier,[sb.id]);
  chain.many={day,at,a,b,c,sa,sb,sc,report,found,otherSupplier,otherMill};
});

test('one drawing uses several Sarya lots, in full or in part, and is counted once',async()=>{
  const {day,at,sa,sb,sc,report,found,otherSupplier,otherMill}=chain.many;
  const draw=(lots,net,extra={})=>operate('unloader','draw',{occurred_at:at('06'),lots,net,purity:'pass',...extra});
  const lot=(s,kg)=>({id:s.id,kg});
  await assert.rejects(draw([],'1'),/1 to 100 distinct/);
  await assert.rejects(draw([lot(sa,'1'),lot(sa,'1')],'1'),/1 to 100 distinct/);
  await assert.rejects(draw([lot(sa,'1')],'1',{source_id:sb.id,input_kg:'1'}),/Choose the Sarya lots/);
  await assert.rejects(draw([{...lot(sa,'1'),number:'x'}],'1'),/invalid value/);
  await assert.rejects(draw([{id:sa.id,kg:{a:1}}],'1'),/invalid value/);
  await assert.rejects(draw('x','1'),/invalid value/);
  await assert.rejects(draw([sa.id],'1'),/invalid value/);
  await assert.rejects(draw([lot(sa,'0')],'1'),/greater than zero/);
  await assert.rejects(draw([lot(sa,'88'),lot(sb,'50')],'100'),/Insufficient returned Sarya stock in SRY/);
  await assert.rejects(draw([lot(sa,'10'),lot(sb,'10')],'20.001'),/cannot exceed/);
  assert.equal(await weight('godown_sarya',sa.id),88);
  const drawn=await draw([lot(sa,'88'),lot(sb,'40'),lot(sc,'30')],'150');
  const doc=await load(drawn.id);
  assert.deepEqual([doc.data.input_kg,doc.data.net,doc.data.drawing_loss].map(Number),[158,150,8]);
  assert.equal(doc.mill_id,null);
  assert.equal(doc.data.mill_name.split(', ').length,2);
  assert.deepEqual([(await load(sa.id)).status,(await load(sb.id)).status,(await load(sc.id)).status],['used','returned','used']);
  assert.equal(await weight('godown_sarya',sb.id),9);
  const single=await draw([lot(sb,'9')],'9');
  assert.equal((await load(single.id)).mill_id,mill);
  assert.equal((await load(single.id)).data.mill_name,undefined);

  const production=await operationReport('production',day,day);
  assert.equal(production.summary.drawn,159);
  assert.equal(production.summary.dispatched,170);
  const {summary}=await operationReport('reconcile',day,day);
  assert.equal(summary.difference,0);
  assert.equal(summary.drawing,8);
  const received=await report('supplier',supplier);
  assert.deepEqual(received.rows.map(r=>[r.kind,r.received]),[['slip',100],['slip',40]]);
  assert.equal((await report('supplier',otherSupplier)).summary.received,60);
  for(const id of [mill,otherMill]){
    assert.ok((await found(`p_kind=>'draw',p_mill=>'${id}'`)).includes(drawn.id));
  }
  assert.ok(!(await found(`p_kind=>'draw',p_mill=>'${otherMill}'`)).includes(single.id));
  chain.many.drawn=drawn;chain.many.single=single;
});

test('a pre-tare slip can be corrected before its tare, with a new signed version',async()=>{
  const slip=await unload({gross:'12',tare:undefined,confirm_pre_tare:true});
  await assert.rejects(operate('unloader','finalize',{source_id:slip.id,tare:'300'}),/less than gross/);
  const {tare:_,...fix}={...edit(slip.id),gross:'1200'};
  await assert.rejects(operate('unloader','correct_slip',{...fix,tare:'300'}),/Use Finalize tare/);
  await assert.rejects(operate('unloader','correct_slip',{...fix,reason:'x'}),/reason/);
  await operate('unloader','correct_slip',fix);
  const doc=await load(slip.id);
  assert.deepEqual([doc.status,Number(doc.data.gross),doc.data.tare,doc.data.net],['pre_tare',1200,null,null]);
  assert.equal(await weight('scrap',slip.id),0);
  assert.equal((await execute('select count(*)::int n from public.slip_versions where slip_id=$1',[slip.id])).rows[0].n,2);
  await operate('unloader','finalize',{source_id:slip.id,tare:'300'});
  assert.equal(await weight('scrap',slip.id),900);
  const {tare:__,...blank}=edit(slip.id);
  await assert.rejects(operate('unloader','correct_slip',blank),/Tare/);
});

test('a dispatch follows its batches and closes with the last return',async()=>{
  const at='2023-07-01T01:00:00Z',ids=[];
  for(let i=0;i<2;i++){
    const slip=await unload({occurred_at:at,gross:'10'});
    const batch=await operate('unloader','charge',{occurred_at:at,slip_ids:[slip.id]});
    await operate('unloader','weigh',{occurred_at:at,source_id:batch.id,actual_danda:'10'});
    ids.push(batch.id);
  }
  const sent=await operate('unloader','issue',{occurred_at:at,source_ids:ids,mill_id:mill,reference:'T'});
  const status=async()=>(await load(sent.id)).status;
  const ret=(source_id,gross,rolling_loss)=>operate('unloader','return_sarya',{occurred_at:at,source_id,gross,tare:'0',rolling_loss,reference:'T'});
  assert.equal(await status(),'sent_to_mill');
  await ret(ids[0],'10','0');
  assert.equal(await status(),'partial_return');
  await ret(ids[1],'9','0.5');
  assert.equal(await status(),'partial_return');
  // What is left can be closed as wastage alone.
  await ret(ids[1],'0','0.5');
  assert.equal(await status(),'returned');
});

test('sent wire leaves the oldest stock and settles the ledger of whoever received it',async()=>{
  const {day,at,report,found,otherSupplier,drawn,single}=chain.many;
  const party=await operate('admin','master',{table:'parties',name:'Wire receiver',active:true});
  const send=(kg,extra={},key)=>operate('unloader','send_wire',{occurred_at:at('07'),supplier_id:supplier,purity:'pass',kg,reference:'WIRE-1',...extra},key);
  await assert.rejects(send('1',{supplier_id:undefined}),/Choose a supplier or other party/);
  await assert.rejects(send('1',{supplier_id:crypto.randomUUID()}),/active supplier/);
  await assert.rejects(send('1',{party_id:crypto.randomUUID()}),/active party/);
  await assert.rejects(send('0'),/greater than zero/);
  await assert.rejects(send('1',{reference:' '}),/vehicle number/);
  await assert.rejects(send('1',{lots:[]}),/unexpected field/);
  // Wire drawn later cannot have left yet.
  await assert.rejects(send('1',{occurred_at:at('05')}),/Only 0 kg of Pass Wire/);
  await assert.rejects(send('159.001'),/Only 159\.000 kg/);
  assert.equal(await weight('finished_wire',drawn.id),150);

  const key=crypto.randomUUID();
  const first=await send('100',{party_id:party.id},key);
  assert.deepEqual(await send('100',{party_id:party.id},key),first);
  assert.match(first.number,/^WDS-\d{4}-0001$/);
  const second=await send('55',{supplier_id:otherSupplier});
  // Both drawings share a time, so their numbers decide the order.
  assert.deepEqual((await load(second.id)).data.items.map(i=>[i.id,Number(i.kg)]),[[drawn.id,50],[single.id,5]]);
  assert.deepEqual([await weight('finished_wire',drawn.id),await weight('finished_wire',single.id)],[0,4]);
  await assert.rejects(send('4.001'),/Only 4\.000 kg/);

  const one=await report('supplier',supplier);
  assert.deepEqual(one.summary,{opening:0,received:140,sent:100,sold:0,pending:0,closing:40});
  assert.deepEqual(one.rows.map(r=>[r.kind,r.received,r.sent,r.balance]),[['slip',100,null,100],['slip',40,null,140],['wire',null,100,40]]);
  assert.equal(one.rows.at(-1).counterpart,'Wire receiver');
  assert.deepEqual((await report('supplier',otherSupplier)).summary,{opening:0,received:60,sent:55,sold:0,pending:0,closing:5});
  // More wire than scrap leaves a minus balance.
  assert.equal((await report('party',party.id)).summary.closing,-100);

  const {summary}=await operationReport('reconcile',day,day);
  assert.deepEqual([summary.wire,summary.sent,summary.difference],[159,155,0]);
  assert.equal((await operationReport('production',day,day)).summary.drawn,159);
  assert.equal(Number((await readAs('admin','select difference_kg from public.reconciliation'))[0].difference_kg),0);
  assert.deepEqual(await found(`p_kind=>'wire',p_supplier=>'${otherSupplier}'`),[second.id]);
  assert.deepEqual(await found(`p_kind=>'wire',p_type=>'${clean}'`),[]);
});

test('opening balances start account ledgers without counting as scrap or wire',async()=>{
  const at='2022-01-01T00:00:00Z',day='2022-01-01';
  const make=(table,name,extra={})=>operate('admin','master',{table,name,active:true,...extra});
  const report=async(kind,id,from=day,through=day)=>(await readAs('unloader','select public.ledger_report($1,$2,$3,$4) report',[kind,id,from,through]))[0].report;
  // An account can be created with its opening in one save.
  const key=crypto.randomUUID(),body={table:'suppliers',name:'Opening supplier',active:true,occurred_at:at,opening_kg:'250.5'};
  const owner=await command(db,'admin','master',body,key);
  assert.deepEqual(await command(db,'admin','master',body,key),owner);
  const docs=await readAs('unloader',"select * from public.documents where kind='opening' and supplier_id=$1",[owner.id]);
  assert.equal(docs.length,1);
  assert.match(docs[0].number,/^OPN-\d{4}-0001$/);
  assert.equal((await execute('select count(*)::int n from public.movements where document_id=$1',[docs[0].id])).rows[0].n,0);
  assert.deepEqual((await report('supplier',owner.id)).summary,{opening:250.5,received:0,sent:0,sold:0,pending:0,closing:250.5});
  assert.deepEqual((await report('supplier',owner.id)).rows.map(r=>[r.kind,r.opened,r.received,r.sent,r.balance]),[['opening',250.5,null,null,250.5]]);
  assert.equal((await report('supplier',owner.id,'2021-01-01','2021-12-31')).summary.closing,0);

  const open=(extra,role='admin')=>operate(role,'opening',{occurred_at:at,kg:'10',...extra});
  await assert.rejects(open({account:'supplier',supplier_id:owner.id}),/already has an opening balance/);
  await assert.rejects(open({account:'supplier',supplier_id:supplier},'unloader'),/Only Admin/);
  await assert.rejects(open({account:'supplier'}),/Choose a supplier/);
  await assert.rejects(open({account:'melting_loss'}),/Choose what the opening/);
  await assert.rejects(open({}),/Choose what the opening/);
  await assert.rejects(open({account:'scrap'}),/Choose a scrap type/);
  await assert.rejects(open({account:'godown_sarya',kg:'0'}),/greater than zero/);
  await assert.rejects(open({account:'godown_sarya',advance:true}),/below zero/);
  await assert.rejects(make('scrap_types','Opening type',{loss_pct:'1',opening_kg:'1'}),/its own form/);
  await assert.rejects(make('suppliers','Opening supplier',{source_id:owner.id,opening_kg:'1'}),/its own form/);
  await assert.rejects(make('suppliers','Bad opening',{opening_kg:'x'}),/three decimal/);
  assert.equal((await execute("select count(*)::int n from public.suppliers where name='Bad opening'")).rows[0].n,0);
  // An opening after the first record would count that record twice.
  await assert.rejects(open({account:'supplier',supplier_id:supplier,occurred_at:'2026-06-01T00:00:00Z'}),/has a record on 01 Jun 2023/);

  await unload({supplier_id:owner.id,occurred_at:'2022-01-01T05:00:00Z',gross:'100'});
  const fix=(source_id,extra,role='admin')=>operate(role,'correct_opening',{source_id,reason:'Recounted stock',...extra});
  await assert.rejects(fix(docs[0].id,{kg:'5'},'unloader'),/Only Admin/);
  await assert.rejects(fix(docs[0].id,{kg:'5',reason:'x'}),/reason/);
  await assert.rejects(fix(docs[0].id,{kg:'5',occurred_at:'2022-01-02T00:00:00Z'}),/that day or earlier/);
  await assert.rejects(fix(chain.first.id,{kg:'5'}),/Choose an opening balance/);
  // They already hold more wire than their scrap covers.
  await fix(docs[0].id,{kg:'40',advance:true});
  assert.deepEqual((await report('supplier',owner.id)).summary,{opening:-40,received:100,sent:0,sold:0,pending:0,closing:60});
  assert.deepEqual((await report('supplier',owner.id)).rows.map(r=>r.balance),[-40,60]);
  const [event]=await readAs('admin',"select details from public.audit where target_id=$1 and action='correct_opening'",[docs[0].id]);
  assert.deepEqual([event.details.before.values.kg,event.details.after.values.kg,event.details.reason],[250.5,-40,'Recounted stock']);
  await fix(docs[0].id,{kg:'0'});
  assert.equal((await load(docs[0].id)).status,'removed');
  assert.deepEqual((await report('supplier',owner.id)).rows.map(r=>r.kind),['slip']);
  await fix(docs[0].id,{kg:'7'});
  assert.equal((await report('supplier',owner.id)).summary.closing,107);

  const party=await make('parties','Opening party',{occurred_at:at,opening_kg:'30',advance:true});
  assert.equal((await report('party',party.id)).summary.closing,-30);
  const found=await readAs('unloader',"select number from public.search_documents(p_kind=>'opening',p_supplier=>$1)",[owner.id]);
  assert.equal(found.length,1);
});

test('opening stock runs through every step and stays out of production and intake',async()=>{
  const day='2021-03-01',at=h=>day+'T'+h+':00:00Z';
  const open=(account,kg,extra={})=>operate('admin','opening',{occurred_at:at('00'),account,kg,...extra});
  const run=(op,h,body)=>operate('unloader',op,{occurred_at:at(h),...body});
  const [before]=await readAs('admin','select * from public.production_totals');
  const holder=await operate('admin','master',{table:'mills',name:'Opening mill',active:true,rolling_wastage_pct:'2',occurred_at:at('00'),opening_kg:'50'});
  const [held]=await readAs('admin',"select * from public.documents where kind='opening' and mill_id=$1",[holder.id]);
  assert.deepEqual([held.status,held.data.expected_rolling_loss],['sent_to_mill',1]);
  const scrap=await open('scrap','100',{scrap_type_id:clean}),furnace=await open('furnace_scrap','60',{scrap_type_id:mixed});
  const danda=await open('godown_danda','40'),sarya=await open('godown_sarya','20'),wire=await open('finished_wire','10',{purity:'pass'});
  assert.deepEqual([scrap.status,furnace.status,danda.status,sarya.status,wire.status],['final','melting','danda_ready','returned','finished']);
  const report=async(kind,...rest)=>operationReport(kind,day,day,...rest);
  assert.deepEqual((await report('godown')).summary,{scrap:100,furnace_scrap:60,godown_danda:40,godown_sarya:20,finished_wire:10});
  const start=(await report('reconcile')).summary;
  assert.deepEqual([start.opening,start.intake,start.wire,start.closing,start.difference],[280,0,0,280,0]);
  assert.deepEqual((await readAs('admin','select * from public.production_totals'))[0],before);

  // A wrong count can be fixed until the stock is used, and only through its own form.
  const fix=(source_id,kg)=>operate('admin','correct_opening',{source_id,kg,reason:'Recounted stock'});
  await assert.rejects(operate('admin','correct_slip',edit(scrap.id,'1')),/Only a slip/);
  await fix(furnace.id,'70');
  assert.deepEqual((await load(furnace.id)).data.input_kg,70);
  await fix(wire.id,'0');
  assert.equal(await weight('finished_wire',wire.id),0);
  await fix(wire.id,'10');

  await assert.rejects(run('charge','01',{slip_ids:[furnace.id]}),/unavailable/);
  await assert.rejects(operate('unloader','charge',{occurred_at:'2021-02-28T23:00:00Z',slip_ids:[scrap.id]}),/cannot be before OPN/);
  const slip=await unload({occurred_at:at('00'),gross:'10'});
  const batch=await run('charge','01',{slip_ids:[scrap.id,slip.id]});
  assert.equal(Number((await load(batch.id)).data.expected_loss),3.3);
  await assert.rejects(fix(scrap.id,'1'),/already used/);
  await assert.rejects(run('weigh','02',{source_id:scrap.id,actual_danda:'1'}),/unavailable/);
  await run('weigh','02',{source_id:batch.id,actual_danda:'105'});
  assert.equal((await load(scrap.id)).status,'melted');
  await run('weigh','02',{source_id:furnace.id,actual_danda:'65'});
  await assert.rejects(run('issue','01',{source_ids:[furnace.id],mill_id:holder.id,reference:'T'}),/cannot be before DND/);
  const sent=await run('issue','03',{source_ids:[batch.id,furnace.id,danda.id],mill_id:holder.id,reference:'T'});
  assert.equal(Number((await load(sent.id)).data.kg),210);

  const ret=(source_id,gross,rolling_loss,h='04')=>run('return_sarya',h,{source_id,gross,tare:'0',rolling_loss,reference:'R'});
  await assert.rejects(ret(held.id,'51','0'),/exceed outstanding/);
  await assert.rejects(operate('unloader','return_sarya',{occurred_at:'2021-02-28T00:00:00Z',source_id:held.id,gross:'1',tare:'0',reference:'R'}),/before dispatch/);
  const part=await ret(held.id,'30','0');
  assert.equal((await load(held.id)).status,'partial_return');
  await assert.rejects(fix(held.id,'60'),/already used/);
  await ret(held.id,'19','1');
  assert.equal((await load(held.id)).status,'returned');
  await ret(danda.id,'39','1');
  assert.equal((await load(sent.id)).status,'partial_return');
  await ret(batch.id,'105','0');await ret(furnace.id,'65','0');
  assert.equal((await load(sent.id)).status,'returned');
  const [{report:mills}]=await readAs('unloader',"select public.ledger_report('mill',$1,$2,$2) report",[holder.id,day]);
  assert.deepEqual(mills.summary,{opening:50,danda:210,sarya:258,wastage:2,closing:0});
  assert.deepEqual(mills.rows.slice(0,3).map(r=>[r.kind,r.opened,r.danda,r.balance]),[['opening',50,0,50],['issue',0,210,260],['sarya',0,0,230]]);
  assert.equal(mills.rows[2].batches,held.number);
  assert.deepEqual((await report('movements',null,holder.id)).summary,mills.summary);

  const drawn=await run('draw','05',{lots:[{id:sarya.id,kg:'20'},{id:part.id,kg:'30'}],net:'48',purity:'pass'});
  assert.equal((await load(sarya.id)).status,'used');
  assert.equal((await load(drawn.id)).mill_id,holder.id);
  const out=await run('send_wire','06',{supplier_id:supplier,purity:'pass',kg:'15',reference:'W'});
  assert.deepEqual((await load(out.id)).data.items.map(i=>[i.id,Number(i.kg)]),[[wire.id,10],[drawn.id,5]]);
  await assert.rejects(fix(wire.id,'20'),/already used/);

  const made=(await report('production')).summary;
  assert.deepEqual(made,{melted:180,produced:170,dispatched:210,received:258,drawn:48});
  const end=(await report('reconcile')).summary;
  assert.deepEqual([end.opening,end.intake,end.wire,end.sent,end.difference],[290,10,48,15,0]);
  assert.deepEqual((await readAs('admin','select difference_kg::float d,opening_kg::float o from public.reconciliation'))[0],{d:0,o:280});
  const [after]=await readAs('admin','select * from public.production_totals');
  assert.deepEqual(Object.keys(before).map(k=>Number(after[k])-Number(before[k])),[180,170,210,258,48]);
  const byType=await readAs('unloader',"select id from public.search_documents(p_kind=>'batch',p_type=>$1,p_from=>$2,p_until=>$3)",[clean,at('00'),at('23')]);
  assert.deepEqual(byType.map(r=>r.id),[batch.id]);
  const weighed=await readAs('unloader',"select id from public.search_documents(p_kind=>'weigh',p_mill=>$1)",[holder.id]);
  assert.equal(weighed.length,2);
});

test('wire sent on a PO counts against the PO and never against the material balance',async()=>{
  const day='2020-06-01',at=h=>day+'T'+h+':00:00Z';
  const stock=(kg,purity,h='00')=>operate('admin','opening',{occurred_at:at(h),account:'finished_wire',kg,purity});
  await assert.rejects(stock('10'),/Choose the purity/);
  await assert.rejects(stock('10','best'),/Choose the purity/);
  const pass=await stock('100','pass'),special=await stock('40','special');
  const buyer=await operate('admin','master',{table:'parties',name:'Direct buyer',active:true});
  const order=(extra={},role='admin')=>operate(role,'order',{occurred_at:at('01'),party_id:buyer.id,purity:'pass',kg:'60',buyer_ref:'THEIR-9',...extra});
  await assert.rejects(order({},'unloader'),/Only Admin/);
  await assert.rejects(order({supplier_id:supplier}),/Choose one buyer/);
  await assert.rejects(order({party_id:undefined}),/Choose one buyer/);
  await assert.rejects(order({party_id:crypto.randomUUID()}),/active buyer/);
  await assert.rejects(order({purity:undefined}),/Choose the purity/);
  await assert.rejects(order({kg:'0'}),/greater than zero/);
  await assert.rejects(order({rate:'5'}),/unexpected field/);
  const po=await order();
  assert.match(po.number,/^PO-\d{4}-\d{4}$/);
  assert.equal(po.status,'open');

  const sell=(kg,extra={},key)=>operate('unloader','sell_wire',{occurred_at:at('02'),source_id:po.id,kg,reference:'TRK-1',...extra},key);
  const state=async id=>{const d=await load(id);return [d.status,Number(d.data.sent)];};
  await assert.rejects(sell('1',{source_id:pass.id}),/Choose a PO/);
  await assert.rejects(sell('1',{occurred_at:at('00')}),/cannot be before PO/);
  await assert.rejects(sell('100.001'),/Only 100\.000 kg of Pass/);
  await assert.rejects(sell('1',{reference:' '}),/vehicle number/);
  await assert.rejects(sell('1',{purity:'special'}),/unexpected field/);
  assert.deepEqual(await state(po.id),['open',0]);
  const key=crypto.randomUUID();
  const first=await sell('25',{},key);
  assert.deepEqual(await sell('25',{},key),first);
  assert.match(first.number,/^SAL-/);
  assert.deepEqual(await state(po.id),['partly_sent',25]);
  const sale=await load(first.id);
  assert.deepEqual([sale.party_id,sale.data.purity,sale.data.party,sale.data.source_number],[buyer.id,'pass','Direct buyer',po.number]);
  assert.deepEqual([await weight('finished_wire',pass.id),await weight('finished_wire',special.id)],[75,40]);

  // Closing stops deliveries. Reopening works the status out again.
  const change=(kg,closed,extra={},role='admin')=>operate(role,'correct_order',{source_id:po.id,kg,closed,reason:'Buyer changed it',...extra});
  await assert.rejects(change('60',true,{},'unloader'),/Only Admin/);
  await assert.rejects(change('60',true,{reason:'x'}),/reason of 5/);
  await assert.rejects(change('60','yes'),/closed/);
  assert.equal((await change('60',true)).status,'closed');
  await assert.rejects(sell('1'),/is closed/);
  assert.equal((await change('60',false)).status,'partly_sent');
  await sell('40',{occurred_at:at('03')});
  assert.deepEqual(await state(po.id),['completed',65]);
  await assert.rejects(sell('1',{occurred_at:at('03')}),/already complete/);
  assert.equal((await change('80',false)).status,'partly_sent');

  // Wire sent against scrap to the same buyer is the only thing in the balance.
  await operate('unloader','send_wire',{occurred_at:at('04'),party_id:buyer.id,purity:'special',kg:'15',reference:'TRK-2'});
  await assert.rejects(operate('unloader','send_wire',{occurred_at:at('04'),party_id:buyer.id,kg:'1',reference:'T'}),/Choose the purity/);
  await assert.rejects(operate('unloader','send_wire',{occurred_at:at('04'),party_id:buyer.id,purity:'fail',kg:'1',reference:'T'}),/Only 0 kg of Fail/);
  const [{report:ledger}]=await readAs('unloader',"select public.ledger_report('party',$1,$2,$2) report",[buyer.id,day]);
  assert.deepEqual(ledger.summary,{opening:0,received:0,sent:15,sold:65,pending:0,closing:-15});
  assert.deepEqual(ledger.rows.map(r=>[r.kind,r.sent,r.purity]),[['wire',15,'special']]);
  // An opening may come after a PO delivery, because the two never meet.
  await operate('admin','opening',{occurred_at:at('03'),account:'party',party_id:buyer.id,kg:'5'});

  const wire=async(kind,...rest)=>(await readAs('unloader','select public.wire_report($1,$2,$3,$4) report',[kind,...rest]))[0].report;
  const orders=await wire('orders',day,day,buyer.id);
  assert.deepEqual(orders.summary,{ordered:80,sent:65,remaining:15});
  assert.deepEqual(orders.rows.map(r=>[r.number,r.buyer,r.buyer_ref,r.status,r.remaining]),[[po.number,'Direct buyer','THEIR-9','partly_sent',15]]);
  assert.deepEqual((await wire('orders',day,day,supplier)).rows,[]);
  const sent=await wire('sent',day,day,null);
  assert.deepEqual(sent.summary,{total:80,scrap:15,direct:65,fail:0,pass:65,special:15});
  assert.deepEqual(sent.rows.map(r=>[r.kind,r.order_number]),[['sale',po.number],['sale',po.number],['wire',null]]);
  await assert.rejects(wire('other',day,day,null),/valid wire report/);
  const {summary}=await operationReport('reconcile',day,day);
  assert.deepEqual([summary.sent,summary.difference],[80,0]);
  assert.equal(Number((await readAs('admin','select difference_kg from public.reconciliation'))[0].difference_kg),0);

  // A wrong purity moves what is left, not what has gone.
  const grade=(source_id,purity)=>operate('unloader','grade_wire',{source_id,purity,reason:'Tested again'});
  await assert.rejects(grade(po.id,'fail'),/Wire No. 8 lot/);
  await grade(pass.id,'special');
  await assert.rejects(sell('1',{occurred_at:at('05')}),/Only 0 kg of Pass/);
  assert.equal((await load(first.id)).data.purity,'pass');
  await operate('unloader','send_wire',{occurred_at:at('05'),party_id:buyer.id,purity:'special',kg:'60',reference:'TRK-3'});
  await assert.rejects(grade(pass.id,'pass'),/left in stock/);
  const found=async where=>(await readAs('unloader',`select id from public.search_documents(${where})`)).map(r=>r.id);
  assert.deepEqual(await found(`p_kind=>'order'`),[po.id]);
  assert.equal((await found(`p_kind=>'sale',p_supplier=>'${supplier}'`)).length,0);
});
