import { useId } from 'react';
import type { Account } from './model';

// Small relief drawings follow the same upper-left light as the controls.
export function MaterialSymbol({account}:{account:Account}){
  const id=useId();
  const metal='url(#'+id+')';
  const face='#f5f5f5',side='#9e9e9e',ink='#303030';
  const rods=account==='godown_sarya';
  return <svg className="material-symbol" viewBox="0 0 72 52" fill={metal} stroke={ink} strokeWidth="1.8" strokeLinejoin="round" strokeLinecap="round" aria-hidden="true">
    <defs><linearGradient id={id} x1="0" y1="0" x2=".4" y2="1">
      <stop stopColor="#fff"/><stop offset=".52" stopColor="#d9d9d9"/><stop offset="1" stopColor="#959595"/>
    </linearGradient></defs>
    {account==='scrap'&&<g>
      <path d="M15 25 13 14l7-2 3 9 7-14 7 3-3 11 12-7 7 2 3 9"/>
      <path d="m26 25 2-9 12 4 1 5m3-3 4-14 9 3-5 14" fill={face}/>
      <path d="m9 23 43 1-5 20H15z"/><path d="m52 24 11-5-6 19-10 6z" fill={side}/>
      <path d="m9 23 43 1 11-5M21 30l2 8m7-8 1 8m9-8-1 8" fill="none"/>
    </g>}
    {account==='furnace_scrap'&&<g>
      <path d="M17 25h38l-4 17H21Z"/><path d="M13 22h46v5H13zM23 42h26v3H23z" fill={side}/>
      <path d="M27 22c-4-4-3-9 1-13 0 5 3 5 4 6 4-3 6-7 5-12 7 4 6 11 8 12l3-5c3 5 2 9-2 12z" fill={face}/>
      <path d="M34 22q-1-3 3-7l3 7m-13 9 1 7m8-7v7m9-7-1 7"/>
    </g>}
    {(account==='godown_danda'||rods)&&<g>
      {(rods?[[12,36],[21,39],[30,42],[17,30],[26,33],[22,24]]:[[14,34],[27,39],[21,25]]).map(([x,y])=>{
        const r=rods?4.3:6.5;
        return <g key={x} transform={'translate('+x+' '+y+') rotate(-26)'}>
          <path d={`M0 ${-r}H37a${r} ${r} 0 0 1 0 ${2*r}H0Z`}/>
          <ellipse rx={r*.83} ry={r} fill={side}/>
          <path d="M8 -2h26" stroke={face} strokeWidth="1.2"/>
          {rods&&[10,16,22,28,34].map(x=><path key={x} d={`M${x} -3l-3 6`} strokeWidth="1.1"/>)}
        </g>
      })}
    </g>}
    {account==='mill_danda'&&<g>
      <path d="M7 12h36v23H7zM43 20h12l9 10v8H43z"/>
      <path d="M48 24h6l5 6H48zM7 34h36v4H7z" fill={ink}/>
      {[14,20,26,32,38].map(x=><path key={x} d={`M${x} 17v12`} strokeWidth="1.3"/>)}
      {[18,51].map(x=><g key={x}><circle cx={x} cy="39" r="6" fill={ink}/><circle cx={x} cy="39" r="2.5" fill={face} stroke="none"/></g>)}
    </g>}
    {account==='finished_wire'&&<g>
      <ellipse cx="36" cy="38" rx="21" ry="7"/>
      <path d="M19 13h34v23c0 8-34 8-34 0Z"/>
      {[17,21,25,29,33,36].map(y=><path key={y} d={`M19 ${y}c0 8 34 8 34 0`} fill="none" strokeWidth="1.35"/>)}
      <ellipse cx="36" cy="14" rx="21" ry="8"/><ellipse cx="36" cy="13" rx="8" ry="3.3" fill={ink}/>
      <path d="M51 32c11 1 2 10 15 10" fill="none"/>
    </g>}
  </svg>;
}
