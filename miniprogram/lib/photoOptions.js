'use strict'

const G=require('./geometry')
const pdf=require('./photoPdf')
const formats=[
  ['一寸',25,35],['二寸',35,49],['小一寸',22,32],['小二寸',33,48]
].map(([label,w,h])=>({
  label,mm:w+' × '+h+' mm',width:Math.round(w*300/25.4),height:Math.round(h*300/25.4)
}))

// 证件照像素按 300 ppi 取整。保留编码图像，更新或补齐 JPEG 文件的 JFIF 密度。
function at300dpi(data) {
  let b=new Uint8Array(data)
  if (b.length<18 || b[0]!==255 || b[1]!==216) throw Error('请重新选择照片')
  const header=[255,224,0,16,74,70,73,70,0,1,1,1,1,44,1,44,0,0]
  if (header.slice(0,9).every((v,i)=>v===b[i+2])) {
    b=b.slice()
    b.set(header.slice(11,16),13)
  } else {
    const jpeg=new Uint8Array(b.length+header.length)
    jpeg.set([255,216])
    jpeg.set(header,2)
    jpeg.set(b.subarray(2),20)
    b=jpeg
  }
  return b.buffer
}
function rangeMax(files) {
  const biggest=Math.max(...files.map(f=>f.originSize||f.size),1000)
  return Math.min(20000,Math.max(10,Math.ceil(biggest/1000)))
}
// 小文件常见的 50～200 KB 区间需要更长的拖动距离。
function toKB(slide,max) {
  return 1+Math.round((max-1)*(slide/1000)**2)
}
function toSlide(kb,max) {
  return Math.round(1000*Math.sqrt(Math.max(0,Math.min(1,((Number(kb)||1)-1)/(max-1)))))
}
function formatPhoto(desk,index) {
  const spec=formats[index]
  desk.format=index
  desk.portrait=null
  const file=desk.files[0]
  if (!file || !spec) return
  desk.width=String(spec.width)
  desk.height=String(spec.height)
  desk.lock=true
  desk.pct=''
  desk.portrait={...file,points:G.frame(file.width,file.height,spec.width/spec.height)}
}
function inBox(width,height,w,h) {
  const s=Math.min(w/width,h/height)
  return {width:width*s,height:height*s}
}
function box(width,height) { return 'width:'+width+'px;height:'+height+'px;' }
function imageStyle(file,width,height,left,top) {
  const odd=file.turn%2
  return box(odd?height:width,odd?width:height)+'left:'+left+'px;top:'+top+'px;transform:translate(-50%,-50%) rotate('+file.turn*90+'deg)'
}
function cropView(file,points,w,h) {
  const [[x,y],,[x2,y2]]=points
  const {width,height}=inBox(x2-x,y2-y,w,h)
  const scale=width/(x2-x)
  return {box:box(width,height),image:imageStyle(file,file.width*scale,file.height*scale,
    (file.width/2-x)*scale,(file.height/2-y)*scale)}
}
function sheetView(file,mode,span) {
  const {page,matrix}=pdf.layout(file.width,file.height,mode)
  const {width,height}=inBox(page[0],page[1],span,196)
  return {box:box(width,height),image:imageStyle(file,width*matrix[0]/page[0],height*matrix[3]/page[1],width/2,height/2),
    title:mode==='fit'?'原图比例':page[0]>page[1]?'A4 横向':'A4 竖向'}
}
function defaultPercent(file) {
  const {width,height}=file
  return Math.max(1,Math.floor(100*Math.min(1,4096/width,4096/height,Math.sqrt(8000000/(width*height)))))
}
function resizeView(desk,span) {
  const {width,height}=desk
  if (!(width>0 && height>0)) return null
  if (desk.portrait) return cropView(desk.portrait,desk.portrait.points,span,174)
  const file=desk.files[0]
  const scale=Math.min(1,Math.max(width/file.width,height/file.height))
  const size=inBox(width,height,span*scale,148*scale)
  return {box:box(size.width,size.height),image:imageStyle(desk.files[0],size.width,size.height,size.width/2,size.height/2)}
}
function stitchView(desk,span) {
  const {width,height,cells}=G.layout(desk.files,desk.direction,desk.gap)
  const size=inBox(width,height,span,180)
  return {width,height,style:box(size.width,size.height)+'background:'+desk.color,
    cells:cells.map(({x,y,w,h},i)=>({path:desk.files[i].path,
      style:'left:'+x*100/width+'%;top:'+y*100/height+'%;width:'+w*100/width+'%;height:'+h*100/height+'%'}))}
}
function prepare(desk,span) {
  const files=desk.files
  desk.active=Math.max(0,Math.min(desk.active||0,files.length-1))
  const file=files[desk.active]
  desk.current=file||null
  if (desk.kind==='compress') {
    desk.kbMax=rangeMax(files)
    desk.slide=toSlide(desk.kb,desk.kbMax)
  }
  if (desk.kind==='stitch') desk.layout=files.length?stitchView(desk,span):null
  if (desk.kind==='pdf') desk.sheet=file?sheetView(file,desk.paper,span):null
  if (desk.kind==='resize') {
    desk.previewSize=file?resizeView(desk,span):null
    desk.suggestedPct=file?defaultPercent(file):100
    desk.oversize=!!file && (desk.width>4096 || desk.height>4096 || desk.width*desk.height>8000000)
  }
}
module.exports={formats,formatPhoto,at300dpi,defaultPercent,prepare,imageStyle,cropView,rangeMax,toKB,toSlide}
