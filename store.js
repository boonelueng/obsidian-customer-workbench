async function openStore(id){
 const req=indexedDB.open('customer-workbench:'+id,3)
 req.onupgradeneeded=()=>{
  if(!req.result.objectStoreNames.contains('settings'))req.result.createObjectStore('settings')
  if(req.result.objectStoreNames.contains('messages')){
   const old=req.transaction.objectStore('messages')
   old.createIndex('period',['shop','stamp'])
   const q=old.openCursor()
   q.onsuccess=()=>{
    const cursor=q.result
    if(!cursor)return
    cursor.update({...cursor.value,stamp:Date.parse(cursor.value.time)})
    cursor.continue()
   }
   return
  }
  req.result.createObjectStore('reviews')
  const messages=req.result.createObjectStore('messages',{autoIncrement:true})
  messages.createIndex('period',['shop','stamp'])
  messages.createIndex('signature','signature',{unique:true})
  messages.createIndex('shop','shop')
  messages.createIndex('client',['shop','consumerId'])
 }
 const db=await new Promise((resolve,reject)=>{
  req.onsuccess=()=>resolve(req.result)
  req.onerror=()=>reject(req.error)
 })
 db.onversionchange=()=>db.close()
 const table=name=>db.transaction(name).objectStore(name)
 return {
  async config(shop){
   return await read(table('settings').get(shop))||{names:[],words:[]}
  },
  configure(shop,value){
   return write(db,'settings',tx=>tx.objectStore('settings').put(value,shop))
  },
  ...archives(db),
  close:()=>db.close(),
  async import(text,fallback,onlyNew=false){
   let rows
   try{
    rows=/^[\s\uFEFF]*[\[{]/.test(text)?parseJsonRows(JSON.parse(text.trim())):parseCSV(text)
   }catch{throw Error('文件格式错误')}
   const {ix}=mapColumns(rows[0])
   const {ok,bad}=normalizeRowsWithMap(rows,ix,fallback)
   if(!ok.length||bad.length||rows.some(row=>row.length!==rows[0].length||row.some(v=>v!=null&&(typeof v==='object'||typeof v==='number'&&!Number.isSafeInteger(v))))||
     ok.some(r=>!r.shop||!r.sender||!validMessageTime(r.time)||!(r.content.trim()||r.file)))
     throw Error('请检查店铺、客户ID、发送方、时间和内容或附件，整批未导入')
   const unique=new Map(ok.map(r=>[createHash('sha256').update(buildRecordSig(r)).digest('hex'),r]))
   return new Promise((resolve,reject)=>{
    const tx=db.transaction(['messages','settings'],'readwrite')
    let added=0
    tx.oncomplete=()=>resolve(added)
    tx.onabort=()=>reject(tx.error)
    const table=tx.objectStore('messages')
    if(onlyNew){
     for(const shop of new Set(ok.map(r=>r.shop))){
      for(const q of [table.index('shop').getKey(shop),tx.objectStore('settings').getKey(shop)]){
       q.onsuccess=()=>{if(q.result!==undefined)tx.abort()}
      }
     }
    }
    const entries=unique.entries()
    // Bound outstanding IDB requests without splitting the atomic import.
    function next(){
     const item=entries.next()
     if(item.done)return
     const [key,r]=item.value
     const check=table.index('signature').getKey(key)
     check.onsuccess=()=>{
      if(check.result===undefined){table.add({...r,stamp:Date.parse(r.time),signature:key});added++}
      next()
     }
    }
    for(let n=0;n<128;n++)next()
   })
  },
  async shops(){
   const configured=await read(table("settings").getAllKeys())
   return new Promise((resolve,reject)=>{
    const names=[]
    const q=db.transaction('messages').objectStore('messages').index('shop').openKeyCursor(null,'nextunique')
    q.onerror=()=>reject(q.error)
    q.onsuccess=()=>{
     if(!q.result)return resolve([...new Set(names.concat(configured))].sort())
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
  async inspect(shop,names,words,from='',to=''){
   const settings=await this.config(shop)
   names??=settings.names
   words??=settings.words
   const start=from?Date.parse(from+'T00:00:00'):-Infinity
   const end=to?Date.parse(to+'T23:59:59.999'):Infinity
   const range=IDBKeyRange.bound([shop,start],[shop,end])
   const records=await read(table('messages').index('period').getAll(range))
   const job=await backgroundScan({records,names,words})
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





function write(db,stores,run){
 return new Promise((resolve,reject)=>{
  const tx=db.transaction(stores,'readwrite')
  tx.oncomplete=()=>resolve()
  tx.onabort=()=>reject(tx.error||Error('事务取消'))
  try{run(tx)}catch(e){tx.abort();reject(e)}
 })
}
function read(q){
 return new Promise((resolve,reject)=>{
  q.onsuccess=()=>resolve(q.result)
  q.onerror=()=>reject(q.error)
 })
}
function backgroundScan(input){
 return new Promise((resolve,reject)=>{
  if(typeof globalThis.Worker==='function'){
   const url=URL.createObjectURL(new Blob([workerCode],{type:'text/javascript'}))
   let worker
   try{
    worker=new globalThis.Worker(url)
    const finish=()=>{worker.terminate();URL.revokeObjectURL(url)}
    worker.onmessage=e=>{finish();resolve(e.data)}
    worker.onerror=()=>{finish();reject(Error('后台质检失败'))}
    worker.postMessage(input)
   }catch(e){worker?.terminate();URL.revokeObjectURL(url);reject(e)}
   return
  }
  const {Worker}=require('worker_threads')
  const worker=new Worker(workerCode,{eval:true})
  worker.once('message',resolve)
  worker.once('error',reject)
  worker.once('exit',code=>{if(code)reject(Error('质检中断'))})
  worker.postMessage(input)
 })
}
function validMessageTime(value){
 const parts=/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T]|$)/.exec(value)
 if(!parts||!Number.isFinite(Date.parse(value)))return false
 const [,year,month,day]=parts.map(Number)
 return month>=1&&month<=12&&day>=1&&day<=new Date(year,month,0).getDate()
}
