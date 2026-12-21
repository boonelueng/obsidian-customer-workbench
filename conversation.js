function speaker(row,names){
 const kind=role(row,names)||'auto'
 const label={staff:'客服',customer:'客户',unknown:'身份未明',auto:row.type==='消息卡片'?'消息卡片':'系统 / 自动'}[kind]
 return {kind,label}
}
function enter(el){
 el.getAnimations().forEach(a=>a.cancel())
 if(!el.ownerDocument.defaultView.matchMedia('(prefers-reduced-motion: reduce)').matches)
  el.animate([{opacity:.65,transform:'translateY(5px)'},{opacity:1,transform:'none'}],{duration:190,easing:'cubic-bezier(.2,.8,.2,1)'})
}
function messageBubble(box,r,names,focus){
 const {kind,label}=speaker(r,names)
 const item=box.createDiv({cls:'cw-message cw-'+kind})
 const head=item.createDiv({cls:'cw-meta'})
 head.createSpan({text:label,cls:'cw-role'})
 if(r.sender!==label)head.createSpan({text:r.sender})
 head.createEl('time',{text:new Date(r.stamp).toLocaleTimeString('zh-CN',{hour:'2-digit',minute:'2-digit',hour12:false})})
 if(focus){item.addClass('cw-focus');head.createEl('strong',{text:'质检证据'})}
 item.createDiv({cls:'cw-bubble',text:r.content||'附件'})
 const info=item.createEl('details')
 info.createEl('summary',{text:'消息详情'})
 info.ontoggle=()=>{
  if(!info.open||info.childElementCount>1)return
  const fields=info.createEl('dl')
  for(const [k,v] of [['发送时间',r.time],['消息类型',r.type],['客户 ID',r.consumerId],['客户账号',r.account],['店铺',r.shop],['附件地址',r.file]]){
   if(v){fields.createEl('dt',{text:k});fields.createEl('dd',{text:v})}
  }
 }
}
function conversation(db,filter,names,state,remember){
 let revision=0
 async function timeline(parent,id,evidence,offset=0,restore=false){
  const seq=++revision
  parent.setAttribute('aria-busy','true')
  let page
  try{page=await db.timeline(filter,id,offset,evidence)}
  finally{if(seq===revision)parent.removeAttribute('aria-busy')}
  if(seq!==revision)return
  if(!page.items.length&&offset)return timeline(parent,id,evidence)
  const grid=parent.parentElement
  if(!restore||state.open||evidence)grid.addClass('cw-reading')
  parent.empty()
  const head=parent.createDiv({cls:'cw-heading'})
  const back=button(head,'返回',()=>{
   grid.removeClass('cw-reading')
   if(!evidence)remember({open:false})
   grid.querySelector('[aria-current=true],.cw-line button')?.focus()
  })
  back.addClass('cw-back')
  head.createEl('strong',{text:id})
  head.createSpan({text:page.total+' 条'})
  if(page.offset)button(head,'上一页',()=>timeline(parent,id,evidence,page.offset-50))
  if(page.offset+50<page.total)button(head,'下一页',()=>timeline(parent,id,evidence,page.offset+50))
  const box=parent.createDiv({cls:'cw-thread',attr:{tabindex:'0','aria-label':'消息时间线'}})
  let previous
  for(const r of page.items){
   const day=calendarDay(new Date(r.stamp))
   if(day!==previous)box.createDiv({cls:'cw-date',text:day})
   previous=day
   messageBubble(box,r,names,r.signature===evidence?.signature)
  }
  if(evidence){
   const mark=box.querySelector('.cw-focus')
   if(mark)box.scrollTop=mark.getBoundingClientRect().top-box.getBoundingClientRect().top-box.clientHeight/3
  }else{
   const scroll=restore?state.scroll||0:0
   remember({id,offset:page.offset,scroll,open:grid.hasClass('cw-reading')})
   box.scrollTop=scroll
   box.onscroll=()=>{if(seq===revision&&box.clientHeight)remember({scroll:box.scrollTop})}
  }
  enter(box)
 }
 async function chats(panel){
  const grid=panel.createDiv({cls:'cw-grid'})
  const left=grid.createDiv({cls:'cw-people'}),right=grid.createDiv({cls:'cw-reader'})
  const search=left.createEl('input',{type:'search',placeholder:'搜索客户、账号或发送方',attr:{'aria-label':'搜索客户、账号或发送方'}})
  search.value=state.query||''
  const content=left.createDiv({cls:'cw-results'})
  let request=0,timer,pending
  async function show(query,history=[],restore=false){
   const seq=++request
   pending?.abort()
   pending=new AbortController()
   content.setAttribute('aria-busy','true')
   try{
    const {ids,next,previews}=await db.customers({...filter,query,signal:pending.signal},history.at(-1))
    if(seq!==request)return
    content.empty()
    if(!ids.length){
     grid.removeClass('cw-reading')
     remember({query,history:[],id:null,open:false,offset:0,scroll:0})
     ++revision
     right.empty()
     return content.setText('没有匹配的客户')
    }
    const bar=content.createDiv({cls:'cw-bar'})
    if(history.length)button(bar,'上一页',()=>show(query,history.slice(0,-1)))
    bar.createSpan({text:history.length||next?'第 '+(history.length+1)+' 页':ids.length+' 位客户'})
    if(next)button(bar,'下一页',()=>show(query,[...history,next]))
    const list=content.createDiv({cls:'cw-list'})
    list.onkeydown=e=>{
     if(!['ArrowUp','ArrowDown'].includes(e.key))return
     e.preventDefault()
     const next=e.key==='ArrowUp'?e.target.previousElementSibling:e.target.nextElementSibling
     next?.focus()
    }
    const selected=restore&&ids.includes(state.id)?state.id:ids[0]
    for(const {id,text,stamp} of previews){
     const b=button(list,'',async()=>{
      list.querySelector('[aria-current]')?.removeAttribute('aria-current')
      b.setAttribute('aria-current','true')
      await timeline(right,id)
      if(grid.clientWidth<=620)right.querySelector('button')?.focus()
     })
     b.createSpan({cls:'cw-avatar',text:Array.from(id)[0]})
     const caption=b.createSpan({cls:'cw-caption'})
     const title=caption.createSpan()
     title.createEl('strong',{text:id})
     title.createEl('time',{text:new Date(stamp).toLocaleDateString('zh-CN',{month:'numeric',day:'numeric'})})
     caption.createEl('small',{text})
     if(id===selected)b.setAttribute('aria-current','true')
    }
    if(!restore){grid.removeClass('cw-reading');remember({open:false,scroll:0,offset:0})}
    remember({query,history,listTop:restore?state.listTop||0:0})
    list.scrollTop=restore?state.listTop||0:0
    list.onscroll=()=>{if(seq===request)remember({listTop:list.scrollTop})}
    await timeline(right,selected,null,restore?state.offset||0:0,true)
   }catch{if(seq===request)content.setText('读取失败，请重试')}
   finally{if(seq===request)content.removeAttribute('aria-busy')}
  }
  function submit(){clearTimeout(timer);show(search.value.trim())}
  search.oninput=e=>{if(!e.isComposing){++request;pending?.abort();clearTimeout(timer);timer=setTimeout(submit,260)}}
  search.oncompositionend=()=>{clearTimeout(timer);timer=setTimeout(submit,260)}
  search.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)submit()}
  await show(search.value,state.history||[],true)
 }
 return {chats,timeline}
}
