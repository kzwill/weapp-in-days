const config = require('../../config')
const {createStore,put,remove} = require('../../lib/store')
const {createLink} = require('../../lib/link')
const {cleanupExports} = require('../../lib/files')
const {reminderState,noticeId} = require('../../lib/connection')
const {project} = require('../../lib/journal')
const D = require('../../lib/dates')
const {order,generate,updateGroup} = require('../../lib/kitchen')
const R = require('../../lib/recipes')
const forms = require('./forms')
const services = require('./services')
const food = require('./food')
const account = require('./account')
const tools = require('./tools')
const {zones,meals:cookMeals,tastes}=require('../../lib/foodSchema')
const {toast,ask} = require('./feedback')

const tabs = [
  ['home','今天','home'],['kitchen','厨房','cook'],['calendar','生活','calendar'],
  ['tools','工具','toolboxnav'],['us','我的','person']
].map(([id,label,icon])=>({id,label,icon}))
const titles = {home:'日子里',kitchen:'两人厨房',menu:'今日菜单',shopping:'购物清单',detail:'食谱详情',
  recipe:'写食谱',draw:'随机选餐',gifts:'人情礼簿',gift:'记一笔',calendar:'生活',schedule:'我的日子',tools:'工具',tool:'图片处理',profile:'个人信息',settings:'偏好设置',storage:'存储空间',about:'关于日子里',date:'添加日子',
  day:'日子详情',us:'我的',space:'两人空间',backup:'备份与恢复',trash:'回收站',
  fridge:'冰箱管理',suggest:'冰箱能做什么',stock:'添加食材',consume:'用掉食材',intake:'已买入库',
  logs:'做饭记录',cook:'记做饭'}
const fields = {diet:'',meal:'',search:'',filter:'',drawIds:[],drawMeal:'',drawType:'',drawCount:1,person:'',year:'',reason:'',
  scope:'',selected:'',month:D.today().slice(0,7),focus:'',form:{},dirty:false,...food.initialView}
function layout() {
  const w = wx.getWindowInfo ? wx.getWindowInfo() : wx.getSystemInfoSync()
  const cap = wx.getMenuButtonBoundingClientRect && wx.getMenuButtonBoundingClientRect()
  const status = w.statusBarHeight || 24
  const bar = cap && cap.top >= status && cap.height ? cap.height + (cap.top-status)*2 : 44
  const right = cap && cap.left>0 ? w.windowWidth-cap.left+6 : 106
  const bottom = w.safeArea ? Math.max(0,w.screenHeight-w.safeArea.bottom) : 0
  return {status,bar:Math.max(42,bar),right,bottom,compact:w.windowWidth<370,
    snug:w.windowHeight-status-bar-bottom < 680 && w.windowWidth >= 349 }
}

Page({
  data: {
    ...fields,tabs,route:'home',root:true,title:titles.home,layout:layout(),
    shortcuts:[],...account.initial,...tools.initial,
    filters:['','家常菜','减脂餐','收藏'], types:R.types, meals:R.meals,
    zones,zoneFilters:['全部分区',...zones],cookMeals,tastes,units:['个','克','千克','斤','袋','盒','份','毫升'],
    cooks:[{id:'me',label:'我做的'},{id:'partner',label:'对方做的'},{id:'both',label:'一起做的'}],
    drawTypes:['','家常菜','减脂餐'], drawMeals:['','早餐','午餐','晚餐','夜宵'],
    scopes:['','anniv','event'],scopeLabels:['全部类型','纪念日','私人日程'],week:['一','二','三','四','五','六','日'],
    repeats:['none','day','week','month','year'],repeatLabels:['不重复','每天','每周','每月','每年'],
    leads:[0,1,3,7],leadLabels:['当天','提前 1 天','提前 3 天','提前 7 天'],
    recommend:0,cloud:false,preview:false,busy:false,syncText:'仅本机',syncError:'',
    templateReady:false,reminderHint:'',connected:false,locked:false,inviteCode:'',inviteUntil:'',code:'',shopInput:'', monthLabel:''
  },
  onLoad(options) {
    cleanupExports()
    this.stack = []
    this.scroll = 0
    this.app = typeof getApp==='function' ? getApp() : null
    this.entryNotice = noticeId(options)
    const connection = this.app && this.app.connection || {env:'',error:''}
    try {
      this.store = createStore(wx)
    } catch (err) {
      this.setData({fatal:'无法完整读取本机记录。已暂停写入，请勿清理微信数据。如有之前导出的备份，可以选择恢复。'})
      return
    }
    this.link = createLink({env:connection.env,store:this.store,notify:info=>{
      if (this.gone) return
      const changes = {syncText:info.text,syncError:info.error||connection.error}
      if (info.busy) this.setData(changes)
      else {
        if (this.store.state.room) Object.assign(changes,{inviteCode:'',inviteUntil:'',code:''})
        this.paint({...changes,locked:this.store.locked,connected:this.link.connected,...reminderState(this.link,config)})
      }
    }})
    tools.cleanupDocuments()
    this.paint({diet:(this.store.state.personal||{}).diet||'',cloud:this.link.enabled,preview:!!wx.__preview,syncError:connection.error,...reminderState(this.link,config)})
  },
  onResize() {
    this.setData({layout:layout()})
    if (this.data.ruler || this.data.board) this.resizeEveryday()
    else if (this.data.crop) this.reflowCrop()
    else if (this.data.desk && !this.data.busy) this.updateDesk({...this.data.desk})
  },
  onPageScroll(e) { this.scroll=e.scrollTop },
  onShow() {
    if (!this.link) return
    this.paint()
    const notice = this.entryNotice || (this.app && this.app.notice)
    this.entryNotice=''
    if (this.app) this.app.notice=''
    const firstPage=this.data.route
    this.link.sync().then(()=>{
      if (!notice || this.gone || this.store.locked || this.data.route!==firstPage) return
      if (this.data.dirty || this.data.busy || this.data.route==='tool') return toast('请先完成当前操作，再到生活日历查看提醒')
      const row=this.store.state.records.find(r=>r.id===notice && !r.deleted && ['anniv','event'].includes(r.kind))
      this.rootPage('calendar')
      if (row) this.changePage('day',{focus:notice})
      else toast('本机暂无这条记录，请在原手机或同步后查看')
    })
    clearInterval(this.timer)
    this.timer=setInterval(()=>{
      if (this.data.today!==D.today()) this.paint()
      if (this.data.inviteCode && Date.now()>=this.inviteExpiresAt) this.setData({inviteCode:'',inviteUntil:''})
      if (this.link.enabled && !this.data.busy) this.link.sync()
    },30000)
  },
  onHide() { clearInterval(this.timer); this.hideEveryday() },
  onUnload() { this.gone = true; clearInterval(this.timer); this.closeTool() },
  paint(change={}, position) {
    const ui = {...this.data,...change}
    const projected = project(this.store.state,ui,D.today())
    this.setData({...change,...projected,monthLabel:ui.month.slice(0,4)+' 年 '+Number(ui.month.slice(5))+' 月'},()=>{
      if (position!==undefined) wx.pageScrollTo({scrollTop:position,duration:0})
    })
  },
  write(fn,sync=true) {
    try {
      const result=this.store.change(fn)
      this.paint()
      if (sync && this.store.state.room) this.link.sync()
      return result===undefined ? true : result
    } catch (error) { toast(error.message || '没有保存成功，请重试'); return false }
  },
  changePage(route,options={},replace=false) {
    if (this.data.busy && !replace) return
    if (!replace) {
      const saved = {route:this.data.route,title:this.data.title,root:this.data.root}
      for (const k of Object.keys(fields)) saved[k]=this.data[k]
      this.stack.push({saved,position:this.scroll})
    }
    this.scroll=0
    this.paint({route,root:false,title:titles[route],focus:'',form:{},dirty:false,shopInput:'',...options},0)
  },
  go(e) {
    const {route,id,kind,recipe} = e.currentTarget.dataset
    if (route==='anniv') return this.openForm('date','','anniv')
    if (route==='love') return this.openForm('date',this.data.loveId,'love')
    if (route==='schedule') return this.changePage(route,{scope:kind,selected:'',title:kind==='anniv'?'纪念日':'私人日程'})
    if (['profile','settings','storage'].includes(route)) return this.openAccount(route)
    if (['stock','consume','intake','cook'].includes(route)) return this.openFood(route,id,recipe)
    if (['gift','recipe','date'].includes(route)) return this.openForm(route,id,kind)
    if (route==='draw') {
      const {route:source,diet,filter,meal,me}=this.data
      const type=source==='home'?diet:source==='kitchen'?(filter==='收藏'?'':filter):me.diet
      this.changePage('draw',{drawIds:[],drawType:type,drawMeal:source==='kitchen'?meal:'',drawCount:1})
      this.roll()
    } else {
      this.changePage(route,{focus:id||''})
    }
  },
  tab(e) {this.rootPage(e.currentTarget.dataset.route)},
  rootPage(route,opts={}) {
    if (this.data.busy) return
    if (this.data.route==='tool') this.closeTool()
    this.stack=[]
    this.scroll=0
    this.paint({...fields,diet:this.data.me.diet,filter:this.data.me.diet,recommend:0,route,root:true,title:titles[route],month:D.today().slice(0,7),inviteCode:'',code:'',...opts},0)
  },
  async back() {
    if (this.data.busy) return
    if (this.data.route==='tool' && this.stepToolBack()) return
    if (this.data.dirty && !await ask('放弃这次修改？','未保存的填写内容会丢失。','放弃')) return
    this.pop()
  },
  pop() {
    if (this.data.route==='tool') this.closeTool()
    const last = this.stack.pop()
    if (!last) return this.rootPage('home')
    this.scroll=last.position
    this.paint(last.saved,last.position)
  },
  search(e) {
    this.paint({[e.currentTarget.dataset.key]:e.detail.value})
  },
  lifeFilter(e) {
    this.paint({scope:this.data.scopes[Number(e.detail.value)]})
  },
  option(e) {
    const {key,value} = e.currentTarget.dataset
    this.paint({[key]:value})
    if (key.startsWith('draw')) this.roll()
  },
  cycle() {
    const {recommend,ideaCount:total}=this.data
    this.paint({recommend:total>3?(recommend+3) % total:0})
  },
  roll(e) {
    const {eligible,drawCount,drawIds}=this.data
    const i=e && e.currentTarget.dataset.index
    if (i!==undefined) {
      const pool=eligible.filter(x=>!drawIds.includes(x.id))
      if (!pool.length) return toast('没有更多菜了，试试放宽筛选')
      const ids=drawIds.slice()
      ids[i]=R.choose(pool,1)[0]
      this.paint({drawIds:ids})
    } else {
      const ids=R.choose(eligible,drawCount,drawIds)
      if (e && ids.length===1 && ids[0]===drawIds[0]) toast('这个条件下只有一道菜')
      this.paint({drawIds:ids})
    }
  },
  addOrder(e) {
    const id=e.currentTarget.dataset.id
    const ids=id?[id]:this.data.drawIds
    if (!ids.length) return
    if (this.write(d=>order(d,D.today(),ids))) {
      toast('已加入今日菜单')
      if (!id) this.changePage('menu',{},true)
    }
  },
  undoOrder(e) {
    if (this.write(d=>remove(d,e.currentTarget.dataset.id))) toast('已撤回点菜')
  },
  makeList() {
    if (this.write(d=>generate(d,D.today()))) {
      if (this.stack.length && this.stack[this.stack.length-1].saved.route==='shopping') this.pop()
      else this.changePage('shopping')
      toast('已按食材和单位合并')
    }
  },
  favorite(e) {
    const id = e.currentTarget.dataset.id
    this.write(d=>{
      d.favorites=d.favorites.includes(id)?d.favorites.filter(a=>a!==id):d.favorites.concat(id)
    },false)
  },
  addBuy() {
    const text=this.data.shopInput.trim()
    if (!text) return toast('填一下要买什么')
    if (this.write(d=>{
      const ingredient=R.ingredients(text)[0]
      put(d,'buy',{...ingredient,day:D.today(),generated:false,done:false})
    })) this.setData({shopInput:''})
  },
  async shopping(e) {
    const {id,mode}=e.currentTarget.dataset
    const rows=id ? this.data.buys.filter(a=>a.id===id) : this.data.buys.filter(a=>a.done)
    if (!rows.length) return
    if (mode==='delete' && !await ask(id?'移除这项？':'清空已买项？',id?rows[0].name:'将移除 '+rows.length+' 项已买食材，可在回收站找回。','移除')) return
    this.write(d=>rows.forEach(a=>updateGroup(d,a.ids,mode==='delete'?null:!a.done)))
  },
  ...forms,
  ...account.methods,
  ...tools.methods,
  ...food.methods,
  ...services
})
