import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { displayKg } from './model.ts';
import type { ReportView } from './operation-report';

export function ledgerPdf(report:ReportView) {
  const pdf=new jsPDF({orientation:'landscape',unit:'pt',format:'a4',compress:true,putOnlyUsedFonts:true});
  const width=pdf.internal.pageSize.getWidth();
  const height=pdf.internal.pageSize.getHeight();
  const margin=38;
  const inner=width-margin*2;
  const dark:[number,number,number]=[20,20,20];
  const muted:[number,number,number]=[78,78,78];
  // Standard PDF fonts support Western text. Normalize punctuation commonly copied into account names.
  const clean=(line:string)=>line.replace(/[—–]/g,'-').replaceAll('·',' | ').replace(/[‘’]/g,"'").replace(/[“”]/g,'"');
  function header(continued:boolean) {
    pdf.setFillColor(...dark);pdf.rect(0,0,width,11,'F');
    pdf.setFont('helvetica','bold').setFontSize(10).setTextColor(...muted);
    pdf.text('SCRAP GODOWN & MILL  /  '+report.title.toUpperCase(),margin,37);
    const dates=(report.from?report.from+' to ':'Through ')+report.through+'  |  PKT';
    if(continued) {
      pdf.setFont('helvetica','normal').setFontSize(9);
      pdf.text(dates,width-margin,37,{align:'right'});
      const label=pdf.splitTextToSize(clean(report.name),inner);
      pdf.text(label,margin,51);
      return 59+label.length*11;
    }
    pdf.setFont('helvetica','bold').setFontSize(report.name.length>60?16:23).setTextColor(...dark);
    const lines=pdf.splitTextToSize(clean(report.name),inner);
    pdf.text(lines,margin,65);
    const after=64+lines.length*27;
    pdf.setFont('helvetica','normal').setFontSize(10).setTextColor(...muted);
    pdf.text(dates,margin,after);
    return after+14;
  }
  let y=header(false);
  const cards=report.cards;
  const gap=9;
  const columns=cards.length>5?Math.ceil(cards.length/2):cards.length;
  const cardWidth=(inner-(columns-1)*gap)/columns;
  cards.forEach(({label,kg},index)=>{
    const x=margin+index%columns*(cardWidth+gap);
    const top=y+Math.floor(index/columns)*59;
    pdf.setFillColor(242,242,242);pdf.roundedRect(x,top,cardWidth,51,6,6,'F');
    pdf.setFont('helvetica','normal').setFontSize(9).setTextColor(...muted);pdf.text(label,x+11,top+16);
    const value=displayKg(kg)+' kg';
    pdf.setFont('helvetica','bold').setFontSize(15).setTextColor(...dark);
    pdf.setFontSize(Math.min(15,15*(cardWidth-22)/pdf.getTextWidth(value)));
    pdf.text(value,x+11,top+38);
  });
  y+=66+(Math.ceil(cards.length/columns)-1)*59;
  pdf.setFont('helvetica','normal').setFontSize(9).setTextColor(...muted);
  const result=report.difference==null?'':report.difference===0?'Weights reconcile. ':'Weight difference found. ';
  const notes=pdf.splitTextToSize(result+clean(report.note),inner);
  pdf.text(notes,margin,y);
  const table=report.table;
  const widths=table.widths;
  const continuationTop=59+pdf.splitTextToSize(clean(report.name),inner).length*11;
  const columnStyles=Object.fromEntries(widths.map((cellWidth,index)=>[index,{
    cellWidth:cellWidth*inner/766,halign:index>=table.numericStart?'right' as const:'left' as const,
  }]));
  autoTable(pdf,{
    startY:y+notes.length*11+8,
    margin:{top:continuationTop,bottom:43,left:margin,right:margin},
    head:[table.headings],
    body:table.rows.length?table.rows.map(row=>row.cells.map(lines=>lines.map(clean).join('\n'))):
      [[{content:'No activity in this date range.',colSpan:table.headings.length}]],
    theme:'striped',showHead:'everyPage',rowPageBreak:'avoid',columnStyles,
    styles:{font:'helvetica',fontSize:9,cellPadding:7,overflow:'linebreak',valign:'middle',textColor:[30,30,30]},
    headStyles:{fillColor:dark,textColor:[255,255,255],fontStyle:'bold'},
    alternateRowStyles:{fillColor:245},
    willDrawPage:data=>{if(data.pageNumber>1)header(true);},
    didParseCell:data=>{
      if(data.column.index<table.numericStart)return;
      data.cell.styles.halign='right';
      if(data.section==='body'){
        const available=widths[data.column.index]-15;
        const actual=pdf.getStringUnitWidth(data.cell.text[0])*9;
        if(actual>available)data.cell.styles.fontSize=9*available/actual;
      }
    },
  });
  const pages=pdf.getNumberOfPages();
  for(let index=1;index<=pages;index++) {
    pdf.setPage(index);
    pdf.setDrawColor(220);pdf.line(margin,height-33,width-margin,height-33);
    pdf.setFont('helvetica','normal').setFontSize(8).setTextColor(...muted);
    pdf.text('Weights shown in kilograms  |  Asia/Karachi',margin,height-20);
    pdf.text(index+' / '+pages,width-margin,height-20,{align:'right'});
  }
  return pdf;
}
