export interface PinShadow { enabled: boolean; size: number; strength: number; color: string }
export const defaultPinShadow = (): PinShadow => ({ enabled:true, size:12, strength:30, color:'#3388ff' })
// Keep this physical margin in sync with image_preview::MARGIN.
export const pinShadowMargin = 48

// Use the same falloff along every edge and around each corner. Blurring a
// rectangle fades twice at its corners, leaving them noticeably weaker.
export function pinShadowPaint(value: PinShadow, selected = true) {
  const strength=Math.max(1,Math.min(50,value.strength))
  const color=/^#[\da-f]{6}$/i.test(value.color) ? value.color : '#3388ff'
  const rgb=parseInt(color.slice(1),16), channels=selected ? [rgb>>16,(rgb>>8)&255,rgb&255] : [255,255,255]
  const alpha=selected ? .22+strength*.011 : (.35+strength*.013)*.5
  const falloff=Math.max(1,Math.min(30,value.size ?? 12))*1.5
  const extent=Math.ceil(falloff),width=extent*2+1,data=new Uint8ClampedArray(width*width*4)
  // A single nine-slice texture avoids fractional CSS seams. Its central
  // pixel is transparent; the edge strips stretch while corners stay round.
  for(let y=0;y<width;y++)for(let x=0;x<width;x++) {
    const dx=Math.max(Math.abs(x-extent)-.5,0),dy=Math.max(Math.abs(y-extent)-.5,0)
    if(!dx&&!dy)continue
    const t=Math.min(1,Math.hypot(dx,dy)/falloff),offset=(y*width+x)*4
    data.set(channels,offset)
    data[offset+3]=value.enabled ? 255*alpha*.5*(1-t)**3 : 0
  }
  return {extent,width,data}
}
