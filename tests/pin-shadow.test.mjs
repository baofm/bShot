import {test} from 'node:test'
import assert from 'node:assert/strict'
import {defaultPinShadow,pinShadowPaint,pinShadowMargin} from '../src/screenshot/pin-shadow.ts'

test('pin shadow keeps corners consistent, center transparent and size independent of strength',()=>{
  const style=defaultPinShadow()
  const pixel=(paint,x,y)=>Array.from(paint.data.slice((y*paint.width+x)*4,(y*paint.width+x+1)*4))
  const off=pinShadowPaint({...style,enabled:false})
  assert.ok(off.data.every((v,i)=>i%4!==3||v===0))
  const active=pinShadowPaint(style),inactive=pinShadowPaint(style,false)
  assert.deepEqual(pixel(active,active.extent,active.extent-1).slice(0,3),[51,136,255])
  assert.deepEqual(pixel(inactive,inactive.extent,inactive.extent-1).slice(0,3),[255,255,255])
  assert.ok(pixel(inactive,inactive.extent,inactive.extent-1)[3]>0)
  assert.ok(pixel(inactive,inactive.extent,inactive.extent-1)[3]<pixel(active,active.extent,active.extent-1)[3],'inactive shadow is softer than the selected glow')
  for(const size of [1,12,30])for(const strength of [1,30,50]) {
    const paint=pinShadowPaint({...style,size,strength}),m=paint.extent
    assert.equal(m,Math.ceil(size*1.5),'size is independent of strength')
    assert.ok(m<pinShadowMargin,'largest shadow fits without clipping')
    assert.equal(pixel(paint,m,m)[3],0,'image interior stays transparent')
    for(let y=0;y<paint.width;y++)for(let x=0;x<paint.width;x++) {
      const alpha=pixel(paint,x,y)[3]
      assert.equal(alpha,pixel(paint,paint.width-1-x,y)[3],'horizontal symmetry')
      assert.equal(alpha,pixel(paint,x,paint.width-1-y)[3],'vertical symmetry')
      if(!x||!y||x===paint.width-1||y===paint.width-1)assert.equal(alpha,0,'outer edge fades to transparent')
    }
  }
})
