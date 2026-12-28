import { useEffect, useState } from 'react';
import { ArrowRight, Eye, EyeOff, HardHat, LoaderCircle, ShieldCheck, UserCog } from 'lucide-react';
import { createRoot } from 'react-dom/client';
import { connect, demo } from './backend';
import { errorMessage } from './model';
import type { Backend, Profile, Role } from './model';
import { Brand, Workspace, balanceAccounts } from './workspace';
import { MaterialSymbol } from './material-symbol';
import { ButtonSounds, SoundToggle } from './button-sounds';
import '@fontsource-variable/manrope';
import './style.css';
import './ui-shell.css';
import './ui-controls.css';
import './ui-motion.css';

const stageNames=['Scrap','Furnace','Danda','Mill','Sarya','Wire No. 8'];

function App() {
  const params = new URLSearchParams(location.search);
  const [mode,setMode] = useState(params.has('password')||/type=(invite|recovery)/.test(location.hash)?'password':'login');
  const [api,setApi] = useState<Backend>();
  const [user,setUser] = useState<Profile>();
  const [busy,setBusy] = useState(true);
  const [show,setShow] = useState(false);
  const [error,setError] = useState('');
  const [message,setMessage] = useState('');
  const [email,setEmail] = useState('');
  const [password,setPassword] = useState('');

  async function loadUser(backend: Backend, id: string) {
    const [profile] = await backend.list<Profile>('staff',{filters:[{column:'id',value:id}]});
    if (!profile?.active) {
      await backend.logout();
      throw new Error('Your staff access is inactive or awaiting administrator assignment.');
    }
    setUser(profile);
  }
  useEffect(()=>{
    connect().then(async backend=>{
      setApi(backend);
      const id=await backend.user();
      if(id&&mode!=='password')await loadUser(backend,id);
    }).catch(e=>setError(errorMessage(e))).finally(()=>setBusy(false));
  },[]);
  useEffect(()=>{
    if(!api||!user)return;
    const check=()=>{void api.list<Profile>('staff',{filters:[{column:'id',value:user.id}]}).then(([profile])=>{
      if(!profile?.active){setUser(undefined);setError('Your staff access is inactive.');void api.logout().catch(()=>{});}
      else if(JSON.stringify(profile)!==JSON.stringify(user))setUser(profile);
    }).catch(()=>{});};
    const interval=setInterval(check,30000);
    return()=>clearInterval(interval);
  },[api,user]);

  async function signIn(authenticate: (backend: Backend) => Promise<string>) {
    if(!api)return;
    setBusy(true);setError('');setMessage('');
    try { await loadUser(api,await authenticate(api));setPassword(''); }
    catch(e){setError(errorMessage(e));}
    finally{setBusy(false);}
  }
  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if(mode==='login'){await signIn(backend=>backend.login(email.trim(),password));return;}
    if(!api)return;
    setBusy(true);setError('');setMessage('');
    try {
      if(mode==='reset'&&api.resetPassword){
        await api.resetPassword(email.trim());setMode('login');setMessage('If this address is registered, a reset link will be sent.');
      }
      if(mode==='password'&&api.setPassword) {
        if(password.length<12)throw new Error('Use at least 12 characters.');
        await api.setPassword(password);
        const id=await api.user();if(!id)throw new Error('Your password link has expired.');
        history.replaceState(null,'',location.pathname);setMode('login');setPassword('');await loadUser(api,id);
      }
    }catch(e){setError(errorMessage(e));}
    finally{setBusy(false);}
  }
  async function logout() {
    if(!api)return;
    try{await api.logout();setUser(undefined);setEmail('');setPassword('');setError('');setMessage('');}
    catch(e){setUser(undefined);setError(errorMessage(e));}
  }
  if(api&&user)return <Workspace key={user.id+user.role} api={api} user={user} onLogout={()=>void logout()}/>;
  return <main className="auth-layout">
    <section className="auth-story" aria-label="About this workspace"><Brand/>
      <p className="auth-lead">Track scrap, mill handoffs, and finished wire across your operation.</p>
      <ol className="stage-line">{balanceAccounts.map((account,index)=><li key={account}><MaterialSymbol account={account}/><span>{stageNames[index]}</span></li>)}</ol>
    </section>
    <section className="auth-form-side" aria-labelledby="signin-title"><div className="auth-brand"><Brand/></div>
      <div className="signin">
        <div className="signin-heading">
          <h1 id="signin-title">{mode==='password'?'Set your password':mode==='reset'?'Reset your password':'Sign in'}</h1>
          <SoundToggle compact/>
        </div>
        <p>{mode==='password'?'Choose a password for your staff account.':mode==='reset'?'Use the email address on your staff account.':'Use your staff account to open the workspace.'}</p>
        <form onSubmit={submit} className="auth-fields" aria-busy={busy}>
          {mode!=='password'&&<label className="field"><span>Email address</span><input value={email} onChange={e=>setEmail(e.target.value)} required type="email" name="email" autoComplete="username" spellCheck={false} placeholder="staff@example.com"/></label>}
          {mode!=='reset'&&<label className="field"><span>Password</span><div className="password-input"><input value={password} onChange={e=>setPassword(e.target.value)} required name="password" type={show?'text':'password'} autoComplete={mode==='password'?'new-password':'current-password'} placeholder="Enter password"/>
            <button className="icon-button" type="button" onClick={()=>setShow(!show)} aria-label={show?'Hide password':'Show password'}>{show?<EyeOff size={19}/>:<Eye size={19}/>}</button></div></label>}
          {error&&<p className="notice" role="alert">{error}</p>}{message&&<p className="notice" role="status">{message}</p>}
          <button className="button primary sign-in-button" type="submit" disabled={busy||!api}>{busy?<><LoaderCircle size={18} className="spin"/> Connecting…</>:
            mode==='login'?'Sign in':mode==='reset'?'Send reset link':'Save password'}{!busy&&<ArrowRight size={18} aria-hidden="true"/>}</button>
          {api?.resetPassword&&mode==='login'&&<button type="button" className="link-button" onClick={()=>{setMode('reset');setError('');}}>Forgot password?</button>}
          {mode==='reset'&&<button type="button" className="link-button" onClick={()=>{setMode('login');setError('');}}>Back to sign in</button>}
        </form>
        {demo&&api?.demoLogin&&<div className="demo-selector"><p>Try the demo</p>
          <small>Choose a role to explore sample data.</small><div>{([['unloader','Scrap Unloader'],['admin','Admin']] as [Role,string][]).map(([role,label])=>
            <button key={role} disabled={busy||!api} type="button" onClick={()=>void signIn(backend=>backend.demoLogin!(role))}>
              {role==='admin'?<UserCog size={18} aria-hidden="true"/>:<HardHat size={18} aria-hidden="true"/>}{label}</button>)}</div></div>}
      </div>
      <footer><ShieldCheck size={15}/> Staff accounts are provisioned by an administrator.</footer>
    </section>
  </main>;
}
createRoot(document.getElementById('root')!).render(<ButtonSounds><App/></ButtonSounds>);

