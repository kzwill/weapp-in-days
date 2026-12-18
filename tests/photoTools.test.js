'use strict'

const {test}=require('node:test')
const assert=require('node:assert/strict')
const G=require('../miniprogram/lib/geometry')
const {personal}=require('../miniprogram/lib/personal')
const {initial,put,backup,restore,readBackup}=require('../miniprogram/lib/store')
const {project}=require('../miniprogram/lib/journal')
const {temporary,cleanupDocuments}=require('../miniprogram/pages/index/tools')
const today='2026-12-18'

test('可用临期食材优先，过期不推荐，饮食类型与餐次筛选一致',()=>{
  const d=initial()
  const data={qty:4,name:'鸡腿',unit:'只',zone:'冷藏',date:'2026-12-15'}
  put(d,'stock',{...data,expires:today})
  put(d,'stock',{...data,name:'番茄',expires:'2026-12-17'})
  const home=project(d,{route:'home'},today)
  assert.equal(home.soon,1)
  assert.equal(home.overdue,1)
  assert.equal(home.matched,1)
  assert.equal(home.ideas[0].title,'照烧鸡腿饭')
  const light=project(d,{route:'home',diet:'减脂餐'},today)
  assert.equal(light.matched,0)
  assert.ok(light.ideas.every(a=>a.type==='减脂餐'))
  const dinners=project(d,{route:'kitchen',filter:'',meal:'夜宵',search:''},today)
  assert.deepEqual(dinners.recipes.map(a=>a.meal),['不限'])
})

test('当天与未来七天的边界不重叠，已完成与更晚的日程不会占用首页',()=>{
  const d=initial()
  for (const day of [17,18,19,25,26]) put(d,'event',{date:'2026-12-'+day,title:String(day),calendar:'solar',repeat:'none'})
  put(d,'event',{date:today,title:'已完成',calendar:'solar',repeat:'none',doneUntil:today})
  const home=project(d,{route:'home'},today)
  assert.deepEqual(home.todos.map(a=>a.title),['18'])
  assert.deepEqual(home.upcoming.map(a=>a.title),['19','25'])
})

test('本机资料与偏好随备份恢复，现有本机选择优先，旧数据默认四项',()=>{
  const d=initial(),fresh=initial()
  const old=backup(d)
  d.personal=personal({alias:'小方',partner:'小红',diet:'减脂餐',time:'08:30',quick:['gift','shopping','logs','fridge']})
  assert.deepEqual(d.pending,{})
  restore(fresh,readBackup(backup(d),fresh))
  assert.deepEqual(fresh.personal,d.personal)
  fresh.personal.alias='小明'
  restore(fresh,readBackup(backup(d),fresh))
  assert.equal(fresh.personal.alias,'小明')
  const legacy=initial()
  restore(legacy,readBackup(old,legacy))
  assert.equal(project(legacy,{route:'home'},today).shortcuts.length,4)
  assert.deepEqual(personal({quick:['gift','gift','date','fridge']}).quick,['menu','shopping','gift','date'])
  assert.equal(personal({time:'29:00',photo:'https://invalid.example/x'}).photo,'')
})

test('裁剪框四角可移动，固定比例、旋转前后与缩放选框保持边界',()=>{
  for (const [w,h] of [[4000,3000],[600,2400],[100,1000],[18,24]]) {
    for (const ratio of [0,1,3/4,16/9]) {
      let box=G.frame(w,h,ratio)
      for (let i=0;i<5;i++) {
        box=G.move(box,w,h,i-1,200,-300,ratio,false)
        box=G.scaleFrame(box,w,h,1.3)
        assert.ok(box.every(([x,y])=>x>=-1e-8 && y>=-1e-8 && x<=w+1e-8 && y<=h+1e-8))
        const [[x,y],,[x2,y2]]=box
        if (ratio) assert.ok(Math.abs((x2-x)/(y2-y)-ratio)<.001)
      }
    }
  }
})

test('缩放照片以手指中点为中心，松开一指继续拖图，触摸取消后停止移动',t=>{
  const {cropState,methods}=require('../miniprogram/pages/index/crop')
  global.wx={getWindowInfo:()=>({windowWidth:375,windowHeight:815})}
  t.after(()=>{delete global.wx})
  const file={path:'tmp',width:800,height:500,turn:0}
  const page={
    ...methods,data:{crop:cropState(file,-1)},
    createSelectorQuery:()=>({
      select(){return this},fields(){return this},exec(fn){fn([{left:35,top:154}])}
    }),
    setData(patch){
      for(const [key,value] of Object.entries(patch)) {
        if(key==='crop')this.data.crop=value
        else this.data.crop[key.split('.')[1]]=value
      }
    }
  }
  const {scale,mask,dots}=page.data.crop
  const fingers=(...xs)=>({currentTarget:{dataset:{}},touches:xs.map(x=>({clientX:35+x*scale,clientY:154+125*scale}))})
  const near=(a,b)=>assert.ok(Math.abs(a-b)<1e-6,a+' vs '+b)
  page.cropStart(fingers(100,300))
  page.cropMove(fingers(0,400))
  const crop=page.data.crop
  assert.equal(crop.percent,200)
  assert.equal(crop.mask,mask)
  assert.deepEqual(crop.dots,dots)
  near(crop.points[0][0],100)
  near(crop.points[0][1],62.5)
  assert.equal(crop.target,'400 × 250 px')
  page.cropEnd({...fingers(400),type:'touchend'})
  page.cropMove(fingers(300))
  near(crop.points[0][0],150)
  page.cropEnd({...fingers(300),type:'touchcancel'})
  page.cropMove(fingers(20))
  near(crop.points[0][0],150)
  page.reflowCrop()
  assert.deepEqual(page.data.crop.points,crop.points)
})

test('普通比例、一寸取景与梯形证件放大到边界，都只会裁到原图内的像素',()=>{
  const file={width:3200,height:1800}
  const original={zoom:1,x:0,y:0}
  for (const frame of [G.frame(3200,1800,1),G.frame(3200,1800,295/413),[[100,90],[2800,50],[3000,1360],[0,1480]]]) {
    for (const delta of [-9999,9999]) {
      const view=G.zoomView(file,original,12,[1200,900],[delta,delta])
      assert.equal(view.zoom,5)
      const points=G.sourcePoints(frame,view)
      assert.ok(points.every(([x,y])=>x>=0 && y>=0 && x<=3200 && y<=1800))
      assert.doesNotThrow(()=>G.homography(points))
      const reset=G.zoomView(file,view,.25,[1600,900])
      assert.deepEqual(reset,original)
      assert.deepEqual(G.sourcePoints(frame,reset),frame)
    }
  }
})

test('梯形证件四角正确映射，双线性采样保留方向并拒绝交叉角',()=>{
  const corners=[[10,5],[203,19],[182,142],[0,125]]
  const [a,b,c,d,e,f,g,h]=G.homography(corners)
  for (const [i,[u,v]] of [[0,0],[1,0],[1,1],[0,1]].entries()) {
    const z=g*u+h*v+1
    assert.ok(Math.abs((a*u+b*v+c)/z-corners[i][0])<1e-8)
    assert.ok(Math.abs((d*u+e*v+f)/z-corners[i][1])<1e-8)
  }
  assert.throws(()=>G.homography([[0,0],[5,5],[0,5],[5,0]]),/四角/)
  const data=Uint8ClampedArray.from([12,0,0,255,30,0,0,255,0,9,0,255,0,0,10,255])
  const output={width:2,height:2,data:new Uint8ClampedArray(16)}
  G.rectify({width:2,height:2,data},output,G.frame(2,2))
  assert.deepEqual(output.data,data)
})
test('清理只处理工具专用命名，用户备份和其他文档不受影响',()=>{
  const removed=[]
  const doc='rztool_asaf3_48k5q.docx'
  assert.equal(temporary('../'+doc),false)
  const files=[doc,'recipe-1_1.jpg','user.docx','备份.json','rztool_xxxx.jpg']
  const old=global.wx
  global.wx={env:{USER_DATA_PATH:'local'},getFileSystemManager:()=>({readdirSync:()=>files,unlinkSync:path=>removed.push(path)})}
  try {cleanupDocuments()} finally {global.wx=old}
  assert.deepEqual(removed,['local/'+doc])
})

const photo=require('../miniprogram/lib/photoOptions')
test('滑块两端与目标大小一致，单调递增，小文件可调，超大文件不超过上限',()=>{
  for (const [size,max] of [[900,10],[73152,74],[1300000,1300],[49000000,20000]]) {
    assert.equal(photo.rangeMax([{size}]),max)
    assert.equal(photo.toKB(0,max),1)
    assert.equal(photo.toKB(1000,max),max)
    for (let i=1;i<=1000;i++) assert.ok(photo.toKB(i,max)>=photo.toKB(i-1,max))
    for (const kb of [1,50,100,200,500,max]) {
      const value=photo.toSlide(kb,max)
      assert.ok(value>=0 && value<=1000)
      assert.ok(Math.abs(photo.toKB(value,max)-Math.min(kb,max))<=Math.ceil(max/1000))
    }
  }
})
test('证件照居中等比取景，自定义保持原图，手机大图默认匹配画布上限',()=>{
  const file={width:4000,height:3000,turn:0}
  const desk={files:[file]}
  assert.equal(photo.defaultPercent(file),81)
  assert.equal(photo.defaultPercent({width:2048,height:1536}),100)
  for (const [i,fmt] of photo.formats.entries()) {
    photo.formatPhoto(desk,i)
    const [[x,y],,[x2,y2]]=desk.portrait.points
    assert.ok(Math.abs((x2-x)/(y2-y)-fmt.width/fmt.height)<1e-6)
    assert.equal(x+x2,4000)
    assert.equal(y+y2,3000)
  }
  photo.formatPhoto(desk,-1)
  assert.equal(desk.portrait,null)
  assert.deepEqual(file,{width:4000,height:3000,turn:0})
})
test('补齐或更新 JPEG 打印密度，原文件和图像压缩内容不变',()=>{
  const jpeg=Uint8Array.from([255,216,255,219,...new Array(24).fill(0),255,217])
  const first=new Uint8Array(photo.at300dpi(jpeg.buffer))
  assert.deepEqual(first.slice(20),jpeg.slice(2))
  assert.deepEqual(Array.from(first.slice(13,18)),[1,1,44,1,44])
  first[13]=0
  const again=new Uint8Array(photo.at300dpi(first.buffer))
  assert.equal(first[13],0)
  assert.equal(again[13],1)
  assert.equal(again.length,first.length)
  assert.throws(()=>photo.at300dpi(new ArrayBuffer(8)))
})
