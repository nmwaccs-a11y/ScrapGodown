import assert from 'node:assert/strict';
import { test } from 'node:test';
import { DESKTOP_RAIL_QUERY, RAIL_PREFERENCE_KEY, readRailPreference, writeRailPreference } from '../src/rail-preference.ts';

const memory=(value)=> {
  const entries=new Map(value===undefined?[]:[[RAIL_PREFERENCE_KEY,value]]);
  return {entries,access:()=>({getItem:key=>entries.get(key)??null,setItem:(key,next)=>entries.set(key,next)})};
};

test('desktop starts expanded if the saved rail preference is absent or invalid',()=>{
  assert.equal(DESKTOP_RAIL_QUERY,'(min-width: 861px)');
  assert.equal(readRailPreference(memory(undefined).access),false);
  assert.equal(readRailPreference(memory('arbitrary').access),false);
});

test('desktop can save compact and then expanded without changing other local values',()=>{
  const {entries,access}=memory(undefined);
  entries.set('unrelated','keep');
  writeRailPreference(true,access);
  assert.equal(readRailPreference(access),true);
  writeRailPreference(false,access);
  assert.equal(readRailPreference(access),false);
  assert.deepEqual([...entries], [['unrelated','keep'],[RAIL_PREFERENCE_KEY,'expanded']]);
});

test('blocked browser storage does not prevent operating the rail',()=>{
  const noAccess=()=>{throw new Error('Access denied');};
  const noWrites=()=>({getItem:()=>null,setItem:()=>{throw new Error('Quota exceeded');}});
  assert.equal(readRailPreference(noAccess),false);
  assert.doesNotThrow(()=>writeRailPreference(true,noWrites));
  assert.doesNotThrow(()=>writeRailPreference(true,noAccess));
});
