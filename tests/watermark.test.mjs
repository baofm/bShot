import { test } from 'node:test'
import assert from 'node:assert/strict'
import { defaultWatermark, normalizeWatermark, resolveWatermark, watermarkAnchor, loadWatermarkPreferences, saveWatermarkPreferences } from '../src/screenshot/watermark.ts'
import { AnnotationHistory, beforeChange } from '../src/screenshot/annotation-history.ts'

test('time templates expand at edit time, preserve literal dollars and support multiline', () => {
  const date=new Date(2026,11,4,13,5,9)
  assert.equal(resolveWatermark('内部使用\n$yyyy-MM-dd HH:mm:ss$ / $hh:mm AP$ / $20$ / $',date),'内部使用\n2026-12-04 13:05:09 / 01:05 PM / $20$ / $')
  assert.equal(resolveWatermark('$HH:mm:ss$',new Date(2026,0,1,0,0,0)),'00:00:00')
})
test('all fixed anchors stay inside normal and tiny images', () => {
  const expected={topLeft:[18,18],topCenter:[250,18],topRight:[482,18],bottomLeft:[18,242],bottomCenter:[250,242],bottomRight:[482,242],center:[250,130]}
  for(const [position,[x,y]] of Object.entries(expected)) assert.deepEqual(watermarkAnchor(position,600,300,100,40,18),{x,y})
  assert.deepEqual(watermarkAnchor('bottomRight',12,8,12,8,80),{x:0,y:0})
})
test('stored preferences are normalized, bounded and preserve unrelated options', () => {
  let raw='null'
  globalThis.localStorage={getItem:()=>raw,setItem:(_,value)=>raw=value}
  assert.deepEqual(loadWatermarkPreferences().style,defaultWatermark)
  raw=JSON.stringify({auto:true,timeFormat:'date',style:{content:'🐈'.repeat(1100),size:900,opacity:NaN,position:'bogus',family:'\n'}})
  const prefs=loadWatermarkPreferences()
  assert.equal([...prefs.style.content].length,1024); assert.equal(prefs.style.size,80);assert.equal(prefs.style.opacity,30)
  assert.equal(prefs.style.position,'tile');assert.equal(prefs.style.family,'Microsoft YaHei')
  saveWatermarkPreferences({style:{...defaultWatermark,content:'private'}})
  assert.equal(loadWatermarkPreferences().auto,true);assert.equal(loadWatermarkPreferences().timeFormat,'date')
  assert.equal(normalizeWatermark(null).size,18)
  raw='{broken'; assert.equal(loadWatermarkPreferences().auto,false)
  delete globalThis.localStorage
})
test('one watermark undo restores resolved text and style; cancel keeps redo intact', () => {
  const history=new AnnotationHistory()
  let objects=[{id:'wm',kind:'watermark',x:0,y:0,w:0,h:0,color:'#ffffff',width:1,text:'2026-12-04',points:[],watermark:{...defaultWatermark,content:'$yyyy-MM-dd$'}}]
  const before=beforeChange(objects,'wm')
  objects[0].watermark.size=36;objects[0].text='2026-12-05'
  history.commit(before,objects)
  objects=history.step(objects)
  assert.equal(objects[0].watermark.size,18);assert.equal(objects[0].text,'2026-12-04')
  const cancel=beforeChange(objects,'wm')
  objects[0].watermark.content='preview';objects=cancel
  assert.equal(history.redo.length,1);assert.equal(objects[0].watermark.content,'$yyyy-MM-dd$')
  objects=history.step(objects,true)
  assert.equal(objects[0].watermark.size,36);assert.equal(objects[0].text,'2026-12-05')
  const clear=beforeChange(objects);objects=[];history.commit(clear,objects)
  assert.equal(history.step(objects)[0].watermark.size,36)
})
