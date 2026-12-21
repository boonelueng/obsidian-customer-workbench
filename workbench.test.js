const Module=require('node:module')
const original=Module._load
Module._load=function(id,...args){
 if(id==='obsidian')return {Plugin:class{},ItemView:class{}}
 return original.call(this,id,...args)
}
require('./main')
Module._load=original
const test=require('node:test'), assert=require('node:assert/strict')
require('fake-indexeddb/auto')
const {openStore}=require('./main')
const csv='店铺,客户ID,发送方,时间,内容\n甲,c,客服1,2026-01-01 10:10,好的\n乙,c,客服2,2026-01-01 10:01,你好\n甲,c,客户,2026-01-01 10:00,什么时候发货？'
test('导入、重开、去重、跨店隔离和时间排序',async()=>{
 const db=await openStore('a')
 assert.equal(await db.import(csv),3)
 const again=await openStore('a')
 assert.equal(await again.import(csv),0)
 assert.deepEqual((await again.rows('甲','c')).map(r=>r.content),['什么时候发货？','好的'])
 assert.equal((await again.rows('乙')).length,1)
})
test('异常整批拒绝，JSON 默认店铺和批内去重',async()=>{
 const db=await openStore('b')
 for(const bad of [csv+'\n甲,,客服,1,x',csv+'"', '客户ID,内容\nc,x','abc']) await assert.rejects(db.import(bad))
 assert.equal((await db.rows('甲')).length,0)
 const r={consumerId:'c',sender:'客户',content:'a',time:'2026-01-01'}
 assert.equal(await db.import(JSON.stringify([r,r]),'甲'),1)
})
test('超时仅在人工确认后扣分，重开保留',async()=>{
 const db=await openStore('q')
 await db.import(csv)
 const job=await db.inspect('甲')
 assert.equal(job.scores[0].score,100)
 assert.equal(job.findings[0].category,'回复超时或未回复')
 await db.review(job.reviewIds[0],'confirmed')
 assert.equal((await (await openStore('q')).inspect('甲')).scores[0].score,95)
})

test('入口复用标签页，店铺列表独立，报告隐藏原文',async()=>{
 const {activate,report}=require('./main')
 const leaves=[]
 const ws={getLeavesOfType:()=>leaves,getLeaf:()=>({setViewState:async function(){leaves.push(this)}}),revealLeaf:async()=>{}}
 await activate(ws)
 await activate(ws)
 assert.equal(leaves.length,1)
 const db=await openStore('v')
 await db.import(csv)
 assert.deepEqual(await db.shops(),['乙','甲'])
 const md=report(await db.inspect('甲'),'甲','','')
 assert.match(md,/客服1/)
 assert.doesNotMatch(md,/什么时候发货/)
})

test('同秒消息保留源文件顺序',async()=>{
 const db=await openStore('order')
 const messages=Array.from({length:20},(_,i)=>({shop:'甲',consumerId:'c',sender:'客服',time:'2026-01-01 11:00',content:String(i)}))
 await db.import(JSON.stringify(messages))
 assert.deepEqual((await db.rows('甲')).map(r=>r.content),messages.map(r=>r.content))
})
test('店铺配置持久化，客服身份仅在本店生效',async()=>{
 const db=await openStore('settings')
 await db.configure('甲',{names:['明明'],words:['违规']})
 await db.import(csv.replace('客服1','明明'))
 const other=await openStore('settings')
 assert.deepEqual((await other.config('甲')).names,['明明'])
 assert.deepEqual((await other.config('乙')).names,[])
 assert.equal((await other.inspect('甲')).scores[0].name,'明明')
})
test('加密快照拒绝错误口令、过期删除和覆盖，恢复消息、设置和评分',async()=>{
 const db=await openStore('backup'),pass='testing-only-123'
 await db.import(csv)
 await db.configure('甲',{names:['明明'],words:[]})
 const stale=await db.backup('甲',pass)
 await db.review((await db.inspect('甲')).reviewIds[0],'confirmed')
 await assert.rejects(db.remove('甲',stale,pass))
 const data=await db.backup('甲',pass)
 assert.ok(!data.includes('什么时候发货'))
 await assert.rejects(db.remove('甲',data,'testing-only-000'))
 await assert.rejects(db.restore(data,pass))
 await db.remove('甲',data,pass)
 assert.deepEqual(await db.shops(),['乙'])
 await db.restore(data,pass)
 assert.equal((await db.inspect('甲')).scores[0].score,95)
 assert.deepEqual((await db.config('甲')).names,['明明'])
})
test('日期索引只返回所选本地日期，后台质检保留证据',async()=>{
 const db=await openStore('dates')
 await db.import(csv+'\n甲,c,客服1,2026-01-02 00:00,次日')
 const job=await db.inspect('甲',[],[],'2026-01-01','2026-01-01')
 assert.equal(job.records.length,2)
 assert.equal(job.records[job.findings[0].recordIndex].content,'好的')
 assert.ok(job.background)
})
test('v0.1 数据原位升级，不丢消息和复核',async()=>{
 const old=indexedDB.open('customer-workbench:legacy',1)
 old.onupgradeneeded=()=>{
  const t=old.result.createObjectStore('messages',{autoIncrement:true})
  t.createIndex('shop','shop')
  t.createIndex('client',['shop','consumerId'])
  t.createIndex('signature','signature',{unique:true})
  old.result.createObjectStore('reviews')
 }
 await new Promise(resolve=>old.onsuccess=resolve)
 const src=await openStore('original')
 await src.import(csv)
 const job=await src.inspect('甲')
 const tx=old.result.transaction(['messages','reviews'],'readwrite')
 for(const {stamp,...row} of job.records)tx.objectStore('messages').add(row)
 tx.objectStore('reviews').put('confirmed',job.reviewIds[0])
 old.result.close()
 const db=await openStore('legacy')
 const after=await db.inspect('甲')
 assert.equal(after.records.length,2)
 assert.equal(after.scores[0].score,95)
})
test('无效日历日期不入库',async()=>{
 const db=await openStore('invaliddate')
 await assert.rejects(db.import(csv.replace('2026-01-01','2026-02-30')))
})
test('客户分页、同秒时间线分页、证据定位与索引健康',async()=>{
 const db=await openStore('paging')
 const rows=Array.from({length:120},(_,i)=>({shop:'甲',consumerId:'a',sender:'客服',account:'用户',time:'2026-01-02',content:String(i)}))
 rows.push(...Array.from({length:60},(_,i)=>({...rows[0],consumerId:'b'+i})))
 await db.import(JSON.stringify(rows))
 const filter={shop:'甲'}
 const first=await db.customers(filter)
 assert.equal(first.ids.length,50)
 assert.equal(first.previews[0].text,'119')
 assert.equal(first.previews[0].id,'a')
 assert.equal((await db.customers(filter,first.next)).ids.length,11)
 assert.equal((await db.customers({...filter,from:'2026-01-03'})).ids.length,0)
 assert.deepEqual((await db.customers({...filter,query:'b58'})).ids,['b58'])
 const page=await db.timeline(filter,'a',50)
 assert.equal(page.total,120)
 assert.equal(page.items[0].content,'50')
 assert.equal((await db.timeline(filter,'a',0,page.items[4])).offset,50)
 assert.deepEqual(await db.health(),{messages:180,healthy:true})
})
test('时间线角色沿用质检规则，消息卡片和身份不明确的消息单独标记',()=>{
 const {speaker}=require('./main')
 const names=new Set(['小王'])
 for(const [sender,type,expected] of [['客户1','','客户'],['小王','','客服'],['用户A','','身份未明'],['机器人','','系统 / 自动'],['客服1','消息卡片','消息卡片']]){
  assert.equal(speaker({sender,type},names).label,expected)
 }
})
