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
function legacyArchives(db){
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
function archives(db){
 const legacy=legacyArchives(db)
 const fs=require('fs')
 const stores=['messages','reviews','settings']
 const iv=i=>{const bytes=Bytes.alloc(12);bytes.writeUInt32BE(i,8);return bytes}
 // A single transaction captures both the settings and ordered rows. The same
 // traversal computes the current digest immediately before a guarded deletion.
 async function walk(shop,emit,expected){
  await new Promise((resolve,reject)=>{
   const tx=db.transaction(stores,expected?'readwrite':'readonly')
   tx.onabort=()=>reject(tx.error||Error('备份与当前数据不一致'))
   tx.oncomplete=()=>resolve()
   const hash=createHash('sha256')
   const push=entry=>{hash.update(JSON.stringify(entry)+'\n');emit(entry)}
   const guard=fn=>()=>{try{fn()}catch(e){tx.abort();reject(e)}}
   const setting=tx.objectStore('settings').get(shop)
   setting.onsuccess=guard(()=>{
    push(['shop',shop,setting.result??null])
    if(expected)tx.objectStore('settings').delete(shop)
    const reviews=tx.objectStore('reviews').openCursor()
    reviews.onsuccess=guard(()=>{
     const cursor=reviews.result
     if(cursor){
      if(JSON.parse(cursor.key)[0]===shop){
       push(['review',cursor.key,cursor.value])
       if(expected)cursor.delete()
      }
      cursor.continue()
      return
     }
     const messages=tx.objectStore('messages').index('shop').openCursor(shop)
     messages.onsuccess=guard(()=>{
      const cursor=messages.result
      if(cursor){
       push(['message',cursor.value])
       if(expected)cursor.delete()
       cursor.continue()
      }else if(expected&&expected!==hash.digest('hex'))tx.abort()
     })
    })
   })
  })
 }
 async function encode(shop,password,output){
  const salt=cryptoLib.randomBytes(16)
  const key=await archiveKey(password,salt)
  output('CWB2 '+salt.toString('hex')+'\n')
  let index=0,chunk=[],size=0
  function flush(){
   const cipher=cryptoLib.createCipheriv('aes-256-gcm',key,iv(index++))
   const body=Bytes.concat([cipher.update(JSON.stringify(chunk)),cipher.final(),cipher.getAuthTag()])
   output(body.toString('base64')+'\n')
   chunk=[]
   size=0
  }
  await walk(shop,entry=>{
   chunk.push(entry)
   size+=JSON.stringify(entry).length
   if(chunk.length>=500||size>=512*1024)flush()
  })
  if(chunk.length)flush()
  flush() // The authenticated empty frame is mandatory.
 }
 async function* decode(blob,password){
  let index=0,key,rest='',ended=false
  for await(const bytes of blob.stream()){
   rest+=Bytes.from(bytes).toString('ascii')
   const lines=rest.split('\n')
   rest=lines.pop()
   for(const line of lines){
    if(!key){
     if(!/^CWB2 [a-f0-9]{32}$/.test(line))throw Error('无效文件头')
     key=await archiveKey(password,Bytes.from(line.slice(5),'hex'))
     continue
    }
    if(ended)throw Error('多余数据')
    const bytes=Bytes.from(line,'base64')
    if(line!==bytes.toString('base64'))throw Error('数据损坏')
    const cipher=cryptoLib.createDecipheriv('aes-256-gcm',key,iv(index++))
    cipher.setAuthTag(bytes.subarray(-16))
    const entries=JSON.parse(Bytes.concat([cipher.update(bytes.subarray(0,-16)),cipher.final()]).toString())
    if(!Array.isArray(entries))throw Error('无效备份')
    if(!entries.length)ended=true
    else yield entries
   }
  }
  if(!ended||rest)throw Error('备份不完整')
 }
 async function backupFile(shop,password,dir){
  await fs.promises.mkdir(dir,{recursive:true,mode:0o700})
  const path=require('path').join(dir,Date.now()+'-'+cryptoLib.randomBytes(8).toString('hex')+'.cwb')
  const temp=path+'.partial'
  const hash=createHash('sha256')
  const fd=fs.openSync(temp,'wx',0o600)
  try{
   try{
    await encode(shop,password,line=>{
     fs.writeFileSync(fd,line)
     hash.update(line)
    })
    fs.fsyncSync(fd)
   }finally{fs.closeSync(fd)}
   const verified=createHash('sha256')
   for await(const chunk of fs.createReadStream(temp))verified.update(chunk)
   if(!verified.digest().equals(hash.digest()))throw Error('回读不一致')
   await fs.promises.rename(temp,path)
   return path
  }catch(e){
   await fs.promises.unlink(temp).catch(()=>{})
   throw e
  }
 }
 async function load(data,password,removeShop){
  const blob=typeof data==='string'?new Blob([data]):data
  if(await blob.slice(0,5).text()!=='CWB2 '){
   const raw=await blob.text()
   return removeShop===undefined?legacy.restore(raw,password):legacy.remove(removeShop,raw,password)
  }
  const frames=decode(blob,password)
  const first=await frames.next()
  const [tag,shop,settings]=first.value[0]
  if(tag!=='shop'||typeof shop!=='string'||!shop)throw Error('无效店铺')
  if(removeShop!==undefined){
   if(removeShop!==shop)throw Error('店铺不匹配')
   const hash=createHash('sha256')
   const add=rows=>rows.forEach(row=>hash.update(JSON.stringify(row)+'\n'))
   add(first.value)
   for await(const rows of frames)add(rows)
   return walk(shop,()=>{},hash.digest('hex'))
  }
  await write(db,stores,tx=>{
   const messages=tx.objectStore('messages'),reviews=tx.objectStore('reviews'),config=tx.objectStore('settings')
   const count=messages.index('shop').count(shop),existing=config.getKey(shop)
   const review=reviews.openKeyCursor()
   review.onsuccess=()=>{
    if(count.result||existing.result!==undefined)return tx.abort()
    if(review.result){
     if(JSON.parse(review.result.key)[0]===shop)return tx.abort()
     return review.result.continue()
    }
    if(settings)config.add(settings,shop)
    apply(first.value.slice(1))
   }
   function apply(rows){
    try{
     for(const [kind,item,value] of rows){
      if(kind==='message'&&item.shop===shop&&item.consumerId&&Number.isFinite(Date.parse(item.time))&&
        item.signature===createHash('sha256').update(buildRecordSig(item)).digest('hex')){
       messages.add({...item,stamp:Date.parse(item.time)})
      }else if(kind==='review'&&JSON.parse(item)[0]===shop&&['pending','confirmed','dismissed'].includes(value)){
       reviews.add(value,item)
      }else return tx.abort()
     }
     // Keep this restore atomic across asynchronous file reads. Schedule each
     // batch only inside an active IDB request callback, with bounded backpressure.
     let next,failed=false
     frames.next().then(value=>next=value,()=>failed=true)
     function poll(){
      if(failed)return tx.abort()
      if(!next)config.getKey(shop).onsuccess=poll
      else if(!next.done)apply(next.value)
     }
     poll()
    }catch{tx.abort()}
   }
  })
  return shop
 }
 return {
  backupFile,
  async backup(shop,password){
   const chunks=[]
   await encode(shop,password,line=>chunks.push(line))
   return chunks.join('')
  },
  remove:(shop,data,password)=>load(data,password,shop),
  restore:(data,password)=>load(data,password)
 }
}

function archivePanel(parent,shops,db,refresh){
 const panel=parent.createDiv({cls:'cw-card'})
 panel.createEl('h3',{text:'本机加密备份'})
 const dir=require('path').join(require('os').homedir(),'.customer-workbench','backups')
 panel.createEl('p',{text:'每个文件包含一家店的全部聊天、复核及设置，不包含笔记。请妥善保管口令，丢失无法找回。保存位置 '+dir})
 const interrupted=panel.createEl('p')
 require('fs').promises.readdir(dir).then(files=>{
  const count=files.filter(name=>name.endsWith('.cwb.partial')).length
  if(count)interrupted.setText('检测到 '+count+' 个进行中或中断的临时备份。请勿用于恢复。确认没有正在备份的窗口后，可手动清理 .cwb.partial 文件。')
 }).catch(e=>{if(e.code!=='ENOENT')interrupted.setText('无法检查备份目录，请确认权限。')})
 const row=panel.createDiv({cls:'cw-bar'})
 const shop=row.createEl('select',{attr:{'aria-label':'备份店铺'}})
 shops.forEach(value=>shop.createEl('option',{value,text:value}))
 const password=row.createEl('input',{placeholder:'口令至少 12 位',attr:{type:'password',autocomplete:'new-password'}})
 const status=panel.createEl('p',{attr:{role:'status'}})
 if(shops.length)button(row,'加密备份',async()=>{
  if(password.value.length<12)return status.setText('请设置至少 12 位口令')
  const pass=password.value
  password.value=''
  const file=await db.backupFile(shop.value,pass,dir)
  status.setText('备份已回读验证 '+file)
 })
 const area=panel.createDiv({cls:'cw-bar'})
 const file=area.createEl('input',{attr:{type:'file',accept:'.cwb','aria-label':'选择备份文件'}})
 const run=async action=>{
  const input=file.files[0],pass=password.value
  if(!input||!pass)return status.setText('请选择备份文件，并在上方输入口令')
  password.value=''
  try{await action(input,pass)}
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


