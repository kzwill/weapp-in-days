'use strict'

const D = require('./dates')
const { put, hash } = require('./store')
const { signature, add } = require('./kitchen')
const { validStock, validCook } = require('./foodSchema')

function qty(input, allowZero = false) {
  const s=String(input).trim()
  if (!/^\d{1,10}(\.\d{1,3})?$/.test(s) || +s>1e9 || (!allowZero && +s===0))
    throw Error('请检查数量，最多保留三位小数')
  return +s
}
function current(d,id,kind,version) {
  const row=d.records.find(r=>r.id===id && r.kind===kind && !r.deleted)
  if (!row || (version!==undefined && version!==row.updated)) throw Error('这条记录已变化，请重新打开')
  return row
}

// 每次做菜仅写入一条 cook，库存按有效记录计算。编辑时先还原本条占用。
// 重放、删除或从回收站恢复时都不再单独增减库存。
function inventory(records,today,except='') {
  const used=new Map()
  const referenced=new Set()
  for (const r of records) {
    if (r.kind!=='cook') continue
    for (const u of r.data.used) {
      referenced.add(u.stockId)
      if (!r.deleted && r.id!==except) used.set(u.stockId,add(used.get(u.stockId)||0,u.qty))
    }
  }
  return records.filter(r=>r.kind==='stock' && !r.deleted).map(r=>{
    const a=r.data
    const taken=used.get(r.id)||0
    const raw=add(a.qty,-taken)
    const left=Math.max(0,raw)
    const days=a.expires ? D.diff(a.expires,today) : null
    const overdue=days!==null && days<0
    const soon=days!==null && days>=0 && days<=3
    const status=raw<0?'核对':!left?'用完':overdue?'过期':soon?'临期':'在库'
    const expiryText=raw<0?'用量超出 '+(-raw)+a.unit:!left?'已用完':days===null?'未设到期日':
      overdue?'已过期 '+(-days)+' 天':days===0?'今天到期':days===1?'明天到期':soon?days+' 天后到期':a.expires+' 到期'
    return {...a,id:r.id,updated:r.updated,taken,left,locked:referenced.has(r.id)||!!a.source,
      shortage:Math.max(0,-raw),status,expiryText,soon,overdue,usable:left>0 && !overdue}
  }).sort((a,b)=>Number(!!b.shortage)-Number(!!a.shortage) || Number(!a.left)-Number(!b.left) ||
    (a.expires||'9999-12-31').localeCompare(b.expires||'9999-12-31') ||
    a.date.localeCompare(b.date) || a.id.localeCompare(b.id))
}

function saveStock(d,form,id,version,today) {
  const old=id ? current(d,id,'stock',version).data : null
  const before=old && inventory(d.records,today).find(s=>s.id===id)
  const name=form.name.trim(), unit=form.unit.trim()
  if (!name) throw Error('请填写食材名称')
  if (before && before.locked && (old.name!==name || old.unit!==unit))
    throw Error('这批食材已关联其他记录，名称和单位不能改')
  if (before && form.taken!==before.taken) throw Error('用量已变，请重新打开核对')
  const left=qty(form.qty,!!old)
  const data={name,qty:add(left,before?before.taken:0),unit,zone:form.zone,
    expires:form.expires,date:old?old.date:today,source:old?old.source:'',credited:old?old.credited:0}
  if (!validStock(data)) throw Error('请检查名称、数量、单位和日期')
  return put(d,'stock',data,id||undefined)
}
function consumeStock(d,form,id,version,today) {
  const old=current(d,id,'stock',version).data
  const batch=inventory(d.records,today).find(s=>s.id===id)
  const count=qty(form.qty)
  if (batch.taken!==form.taken || count>batch.left) throw Error('超出剩余量，请重新核对')
  return put(d,'stock',{...old,qty:add(old.qty,-count)},id)
}

// 按已买明细处理，绝不用合并行的首个 ID 代表整组。用尽、移除后仍记得入库进度。
function pendingIntake(records) {
  const received=new Map()
  for (const {kind,data:a} of records) {
    if (kind==='stock' && a.source)
      received.set(a.source,Math.max(a.credited,received.get(a.source)||0))
  }
  const lines=[]
  for (const r of records) {
    if (r.kind!=='buy' || r.deleted || !r.data.done) continue
    const {name,qty:total,unit,day}=r.data
    const booked=received.get(r.id)
    if (booked!==undefined && total<=booked) continue
    const amount=add(total,-(booked||0))
    // 同一来源、同一入库进度在两个离线客户端上也得到相同的批次编号。
    lines.push({id:'stock_in_'+hash(JSON.stringify([r.id,booked||0])),source:r.id,version:r.updated,
      name,unit,unitFixed:!!unit,day,credited:total,booked:booked||0,qty:amount?String(amount):'',checked:!!amount,expires:''})
  }
  return lines
}
function receive(d,form,today) {
  const pending=new Map(pendingIntake(d.records).map(a=>[a.id,a]))
  const picked=form.lines.filter(x=>x.checked)
  if (!picked.length) throw Error('请至少选择一项已买食材')
  const batches=picked.map(line=>{
    const src=pending.get(line.id)
    if (!src || src.source!==line.source || src.version!==line.version ||
        d.records.some(r=>r.id===line.id)) throw Error('清单或库存已变化，请重新打开')
    pending.delete(line.id)
    const data={name:src.name,unit:src.unit||line.unit.trim(),qty:qty(line.qty),
      zone:form.zone,expires:line.expires,date:today,source:src.source,credited:src.credited}
    if (!validStock(data)) throw Error('请检查食材、单位和到期日')
    return {data,id:line.id}
  })
  for (const {data,id} of batches) put(d,'stock',data,id)
  return batches.length
}

function assess(ingredients,stocks) {
  const demand=new Map()
  for (const a of ingredients) {
    const k=signature(a)
    const prev=demand.get(k)
    demand.set(k,{...a,qty:add(prev?prev.qty:0,a.qty)})
  }
  const needs=[], used=[], soon=[], matches=[]
  for (const [key,a] of demand) {
    if (!a.qty) {
      needs.push(a.name+'用量待确认')
      continue
    }
    let more=a.qty
    for (const s of stocks) {
      if (!s.usable || signature(s)!==key) continue
      const n=Math.min(more,s.left)
      if (!n) break
      used.push({stockId:s.id,name:s.name,qty:n,unit:s.unit})
      if (s.soon && !soon.includes(s.name)) soon.push(s.name)
      if (!matches.includes(s.name)) matches.push(s.name)
      more=add(more,-n)
      if (!more) break
    }
    if (more) needs.push(a.name+' '+more+a.unit)
  }
  return {needs,used,soon,matches,ready:demand.size>0 && !needs.length,total:demand.size}
}

function suggest(recipes,stocks) {
  return recipes.map(r=>{
    const {needs,soon,matches,ready,total}=assess(r.ingredients,stocks)
    return {id:r.id,title:r.title,photo:r.photo,minutes:r.minutes,ready,
      missing:needs.join('、'),priority:soon.join('、'),matches:matches.join('、'),
      score:total?(total-needs.length)/total:0,gap:needs.length}
  }).filter(r=>r.matches).sort((a,b)=>Number(!!b.priority)-Number(!!a.priority) ||
    Number(b.ready)-Number(a.ready) || b.score-a.score || a.gap-b.gap)
}

function relativeChef(a,uid) {
  return !a.owner || !uid || a.owner===uid || a.chef==='both' ? a.chef : a.chef==='me'?'partner':'me'
}
function mealNow(now=Date.now()) {
  const hour=new Date(now+8*3600000).getUTCHours()
  return hour<5 || hour>=22?'加餐':hour<11?'早餐':hour<16?'午餐':'晚餐'
}
function usableFor(stock,date) {
  return stock.usable && stock.date<=date
}
function saveCook(d,form,photo,id,version,today) {
  const old=id?current(d,id,'cook',version).data:null
  const title=form.title.trim()
  if (!title) throw Error('请填写做了什么菜')
  if (!D.valid(form.date) || form.date>today) throw Error('做饭日期不能晚于今天')
  const recipe=form.recipeId && d.records.find(r=>r.kind==='recipe' && !r.deleted && r.id===form.recipeId)
  if (!old && form.recipeId && !recipe) throw Error('食谱已删除，请重新选菜')
  const batches=inventory(d.records,today,id)
  const used=[]
  for (const pick of form.deduct?form.picks:[]) {
    const n=qty(pick.qty,true)
    if (!n) continue
    const s=batches.find(a=>a.id===pick.stockId)
    const prior=old && old.used.find(a=>a.stockId===pick.stockId)
    // 修改心得时，保留历史批次，即使它后来到期、移除或已另有消费。
    const retained=prior && n<=prior.qty && form.date===old.date
    if (!retained && (!s || !usableFor(s,form.date) || n>s.left ||
      pick.name!==s.name || pick.unit!==s.unit)) throw Error(pick.name+'库存不足或日期不符，请调整用量')
    const source=retained?prior:s
    used.push({stockId:pick.stockId,name:source.name,unit:source.unit,qty:n})
  }
  const data={title,recipeId:form.recipeId,date:form.date,meal:form.meal,chef:form.chef,
    owner:d.uid||'',taste:form.taste,note:form.note.trim(),photo,used}
  if (!validCook(data)) throw Error('请检查菜名、照片和食材用量')
  return put(d,'cook',data,id||undefined)
}

module.exports={inventory,saveStock,consumeStock,pendingIntake,receive,assess,suggest,
  relativeChef,mealNow,usableFor,saveCook}
