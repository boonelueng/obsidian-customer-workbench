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


