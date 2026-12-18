const { put, remove, hash } = require('./store')

const orderId = (day,id) => 'order_' + day + '_' + id
function order(d, day, ids) {
  for (const id of ids) {
    const row = d.records.find(x => x.id===id && !x.deleted && x.kind==='recipe')
    if (!row) throw Error('这道菜已被删除，请重新选择')
    const key = orderId(day,id)
    if (!d.records.some(x => x.id===key && !x.deleted)) {
      put(d,'order',{day,recipeId:id,title:row.data.title,owner:d.uid},key)
    }
  }
}
const signature = a => a.name.replace(/\s+/g,'').toLowerCase() + '|' + a.unit.trim().toLowerCase()
const add = (a,b) => Math.round((a+b)*1000)/1000
// 菜单产生的需求按天、食材与单位使用固定 ID。手填项单独保留，显示时合并。
function generate(d,day) {
  const items = new Map()
  const active = d.records.filter(x => !x.deleted)
  for (const row of active.filter(x=>x.kind==='order' && x.data.day===day)) {
    const recipe = active.find(x=>x.id===row.data.recipeId && x.kind==='recipe')
    if (!recipe) continue
    for (const a of recipe.data.ingredients) {
      const id = 'buy_'+day+'_'+hash(signature(a))
      const prev = items.get(id)
      const old = active.find(x=>x.id===id)
      items.set(id,{name:a.name,qty:add(prev ? prev.qty : 0,a.qty),unit:a.unit,
        day,generated:true,done:!!(old && old.data.done)})
    }
  }
  if (!items.size) throw Error('请先点一道有食材的菜')
  for (const old of active.filter(x=>x.kind==='buy' && x.data.generated && x.data.day===day)) {
    if (!items.has(old.id)) remove(d,old.id)
  }
  items.forEach((data,id) => {
    const current = active.find(x=>x.id===id)
    if (current && data.qty > current.data.qty) data.done = false
    if (!current || current.data.qty !== data.qty) put(d,'buy',data,id)
  })
}
function grouped(rows) {
  const groups = new Map()
  for (const row of rows) {
    const a = row.data
    // 之前买完的数量不计入后来补添的同名待买项。
    const key = signature(a) + (a.done ? '|done' : '|todo')
    const g = groups.get(key) || {id:row.id,ids:[],name:a.name,unit:a.unit,qty:0,done:true}
    g.ids.push(row.id)
    g.qty = add(g.qty,a.qty)
    g.done = g.done && a.done
    groups.set(key,g)
  }
  return Array.from(groups.values()).sort((a,b)=>Number(a.done)-Number(b.done))
}
function updateGroup(d,ids,done) {
  for (const id of ids) {
    const row = d.records.find(x=>x.kind==='buy' && x.id===id && !x.deleted)
    if (!row) continue
    if (done===null) remove(d,id)
    else if (row.data.done!==done) put(d,'buy',{...row.data,done},id)
  }
}
module.exports={ order, generate, grouped, updateGroup, signature, add }
