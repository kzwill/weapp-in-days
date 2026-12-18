'use strict'

const {test}=require('node:test')
const assert=require('node:assert/strict')
const E=require('../miniprogram/lib/everyday')
const {methods}=require('../miniprogram/pages/index/everyday')
const layout={status:32,bar:44,bottom:15}
const win={windowWidth:375,windowHeight:815,pixelRatio:3.2}
const size=E.screen(win,layout)

test('实物对齐后按毫米读数，长度不超过尺面，同一刻度只匹配校准过的显示设置',()=>{
  const a=E.calibration(size,0)
  assert.equal(a.calibrating,true)
  const pixels=E.marker(a,428).offset
  const scale=pixels/E.references[a.ref].mm
  assert.equal(scale,5)
  const data={scale,key:size.key}
  const ruler=E.measuring(size,scale)
  assert.deepEqual(E.marker(ruler,153),{mm:31,cm:'3.1',offset:155})
  assert.equal(E.marker(ruler,-100).mm,0)
  assert.equal(E.marker(ruler,9000).mm,ruler.limit)
  assert.equal(ruler.ticks[50].label,'5')
  assert.equal(ruler.ticks[50].top,250)
  assert.ok(ruler.ticks.at(-1).top<=size.span)
  assert.equal(E.usableScale(size,data),5)
  for (const override of [{windowWidth:393},{pixelRatio:3}]) {
    assert.equal(E.usableScale(E.screen({...win,...override},layout),data),0)
  }
  for (const value of [0,NaN,-1,'5',Infinity,999]) assert.equal(E.usableScale(size,{scale:value,key:size.key}),0)
})

test('校准缓存不可写时仍能测量，重校取消可返回上个读数',t=>{
  const messages=[]
  global.wx={getWindowInfo:()=>win,getStorageSync:()=>'',setStorageSync(){throw Error('quota')},
    showToast:({title})=>messages.push(title)}
  t.after(()=>{delete global.wx})
  const page={...methods,data:{layout},changePage(route,s){this.setData({route,...s})},
    setData(changes){Object.assign(this.data,changes)}}
  page.openEveryday({kind:'ruler',title:'手机电子尺'})
  page.data.ruler.mark.offset=428
  page.saveCalibration()
  assert.match(messages.at(-1),/本次有效/)
  assert.equal(page.data.ruler.scale,5)
  page.data.ruler.mark=E.marker(page.data.ruler,120)
  page.rulerAction({currentTarget:{dataset:{action:'calibrate'}}})
  assert.equal(page.backEveryday(),true)
  assert.equal(page.data.ruler.mark.mm,24)
  assert.equal(page.backEveryday(),false)
})

test('长字幕按字数调整时长，速度越高播放越快，换行合并为单行',()=>{
  const b={text:'  你好\n  世界  ',speed:3,size:54,color:0,playing:true,landscape:true}
  const view=E.animation(b,size)
  assert.equal(view.message,'你好 世界')
  assert.equal(view.sideways,true)
  assert.equal(E.animation({...b,landscape:false},size).sideways,false)
  assert.equal(E.caption('   \n '),'')
  const seconds=change=>Number(E.animation({...b,...change},size).style.match(/duration:([\d.]+)s/)[1])
  assert.ok(seconds({speed:3})>seconds({speed:8}))
  assert.ok(seconds({text:'很长的字幕'.repeat(12)})>seconds({text:'短句'}))
})
