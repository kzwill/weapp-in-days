'use strict'
// Compile with the tools bundled with WeChat DevTools, then inspect the native
// template tree against the same page state used by the browser preview.
const { spawnSync } = require('node:child_process')
const vm = require('node:vm')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const app = path.join(__dirname,'../miniprogram')
const base = process.env.WECHAT_COMPILERS || [
  'D:/Program Files (x86)/Tencent/微信web开发者工具',
  'C:/Program Files (x86)/Tencent/微信web开发者工具',
  'C:/Program Files/Tencent/微信web开发者工具'
].map(p=>path.join(p,'code/package.nw/node_modules/wcc-exec')).find(p=>fs.existsSync(path.join(p,'wcc.exe')))
if (!base) throw Error('请用 WECHAT_COMPILERS 指向微信开发者工具中的 wcc-exec 目录')
function compile(tool,args) {
  const r = spawnSync(path.join(base,tool+'.exe'),args,{encoding:'utf8',cwd:app,windowsHide:true,maxBuffer:10000000})
  if (r.error) throw r.error
  if (r.status || !r.stdout) throw Error(r.stderr || tool+' 编译失败')
  console.log(tool+' OK, '+r.stdout.length+' chars')
  return r.stdout
}
const all = fs.readdirSync(path.join(app,'pages/index')).filter(n=>n.endsWith('.wxml')).map(n=>'./pages/index/'+n)
const code=compile('wcc',all)
compile('wcsc',['-js','-pc','1','./pages/index/index.wxss','./pages/index/food.wxss','./pages/index/menu.wxss','./pages/index/tools.wxss','./pages/index/everyday.wxss','./app.wxss'])
const ctx = {window:{__webview_engine_version__:0.02},console}
vm.runInNewContext(code, ctx, {timeout:3000})
const render=ctx.$gwx('./pages/index/index.wxml')
let page
global.Page=def=>{page=def}
const storage = new Map()
global.wx={
  getWindowInfo:()=>({windowWidth:400, statusBarHeight:36,screenHeight:869,safeArea:{bottom:847}}),
  getMenuButtonBoundingClientRect:()=>({top:42,left:302,height:32}),
  getStorageSync:k=>storage.get(k),setStorageSync:(k,v)=>storage.set(k,v),removeStorageSync:k=>storage.delete(k),
  pageScrollTo:()=>{},showToast:()=>{}
}
require('../miniprogram/pages/index/index')
page.setData=(x,cb)=>{Object.assign(page.data,x);if(cb)cb()}
page.onLoad()
function verify(phrase) {
  const tree=render(JSON.parse(JSON.stringify(page.data)))
  const serialized=JSON.stringify(tree)
  assert.ok(serialized.includes(phrase),page.data.route+' not rendered: '+phrase+' '+serialized.slice(0,160))
  function visit(node) {
    if (typeof node!=='object'||!node) return
    for (const [k,v] of Object.entries(node.attr||{})) {
      if (/^(bind|catch)/.test(k)) assert.equal(typeof page[v],'function',page.data.route+' missing '+k+'='+v)
      if (k==='src' && v && v.startsWith('/assets/')) assert.ok(fs.existsSync(path.join(app,v)),v)
    }
    ;(node.children||[]).forEach(visit)
  }
  visit(tree)
  console.log('Native WXML '+page.data.route+' OK')
}
const event=dataset=>({currentTarget:{dataset}})
verify('今日推荐')
for(const [name,label] of Object.entries({kitchen:'番茄炒蛋',calendar:'私人日程',tools:'身份证排版',us:'我的数据'})){
  page.rootPage(name)
  verify(label)
}
for (const [name,label] of Object.entries({gifts:'往来明细',profile:'保存资料',settings:'保存偏好',storage:'清理临时缓存',about:'数据隐私',draw:'一桌菜',recipe:'添加菜品照片',gift:'礼金或礼品',date:'重复',menu:'去厨房点菜',space:'本机模式',backup:'导出完整备份',trash:'回收站是空的'})) {
  page.go(event({route:name}))
  verify(label)
  page.pop()
}
page.rootPage('calendar')
page.go(event({route:'schedule',kind:'anniv'}))
verify('全部记录')
page.pop()
page.rootPage('tools')
for (const group of ['图片处理','文档处理','生活工具']) verify(group)
page.openTool(event({kind:'ruler'}))
verify('校准刻度')
page.saveCalibration()
verify('锁定读数')
page.pop()
page.openTool(event({kind:'marquee'}))
verify('全屏播放')
page.playBoard()
verify('退出全屏')
page.stopBoard()
page.pop()
for (const kind of ['compress','stitch','crop','resize','pdf','idcard']) {
  page.openTool(event({kind}))
  verify(kind==='idcard'?'选择人像面':'选择图片')
  const file={path:'/assets/food0.jpg',width:411,height:411,turn:0,size:49000,bytes:'49 KB'}
  const desk=page.data.desk
  if (kind==='idcard') {
    for (const side of desk.sides) Object.assign(side,{photo:file,source:file})
    verify('打印预览')
    page.editCrop(event({side:0}))
    verify('确认裁剪')
    page.stepToolBack()
  } else {
    page.updateDesk({...desk,files:[file,{...file,path:'/assets/food1.jpg'}]})
    if (kind==='crop') {
      page.editCrop(event({side:-1}))
      verify('恢复原图')
      page.stepToolBack()
    } else verify(desk.action)
    if (kind==='resize') {
      page.chooseFormat(event({index:0}))
      verify('调整取景')
      page.editCrop(event({side:-2}))
      verify('确认取景')
      page.applyCrop()
      verify('300 ppi')
    }
    if (kind==='pdf') verify('A4 竖向')
    if (kind==='compress') {
      page.setData({proof:{...file,bytes:'32 KB'}})
      verify('看原图')
    }
  }
  if (kind==='pdf'||kind==='idcard') {
    page.data.desk.document={fileName:'demo',bytes:'1 KB'}
    verify('打开预览')
    verify('转发文件')
  } else {
    page.data.desk.outputs=[file]
    verify('保存相册')
  }
  page.pop()
}
page.rootPage('kitchen')
page.go(event({route:'detail',id:'recipe_seed0'}))
verify('准备食材')
page.addOrder(event({id:'recipe_seed0'}))
page.makeList()
verify('鸡蛋')
const { put } = require('../miniprogram/lib/store')
const id=page.store.change(d=>put(d,'anniv',{title:'相遇纪念日',date:'2025-05-20',repeat:'year',calendar:'solar',love:true}))
page.go(event({route:'day',id}))
verify('相遇纪念日')
verify('仅记录')
// 模拟接入后的展示分支，只检查编译结果和事件绑定，不调用微信。
page.setData({templateReady:true})
verify('订阅本次微信提醒')
page.setData({event:{...page.data.event,active:true}})
verify('取消微信提醒')
page.rootPage('us')
page.go(event({route:'space'}))
page.setData({cloud:true,connected:true,inviteCode:'TEST1234',inviteUntil:'12:10'})
verify('复制邀请码')
verify('可以订阅')
page.setData({locked:true})
verify('重新核对账号')
page.setData({locked:false,cloud:false,connected:false,templateReady:false})
page.rootPage('kitchen')
verify('冰箱管理')
page.go(event({route:'shopping'}))
page.shopping(event({id:page.data.buys[0].id}))
verify('已买入库')
page.go(event({route:'intake'}))
verify('确认入库')
page.saveFood()
verify('番茄')
const stock=page.data.stockRows[0].id
for (const [route,phrase] of [['stock','当前剩余'],['consume','确认用掉'],['suggest','番茄炒蛋']]) {
  page.go(event({route,id:route==='suggest'?undefined:stock}))
  verify(phrase)
  page.pop()
}
page.rootPage('kitchen')
page.go(event({route:'logs'}))
verify('记下第一道拿手菜')
page.go(event({route:'cook',recipe:'recipe_seed0'}))
verify('从冰箱扣减')
page.saveFood()
verify('番茄炒蛋')
verify('已用')
page.pop()
page.go(event({route:'fridge'}))
verify('用完')
