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
 const req=indexedDB.open('customer-workbench:'+id,3)
 req.onupgradeneeded=()=>{
  if(!req.result.objectStoreNames.contains('settings'))req.result.createObjectStore('settings')
  if(req.result.objectStoreNames.contains('messages')){
   const old=req.transaction.objectStore('messages')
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
  close:()=>db.close(),
  async import(text,fallback,onlyNew=false){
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
    if(onlyNew){
     for(const shop of new Set(ok.map(r=>r.shop))){
      for(const q of [table.index('shop').getKey(shop),tx.objectStore('settings').getKey(shop)]){
       q.onsuccess=()=>{if(q.result!==undefined)tx.abort()}
      }
     }
    }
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
    const q=db.transaction('messages').objectStore('messages').index('shop').openKeyCursor(null,'nextunique')
    q.onerror=()=>reject(q.error)
    q.onsuccess=()=>{
     if(!q.result)return resolve([...new Set(names.concat(configured))].sort())
     names.push(q.result.key)
     q.result.continue()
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
function scanOfflineQuality(records, selected, { gapMinutes, words, signature, staffNames = [], rulesByShop = {} }) {
  const matchesWord = wordMatcher(words)
  const findings = []
  const locations = new Map()
  const configs = new Map(Object.entries(rulesByShop).map(([shop,r])=>[JSON.parse(shop),new Set([...staffNames,...r.names])]))
  const sessions = qualityCoverage(records, selected, { gapMinutes, signature, staffNames, configs })
  const performance = new Map()
  const lastTime = new Map()
  for (const session of sessions) {
    const end = session.messages.at(-1).time
    if (end != null) lastTime.set(session.shop,Math.max(lastTime.get(session.shop) ?? -Infinity,end))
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
  return { findings, checkedSessions, staff, coverage: sessions.map(({ key, shop }) => ({ key, shop })) }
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

function previewHistory(text,fallback=''){
 let records
 try{records=JSON.parse(text.trim())}catch{throw Error('无效的 JSON')}
 if(!Array.isArray(records)||!records.length)throw Error('需要非空的 DSH 记录数组')
 const counts=new Map()
 const fields=['consumerId','shop','account','sender','type','time','content','file']
 const clean=records.map((row,i)=>{
  if(!row||fields.some(key=>row[key]!=null&&typeof row[key]!=='string')||
   !row.consumerId?.trim()||!row.sender?.trim()||!validMessageTime(row.time?.trim()||'')||
   !(row.content?.trim()||row.file?.trim()))throw Error('第 '+(i+1)+' 条记录无效，请检查客户 ID、发送方、时间、正文或附件')
  const shop=row.shop?.trim()||fallback.trim()
  if(!shop)throw Error('有未归属的记录，请填写默认店铺')
  counts.set(shop,(counts.get(shop)||0)+1)
  // Drop DSH metadata and unrelated alias columns before importing.
  return Object.fromEntries(fields.map(key=>[key,row[key]??'']))
 })
 const payload=JSON.stringify(clean)
 return {counts,async commit(db){
  if((await db.shops()).some(shop=>counts.has(shop)))throw Error('目标店铺已存在，请使用空白笔记库或新的店名')
  return db.import(payload,fallback,true)
 }}
}

function migrationPanel(parent,db,onDone){
 parent.createEl('p',{text:'请选择已备份的 DSH records.json 副本。仅迁移聊天消息到新店，不导入批注、质检或配置。原文件保持不变。'})
 const bar=parent.createDiv({cls:'cw-bar'})
 const file=bar.createEl('input',{attr:{type:'file',accept:'.json','aria-label':'历史记录副本'}})
 const fallback=bar.createEl('input',{placeholder:'未归属记录的默认店铺'})
 const preview=parent.createDiv()
 let version=0
 file.onchange=fallback.oninput=()=>{version++;preview.empty()}
 button(bar,'预览迁移',async()=>{
  const token=++version
  preview.empty()
  const source=file.files[0]
  if(!source?.size||source.size>16*1024*1024)return preview.setText('请选择 16 MiB 以内的非空 UTF-8 JSON 文件')
  const text=new TextDecoder('utf-8',{fatal:true}).decode(await source.arrayBuffer())
  if(token!==version)return
  let plan
  try{plan=previewHistory(text,fallback.value)}catch(e){return preview.setText(e.message)}
  const existing=await db.shops()
  if(token!==version)return
  preview.createEl('p',{text:'以下为去重前的消息数'})
  for(const [name,count] of plan.counts)preview.createDiv({text:name+' · '+count+' 条'})
  if(existing.some(name=>plan.counts.has(name)))return preview.createEl('p',{text:'包含已有店铺，整批停止。请使用空白笔记库。'})
  button(preview,'确认迁移到新店',async()=>{
   if(version!==token)return
   version++
   preview.empty()
   const n=await plan.commit(db)
   new Notice('迁移完成，新增 '+n+' 条消息')
   await onDone(plan.counts.keys().next().value)
  })
 })
}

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
 for(const r of job.records){
  const day=dayOf(r)
  if(!days.has(day))days.set(day,{messages:0,alerts:0,confirmed:0,pending:0})
  days.get(day).messages++
 }
 job.findings.forEach((f,i)=>{
  const row=days.get(dayOf(job.records[f.recordIndex]))
  const decision=job.reviews[job.reviewIds[i]].decision
  row.alerts++
  if(decision==='confirmed')row.confirmed++
  else if(decision!=='dismissed')row.pending++
 })
 return ['# '+reportTitle(from,to),'',safe(shop)+' · '+(from||'最早')+' 至 '+(to||'最新'),
  '',job.records.length+' 条消息 · '+job.checkedSessions+' 个会话 · '+job.findings.length+' 项提示',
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
  root.createEl('p',{text:'文件中的店铺优先。聊天仅存本机，知识库与手动生成的报告会写入笔记库，可能同步。'})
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
  button(bar,'迁移历史记录',()=>migrationPanel(tool(),this.db,shop=>this.draw(shop)))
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
       renderReport()
      }catch{choice.value=state.decision||'pending';new Notice('复核未保存')}
      finally{choice.disabled=false}
     }
    })
   }
   button(nav,'客户时间线 · '+clients.size,chats)
   button(nav,'质检与绩效 · '+job.findings.length,review).addClass('cw-review')
   chats()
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


const workerCode="const defaults={\n  \"first\": 3,\n  \"next\": 5,\n  \"unanswered\": 30,\n  \"repeat\": 2,\n  \"promise\": 24,\n  \"start\": \"00:00\",\n  \"end\": \"00:00\",\n  \"names\": [],\n  \"weights\": [\n    25,\n    20,\n    25,\n    15,\n    15\n  ],\n  \"penalties\": [\n    5,\n    5,\n    5,\n    5,\n    5\n  ]\n}\n\nconst dimensions = new Map([\n  ['回复超时或未回复',0],['服务态度',1],['反复追问未解决',2],['售后服务',2],\n  ['服务规范',3],['交易风险',3],['敏感词命中',3],['关键信息解释不清',3],\n  ['承诺待跟进',4],['承诺未兑现',4],\n])\n\nfunction scoreStaff(job, reviews, deductions = []) {\n  const staff = new Map(job.staff.map(row => [JSON.stringify([row.shop,row.name]),{...row,confirmed:0,deductions:[0,0,0,0,0]}]))\n  const seen = new Set()\n  const deducted = new Set()\n  job.findings.forEach((finding,index)=>{\n    const id = job.reviewIds[index]\n    if (seen.has(id) || finding.scorable === false) return\n    seen.add(id)\n    const review = reviews[id]\n    const row = staff.get(JSON.stringify([finding.shop,finding.agent]))\n    if (!row || review?.category === '优秀服务' || review?.decision !== 'confirmed' || finding.category === '优秀服务') return\n    row.confirmed++\n    const dim = dimensions.get(review.category)\n    if (dim === undefined || !row.name) return\n    const event = JSON.stringify([row.shop,row.name,dim,finding.messageKeys?.[0] ?? id])\n    if (deducted.has(event)) return\n    deducted.add(event)\n    deductions[index] = Math.min(row.weights[dim]-row.deductions[dim],row.penalties[dim])\n    row.deductions[dim] += deductions[index]\n  })\n  return Array.from(staff.values(),row=>({...row,score:row.name ? 100-row.deductions.reduce((a,b)=>a+b,0) : null}))\n}\n\n// Intersect each local shift with the waiting interval, including yesterday's overnight shift.\nfunction workingSeconds(from, to, rules) {\n  if (from == null || to == null || to < from) return null\n  if (rules.start === rules.end) return (to - from) / 1000\n  const [startHour,startMinute] = rules.start.split(':').map(Number)\n  const [endHour,endMinute] = rules.end.split(':').map(Number)\n  const overnight = rules.start > rules.end\n  const shift = new Date(from)\n  if (overnight) shift.setDate(shift.getDate()-1)\n  shift.setHours(startHour,startMinute,0,0)\n  let elapsed = 0\n  while (shift.getTime() < to) {\n    const end = new Date(shift)\n    if (overnight) end.setDate(end.getDate()+1)\n    end.setHours(endHour,endMinute,0,0)\n    elapsed += Math.max(0, Math.min(to,end.getTime()) - Math.max(from,shift.getTime()))\n    shift.setDate(shift.getDate()+1)\n  }\n  return elapsed / 1000\n}\n\nconst ACTIONABLE = /[？?]|请问|能否|怎么|什么时候|多久|还没|未收到|未处理|怎么办|能不能/u\nconst REPEATED = /什么时候|多久|还没|未收到|未处理|怎么还|再次问|催一下/u\nfunction subject(text) {\n  return text.match(/退款|退货|换货|补发|发货|联系|回复|反馈|解决|处理/u)?.[0] ?? ''\n}\n\nfunction directSpeech(text) {\n  if (!/[“「\"。，；！？,;!?\\n]|禁止|请勿|不要|不能|不允许|不会|无需|切勿|谨防|拒绝|不建议|并非|没有说|不再|请别/u.test(text)) return text\n  return text.replace(/“[^”]*”|「[^」]*」|\"[^\"]*\"/gu,'')\n    .split(/[，。；！？,;!?\\n]/u)\n    .filter(part => !/禁止|请勿|不要|不能|不允许|不会|无需|切勿|谨防|拒绝|不建议|并非|没有说|不再|请别/u.test(part))\n    .join(' ')\n}\n\nconst PROMISE = /(?:稍后|等一下|稍等|今天|明天|尽快|一个工作日内).{0,12}(?:回复|处理|反馈|联系|解决|补发|发货|退款|退货|换货)/u\nconst RESOLVED = /(?:已经|已|现已)(?:处理完成|处理好|回复|反馈|解决|发货|退款|补发|取消|修改)/u\n\nfunction role(record, staffNames) {\n  const sender = String(record.sender ?? '').trim()\n  if (!sender || record.type === '消息卡片' || /助手|系统|机器人|自动回复|智能客服|chatbot/iu.test(sender) || /系统|机器人|自动回复/u.test(record.type)) return ''\n  if (record.account && sender === record.account) return 'customer'\n  if (staffNames.has(sender)) return 'staff'\n  if (/^(?:客户|消费者|买家)(?:[\\s:：\\p{L}\\d_-]|$)/u.test(sender)) return 'customer'\n  if (/^(?:客服|售后|商家)(?:[\\s:：\\p{L}\\d_-]|$)/u.test(sender)) return 'staff'\n  // Exported buyer account identifies the customer but does not identify unnamed agents.\n  return 'unknown'\n}\n\nfunction messageTime(value) {\n  const text = String(value ?? '').trim()\n  const time = Date.parse(text)\n  if (Number.isFinite(time)) return time\n  const legacy = /^\\d{4}-\\d{1,2}-\\d{1,2}(?:\\s|$)/.test(text) ? Date.parse(text.replace(/-/g, '/')) : NaN\n  return Number.isFinite(legacy) ? legacy : null\n}\n\nfunction wordMatcher(words) {\n  const patterns = words.map((word) => word.toLowerCase().split('*').filter(Boolean)).filter((parts) => parts.length)\n  if (!patterns.length) return () => false\n  return (text) => {\n    const lower = text.toLowerCase()\n    return patterns.some((parts) => {\n      let offset = 0\n      for (const part of parts) {\n        const start = lower.indexOf(part, offset)\n        if (start === -1) return false\n        offset = start + part.length\n      }\n      return true\n    })\n  }\n}\n\nfunction buildSessions(records, gapMinutes, staffNames, configs) {\n  const groups = new Map()\n  const sessions = []\n  for (const record of records) {\n    const key = JSON.stringify([String(record.shop ?? '').trim(), record.consumerId])\n    if (!groups.has(key)) groups.set(key, [])\n    groups.get(key).push({ record, time: messageTime(record.time), role: role(record, configs.get(String(record.shop ?? \"\").trim()) ?? staffNames) })\n  }\n\n  for (const messages of groups.values()) {\n    messages.sort((a, b) => (a.time ?? -Infinity) - (b.time ?? -Infinity))\n    let current\n    let previous\n    for (const message of messages) {\n      if (!current || message.time === null || previous === null || message.time - previous > gapMinutes * 60000) {\n        current = []\n        sessions.push(current)\n      }\n      current.push(message)\n      previous = message.time\n    }\n  }\n  return sessions\n}\n\nfunction qualityCoverage(records, selected, { gapMinutes, signature, staffNames = [], configs }) {\n  return buildSessions(records, gapMinutes, new Set(staffNames), configs).flatMap((full) => {\n    const messages = full.filter(({ record }) => selected.has(record))\n    if (!messages.length) return []\n    const key = full[0].record.signature\n    return [{ key, shop: String(full[0].record.shop ?? '').trim(), messages }]\n  })\n}\n\n/** Apply deterministic rules to the local record snapshot and retain stable session anchors. */\nfunction scanOfflineQuality(records, selected, { gapMinutes, words, signature, staffNames = [], rulesByShop = {} }) {\n  const matchesWord = wordMatcher(words)\n  const findings = []\n  const locations = new Map()\n  const configs = new Map(Object.entries(rulesByShop).map(([shop,r])=>[JSON.parse(shop),new Set([...staffNames,...r.names])]))\n  const sessions = qualityCoverage(records, selected, { gapMinutes, signature, staffNames, configs })\n  const performance = new Map()\n  const lastTime = new Map()\n  for (const session of sessions) {\n    const end = session.messages.at(-1).time\n    if (end != null) lastTime.set(session.shop,Math.max(lastTime.get(session.shop) ?? -Infinity,end))\n  }\n  // Keep promises distinct by shop, buyer, operation and explicit order.\n  const promises = new Map()\n  for (const {shop,messages} of sessions) {\n    for (const {record,time,role:sender} of messages) {\n      const text = String(record.content ?? '')\n      if (!/稍|等|今天|明天|尽快|工作日|已|不用|取消|无需|不需要/u.test(text)) continue\n      const orders = [...text.matchAll(/(?:订单号|单号)[：:\\s]*([A-Za-z0-9_-]+)/gu)].map(m=>m[1])\n      for (const clause of text.split(/[，。；,;\\n]/u)) {\n        const direct = directSpeech(clause)\n        const cancel = sender==='customer' && /不用|取消|无需|不需要/u.test(clause)\n        const complete = sender==='staff' && RESOLVED.test(direct)\n        const promise = sender==='staff' && PROMISE.test(direct)\n        if (!cancel && !complete && !promise) continue\n        const topic = subject(cancel ? clause : (complete ? direct.match(RESOLVED)[0] : direct.match(PROMISE)[0]))\n        if (!topic) continue\n        const key = JSON.stringify([shop,record.consumerId,topic])\n        const order = orders.length === 1 ? orders[0] : ''\n        if (!promises.has(key)) promises.set(key,new Map())\n        const active = promises.get(key)\n        if (complete || cancel) {\n          if (time == null || orders.length > 1) {\n            for (const item of active.values()) item.ambiguous = true\n            continue\n          }\n          if (active.get(order)?.time != null) active.delete(order)\n          if (!order) for (const item of active.values()) item.ambiguous = true\n          else if (active.has('')) active.get('').ambiguous = true\n        } else {\n          active.set(order,{record,time,topic,ambiguous:time==null || orders.length>1})\n        }\n      }\n    }\n  }\n  const outstanding = new Map()\n  for (const active of promises.values()) {\n    for (const item of active.values()) {\n      if (!outstanding.has(item.record)) outstanding.set(item.record,[])\n      outstanding.get(item.record).push(item)\n    }\n  }\n  let carried\n  let checkedSessions = 0\n  for (const { key: sessionKey, shop, messages } of sessions) {\n    checkedSessions++\n    const first = messages[0].record\n    const label = `${first.shop?.trim() || '未归属店铺'} · 会话 ${checkedSessions} · ${first.time || '无时间'}`\n    const rules = rulesByShop[JSON.stringify(shop)] ?? defaults\n    const names = new Set(messages.filter(m=>m.role==='staff').map(m=>m.record.sender.trim()))\n    function stats(name) {\n      const id = JSON.stringify([shop,name])\n      if (!performance.has(id)) performance.set(id,{shop,name,sessions:0,replies:0,seconds:0,checks:0,late:0,weights:rules.weights,penalties:rules.penalties})\n      return performance.get(id)\n    }\n    if (messages.some(m => m.role==='unknown')) names.add(null)\n    for (const name of names) stats(name).sessions++\n    const triggered = new Set()\n    function flag(category, reason, owner, evidence, related, eligible=true, topic='') {\n      const messageKeys = [evidence, related].filter(Boolean).map(record =>\n        record.signature)\n      const identity = JSON.stringify([category,owner,category==='承诺待跟进' ? [messageKeys[0],topic] : null])\n      if (triggered.has(identity)) return\n      triggered.add(identity)\n      const scorable = Boolean(owner && eligible && dimensions.has(category))\n      const description = [label,owner || '未归属客服',category,evidence.time || '无时间',reason]\n      if (!scorable) description.push('仅供核对，不扣分')\n      if (!locations.has(evidence)) locations.set(evidence,[])\n      const finding = { category, issue: description.join(' · '), shop, sessionKey, agent:owner, messageKeys, scorable, topic }\n      locations.get(evidence).push(finding)\n      findings.push(finding)\n    }\n\n    let pending = carried\n    carried = undefined\n    let responded = pending?.followUp ?? false\n    let uncertain\n    function checkReply(reply) {\n      if (reply?.role === 'unknown' || pending.time == null || reply?.time == null) {\n        uncertain = pending.record\n      } else {\n        const seconds = workingSeconds(pending.time,reply.time,rules)\n        if (seconds === 0 && workingSeconds(pending.time,reply.time+1,rules) === 0) {\n          pending = undefined\n          return\n        }\n        const owner = reply.record.sender.trim()\n        const row = stats(owner)\n        row.checks++\n        if (!responded) { row.replies++; row.seconds+=seconds }\n        if (seconds >= (responded ? rules.next : rules.first)*60) {\n          row.late++\n          flag('回复超时或未回复', '观察到客服回复间隔 '+Math.floor(seconds/60)+' 分钟，需要核对值班时段。',owner,reply.record,pending.record)\n        }\n        responded=true\n      }\n      pending = undefined\n    }\n    const sensitiveOwners = new Map()\n    const questions = new Map()\n    const unresolved = []\n    for (const { record, time, role: sender } of messages) {\n      const text = String(record.content ?? '')\n      const direct = directSpeech(text)\n      if (sender === 'customer') {\n        if (REPEATED.test(direct)) {\n          const topic = subject(direct)\n          const prior = questions.get(topic)\n          questions.set(topic,{count:(prior?.count ?? 0)+1,first:prior?.first ?? record,last:record})\n        }\n        if (!pending && ACTIONABLE.test(text)) pending = { time,record,followUp:responded }\n      }\n      if (sender === 'staff') {\n        if (pending) checkReply({ role: sender, time, record })\n        if (RESOLVED.test(direct)) { questions.delete(subject(direct)) }\n        if (outstanding.has(record)) unresolved.push(...outstanding.get(record))\n        if (/别烦|爱买不买|自己看去|管不了|关我什么事/.test(direct)) flag('服务态度','出现疑似不耐烦或推诿表达，请核对语境。',record.sender.trim(),record)\n        if (/私下转账|私下交易|加我微信|扫码付款/.test(direct)) flag('交易风险','发现站外联系或付款表达，请核对交易渠道。',record.sender.trim(),record)\n        if (/^(嗯|哦|行|知道了)[。！!]*$/.test(direct)) flag('服务规范','发现简短应答，请检查是否充分说明处理方式。',record.sender.trim(),record)\n      }\n      if (sender === 'unknown' && pending) checkReply({ role: sender, time, record })\n      if (sender==='customer') {\n        if (/退款|退货|换货|补发|售后/.test(text) && /被拒|投诉|拖延|迟迟|没收到|未到账|不给|一直没|失败/.test(text)) flag('售后服务','售后异常线索，需核对处理结果。',null,record)\n        if (/投诉|差评|举报|太生气/.test(direct)) flag('客户情绪','客户提及投诉或负面评价，请核对原因。',null,record)\n        if (/服务很好|非常满意|给你好评/.test(direct)) flag('优秀服务','客户明确表达认可，供复核。',null,record)\n      }\n      if (sender==='staff' && /主动联系|已经帮您跟进/.test(direct)) flag('优秀服务','发现主动跟进表达。',record.sender.trim(),record)\n      if (sender && matchesWord(text)) {\n        const owner = sender==='staff' && matchesWord(direct) ? record.sender.trim() : null\n        if (!sensitiveOwners.has(owner)) sensitiveOwners.set(owner,record)\n      }\n    }\n    const next = sessions[checkedSessions]\n    if (pending?.time != null && next?.shop === shop && next.messages[0].record.consumerId === first.consumerId) {\n      carried = pending\n      pending = undefined\n    }\n    if (pending && pending.time != null) flag('回复超时或未回复',\n      (workingSeconds(pending.time,lastTime.get(shop),rules)>=rules.unanswered*60?'长时间未回复。':'')+'选中范围内未找到后续客服回复，可能缺少后续记录。',null,pending.record)\n    else if (uncertain || pending) flag('回复超时或未回复', '后续消息的发送方或时间无法确认，需人工核对回复情况。',null,uncertain ?? pending.record)\n    for (const item of questions.values()) {\n      if (item.count >= rules.repeat) flag('反复追问未解决','发现 '+item.count+' 条同主题追问，需核对是否解决。',null,item.last,item.first)\n    }\n    for (const item of unresolved) {\n      const elapsed = lastTime.get(shop)-item.time\n      const status = item.ambiguous || !(elapsed>0) ? '证据不足' :\n        elapsed >= rules.promise*3600000 ? '超过跟进时限，需核验' : '未到期'\n      flag('承诺待跟进',item.topic+'承诺：'+status+'。选中范围未匹配明确完成记录。',\n        item.ambiguous ? null : item.record.sender.trim(),item.record,null,status.startsWith(\"超过\"),item.topic)\n    }\n    for (const [owner,record] of sensitiveOwners) flag('敏感词命中', '会话正文命中本机敏感词表。',owner,record)\n  }\n  records.forEach((record,index) => {\n    const linked = locations.get(record)\n    if (linked) for (const finding of linked) finding.recordIndex = index\n  })\n  const staff = Array.from(performance.values(),row=>({...row,\n    average:row.replies ? Math.round(row.seconds/row.replies) : null,\n    rate:row.checks ? Math.round(row.late*1000/row.checks)/10 : null}))\n  return { findings, checkedSessions, staff, coverage: sessions.map(({ key, shop }) => ({ key, shop })) }\n}\n\nfunction runQuality({records,names,words}){\n const job=scanOfflineQuality(records,new Set(records),{gapMinutes:30,words,staffNames:names})\n return {findings:job.findings,staff:job.staff,checkedSessions:job.checkedSessions,background:true}\n}\nif(typeof self!=='undefined'){\n self.onmessage=e=>self.postMessage(runQuality(e.data))\n}else{\n const {parentPort}=require('worker_threads')\n parentPort.once('message',input=>parentPort.postMessage(runQuality(input)))\n}\r\n"
