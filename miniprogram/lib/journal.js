const D = require('./dates')
const { personal,shortcuts } = require('./personal')
const { photoPath } = require('./files')
const { grouped } = require('./kitchen')
const { matches } = require('./recipes')
const { foodView,shoppingView } = require('./foodViews')

const repeatNames = {none:'不重复',day:'每天',week:'每周',month:'每月',year:'每年'}
const kinds = {recipe:'食谱',order:'点菜',buy:'购物清单',anniv:'纪念日',event:'私人日程',gift:'人情往来',stock:'冰箱食材',cook:'做饭记录'}
const statuses = {scheduled:'已安排微信提醒',sent:'微信已发送',expired:'提醒已过期',sending:'微信发送中',
  cancelled:'已取消微信提醒',failed:'微信发送失败',unknown:'发送结果待核对'}
const cnDate = d => (+d.slice(5,7))+'月'+(+d.slice(8))+'日'
const money = cents => (cents/100).toFixed(2).replace(/\.00$/,'').replace(/\B(?=(\d{3})+(?!\d))/g,',')
function amount(str) {
  if (!str) return 0
  if (!/^\d{1,9}(\.\d{1,2})?$/.test(str) || +str<=0) throw Error('金额须大于零，最多两位小数')
  return Math.round(+str*100)
}
function giftRows(rows, query, year, reason) {
  const people = rows.filter(a=> !query || (a.person+' '+a.relation).toLowerCase().includes(query.trim().toLowerCase()))
  return people.filter(a=>(!year || a.date.slice(0,4)===year) && (!reason || a.reason===reason))
    .sort((a,b)=>b.date.localeCompare(a.date) || b.updated-a.updated)
}
function giftSummary(rows,mask) {
  return ['in','out'].map(dir=>mask ? '••••' : money(rows.reduce((sum,r)=>r.direction===dir?sum+r.cents:sum,0)))
}
function shortRow(row) {
  const {photo,...data} = row.data
  return { ...data,id:row.id,kind:row.kind,updated:row.updated,by:row.by,
    ...(row.kind==='recipe' ? {photo:photoPath(photo)||'/assets/i/cloche.svg'} : {}) }
}
function nextDate(a,today) {
  const start = a.doneUntil && a.repeat!=='none' && a.doneUntil>=today ? D.shift(a.doneUntil,1) : today
  return D.occurrence(a,start)
}
function enrich(a,state,today) {
  const next = nextDate(a,today)
  const {time='09:00',lead=0} = state.prefs[a.id]||{}
  const at = D.at(next,time,lead)
  const delta = next ? D.diff(next,today) : Infinity
  const completed = !!a.doneUntil && a.repeat==='none'
  const last = state.notices.find(n=>n.id===a.id)
  const active = !!last && ['scheduled','sending'].includes(last.state)
  const notice = last && (active || last.at===at) ? last : null
  const previousNotice = !notice && last && statuses[last.state] ? '上次 · '+statuses[last.state] : ''
  return {...a,time,lead,next,elapsed:D.diff(today,a.date),at:Number.isFinite(at)?at:0,completed,active,
    personal:a.kind==='event',repeatName:repeatNames[a.repeat],lunar:D.lunar(a.date),previousNotice,
    when:completed?'已完成':!next?'日期超出范围':delta===0?'今天':delta===1?'明天':delta<0?'已过 '+(-delta)+' 天':'还有 '+delta+' 天',
    remindText:next?D.shift(next,-lead)+' '+time:'',
    notice:notice?statuses[notice.state]:'仅记录',noticeTime:notice?new Date(notice.at+28800000).toISOString().slice(0,16).replace('T',' '):''}
}
function monthGrid(month,dates,today) {
  const first = month+'-01'
  const start = (new Date(first+'T00:00:00Z').getUTCDay()+6)%7
  const result = []
  for (let i=-start;i<42-start;i++) {
    const date = D.shift(first,i)
    const here = date.startsWith(month)
    if (!here && i>0 && result.length%7===0) break
    const rows = here?dates.filter(a=>!a.completed && (!a.doneUntil || a.doneUntil<date) && D.occurrence(a,date)===date):[]
    result.push({date,num:here?+date.slice(-2):'',today:date===today,mark:rows.some(a=>!a.personal)?'love':rows.length?'task':''})
  }
  return result
}

function project(state, ui, today) {
  const live = state.records.filter(r=>!r.deleted).map(shortRow)
  const all = kind=>live.filter(r=>r.kind===kind)
  const picks = all('order').filter(r=>r.day===today)
  const recipes = all('recipe').sort((a,b)=>b.updated-a.updated).map(r=>({...r,
    favorite:state.favorites.includes(r.id), ordered:picks.some(p=>p.recipeId===r.id)}))
  const recipe = id=>recipes.find(r=>r.id===id)
  const person=personal(state.personal)
  const menu = picks.map(p=>({...p, dish:recipe(p.recipeId), who:p.owner===state.uid||!p.owner?(person.alias||'我')+'点的':(person.partner||'对方')+'点的'}))
  const cooked=new Map()
  if (ui.route==='home'||ui.route==='menu') {
    for (const a of all('cook')) {
      const prev=cooked.get(a.recipeId)
      if (a.date===today && (!prev || prev.updated<a.updated)) cooked.set(a.recipeId,a)
    }
    for (const row of menu) row.cooked=(cooked.get(row.recipeId)||{}).id||''
  }
  const buys = grouped(state.records.filter(r=>r.kind==='buy' && !r.deleted))
  const dates = live.filter(r=>['anniv','event'].includes(r.kind)).map(a=>enrich(a,state,today))
    .sort((a,b)=>Number(a.completed)-Number(b.completed) || a.next.localeCompare(b.next) || a.time.localeCompare(b.time))
  const events = dates.filter(r=>!r.completed)
  const love = events.filter(a=>a.love && !a.personal).sort((a,b)=>b.updated-a.updated)[0]
  const loveDays = love && love.date<=today ? D.diff(today,love.date)+1 : 0
  const common = { today,loveId:love?love.id:'',loveDate:love?love.date:'',
    me:{...person,photo:photoPath(person.photo)},shortcuts:person.quick.map(k=>shortcuts.find(s=>s.route===k)), dateLabel:cnDate(today)+'  '+D.weekday(today),loveDays,
    ...foodView(state,ui,today,recipes,menu),
    total:recipes.length,menuCount:menu.length,buyCount:buys.filter(a=>!a.done).length,
    pending:Object.keys(state.pending).length,paired:!!state.room, former:!!state.former }
  switch(ui.route) {
    case 'home': {
      const week=D.shift(today,7)
      const todos=events.filter(a=>a.next===today)
      const upcoming=events.filter(a=>a.next>today && a.next<=week)
      return {...common,todos,upcoming,menu:menu.slice(0,3)}
    }
    case 'kitchen': {
      const search = ui.search.trim().toLowerCase()
      return {...common,recipes:recipes.filter(r=>(ui.filter==='收藏'?r.favorite:matches(r,ui.filter,'')) && matches(r,'',ui.meal) &&
        (!search || [r.title,...r.ingredients.map(t=>t.name)].join(' ').toLowerCase().includes(search)))}
    }
    case 'detail': {
      const dish = recipe(ui.focus)
      return {...common,dish:dish?{...dish,lines:dish.steps.split(/\n/).filter(Boolean)}:null}
    }
    case 'menu': {
      return {...common,menu,
        ideas:recipes.filter(a=>!a.ordered).slice(0,3)}
    }
    case 'draw': return {...common,choices:ui.drawIds.map(recipe).filter(Boolean),
      eligible:recipes.filter(r=>matches(r,ui.drawType,ui.drawMeal)).map(r=>({id:r.id}))}
    case 'shopping': return {...common,...shoppingView(state.records,buys,today)}
    case 'gifts': {
      const list = all('gift')
      const years=['全部年份',...Array.from(new Set(list.map(g=>g.date.slice(0,4)))).sort().reverse()]
      const reasons=['全部事由',...Array.from(new Set(list.map(g=>g.reason)))]
      const year=years.includes(ui.year)?ui.year:''
      const reason=reasons.includes(ui.reason)?ui.reason:''
      const rows=giftRows(list,ui.person,year,reason)
      return {...common,masked:state.masked,years,reasons,year,reason,yearIndex:Math.max(0,years.indexOf(ui.year)),
        reasonIndex:Math.max(0,reasons.indexOf(ui.reason)),summary:giftSummary(rows,state.masked),
        gifts:rows.map(a=>({...a,amount:a.cents ? (state.masked?'••••':money(a.cents)) : ''}))}
    }
    case 'calendar':
    case 'schedule': {
      const selection = ui.selected
      const visible = dates.filter(a=>!ui.scope || ui.scope===a.kind)
      const agenda = visible.filter(a=>!selection || ((!a.doneUntil || a.completed || a.doneUntil<selection) &&
        D.occurrence(a,selection)===selection))
      return {...common,grid:monthGrid(ui.month,visible,today),agenda}
    }
    case 'day': {
      const event = dates.find(a=>a.id===ui.focus)
      return {...common,event:event||null}
    }
    case 'trash': return {...common,trash:state.records.filter(a=>a.deleted && a.kind!=='order')
      .sort((a,b)=>b.deleted-a.deleted).map(r=>({id:r.id,kind:kinds[r.kind],date:D.today(r.deleted),
        title:r.data.title||r.data.person||r.data.name}))}
    case 'backup': return {...common, count:live.length,archives:state.archives.length}
    default:return common
  }
}
module.exports={project,cnDate,repeatNames,kinds,amount,giftRows,giftSummary,nextDate}
