'use strict'

const P = require('./pantry')
const { photoPath } = require('./files')
const { zones } = require('./foodSchema')
const { diff } = require('./dates')
const { signature, add } = require('./kitchen')

const folded = s=>(s||'').trim().toLowerCase()
const who = {me:'我做的',partner:'对方做的',both:'一起做的'}
function summary(rows) {
  const current=rows.filter(a=>a.left || a.shortage)
  const warning=current.filter(a=>a.shortage).length
  const overdue=current.filter(a=>a.overdue && a.left).length
  const soon=current.filter(a=>a.soon && a.left).length
  return {stockCount:current.length,warning,overdue,soon,
    stockSummary:warning?warning+' 批待核对':overdue?overdue+' 批已过期':
      soon?soon+' 批快到期':current.length?current.length+' 批在库':'添加食材'}
}

function logLine(r,uid,recipes) {
  const a=r.data
  const dish=recipes.find(x=>x.id===a.recipeId)
  return {id:r.id,title:a.title,photo:photoPath(a.photo)||(dish && dish.photo)||'/assets/i/pot.svg',
    who:who[P.relativeChef(a,uid)],date:a.date,meal:a.meal,note:a.note,taste:a.taste,
    recipeId:dish?dish.id:'',ordered:!!(dish && dish.ordered),
    usage:a.used.map(t=>t.name+' '+t.qty+t.unit).join('、')}
}

function foodView(state,ui,today,recipes,menu) {
  const {route,focus,form}=ui
  if (!['home','kitchen','fridge','suggest','detail','logs','cook'].includes(route)) return {}
  const records=state.records
  const stocks=P.inventory(records,today,route==='cook'?focus:'')
  if (route==='home') {
    const eligible=recipes.filter(r=>!ui.diet || r.type===ui.diet)
    const ready=P.suggest(eligible,stocks)
    const used=new Set(ready.map(r=>r.id))
    const indexed=new Map(eligible.map(r=>[r.id,r]))
    const ranked=ready.map(a=>indexed.get(a.id)).concat(eligible.filter(r=>!used.has(r.id)))
    const start=(ui.recommend||0) % (ranked.length||1)
    return {...summary(stocks),ideaCount:ranked.length,matched:ready.length,
      ideas:ranked.slice(start).concat(ranked.slice(0,start)).slice(0,3)}
  }
  if (route==='fridge') {
    const zone=zones[ui.zoneIndex-1]
    const rows=stocks.filter(s=>(!zone || s.zone===zone) && folded(s.name).includes(folded(ui.fridgeSearch)))
    const filters=['在库','临期','过期','用完'].map(key=>{
      const items=rows.filter(a=>key==='在库'?a.left>0 || a.shortage>0:a.status===key)
      return {key,count:items.length,items}
    })
    const current=filters.find(f=>f.key===ui.fridgeTab)||filters[0]
    return {...summary(stocks),hasStock:stocks.length>0,available:stocks.some(s=>s.usable),
      pendingFood:P.pendingIntake(records).length,stockRows:current.items,
      stockFilters:filters.map(({key,count})=>({key,count}))}
  }
  if (route==='suggest') return {suggestions:P.suggest(recipes,stocks)}
  const logs=records.filter(r=>!r.deleted && r.kind==='cook')
    .sort((a,b)=>b.data.date.localeCompare(a.data.date) || b.updated-a.updated)
  if (route==='kitchen') {
    const days=logs.length?diff(today,logs[0].data.date):0
    const logSummary=logs.length?(days===0?'今天':days===1?'昨天':days+' 天前')+' · '+logs[0].data.title:'记下这一餐'
    return {...summary(stocks),logSummary}
  }
  if (route==='logs') {
    const q=folded(ui.logSearch)
    const filtered=logs.filter(r=>folded(r.data.title+' '+r.data.note+' '+r.data.taste).includes(q))
    const thisMonth=logs.filter(r=>r.data.date.startsWith(today.slice(0,7)))
    return {logCount:logs.length,monthDishes:thisMonth.length,monthDays:new Set(thisMonth.map(r=>r.data.date)).size,
      logRows:filtered.slice(0,ui.logLimit||20).map(r=>logLine(r,state.uid,recipes)),logMatches:filtered.length,
      todayPicks:menu.filter(m=>m.dish).map(m=>({id:m.dish.id,title:m.dish.title}))}
  }
  if (route==='detail') {
    const r=recipes.find(r=>r.id===focus)
    if (!r) return {lastCook:null,stockCheck:null}
    const history=logs.filter(t=>t.data.recipeId===r.id)
    const match=P.assess(r.ingredients,stocks)
    return {cookTimes:history.length,lastCook:history.length?logLine(history[0],state.uid,recipes):null,
      stockCheck:stocks.some(s=>s.usable) && match.total?
        {ready:match.ready,missing:match.needs.join('、'),priority:match.soon.join('、')}:null}
  }
  const recipeOptions=[{id:'',title:'自己填菜名'},...recipes.map(r=>({id:r.id,title:r.title}))]
  const choice=recipeOptions.findIndex(r=>r.id===form.recipeId)
  if (choice<0 && form.recipeId) recipeOptions.push({id:form.recipeId,title:form.title+'（原食谱已移除）'})
  const pickOptions=stocks.filter(s=>P.usableFor(s,form.date) && !form.picks.some(p=>p.stockId===s.id))
    .map(s=>({id:s.id,name:s.name,unit:s.unit,qty:s.left,
      label:s.name+' · '+s.left+s.unit+' · '+s.zone+(s.expires?' · '+s.expires:'')}))
  return {recipeOptions,recipeIndex:choice<0?recipeOptions.length-1:choice,
    pickOptions:[{id:'',label:'选择冰箱里的食材'},...pickOptions]}
}

function availableQuantities(records,today) {
  const quantities=new Map()
  for (const s of P.inventory(records,today)) {
    if (s.usable) quantities.set(signature(s),add(quantities.get(signature(s))||0,s.left))
  }
  return quantities
}
function intakeDraft(records,today) {
  const quantities=availableQuantities(records,today)
  const planned=new Set(records.filter(r=>r.kind==='buy' && r.data.generated).map(r=>r.id))
  return P.pendingIntake(records).map(line=>{
    const count=quantities.get(signature(line))
    if (!planned.has(line.source) || !line.qty || !count) return line
    const gap=add(line.credited,-count)
    // 已买数量由用户确认。补买时只提供小于本次默认值的差额，避免用过去的消费量推高数量。
    return {...line,available:count,fillGap:gap>0 && gap<Number(line.qty)?String(gap):''}
  })
}
function shoppingView(records,buys,today) {
  const quantities=availableQuantities(records,today)
  const planned=new Set(records.filter(r=>r.kind==='buy' && r.data.generated).map(r=>r.id))
  const rows=buys.map(g=>{
    const count=quantities.get(signature(g))
    if (g.done || !count) return g
    let stockHint='冰箱有 '+count+g.unit
    // 手动添加的东西可能是额外需要的，不把它算作菜单缺口。
    if (g.qty && g.ids.every(id=>planned.has(id))) {
      const gap=add(g.qty,-count)
      stockHint+=gap>0?'，还差 '+gap+g.unit:'，够用'
    }
    return {...g,stockHint}
  })
  return {buys:rows,doneCount:buys.filter(a=>a.done).length,pendingFood:P.pendingIntake(records).length}
}
module.exports={foodView,shoppingView,intakeDraft}
