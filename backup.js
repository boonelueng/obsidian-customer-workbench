const cryptoLib=require('crypto')
const {Buffer:Bytes}=require('buffer')
async function archiveKey(password,salt){
 if(password.length<12)throw Error('口令至少 12 位')
 return new Promise((resolve,reject)=>cryptoLib.scrypt(password,salt,32,(e,k)=>e?reject(e):resolve(k)))
}
async function unseal(data,password){
 const bytes=Bytes.from(data,'base64')
 const key=await archiveKey(password,bytes.subarray(0,16))
 const cipher=cryptoLib.createDecipheriv('aes-256-gcm',key,bytes.subarray(16,28))
 cipher.setAuthTag(bytes.subarray(28,44))
 const pack=JSON.parse(Bytes.concat([cipher.update(bytes.subarray(44)),cipher.final()]).toString())
 if(pack.schema!==1||typeof pack.shop!=='string'||!pack.shop||
  pack.messages.some(r=>r.shop!==pack.shop||!r.consumerId||!Number.isFinite(Date.parse(r.time))||
   r.signature!==createHash('sha256').update(buildRecordSig(r)).digest('hex'))||
  pack.reviews.some(([key,value])=>JSON.parse(key)[0]!==pack.shop||!['pending','confirmed','dismissed'].includes(value))||
  (pack.settings&&![pack.settings.names,pack.settings.words].every(a=>Array.isArray(a)&&a.every(x=>typeof x==='string'))))throw Error('无效备份')
 return pack
}
function archives(db){
 // Check and mutate under one transaction so concurrent imports cannot invalidate the check.
 async function snapshot(shop,apply){
  let pack
  await write(db,['messages','reviews','settings'],tx=>{
   const messages=tx.objectStore('messages').index('shop'),reviews=tx.objectStore('reviews'),settings=tx.objectStore('settings')
   const rows=messages.getAll(shop),ids=messages.getAllKeys(shop),keys=reviews.getAllKeys(),values=reviews.getAll(),config=settings.get(shop)
   config.onsuccess=()=>{
    const pairs=keys.result.map((key,i)=>[key,values.result[i]]).filter(([key])=>JSON.parse(key)[0]===shop)
    pack={schema:1,shop,messages:rows.result,reviews:pairs,settings:config.result}
    if(apply)apply(pack,tx,ids.result)
   }
  })
  return pack
 }
 return {
  async backup(shop,password){
   const salt=cryptoLib.randomBytes(16),iv=cryptoLib.randomBytes(12)
   const key=await archiveKey(password,salt)
   const cipher=cryptoLib.createCipheriv('aes-256-gcm',key,iv)
   const body=cipher.update(JSON.stringify(await snapshot(shop)))
   const tail=cipher.final()
   return Bytes.concat([salt,iv,cipher.getAuthTag(),body,tail]).toString('base64')
  },
  async remove(shop,data,password){
   const saved=await unseal(data,password)
   await snapshot(shop,(current,tx,ids)=>{
    if(JSON.stringify(current)!==JSON.stringify(saved))return tx.abort()
    for(const id of ids)tx.objectStore('messages').delete(id)
    for(const [key] of current.reviews)tx.objectStore('reviews').delete(key)
    tx.objectStore('settings').delete(shop)
   })
  },
  async restore(data,password){
   const pack=await unseal(data,password)
   await snapshot(pack.shop,(current,tx)=>{
    if(current.messages.length||current.settings||current.reviews.length)return tx.abort()
    for(const row of pack.messages)tx.objectStore('messages').add({...row,stamp:Date.parse(row.time)})
    for(const [key,value] of pack.reviews)tx.objectStore('reviews').add(value,key)
    if(pack.settings)tx.objectStore('settings').add(pack.settings,pack.shop)
   })
   return pack.shop
  }
 }
}
function archivePanel(parent,shops,db,refresh){
 const panel=parent.createDiv({cls:'cw-card'})
 panel.createEl('h3',{text:'本机加密备份'})
 const dir=require('path').join(require('os').homedir(),'.customer-workbench','backups')
 panel.createEl('p',{text:'每个文件包含一家店的全部聊天、复核及设置，不包含笔记。请妥善保管口令，丢失无法找回。保存位置 '+dir})
 const row=panel.createDiv({cls:'cw-bar'})
 const shop=row.createEl('select',{attr:{'aria-label':'备份店铺'}})
 shops.forEach(value=>shop.createEl('option',{value,text:value}))
 const password=row.createEl('input',{placeholder:'口令至少 12 位',attr:{type:'password',autocomplete:'new-password'}})
 const status=panel.createEl('p',{attr:{role:'status'}})
 if(shops.length)button(row,'加密备份',async()=>{
  if(password.value.length<12)return status.setText('请设置至少 12 位口令')
  const pass=password.value
  password.value=''
  const data=await db.backup(shop.value,pass)
  const fs=require('fs').promises
  await fs.mkdir(dir,{recursive:true,mode:0o700})
  const file=require('path').join(dir,Date.now()+'.cwb')
  await fs.writeFile(file,data,{flag:'wx',mode:0o600})
  const saved=await fs.readFile(file,'utf8')
  if(saved!==data)throw Error('写入不完整')
  await unseal(saved,pass)
  status.setText('备份已回读验证 '+file)
 })
 const area=panel.createDiv({cls:'cw-bar'})
 const file=area.createEl('input',{attr:{type:'file',accept:'.cwb','aria-label':'选择备份文件'}})
 const run=async action=>{
  const input=file.files[0],pass=password.value
  if(!input||!pass)return status.setText('请选择备份文件，并在上方输入口令')
  password.value=''
  try{await action(await input.text(),pass)}
  catch{status.setText('未完成。请检查口令、备份完整性及店铺状态。恢复要求目标店铺不存在，删除要求备份与当前数据完全一致。')}
 }
 button(area,'恢复到空缺店铺',()=>run(async(data,pass)=>{
  const name=await db.restore(data,pass)
  new Notice('备份已恢复')
  await refresh(name)
 }))
 if(shops.length){
  const danger=panel.createEl('details')
  danger.createEl('summary',{text:'删除店铺及其本机聊天、复核、设置'})
  danger.createEl('p',{text:'请先生成并选择最新备份，输入口令，在下方填写「删除 店名」。不会删除备份文件或笔记。'})
  const verify=danger.createEl('input',{placeholder:'删除 店名'})
  button(danger,'永久删除本机店铺',()=>{
   const name=shop.value
   if(verify.value!=='删除 '+name)return status.setText('确认文字与所选店铺不一致')
   return run(async(data,pass)=>{
    await db.remove(name,data,pass)
    new Notice('已删除本机店铺')
    await refresh()
   })
  }).addClass('mod-warning')
 }
 button(panel,'关闭',()=>parent.empty())
}
