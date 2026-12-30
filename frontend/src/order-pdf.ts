import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { clean, drawLine, printable, wrapDrawn } from './ledger-pdf.ts';
import type { Color } from './ledger-pdf';
import { displayKg, pkDate, purityName, statusNames } from './model.ts';
import type { Doc } from './model';

const dark:Color=[20,20,20],muted:Color=[78,78,78],blue:Color=[29,85,192],green:Color=[23,105,58],red:Color=[179,38,30];

/** One PO on A4. Wire already sent on it is listed below the order, with what is left. */
export function poPdf(doc:Doc,sales:Doc[]) {
  const pdf=new jsPDF({unit:'pt',format:'a4',compress:true,putOnlyUsedFonts:true});
  const width=pdf.internal.pageSize.getWidth(),height=pdf.internal.pageSize.getHeight();
  const margin=44,inner=width-margin*2;
  const {data}=doc;
  /** Writes text at a baseline and returns the baseline after it. */
  function write(line:string,x:number,y:number,size:number,available:number,{bold=false,color=dark}={}) {
    const text=clean(line);
    pdf.setFont('helvetica',bold?'bold':'normal').setFontSize(size).setTextColor(...color);
    const lines:string[]=printable(text)?pdf.splitTextToSize(text,available):wrapDrawn(text,available,size,bold);
    lines.forEach((part,index)=>{
      const at=y+index*size*1.3;
      if(printable(text))pdf.text(part,x,at);
      else drawLine(pdf,part,x,at-size*.35,available,size,bold,color);
    });
    return y+lines.length*size*1.3;
  }
  pdf.setFillColor(...blue);pdf.rect(0,0,width,11,'F');
  write('SCRAP GODOWN & MILL',margin,48,10,inner,{bold:true,color:muted});
  write('Purchase order',margin,80,26,300,{bold:true});
  pdf.setFont('helvetica','bold').setFontSize(15).setTextColor(...blue).text(doc.number,width-margin,66,{align:'right'});
  pdf.setFont('helvetica','normal').setFontSize(10).setTextColor(...muted)
    .text(pkDate(doc.occurred_at)+'  |  '+statusNames[doc.status],width-margin,83,{align:'right'});
  const half=(inner-24)/2,right=margin+half+24;
  write('BUYER',margin,120,8.5,half,{bold:true,color:muted});
  let y=write(String(data.supplier??data.party),margin,137,14,half,{bold:true});
  if(data.buyer_ref)y=write('Their PO number: '+String(data.buyer_ref),margin,y+1,10,half,{color:muted});
  write('SELLER',right,120,8.5,half,{bold:true,color:muted});
  write('Scrap Godown & Mill',right,137,14,half,{bold:true});

  const table=(startY:number,head:string[],body:string[][],color:Color)=>{
    autoTable(pdf,{startY,head:[head],body,theme:'striped',margin:{left:margin,right:margin,top:44,bottom:60},rowPageBreak:'avoid',
      styles:{font:'helvetica',fontSize:10,cellPadding:8,textColor:dark,overflow:'linebreak'},alternateRowStyles:{fillColor:245},
      headStyles:{fillColor:color,textColor:[255,255,255],fontStyle:'bold'},columnStyles:{[head.length-1]:{halign:'right'}},
      didParseCell:cell=>{if(cell.column.index===head.length-1)cell.cell.styles.halign='right';}});
    return (pdf as jsPDF & {lastAutoTable:{finalY:number}}).lastAutoTable.finalY;
  };
  const room=(needed:number)=>{if(y+needed>height-60){pdf.addPage();y=60;}};
  y=table(y+16,['Item','Purity','Weight ordered (kg)'],[['Wire No. 8',purityName(data.purity),displayKg(data.kg)]],blue);
  if(sales.length) {
    const left=Number(data.kg)-Number(data.sent);
    y+=32;room(90);
    write('Sent so far',margin,y,13,inner,{bold:true});
    y=table(y+10,['Document','Date','Vehicle','Weight sent (kg)'],[...sales].sort((a,b)=>a.occurred_at<b.occurred_at?-1:1)
      .map(sale=>[sale.number,pkDate(sale.occurred_at),printable(clean(String(sale.data.reference)))?clean(String(sale.data.reference)):'-',displayKg(sale.data.kg)]),green);
    y+=22;room(40);
    pdf.setFont('helvetica','bold').setFontSize(11).setTextColor(...green).text('Total sent: '+displayKg(data.sent)+' kg',width-margin,y,{align:'right'});
    y+=17;
    pdf.setTextColor(...(left<0?red:blue)).text(left<0?'Extra sent: '+displayKg(-left)+' kg':
      'Left to send: '+displayKg(doc.status==='closed'?0:left)+' kg',width-margin,y,{align:'right'});
  }
  if(String(data.notes??'').trim()) {
    y+=32;room(60);
    write('NOTES',margin,y,8.5,inner,{bold:true,color:muted});
    y=write(String(data.notes),margin,y+16,10,inner);
  }
  y=Math.max(y+80,height-125);if(y>height-70){pdf.addPage();y=height-125;}
  pdf.setDrawColor(150);
  ([['For the buyer',margin],['For Scrap Godown & Mill',right]] as const).forEach(([label,x])=>{
    pdf.line(x,y,x+half,y);write(label,x,y+15,9,half,{color:muted});
  });
  const pages=pdf.getNumberOfPages();
  for(let page=1;page<=pages;page++) {
    pdf.setPage(page);pdf.setFont('helvetica','normal').setFontSize(8).setTextColor(...muted);
    pdf.text(doc.number,margin,height-24);pdf.text(page+' / '+pages,width-margin,height-24,{align:'right'});
  }
  return pdf;
}
