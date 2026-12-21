const qualityCaches=new WeakMap()

async function scanShop(db,shop,names=[],words=[],from='',to='',progress=()=>{}){
 const start=from?Date.parse(from+'T00:00:00'):-Infinity
 const end=to?Date.parse(to+'T23:59:59.999'):Infinity
 const period=IDBKeyRange.bound([shop,start],[shop,end])
 const table=()=>db.transaction('messages').objectStore('messages')
 const size=10000
 const source=table()
 const [last,latest]=await Promise.all([
  read(source.index('period').openKeyCursor(period,'prev')),
  read(source.openKeyCursor(null,'prev'))
 ])
 const horizon=last?.key[1]
 const cache=qualityCaches.get(db)||new Map()
 qualityCaches.set(db,cache)
 const job={days:new Map(),messageCount:0,cachedMessages:0,checkedSessions:0,findings:[],reviews:{},background:true}
 const agents=new Map()
 async function processBatch(records){
  if(!records.length)return
  const digest=createHash('sha256').update(JSON.stringify([shop,names,words]))
  for(const r of records){
   digest.update(JSON.stringify([r.signature,r.account]))
   const d=new Date(r.stamp)
   const day=[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')
   job.days.set(day,(job.days.get(day)||0)+1)
  }
  const key=digest.digest('hex')
  let batch=cache.get(key)
  if(!batch||batch.dependsOnTime&&batch.horizon!==horizon){
   batch=await backgroundScan({records,names,words,horizon})
   batch.horizon=horizon
   // Cap retained summaries even when every message triggers an alert.
   if(batch.findings.length+batch.staff.length<=500){
    cache.set(key,batch)
    if(cache.size>128)cache.delete(cache.keys().next().value)
   }
  }else job.cachedMessages+=records.length
  for(const f of batch.findings){
   const {recordIndex,...finding}=f
   const {consumerId,signature,stamp}=records[recordIndex]
   job.findings.push({...finding,consumerId,signature,stamp,
    issue:f.issue.replace(/ · 会话 (\d+) · /,(_,n)=>' · 会话 '+(job.checkedSessions+Number(n))+' · ')})
  }
  job.checkedSessions+=batch.checkedSessions
  for(const row of batch.staff){
   if(!agents.has(row.name))agents.set(row.name,{...row})
   else{
    const combined=agents.get(row.name)
    for(const stat of ['sessions','checks','late','seconds','replies'])combined[stat]+=row[stat]
   }
  }
  job.messageCount+=records.length
  progress(job.messageCount)
 }
 if(last){
  const narrow=from||to?await read(table().index('period').getAll(period,size+1)):null
  if(narrow&&narrow.length<=size)await processBatch(narrow)
  else{
   // The final customer may continue beyond the page. Read it again on the next page.
   let lower=[shop]
   while(true){
    const range=IDBKeyRange.bound(lower,[shop,[]])
    let rows=await read(table().index('timeline').getAll(range,size+1))
    const more=rows.length>size
    if(more){
     const id=rows[size].consumerId
     if(rows[0].consumerId===id){
      const customer=IDBKeyRange.bound([shop,id,start],[shop,id,end])
      rows=await read(table().index('timeline').getAll(customer))
      lower=[shop,id,[]]
     }else{
      rows=rows.slice(0,rows.findIndex(r=>r.consumerId===id))
      lower=[shop,id]
     }
    }
    await processBatch(rows.filter(r=>r.stamp>=start&&r.stamp<=end))
    if(!more)break
   }
  }
 }
 job.staff=Array.from(agents.values(),row=>({...row,average:row.replies?Math.round(row.seconds/row.replies):null,rate:row.checks?Math.round(row.late*1000/row.checks)/10:null}))
 job.reviewIds=job.findings.map(f=>JSON.stringify([f.shop,f.agent,f.category,f.topic,f.messageKeys]))
 const tx=db.transaction(['messages','reviews'])
 const rows=tx.objectStore('messages')
 const reviews=tx.objectStore('reviews')
 // Keep only a small number of review requests in flight, even on a noisy shop.
 let next=0
 const finished=new Promise((resolve,reject)=>{
  tx.oncomplete=resolve
  tx.onabort=()=>reject(tx.error||Error('复核读取中断'))
 })
 function readNext(){
  const i=next++
  if(i>=job.reviewIds.length)return
  const key=job.reviewIds[i]
  const q=reviews.get(key)
  q.onsuccess=()=>{
   job.reviews[key]={decision:q.result,category:job.findings[i].category}
   readNext()
  }
 }
 for(let i=0;i<64;i++)readNext()
 // Imports only append and removal always covers the entire shop.
 const [final,tail]=await Promise.all([
  read(rows.openKeyCursor(null,'prev')),read(rows.index('period').openKeyCursor(period,'prev')),finished
 ])
 if(final?.primaryKey!==latest?.primaryKey||tail?.primaryKey!==last?.primaryKey)throw Error('质检期间数据变化，请重新质检')
 job.scores=scoreStaff(job,job.reviews)
 return job
}

