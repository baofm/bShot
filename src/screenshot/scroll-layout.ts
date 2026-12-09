import type { Rect } from './geometry'

const gap = 10, margin = 8
export function intersects(a: Rect, b: Rect) {
  return a.x < b.x + b.width && a.x + a.width > b.x && a.y < b.y + b.height && a.y + a.height > b.y
}
export function monitorFor(rect: Rect, displays: Rect[]): Rect {
  return [...displays].sort((a,b) => overlap(b,rect)-overlap(a,rect))[0]!
}
function overlap(a: Rect,b: Rect) {
  return Math.max(0,Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x))*Math.max(0,Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y))
}
export function clampPanel(rect: Rect, monitor: Rect): Rect {
  const width=Math.min(rect.width,monitor.width-margin*2),height=Math.min(rect.height,monitor.height-margin*2)
  return {width,height,x:Math.max(monitor.x+margin,Math.min(monitor.x+monitor.width-width-margin,rect.x)),y:Math.max(monitor.y+margin,Math.min(monitor.y+monitor.height-height-margin,rect.y))}
}
export function scrollToolbar(selection: Rect, monitor: Rect, width: number, height: number): Rect {
  const bottom=selection.y+selection.height+gap,top=selection.y-height-gap
  return clampPanel({x:selection.x+selection.width-width,y:bottom+height<=monitor.y+monitor.height-margin?bottom:top>=monitor.y+margin?top:monitor.y+monitor.height-height-margin,width,height},monitor)
}
export function scrollPreview(selection: Rect, displays: Rect[], toolbar: Rect, width: number, height: number, horizontal: boolean): Rect {
  const preferred=monitorFor(selection,displays),ordered=[preferred,...displays.filter(d=>d!==preferred)]
  for(const screen of ordered) {
    const w=Math.min(width,screen.width-margin*2),h=Math.min(height,screen.height-margin*2)
    const side=[{x:selection.x+selection.width+gap,y:selection.y+selection.height-h},{x:selection.x-w-gap,y:selection.y+selection.height-h}]
    const ends=[{x:selection.x+selection.width-w,y:selection.y-h-gap},{x:selection.x+selection.width-w,y:selection.y+selection.height+gap}]
    for(const point of horizontal?[...ends,...side]:[...side,...ends]) {
      const candidate=clampPanel({...point,width:w,height:h},screen)
      if(!intersects(candidate,selection)&&!intersects(candidate,toolbar))return candidate
    }
  }
  // Full-screen selections have no free outside area. The native capture
  // exclusion keeps floating controls out of the sampled pixels.
  const candidate=clampPanel({x:preferred.x+preferred.width-width-margin,y:preferred.y+margin,width,height},preferred)
  if(intersects(candidate,toolbar))candidate.height=Math.max(40,toolbar.y-candidate.y-gap)
  return clampPanel(candidate,preferred)
}
export function scrollPopup(toolbar: Rect, monitor: Rect, width=230,height=190): Rect {
  return scrollToolbar(toolbar,monitor,width,height)
}
