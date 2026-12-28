// The one place backend output meets frontend rendering: every report the
// database returns must fit the frontend's report views and PDF export.
import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import { openDatabase } from '../backend/tests/support/database.mjs';
import { asStaff, mill, reconcile, supplier } from '../backend/scripts/fixtures.mjs';

let db;
before(async()=>{db=await openDatabase();await reconcile(db);});
after(async()=>{await db?.close();});
const readAs=(role,text,args=[])=>asStaff(db,role,async tx=>(await tx.query(text,args)).rows);
const operationReport=async(kind,from,through)=>
  (await readAs('unloader','select public.operation_report($1,$2,$3) report',[kind,from,through]))[0].report;

test('every report renders as PDF, including empty ranges and all pages beyond 50 rows',async()=>{
  const {ledgerPdf}=await import('../frontend/src/ledger-pdf.ts');
  const {accountView,operationTitles,operationView}=await import('../frontend/src/operation-report.ts');
  const through='2100-01-01';
  async function check(view,key){
    const pdf=ledgerPdf(view);
    const data=Buffer.from(pdf.output('arraybuffer'));
    assert.match(data.subarray(0,8).toString(),/^%PDF-/);
    assert.equal(pdf.lastAutoTable.body.length,Math.max(view.table.rows.length,1));
    assert.ok(!JSON.stringify(view).includes('NaN'));
    assert.ok(view.cards.every(card=>Number.isFinite(card.kg)));
    if(process.env.CUSTODY_RENDER_SAMPLES==='yes'){
      const {mkdir,writeFile}=await import('node:fs/promises');
      await mkdir('tmp/pdfs',{recursive:true});
      await writeFile('tmp/pdfs/'+key+'.pdf',data);
    }
    return pdf;
  }
  for(const kind of Object.keys(operationTitles)){
    const view=operationView(await operationReport(kind,null,through));
    await check(view,kind);
    if(kind==='slips'){
      const original=view.table.rows[0];
      view.table.rows=Array.from({length:105},(_,i)=>({...original,cells:[['SCR-PAGE-'+(i+1)],...original.cells.slice(1)]}));
      const pdf=await check(view,'long');
      assert.ok(pdf.getNumberOfPages()>2);
      assert.equal(pdf.lastAutoTable.body.at(-1).cells[0].text[0],'SCR-PAGE-105');
    }
  }
  for(const [kind,id] of [['mill',mill],['supplier',supplier],['party','50000000-0000-4000-8000-000000000001']]){
    const [row]=await readAs('unloader',"select public.ledger_report($1,$2,'2024-01-01',$3) report",[kind,id,through]);
    const view=accountView(row.report);
    if(kind==='mill')assert.equal(view.table.rows.at(-1).cells.at(-1)[0],'0.000');
    await check(view,kind);
  }
  await check(operationView(await operationReport('production','2020-01-01','2020-01-01')),'empty');
});

