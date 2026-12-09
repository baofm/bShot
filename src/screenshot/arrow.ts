export const arrowStyles = {
  straight: '直箭头', doubleStraight: '直双向箭头', open: '线条箭头', doubleOpen: '线条双向箭头',
  outline: '箭头轮廓', tapered: '箭头填充', dimension: '尺寸标注线', filled: '实心箭头',
  doubleFilled: '实心双向箭头', dimensionArrow: '尺寸标注箭头',
} as const
export type ArrowStyle = keyof typeof arrowStyles
type Point = [number, number]
interface Arrow {
  x: number; y: number; w: number; h: number; width: number
  arrowStyle?: ArrowStyle
  // The draggable point on the curve at t=0.5, measured from the tail.
  arrowBend?: Point
}
export function arrowMiddle(item: Arrow): Point {
  const [dx, dy] = item.arrowBend ?? [item.w / 2, item.h / 2]
  return [item.x + dx, item.y + dy]
}

// SVG and Canvas consume the same paths, including the head tangents on a curve.
export function arrowPaths(item: Arrow) {
  const { x, y, w, h, width } = item
  const style = item.arrowStyle ?? 'filled'
  const end: Point = [x + w, y + h]
  const [mx, my] = arrowMiddle(item)
  const cx = 2 * mx - x - w / 2, cy = 2 * my - y - h / 2
  const chord = Math.hypot(w,h)
  const startLength = Math.hypot(cx-x, cy-y), endLength = Math.hypot(end[0]-cx, end[1]-cy)
  const forward = Math.atan2(h,w)
  const startAngle = startLength ? Math.atan2(cy-y,cx-x) : forward
  const endAngle = endLength ? Math.atan2(end[1]-cy,end[0]-cx) : forward
  const double = ['doubleStraight','doubleFilled','doubleOpen','dimensionArrow'].includes(style)
  const size = Math.min((startLength + endLength) / (double ? 2 : 1), Math.max(12,width*4))
  const strokeWidth = style === 'dimension' ? width : Math.min(width, size/3)
  let shaft = item.arrowBend ? `M${x},${y} Q${cx},${cy} ${end}` : `M${x},${y} L${end}`
  let filled = '', solid = '', outline = ''
  function offset(p: Point, angle: number, along: number, across: number): Point {
    return [p[0]+along*Math.cos(angle)-across*Math.sin(angle), p[1]+along*Math.sin(angle)+across*Math.cos(angle)]
  }
  function head(tip: Point, angle: number) {
    const back = -size * Math.cos(.45), half = size * Math.sin(.45)
    const triangle = `M${offset(tip,angle,back,-half)} L${tip} L${offset(tip,angle,back,half)}`
    if (style === 'open' || style === 'doubleOpen') solid += triangle
    else {
      const notch = style === 'straight' || style === 'doubleStraight' ? ` L${offset(tip,angle,back*.66,0)}` : ''
      filled += triangle + notch + ' Z'
    }
  }
  function cap(p: Point, angle: number) {
    const half = Math.max(4,width*2)
    return `M${offset(p,angle,0,-half)} L${offset(p,angle,0,half)}`
  }
  if (style === 'outline' || style === 'tapered') {
    // Split the quadratic at the neck so the widening shaft follows the bend
    // and both shoulders join the head, even for very short arrows.
    const t = 1 - Math.min(.45, size / (2*endLength || chord || 1))
    const q: Point = [x+(cx-x)*t,y+(cy-y)*t]
    const tangent: Point = [(1-t)*(cx-x)+t*(end[0]-cx),(1-t)*(cy-y)+t*(end[1]-cy)]
    const neck: Point = [q[0]+t*tangent[0],q[1]+t*tangent[1]]
    const angle = Math.atan2(tangent[1],tangent[0])
    const half = Math.min(size/5,width*.8)
    const contour = `M${x},${y} Q${offset(q,startAngle,0,-half/2)} ${offset(neck,angle,0,-half)} L${offset(neck,angle,0,-size*.45)} L${end} L${offset(neck,angle,0,size*.45)} L${offset(neck,angle,0,half)} Q${offset(q,startAngle,0,half/2)} ${x},${y} Z`
    shaft = ''
    if (style === 'outline') outline = contour
    else filled = contour
  } else {
    if (style !== 'dimension') {
      // The rounded shaft cap must stop inside the head, including on dashed
      // curves. Shorten the shaft only so the tips and editing handles stay put.
      const inset = style === 'open' || style === 'doubleOpen' ? strokeWidth/2 : size*.52
      function onCurve(a: number, b: number): Point {
        const u = (1-a)*(1-b), v = a*(1-b) + b*(1-a), z = a*b
        return [u*x + v*cx + z*end[0], u*y + v*cy + z*end[1]]
      }
      function trim(fromEnd: boolean) {
        if (!item.arrowBend) return Math.min(.5, inset/(chord || 1))
        let lo = 0, hi = .5
        const tip = fromEnd ? end : [x,y]
        for (let i=0; i<16; i++) {
          const mid = (lo+hi)/2, t = fromEnd ? 1-mid : mid
          const p = onCurve(t,t)
          if (Math.hypot(p[0]-tip[0],p[1]-tip[1]) < inset) lo = mid
          else hi = mid
        }
        return hi
      }
      const a = double ? trim(false) : 0, b = 1-trim(true)
      shaft = a >= b ? '' : `M${onCurve(a,a)} ` + (item.arrowBend ? `Q${onCurve(a,b)} ` : 'L') + onCurve(b,b)
      head(end,endAngle)
    }
    if (double) head([x,y],startAngle+Math.PI)
    if (style === 'dimension' || style === 'dimensionArrow') solid += cap([x,y],startAngle) + cap(end,endAngle)
  }
  return { shaft, solid, filled, outline, strokeWidth }
}
