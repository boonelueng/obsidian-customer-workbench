async function openStore(id){
 const req=indexedDB.open('customer-workbench:'+id,1)
 req.onupgradeneeded=()=>{
  req.result.createObjectStore('reviews')
  const messages=req.result.createObjectStore('messages',{autoIncrement:true})
  messages.createIndex('signature','signature',{unique:true})
  messages.createIndex('shop','shop')
  messages.createIndex('client',['shop','consumerId'])
 }
 const db=await new Promise((resolve,reject)=>{
  req.onsuccess=()=>resolve(req.result)
  req.onerror=()=>reject(req.error)
 })
 return {
  close:()=>db.close(),
  async import(text,fallback){
   let rows
   try{
    rows=/^[\s\uFEFF]*[\[{]/.test(text)?parseJsonRows(JSON.parse(text.trim())):parseCSV(text)
   }catch{throw Error('文件格式错误')}
   const {ix}=mapColumns(rows[0])
   const {ok,bad}=normalizeRowsWithMap(rows,ix,fallback)
   if(!ok.length||bad.length||rows.some(row=>row.length!==rows[0].length||row.some(v=>v!=null&&(typeof v==='object'||typeof v==='number'&&!Number.isSafeInteger(v))))||
     ok.some(r=>!r.shop||!r.sender||!Number.isFinite(Date.parse(r.time))||!(r.content.trim()||r.file)))
     throw Error('请检查店铺、客户ID、发送方、时间和内容或附件，整批未导入')
   const unique=new Map(ok.map(r=>[createHash('sha256').update(buildRecordSig(r)).digest('hex'),r]))
   return new Promise((resolve,reject)=>{
    const tx=db.transaction('messages','readwrite')
    let added=0
    tx.oncomplete=()=>resolve(added)
    tx.onabort=()=>reject(tx.error)
    const table=tx.objectStore('messages')
    for(const [key,r] of unique){
     const check=table.index('signature').getKey(key)
     check.onsuccess=()=>{
      if(check.result===undefined){table.add({...r,signature:key});added++}
     }
    }
   })
  },
  shops(){
   return new Promise((resolve,reject)=>{
    const names=[]
    const q=db.transaction('messages').objectStore('messages').index('shop').openKeyCursor(null,'nextunique')
    q.onerror=()=>reject(q.error)
    q.onsuccess=()=>{
     if(!q.result)return resolve(names)
     names.push(q.result.key)
     q.result.continue()
    }
   })
  },
  review(key,decision){
   return new Promise((resolve,reject)=>{
    const tx=db.transaction('reviews','readwrite')
    tx.objectStore('reviews').put(decision,key)
    tx.oncomplete=()=>resolve()
    tx.onabort=()=>reject(tx.error)
   })
  },
  async inspect(shop,names=[],words=[],from='',to=''){
   const records=(await this.rows(shop)).filter(r=>{
    const day=new Date(r.time).toLocaleDateString('sv-SE')
    return (!from||day>=from)&&(!to||day<=to)
   })
   const job=scanOfflineQuality(records,new Set(records),{gapMinutes:30,words,signature:buildRecordSig,staffNames:names})
   job.reviewIds=job.findings.map(f=>JSON.stringify([f.shop,f.agent,f.category,f.topic,f.messageKeys]))
   const reviews={}
   await new Promise((resolve,reject)=>{
    const tx=db.transaction('reviews')
    tx.oncomplete=()=>resolve()
    tx.onabort=()=>reject(tx.error)
    job.reviewIds.forEach((key,i)=>{
     const q=tx.objectStore('reviews').get(key)
     q.onsuccess=()=>reviews[key]={decision:q.result,category:job.findings[i].category}
    })
   })
   return {...job,records,reviews,scores:scoreStaff(job,reviews)}
  },
  rows(shop,id){
   return new Promise((resolve,reject)=>{
    const table=db.transaction('messages').objectStore('messages')
    const q=id?table.index('client').getAll([shop,id]):table.index('shop').getAll(shop)
    q.onsuccess=()=>resolve(q.result.sort((a,b)=>Date.parse(a.time)-Date.parse(b.time)))
    q.onerror=()=>reject(q.error)
   })
  }
 }
}





