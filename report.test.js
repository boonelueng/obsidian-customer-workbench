const Module=require('node:module')
const original=Module._load
Module._load=function(id,...args){
 if(id==='obsidian')return {Plugin:class{},ItemView:class{}}
 return original.call(this,id,...args)
}
require('./main')
Module._load=original
const test=require('node:test'), assert=require('node:assert/strict')
const {report}=require('./main')
test('跨年周报按得分排序，保留并列名次，按本地证据日汇总复核',()=>{
 const job={
  records:[{time:'2025-12-31 23:59',content:'隐私'},{time:'2026-01-01 00:00'}],checkedSessions:1,
  scores:[['客服丙',95],['客服乙',100],['客服甲',100]].map(([name,score])=>({name,score,sessions:1,confirmed:0})),
  findings:[{recordIndex:1}],reviewIds:['x'],reviews:{x:{decision:'confirmed'}}
 }
 const md=report(job,'甲','2025-12-29','2026-01-04')
 assert.match(md,/周报/)
 assert.match(md,/1 . 客服甲[\s\S]*1 . 客服乙[\s\S]*3 . 客服丙/)
 assert.match(md,/2026-01-01 . 1 . 1 . 1 . 0/)
 assert.doesNotMatch(md,/隐私/)
 assert.match(report(job,'甲','2024-02-01','2024-02-29'),/月报/)
})
