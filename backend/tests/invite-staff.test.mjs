import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHandler } from '../supabase/functions/invite-staff/handler.ts';

const origin='https://godown.example';
const settings={CUSTODY_APP_ORIGIN:origin+', http://localhost:5173',SUPABASE_URL:'https://db.example',
  SUPABASE_PUBLISHABLE_KEYS:'{"default":"public"}',SUPABASE_SECRET_KEYS:'{"default":"secret"}'};
function setup({role='admin',begin={data:null,error:null},invited={data:{user:{id:'new-id'}},error:null},env=settings}={}) {
  const calls=[];
  const handler=createHandler({env:name=>env[name],createClient:(url,key,options)=>({
    rpc:async(name,args)=>{calls.push([key,name,args,options.global?.headers.Authorization]);return name==='my_role'?{data:role,error:null}:begin;},
    auth:{admin:{inviteUserByEmail:async(email,options)=>{calls.push([key,'invite',email,options.redirectTo]);return invited;}}},
  })});
  const send=(body={email:' New@Example.com '},init={})=>handler(new Request('https://fn.example/invite-staff',{method:'POST',
    headers:{origin,authorization:'Bearer token',...init.headers},body:init.method?undefined:typeof body==='string'?body:JSON.stringify(body),...(init.method&&{method:init.method})}));
  return {calls,send};
}

test('an Admin invites with their own token first and the secret key last',async()=>{
  const {calls,send}=setup();
  const response=await send();
  assert.deepEqual([response.status,await response.json()],[200,{id:'new-id'}]);
  assert.equal(response.headers.get('access-control-allow-origin'),origin);
  assert.deepEqual(calls,[['public','my_role',undefined,'Bearer token'],['public','begin_staff_invite',{p_email:'new@example.com'},'Bearer token'],
    ['secret','invite','new@example.com',origin+'/?password=1']]);
});
test('everyone else is refused before the secret key is used',async()=>{
  for(const role of ['unloader',null]){
    const {calls,send}=setup({role});
    assert.equal((await send()).status,403);
    assert.ok(calls.every(([key])=>key==='public'));
  }
  const {calls,send}=setup();
  assert.equal((await send(undefined,{headers:{authorization:''}})).status,401);
  for(const bad of ['https://evil.example','null',origin+'.evil.example','']){
    const response=await send(undefined,{headers:{origin:bad}});
    assert.equal(response.status,403);
    assert.equal(response.headers.get('access-control-allow-origin'),null);
  }
  assert.equal((await setup({env:{...settings,CUSTODY_APP_ORIGIN:undefined}}).send()).status,403);
  assert.equal(calls.length,0);
});
test('invalid input, existing accounts and database refusals never send an email',async()=>{
  for(const [body,status] of [['{',400],['null',400],[{email:'nope'},400],[{email:['a@b.co']},400],['"'+'x'.repeat(2000)+'"',413]]){
    const {calls,send}=setup();
    assert.equal((await send(body)).status,status);
    assert.equal(calls.length,1);
  }
  const existing=setup({begin:{data:'old-id',error:null}});
  assert.deepEqual(await (await existing.send()).json(),{id:'old-id'});
  const limited=setup({begin:{data:null,error:{code:'P0001',message:'Too many invitations.'}}});
  assert.deepEqual(await (await limited.send()).json(),{error:'Too many invitations.'});
  const internal=setup({begin:{data:null,error:{code:'42P01',message:'relation secret_table missing'}}});
  assert.ok(!(await (await internal.send()).text()).includes('secret_table'));
  for(const {calls} of [existing,limited,internal])assert.ok(!calls.some(([,name])=>name==='invite'));
});
test('preflight and failed email delivery have safe responses',async()=>{
  assert.equal((await setup().send(null,{method:'OPTIONS'})).status,204);
  assert.equal((await setup().send(null,{method:'GET'})).status,405);
  const failed=await setup({invited:{data:{user:null},error:{message:'smtp password wrong'}}}).send();
  assert.equal(failed.status,502);
  assert.ok(!(await failed.text()).includes('smtp'));
});
