type RailStorage=Pick<Storage,'getItem'|'setItem'>;
type StorageAccess=()=>RailStorage;
export const DESKTOP_RAIL_QUERY='(min-width: 861px)';
export const RAIL_PREFERENCE_KEY='scrap-godown:desktop-rail-v1';
const local:StorageAccess=()=>globalThis.localStorage;

/** Read only this desktop layout preference, including when storage is denied. */
export function readRailPreference(access:StorageAccess=local):boolean {
  try{return access().getItem(RAIL_PREFERENCE_KEY)==='compact';}
  catch{return false;}
}

export function writeRailPreference(compact:boolean,access:StorageAccess=local):void {
  try{access().setItem(RAIL_PREFERENCE_KEY,compact?'compact':'expanded');}
  catch{/* The current session still keeps its selection. */}
}
