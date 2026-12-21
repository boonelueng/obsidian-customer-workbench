async function importFile(store,file,fallback,progress=()=>{}){
 let added=0
 const decoder=new TextDecoder('utf-8',{fatal:true})
 const fail=(reason)=>Object.assign(new Error(reason+'。已新增 '+added+' 条，已提交批次保留，修正后可重新导入。'),{added})
 async function save(text){
  try{added+=await store.import(text,fallback)}
  catch{throw fail('本批未导入，请检查店铺、客户 ID、发送方、日期、内容或附件以及可用空间')}
  progress(added)
 }
 if(!file?.size)throw fail('请选择非空文件')
 if(/\.json$/i.test(file.name)){
  if(file.size>16*1024*1024)throw fail('JSON 上限 16 MiB，大文件请转成 CSV')
  let text
  try{text=decoder.decode(await file.arrayBuffer())}catch{throw fail('请检查文件权限及 UTF-8 编码')}
  if(!/^\s*[\[{]/.test(text))throw fail('JSON 格式错误')
  await save(text)
  return added
 }
 let header='',tail='',quoted=false,rows=[],chars=0,any=false
 async function flush(){
  await save(header+'\n'+rows.join('\n'))
  rows=[]
  chars=0
 }
 const size=64*1024
 for(let offset=0;offset<file.size;offset+=size){
  const last=offset+size>=file.size
  let chunk
  try{chunk=decoder.decode(await file.slice(offset,offset+size).arrayBuffer(),{stream:!last})}
  catch{throw fail('请检查文件权限及 UTF-8 编码')}
  if(last)chunk+='\n'
  let start=0
  for(let i=0;i<chunk.length;i++){
   // Escaped double quotes toggle twice, even when split between chunks.
   if(chunk[i]==='"')quoted=!quoted
   if(quoted||!(chunk[i]==='\r'||chunk[i]==='\n'))continue
   const record=tail+chunk.slice(start,i)
   tail=''
   start=i+1
   if(record.length>2*1024*1024)throw fail('CSV 单行过长，请检查引号')
   if(!record.trim())continue
   if(!header){header=record;continue}
   rows.push(record)
   chars+=record.length
   any=true
   if(rows.length>=2000||chars>=2*1024*1024)await flush()
  }
  tail+=chunk.slice(start)
  if(tail.length>2*1024*1024)throw fail('CSV 单行过长，请检查引号')
 }
 if(quoted)throw fail('CSV 引号未闭合')
 if(!any)throw fail('CSV 缺少数据')
 if(rows.length)await flush()
 return added
}

