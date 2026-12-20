const {Plugin,ItemView,Notice}=require('obsidian')
const TYPE='customer-workbench'
async function activate(ws){
 let leaf=ws.getLeavesOfType(TYPE)[0]
 if(!leaf){
  leaf=ws.getLeaf('tab')
  await leaf.setViewState({type:TYPE,active:true})
 }
 await ws.revealLeaf(leaf)
}
function report(job,shop,from,to){
 const safe=s=>s.replace(/[^\p{L}\p{N} ._-]/gu,'·')
 return ['# 客服绩效统计','',safe(shop)+' · '+(from||'最早')+' 至 '+(to||'最新'),
  '',job.records.length+' 条消息 · '+job.checkedSessions+' 个会话 · '+job.findings.length+' 项提示',
  '', '| 客服 | 会话 | 平均回复秒数 | 超时率 | 已确认 | 得分 |','|---|---:|---:|---:|---:|---:|',
  ...job.scores.map(s=>'| '+[safe(s.name||'未归属'),s.sessions,s.average??'—',s.rate==null?'—':s.rate+'%',s.confirmed,s.score??'—'].join(' | ')+' |'),
  '','仅人工确认且可计分的问题扣分。按所选期间内的消息计算，边界会话可能不完整。'].join('\n')
}
function button(parent,label,action){
 const b=parent.createEl('button',{text:label})
 b.onclick=async()=>{
  b.disabled=true
  try{await action()}catch{new Notice('操作失败，请检查文件、可用空间及笔记库权限。')}
  finally{b.disabled=false}
 }
 return b
}
function pages(parent,items,render,start=0){
 const box=parent.createDiv()
 function draw(offset){
  box.empty()
  const bar=box.createDiv({cls:'cw-bar'})
  if(offset)button(bar,'上一页',()=>draw(offset-50))
  bar.createSpan({text:items.length?(offset+1)+'–'+Math.min(offset+50,items.length)+' / '+items.length:'暂无记录'})
  if(offset+50<items.length)button(bar,'下一页',()=>draw(offset+50))
  items.slice(offset,offset+50).forEach((item,i)=>render(box,item,offset+i))
 }
 draw(start)
}
class Desk extends ItemView{
 getViewType(){return TYPE}
 getDisplayText(){return '客服管理工作台'}
 getIcon(){return 'messages-square'}
 async onOpen(){
  this.db=await openStore(this.app.vault.adapter.getBasePath())
  await this.draw()
 }
 async onClose(){this.db?.close()}
 async draw(current){
  const root=this.contentEl
  root.empty()
  root.addClass('cw')
  root.createEl('h2',{text:this.getDisplayText()})
  const bar=root.createDiv({cls:'cw-bar'})
  const fallback=bar.createEl('input',{placeholder:'缺少店铺列时填写店名'})
  const file=bar.createEl('input',{attr:{type:'file',accept:'.csv,.json','aria-label':'聊天文件'}})
  button(bar,'导入到本机',async()=>{
   const f=file.files[0]
   if(!f||!f.size||f.size>16*1024*1024)return new Notice('请选择非空 UTF-8 CSV 或 JSON，单次最多 16 MiB。')
   let text
   try{text=new TextDecoder('utf-8',{fatal:true}).decode(await f.arrayBuffer())}
   catch{return new Notice('读取失败，请使用 UTF-8 文件。')}
   try{
    const n=await this.db.import(text,fallback.value)
    new Notice('新增 '+n+' 条，重复记录已跳过')
   }catch(e){return new Notice(e.message.startsWith('请检查')?e.message:'导入失败，请检查格式和本机空间。')}
   await this.draw(fallback.value.trim())
  })
  button(bar,'客服知识库',async()=>{
   const vault=this.app.vault,path='客服知识库.md'
   const note=vault.getAbstractFileByPath(path)||await vault.create(path,'# 客服知识库\n\n## 常见问题\n\n## 标准回复\n\n## 售后流程\n')
   await this.app.workspace.getLeaf('tab').openFile(note)
  })
  root.createEl('p',{text:'文件中的店铺优先。聊天仅存本机，知识库与手动生成的报告会写入笔记库，可能同步。'})
  const shops=await this.db.shops()
  if(!shops.length)return root.createEl('p',{text:'请导入 UTF-8 CSV 或 JSON。需要客户ID、发送方、时间、内容或附件，以及店铺或上方默认店名。'})
  const controls=root.createDiv({cls:'cw-bar'})
  const select=controls.createEl('select',{attr:{'aria-label':'店铺'}})
  shops.forEach(s=>select.createEl('option',{text:s,value:s}))
  if(shops.includes(current))select.value=current
  const date=label=>controls.createEl('label',{text:label}).createEl('input',{type:'date'})
  const from=date('从'),to=date('至')
  const names=controls.createEl('input',{placeholder:'补充客服名，逗号分隔'})
  const words=controls.createEl('input',{placeholder:'敏感词，逗号分隔'})
  const list=input=>input.value.split(/[,，]/).map(s=>s.trim()).filter(Boolean)
  const body=root.createDiv()
  let version=0
  const load=async()=>{
   const token=++version
   body.empty()
   if(from.value&&to.value&&from.value>to.value)return body.setText('开始日期不能晚于结束日期')
   const shop=select.value,a=from.value,b=to.value
   body.setText('正在读取本机记录…')
   const job=await this.db.inspect(shop,list(names),list(words),a,b)
   if(token!==version)return
   body.empty()
   const nav=body.createDiv({cls:'cw-bar'})
   const panel=body.createDiv()
   const clients=new Map()
   for(const r of job.records){
    if(!clients.has(r.consumerId))clients.set(r.consumerId,[])
    clients.get(r.consumerId).push(r)
   }
   function timeline(parent,id,evidence){
    parent.empty()
    const rows=clients.get(id)
    parent.createEl('h3',{text:'客户 '+id})
    pages(parent,rows,(box,r)=>{
     const line=box.createDiv({cls:'cw-line'})
     if(r===evidence)line.addClass('cw-focus')
     line.createEl('strong',{text:r.time+' · '+r.sender})
     line.createDiv({text:r.content+(r.file?'\n附件地址 '+r.file:'')})
    },evidence?Math.floor(rows.indexOf(evidence)/50)*50:0)
    if(evidence)parent.querySelector('.cw-focus')?.scrollIntoView({block:'nearest'})
   }
   function chats(){
    panel.empty()
    const search=panel.createEl('input',{placeholder:'搜索客户或发送方'})
    const grid=panel.createDiv({cls:'cw-grid'})
    const left=grid.createDiv(),right=grid.createDiv()
    search.oninput=()=>{
     left.empty()
     right.empty()
     const ids=[...clients.keys()].filter(id=>id.includes(search.value)||clients.get(id).some(r=>r.sender.includes(search.value)||r.account.includes(search.value)))
     pages(left,ids,(box,id)=>button(box,id+' · '+clients.get(id).length,()=>timeline(right,id)))
     if(ids.length)timeline(right,ids[0])
    }
    search.oninput()
   }
   const stats=()=>report(job,shop,a,b)
   function review(){
    panel.empty()
    const summary=panel.createEl('pre',{text:stats()})
    button(panel,'生成 Markdown 报告（含店名和客服名）',async()=>{
     await this.app.vault.create('客服统计-'+Date.now()+'.md',stats())
     new Notice('已生成统计报告')
    })
    const grid=panel.createDiv({cls:'cw-grid'})
    const left=grid.createDiv(),right=grid.createDiv()
    pages(left,job.findings,(box,f,i)=>{
     const key=job.reviewIds[i],state=job.reviews[key]
     const line=box.createDiv({cls:'cw-line'})
     line.createDiv({text:f.issue})
     button(line,'证据',()=>{
      const r=job.records[f.recordIndex]
      timeline(right,r.consumerId,r)
     })
     const choice=line.createEl('select',{attr:{'aria-label':'人工复核'}})
     for(const [value,text] of [['pending','待复核'],['confirmed','确认'],['dismissed','排除']])choice.createEl('option',{value,text})
     choice.value=state.decision||'pending'
     choice.onchange=async()=>{
      choice.disabled=true
      try{
       await this.db.review(key,choice.value)
       state.decision=choice.value
       job.scores=scoreStaff(job,job.reviews)
       summary.textContent=stats()
      }catch{choice.value=state.decision||'pending';new Notice('复核未保存')}
      finally{choice.disabled=false}
     }
    })
   }
   button(nav,'客户时间线 · '+clients.size,chats)
   button(nav,'质检与绩效 · '+job.findings.length,review)
   chats()
  }
  const refresh=()=>load().catch(()=>body.setText('本机读取或质检失败'))
  button(controls,'应用筛选',refresh)
  select.onchange=()=>{names.value=words.value='';return refresh()}
  await refresh()
 }
}
module.exports=class Workbench extends Plugin{
 onload(){
  this.registerView(TYPE,leaf=>new Desk(leaf))
  const open=()=>activate(this.app.workspace)
  this.addRibbonIcon('messages-square','客服管理工作台',open)
  this.addCommand({id:'open',name:'打开客服管理工作台',callback:open})
 }
}
Object.assign(module.exports,{activate,report,openStore})

