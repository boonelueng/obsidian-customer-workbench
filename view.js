const {Plugin,ItemView,Notice,setIcon}=require('obsidian')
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
  if(b.getAttribute('aria-busy')==='true')return
  b.setAttribute('aria-busy','true')
  try{await action()}catch{new Notice('操作失败，请检查文件、可用空间及笔记库权限。')}
  finally{b.removeAttribute('aria-busy')}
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
  this.registerDomEvent(this.contentEl.ownerDocument,'visibilitychange',()=>this.snapshot?.())
  await this.draw()
 }
 async onClose(){this.persist?.();this.db?.close()}
 async draw(current){
  this.persist?.()
  const root=this.contentEl
  root.empty()
  root.addClass('cw')
  const key='cw-view:'+createHash('sha256').update(this.app.vault.adapter.getBasePath()).digest('hex')
  let state={},timer
  try{state=JSON.parse(localStorage.getItem(key))||{}}catch{}
  if(current&&state.shop!==current)state={}
  let active=true
  const save=()=>{clearTimeout(timer);try{localStorage.setItem(key,JSON.stringify(state))}catch{}}
  const capture=()=>{
   const thread=root.querySelector('.cw-chat .cw-thread')
   const list=root.querySelector('.cw-list')
   if(thread?.clientHeight)state.scroll=thread.scrollTop
   if(list?.clientHeight)state.listTop=list.scrollTop
  }
  this.snapshot=()=>{if(active){capture();save()}}

  this.persist=()=>{capture();active=false;save()}
  const remember=patch=>{if(active){Object.assign(state,patch);clearTimeout(timer);timer=setTimeout(save,180)}}
  const shops=await this.db.shops()
  if(!active)return
  const shell=root.createDiv({cls:'cw-shell'})
  const rail=shell.createEl('nav',{cls:'cw-rail',attr:{'aria-label':'工作台导航'}})
  const brand=rail.createDiv({cls:'cw-brand'})
  setIcon(brand.createSpan(),'messages-square')
  brand.createEl('strong',{text:'客服工作台'})
  const select=rail.createEl('select',{attr:{'aria-label':'店铺'}})
  shops.forEach(s=>select.createEl('option',{text:s,value:s}))
  if(shops.includes(current||state.shop))select.value=current||state.shop
  else state={}
  select.hidden=!shops.length
  const main=shell.createDiv({cls:'cw-main'})
  const controls=main.createDiv({cls:'cw-bar cw-filters'})
  const body=main.createDiv({cls:'cw-body'})
  const library=main.createDiv({cls:'cw-paper'})
  const settings=main.createDiv({cls:'cw-paper'})
  const nav=rail.createDiv({cls:'cw-menu'})
  let version=0,libraryReady=false
  const tabs=new Map()
  nav.onkeydown=e=>{
   const buttons=[...nav.querySelectorAll('button')]
   const i=buttons.indexOf(e.target)
   const step={ArrowLeft:-1,ArrowRight:1,ArrowUp:-1,ArrowDown:1}[e.key]
   if(i<0||!step)return
   e.preventDefault()
   buttons[(i+step+buttons.length)%buttons.length].focus()
  }
  function tab(id,label,icon,action){
   const b=button(nav,'',()=>go(id))
   setIcon(b.createSpan(),icon)
   b.createSpan({text:label})
   b.title=label
   b.setAttribute('aria-label',label)
   tabs.set(id,{b,action})
   return b
  }
  async function go(id){
   if(state.tab==='chat')capture()
   if(!tabs.has(id))id=tabs.has('chat')?'chat':'settings'
   for(const [k,t] of tabs)t.b.setAttribute('aria-pressed',String(k===id))
   const reading=id==='chat'||id==='review'
   body.hidden=controls.hidden=!reading
   settings.hidden=id!=='settings'
   library.hidden=id!=='knowledge'
   remember({tab:id})
   await tabs.get(id).action()
  }
  tab('knowledge','知识库','book-open',async()=>{
   if(!libraryReady){libraryReady=true;await knowledgePanel(library,this.app)}
   enter(library)
  })
  tab('settings','设置','settings',()=>enter(settings))
  settings.createEl('h2',{text:'设置与数据'})
  settings.createEl('h3',{text:'店铺与导入'})
  const bar=settings.createDiv({cls:'cw-bar'})
  const fallback=bar.createEl('input',{placeholder:'缺少店铺列时填写店名'})
  const file=bar.createEl('input',{attr:{type:'file',accept:'.csv,.json','aria-label':'聊天文件'}})
  const progress=settings.createDiv({attr:{role:'status'}})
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
   remember({tab:'chat'})
   await this.draw(shop)
  })
  settings.createEl('p',{text:'CSV 分批提交，遇错保留已提交批次，修正后可重试。文件中的店铺优先。聊天仅存本机，知识库与手动生成的报告会写入笔记库，可能同步。'})
  button(bar,'新增店铺',async()=>{
   const shop=fallback.value.trim()
   if(!shop)return new Notice('请先在默认店名框填写店铺')
   if(!(await this.db.shops()).includes(shop))await this.db.configure(shop,{names:[],words:[]})
   remember({tab:'chat'})
   await this.draw(shop)
  })
  const tools=settings.createDiv()
  function tool(){
   tools.empty()
   const panel=tools.createDiv({cls:'cw-card'})
   button(panel,'关闭',()=>tools.empty())
   return panel
  }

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
  if(!shops.length)return go(state.tab)
  const filterBox=controls.createEl('details')
  filterBox.createEl('summary',{text:'筛选日期'})
  const dates=filterBox.createDiv({cls:'cw-bar'})
  const date=label=>dates.createEl('label',{text:label}).createEl('input',{type:'date'})
  const from=date('从'),to=date('至')
  from.value=state.from||''
  to.value=state.to||''
  for(const unit of ['周','月'])button(controls,'查看'+unit+'报',async()=>{
   const anchor=from.value?new Date(from.value+'T12:00:00'):new Date()
   const [start,end]=period(anchor,unit)
   from.value=start
   to.value=end
   await refresh('review')
  }).title='按开始日期所在的'+unit+'统计，留空使用今天'
  button(dates,'全部日期',()=>{from.value=to.value='';return refresh()})
  settings.createEl('h3',{text:'本店质检规则'})
  const rules=settings.createDiv({cls:'cw-bar'})
  const names=rules.createEl('input',{placeholder:'补充客服名，逗号分隔'})
  const words=rules.createEl('input',{placeholder:'敏感词，逗号分隔'})
  const list=input=>input.value.split(/[,，]/).map(s=>s.trim()).filter(Boolean)
  const load=async(target='chat')=>{
   const token=++version
   if(state.tab==='chat')capture()
   for(const k of ['chat','review'])tabs.get(k)?.b.remove()
   body.empty()
   if(from.value&&to.value&&from.value>to.value)return body.setText('开始日期不能晚于结束日期')
   const shop=select.value,a=from.value,b=to.value
   const filter={shop,from:a,to:b}
   const db=this.db
   if(state.shop!==shop||state.from!==a||state.to!==b)state={}
   remember({shop,from:a,to:b})
   filterBox.open=false
   filterBox.querySelector('summary').setText(a||b?(a||'最早')+' — '+(b||'今天'):'全部日期')
   const chat=body.createDiv({cls:'cw-chat'})
   const panel=body.createDiv({cls:'cw-analysis'})
   let job,chatReady=false
   const {chats,timeline}=conversation(db,filter,new Set(list(names)),state,p=>{if(version===token)remember(p)})
   const stats=()=>report(job,shop,a,b)
   function review(){
    panel.empty()
    const cards=panel.createDiv({cls:'cw-metrics'})
    for(const [title,value] of [['消息',job.messageCount],['会话',job.checkedSessions],['质检提示',job.findings.length]]){
     const card=cards.createDiv()
     card.createSpan({text:title})
     card.createEl('strong',{text:value.toLocaleString()})
    }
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
    const left=grid.createDiv({cls:'cw-findings'}),right=grid.createDiv({cls:'cw-reader'})
    right.setText('选择一项提示查看证据')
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
     line.dataset.decision=choice.value
     choice.onchange=async()=>{
      choice.disabled=true
      try{
       await this.db.review(key,choice.value)
       state.decision=choice.value
       line.dataset.decision=choice.value
       job.scores=scoreStaff(job,job.reviews)
       renderReport()
      }catch{choice.value=state.decision||'pending';new Notice('复核未保存')}
      finally{choice.disabled=false}
     }
    })
   }
   tab('chat','聊天记录','message-circle',async()=>{
    panel.hidden=true
    chat.hidden=false
    if(!chatReady){chatReady=true;await chats(chat)}
    enter(chat)
   })
   tab('review','质检与绩效','chart-no-axes-column',async()=>{
    chat.hidden=true
    panel.hidden=false
    if(job){enter(panel);return}
    if(panel.getAttribute('aria-busy')==='true')return
    panel.setAttribute('aria-busy','true')
    try{
    panel.empty()
    const status=panel.createEl('p',{text:'正在准备质检…',attr:{role:'status'}})
    const result=await db.scan(shop,list(names),list(words),a,b,n=>{
     if(token!==version||!panel.contains(status))throw Error('已切换视图')
     status.setText('质检中 · 已处理 '+n+' 条消息')
    })
    if(token!==version||!panel.contains(status))return
    job=result
    review()
    enter(panel)
    }catch{
     if(token===version)panel.setText('质检未完成，请重新选择质检与绩效。')
    }finally{panel.removeAttribute('aria-busy')}
   }).addClass('cw-review')
   nav.prepend(tabs.get('chat').b,tabs.get('review').b)
   await go(target)
  }
  const refresh=(target='chat')=>{if(from.value&&to.value&&from.value>to.value)return new Notice('开始日期不能晚于结束日期');return load(target).catch(()=>body.setText('本机读取或质检失败'))}
  button(dates,'应用筛选',refresh)
  button(rules,'保存本店名单与敏感词',async()=>{
   await this.db.configure(select.value,{names:list(names),words:list(words)})
   await refresh('settings')
   new Notice('本店设置已保存')
  })
  select.onchange=async()=>{
   version++
   capture()
   body.empty()
   const shop=select.value
   if(state.shop!==shop){from.value='';to.value=''}
   const config=await this.db.config(shop)
   if(shop!==select.value)return
   names.value=config.names.join('，')
   words.value=config.words.join('，')
   await refresh(state.shop===shop?state.tab:'chat')
  }
  await select.onchange()
 }
}
module.exports=class Workbench extends Plugin{
 onunload(){
  for(const leaf of this.app.workspace.getLeavesOfType(TYPE))leaf.view.snapshot?.()
 }
 onload(){
  this.registerView(TYPE,leaf=>new Desk(leaf))
  const open=()=>activate(this.app.workspace)
  this.addRibbonIcon('messages-square','客服管理工作台',open)
  this.addCommand({id:'open',name:'打开客服管理工作台',callback:open})
 }
}
Object.assign(module.exports,{activate,report,openStore,speaker})

