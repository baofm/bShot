import { readdir,readFile } from 'node:fs/promises'
import { join } from 'node:path'

export const pause = ms => new Promise(resolve=>setTimeout(resolve,ms))
export async function until(action,description,timeout=20000) {
  const began=Date.now()
  while(Date.now()-began<timeout) {
    const value=await action()
    if(value)return value
    await pause(50)
  }
  throw new Error(`超时：${description}`)
}
async function ports(directory,depth=0) {
  if(depth>6)return []
  let entries
  try {entries=await readdir(directory,{withFileTypes:true})}
  catch(error){if(error.code==='ENOENT')return [];throw error}
  const result=[]
  for(const entry of entries) {
    if(entry.name==='DevToolsActivePort')result.push(join(directory,entry.name))
    else if(entry.isDirectory())result.push(...await ports(join(directory,entry.name),depth+1))
  }
  return result
}
export async function targets(directories) {
  const result=[]
  for(const directory of directories)for(const path of await ports(directory)) {
    let contents
    try { contents=await readFile(path,'utf8') }
    catch(error) { if(['ENOENT','EBUSY'].includes(error.code))continue;throw error }
    const port=Number(contents.split('\n')[0])
    if(!port)continue
    try {result.push(...await(await fetch(`http://127.0.0.1:${port}/json/list`)).json())}
    // A retiring browser may close an existing keep-alive connection while
    // discovery polls its old DevTools port during shutdown/restart.
    catch(error){if(!['ECONNREFUSED','ECONNRESET','UND_ERR_SOCKET'].includes(error.cause?.code))throw error}
  }
  return result
}
export async function connect(target) {
  const socket=new WebSocket(target.webSocketDebuggerUrl)
  await new Promise((resolve,reject)=>{
    socket.addEventListener('open',resolve,{once:true})
    socket.addEventListener('error',reject,{once:true})
  })
  let serial=0
  const pending=new Map()
  socket.addEventListener('message',event=>{
    const value=JSON.parse(event.data)
    const request=pending.get(value.id)
    if(!request)return
    pending.delete(value.id);clearTimeout(request.timer)
    value.error?request.reject(new Error(value.error.message)):request.resolve(value.result)
  })
  const send=(method,params={},timeout=20000)=>new Promise((resolve,reject)=>{
    const id=++serial
    const timer=setTimeout(()=>{pending.delete(id);reject(new Error(`CDP 超时：${method}`))},timeout)
    pending.set(id,{resolve,reject,timer});socket.send(JSON.stringify({id,method,params}))
  })
  const evaluate=async expression=>{
    const result=await send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true})
    if(result.exceptionDetails) {
      const exception = result.exceptionDetails.exception
      const value = exception?.value
      const error = new Error(value?.message ?? exception?.description ?? String(value ?? result.exceptionDetails.text))
      if (typeof value?.code === 'string') error.code = value.code
      throw error
    }
    return result.result.value
  }
  const close = () => {
    for (const request of pending.values()) {
      clearTimeout(request.timer)
      request.reject(new Error('CDP connection closed'))
    }
    pending.clear()
    socket.close()
  }
  socket.addEventListener('close', close, { once: true })
  const invoke = async (command, args = {}) => {
    // CDP exceptionDetails may keep a rejected object only as an objectId.
    // Resolve the outcome in the page so structured IPC errors cross by value.
    const result = await evaluate(`window.__TAURI_INTERNALS__.invoke(${JSON.stringify(command)},${JSON.stringify(args)}).then(value=>({ok:true,value}),error=>({ok:false,error}))`)
    if (result.ok) return result.value
    const error = new Error(result.error?.message ?? String(result.error))
    if (typeof result.error?.code === 'string') error.code = result.error.code
    throw error
  }
  return {socket,send,evaluate,close,invoke}
}
