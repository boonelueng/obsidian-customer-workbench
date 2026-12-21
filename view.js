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
function calendarDay(date){
 return [date.getFullYear(),String(date.getMonth()+1).padStart(2,'0'),String(date.getDate()).padStart(2,'0')].join('-')
}
function period(date,unit){
 const y=date.getFullYear(),m=date.getMonth(),monday=date.getDate()-(date.getDay()+6)%7
 const dates=unit==='周'?[new Date(y,m,monday),new Date(y,m,monday+6)]:[new Date(y,m,1),new Date(y,m+1,0)]
 return dates.map(calendarDay)
}
function reportTitle(from,to){
 if(from&&to){
  for(const unit of ['周','月']){
   const [start,end]=period(new Date(from+'T12:00:00'),unit)
   if(from===start&&to===end)return '客服绩效'+unit+'报'
  }
 }
 return '客服绩效统计'
}
function report(job,shop,from,to){
 const safe=s=>s.replace(/[^\p{L}\p{N} ._-]/gu,'·')
 const ranked=[...job.scores].sort((a,b)=>(b.score??-1)-(a.score??-1)||a.name.localeCompare(b.name,'zh-CN'))
 let rank=0
 const standings=ranked.map((s,i)=>{
  if(!i||s.score!==ranked[i-1].score)rank=i+1
  return '| '+[s.score==null?'—':rank,safe(s.name||'未归属'),s.sessions,s.average??'—',s.rate==null?'—':s.rate+'%',s.confirmed,s.score??'—'].join(' | ')+' |'
 })
 const days=new Map()
 const dayOf=r=>calendarDay(new Date(r.stamp??r.time))
 for(const [day,messages] of job.days??[])days.set(day,{messages,alerts:0,confirmed:0,pending:0})
 for(const r of job.records??[]){
  const day=dayOf(r)
  if(!days.has(day))days.set(day,{messages:0,alerts:0,confirmed:0,pending:0})
  days.get(day).messages++
 }
 job.findings.forEach((f,i)=>{
  const row=days.get(dayOf(f.stamp!=null?f:job.records[f.recordIndex]))
  const decision=job.reviews[job.reviewIds[i]].decision
  row.alerts++
  if(decision==='confirmed')row.confirmed++
  else if(decision!=='dismissed')row.pending++
 })
 return ['# '+reportTitle(from,to),'',safe(shop)+' · '+(from||'最早')+' 至 '+(to||'最新'),
  '',(job.messageCount??job.records.length)+' 条消息 · '+job.checkedSessions+' 个会话 · '+job.findings.length+' 项提示',
  '','## 绩效排行榜','', '| 名次 | 客服 | 会话 | 平均回复秒数 | 超时率 | 已确认 | 得分 |','|---:|---|---:|---:|---:|---:|---:|',
  ...standings,'','仅人工确认且可计分的问题扣分。按所选期间内的消息计算，边界会话可能不完整。',
  '','## 质检趋势','', '按本机日期统计有消息的天数，提示按证据日期归属。','',
  '| 日期 | 消息 | 提示 | 确认 | 待复核 |','|---|---:|---:|---:|---:|',
  ...Array.from(days,([day,d])=>'| '+[day,d.messages,d.alerts,d.confirmed,d.pending].join(' | ')+' |')
 ].join('\n')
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
  this.contentEl.setText('打开本机数据中，首次升级需建立索引，请保持窗口打开…')
  try{
   this.db=await openStore(this.app.vault.adapter.getBasePath())
  }catch{
   this.contentEl.setText('无法打开数据库。请关闭其他工作台窗口并检查磁盘空间后重试。')
   return
  }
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
  const progress=root.createDiv({attr:{role:'status'}})
  button(bar,'导入到本机',async()=>{
   const f=file.files[0],shop=fallback.value.trim()
   if(!f?.size)return new Notice('请选择非空的 CSV 或 JSON 文件')
   progress.setText('正在读取文件…')
   try{
    const n=await importFile(this.db,f,shop,added=>progress.setText('本次已新增 '+added+' 条消息'))
    new Notice('新增 '+n+' 条，重复记录已跳过')
   }catch(e){
    progress.setText(e.message)
    new Notice(e.message,10000)
    if(!e.added)return
   }
   await this.draw(shop)
  })
  root.createEl('p',{text:'CSV 分批提交，遇错保留已提交批次，修正后可重试。文件中的店铺优先。聊天仅存本机，知识库与手动生成的报告会写入笔记库，可能同步。'})
  button(bar,'新增店铺',async()=>{
   const shop=fallback.value.trim()
   if(!shop)return new Notice('请先在默认店名框填写店铺')
   if(!(await this.db.shops()).includes(shop))await this.db.configure(shop,{names:[],words:[]})
   await this.draw(shop)
  })
  const shops=await this.db.shops()
  const tools=root.createDiv()
  function tool(){
   tools.empty()
   const panel=tools.createDiv({cls:'cw-card'})
   button(panel,'关闭',()=>tools.empty())
   return panel
  }
  button(bar,'客服知识库',()=>knowledgePanel(tool(),this.app))
  button(bar,'存储检查',async()=>{
   const panel=tool()
   const status=panel.createEl('p',{text:'正在检查全部店铺的消息和索引，大库可能需要几分钟，请勿关闭工作台。'})
   const {messages,healthy}=await this.db.health()
   const usage=await navigator.storage?.estimate?.()
   const size=n=>(n/1048576).toFixed(1)+' MiB'
   status.setText(messages.toLocaleString()+' 条消息 · '+(healthy?'五项索引数量一致':'索引数量异常，请先备份并检查')+
    (usage?.quota?' · 当前应用存储估算 '+size(usage.usage)+' / '+size(usage.quota):''))
  })
  button(bar,'备份与恢复',()=>{tools.empty();archivePanel(tools,shops,this.db,shop=>this.draw(shop))})
  if(!shops.length)return root.createEl('p',{text:'请导入 UTF-8 CSV 或 JSON。需要客户ID、发送方、时间、内容或附件，以及店铺或上方默认店名。'})
  const controls=root.createDiv({cls:'cw-bar'})
  const select=controls.createEl('select',{attr:{'aria-label':'店铺'}})
  shops.forEach(s=>select.createEl('option',{text:s,value:s}))
  if(shops.includes(current))select.value=current
  const date=label=>controls.createEl('label',{text:label}).createEl('input',{type:'date'})
  const from=date('从'),to=date('至')
  for(const unit of ['周','月'])button(controls,'查看'+unit+'报',async()=>{
   const anchor=from.value?new Date(from.value+'T12:00:00'):new Date()
   const [start,end]=period(anchor,unit)
   from.value=start
   to.value=end
   await refresh()
   body.querySelector('.cw-review')?.click()
  }).title='按开始日期所在的'+unit+'统计，留空使用今天'
  button(controls,'全部日期',()=>{from.value=to.value='';return refresh()})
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
   const filter={shop,from:a,to:b}
   const db=this.db
   const nav=body.createDiv({cls:'cw-bar'})
   const panel=body.createDiv()
   let job
   async function timeline(parent,id,evidence,offset=0){
    parent.empty()
    const box=parent.createDiv()
    const page=await db.timeline(filter,id,offset,evidence)
    box.createEl('h3',{text:'客户 '+id+' · '+page.total+' 条'})
    const bar=box.createDiv({cls:'cw-bar'})
    if(page.offset)button(bar,'上一页',()=>timeline(parent,id,null,page.offset-50))
    if(page.offset+50<page.total)button(bar,'下一页',()=>timeline(parent,id,null,page.offset+50))
    for(const r of page.items){
     const line=box.createDiv({cls:'cw-line'})
     if(r.signature===evidence?.signature)line.addClass('cw-focus')
     line.createEl('strong',{text:r.time+' · '+r.sender})
     line.createDiv({text:r.content+(r.file?'\n附件地址 '+r.file:'')})
    }
    if(evidence)box.querySelector('.cw-focus')?.scrollIntoView({block:'nearest'})
   }
   async function chats(){
    panel.empty()
    const search=panel.createEl('input',{placeholder:'客户 ID、账号或发送方'})
    const grid=panel.createDiv({cls:'cw-grid'})
    const left=grid.createDiv(),right=grid.createDiv()
    let request=0
    async function show(query,history=[]){
     const seq=++request
     left.setText('查询中…')
     right.empty()
     const {ids,next}=await db.customers({...filter,query},history.at(-1))
     if(seq!==request)return
     left.empty()
     const bar=left.createDiv({cls:'cw-bar'})
     if(history.length)button(bar,'上一页',()=>show(query,history.slice(0,-1)))
     if(next)button(bar,'下一页',()=>show(query,[...history,next]))
     const list=left.createDiv()
     for(const id of ids)button(list,id,()=>timeline(right,id))
     if(ids.length)await timeline(right,ids[0])
     else left.setText('没有匹配的客户')
    }
    const submit=button(panel,'搜索客户',()=>show(search.value.trim()))
    grid.before(submit)
    search.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)submit.click()}
    await show('')
   }
   const stats=()=>report(job,shop,a,b)
   function review(){
    panel.empty()
    panel.createEl('p',{text:'已检查 '+job.messageCount+' 条 · 复用质检结果 '+job.cachedMessages+' 条'})
    const summary=panel.createDiv({cls:'cw-report'})
    const renderReport=()=>{
     summary.empty()
     let table
     for(const line of stats().split('\n')){
      if(!line||line.startsWith('|---'))continue
      if(line.startsWith('|')){
       const tag=table?'td':'th'
       table??=summary.createEl('table')
       const row=table.createEl('tr')
       for(const cell of line.slice(1,-1).split('|'))row.createEl(tag,{text:cell.trim()})
      }else{
       table=null
       summary.createEl(line.startsWith('#')?'h4':'div',{text:line.replace(/^#+ /,'')})
      }
     }
    }
    renderReport()
    button(panel,'生成 Markdown 报告（含店名和客服名）',async()=>{
     await this.app.vault.create(reportTitle(a,b)+'-'+Date.now()+'.md',stats())
     new Notice('已生成统计报告')
    })
    const grid=panel.createDiv({cls:'cw-grid'})
    const left=grid.createDiv(),right=grid.createDiv()
    pages(left,job.findings,(box,f,i)=>{
     const key=job.reviewIds[i],state=job.reviews[key]
     const line=box.createDiv({cls:'cw-line'})
     line.createDiv({text:f.issue})
     button(line,'证据',()=>{
      return timeline(right,f.consumerId,f)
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
       renderReport()
      }catch{choice.value=state.decision||'pending';new Notice('复核未保存')}
      finally{choice.disabled=false}
     }
    })
   }
   button(nav,'客户时间线',chats)
   button(nav,'质检与绩效',async()=>{
    panel.empty()
    const status=panel.createEl('p',{text:'正在准备质检…',attr:{role:'status'}})
    const result=await db.scan(shop,list(names),list(words),a,b,n=>{
     if(token!==version||!panel.contains(status))throw Error('已切换视图')
     status.setText('质检中 · 已处理 '+n+' 条消息')
    })
    if(token!==version||!panel.contains(status))return
    job=result
    review()
   }).addClass('cw-review')
   await chats()
  }
  const refresh=()=>load().catch(()=>body.setText('本机读取或质检失败'))
  button(controls,'应用筛选',refresh)
  button(controls,'保存本店名单与敏感词',async()=>{
   await this.db.configure(select.value,{names:list(names),words:list(words)})
   await refresh()
   new Notice('本店设置已保存')
  })
  select.onchange=async()=>{
   version++
   body.empty()
   const shop=select.value
   const config=await this.db.config(shop)
   if(shop!==select.value)return
   names.value=config.names.join('，')
   words.value=config.words.join('，')
   await refresh()
  }
  await select.onchange()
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

