import {test} from 'node:test'
import assert from 'node:assert/strict'
import {FrameCache,frameAt} from '../src/recording/playback-cache.ts'
import {recentEvents} from '../src/recording/playback-effects.ts'
const flush=()=>new Promise(resolve=>setImmediate(resolve))

test('playback prefetch stays bounded and disposes decoded frames after seeking and teardown',async()=>{
  const requests=[],closed=[],errors=[]
  const cache=new FrameCache(3,index=>new Promise(resolve=>requests.push({index,resolve})),()=>{},e=>errors.push(e),2)
  cache.plan([0,1,2,3,4]);assert.deepEqual(requests.map(r=>r.index),[0,1])
  cache.reset();cache.plan([100,101,102])
  for(const request of requests.slice())request.resolve({close:()=>closed.push(request.index)})
  await flush();assert.deepEqual(closed,[0,1]);assert.deepEqual(requests.slice(2).map(r=>r.index),[100,101])
  requests[2].resolve({close:()=>closed.push(100)});requests[3].resolve({close:()=>closed.push(101)});await flush()
  requests[4].resolve({close:()=>closed.push(102)});await flush();assert.equal(cache.size,3)
  cache.plan([101,102,103]);assert.ok(closed.includes(100));assert.equal(cache.size,2)
  cache.dispose();requests[5].resolve({close:()=>closed.push(103)});await flush()
  assert.equal(cache.size,0);assert.deepEqual(closed.sort((a,b)=>a-b),[0,1,100,101,102,103]);assert.deepEqual(errors,[])
})
test('playback read errors stop the queue instead of retrying indefinitely',async()=>{
  const errors=[],read=[]
  const cache=new FrameCache(3,async index=>{read.push(index);throw Error('missing frame')},()=>{},e=>errors.push(e),1)
  cache.plan([0,1,2]);await flush();assert.deepEqual(read,[0]);assert.equal(errors.length,1);cache.dispose()
})
test('playback timestamps select the same frame as export across gaps, seeks and end',()=>{
  const frames=[{time:0,index:0},{time:.016,index:1},{time:.1,index:2},{time:.2,index:3}]
  assert.equal(frameAt(frames,.099).index,1);assert.equal(frameAt(frames,.1).index,2)
  assert.equal(frameAt(frames,1).index,3);assert.equal(frameAt(frames,0).index,0);assert.equal(frameAt([],0),undefined)
})
test('preview effects exclude trimmed input and expire key/click events',()=>{
  const events=[{kind:'key',time:0,label:'A',plain:true},{kind:'click',time:1,x:0,y:0,button:1},{kind:'key',time:2,label:'Ctrl+A',plain:false}]
  assert.deepEqual(recentEvents(events,1.2,0),events.slice(0,2))
  assert.deepEqual(recentEvents(events,2.1,1.1),events.slice(2))
  assert.deepEqual(recentEvents(events,4,0),[])
})
