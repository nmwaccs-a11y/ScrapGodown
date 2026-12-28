import { useEffect, useLayoutEffect, useRef, useState } from 'react';

/** Keep the last value on screen while its exit transition plays. */
export function useLinger<T>(value:T|null|undefined|false|'',ms:number):[T|undefined,boolean] {
  const last=useRef<T|undefined>(undefined);
  const present=Boolean(value);
  const [gone,setGone]=useState(!present);
  if(present)last.current=value as T;
  useEffect(()=>{
    if(present){setGone(false);return;}
    const timer=setTimeout(()=>{setGone(true);last.current=undefined;},ms);
    return()=>clearTimeout(timer);
  },[present,ms]);
  return [present||!gone?last.current:undefined,!present];
}

/** Move one pressed well to the selected button. The first placement and any resize are immediate. */
export function useWell<T extends HTMLElement>(selected:string) {
  const track=useRef<T>(null);
  const well=useRef<HTMLSpanElement>(null);
  const placed=useRef('');
  useLayoutEffect(()=>{
    const root=track.current,mark=well.current;
    if(!root||!mark)return;
    const place=(slide:boolean)=>{
      const button=root.querySelector<HTMLElement>('[data-well="'+selected+'"]');
      if(!button){mark.style.opacity='0';return;}
      const outer=root.getBoundingClientRect(),box=button.getBoundingClientRect();
      mark.style.transition=slide?'':'none';
      mark.style.opacity='1';
      mark.style.width=box.width+'px';
      mark.style.height=box.height+'px';
      mark.style.transform='translate('+(box.left-outer.left+root.scrollLeft)+'px,'+(box.top-outer.top+root.scrollTop)+'px)';
      if(!slide){void mark.offsetWidth;mark.style.transition='';}
    };
    const moved=placed.current!==''&&placed.current!==selected;
    place(moved);
    placed.current=selected;
    if(root.scrollWidth>root.clientWidth){
      const button=root.querySelector<HTMLElement>('[data-well="'+selected+'"]');
      if(button)root.scrollTo({left:button.offsetLeft-(root.clientWidth-button.offsetWidth)/2,
        behavior:moved&&!matchMedia('(prefers-reduced-motion:reduce)').matches?'smooth':'auto'});
    }
    let size=root.clientWidth+'/'+root.clientHeight;
    const observer=new ResizeObserver(()=>{
      const next=root.clientWidth+'/'+root.clientHeight;
      if(next!==size){size=next;place(false);}
    });
    observer.observe(root);
    return()=>observer.disconnect();
  },[selected]);
  return {track,well};
}

/** Stop the page behind a sheet from scrolling without shifting it when the scrollbar goes away. */
export function useScrollLock(locked:boolean) {
  useLayoutEffect(()=>{
    if(!locked)return;
    const root=document.documentElement;
    root.style.setProperty('--scrollbar',window.innerWidth-root.clientWidth+'px');
    root.dataset.locked='true';
    return()=>{delete root.dataset.locked;root.style.removeProperty('--scrollbar');};
  },[locked]);
}
