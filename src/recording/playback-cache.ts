export interface DisposableFrame { close(): void }

// A bounded look-ahead queue. Seeking invalidates queued work; an older decode
// can finish safely but must never replace the requested frame or leak a bitmap.
export class FrameCache<T extends DisposableFrame> {
  private values=new Map<number,T>()
  private pending=new Set<number>()
  private wanted:number[]=[]
  private generation=0
  private running=0
  private disposed=false
  readonly capacity:number
  private decode:(index:number)=>Promise<T>
  private changed:()=>void
  private failed:(error:unknown)=>void
  private concurrency:number
  constructor(capacity:number,decode:(index:number)=>Promise<T>,changed:()=>void,failed:(error:unknown)=>void,concurrency=3){
    this.capacity=capacity;this.decode=decode;this.changed=changed;this.failed=failed;this.concurrency=concurrency
  }
  get(index:number){return this.values.get(index)}
  get size(){return this.values.size}
  plan(indices:number[]){
    if(this.disposed)return
    this.wanted=[...new Set(indices)].slice(0,this.capacity)
    const keep=new Set(this.wanted)
    for(const [index,value] of this.values)if(!keep.has(index)){value.close();this.values.delete(index)}
    this.pump()
  }
  reset(){this.generation++;this.wanted=[];this.pending.clear();for(const value of this.values.values())value.close();this.values.clear()}
  dispose(){this.disposed=true;this.reset()}
  private pump(){
    if(this.disposed)return
    while(this.running<this.concurrency){
      const index=this.wanted.find(i=>!this.values.has(i)&&!this.pending.has(i));if(index===undefined)return
      const generation=this.generation;this.pending.add(index);this.running++
      void this.decode(index).then(value=>{
        if(this.disposed||generation!==this.generation||!this.wanted.includes(index))value.close()
        else{this.values.set(index,value);this.changed()}
      }).catch(error=>{if(!this.disposed&&generation===this.generation){this.wanted=[];this.failed(error)}}).finally(()=>{
        this.running--;if(generation===this.generation)this.pending.delete(index);this.pump()
      })
    }
  }
}

export function frameAt<T extends {time:number}>(frames:T[],time:number):T|undefined {
  let low=0,high=frames.length
  while(low<high){const mid=(low+high)>>>1;if(frames[mid]!.time<=time)low=mid+1;else high=mid}
  return frames[Math.max(0,low-1)]
}
