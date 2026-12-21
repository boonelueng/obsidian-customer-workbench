const {test}=require('node:test')
const assert=require('node:assert/strict')
const fs=require('fs')
require('fake-indexeddb/auto')
const src=file=>fs.readFileSync(file+'.js','utf8')
const moduleText=['parser','quality','store','backup','scan'].map(src).join('\n')
const workerCode=[src('quality').slice(src('quality').indexOf('const defaults=')),src('worker')].join('\n')
const {scanShop}=new Function('require','workerCode',moduleText+'\nreturn {scanShop}')(require,workerCode)
test('完整客户分批质检保留跨批末时、证据与复核，设置变化刷新缓存',async()=>{
 const req=indexedDB.open('batch',1)
 req.onupgradeneeded=()=>{
  req.result.createObjectStore('reviews')
  const t=req.result.createObjectStore('messages',{autoIncrement:true})
  t.createIndex('period',['shop','stamp'])
  t.createIndex('timeline',['shop','consumerId','stamp'])
 }
 const db=await new Promise(resolve=>req.onsuccess=()=>resolve(req.result))
 const tx=db.transaction('messages','readwrite')
 let number=0
 function add(id,sender,content,hour){
  const time='2026-01-10 '+hour
  tx.objectStore('messages').add({consumerId:id,sender,shop:'甲',content,time,stamp:Date.parse(time),signature:String(++number)})
 }
 add('a','客户','发货？','08:00')
 for(let i=0;i<9998;i++)add('b','客服甲','好的','08:00')
 add('c','客户','发货？','09:00')
 add('c','客服甲','稍等','09:10')
 await new Promise(resolve=>tx.oncomplete=resolve)
 const ticks=[]
 const scan=(words=[])=>scanShop(db,'甲',[],words,'','',n=>ticks.push(n))
 const job=await scan()
 assert.equal(job.messageCount,10001)
 assert.equal(job.days.get('2026-01-10'),10001)
 assert.equal(job.checkedSessions,3)
 assert.equal(job.scores[0].sessions,2)
 assert.match(job.findings[0].issue,/长时间未回复/)
 assert.equal(job.findings[1].signature,'10001')
 assert.equal(job.findings[1].consumerId,'c')
 assert.ok(ticks.length>1)
 db.transaction('reviews','readwrite').objectStore('reviews').put('confirmed',job.reviewIds[1])
 const second=await scan()
 assert.equal(second.scores[0].score,95)
 assert.equal(second.cachedMessages,10001)
 assert.equal((await scan(['稍等'])).cachedMessages,0)
 let changed=false
 await assert.rejects(scanShop(db,'甲',[],[],'','',()=>{
  if(changed)return
  changed=true
  db.transaction('messages','readwrite').objectStore('messages').add({
   shop:'甲',consumerId:'z',sender:'客户',time:'2026-01-11',stamp:Date.parse('2026-01-11'),signature:'new',content:'test'
  })
 }),/数据变化/)
 db.close()
})

