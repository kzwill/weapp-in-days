'use strict'

const clamp=(v,lo,hi)=>Math.max(lo,Math.min(v,hi))
const references=[{label:'银行卡长边',mm:85.6},{label:'直尺 5 厘米',mm:50}]
const colors=[
  {name:'白色',value:'#ffffff'},{name:'金黄',value:'#ffda59'},
  {name:'橙红',value:'#ff694d'},{name:'粉色',value:'#ff94c6'},
  {name:'薄荷绿',value:'#65efb3'},{name:'天蓝',value:'#7bd5ff'}
]

// 窗口尺寸只用于布置校准线。测量时必须使用用户对齐实物后得到的逻辑像素/毫米。
function screen(win,layout) {
  const width=win.windowWidth
  const height=win.windowHeight||win.screenHeight
  const top=layout.status+layout.bar+10
  const room=height-top-layout.bottom-12
  const inset=24
  return {width,height,top,room,inset,span:Math.max(1,room-inset*2),key:width+'@'+(win.pixelRatio||1)}
}
function usableScale(screen,saved) {
  return saved && saved.key===screen.key && Number.isFinite(saved.scale) &&
    saved.scale>=1 && saved.scale<=24?saved.scale:0
}
function calibration(screen,scale,ref) {
  const estimate=scale||clamp(screen.width/70,3,9)
  if (ref===undefined) ref=estimate*references[0].mm>screen.span*.95?1:0
  const {mm}=references[ref]
  const min=Math.min(Math.round(mm*2),Math.floor(screen.span*.6))
  const offset=clamp(Math.round(mm*estimate),min,screen.span)
  return {calibrating:true,calibrated:!!scale,ref,scale,screen,min,mark:{offset},ticks:[],locked:false}
}
function marker(ruler,offset) {
  if (ruler.calibrating) return {offset:clamp(Math.round(offset),ruler.min,ruler.screen.span)}
  const mm=clamp(Math.round(offset/ruler.scale),0,ruler.limit)
  return {mm,cm:(mm/10).toFixed(1),offset:mm*ruler.scale}
}
function measuring(screen,scale,mm=0,locked=false) {
  if (!usableScale(screen,{key:screen.key,scale})) throw Error('请重新对齐刻度')
  const limit=Math.floor(screen.span/scale)
  const ticks=Array.from({length:limit+1},(_,i)=>({
    mm:i,top:i*scale,size:i%10===0?'cm':i%5===0?'half':'mm',label:i%10===0?String(i/10):''
  }))
  const ruler={calibrating:false,calibrated:true,screen,scale,ticks,limit,locked}
  ruler.mark=marker(ruler,mm*scale)
  return ruler
}

function caption(text) {
  return text.replace(/\s+/g,' ').trim()
}
// 一次移动跨过整块屏幕和文字本身。按字宽估算时长，首屏先露出开头。
function animation(board,screen) {
  const message=caption(board.text)
  const sideways=board.landscape && screen.width<screen.height
  const width=board.playing?(sideways?screen.room:screen.width):Math.min(496,screen.width*.914)
  const height=board.playing?Math.min(screen.width,screen.room):112
  const font=Math.round(height*board.size/100)
  const letters=Array.from(message).reduce((n,c)=>n+(c.charCodeAt(0)<128 ? 0.57 : 1),0)
  const length=Math.max(font*.5,letters*font)
  const pixelsPerSecond=font*(.42+board.speed*.32)
  const duration=(width+length)/pixelsPerSecond
  const reveal=Math.min(width*.92,(width+length)/2)/pixelsPerSecond
  const style='font-size:'+font+'px;color:'+colors[board.color].value+
    ';animation-duration:'+duration.toFixed(3)+'s;animation-delay:-'+reveal.toFixed(3)+'s'
  return {message,style,sideways}
}
module.exports={screen,usableScale,calibration,measuring,marker,references,colors,animation,caption}
