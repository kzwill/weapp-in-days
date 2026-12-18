'use strict'
const { test }=require('node:test')
const assert=require('node:assert/strict')
const { createStore, put, remove, backup, readBackup, restore, initial } = require('../miniprogram/lib/store')
const { ingredients, choose, matches }=require('../miniprogram/lib/recipes')
const { order, generate, grouped, updateGroup }=require('../miniprogram/lib/kitchen')
const { amount, giftRows, giftSummary, project }=require('../miniprogram/lib/journal')
const today='2026-12-18'
function local(){
  const entries=new Map()
  return {entries,getStorageSync:key=>entries.get(key),setStorageSync:(key,v)=>entries.set(key,v),removeStorageSync:k=>entries.delete(k)}
}
test('微信身份变化时暂停写入，切回原账号可读取原有私人数据',()=>{
  const api=local(),s=createStore(api)
  s.identity({uid:'a',room:'',partner:''})
  const id=s.change(d=>put(d,'event',{title:'本机私人事项',date:today,calendar:'solar',repeat:'none'}))
  assert.throws(()=>s.identity({uid:'b',room:'other',partner:'c'}),/切回原账号/)
  assert.equal(s.locked,true)
  assert.throws(()=>s.change(d=>remove(d,id)),/切回原账号/)
  s.identity({uid:'a',room:'',partner:''})
  assert.equal(s.locked,false)
  assert.equal(createStore(api).state.records.find(r=>r.id===id).data.title,'本机私人事项')
})
test('上个周期的回执不算作本次微信提醒',()=>{
  const d=initial()
  const id=put(d,'event',{title:'周五买菜',date:today,calendar:'solar',repeat:'week'})
  const details=day=>project(d,{route:'day',focus:id},day).event
  d.notices=[{id,state:'sent',at:details(today).at}]
  assert.equal(details(today).notice,'微信已发送')
  const next=details('2026-12-19')
  assert.equal(next.notice,'仅记录')
  assert.equal(next.previousNotice,'上次 · 微信已发送')
})
test('随机选餐按餐次、分类过滤，换菜去重，候选为空和不足一桌可用',()=>{
  const recipes=initial().records
  const breakfasts=recipes.filter(r=>matches(r.data,'减脂餐','早餐'))
  assert.deepEqual(breakfasts.map(r=>r.data.title),['莓果燕麦酸奶碗','全麦鸡蛋三明治'])
  const first=choose(breakfasts,1,[],()=>0)
  assert.notDeepEqual(first,choose(breakfasts,1,first,()=>0))
  assert.equal(choose(breakfasts,3).length,2)
  assert.equal(new Set(choose(recipes,3)).size,3)
  assert.deepEqual(choose([],1),[])
})
test('同单位合并，不同单位独立，重复生成不会漏掉手填或增加份量',()=>{
  const d=initial()
  const id=put(d,'recipe',{...d.records[0].data,ingredients:ingredients('番茄 3个\n番茄 100克\n酱油 0.5勺')})
  order(d,today,['recipe_seed0',id,id])
  generate(d,today)
  put(d,'buy',{name:'番茄',qty:1,unit:'个',day:today,done:false,generated:false})
  generate(d,today)
  const get=()=>project(d,{route:'shopping'},today).buys
  const tomato=get().find(a=>a.unit==='个' && a.name==='番茄')
  assert.equal(tomato.qty,6)
  assert.equal(get().find(a=>a.unit==='克'&&a.name==='番茄').qty,100)
  updateGroup(d,tomato.ids,true)
  generate(d,today)
  assert.equal(get().find(a=>a.id===tomato.id).done,true)
  put(d,'buy',{name:'番茄',qty:2,unit:'个',day:today,done:false,generated:false})
  assert.equal(get().find(a=>!a.done&&a.name==='番茄'&&a.unit==='个').qty,2)
  remove(d,id)
  generate(d,today)
  assert.ok(!get().find(a=>a.unit==='克'&&a.name==='番茄'))
  assert.throws(()=>ingredients('鸡蛋 0个'))
})
test('加菜后食材总量增加要重新确认，未增加的食材保留已买状态',()=>{
  const d=initial()
  order(d,today,['recipe_seed0'])
  generate(d,today)
  updateGroup(d,d.records.filter(r=>r.kind==='buy').map(r=>r.id),true)
  order(d,today,['recipe_seed8'])
  generate(d,today)
  const rows=project(d,{route:'shopping'},today).buys
  const tomato=rows.find(r=>r.name==='番茄')
  assert.equal(tomato.qty,4)
  assert.equal(tomato.done,false)
  assert.equal(rows.find(r=>r.name==='鸡蛋').done,true)
})
test('首页优先展示今天与未来的事项，日历标记和点击结果遵循筛选和周期',()=>{
  const d=initial()
  const base={title:'事项',calendar:'solar',repeat:'none'}
  for(const date of ['2026-12-10','2026-12-14','2026-12-16',today]) put(d,'event',{...base,date})
  put(d,'anniv',{...base,title:'纪念日',date:'2026-12-21',repeat:'year'})
  const home=()=>project(d,{route:'home',recommend:0},today)
  assert.deepEqual(home().todos.map(a=>a.next),[today])
  assert.deepEqual(home().upcoming.map(a=>a.next),['2026-12-21'])
  put(d,'event',{...base,title:'跑步',date:'2026-12-11',repeat:'week',doneUntil:'2026-12-11'})
  const cal=scope=>project(d,{route:'calendar',scope,month:'2026-12',selected:'2026-12-25'},today)
  assert.equal(cal('anniv').grid.find(cell=>cell.date===today).mark,'')
  assert.equal(cal('event').grid.find(cell=>cell.date==='2026-12-21').mark,'')
  assert.deepEqual(cal('event').agenda.map(a=>a.title),['跑步'])
})
test('礼金精确到分，按年份、事由和关系查明细，语义独立于私人日程',()=>{
  assert.equal(amount('1.01'),101)
  for(const n of ['-1.11','0','1.112','1E3','1000000000']) assert.throws(()=>amount(n))
  const rows=[
    {date:today,person:'同名',relation:'同事',reason:'婚礼',cents:amount('0.1'),direction:'out'},
    {date:today,person:'同名',relation:'同学',reason:'婚礼',cents:amount('0.2'),direction:'out'},
    {date:'2025-03-03',person:'同名',relation:'同学',reason:'乔迁',cents:amount('1234.56'),direction:'in'}]
  assert.deepEqual(giftSummary(giftRows(rows,'同名','',''),false),['1,234.56','0.30'])
  assert.deepEqual(giftSummary(giftRows(rows,'同学','2026','婚礼'),false),['0','0.20'])
  assert.deepEqual(giftSummary(rows,true),['••••','••••'])
})
test('本人提醒时间、按次完成和微信回执分开，重复日程保留日期锚点',()=>{
  const d=initial()
  const id=put(d,'event',{title:'订蛋糕',date:'2026-12-11',calendar:'solar',repeat:'week'})
  const details=()=>project(d,{route:'day',focus:id},today).event
  assert.equal(details().next,today)
  assert.equal(details().notice,'仅记录')
  d.prefs[id]={time:'10:30',lead:3}
  assert.equal(details().remindText,'2026-12-15 10:30')
  d.notices=[{id,state:'scheduled',at:details().at}]
  assert.ok(details().active)
  d.records.at(-1).data.doneUntil=today
  assert.equal(details().next,'2026-12-25')
  d.notices=[{id,state:'failed',at:details().at}]
  assert.equal(details().notice,'微信发送失败')
})
test('写入分块和切换索引失败时，重开仍使用上次提交，损坏后可从备份恢复',()=>{
  const api=local()
  const store=createStore(api)
  store.change(d=>order(d,today,['recipe_seed0']))
  const original=backup(store.state)
  const write=api.setStorageSync
  for(const failure of [2,3]){
    let i=0
    api.setStorageSync=(key,value)=>{if(++i===failure)throw Error('full');write(key,value)}
    assert.throws(()=>store.change(d=>{d.test='文'.repeat(180000)}),/空间不足/)
    assert.deepEqual(createStore(api).state,store.state)
    assert.equal(api.entries.size,2)
  }
  api.setStorageSync=write
  const head=api.entries.get('rizili.v1')
  api.entries.delete(head.prefix+'0')
  assert.throws(()=>createStore(api),/不完整/)
  const next=createStore(api,true)
  next.change(d=>restore(d,readBackup(original,d)))
  assert.deepEqual(createStore(api).state,store.state)
})
test('原生存储不把照片写入键值缓存，导出后新手机仍能还原',()=>{
  const api=local(), files=new Map()
  api.env={USER_DATA_PATH:'wxfile://usr'}
  api.getFileSystemManager=()=>({
    accessSync:k=>{if(!files.has(k))throw Error('ENOENT')},
    writeFileSync:(k,data)=>files.set(k,data),readFileSync:k=>files.get(k)
  })
  const photo='data:image/jpeg;base64,/9j/2Q=='
  const s=createStore(api)
  s.change(d=>put(d,'recipe',{...d.records[0].data,photo}))
  assert.doesNotMatch([...api.entries.values()].join(''),/base64/)
  const saved=createStore(api)
  assert.equal(saved.state.records.at(-1).data.photo,photo)
  const recovered=readBackup(backup(saved.state),initial())
  assert.equal(recovered.records.at(-1).data.photo,photo)
})
test('删除标记阻止旧备份误恢复，绑定前点菜的归属正确，私人记录不能排入同步',()=>{
  const s=createStore(local())
  s.change(d=>order(d,today,['recipe_seed0']))
  s.identity({uid:'tom',partner:'cat',room:'first'})
  assert.equal(s.state.records.at(-1).data.owner,'tom')
  const old=backup(s.state)
  assert.throws(()=>readBackup(old,{uid:'cat',room:'first'}),/另一个账号/)
  assert.throws(()=>readBackup(old,{uid:'tom',room:'next'}),/共享空间/)
  s.change(d=>remove(d,'recipe_seed0'))
  s.change(d=>restore(d,readBackup(old,d)))
  assert.ok(s.state.records[0].deleted)
  assert.ok(s.state.records.at(-1).deleted)
  const id=s.change(d=>put(d,'gift',{person:'亲友'}))
  assert.equal(s.state.pending[id],undefined)
})
