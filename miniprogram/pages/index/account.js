'use strict'

const {personal,shortcuts}=require('../../lib/personal')
const {toast,ask}=require('./feedback')
const {cleanupDocuments,temporary}=require('./tools')
const diets=['','家常菜','减脂餐']
function storage() {
  let dataSize='暂不可用',photos=0,cached=0
  try {
    const info=wx.getStorageInfoSync()
    dataSize=info.currentSize+' KB'
    const fs=wx.getFileSystemManager()
    const dir=wx.env.USER_DATA_PATH
    for (const path of fs.readdirSync(dir)) {
      if (temporary(path)) cached+=fs.statSync(dir+'/'+path).size
      if (/^recipe-[a-z0-9_]+\.jpg$/.test(path)) photos+=fs.statSync(dir+'/'+path).size
    }
  } catch (_) { /* 旧版本无文件统计时，仍可查看存储索引 */ }
  return {dataSize,photoSize:Math.ceil(photos/1024)+' KB',tempSize:Math.ceil(cached/1024)+' KB',cached}
}
const initial={dietLabels:['全部菜品','日常饮食','减脂餐'],quickNames:shortcuts.map(s=>s.label)}
const quickView=keys=>keys.map(key=>({...shortcuts.find(s=>s.route===key),index:shortcuts.findIndex(s=>s.route===key)}))
const methods={
  chooseDiet(e) { this.paint({diet:diets[Number(e.detail.value)],recommend:0}) },
  openDates(e) { this.data.loveDays?this.rootPage('calendar'):this.go(e) },
  openAccount(route) {
    if (route==='storage') return this.changePage(route,storage())
    const me=this.data.me
    this.photo=(this.store.state.personal||{}).photo||''
    this.changePage(route,{form:{...me,quick:quickView(me.quick),dietIndex:diets.indexOf(me.diet)}})
  },
  quickChange(e) {
    const list=this.data.form.quick.slice()
    const index=Number(e.currentTarget.dataset.i)
    const key=Number(e.detail.value)
    const prev=list.findIndex(s=>s.index===key)
    if (prev>=0) list[prev]=list[index]
    list[index]={...shortcuts[key],index:key}
    this.setData({'form.quick':list,dirty:true})
  },
  saveAccount() {
    const f=this.data.form
    const updated=this.data.route==='profile'?{name:f.name,alias:f.alias,partner:f.partner,photo:this.photo}:
      {diet:diets[f.dietIndex],time:f.time,quick:f.quick.map(s=>s.route)}
    if (!this.write(d=>{d.personal=personal({...d.personal,...updated})},false)) return
    this.photo=''
    this.pop()
    toast('已保存在本机')
  },
  async clearTemp() {
    if (!this.data.cached) return toast('没有需要清理的临时文件')
    if (!await ask('清理工具临时文件？','只清理工具生成的临时文件。个人照片、食谱、记录和备份都会保留。','清理')) return
    cleanupDocuments()
    const state=storage()
    this.setData(state)
    toast(state.cached?'部分文件仍在使用':'已清理')
  }
}
module.exports={initial,methods}
