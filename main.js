function parseCSV(text){
  text=String(text).replace(/^\uFEFF/,"");
  const rows=[]; let row=[],field="",i=0,inQ=false;
  while(i<text.length){
    const ch=text[i];
    if(inQ){ if(ch==='"'){ if(text[i+1]==='"'){field+='"';i+=2;continue;} inQ=false;i++;continue; } field+=ch;i++;continue; }
    if(ch==='"'){inQ=true;i++;continue;}
    if(ch===','){row.push(field);field="";i++;continue;}
    if(ch==='\r'){ if(text[i+1]==='\n')i++; row.push(field);field="";rows.push(row);row=[];i++;continue; }
    if(ch==='\n'){row.push(field);field="";rows.push(row);row=[];i++;continue;}
    field+=ch;i++;
  }
  if(inQ) throw new Error("CSV 第 "+(rows.length+1)+" 条记录的引号未闭合，请修正后重新导入。");
  if(field.length||row.length){row.push(field);rows.push(row);}
  return rows.filter(function(r){return r.some(function(x){return String(x).trim()!=="";});});
}
function parseJsonRows(input){
  const records=Array.isArray(input)?input:(input?.records??input?.data);
  if(!Array.isArray(records)||!records.length) throw new Error("JSON 中没有数据。");
  const valid=records.map(function(record){
    return record&&typeof record==="object"&&!Array.isArray(record)?record:null;
  });
  const keys=Array.from(new Set(valid.flatMap(function(record){ return record?Object.keys(record):[]; })));
  if(!keys.length) throw new Error("JSON 中没有可识别的记录字段。");
  return [keys,...valid.map(function(record){
    return record?keys.map(function(key){ return Object.hasOwn(record,key)?record[key]:""; }):[];
  })];
}
function normKey(k){return String(k||"").replace(/[\s_\-]/g,"").toLowerCase();}
const ALIAS={
  shop:["店铺","店铺名称","店铺名","店铺ID","商家名称","shop","shopName","shopId","store","storeName","storeId"],
  consumerId:["消费者id","消费者编号","消费者标识","买家id","买家编号","客户id","客户编号","用户id","用户编号","会话id","会话编号","consumerid","buyerid","userid","customerid","sessionid"],
  account:["消费者账号","买家账号","客户账号","账号","昵称","会员名","买家昵称","客户昵称","account","username","nickname","buyername"],
  sender:["发送方","发送者","发言人","发言者","发送人","角色","消息来源","sender","from","role","author","speaker"],
  type:["消息类型","类型","消息类别","消息种类","messagetype","msgtype","type","category"],
  content:["消息内容","内容","正文","消息正文","聊天内容","会话内容","content","message","text","msg","body"],
  file:["文件","附件","图片地址","图片","附件地址","图片链接","file","attachment","image","url","imageurl"],
  time:["发送时间","时间","日期","创建时间","消息时间","发送日期","会话时间","time","date","createdat","timestamp","sendtime"]
};
// 列映射字段的中文显示名
const FIELD_LABELS={shop:"店铺列",consumerId:"消费者ID",account:"消费者账号",sender:"发送方",type:"消息类型",content:"消息内容",file:"文件/附件",time:"发送时间"};
const REQUIRED_FIELDS=["consumerId"];

/**
 * 解析表头并给出列映射。返回 { header, ix }，ix 里 -1 表示该字段未找到。
 * @param {string[]} headerRow 原始表头单元格
 */
function mapColumns(headerRow){
  const header=(headerRow||[]).map(normKey);
  function col(f){ const a=ALIAS[f].map(normKey); for(let i=0;i<header.length;i++){if(a.indexOf(header[i])!==-1)return i;} return -1; }
  const ix={shop:col("shop"),consumerId:col("consumerId"),account:col("account"),sender:col("sender"),type:col("type"),content:col("content"),file:col("file"),time:col("time")};
  return { header, ix };
}

/**
 * 按列映射把数据行转换为记录，并把脏行隔离出来。
 * @returns {{ok:Array, bad:Array<{row:number,reason:string,raw:string[]}>}}
 */
function normalizeRowsWithMap(rows, ix, defaultShop=""){
  const ok=[], bad=[];
  const fallback=String(defaultShop??"").trim();
  for(let i=1;i<rows.length;i++){
    const r=rows[i];
    const get=function(k){return ix[k]>=0?String(r[ix[k]]==null?"":r[ix[k]]):"";};
    const cid=get("consumerId").trim();
    if(!cid){
      bad.push({row:i+1,reason:"缺少「消费者ID」",raw:r});
      continue;
    }
    const shop=get("shop").trim()||fallback;
    ok.push({
      ...(shop?{shop:shop}:{}),
      account:get("account").trim(),
      consumerId:cid,
      sender:get("sender").trim(),
      type:get("type").trim()||"文本",
      content:get("content"),
      file:get("file").trim(),
      time:get("time").trim()
    });
  }
  return { ok, bad };
}
function buildRecordSig(r) {
  const parts = [r.consumerId, r.sender, r.type, r.content, r.file, r.time].map((v) => (v == null ? '' : String(v)))
  const shop = String(r.shop ?? '').trim()
  return shop ? JSON.stringify([shop, ...parts]) : parts.join('\u0001')
}

function buildRecordAnchor(record) {
  return buildRecordSig(record.legacyUnassigned ? { ...record, shop: '' } : record)
}



async function openStore(id){
 const req=indexedDB.open('customer-workbench:'+id,4)
 req.onupgradeneeded=()=>{
  if(!req.result.objectStoreNames.contains('settings'))req.result.createObjectStore('settings')
  if(req.result.objectStoreNames.contains('messages')){
   const old=req.transaction.objectStore('messages')
   old.createIndex('timeline',['shop','consumerId','stamp'])
   if(old.indexNames.contains('period'))return
   old.createIndex('period',['shop','stamp'])
   const q=old.openCursor()
   q.onsuccess=()=>{
    const cursor=q.result
    if(!cursor)return
    cursor.update({...cursor.value,stamp:Date.parse(cursor.value.time)})
    cursor.continue()
   }
   return
  }
  req.result.createObjectStore('reviews')
  const messages=req.result.createObjectStore('messages',{autoIncrement:true})
  messages.createIndex('timeline',['shop','consumerId','stamp'])
  messages.createIndex('period',['shop','stamp'])
  messages.createIndex('signature','signature',{unique:true})
  messages.createIndex('shop','shop')
  messages.createIndex('client',['shop','consumerId'])
 }
 const db=await new Promise((resolve,reject)=>{
  req.onsuccess=()=>resolve(req.result)
  req.onerror=()=>reject(req.error)
 })
 db.onversionchange=()=>db.close()
 const table=name=>db.transaction(name).objectStore(name)
 return {
  async config(shop){
   return await read(table('settings').get(shop))||{names:[],words:[]}
  },
  configure(shop,value){
   return write(db,'settings',tx=>tx.objectStore('settings').put(value,shop))
  },
  ...archives(db),
  ...browse(db),
  scan:(...args)=>scanShop(db,...args),
  close:()=>db.close(),
  async import(text,fallback){
   let rows
   try{
    rows=/^[\s\uFEFF]*[\[{]/.test(text)?parseJsonRows(JSON.parse(text.trim())):parseCSV(text)
   }catch{throw Error('文件格式错误')}
   const {ix}=mapColumns(rows[0])
   const {ok,bad}=normalizeRowsWithMap(rows,ix,fallback)
   if(!ok.length||bad.length||rows.some(row=>row.length!==rows[0].length||row.some(v=>v!=null&&(typeof v==='object'||typeof v==='number'&&!Number.isSafeInteger(v))))||
     ok.some(r=>!r.shop||!r.sender||!validMessageTime(r.time)||!(r.content.trim()||r.file)))
     throw Error('请检查店铺、客户ID、发送方、时间和内容或附件，整批未导入')
   const unique=new Map(ok.map(r=>[createHash('sha256').update(buildRecordSig(r)).digest('hex'),r]))
   return new Promise((resolve,reject)=>{
    const tx=db.transaction(['messages','settings'],'readwrite')
    let added=0
    tx.oncomplete=()=>resolve(added)
    tx.onabort=()=>reject(tx.error)
    const table=tx.objectStore('messages')
    const entries=unique.entries()
    // Bound outstanding IDB requests without splitting the atomic import.
    function next(){
     const item=entries.next()
     if(item.done)return
     const [key,r]=item.value
     const check=table.index('signature').getKey(key)
     check.onsuccess=()=>{
      if(check.result===undefined){table.add({...r,stamp:Date.parse(r.time),signature:key});added++}
      next()
     }
    }
    for(let n=0;n<128;n++)next()
   })
  },
  async shops(){
   const configured=await read(table("settings").getAllKeys())
   return new Promise((resolve,reject)=>{
    const names=[]
    const q=db.transaction('messages').objectStore('messages').index('timeline').openKeyCursor()
    q.onerror=()=>reject(q.error)
    q.onsuccess=()=>{
     if(!q.result)return resolve([...new Set(names.concat(configured))].sort())
     const shop=q.result.key[0]
     names.push(shop)
     q.result.continue([shop,[]])
    }
   })
  },
  review(key,decision){
   return new Promise((resolve,reject)=>{
    const tx=db.transaction('reviews','readwrite')
    tx.objectStore('reviews').put(decision,key)
    tx.oncomplete=()=>resolve()
    tx.onabort=()=>reject(tx.error)
   })
  },
  async inspect(shop,names,words,from='',to=''){
   const settings=await this.config(shop)
   names??=settings.names
   words??=settings.words
   const start=from?Date.parse(from+'T00:00:00'):-Infinity
   const end=to?Date.parse(to+'T23:59:59.999'):Infinity
   const range=IDBKeyRange.bound([shop,start],[shop,end])
   const records=await read(table('messages').index('period').getAll(range))
   const job=await backgroundScan({records,names,words})
   job.reviewIds=job.findings.map(f=>JSON.stringify([f.shop,f.agent,f.category,f.topic,f.messageKeys]))
   const reviews={}
   await new Promise((resolve,reject)=>{
    const tx=db.transaction('reviews')
    tx.oncomplete=()=>resolve()
    tx.onabort=()=>reject(tx.error)
    job.reviewIds.forEach((key,i)=>{
     const q=tx.objectStore('reviews').get(key)
     q.onsuccess=()=>reviews[key]={decision:q.result,category:job.findings[i].category}
    })
   })
   return {...job,records,reviews,scores:scoreStaff(job,reviews)}
  },
  rows(shop,id){
   return new Promise((resolve,reject)=>{
    const table=db.transaction('messages').objectStore('messages')
    const q=id?table.index('client').getAll([shop,id]):table.index('shop').getAll(shop)
    q.onsuccess=()=>resolve(q.result.sort((a,b)=>Date.parse(a.time)-Date.parse(b.time)))
    q.onerror=()=>reject(q.error)
   })
  }
 }
}





function write(db,stores,run){
 return new Promise((resolve,reject)=>{
  const tx=db.transaction(stores,'readwrite')
  tx.oncomplete=()=>resolve()
  tx.onabort=()=>reject(tx.error||Error('事务取消'))
  try{run(tx)}catch(e){tx.abort();reject(e)}
 })
}
function read(q){
 return new Promise((resolve,reject)=>{
  q.onsuccess=()=>resolve(q.result)
  q.onerror=()=>reject(q.error)
 })
}
function backgroundScan(input){
 return new Promise((resolve,reject)=>{
  if(typeof globalThis.Worker==='function'){
   const url=URL.createObjectURL(new Blob([workerCode],{type:'text/javascript'}))
   let worker
   try{
    worker=new globalThis.Worker(url)
    const finish=()=>{worker.terminate();URL.revokeObjectURL(url)}
    worker.onmessage=e=>{finish();resolve(e.data)}
    worker.onerror=()=>{finish();reject(Error('后台质检失败'))}
    worker.postMessage(input)
   }catch(e){worker?.terminate();URL.revokeObjectURL(url);reject(e)}
   return
  }
  const {Worker}=require('worker_threads')
  const worker=new Worker(workerCode,{eval:true})
  worker.once('message',resolve)
  worker.once('error',reject)
  worker.once('exit',code=>{if(code)reject(Error('质检中断'))})
  worker.postMessage(input)
 })
}
function validMessageTime(value){
 const parts=/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})(?:[ T]|$)/.exec(value)
 if(!parts||!Number.isFinite(Date.parse(value)))return false
 const [,year,month,day]=parts.map(Number)
 return month>=1&&month<=12&&day>=1&&day<=new Date(year,month,0).getDate()
}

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



const {createHash}=require('crypto')
const defaults={
  "first": 3,
  "next": 5,
  "unanswered": 30,
  "repeat": 2,
  "promise": 24,
  "start": "00:00",
  "end": "00:00",
  "names": [],
  "weights": [
    25,
    20,
    25,
    15,
    15
  ],
  "penalties": [
    5,
    5,
    5,
    5,
    5
  ]
}

const dimensions = new Map([
  ['回复超时或未回复',0],['服务态度',1],['反复追问未解决',2],['售后服务',2],
  ['服务规范',3],['交易风险',3],['敏感词命中',3],['关键信息解释不清',3],
  ['承诺待跟进',4],['承诺未兑现',4],
])

function scoreStaff(job, reviews, deductions = []) {
  const staff = new Map(job.staff.map(row => [JSON.stringify([row.shop,row.name]),{...row,confirmed:0,deductions:[0,0,0,0,0]}]))
  const seen = new Set()
  const deducted = new Set()
  job.findings.forEach((finding,index)=>{
    const id = job.reviewIds[index]
    if (seen.has(id) || finding.scorable === false) return
    seen.add(id)
    const review = reviews[id]
    const row = staff.get(JSON.stringify([finding.shop,finding.agent]))
    if (!row || review?.category === '优秀服务' || review?.decision !== 'confirmed' || finding.category === '优秀服务') return
    row.confirmed++
    const dim = dimensions.get(review.category)
    if (dim === undefined || !row.name) return
    const event = JSON.stringify([row.shop,row.name,dim,finding.messageKeys?.[0] ?? id])
    if (deducted.has(event)) return
    deducted.add(event)
    deductions[index] = Math.min(row.weights[dim]-row.deductions[dim],row.penalties[dim])
    row.deductions[dim] += deductions[index]
  })
  return Array.from(staff.values(),row=>({...row,score:row.name ? 100-row.deductions.reduce((a,b)=>a+b,0) : null}))
}

// Intersect each local shift with the waiting interval, including yesterday's overnight shift.
function workingSeconds(from, to, rules) {
  if (from == null || to == null || to < from) return null
  if (rules.start === rules.end) return (to - from) / 1000
  const [startHour,startMinute] = rules.start.split(':').map(Number)
  const [endHour,endMinute] = rules.end.split(':').map(Number)
  const overnight = rules.start > rules.end
  const shift = new Date(from)
  if (overnight) shift.setDate(shift.getDate()-1)
  shift.setHours(startHour,startMinute,0,0)
  let elapsed = 0
  while (shift.getTime() < to) {
    const end = new Date(shift)
    if (overnight) end.setDate(end.getDate()+1)
    end.setHours(endHour,endMinute,0,0)
    elapsed += Math.max(0, Math.min(to,end.getTime()) - Math.max(from,shift.getTime()))
    shift.setDate(shift.getDate()+1)
  }
  return elapsed / 1000
}

const ACTIONABLE = /[？?]|请问|能否|怎么|什么时候|多久|还没|未收到|未处理|怎么办|能不能/u
const REPEATED = /什么时候|多久|还没|未收到|未处理|怎么还|再次问|催一下/u
function subject(text) {
  return text.match(/退款|退货|换货|补发|发货|联系|回复|反馈|解决|处理/u)?.[0] ?? ''
}

function directSpeech(text) {
  if (!/[“「"。，；！？,;!?\n]|禁止|请勿|不要|不能|不允许|不会|无需|切勿|谨防|拒绝|不建议|并非|没有说|不再|请别/u.test(text)) return text
  return text.replace(/“[^”]*”|「[^」]*」|"[^"]*"/gu,'')
    .split(/[，。；！？,;!?\n]/u)
    .filter(part => !/禁止|请勿|不要|不能|不允许|不会|无需|切勿|谨防|拒绝|不建议|并非|没有说|不再|请别/u.test(part))
    .join(' ')
}

const PROMISE = /(?:稍后|等一下|稍等|今天|明天|尽快|一个工作日内).{0,12}(?:回复|处理|反馈|联系|解决|补发|发货|退款|退货|换货)/u
const RESOLVED = /(?:已经|已|现已)(?:处理完成|处理好|回复|反馈|解决|发货|退款|补发|取消|修改)/u

function role(record, staffNames) {
  const sender = String(record.sender ?? '').trim()
  if (!sender || record.type === '消息卡片' || /助手|系统|机器人|自动回复|智能客服|chatbot/iu.test(sender) || /系统|机器人|自动回复/u.test(record.type)) return ''
  if (record.account && sender === record.account) return 'customer'
  if (staffNames.has(sender)) return 'staff'
  if (/^(?:客户|消费者|买家)(?:[\s:：\p{L}\d_-]|$)/u.test(sender)) return 'customer'
  if (/^(?:客服|售后|商家)(?:[\s:：\p{L}\d_-]|$)/u.test(sender)) return 'staff'
  // Exported buyer account identifies the customer but does not identify unnamed agents.
  return 'unknown'
}

function messageTime(value) {
  const text = String(value ?? '').trim()
  const time = Date.parse(text)
  if (Number.isFinite(time)) return time
  const legacy = /^\d{4}-\d{1,2}-\d{1,2}(?:\s|$)/.test(text) ? Date.parse(text.replace(/-/g, '/')) : NaN
  return Number.isFinite(legacy) ? legacy : null
}

function wordMatcher(words) {
  const patterns = words.map((word) => word.toLowerCase().split('*').filter(Boolean)).filter((parts) => parts.length)
  if (!patterns.length) return () => false
  return (text) => {
    const lower = text.toLowerCase()
    return patterns.some((parts) => {
      let offset = 0
      for (const part of parts) {
        const start = lower.indexOf(part, offset)
        if (start === -1) return false
        offset = start + part.length
      }
      return true
    })
  }
}

function buildSessions(records, gapMinutes, staffNames, configs) {
  const groups = new Map()
  const sessions = []
  for (const record of records) {
    const key = JSON.stringify([String(record.shop ?? '').trim(), record.consumerId])
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push({ record, time: messageTime(record.time), role: role(record, configs.get(String(record.shop ?? "").trim()) ?? staffNames) })
  }

  for (const messages of groups.values()) {
    messages.sort((a, b) => (a.time ?? -Infinity) - (b.time ?? -Infinity))
    let current
    let previous
    for (const message of messages) {
      if (!current || message.time === null || previous === null || message.time - previous > gapMinutes * 60000) {
        current = []
        sessions.push(current)
      }
      current.push(message)
      previous = message.time
    }
  }
  return sessions
}

function qualityCoverage(records, selected, { gapMinutes, signature, staffNames = [], configs }) {
  return buildSessions(records, gapMinutes, new Set(staffNames), configs).flatMap((full) => {
    const messages = full.filter(({ record }) => selected.has(record))
    if (!messages.length) return []
    const key = full[0].record.signature
    return [{ key, shop: String(full[0].record.shop ?? '').trim(), messages }]
  })
}

/** Apply deterministic rules to the local record snapshot and retain stable session anchors. */
function scanOfflineQuality(records, selected, { gapMinutes, words, signature, staffNames = [], rulesByShop = {}, horizon = -Infinity }) {
  const matchesWord = wordMatcher(words)
  const findings = []
  const locations = new Map()
  const configs = new Map(Object.entries(rulesByShop).map(([shop,r])=>[JSON.parse(shop),new Set([...staffNames,...r.names])]))
  const sessions = qualityCoverage(records, selected, { gapMinutes, signature, staffNames, configs })
  const performance = new Map()
  const lastTime = new Map()
  let dependsOnTime=false
  for (const session of sessions) {
    const end = session.messages.at(-1).time
    if (end != null) lastTime.set(session.shop,Math.max(horizon,lastTime.get(session.shop) ?? -Infinity,end))
  }
  // Keep promises distinct by shop, buyer, operation and explicit order.
  const promises = new Map()
  for (const {shop,messages} of sessions) {
    for (const {record,time,role:sender} of messages) {
      const text = String(record.content ?? '')
      if (!/稍|等|今天|明天|尽快|工作日|已|不用|取消|无需|不需要/u.test(text)) continue
      const orders = [...text.matchAll(/(?:订单号|单号)[：:\s]*([A-Za-z0-9_-]+)/gu)].map(m=>m[1])
      for (const clause of text.split(/[，。；,;\n]/u)) {
        const direct = directSpeech(clause)
        const cancel = sender==='customer' && /不用|取消|无需|不需要/u.test(clause)
        const complete = sender==='staff' && RESOLVED.test(direct)
        const promise = sender==='staff' && PROMISE.test(direct)
        if (!cancel && !complete && !promise) continue
        const topic = subject(cancel ? clause : (complete ? direct.match(RESOLVED)[0] : direct.match(PROMISE)[0]))
        if (!topic) continue
        const key = JSON.stringify([shop,record.consumerId,topic])
        const order = orders.length === 1 ? orders[0] : ''
        if (!promises.has(key)) promises.set(key,new Map())
        const active = promises.get(key)
        if (complete || cancel) {
          if (time == null || orders.length > 1) {
            for (const item of active.values()) item.ambiguous = true
            continue
          }
          if (active.get(order)?.time != null) active.delete(order)
          if (!order) for (const item of active.values()) item.ambiguous = true
          else if (active.has('')) active.get('').ambiguous = true
        } else {
          active.set(order,{record,time,topic,ambiguous:time==null || orders.length>1})
        }
      }
    }
  }
  const outstanding = new Map()
  for (const active of promises.values()) {
    for (const item of active.values()) {
      if (!outstanding.has(item.record)) outstanding.set(item.record,[])
      outstanding.get(item.record).push(item)
    }
  }
  let carried
  let checkedSessions = 0
  for (const { key: sessionKey, shop, messages } of sessions) {
    checkedSessions++
    const first = messages[0].record
    const label = `${first.shop?.trim() || '未归属店铺'} · 会话 ${checkedSessions} · ${first.time || '无时间'}`
    const rules = rulesByShop[JSON.stringify(shop)] ?? defaults
    const names = new Set(messages.filter(m=>m.role==='staff').map(m=>m.record.sender.trim()))
    function stats(name) {
      const id = JSON.stringify([shop,name])
      if (!performance.has(id)) performance.set(id,{shop,name,sessions:0,replies:0,seconds:0,checks:0,late:0,weights:rules.weights,penalties:rules.penalties})
      return performance.get(id)
    }
    if (messages.some(m => m.role==='unknown')) names.add(null)
    for (const name of names) stats(name).sessions++
    const triggered = new Set()
    function flag(category, reason, owner, evidence, related, eligible=true, topic='') {
      const messageKeys = [evidence, related].filter(Boolean).map(record =>
        record.signature)
      const identity = JSON.stringify([category,owner,category==='承诺待跟进' ? [messageKeys[0],topic] : null])
      if (triggered.has(identity)) return
      triggered.add(identity)
      const scorable = Boolean(owner && eligible && dimensions.has(category))
      const description = [label,owner || '未归属客服',category,evidence.time || '无时间',reason]
      if (!scorable) description.push('仅供核对，不扣分')
      if (!locations.has(evidence)) locations.set(evidence,[])
      const finding = { category, issue: description.join(' · '), shop, sessionKey, agent:owner, messageKeys, scorable, topic }
      locations.get(evidence).push(finding)
      findings.push(finding)
    }

    let pending = carried
    carried = undefined
    let responded = pending?.followUp ?? false
    let uncertain
    function checkReply(reply) {
      if (reply?.role === 'unknown' || pending.time == null || reply?.time == null) {
        uncertain = pending.record
      } else {
        const seconds = workingSeconds(pending.time,reply.time,rules)
        if (seconds === 0 && workingSeconds(pending.time,reply.time+1,rules) === 0) {
          pending = undefined
          return
        }
        const owner = reply.record.sender.trim()
        const row = stats(owner)
        row.checks++
        if (!responded) { row.replies++; row.seconds+=seconds }
        if (seconds >= (responded ? rules.next : rules.first)*60) {
          row.late++
          flag('回复超时或未回复', '观察到客服回复间隔 '+Math.floor(seconds/60)+' 分钟，需要核对值班时段。',owner,reply.record,pending.record)
        }
        responded=true
      }
      pending = undefined
    }
    const sensitiveOwners = new Map()
    const questions = new Map()
    const unresolved = []
    for (const { record, time, role: sender } of messages) {
      const text = String(record.content ?? '')
      const direct = directSpeech(text)
      if (sender === 'customer') {
        if (REPEATED.test(direct)) {
          const topic = subject(direct)
          const prior = questions.get(topic)
          questions.set(topic,{count:(prior?.count ?? 0)+1,first:prior?.first ?? record,last:record})
        }
        if (!pending && ACTIONABLE.test(text)) pending = { time,record,followUp:responded }
      }
      if (sender === 'staff') {
        if (pending) checkReply({ role: sender, time, record })
        if (RESOLVED.test(direct)) { questions.delete(subject(direct)) }
        if (outstanding.has(record)) unresolved.push(...outstanding.get(record))
        if (/别烦|爱买不买|自己看去|管不了|关我什么事/.test(direct)) flag('服务态度','出现疑似不耐烦或推诿表达，请核对语境。',record.sender.trim(),record)
        if (/私下转账|私下交易|加我微信|扫码付款/.test(direct)) flag('交易风险','发现站外联系或付款表达，请核对交易渠道。',record.sender.trim(),record)
        if (/^(嗯|哦|行|知道了)[。！!]*$/.test(direct)) flag('服务规范','发现简短应答，请检查是否充分说明处理方式。',record.sender.trim(),record)
      }
      if (sender === 'unknown' && pending) checkReply({ role: sender, time, record })
      if (sender==='customer') {
        if (/退款|退货|换货|补发|售后/.test(text) && /被拒|投诉|拖延|迟迟|没收到|未到账|不给|一直没|失败/.test(text)) flag('售后服务','售后异常线索，需核对处理结果。',null,record)
        if (/投诉|差评|举报|太生气/.test(direct)) flag('客户情绪','客户提及投诉或负面评价，请核对原因。',null,record)
        if (/服务很好|非常满意|给你好评/.test(direct)) flag('优秀服务','客户明确表达认可，供复核。',null,record)
      }
      if (sender==='staff' && /主动联系|已经帮您跟进/.test(direct)) flag('优秀服务','发现主动跟进表达。',record.sender.trim(),record)
      if (sender && matchesWord(text)) {
        const owner = sender==='staff' && matchesWord(direct) ? record.sender.trim() : null
        if (!sensitiveOwners.has(owner)) sensitiveOwners.set(owner,record)
      }
    }
    const next = sessions[checkedSessions]
    if (pending?.time != null && next?.shop === shop && next.messages[0].record.consumerId === first.consumerId) {
      carried = pending
      pending = undefined
    }
    if (pending && pending.time != null || unresolved.length) dependsOnTime=true
    if (pending && pending.time != null) flag('回复超时或未回复',
      (workingSeconds(pending.time,lastTime.get(shop),rules)>=rules.unanswered*60?'长时间未回复。':'')+'选中范围内未找到后续客服回复，可能缺少后续记录。',null,pending.record)
    else if (uncertain || pending) flag('回复超时或未回复', '后续消息的发送方或时间无法确认，需人工核对回复情况。',null,uncertain ?? pending.record)
    for (const item of questions.values()) {
      if (item.count >= rules.repeat) flag('反复追问未解决','发现 '+item.count+' 条同主题追问，需核对是否解决。',null,item.last,item.first)
    }
    for (const item of unresolved) {
      const elapsed = lastTime.get(shop)-item.time
      const status = item.ambiguous || !(elapsed>0) ? '证据不足' :
        elapsed >= rules.promise*3600000 ? '超过跟进时限，需核验' : '未到期'
      flag('承诺待跟进',item.topic+'承诺：'+status+'。选中范围未匹配明确完成记录。',
        item.ambiguous ? null : item.record.sender.trim(),item.record,null,status.startsWith("超过"),item.topic)
    }
    for (const [owner,record] of sensitiveOwners) flag('敏感词命中', '会话正文命中本机敏感词表。',owner,record)
  }
  records.forEach((record,index) => {
    const linked = locations.get(record)
    if (linked) for (const finding of linked) finding.recordIndex = index
  })
  const staff = Array.from(performance.values(),row=>({...row,
    average:row.replies ? Math.round(row.seconds/row.replies) : null,
    rate:row.checks ? Math.round(row.late*1000/row.checks)/10 : null}))
  return { findings, checkedSessions, staff, dependsOnTime, coverage: sessions.map(({ key, shop }) => ({ key, shop })) }
}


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

function browse(db){
 const table=()=>db.transaction('messages').objectStore('messages')
 function bounds({from,to}){
  return [from?Date.parse(from+'T00:00:00'):-Infinity,to?Date.parse(to+'T23:59:59.999'):Infinity]
 }
 return {
  async health(){
   const t=table()
   const [messages,...counts]=await Promise.all([t.count(),...['timeline','client','signature','shop','period'].map(name=>t.index(name).count())].map(read))
   return {messages,healthy:counts.every(n=>n===messages)}
  },
  customers(filter,after){
   const {shop,query=''}=filter
   const [start,end]=bounds(filter)
   const ids=[]
   const range=IDBKeyRange.bound(after?[shop,after,[]]:[shop],[shop,[]])
   const index=table().index('timeline')
   const finish=async next=>{
    const previews=await Promise.all(ids.map(async id=>{
     const range=IDBKeyRange.bound([shop,id,start],[shop,id,end])
     const cursor=await read(index.openCursor(range,'prev'))
     const row=cursor?.value
     return {id,text:(row?.content||'附件').slice(0,80),stamp:row?.stamp}
    }))
    return {ids,next,previews}
   }
   const q=query?index.openCursor(range):index.openKeyCursor(range)
   return new Promise((resolve,reject)=>{
    q.onerror=()=>reject(q.error)
    q.onsuccess=()=>{
     if(filter.signal?.aborted)return reject(filter.signal.reason)
     const c=q.result
     if(!c)return resolve(finish())
     const [,id,stamp]=c.key
     if(stamp<start)return c.continue([shop,id,start])
     if(stamp<=end){
      if(query&&!id.includes(query)&&!c.value.sender.includes(query)&&!c.value.account.includes(query))return c.continue()
      if(ids.length===50)return resolve(finish(ids.at(-1)))
      ids.push(id)
     }
     c.continue([shop,id,[]])
    }
   })
  },
  async timeline(filter,id,offset=0,evidence){
   const [start,end]=bounds(filter)
   const key=t=>[filter.shop,id,t]
   const index=table().index('timeline')
   const range=IDBKeyRange.bound(key(start),key(end))
   const count=read(index.count(range))
   if(evidence){
    const stamp=evidence.stamp
    const [before,same]=await Promise.all([
     stamp===start?0:read(index.count(IDBKeyRange.bound(key(start),key(stamp),false,true))),
     read(index.getAll(key(stamp)))
    ])
    const i=same.findIndex(r=>r.signature===evidence.signature)
    if(i<0)throw Error('证据已失效')
    offset=Math.floor((before+i)/50)*50
   }
   const total=await count
   const items=[]
   if(offset<total)await new Promise((resolve,reject)=>{
    const q=table().index('timeline').openCursor(range)
    let skip=offset
    q.onerror=()=>reject(q.error)
    q.onsuccess=()=>{
     if(filter.signal?.aborted)return reject(filter.signal.reason)
     const c=q.result
     if(!c)return resolve()
     if(skip){c.advance(skip);skip=0;return}
     items.push(c.value)
     if(items.length===50)return resolve()
     c.continue()
    }
   })
   return {items,total,offset}
  }
 }
}

const qualityCaches=new WeakMap()

async function scanShop(db,shop,names=[],words=[],from='',to='',progress=()=>{}){
 const start=from?Date.parse(from+'T00:00:00'):-Infinity
 const end=to?Date.parse(to+'T23:59:59.999'):Infinity
 const period=IDBKeyRange.bound([shop,start],[shop,end])
 const table=()=>db.transaction('messages').objectStore('messages')
 const size=10000
 const source=table()
 const [last,latest]=await Promise.all([
  read(source.index('period').openKeyCursor(period,'prev')),
  read(source.openKeyCursor(null,'prev'))
 ])
 const horizon=last?.key[1]
 const cache=qualityCaches.get(db)||new Map()
 qualityCaches.set(db,cache)
 const job={days:new Map(),messageCount:0,cachedMessages:0,checkedSessions:0,findings:[],reviews:{},background:true}
 const agents=new Map()
 async function processBatch(records){
  if(!records.length)return
  const digest=createHash('sha256').update(JSON.stringify([shop,names,words]))
  for(const r of records){
   digest.update(JSON.stringify([r.signature,r.account]))
   const d=new Date(r.stamp)
   const day=[d.getFullYear(),String(d.getMonth()+1).padStart(2,'0'),String(d.getDate()).padStart(2,'0')].join('-')
   job.days.set(day,(job.days.get(day)||0)+1)
  }
  const key=digest.digest('hex')
  let batch=cache.get(key)
  if(!batch||batch.dependsOnTime&&batch.horizon!==horizon){
   batch=await backgroundScan({records,names,words,horizon})
   batch.horizon=horizon
   // Cap retained summaries even when every message triggers an alert.
   if(batch.findings.length+batch.staff.length<=500){
    cache.set(key,batch)
    if(cache.size>128)cache.delete(cache.keys().next().value)
   }
  }else job.cachedMessages+=records.length
  for(const f of batch.findings){
   const {recordIndex,...finding}=f
   const {consumerId,signature,stamp}=records[recordIndex]
   job.findings.push({...finding,consumerId,signature,stamp,
    issue:f.issue.replace(/ · 会话 (\d+) · /,(_,n)=>' · 会话 '+(job.checkedSessions+Number(n))+' · ')})
  }
  job.checkedSessions+=batch.checkedSessions
  for(const row of batch.staff){
   if(!agents.has(row.name))agents.set(row.name,{...row})
   else{
    const combined=agents.get(row.name)
    for(const stat of ['sessions','checks','late','seconds','replies'])combined[stat]+=row[stat]
   }
  }
  job.messageCount+=records.length
  progress(job.messageCount)
 }
 if(last){
  const narrow=from||to?await read(table().index('period').getAll(period,size+1)):null
  if(narrow&&narrow.length<=size)await processBatch(narrow)
  else{
   // The final customer may continue beyond the page. Read it again on the next page.
   let lower=[shop]
   while(true){
    const range=IDBKeyRange.bound(lower,[shop,[]])
    let rows=await read(table().index('timeline').getAll(range,size+1))
    const more=rows.length>size
    if(more){
     const id=rows[size].consumerId
     if(rows[0].consumerId===id){
      const customer=IDBKeyRange.bound([shop,id,start],[shop,id,end])
      rows=await read(table().index('timeline').getAll(customer))
      lower=[shop,id,[]]
     }else{
      rows=rows.slice(0,rows.findIndex(r=>r.consumerId===id))
      lower=[shop,id]
     }
    }
    await processBatch(rows.filter(r=>r.stamp>=start&&r.stamp<=end))
    if(!more)break
   }
  }
 }
 job.staff=Array.from(agents.values(),row=>({...row,average:row.replies?Math.round(row.seconds/row.replies):null,rate:row.checks?Math.round(row.late*1000/row.checks)/10:null}))
 job.reviewIds=job.findings.map(f=>JSON.stringify([f.shop,f.agent,f.category,f.topic,f.messageKeys]))
 const tx=db.transaction(['messages','reviews'])
 const rows=tx.objectStore('messages')
 const reviews=tx.objectStore('reviews')
 // Keep only a small number of review requests in flight, even on a noisy shop.
 let next=0
 const finished=new Promise((resolve,reject)=>{
  tx.oncomplete=resolve
  tx.onabort=()=>reject(tx.error||Error('复核读取中断'))
 })
 function readNext(){
  const i=next++
  if(i>=job.reviewIds.length)return
  const key=job.reviewIds[i]
  const q=reviews.get(key)
  q.onsuccess=()=>{
   job.reviews[key]={decision:q.result,category:job.findings[i].category}
   readNext()
  }
 }
 for(let i=0;i<64;i++)readNext()
 // Imports only append and removal always covers the entire shop.
 const [final,tail]=await Promise.all([
  read(rows.openKeyCursor(null,'prev')),read(rows.index('period').openKeyCursor(period,'prev')),finished
 ])
 if(final?.primaryKey!==latest?.primaryKey||tail?.primaryKey!==last?.primaryKey)throw Error('质检期间数据变化，请重新质检')
 job.scores=scoreStaff(job,job.reviews)
 return job
}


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


const workerCode="const defaults={\n  \"first\": 3,\n  \"next\": 5,\n  \"unanswered\": 30,\n  \"repeat\": 2,\n  \"promise\": 24,\n  \"start\": \"00:00\",\n  \"end\": \"00:00\",\n  \"names\": [],\n  \"weights\": [\n    25,\n    20,\n    25,\n    15,\n    15\n  ],\n  \"penalties\": [\n    5,\n    5,\n    5,\n    5,\n    5\n  ]\n}\n\nconst dimensions = new Map([\n  ['回复超时或未回复',0],['服务态度',1],['反复追问未解决',2],['售后服务',2],\n  ['服务规范',3],['交易风险',3],['敏感词命中',3],['关键信息解释不清',3],\n  ['承诺待跟进',4],['承诺未兑现',4],\n])\n\nfunction scoreStaff(job, reviews, deductions = []) {\n  const staff = new Map(job.staff.map(row => [JSON.stringify([row.shop,row.name]),{...row,confirmed:0,deductions:[0,0,0,0,0]}]))\n  const seen = new Set()\n  const deducted = new Set()\n  job.findings.forEach((finding,index)=>{\n    const id = job.reviewIds[index]\n    if (seen.has(id) || finding.scorable === false) return\n    seen.add(id)\n    const review = reviews[id]\n    const row = staff.get(JSON.stringify([finding.shop,finding.agent]))\n    if (!row || review?.category === '优秀服务' || review?.decision !== 'confirmed' || finding.category === '优秀服务') return\n    row.confirmed++\n    const dim = dimensions.get(review.category)\n    if (dim === undefined || !row.name) return\n    const event = JSON.stringify([row.shop,row.name,dim,finding.messageKeys?.[0] ?? id])\n    if (deducted.has(event)) return\n    deducted.add(event)\n    deductions[index] = Math.min(row.weights[dim]-row.deductions[dim],row.penalties[dim])\n    row.deductions[dim] += deductions[index]\n  })\n  return Array.from(staff.values(),row=>({...row,score:row.name ? 100-row.deductions.reduce((a,b)=>a+b,0) : null}))\n}\n\n// Intersect each local shift with the waiting interval, including yesterday's overnight shift.\nfunction workingSeconds(from, to, rules) {\n  if (from == null || to == null || to < from) return null\n  if (rules.start === rules.end) return (to - from) / 1000\n  const [startHour,startMinute] = rules.start.split(':').map(Number)\n  const [endHour,endMinute] = rules.end.split(':').map(Number)\n  const overnight = rules.start > rules.end\n  const shift = new Date(from)\n  if (overnight) shift.setDate(shift.getDate()-1)\n  shift.setHours(startHour,startMinute,0,0)\n  let elapsed = 0\n  while (shift.getTime() < to) {\n    const end = new Date(shift)\n    if (overnight) end.setDate(end.getDate()+1)\n    end.setHours(endHour,endMinute,0,0)\n    elapsed += Math.max(0, Math.min(to,end.getTime()) - Math.max(from,shift.getTime()))\n    shift.setDate(shift.getDate()+1)\n  }\n  return elapsed / 1000\n}\n\nconst ACTIONABLE = /[？?]|请问|能否|怎么|什么时候|多久|还没|未收到|未处理|怎么办|能不能/u\nconst REPEATED = /什么时候|多久|还没|未收到|未处理|怎么还|再次问|催一下/u\nfunction subject(text) {\n  return text.match(/退款|退货|换货|补发|发货|联系|回复|反馈|解决|处理/u)?.[0] ?? ''\n}\n\nfunction directSpeech(text) {\n  if (!/[“「\"。，；！？,;!?\\n]|禁止|请勿|不要|不能|不允许|不会|无需|切勿|谨防|拒绝|不建议|并非|没有说|不再|请别/u.test(text)) return text\n  return text.replace(/“[^”]*”|「[^」]*」|\"[^\"]*\"/gu,'')\n    .split(/[，。；！？,;!?\\n]/u)\n    .filter(part => !/禁止|请勿|不要|不能|不允许|不会|无需|切勿|谨防|拒绝|不建议|并非|没有说|不再|请别/u.test(part))\n    .join(' ')\n}\n\nconst PROMISE = /(?:稍后|等一下|稍等|今天|明天|尽快|一个工作日内).{0,12}(?:回复|处理|反馈|联系|解决|补发|发货|退款|退货|换货)/u\nconst RESOLVED = /(?:已经|已|现已)(?:处理完成|处理好|回复|反馈|解决|发货|退款|补发|取消|修改)/u\n\nfunction role(record, staffNames) {\n  const sender = String(record.sender ?? '').trim()\n  if (!sender || record.type === '消息卡片' || /助手|系统|机器人|自动回复|智能客服|chatbot/iu.test(sender) || /系统|机器人|自动回复/u.test(record.type)) return ''\n  if (record.account && sender === record.account) return 'customer'\n  if (staffNames.has(sender)) return 'staff'\n  if (/^(?:客户|消费者|买家)(?:[\\s:：\\p{L}\\d_-]|$)/u.test(sender)) return 'customer'\n  if (/^(?:客服|售后|商家)(?:[\\s:：\\p{L}\\d_-]|$)/u.test(sender)) return 'staff'\n  // Exported buyer account identifies the customer but does not identify unnamed agents.\n  return 'unknown'\n}\n\nfunction messageTime(value) {\n  const text = String(value ?? '').trim()\n  const time = Date.parse(text)\n  if (Number.isFinite(time)) return time\n  const legacy = /^\\d{4}-\\d{1,2}-\\d{1,2}(?:\\s|$)/.test(text) ? Date.parse(text.replace(/-/g, '/')) : NaN\n  return Number.isFinite(legacy) ? legacy : null\n}\n\nfunction wordMatcher(words) {\n  const patterns = words.map((word) => word.toLowerCase().split('*').filter(Boolean)).filter((parts) => parts.length)\n  if (!patterns.length) return () => false\n  return (text) => {\n    const lower = text.toLowerCase()\n    return patterns.some((parts) => {\n      let offset = 0\n      for (const part of parts) {\n        const start = lower.indexOf(part, offset)\n        if (start === -1) return false\n        offset = start + part.length\n      }\n      return true\n    })\n  }\n}\n\nfunction buildSessions(records, gapMinutes, staffNames, configs) {\n  const groups = new Map()\n  const sessions = []\n  for (const record of records) {\n    const key = JSON.stringify([String(record.shop ?? '').trim(), record.consumerId])\n    if (!groups.has(key)) groups.set(key, [])\n    groups.get(key).push({ record, time: messageTime(record.time), role: role(record, configs.get(String(record.shop ?? \"\").trim()) ?? staffNames) })\n  }\n\n  for (const messages of groups.values()) {\n    messages.sort((a, b) => (a.time ?? -Infinity) - (b.time ?? -Infinity))\n    let current\n    let previous\n    for (const message of messages) {\n      if (!current || message.time === null || previous === null || message.time - previous > gapMinutes * 60000) {\n        current = []\n        sessions.push(current)\n      }\n      current.push(message)\n      previous = message.time\n    }\n  }\n  return sessions\n}\n\nfunction qualityCoverage(records, selected, { gapMinutes, signature, staffNames = [], configs }) {\n  return buildSessions(records, gapMinutes, new Set(staffNames), configs).flatMap((full) => {\n    const messages = full.filter(({ record }) => selected.has(record))\n    if (!messages.length) return []\n    const key = full[0].record.signature\n    return [{ key, shop: String(full[0].record.shop ?? '').trim(), messages }]\n  })\n}\n\n/** Apply deterministic rules to the local record snapshot and retain stable session anchors. */\nfunction scanOfflineQuality(records, selected, { gapMinutes, words, signature, staffNames = [], rulesByShop = {}, horizon = -Infinity }) {\n  const matchesWord = wordMatcher(words)\n  const findings = []\n  const locations = new Map()\n  const configs = new Map(Object.entries(rulesByShop).map(([shop,r])=>[JSON.parse(shop),new Set([...staffNames,...r.names])]))\n  const sessions = qualityCoverage(records, selected, { gapMinutes, signature, staffNames, configs })\n  const performance = new Map()\n  const lastTime = new Map()\n  let dependsOnTime=false\n  for (const session of sessions) {\n    const end = session.messages.at(-1).time\n    if (end != null) lastTime.set(session.shop,Math.max(horizon,lastTime.get(session.shop) ?? -Infinity,end))\n  }\n  // Keep promises distinct by shop, buyer, operation and explicit order.\n  const promises = new Map()\n  for (const {shop,messages} of sessions) {\n    for (const {record,time,role:sender} of messages) {\n      const text = String(record.content ?? '')\n      if (!/稍|等|今天|明天|尽快|工作日|已|不用|取消|无需|不需要/u.test(text)) continue\n      const orders = [...text.matchAll(/(?:订单号|单号)[：:\\s]*([A-Za-z0-9_-]+)/gu)].map(m=>m[1])\n      for (const clause of text.split(/[，。；,;\\n]/u)) {\n        const direct = directSpeech(clause)\n        const cancel = sender==='customer' && /不用|取消|无需|不需要/u.test(clause)\n        const complete = sender==='staff' && RESOLVED.test(direct)\n        const promise = sender==='staff' && PROMISE.test(direct)\n        if (!cancel && !complete && !promise) continue\n        const topic = subject(cancel ? clause : (complete ? direct.match(RESOLVED)[0] : direct.match(PROMISE)[0]))\n        if (!topic) continue\n        const key = JSON.stringify([shop,record.consumerId,topic])\n        const order = orders.length === 1 ? orders[0] : ''\n        if (!promises.has(key)) promises.set(key,new Map())\n        const active = promises.get(key)\n        if (complete || cancel) {\n          if (time == null || orders.length > 1) {\n            for (const item of active.values()) item.ambiguous = true\n            continue\n          }\n          if (active.get(order)?.time != null) active.delete(order)\n          if (!order) for (const item of active.values()) item.ambiguous = true\n          else if (active.has('')) active.get('').ambiguous = true\n        } else {\n          active.set(order,{record,time,topic,ambiguous:time==null || orders.length>1})\n        }\n      }\n    }\n  }\n  const outstanding = new Map()\n  for (const active of promises.values()) {\n    for (const item of active.values()) {\n      if (!outstanding.has(item.record)) outstanding.set(item.record,[])\n      outstanding.get(item.record).push(item)\n    }\n  }\n  let carried\n  let checkedSessions = 0\n  for (const { key: sessionKey, shop, messages } of sessions) {\n    checkedSessions++\n    const first = messages[0].record\n    const label = `${first.shop?.trim() || '未归属店铺'} · 会话 ${checkedSessions} · ${first.time || '无时间'}`\n    const rules = rulesByShop[JSON.stringify(shop)] ?? defaults\n    const names = new Set(messages.filter(m=>m.role==='staff').map(m=>m.record.sender.trim()))\n    function stats(name) {\n      const id = JSON.stringify([shop,name])\n      if (!performance.has(id)) performance.set(id,{shop,name,sessions:0,replies:0,seconds:0,checks:0,late:0,weights:rules.weights,penalties:rules.penalties})\n      return performance.get(id)\n    }\n    if (messages.some(m => m.role==='unknown')) names.add(null)\n    for (const name of names) stats(name).sessions++\n    const triggered = new Set()\n    function flag(category, reason, owner, evidence, related, eligible=true, topic='') {\n      const messageKeys = [evidence, related].filter(Boolean).map(record =>\n        record.signature)\n      const identity = JSON.stringify([category,owner,category==='承诺待跟进' ? [messageKeys[0],topic] : null])\n      if (triggered.has(identity)) return\n      triggered.add(identity)\n      const scorable = Boolean(owner && eligible && dimensions.has(category))\n      const description = [label,owner || '未归属客服',category,evidence.time || '无时间',reason]\n      if (!scorable) description.push('仅供核对，不扣分')\n      if (!locations.has(evidence)) locations.set(evidence,[])\n      const finding = { category, issue: description.join(' · '), shop, sessionKey, agent:owner, messageKeys, scorable, topic }\n      locations.get(evidence).push(finding)\n      findings.push(finding)\n    }\n\n    let pending = carried\n    carried = undefined\n    let responded = pending?.followUp ?? false\n    let uncertain\n    function checkReply(reply) {\n      if (reply?.role === 'unknown' || pending.time == null || reply?.time == null) {\n        uncertain = pending.record\n      } else {\n        const seconds = workingSeconds(pending.time,reply.time,rules)\n        if (seconds === 0 && workingSeconds(pending.time,reply.time+1,rules) === 0) {\n          pending = undefined\n          return\n        }\n        const owner = reply.record.sender.trim()\n        const row = stats(owner)\n        row.checks++\n        if (!responded) { row.replies++; row.seconds+=seconds }\n        if (seconds >= (responded ? rules.next : rules.first)*60) {\n          row.late++\n          flag('回复超时或未回复', '观察到客服回复间隔 '+Math.floor(seconds/60)+' 分钟，需要核对值班时段。',owner,reply.record,pending.record)\n        }\n        responded=true\n      }\n      pending = undefined\n    }\n    const sensitiveOwners = new Map()\n    const questions = new Map()\n    const unresolved = []\n    for (const { record, time, role: sender } of messages) {\n      const text = String(record.content ?? '')\n      const direct = directSpeech(text)\n      if (sender === 'customer') {\n        if (REPEATED.test(direct)) {\n          const topic = subject(direct)\n          const prior = questions.get(topic)\n          questions.set(topic,{count:(prior?.count ?? 0)+1,first:prior?.first ?? record,last:record})\n        }\n        if (!pending && ACTIONABLE.test(text)) pending = { time,record,followUp:responded }\n      }\n      if (sender === 'staff') {\n        if (pending) checkReply({ role: sender, time, record })\n        if (RESOLVED.test(direct)) { questions.delete(subject(direct)) }\n        if (outstanding.has(record)) unresolved.push(...outstanding.get(record))\n        if (/别烦|爱买不买|自己看去|管不了|关我什么事/.test(direct)) flag('服务态度','出现疑似不耐烦或推诿表达，请核对语境。',record.sender.trim(),record)\n        if (/私下转账|私下交易|加我微信|扫码付款/.test(direct)) flag('交易风险','发现站外联系或付款表达，请核对交易渠道。',record.sender.trim(),record)\n        if (/^(嗯|哦|行|知道了)[。！!]*$/.test(direct)) flag('服务规范','发现简短应答，请检查是否充分说明处理方式。',record.sender.trim(),record)\n      }\n      if (sender === 'unknown' && pending) checkReply({ role: sender, time, record })\n      if (sender==='customer') {\n        if (/退款|退货|换货|补发|售后/.test(text) && /被拒|投诉|拖延|迟迟|没收到|未到账|不给|一直没|失败/.test(text)) flag('售后服务','售后异常线索，需核对处理结果。',null,record)\n        if (/投诉|差评|举报|太生气/.test(direct)) flag('客户情绪','客户提及投诉或负面评价，请核对原因。',null,record)\n        if (/服务很好|非常满意|给你好评/.test(direct)) flag('优秀服务','客户明确表达认可，供复核。',null,record)\n      }\n      if (sender==='staff' && /主动联系|已经帮您跟进/.test(direct)) flag('优秀服务','发现主动跟进表达。',record.sender.trim(),record)\n      if (sender && matchesWord(text)) {\n        const owner = sender==='staff' && matchesWord(direct) ? record.sender.trim() : null\n        if (!sensitiveOwners.has(owner)) sensitiveOwners.set(owner,record)\n      }\n    }\n    const next = sessions[checkedSessions]\n    if (pending?.time != null && next?.shop === shop && next.messages[0].record.consumerId === first.consumerId) {\n      carried = pending\n      pending = undefined\n    }\n    if (pending && pending.time != null || unresolved.length) dependsOnTime=true\n    if (pending && pending.time != null) flag('回复超时或未回复',\n      (workingSeconds(pending.time,lastTime.get(shop),rules)>=rules.unanswered*60?'长时间未回复。':'')+'选中范围内未找到后续客服回复，可能缺少后续记录。',null,pending.record)\n    else if (uncertain || pending) flag('回复超时或未回复', '后续消息的发送方或时间无法确认，需人工核对回复情况。',null,uncertain ?? pending.record)\n    for (const item of questions.values()) {\n      if (item.count >= rules.repeat) flag('反复追问未解决','发现 '+item.count+' 条同主题追问，需核对是否解决。',null,item.last,item.first)\n    }\n    for (const item of unresolved) {\n      const elapsed = lastTime.get(shop)-item.time\n      const status = item.ambiguous || !(elapsed>0) ? '证据不足' :\n        elapsed >= rules.promise*3600000 ? '超过跟进时限，需核验' : '未到期'\n      flag('承诺待跟进',item.topic+'承诺：'+status+'。选中范围未匹配明确完成记录。',\n        item.ambiguous ? null : item.record.sender.trim(),item.record,null,status.startsWith(\"超过\"),item.topic)\n    }\n    for (const [owner,record] of sensitiveOwners) flag('敏感词命中', '会话正文命中本机敏感词表。',owner,record)\n  }\n  records.forEach((record,index) => {\n    const linked = locations.get(record)\n    if (linked) for (const finding of linked) finding.recordIndex = index\n  })\n  const staff = Array.from(performance.values(),row=>({...row,\n    average:row.replies ? Math.round(row.seconds/row.replies) : null,\n    rate:row.checks ? Math.round(row.late*1000/row.checks)/10 : null}))\n  return { findings, checkedSessions, staff, dependsOnTime, coverage: sessions.map(({ key, shop }) => ({ key, shop })) }\n}\n\r\n\nfunction runQuality({records,names,words,horizon}){\n const job=scanOfflineQuality(records,new Set(records),{gapMinutes:30,words,staffNames:names,horizon})\n return {findings:job.findings,staff:job.staff,checkedSessions:job.checkedSessions,dependsOnTime:job.dependsOnTime,background:true}\n}\nif(typeof self!=='undefined'){\n self.onmessage=e=>self.postMessage(runQuality(e.data))\n}else{\n const {parentPort}=require('worker_threads')\n parentPort.once('message',input=>parentPort.postMessage(runQuality(input)))\n}\r\n\r\n"
