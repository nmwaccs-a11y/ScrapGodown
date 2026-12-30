import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { displayKg } from './model.ts';
import { cellTone, kgTone } from './tone.ts';
import type { Tone } from './tone';
import type { ReportView } from './operation-report';

export type Color=[number,number,number];
/** Text the standard PDF fonts can print. Anything else, such as an Urdu name, is drawn by the browser. */
export const printable=(line:string)=>/^[\x20-\x7e\xa0-\xff\n]*$/.test(line)||typeof document==='undefined';
/** Standard PDF fonts support Western text. Normalize punctuation commonly copied into names. */
export const clean=(line:string)=>line.replace(/[—–]/g,'-').replaceAll('·',' | ').replace(/[‘’]/g,"'").replace(/[“”]/g,'"');
const sharpness=4;
function brush(size:number,bold:boolean,color:Color) {
  const canvas=document.createElement('canvas');
  const context=canvas.getContext('2d')!;
  const style=()=>{
    context.font=(bold?'bold ':'')+size*sharpness+'px "Noto Naskh Arabic","Segoe UI",Tahoma,Arial,sans-serif';
    context.fillStyle='rgb('+color.join()+')';context.textBaseline='middle';context.textAlign='left';
  };
  style();
  return {canvas,context,style,width:(line:string)=>context.measureText(line).width/sharpness};
}
export function wrapDrawn(line:string,available:number,size:number,bold:boolean) {
  const {width}=brush(size,bold,[0,0,0]);
  return line.split('\n').flatMap(part=>{
    const lines:string[]=[];
    for(const word of part.split(' ')) {
      const joined=lines.length?lines[lines.length-1]+' '+word:word;
      if(lines.length&&width(joined)<=available)lines[lines.length-1]=joined;else lines.push(word);
    }
    return lines;
  });
}
/** Draws one line whose vertical middle is at `middle`, narrowed only if a single word is too long. */
export function drawLine(pdf:jsPDF,line:string,x:number,middle:number,available:number,size:number,bold:boolean,color:Color) {
  const {canvas,context,style,width}=brush(size,bold,color);
  const wide=width(line);
  if(!wide)return;
  const high=size*2;
  canvas.width=Math.ceil(wide*sharpness)+2;canvas.height=high*sharpness;style();
  context.fillText(line,1,canvas.height/2);
  const fit=Math.min(1,available/wide);
  pdf.addImage(canvas.toDataURL('image/png'),'PNG',x,middle-high*fit/2,wide*fit,high*fit,undefined,'FAST');
}

export function ledgerPdf(report:ReportView) {
  const pdf=new jsPDF({orientation:'landscape',unit:'pt',format:'a4',compress:true,putOnlyUsedFonts:true});
  const width=pdf.internal.pageSize.getWidth();
  const height=pdf.internal.pageSize.getHeight();
  const margin=38;
  const inner=width-margin*2;
  const dark:[number,number,number]=[20,20,20];
  const muted:[number,number,number]=[78,78,78];
  const tones:Record<Tone,[number,number,number]>={blue:[29,85,192],green:[23,105,58],red:[179,38,30]};
  const name=clean(report.name);
  const wrapName=(size:number,bold:boolean):string[]=>{
    pdf.setFont('helvetica',bold?'bold':'normal').setFontSize(size);
    return printable(name)?pdf.splitTextToSize(name,inner):wrapDrawn(name,inner,size,bold);
  };
  const writeName=(lines:string[],y:number,step:number,size:number,bold:boolean,color:Color)=>{
    if(printable(name))pdf.text(lines,margin,y);
    else lines.forEach((line,index)=>drawLine(pdf,line,margin,y+index*step-size*.35,inner,size,bold,color));
  };
  function header(continued:boolean) {
    pdf.setFillColor(...tones.blue);pdf.rect(0,0,width,11,'F');
    pdf.setFont('helvetica','bold').setFontSize(10).setTextColor(...muted);
    pdf.text('SCRAP GODOWN & MILL  /  '+report.title.toUpperCase(),margin,37);
    const dates=(report.from?report.from+' to ':'Through ')+report.through+'  |  PKT';
    if(continued) {
      pdf.setFont('helvetica','normal').setFontSize(9);
      pdf.text(dates,width-margin,37,{align:'right'});
      const label=wrapName(9,false);
      writeName(label,51,11,9,false,muted);
      return 59+label.length*11;
    }
    const size=report.name.length>60?16:23;
    const lines=wrapName(size,true);
    pdf.setTextColor(...dark);
    writeName(lines,65,size*1.15,size,true,dark);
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
  cards.forEach(({label,kg,tone},index)=>{
    const color=kgTone(tone,kg);
    const x=margin+index%columns*(cardWidth+gap);
    const top=y+Math.floor(index/columns)*59;
    pdf.setFillColor(242,242,242);pdf.roundedRect(x,top,cardWidth,51,6,6,'F');
    if(color){pdf.setFillColor(...tones[color]);pdf.roundedRect(x,top+10,3,31,1.5,1.5,'F');}
    pdf.setFont('helvetica','normal').setFontSize(9).setTextColor(...muted);pdf.text(label,x+11,top+16);
    const value=displayKg(kg)+' kg';
    pdf.setFont('helvetica','bold').setFontSize(15).setTextColor(...(color&&color!=='blue'?tones[color]:dark));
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
  const continuationTop=59+wrapName(9,false).length*11;
  const columnStyles=Object.fromEntries(widths.map((cellWidth,index)=>[index,{
    cellWidth:cellWidth*inner/766,halign:index>=table.numericStart?'right' as const:'left' as const,
  }]));
  const drawn=new Map<object,string[]>();
  autoTable(pdf,{
    startY:y+notes.length*11+8,
    margin:{top:continuationTop,bottom:43,left:margin,right:margin},
    head:[table.headings],
    body:table.rows.length?table.rows.map(row=>row.cells.map(lines=>lines.map(clean).join('\n'))):
      [[{content:'No activity in this date range.',colSpan:table.headings.length}]],
    theme:'striped',showHead:'everyPage',rowPageBreak:'avoid',columnStyles,
    styles:{font:'helvetica',fontSize:9,cellPadding:7,overflow:'linebreak',valign:'middle',textColor:[30,30,30]},
    headStyles:{fillColor:tones.blue,textColor:[255,255,255],fontStyle:'bold'},
    alternateRowStyles:{fillColor:245},
    willDrawPage:data=>{if(data.pageNumber>1)header(true);},
    didParseCell:data=>{
      const text=data.cell.text.join('\n');
      if(!printable(text)) {
        const lines=wrapDrawn(text,widths[data.column.index]*inner/766-14,9,false);
        drawn.set(data.cell,lines);
        // Blank lines keep the row as tall as the drawn text.
        data.cell.text=lines.map(()=>' ');
      }
      if(data.column.index<table.numericStart)return;
      data.cell.styles.halign='right';
      if(data.section==='body'){
        const color=cellTone(table.tones?.[data.column.index],data.cell.text[0]);
        if(color&&color!=='blue')data.cell.styles.textColor=tones[color];
        const available=widths[data.column.index]-15;
        const actual=pdf.getStringUnitWidth(data.cell.text[0])*9;
        if(actual>available)data.cell.styles.fontSize=9*available/actual;
      }
    },
    didDrawCell:({cell})=>{
      const lines=drawn.get(cell);if(!lines)return;
      const step=9*1.15;
      const first=cell.y+(cell.height-lines.length*step)/2+step/2;
      lines.forEach((line,index)=>drawLine(pdf,line,cell.x+7,first+index*step,cell.width-14,9,false,[30,30,30]));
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
