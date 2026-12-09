export interface Edit {start:number;end:number;speed:number;cursor:boolean;clicks:boolean;keys:boolean;letters:boolean;cursorSize:number;effectSize:number;color:string}
export interface PreviewFrame {index:number;time:number;cursor:[number,number]|null}
export type InputEvent={kind:'click';time:number;x:number;y:number;button:number}|{kind:'key';time:number;label:string;plain:boolean}

export function recentEvents(events:InputEvent[],time:number,start:number){
  const from=Math.max(start,time-1.4)
  return events.filter(event=>event.time>=from&&event.time<=time)
}
let cursor:Path2D|undefined
// Same sizes, colors and lifetimes as recording/effects.rs (the export renderer).
// Preview effects stay on the canvas so a style edit never decodes the frame again.
export function drawEffects(ctx:CanvasRenderingContext2D,frame:PreviewFrame,events:InputEvent[],time:number,edit:Edit,width:number,height:number){
  const recent=recentEvents(events,time,edit.start)
  ctx.save()
  if(edit.clicks)for(const event of recent){
    if(event.kind!=='click'||time-event.time>.65)continue
    const age=(time-event.time)/.65,color=event.button===2?'#f59e0b':edit.color
    ctx.beginPath();ctx.arc(event.x,event.y,edit.effectSize*(.4+age),0,Math.PI*2)
    ctx.globalAlpha=(1-age)*.18;ctx.fillStyle=color;ctx.fill()
    ctx.globalAlpha=1-age;ctx.strokeStyle=color;ctx.lineWidth=3;ctx.stroke()
  }
  ctx.globalAlpha=1
  if(edit.cursor&&frame.cursor){
    cursor??=new Path2D('M0 0L0 22L6 16L11 26L15 24L10 14L19 14Z')
    ctx.save();ctx.translate(...frame.cursor);ctx.scale(edit.cursorSize/24,edit.cursorSize/24)
    ctx.fillStyle='white';ctx.strokeStyle='#17202d';ctx.lineWidth=1.5;ctx.lineJoin='round';ctx.fill(cursor);ctx.stroke(cursor);ctx.restore()
  }
  if(edit.keys){
    const label=recent.filter((e):e is Extract<InputEvent,{kind:'key'}>=>e.kind==='key'&&(!e.plain||edit.letters)).slice(-3).map(e=>e.label).join('   ')
    if(label){
      const font=Math.min(40,Math.max(12,edit.effectSize*.65)),w=Math.min(width-8,Array.from(label).length*font*.7+32),x=(width-w)/2,y=Math.max(0,height-font-36)
      ctx.beginPath();ctx.roundRect(x,y,w,font+20,8);ctx.fillStyle='rgba(17,24,39,.88)';ctx.fill()
      ctx.font=`${font}px "Segoe UI",Arial`;ctx.textAlign='center';ctx.textBaseline='alphabetic';ctx.fillStyle='white';ctx.fillText(label,width/2,y+font+6)
    }
  }
  ctx.restore()
}
