async function knowledgePanel(parent,app){
 const folder='客服知识库'
 const categories=['标准话术','优秀案例','常见问题','售后流程']
 const {vault}=app
 function category(bar,label,options){
  const field=bar.createEl('select',{attr:{'aria-label':label}})
  for(const text of options)field.createEl('option',{text,value:text})
  field.value=options[0]
  return field
 }
 parent.createEl('h3',{text:folder})
 parent.createEl('p',{text:'仅填写脱敏后的内容。条目保存为笔记库内的 Markdown，可能随库同步并跨店共享。请移除姓名、电话、地址及订单号。'})
 const form=parent.createDiv({cls:'cw-bar'})
 const type=category(form,'条目分类',categories)
 const title=form.createEl('input',{placeholder:'条目标题',attr:{maxlength:'100','aria-label':'条目标题'}})
 const body=form.createEl('textarea',{placeholder:'脱敏后的知识内容',attr:{rows:'5',cols:'48','aria-label':'脱敏后的知识内容'}})
 const label=form.createEl('label')
 const checked=label.createEl('input',{type:'checkbox',attr:{'aria-label':'已确认脱敏'}})
 label.createEl('span',{text:'已确认脱敏后写入笔记库'})
 title.oninput=body.oninput=()=>{checked.checked=false}
 const status=parent.createDiv({attr:{role:'status'}})
 button(form,'生成 Markdown 条目',async()=>{
  if(!title.value.trim()||!body.value.trim()||!checked.checked)return status.setText('填写标题和内容并确认脱敏后再保存。')
  const path=folder+'/'+type.value+'-'+Date.now()+'.md'
  // Indent untrusted text so pasted links and embeds stay inert in Markdown.
  const plain=text=>text.trim().replace(/\r\n?/g,'\n').split('\n').map(line=>'    '+line).join('\n')
  const content=['# '+type.value,plain(title.value),plain(body.value)].join('\n\n')+'\n'
  title.disabled=body.disabled=type.disabled=true
  try{
   if(!vault.getAbstractFileByPath(folder))await vault.createFolder(folder)
   await vault.create(path,content)
   title.value=body.value=''
   checked.checked=false
   status.setText('已保存到 '+path)
  }finally{title.disabled=body.disabled=type.disabled=false}
  await search()
 })

 const bar=parent.createDiv({cls:'cw-bar'})
 const filter=category(bar,'筛选分类',['全部分类',...categories])
 const query=bar.createEl('input',{placeholder:'搜索标题或正文',attr:{'aria-label':'搜索标题或正文'}})
 button(bar,'搜索',search)
 const results=parent.createEl('section',{attr:{'aria-label':'搜索结果'}})
 let version=0
 async function search(){
  const run=++version
  const term=query.value.trim().toLowerCase()
  const scope=filter.value
  const matches=[]
  results.empty()
  try{
   for(const file of vault.getMarkdownFiles()){
    if(run!==version)return
    const [dir,name,extra]=file.path.split('/')
    if(dir!==folder||extra||!name)continue
    const kind=categories.find(c=>name.startsWith(c+'-'))
    if(!kind||(scope!=='全部分类'&&scope!==kind))continue
    const note=await vault.cachedRead(file)
    if(!note.toLowerCase().includes(term))continue
    const caption=note.split(/\r?\n/).slice(1).find(line=>line.trim())?.trim()||name
    matches.push({file,text:kind+' · '+caption.slice(0,100)})
   }
   if(run!==version)return
   if(!matches.length)return results.setText('没有匹配的知识条目')
   const list=results.createDiv()
   pages(list,matches,(box,item)=>button(box,item.text,()=>app.workspace.getLeaf('tab').openFile(item.file)))
  }catch{
   if(run===version)results.setText('读取条目失败，请重新搜索。')
  }
 }
 filter.onchange=search
 query.onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)search()}
 await search()
}
