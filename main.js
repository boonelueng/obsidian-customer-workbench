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
 const req=indexedDB.open('customer-workbench:'+id,1)
 req.onupgradeneeded=()=>{
  req.result.createObjectStore('reviews')
  const messages=req.result.createObjectStore('messages',{autoIncrement:true})
  messages.createIndex('signature','signature',{unique:true})
  messages.createIndex('shop','shop')
  messages.createIndex('client',['shop','consumerId'])
 }
 const db=await new Promise((resolve,reject)=>{
  req.onsuccess=()=>resolve(req.result)
  req.onerror=()=>reject(req.error)
 })
 return {
  close:()=>db.close(),
  async import(text,fallback){
   let rows
   try{
    rows=/^[\s\uFEFF]*[\[{]/.test(text)?parseJsonRows(JSON.parse(text.trim())):parseCSV(text)
   }catch{throw Error('文件格式错误')}
   const {ix}=mapColumns(rows[0])
   const {ok,bad}=normalizeRowsWithMap(rows,ix,fallback)
   if(!ok.length||bad.length||rows.some(row=>row.length!==rows[0].length||row.some(v=>v!=null&&(typeof v==='object'||typeof v==='number'&&!Number.isSafeInteger(v))))||
     ok.some(r=>!r.shop||!r.sender||!Number.isFinite(Date.parse(r.time))||!(r.content.trim()||r.file)))
     throw Error('请检查店铺、客户ID、发送方、时间和内容或附件，整批未导入')
   const unique=new Map(ok.map(r=>[createHash('sha256').update(buildRecordSig(r)).digest('hex'),r]))
   return new Promise((resolve,reject)=>{
    const tx=db.transaction('messages','readwrite')
    let added=0
    tx.oncomplete=()=>resolve(added)
    tx.onabort=()=>reject(tx.error)
    const table=tx.objectStore('messages')
    for(const [key,r] of unique){
     const check=table.index('signature').getKey(key)
     check.onsuccess=()=>{
      if(check.result===undefined){table.add({...r,signature:key});added++}
     }
    }
   })
  },
  shops(){
   return new Promise((resolve,reject)=>{
    const names=[]
    const q=db.transaction('messages').objectStore('messages').index('shop').openKeyCursor(null,'nextunique')
    q.onerror=()=>reject(q.error)
    q.onsuccess=()=>{
     if(!q.result)return resolve(names)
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
  async inspect(shop,names=[],words=[],from='',to=''){
   const records=(await this.rows(shop)).filter(r=>{
    const day=new Date(r.time).toLocaleDateString('sv-SE')
    return (!from||day>=from)&&(!to||day<=to)
   })
   const job=scanOfflineQuality(records,new Set(records),{gapMinutes:30,words,signature:buildRecordSig,staffNames:names})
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
    const key = createHash('sha256').update(signature(full[0].record)).digest('hex')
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
        createHash('sha256').update(signature(record)).digest('hex'))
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
function report(job,shop,from,to){
 const safe=s=>s.replace(/[^\p{L}\p{N} ._-]/gu,'·')
 return ['# 客服绩效统计','',safe(shop)+' · '+(from||'最早')+' 至 '+(to||'最新'),
  '',job.records.length+' 条消息 · '+job.checkedSessions+' 个会话 · '+job.findings.length+' 项提示',
  '', '| 客服 | 会话 | 平均回复秒数 | 超时率 | 已确认 | 得分 |','|---|---:|---:|---:|---:|---:|',
  ...job.scores.map(s=>'| '+[safe(s.name||'未归属'),s.sessions,s.average??'—',s.rate==null?'—':s.rate+'%',s.confirmed,s.score??'—'].join(' | ')+' |'),
  '','仅人工确认且可计分的问题扣分。按所选期间内的消息计算，边界会话可能不完整。'].join('\n')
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
  button(bar,'客服知识库',async()=>{
   const vault=this.app.vault,path='客服知识库.md'
   const note=vault.getAbstractFileByPath(path)||await vault.create(path,'# 客服知识库\n\n## 常见问题\n\n## 标准回复\n\n## 售后流程\n')
   await this.app.workspace.getLeaf('tab').openFile(note)
  })
  root.createEl('p',{text:'文件中的店铺优先。聊天仅存本机，知识库与手动生成的报告会写入笔记库，可能同步。'})
  const shops=await this.db.shops()
  if(!shops.length)return root.createEl('p',{text:'请导入 UTF-8 CSV 或 JSON。需要客户ID、发送方、时间、内容或附件，以及店铺或上方默认店名。'})
  const controls=root.createDiv({cls:'cw-bar'})
  const select=controls.createEl('select',{attr:{'aria-label':'店铺'}})
  shops.forEach(s=>select.createEl('option',{text:s,value:s}))
  if(shops.includes(current))select.value=current
  const date=label=>controls.createEl('label',{text:label}).createEl('input',{type:'date'})
  const from=date('从'),to=date('至')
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
    const summary=panel.createEl('pre',{text:stats()})
    button(panel,'生成 Markdown 报告（含店名和客服名）',async()=>{
     await this.app.vault.create('客服统计-'+Date.now()+'.md',stats())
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
       summary.textContent=stats()
      }catch{choice.value=state.decision||'pending';new Notice('复核未保存')}
      finally{choice.disabled=false}
     }
    })
   }
   button(nav,'客户时间线 · '+clients.size,chats)
   button(nav,'质检与绩效 · '+job.findings.length,review)
   chats()
  }
  const refresh=()=>load().catch(()=>body.setText('本机读取或质检失败'))
  button(controls,'应用筛选',refresh)
  select.onchange=()=>{names.value=words.value='';return refresh()}
  await refresh()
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

