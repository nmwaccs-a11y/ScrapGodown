export const fixtures = {
  admin: { id: '40000000-0000-4000-8000-000000000001', name: 'Ayesha Malik', role: 'admin' },
  unloader: { id: '40000000-0000-4000-8000-000000000002', name: 'Ahmed Khan', role: 'unloader' },
  unloader2: { id: '40000000-0000-4000-8000-000000000003', name: 'Bilal Ahmed', role: 'unloader' },
};
export const demoPassword = 'demo-custody';
export const supplier = '10000000-0000-4000-8000-000000000001';
export const clean = '20000000-0000-4000-8000-000000000001';
export const mixed = '20000000-0000-4000-8000-000000000002';
export const mill = '30000000-0000-4000-8000-000000000001';

export async function asStaff(db, role, fn) {
  return db.transaction(async tx => {
    await tx.exec('set local role authenticated');
    // Fixture sessions share their user's ID.
    const sub = fixtures[role]?.id ?? role;
    await tx.query("select set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub, role: 'authenticated', session_id: sub })]);
    return fn(tx);
  });
}

/** @param {string} id */
export async function command(db, role, operation, body, id = globalThis.crypto.randomUUID()) {
  return asStaff(db, role, async tx => {
    const result = await tx.query('select public.record_operation($1,$2,$3) as result', [id, operation, JSON.stringify(body)]);
    return result.rows[0].result;
  });
}

export async function seedStaff(db) {
  for (const [login, profile] of Object.entries(fixtures)) {
    const email = login + '@demo.local';
    await db.query("insert into custody_private.staff_invites(email,expires_at) values($1,now()+interval '1 minute')", [email]);
    await db.query('insert into auth.users(id,email,email_confirmed_at) values ($1,$2,now())', [profile.id, email]);
    await db.query('insert into auth.sessions(id,user_id) values ($1,$1)', [profile.id]);
    await db.query('insert into public.staff values ($1,$2,$3,true)', [profile.id, profile.name, profile.role]);
  }
}

export async function reconcile(db) {
  const first = await command(db,'unloader','unload',{supplier_id:supplier,scrap_type_id:clean,
    party_id:'50000000-0000-4000-8000-000000000001',gross:'50',tare:'0'});
  const second = await command(db,'unloader','unload',{supplier_id:supplier,scrap_type_id:mixed,gross:'55',confirm_pre_tare:true});
  await command(db,'unloader2','finalize',{source_id:second.id,tare:'5'});
  const batch = await command(db,'admin','charge',{slip_ids:[first.id,second.id]});
  const weighed = await command(db,'admin','weigh',{source_id:batch.id,actual_danda:'95'});
  const issue = await command(db,'admin','issue',{source_id:batch.id,mill_id:mill,reference:'DEMO-042'});
  const firstReturn = await command(db,'admin','return_sarya',{source_id:batch.id,gross:'64',tare:'2',rolling_loss:'1',reference:'MILL-018'});
  const secondReturn = await command(db,'admin','return_sarya',{source_id:batch.id,gross:'32',tare:'2',rolling_loss:'2',reference:'MILL-019'});
  const firstDraw = await command(db,'admin','draw',{source_id:firstReturn.id,input_kg:'62',net:'60',purity:'pass'});
  const secondDraw = await command(db,'admin','draw',{source_id:secondReturn.id,input_kg:'30',net:'30',purity:'special'});
  const wireSent = await command(db,'admin','send_wire',{supplier_id:supplier,party_id:'50000000-0000-4000-8000-000000000001',purity:'pass',kg:'40',reference:'WIRE-007'});
  const order = await command(db,'admin','order',{party_id:'50000000-0000-4000-8000-000000000001',purity:'special',kg:'25'});
  await command(db,'unloader','unload',{supplier_id:supplier,scrap_type_id:clean,gross:'12',confirm_pre_tare:true});
  return {first,second,batch,weighed,issue,firstReturn,secondReturn,firstDraw,secondDraw,wireSent,order};
}

