'use strict'

const { test }=require('node:test')
const assert=require('node:assert/strict')
const tools=require('../miniprogram/pages/index/tools')
const canvas=require('../miniprogram/lib/photoCanvas')
const event=dataset=>({currentTarget:{dataset}})
const original={tempFilePath:'wxfile://tmp_photo.jpg',size:5344321}
const info={width:4096,height:3072,type:'jpeg',orientation:'right'}

// 手机相册回到页面时，画布有可能还没有挂载。API 只通过回调返回。
function open(t,kind,files=[original]) {
  const messages=[]
  let queries=0
  global.wx={
    getWindowInfo:()=>({windowWidth:375}),
    pageScrollTo(){},showLoading(){},hideLoading(){},
    showToast:({title})=>messages.push(title),
    chooseMedia({success}) {success({tempFiles:files})},
    getImageInfo({success}) {if (success) success(info)},
    createSelectorQuery() {
      queries++
      return {in(){return this},select(){return this},fields(){return this},exec(cb){cb([null])}}
    }
  }
  const page={
    ...tools.methods,data:{route:'tools',busy:false},
    changePage(route,opts) {this.setData({route,...opts})},
    setData(change,done) {Object.assign(this.data,change); if(done)done()}
  }
  page.openTool(event({kind}))
  t.after(()=>{page.closeTool();delete global.wx})
  return {page,messages,queries:()=>queries}
}

async function pick(page) {
  page.pickImages(event({side:0}))
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(page.data.busy,false)
}

for (const kind of ['compress','stitch','resize','pdf','crop','idcard']) {
  test(kind+' 从相册返回时先显示原图，画布缺席也能进入编辑',async t=>{
    const {page,messages,queries}=open(t,kind)
    await pick(page)
    const file=page.data.crop?page.data.crop.file:page.data.desk.current
    assert.ok(file,messages.join('，'))
    assert.equal(file.path,original.tempFilePath)
    assert.equal(file.size,original.size)
    assert.deepEqual([file.width,file.height],[3072,4096])
    if(kind!=='compress')assert.equal(queries(),0)
    if(kind==='idcard')assert.equal(page.data.crop.side,0)
    if(kind==='crop')assert.equal(page.data.crop.side,-1)
  })
}

test('相册多选中有一张读不到，保留能用的图片和原先的顺序',async t=>{
  const {page,messages}=open(t,'stitch',[{path:'a',size:100},{tempFilePath:'bad',size:99},{tempFilePath:'b',size:200}])
  wx.getImageInfo=({src,success,fail})=>src==='bad'?fail({errMsg:'getImageInfo:fail decode'}):success(info)
  await pick(page)
  assert.deepEqual(page.data.desk.files.map(f=>f.path),['a','b'])
  assert.match(messages.join(''),/1 张/)
  wx.chooseMedia=({fail})=>fail({errMsg:'chooseMedia:fail cancel'})
  await pick(page)
  assert.deepEqual(page.data.desk.files.map(f=>f.path),['a','b'])
  assert.equal(messages.length,1)
})

test('选图只有路径列表时也可读取，选图接口的尺寸可补足缺失的信息',async t=>{
  const {page}=open(t,'resize')
  wx.chooseMedia=({success})=>success({tempFilePaths:['wxfile://tmp_img']})
  wx.getFileSystemManager=()=>({statSync:()=>({size:32000})})
  await pick(page)
  assert.equal(page.data.desk.current.size,32000)
  wx.chooseMedia=({success})=>success({tempFiles:[{...original,width:222,height:333}]})
  wx.getImageInfo=({fail})=>fail({errMsg:'getImageInfo:fail'})
  await pick(page)
  assert.equal(page.data.desk.current.height,333)
})

test('相册返回后没有尺寸和大小，首帧画布未就绪时可重试并读取文件',async t=>{
  const {page}=open(t,'crop',[{path:original.tempFilePath}])
  wx.getImageInfo=opts=>opts.fail({errMsg:'getImageInfo:fail'})
  wx.getFileSystemManager=()=>({statSync(){throw Error()},readFileSync:()=>new ArrayBuffer(231)})
  wx.nextTick=queueMicrotask
  let attempts=0
  const node={createImage:()=>({width:120,height:70,set src(v){this.onload()}})}
  page.createSelectorQuery=()=>({
    select(){return this},fields(){return this},exec(cb){cb([attempts++?{node}:null])}
  })
  await pick(page)
  assert.equal(attempts,2)
  const file=page.data.crop.file
  assert.deepEqual([file.width,file.height,file.size],[120,70,231])
})

test('照片解码器处理过 EXIF 时不重复旋转，未处理时在绘制阶段校正',async t=>{
  const {page}=open(t,'resize')
  await pick(page)
  const src=page.data.desk.current
  assert.ok(src)
  const draws=[]
  let angle
  const ctx={save(){},restore(){},fillRect(){},translate(){},
    rotate(a){angle+=a},drawImage(img,x,y,w,h){draws.push([angle,w,h])}}
  wx.canvasToTempFilePath=({success})=>success({tempFilePath:'out'})
  wx.getFileSystemManager=()=>({statSync:()=>({size:2830})})
  for (const [width,height] of [[4096,3072],[3072,4096]]) {
    angle=0
    const node={getContext:()=>ctx,createImage:()=>({width,height,set src(v){this.onload()}})}
    await canvas.exportImage(node,page.session,src,300,400)
  }
  assert.deepEqual(draws,[[Math.PI/2,400,300],[0,300,400]])
})
