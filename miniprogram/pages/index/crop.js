'use strict'

const G=require('../../lib/geometry')
const C=require('../../lib/photoCanvas')
const {formats,cropView,imageStyle}=require('../../lib/photoOptions')
const ratios=[0,1,4/3,3/4,16/9,9/16]
const ratioLabels=['自由','1:1','4:3','3:4','16:9','9:16']
const distance=([a,b])=>Math.hypot(a.clientX-b.clientX,a.clientY-b.clientY)
const middle=([a,b=a])=>[(a.clientX+b.clientX)/2,(a.clientY+b.clientY)/2]
const center=frame=>frame.reduce(([x,y],[a,b])=>[x+a/4,y+b/4],[0,0])

// 选框用原图适配屏幕后的坐标，照片单独做平移和缩放。只在渲染时换算为屏幕像素。
function fitScale({width,height},side) {
  const win=wx.getWindowInfo?wx.getWindowInfo():wx.getSystemInfoSync()
  const maxH=Math.max(180,Math.min(340,(win.windowHeight||815)-(side===-1?460:406)))
  return Math.min((Math.min(496,win.windowWidth*.91)-36)/width,maxH/height)
}
function geometry({width,height},frame,scale) {
  const dots=frame.map(([x,y],i)=>{
    const [a,b]=frame[(i+1)%4]
    const place='left:'+x*scale+'px;top:'+y*scale+'px;'
    return {id:i,place,line:place+'width:'+Math.hypot(a-x,b-y)*scale+'px;transform:rotate('+Math.atan2(b-y,a-x)+'rad)'}
  })
  const [[x,y],,[x2,y2]]=frame
  const mask='left:'+x*scale+'px;top:'+y*scale+'px;width:'+(x2-x)*scale+'px;height:'+(y2-y)*scale+'px'
  return {w:width*scale,h:height*scale,scale,mask,dots}
}
function rotated(file) {
  return {...file,width:file.height,height:file.width,turn:(file.turn+1)%4}
}
function framing(crop,view) {
  const {file,frame,side,index,scale}=crop
  const points=G.sourcePoints(frame,view)
  const [[x,y],,[x2,y2]]=points
  const width=G.round(x2-x),height=G.round(y2-y)
  const size=side===-2?formats[index]:G.fit(width,height)
  const s=scale*view.zoom
  return {view,points,width,height,percent:Math.round(view.zoom*100),
    imageStyle:imageStyle(file,file.width*s,file.height*s,(file.width/2-view.x)*s,(file.height/2-view.y)*s),
    preview:side<0?cropView(file,points,59,48):null,
    target:size.width+' × '+size.height+' px'}
}
function cropState(file,side,index=0,frame,view={x:0,y:0,zoom:1},scale=fitScale(file,side)) {
  const spec=side===-2?formats[index]:null
  const ratio=side>=0?G.cardRatio:spec?spec.width/spec.height:ratios[index]
  frame=frame||G.frame(file.width,file.height,ratio)
  const crop={file,side,index,ratio,frame,maxPercent:G.maxZoom*100,...geometry(file,frame,scale)}
  return {...crop,...framing(crop,view)}
}
function updateView(page,view) {
  const crop=page.data.crop
  const changed=framing(crop,view)
  // 连续手势只发送变化的取景信息，不重绘裁剪框和原始文件。
  const patch={}
  for (const key of Object.keys(changed)) patch['crop.'+key]=changed[key]
  page.setData(patch)
}
function beginDrag(page,touches,index=-1) {
  const {view,frame,scale}=page.data.crop
  const start=middle(touches)
  const drag={start,index,frame,view:{...view},anchor:center(frame)}
  page.drag=drag
  if (touches.length<2) return
  drag.distance=distance(touches)
  // 触点是屏幕坐标，双指开始时测量一次，避免页面滚动后缩放中心偏移。
  if (!page.createSelectorQuery && !wx.createSelectorQuery) return
  const query=page.createSelectorQuery?page.createSelectorQuery():wx.createSelectorQuery()
  query.select('#cropStage').fields({rect:true}).exec(list=>{
    const rect=list && list[0]
    if (page.drag!==drag || drag.moved || !rect) return
    const anchor=[(start[0]-rect.left)/scale,(start[1]-rect.top)/scale]
    if (anchor.every(Number.isFinite)) drag.anchor=anchor
  })
}
const methods={
  reflowCrop() {
    const {file,side,index,frame,view}=this.data.crop
    this.drag=null
    this.setData({crop:cropState(file,side,index,frame,view)})
  },
  editCrop(e) {
    const side=Number(e.currentTarget.dataset.side)
    const desk=this.data.desk
    const {points,framing:saved,...file}=side>=0?desk.sides[side].source:side===-2?desk.portrait:desk.files[0]
    this.setCrop(cropState(file,side,side===-2?desk.format:0,saved?saved.frame:points,saved && saved.view))
  },
  setCrop(crop) {
    this.drag=null
    this.setData({crop},()=>wx.pageScrollTo({scrollTop:0,duration:0}))
  },
  cropZoom(e) {
    if (this.data.busy || !this.data.crop) return
    const {file,view,frame,percent}=this.data.crop
    const step=e.currentTarget.dataset.step
    const next=step===undefined?Number(e.detail.value):percent+Number(step)
    if (!Number.isFinite(next) || next===percent) return
    this.drag=null
    updateView(this,G.zoomView(file,view,next/100,center(frame)))
  },
  cropChange(e) {
    if (this.data.busy || !this.data.crop) return
    const {action,index}=e.currentTarget.dataset
    const {file,side,frame,view,index:current}=this.data.crop
    this.drag=null
    if (action==='rotate') {
      const rotatedView={zoom:view.zoom,x:file.height-file.height/view.zoom-view.y,y:view.x}
      return this.setCrop(cropState(rotated(file),side,current,undefined,rotatedView))
    }
    if (action==='reset') {
      const original=file.turn%2?rotated(file):file
      return this.setCrop(cropState({...original,turn:0},side,side===-2?current:0))
    }
    if (action==='larger'||action==='smaller') {
      const next=G.scaleFrame(frame,file.width,file.height,action==='larger'?1.15:.85)
      return this.setData({crop:cropState(file,side,current,next,view)})
    }
    this.setCrop(cropState(file,side,Number(index),undefined,view))
  },
  cropStart(e) {
    if (this.data.busy || !this.data.crop || !e.touches.length) return
    const index=e.currentTarget.dataset.index
    beginDrag(this,e.touches,index===undefined?-1:Number(index))
  },
  cropMove(e) {
    const {touches}=e
    const drag=this.drag
    if (!drag || !touches.length || this.data.busy || !this.data.crop) return
    const {file,scale,ratio,side,index}=this.data.crop
    const pinch=touches.length>1
    if (pinch!==(drag.distance!==undefined) || drag.distance===0) return beginDrag(this,touches)
    drag.moved=true
    const [x,y]=middle(touches)
    const dx=(x-drag.start[0])/scale,dy=(y-drag.start[1])/scale
    if (pinch || (drag.index<0 && drag.view.zoom>1)) {
      const zoom=pinch?drag.view.zoom*distance(touches)/drag.distance:drag.view.zoom
      const [a,b]=drag.anchor
      updateView(this,G.zoomView(file,drag.view,zoom,drag.anchor,[a+dx,b+dy]))
      return
    }
    const next=G.move(drag.frame,file.width,file.height,drag.index,dx,dy,ratio,side>=0)
    this.setData({crop:cropState(file,side,index,next,drag.view,scale)})
  },
  cropEnd(e) {
    this.drag=null
    if (e && e.type!=='touchcancel' && e.touches && e.touches.length && this.data.crop && !this.data.busy)
      beginDrag(this,e.touches)
  },
  applyCrop() {
    if (this.data.busy || !this.data.crop) return
    if (this.data.crop.side===-2) {
      const {file,points,frame,view}=this.data.crop
      this.setCrop(null)
      return this.updateDesk({...this.data.desk,portrait:{...file,points,framing:{frame,view}}})
    }
    this.runPhoto(async (desk,canvas,session)=>{
      const {file,side,points,width,height,frame,view}=this.data.crop
      if (side>=0) {
        const photo=await C.card(canvas,session,file,points)
        desk.sides[side]={...desk.sides[side],source:{...file,points,framing:{frame,view}},photo}
        this.setCrop(null)
      } else {
        const size=G.fit(width,height)
        const result=await C.exportImage(canvas,session,file,size.width,size.height,points)
        desk.outputs=[result]
      }
    })
  }
}
module.exports={methods,cropState,rotated,ratioLabels}
