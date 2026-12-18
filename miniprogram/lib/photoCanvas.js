'use strict'

const G=require('./geometry')
const {call}=require('./wxCall')
const round=G.round
const bytes=size=>size<1000?size+' B':size<1000000?(Math.ceil(size/100)/10)+' KB':(Math.ceil(size/10000)/100)+' MB'
function sizeOf(path) {
  const fs=wx.getFileSystemManager()
  try {
    const stat=fs.statSync(path)
    if (stat.size>0) return Number(stat.size)
  } catch (_) { /* 某些临时路径无法 stat，直接核对文件字节 */ }
  const size=fs.readFileSync(path).byteLength
  if (!size) throw Error('无法读取图片大小，请重新选择')
  return size
}
function selectCanvas(page,id='photoCanvas') {
  return new Promise((resolve,reject)=>{
    function find(retry) {
      try {
        const query=page.createSelectorQuery?page.createSelectorQuery():wx.createSelectorQuery()
        query.select('#'+id).fields({node:true,size:true}).exec(list=>{
          const node=list && list[0] && list[0].node
          if (node) resolve(node)
          else if (retry && wx.nextTick) wx.nextTick(()=>find(false))
          else reject(Error('画布未就绪，请重新尝试'))
        })
      } catch (error) { reject(error) }
    }
    find(true)
  })
}
function load(canvas,path) {
  return new Promise((resolve,reject)=>{
    const image=canvas.createImage()
    image.onload=()=>resolve(image)
    image.onerror=()=>reject(Error('照片读取失败，请换一张 JPG 或 PNG'))
    image.src=path
  })
}
function begin(canvas,width,height,color='#ffffff') {
  canvas.width=width
  canvas.height=height
  const ctx=canvas.getContext('2d')
  ctx.fillStyle=color
  ctx.fillRect(0,0,width,height)
  ctx.imageSmoothingEnabled=true
  return ctx
}
function draw(ctx,image,file,x,y,w,h) {
  ctx.save()
  ctx.translate(x+w/2,y+h/2)
  // 只在输出时校正 EXIF。解码器已经交换宽高时无需再次旋转。
  const exif=file.exif
  const corrected=exif && exif.turn%2 && exif.width!==exif.height &&
    (image.width>image.height)!==(exif.width>exif.height)
  const extra=exif && !corrected?exif.turn:0
  ctx.rotate(file.turn*Math.PI/2)
  if (exif && !corrected && exif.mirrored) ctx.scale(-1,1)
  if (extra) ctx.rotate(extra*Math.PI/2)
  if ((file.turn+extra)%2) [w,h]=[h,w]
  ctx.drawImage(image,-w/2,-h/2,w,h)
  ctx.restore()
}
function render(canvas,image,file,width,height,crop) {
  const ctx=begin(canvas,width,height)
  if (crop) {
    const [[x,y],,[x2,y2]]=crop
    ctx.scale(width/(x2-x),height/(y2-y))
    draw(ctx,image,file,-x,-y,file.width,file.height)
  } else draw(ctx,image,file,0,0,width,height)
  return ctx
}
function encode(canvas,session,quality=.94) {
  const {width,height}=canvas
  return new Promise((resolve,reject)=>{
    wx.canvasToTempFilePath({canvas,width,height,destWidth:width,destHeight:height,fileType:'jpg',quality,
      success:({tempFilePath:path})=>{
        try {
          session.keep(path)
          const size=sizeOf(path)
          if (!size) throw Error('图片导出失败')
          resolve({path,width,height,size,bytes:bytes(size)})
        } catch (error) {reject(error)}
      },
      fail:()=>reject(Error('图片导出失败，请减小尺寸后重试'))
    })
  })
}
async function pickFile(page,media) {
  const {path}=media
  if (!path) throw Error('没有读到图片路径，请重新选择')
  let info
  try { info=await call('getImageInfo',{src:path}) }
  catch (_) { info={} }
  let width=Number(info.width||media.width)
  let height=Number(info.height||media.height)
  if (!(width>0 && height>0)) {
    // 部分图片没有可读的元信息，仅在此时尝试让本机解码器获取尺寸。
    try {
      const image=await load(await selectCanvas(page),path)
      width=image.width
      height=image.height
    } catch (_) { throw Error('无法读取这张图片，请试试 JPG 或 PNG') }
    if (!width || !height) throw Error('无法读取图片尺寸')
  }
  const size=media.size>0?Number(media.size):sizeOf(path)
  const orientation=String(info.orientation||'up')
  const turn=({right:1,down:2,left:3})[orientation.split('-')[0]]||0
  const mirrored=orientation.includes('mirrored')
  const exif=turn||mirrored?{width,height,turn,mirrored}:null
  if (turn%2) [width,height]=[height,width]
  return {path,width,height,turn:0,exif,size,originSize:size,bytes:bytes(size),type:info.type||''}
}
async function compress(canvas,session,file,max,cache={},refinements=6) {
  if (file.size<=max && !file.turn && /^(jpe?g|png)$/i.test(file.type||'')) return {...file,unchanged:true}
  if (cache.path!==file.path) {
    cache.image=await load(canvas,file.path)
    cache.path=file.path
    cache.initialLow=0
  }
  const image=cache.image
  let {width,height}=G.fit(file.width,file.height)
  // 拖动目标值时复用第一次试压的字节数和已解码的原图。
  if (cache.initialLow>max) {
    const s=Math.min(.86,.94*Math.sqrt(max/cache.initialLow))
    width=round(width*s)
    height=round(height*s)
  }
  // 编码器质量值不能用于推算字节数。记录实测合格的最佳版本，低质量仍超限才缩短边长。
  for (let pass=0;pass<12;pass++) {
    render(canvas,image,file,width,height)
    let best=await encode(canvas,session,.94)
    if (best.size<=max) return best
    session.drop(best.path)
    let lo=.48,hi=.94
    best=await encode(canvas,session,lo)
    if (!pass && !cache.initialLow) cache.initialLow=best.size
    if (best.size>max) {
      session.drop(best.path)
      if (width===1 && height===1) break
      const s=Math.min(.86,.94*Math.sqrt(max/best.size))
      width=round(width*s)
      height=round(height*s)
      continue
    }
    for (let i=0;i<refinements;i++) {
      const mid=(lo+hi)/2
      const trial=await encode(canvas,session,mid)
      if (trial.size<=max) {
        session.drop(best.path)
        best=trial
        lo=mid
      } else {
        session.drop(trial.path)
        hi=mid
      }
    }
    return best
  }
  throw Error('目标过小，请增大文件上限')
}
async function stitch(canvas,session,files,mode,gap,color) {
  const {width,height,cells}=G.layout(files,mode,gap)
  const ctx=begin(canvas,width,height,color)
  for (const [i,file] of files.entries()) {
    const {x,y,w,h}=cells[i]
    draw(ctx,await load(canvas,file.path),file,x,y,w,h)
  }
  return encode(canvas,session)
}
async function exportImage(canvas,session,file,width,height,crop) {
  const image=await load(canvas,file.path)
  render(canvas,image,file,width,height,crop)
  return encode(canvas,session)
}
async function card(canvas,session,file,points) {
  const image=await load(canvas,file.path)
  const {width,height}=G.fit(file.width,file.height,2600,5000000)
  const ctx=render(canvas,image,file,width,height)
  const input=ctx.getImageData(0,0,width,height)
  const corners=points.map(([x,y])=>[x*width/file.width,y*height/file.height])
  const outputWidth=1284,outputHeight=round(outputWidth/G.cardRatio)
  const target=begin(canvas,outputWidth,outputHeight)
  const output=target.getImageData(0,0,outputWidth,outputHeight)
  G.rectify(input,output,corners)
  target.putImageData(output,0,0)
  return encode(canvas,session,.96)
}
module.exports={bytes,sizeOf,selectCanvas,pickFile,compress,stitch,exportImage,card}
