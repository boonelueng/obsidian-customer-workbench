const test=require('node:test')
const assert=require('node:assert/strict')
const fs=require('node:fs')
require('fake-indexeddb/auto')
const {openStore,importFile}=new Function('require',['parser','browse','store','quality','backup','stream']
 .map(name=>fs.readFileSync(name+'.js','utf8')).join('\n')+'\nreturn {openStore,importFile}')(require)
const header='客户ID,发送方,时间,内容\r\n'
const row=i=>i+',客户,2026-05-01,"中文""引号\r\n第二行"\r\n'
test('流式导入跨块中文、双引号和换行，重试不会重复写入',async()=>{
 const db=await openStore('stream')
 const file=new File(['\uFEFF'+header+Array.from({length:2001},(_,i)=>row(i)).join('')],'test.csv')
 const updates=[]
 assert.equal(await importFile(db,file,'甲',n=>updates.push(n)),2001)
 assert.deepEqual(updates,[2000,2001])
 assert.equal((await db.rows('甲','2000'))[0].content,'中文"引号\r\n第二行')
 assert.equal(await importFile(db,file,'甲'),0)
 db.close()
})

test('部分成功后报错携带已提交条数，UTF-8 损坏或空文件不写入',async()=>{
 const db=await openStore('partial')
 const file=new File([header+Array.from({length:2000},(_,i)=>row(i)).join('')+'"未闭合'],'a.csv')
 await assert.rejects(importFile(db,file,'乙'),e=>e.added===2000&&e.message.includes('已新增 2000'))
 assert.equal((await db.rows('乙')).length,2000)
 for(const bad of [new File([],'empty.csv'),new File([header,row(1),new Uint8Array([255])],'bad.csv')])
  await assert.rejects(importFile(db,bad,'丙'),e=>e.added===0)
 assert.deepEqual(await db.shops(),['乙'])
 db.close()
})
test('JSON 对象数组继续支持单事务导入',async()=>{
 const db=await openStore('stream-json')
 const file=new File([JSON.stringify([{consumerId:'c',sender:'客户',time:'2026-01-01',content:'你好'}])],'ok.JSON')
 assert.equal(await importFile(db,file,'店'),1)
 db.close()
})
