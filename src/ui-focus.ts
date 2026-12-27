import { useEffect, useRef } from 'react';

const selectors='a[href],button,input:not([type="hidden"]),select,textarea,summary,[tabindex]';

/** Keep keyboard focus inside a sheet or drawer and restore it after dismissal. */
export function useFocusSurface<T extends HTMLElement>(open:boolean,dismiss:()=>void) {
  const ref=useRef<T>(null);
  const close=useRef(dismiss);
  useEffect(()=>{close.current=dismiss;},[dismiss]);
  useEffect(()=>{
    const el=ref.current;
    if(!open||!el)return;
    const active=document.activeElement;
    const previous=active instanceof HTMLElement?active:null;
    const focusable=()=>Array.from(el.querySelectorAll<HTMLElement>(selectors)).filter(node=>
      node.tabIndex>=0&&!node.matches(':disabled')&&node.getClientRects().length>0);
    (el.querySelector<HTMLElement>('[data-initial-focus]:not(:disabled)')??focusable()[0]??el).focus({preventScroll:true});
    const handleKey=(event:KeyboardEvent)=>{
      if(event.key==='Escape'){
        if(el.querySelector(':is(select:open)'))return;
        event.preventDefault();event.stopPropagation();close.current();return;
      }
      if(event.key!=='Tab')return;
      const items=focusable();
      const first=items[0], last=items[items.length-1], current=document.activeElement;
      if(!first||!last){event.preventDefault();el.focus({preventScroll:true});return;}
      if(!el.contains(current)||current===el||(event.shiftKey&&current===first)||(!event.shiftKey&&current===last)){
        event.preventDefault();
        (event.shiftKey?last:first).focus({preventScroll:true});
      }
    };
    document.addEventListener('keydown',handleKey,true);
    return ()=>{
      document.removeEventListener('keydown',handleKey,true);
      queueMicrotask(()=>{
        const current=document.activeElement;
        if(current!==document.body&&current!==null&&current.isConnected&&!el.contains(current))return;
        if(previous?.isConnected&&previous.getClientRects().length&&getComputedStyle(previous).visibility!=='hidden')previous.focus({preventScroll:true});
        else document.getElementById('workspace-content')?.focus({preventScroll:true});
      });
    };
  },[open]);
  return ref;
}
