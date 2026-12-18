const R = require('../../lib/recipes')
const D = require('../../lib/dates')
const F = require('../../lib/files')
const { amount } = require('../../lib/journal')
const { put,remove } = require('../../lib/store')
const {toast,ask} = require('./feedback')
function required(text,what) {
  const value=String(text||'').trim()
  if (!value) throw Error('请填写'+what)
  return value
}

function recipeData(f,photo) {
  const title=required(f.title,'菜名')
  if (f.minutes && (!/^\d{1,3}$/.test(f.minutes) || +f.minutes<1)) throw Error('用时请填写 1 至 999 分钟')
  const items = R.ingredients(f.ingredients)
  if (items.length>60) throw Error('单份食谱最多支持 60 种食材')
  return {title,type:f.type,meal:f.meal,minutes:+f.minutes||0,ingredients:items,steps:f.steps.trim(),photo}
}
function giftData(f) {
  const cents=amount(String(f.amount).trim())
  const item=f.item.trim()
  if (!item && !cents) throw Error('请填写礼金金额或礼物名称')
  return {person:required(f.person,'姓名'),reason:required(f.reason,'事由'),direction:f.direction,
    relation:f.relation.trim(),date:f.date,item,cents,note:f.note.trim(),eventId:f.eventId||''}
}
function eventData(f,old) {
  const title=required(f.title,f.kind==='anniv'?'纪念日名称':'日程名称')
  if (!D.valid(f.date) || !D.occurrence(f)) throw Error('请选择有效日期')
  const event={title,date:f.date,calendar:f.calendar,repeat:f.repeat}
  if (f.kind==='anniv') return {...event,love:f.love}
  return {...event,person:f.person.trim(),note:f.note.trim(),
    doneUntil:old && old.date===f.date && old.repeat===f.repeat ? old.doneUntil||'' : ''}
}
module.exports = {
  openForm(route,id,kind) {
    const row=this.store.state.records.find(x=>x.id===id && !x.deleted)
    if (id && !row) return toast('已被删除')
    const a=row?row.data:null
    const {selected,event}=this.data
    let form
    let title
    if (route==='recipe') {
      this.photo=a?a.photo:''
      form=a ? {...a,ingredients:a.ingredients.map(R.describe).join('\n'),photo:F.photoPath(this.photo),minutes:String(a.minutes||'')} :
        {title:'',type:this.data.diet||this.data.me.diet||'家常菜',meal:'午晚餐',ingredients:'',steps:'',minutes:'',photo:''}
      title=a?'编辑食谱':'写食谱'
    } else if (route==='gift') {
      const linked=kind==='linked' && event
      form = a ? {...a,amount:a.cents?String(a.cents/100):''} : {
        person:linked?event.person:'',relation:'',direction:'out',reason:linked?event.title:'',
        date:linked?event.next:D.today(),item:'',note:'',amount:'',eventId:linked?event.id:''}
      title=a?'编辑往来':'记一笔'
    } else {
      const type=row?row.kind:['love','anniv'].includes(kind)?'anniv':'event'
      const date = a?a.date:kind==='love'?D.today():selected||D.today()
      form = {title:kind==='love'?'在一起的日子':'',date,person:'',note:'',repeat:type==='anniv'?'year':'none',calendar:'solar',love:kind==='love',
        ...a,kind:type,lunar:D.lunar(date)}
      title = a?'编辑日子':'添加日子'
    }
    this.changePage(route,{title,form,focus:id||'',editingVersion:row?row.updated:0})
  },
  field(e) {
    const {k,v}=e.currentTarget.dataset
    const value=v===undefined ? e.detail.value : v
    const changes={['form.'+k]:value,dirty:true}
    if (k==='kind') {
      changes['form.repeat']=value==='anniv'?'year':'none'
      if (value==='event') changes['form.love']=false
    }
    if (k==='date') changes['form.lunar']=D.lunar(value)
    if (k==='calendar' && value==='lunar') changes['form.repeat']='year'
    this.setData(changes)
  },
  async chooseImage() {
    if (this.data.busy) return
    this.setData({busy:true})
    try {
      const value=await F.pickPhoto()
      if (value) {
        this.photo=value
        this.setData({'form.photo':F.photoPath(value),dirty:true})
      }
    } catch (e) { toast(e.message) }
    finally { this.setData({busy:false}) }
  },
  clearImage() { this.photo=''; this.setData({'form.photo':'',dirty:true}) },
  async save() {
    if (this.saving) return
    this.saving=true
    const {route,form,focus,editingVersion}=this.data
    try {
      const getOld=()=>this.store.state.records.find(r=>r.id===focus)
      const old=getOld()
      const kind=route==='date'?form.kind:route
      const data=route==='recipe'?recipeData(form,this.photo):route==='gift'?giftData(form):eventData(form,old && old.data)
      if (focus && (!old || old.updated!==editingVersion)) throw Error('这条记录已更新，请重新打开')
      if (route==='date' && old && JSON.stringify(old.data)===JSON.stringify(data)) {
        this.pop()
        return
      }
      if (route==='date' && old && !await this.beforeChange(focus)) return
      if (old && old.updated!==getOld().updated) throw Error('记录已改变，请重新打开')
      const id=this.write(d=>{
        const key=put(d,kind,data,focus||undefined)
        if (route==='date' && !focus) d.prefs[key]={lead:0,time:this.data.me.time}
        return key
      })
      if (!id) return
      if (route==='date' && !focus) this.changePage('day',{focus:id},true)
      else if (route==='recipe' && !focus) this.changePage('detail',{focus:id},true)
      else this.pop()
      toast(route==='date'?'日期已记录':'已保存')
    } catch (e) { toast(e.message) }
    finally { this.saving=false }
  },
  async discard(e) {
    const id=e.currentTarget.dataset.id || this.data.focus
    const row=this.store.state.records.find(r=>r.id===id)
    if (!row || row.deleted) return
    const data=row.data
    const linked=['anniv','recipe','stock','cook'].includes(row.kind) && this.data.paired
    if (['stock','cook'].includes(row.kind) && row.updated!==this.data.editingVersion) return toast('记录有变化，请重新打开')
    const effect=row.kind==='cook' && data.used.length?'扣减的食材会退回对应批次。':
      row.kind==='stock'?'已有做饭记录仍会保留。':''
    const desc=(linked?'双方列表都会移除。':'')+effect+'可从回收站恢复。'
    if (!await ask('移到回收站？',(data.title||data.person||data.name)+'\n'+desc,'移除')) return
    if (['anniv','event'].includes(row.kind) && !await this.beforeChange(id)) return
    if (!this.write(d=>{
      if (!d.records.some(r=>r.id===id && r.updated===row.updated)) throw Error('记录已改变，请重新打开')
      remove(d,id)
    })) return
    this.pop()
    toast('已移至回收站')
  },
  revive(e) {
    if (this.write(d=>remove(d,e.currentTarget.dataset.id,true))) toast('已恢复')
  },
  giftFilter(e) {
    const {k}=e.currentTarget.dataset
    const i=Number(e.detail.value)
    this.paint({[k]:i?this.data[k+'s'][i]:''})
  },
  mask() {this.write(d=>{d.masked=!d.masked},false)},
  history() { this.changePage('gifts',{person:this.data.event.person,year:'',reason:''}) },
  changeMonth(e) {
    const delta=e.currentTarget.dataset.delta
    const d = new Date(this.data.month+'-01T00:00:00Z')
    d.setUTCMonth(d.getUTCMonth()+Number(delta))
    const month=delta===0?D.today().slice(0,7):d.toISOString().slice(0,7)
    this.paint({month,selected:''})
  },
  selectDate(e) {
    const date=e.currentTarget.dataset.date
    if (date && date.startsWith(this.data.month)) this.paint({selected:this.data.selected===date?'':date})
  },
  async complete() {
    const {event}=this.data
    if (!event || !await this.beforeChange(event.id)) return
    if (this.write(d=>{
      const row=d.records.find(r=>r.id===event.id)
      put(d,'event',{...row.data,doneUntil:event.completed?'':event.next},row.id)
    })) {
      toast(event.completed?'已重新打开':event.repeat==='none'?'已完成':'已完成这一次')
    }
  }
}
