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
