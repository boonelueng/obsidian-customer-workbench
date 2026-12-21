const test=require('node:test')
const assert=require('node:assert/strict')
const {readFileSync}=require('node:fs')
require('fake-indexeddb/auto')
const {openStore,previewHistory}=new Function('require', ['parser','quality','backup','store','migration']
 .map(name=>readFileSync(name+'.js','utf8')).join('\n')+'\nreturn {openStore,previewHistory}')(require)
const sample={consumerId:'c',sender:'客户',time:'2026-01-02 12:00',content:'合成记录'}
test('历史预览不写入，默认店铺只补空值，批内去重，拒绝已存在的店铺',async()=>{
 const db=await openStore('history')
 const plan=previewHistory(JSON.stringify([sample,sample,{...sample,shop:'乙',legacyUnassigned:true}]),'甲')
 assert.deepEqual([...plan.counts],[['甲',2],['乙',1]])
 assert.deepEqual(await db.shops(),[])
 assert.equal(await plan.commit(db),2)
 assert.equal((await db.rows('乙')).length,1)
 await assert.rejects(plan.commit(db),/已存在/)
 db.close()
})
test('缺店、非法时间、异常行和空数组在预览时拒绝且不泄漏正文',()=>{
 assert.throws(()=>previewHistory(JSON.stringify([sample])),/默认店铺/)
 for(const rows of [[],[sample,null],[{...sample,time:'2026-02-30'}],[{...sample,sender:''}],[{...sample,consumerId:42}]]){
  assert.throws(()=>previewHistory(JSON.stringify(rows),'甲'),/记录/)
 }
 assert.throws(()=>previewHistory('{"secret":'),/^Error: 无效的 JSON$/)
})
test('两次同时迁移同一家店，只有一批提交成功',async()=>{
 const db=await openStore('concurrent-history')
 const plans=[sample,{...sample,content:'另一条记录'}].map(row=>previewHistory(JSON.stringify([row]),'甲'))
 const results=await Promise.allSettled(plans.map(plan=>plan.commit(db)))
 assert.equal(results.filter(r=>r.status==='fulfilled').length,1)
 assert.equal((await db.rows('甲')).length,1)
 db.close()
})
