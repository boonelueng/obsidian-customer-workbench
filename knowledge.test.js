const test=require('node:test')
const assert=require('node:assert/strict')
const vm=require('node:vm')
const fs=require('node:fs')

function fixture(){
 const files=new Map(), nodes=[]
 class Element {
  value=''
  children=[]
  createEl(tag,options={}){
   const el=Object.assign(new Element(),{tag},options)
   this.children.push(el)
   nodes.push(el)
   return el
  }
  createDiv(){return this.createEl('div')}
  empty(){this.children=[]}
  setText(text){this.text=text}
 }
 const app={vault:{
  getMarkdownFiles:()=>Array.from(files.keys(),path=>({path})),
  cachedRead:async f=>files.get(f.path),
  getAbstractFileByPath:()=>null,
  createFolder:async()=>{},
  create:async(path,content)=>files.set(path,content)
 }}
 const panel=vm.runInNewContext(fs.readFileSync(__dirname+'/knowledge.js','utf8')+'\nknowledgePanel',{
  button:(p,text,action)=>p.createEl('button',{text,onclick:action}),
  pages:(p,items,render)=>items.forEach(item=>render(p,item))
 })
 return {panel,app,files,root:new Element(),find:key=>nodes.find(n=>n.text===key||n.placeholder===key||n.attr?.['aria-label']===key)}
}
test('知识库仅主动保存，未确认脱敏时不写入，文件名不含用户文本',async()=>{
 const {panel,app,root,files,find}=fixture()
 await panel(root,app)
 assert.equal(files.size,0)
 find('条目标题').value='../退款'
 find('脱敏后的知识内容').value='示例\n![](https://example.org)'
 const save=find('生成 Markdown 条目')
 await save.onclick()
 assert.equal(files.size,0)
 find('已确认脱敏').checked=true
 await save.onclick()
 const [[path,body]]=files
 assert.match(path,/^客服知识库\/标准话术-\d+\.md$/)
 assert.match(body,/\n    !\[\]/)
})

test('按分类及正文查找优秀案例，只读取知识库条目',async()=>{
 const {panel,app,root,files,find}=fixture()
 files.set('客服知识库/优秀案例-1.md','# 优秀案例\n\n    换货流程\n\n    告知退货路径')
 files.set('客服知识库/标准话术-2.md','# 标准话术\n\n    退货模板')
 files.set('私密.md','退货')
 const seen=[]
 app.vault.cachedRead=async f=>{seen.push(f.path);return files.get(f.path)}
 await panel(root,app)
 find('筛选分类').value='优秀案例'
 find('搜索标题或正文').value='退货'
 await find('搜索').onclick()
 assert.ok(find('优秀案例 · 换货流程'))
 assert.ok(!seen.includes('私密.md'))
 assert.equal(find('搜索结果').children[0].children.length,1)
})
