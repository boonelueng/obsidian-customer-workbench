function previewHistory(text,fallback=''){
 let records
 try{records=JSON.parse(text.trim())}catch{throw Error('无效的 JSON')}
 if(!Array.isArray(records)||!records.length)throw Error('需要非空的 DSH 记录数组')
 const counts=new Map()
 const fields=['consumerId','shop','account','sender','type','time','content','file']
 const clean=records.map((row,i)=>{
  if(!row||fields.some(key=>row[key]!=null&&typeof row[key]!=='string')||
   !row.consumerId?.trim()||!row.sender?.trim()||!validMessageTime(row.time?.trim()||'')||
   !(row.content?.trim()||row.file?.trim()))throw Error('第 '+(i+1)+' 条记录无效，请检查客户 ID、发送方、时间、正文或附件')
  const shop=row.shop?.trim()||fallback.trim()
  if(!shop)throw Error('有未归属的记录，请填写默认店铺')
  counts.set(shop,(counts.get(shop)||0)+1)
  // Drop DSH metadata and unrelated alias columns before importing.
  return Object.fromEntries(fields.map(key=>[key,row[key]??'']))
 })
 const payload=JSON.stringify(clean)
 return {counts,async commit(db){
  if((await db.shops()).some(shop=>counts.has(shop)))throw Error('目标店铺已存在，请使用空白笔记库或新的店名')
  return db.import(payload,fallback,true)
 }}
}

function migrationPanel(parent,db,onDone){
 parent.createEl('p',{text:'请选择已备份的 DSH records.json 副本。仅迁移聊天消息到新店，不导入批注、质检或配置。原文件保持不变。'})
 const bar=parent.createDiv({cls:'cw-bar'})
 const file=bar.createEl('input',{attr:{type:'file',accept:'.json','aria-label':'历史记录副本'}})
 const fallback=bar.createEl('input',{placeholder:'未归属记录的默认店铺'})
 const preview=parent.createDiv()
 let version=0
 file.onchange=fallback.oninput=()=>{version++;preview.empty()}
 button(bar,'预览迁移',async()=>{
  const token=++version
  preview.empty()
  const source=file.files[0]
  if(!source?.size||source.size>16*1024*1024)return preview.setText('请选择 16 MiB 以内的非空 UTF-8 JSON 文件')
  const text=new TextDecoder('utf-8',{fatal:true}).decode(await source.arrayBuffer())
  if(token!==version)return
  let plan
  try{plan=previewHistory(text,fallback.value)}catch(e){return preview.setText(e.message)}
  const existing=await db.shops()
  if(token!==version)return
  preview.createEl('p',{text:'以下为去重前的消息数'})
  for(const [name,count] of plan.counts)preview.createDiv({text:name+' · '+count+' 条'})
  if(existing.some(name=>plan.counts.has(name)))return preview.createEl('p',{text:'包含已有店铺，整批停止。请使用空白笔记库。'})
  button(preview,'确认迁移到新店',async()=>{
   if(version!==token)return
   version++
   preview.empty()
   const n=await plan.commit(db)
   new Notice('迁移完成，新增 '+n+' 条消息')
   await onDone(plan.counts.keys().next().value)
  })
 })
}
