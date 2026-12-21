function browse(db){
 const table=()=>db.transaction('messages').objectStore('messages')
 function bounds({from,to}){
  return [from?Date.parse(from+'T00:00:00'):-Infinity,to?Date.parse(to+'T23:59:59.999'):Infinity]
 }
 return {
  async health(){
   const t=table()
   const [messages,...counts]=await Promise.all([t.count(),...['timeline','client','signature','shop','period'].map(name=>t.index(name).count())].map(read))
   return {messages,healthy:counts.every(n=>n===messages)}
  },
  customers(filter,after){
   const {shop,query=''}=filter
   const [start,end]=bounds(filter)
   const ids=[]
   const range=IDBKeyRange.bound(after?[shop,after,[]]:[shop],[shop,[]])
   const index=table().index('timeline')
   const finish=async next=>{
    const previews=await Promise.all(ids.map(async id=>{
     const range=IDBKeyRange.bound([shop,id,start],[shop,id,end])
     const cursor=await read(index.openCursor(range,'prev'))
     const row=cursor?.value
     return {id,text:(row?.content||'附件').slice(0,80),stamp:row?.stamp}
    }))
    return {ids,next,previews}
   }
   const q=query?index.openCursor(range):index.openKeyCursor(range)
   return new Promise((resolve,reject)=>{
    q.onerror=()=>reject(q.error)
    q.onsuccess=()=>{
     if(filter.signal?.aborted)return reject(filter.signal.reason)
     const c=q.result
     if(!c)return resolve(finish())
     const [,id,stamp]=c.key
     if(stamp<start)return c.continue([shop,id,start])
     if(stamp<=end){
      if(query&&!id.includes(query)&&!c.value.sender.includes(query)&&!c.value.account.includes(query))return c.continue()
      if(ids.length===50)return resolve(finish(ids.at(-1)))
      ids.push(id)
     }
     c.continue([shop,id,[]])
    }
   })
  },
  async timeline(filter,id,offset=0,evidence){
   const [start,end]=bounds(filter)
   const key=t=>[filter.shop,id,t]
   const index=table().index('timeline')
   const range=IDBKeyRange.bound(key(start),key(end))
   const count=read(index.count(range))
   if(evidence){
    const stamp=evidence.stamp
    const [before,same]=await Promise.all([
     stamp===start?0:read(index.count(IDBKeyRange.bound(key(start),key(stamp),false,true))),
     read(index.getAll(key(stamp)))
    ])
    const i=same.findIndex(r=>r.signature===evidence.signature)
    if(i<0)throw Error('证据已失效')
    offset=Math.floor((before+i)/50)*50
   }
   const total=await count
   const items=[]
   if(offset<total)await new Promise((resolve,reject)=>{
    const q=table().index('timeline').openCursor(range)
    let skip=offset
    q.onerror=()=>reject(q.error)
    q.onsuccess=()=>{
     if(filter.signal?.aborted)return reject(filter.signal.reason)
     const c=q.result
     if(!c)return resolve()
     if(skip){c.advance(skip);skip=0;return}
     items.push(c.value)
     if(items.length===50)return resolve()
     c.continue()
    }
   })
   return {items,total,offset}
  }
 }
}
