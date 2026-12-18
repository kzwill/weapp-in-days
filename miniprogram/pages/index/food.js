'use strict'

const D=require('../../lib/dates')
const F=require('../../lib/files')
const P=require('../../lib/pantry')
const {intakeDraft}=require('../../lib/foodViews')
const { toast,ask }=require('./feedback')

function shownPick(p,stocks) {
  const batch=stocks.find(s=>s.id===p.stockId)
  const prompt=batch && !batch.overdue
    ?batch.zone+' · 可用 '+batch.left+batch.unit+(batch.expires?' · '+batch.expires.slice(5)+' 到期':'')
    :'保留原用量 · '+(batch?'现已到期':'原批次已移除')
  return {...p,qty:String(p.qty),prompt}
}
function planned(d,recipe,date,today) {
  const stocks=P.inventory(d.records,today).filter(s=>P.usableFor(s,date))
  const match=P.assess(recipe?recipe.ingredients:[],stocks)
  return match.used.slice(0,60).map(a=>shownPick(a,stocks))
}
function cookForm(d,old,recipeId,today) {
  if (old) {
    const a=old.data
    const batches=P.inventory(d.records,today,old.id)
    return {title:a.title,recipeId:a.recipeId,date:a.date,meal:a.meal,
      chef:P.relativeChef(a,d.uid),taste:a.taste,note:a.note,photo:F.photoPath(a.photo),
      deduct:!!a.used.length,picks:a.used.map(p=>shownPick(p,batches))}
  }
  const recipe=d.records.find(r=>r.id===recipeId && !r.deleted && r.kind==='recipe')
  if (recipeId && !recipe) throw Error('这道菜已移除')
  const picks=planned(d,recipe && recipe.data,today,today)
  return {title:recipe?recipe.data.title:'',recipeId:recipeId||'',date:today,meal:P.mealNow(),
    chef:'me',taste:'',note:'',photo:'',deduct:!!picks.length,picks}
}
const initialView={fridgeTab:'在库',fridgeSearch:'',zoneIndex:0,logSearch:'',logLimit:20}

const methods={
  openFood(route,id,recipeId) {
    if (this.data.busy) return
    const d=this.store.state
    const today=D.today()
    const row=id && d.records.find(r=>r.id===id && !r.deleted && r.kind===(route==='cook'?'cook':'stock'))
    if (id && !row) return toast('记录已移除，请返回查看')
    const opts={focus:id||'',editingVersion:row?row.updated:0}
    this.foodScope={uid:d.uid,room:d.room}
    if (route==='intake') {
      const lines=intakeDraft(d.records,today)
      if (!lines.length) return toast('已买食材都已入库')
      opts.form={zone:'冷藏',lines}
    } else if (route==='stock' || route==='consume') {
      const s=row && P.inventory(d.records,today).find(a=>a.id===id)
      if (route==='consume' && (!s || !s.left)) return toast('这批食材已用完')
      if (s) opts.title=route==='stock'?'编辑食材':s.overdue?'处理过期食材':'用掉食材'
      opts.form=s?{name:s.name,qty:String(s.left),left:s.left,taken:s.taken,unit:s.unit,
        zone:s.zone,expires:s.expires,locked:s.locked,shortage:s.shortage,overdue:s.overdue}:
        {name:'',qty:'',unit:'',zone:'冷藏',expires:'',locked:false}
    } else {
      this.photo=row?row.data.photo:''
      if (row) opts.title='编辑做饭记录'
      try { opts.form=cookForm(d,row,recipeId,today) }
      catch(e) { return toast(e.message) }
    }
    this.changePage(route,opts)
  },
  setZoneFilter(e) { this.paint({zoneIndex:Number(e.detail.value)}) },
  moreLogs() { this.paint({logLimit:this.data.logLimit+20}) },
  expiryShortcut(e) {
    const n=Number(e.currentTarget.dataset.days)
    this.setData({'form.expires':n<0?'':D.shift(D.today(),n),dirty:true})
  },
  amountShortcut(e) {
    const n=Number(e.currentTarget.dataset.ratio)
    this.setData({'form.qty':String(Math.round(this.data.form.left*n*1000)/1000),dirty:true})
  },
  lineField(e) {
    const {index,k}=e.currentTarget.dataset
    const list=this.data.route==='intake'?'lines':'picks'
    const row=this.data.form[list][index]
    if (!row) return
    const value=k==='checked'?!row.checked:k==='clear'?'':k==='fillGap'?row.fillGap:e.detail.value
    const key='form.'+list+'['+index+'].'
    const field=k==='clear'?'expires':k==='fillGap'?'qty':k
    const changes={[key+field]:value,dirty:true}
    if (list==='lines' && field==='qty' && value) changes[key+'checked']=true
    this.setData(changes)
  },
  async selectCookRecipe(e) {
    const choice=this.data.recipeOptions[Number(e.detail.value)]
    const f=this.data.form
    if (!choice || choice.id===f.recipeId) return
    if (f.picks.length && !await ask('重新匹配食材？','更换菜品会重置下面的用量，其他填写内容会保留。','更换')) return
    const d=this.store.state
    const recipe=d.records.find(r=>r.id===choice.id && !r.deleted && r.kind==='recipe')
    if (choice.id && !recipe) return toast('这道菜已移除')
    const picks=planned(d,recipe && recipe.data,f.date,D.today())
    this.paint({dirty:true,form:{...f,title:recipe?choice.title:'',recipeId:choice.id,picks,deduct:!!picks.length}})
  },
  async cookDate(e) {
    const f=this.data.form,date=e.detail.value
    if (date===f.date) return
    if (this.data.focus && f.deduct && f.picks.length &&
        !await ask('更改下厨日期？','需要重新选择这次用掉的食材。保存时，旧用量会退回冰箱。','更改')) {
      this.setData({'form.date':f.date})
      return
    }
    // 补记以前的一餐时默认不改今天的库存。
    this.paint({dirty:true,form:{...f,date,picks:[],deduct:false}})
    if (f.deduct) toast('日期已变，请重新确认用量')
  },
  appendPick(e) {
    const item=this.data.pickOptions[Number(e.detail.value)]
    if (!item || !item.id) return
    const f=this.data.form
    if (f.picks.length>=60) return toast('每条记录最多扣减 60 批')
    const batches=P.inventory(this.store.state.records,D.today(),this.data.focus)
    const entry=shownPick({stockId:item.id,qty:'',unit:item.unit,name:item.name},batches)
    this.paint({dirty:true,form:{...f,deduct:true,picks:f.picks.concat(entry)}})
  },
  dropPick(e) {
    const f=this.data.form
    const picks=f.picks.filter(p=>p.stockId!==e.currentTarget.dataset.id)
    this.paint({dirty:true,form:{...f,picks}})
  },
  restock(e) {
    const id=e.currentTarget.dataset.id
    const a=this.store.state.records.find(r=>r.id===id && r.kind==='stock' && !r.deleted)
    if (a) this.changePage('shopping',{shopInput:a.data.name+' '})
  },
  saveFood() {
    if (this.saving || this.data.busy) return
    const {form,focus,editingVersion,route}=this.data
    const scope=this.foodScope
    const d=this.store.state
    if (!scope || scope.uid!==d.uid || scope.room!==d.room) return toast('绑定状态已变化，请重新打开')
    this.saving=true
    try {
      const today=D.today()
      const result=this.write(draft=>{
        if (route==='stock') return P.saveStock(draft,form,focus,editingVersion,today)
        if (route==='consume') return P.consumeStock(draft,form,focus,editingVersion,today)
        if (route==='intake') return P.receive(draft,form,today)
        if (route==='cook') return P.saveCook(draft,form,this.photo,focus,editingVersion,today)
        throw Error('请重新打开')
      })
      if (!result) return
      const prior=this.stack[this.stack.length-1]
      const origin=prior && prior.saved.route
      if (origin==='fridge' && ((!focus && route==='stock') || route==='intake'))
        Object.assign(prior.saved,{fridgeTab:'在库',fridgeSearch:'',zoneIndex:0})
      if (origin==='logs' && !focus) Object.assign(prior.saved,{logSearch:'',logLimit:20})
      if (route==='intake' && origin!=='fridge') this.changePage('fridge',initialView,true)
      else this.pop()
      toast(route==='intake'?result+' 批食材已入库':route==='cook'?'已记录这道菜':route==='stock'&&!focus?'已放入冰箱':'库存已更新')
    } finally { this.saving=false }
  }
}
module.exports={initialView,methods}
