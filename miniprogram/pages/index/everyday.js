'use strict'

const E=require('../../lib/everyday')
const {toast}=require('./feedback')
const scaleKey='rizili.ruler.v1'
function screen(page) {
  return E.screen(wx.getWindowInfo?wx.getWindowInfo():wx.getSystemInfoSync(),page.data.layout)
}
function savedScale(size) {
  try { return E.usableScale(size,wx.getStorageSync(scaleKey)) }
  catch (_) { return 0 }
}
function openScale(size) {
  const scale=savedScale(size)
  return scale?E.measuring(size,scale):E.calibration(size,0)
}
function boardData(size,previous,change) {
  const board={...previous,...change,screen:size}
  return {...board,...E.animation(board,size)}
}
function awake(value) {
  if (wx.setKeepScreenOn) wx.setKeepScreenOn({keepScreenOn:value,fail:()=>{}})
}
function hideControlsSoon(page) {
  clearTimeout(page.controlsTimer)
  page.controlsTimer=setTimeout(()=>{
    const b=page.data.board
    if (!page.gone && b && b.playing && !b.paused) page.setData({'board.controls':false})
  },3000)
}
function moveMark(page,offset) {
  const ruler=page.data.ruler
  if (!ruler || ruler.locked || !Number.isFinite(offset)) return
  const mark=E.marker(ruler,offset)
  if (mark.offset!==ruler.mark.offset) page.setData({'ruler.mark':mark})
}
const methods={
  openEveryday(item) {
    const size=screen(this)
    const state=item.kind==='ruler'?{ruler:openScale(size),references:E.references}:
      {board:boardData(size,{text:'我在这里',size:54,speed:4,color:1,landscape:true,
        right:false,playing:false,paused:false,controls:false}),boardColors:E.colors}
    this.changePage('tool',{title:item.title,...state})
  },
  resizeEveryday() {
    const size=screen(this)
    const {ruler:r,board}=this.data
    if (board) this.setData({board:boardData(size,board)})
    if (!r) return
    if (r.screen.key!==size.key) {
      this.previousRuler=null
      return this.setData({ruler:openScale(size)})
    }
    if (r.calibrating) {
      const draft=E.calibration(size,r.scale,r.ref)
      draft.mark=E.marker(draft,r.mark.offset)
      this.setData({ruler:draft})
    } else this.setData({ruler:E.measuring(size,r.scale,r.mark.mm,r.locked)})
  },
  backEveryday() {
    const {ruler,board}=this.data
    if (board && board.playing) this.stopBoard()
    else if (ruler && ruler.calibrating && this.previousRuler) this.cancelCalibration()
    else return false
    return true
  },
  hideEveryday() {
    if (this.data.board && this.data.board.playing) this.stopBoard()
  },
  closeEveryday() {
    clearTimeout(this.controlsTimer)
    if (this.data.board && this.data.board.playing) awake(false)
    this.previousRuler=null
    if (!this.gone) this.setData({ruler:null,board:null})
  },
  alignRuler(e) {
    const r=this.data.ruler
    if (!r || r.locked || !e.touches.length) return
    const y=e.touches[0].clientY-r.screen.top-r.screen.inset
    if (e.type==='touchstart') {
      // 抓住手柄边缘时保留指尖与刻线的距离，避免一按下读数就跳变。
      this.gripOffset=e.target.dataset.grip?y-r.mark.offset:0
    }
    moveMark(this,y-(this.gripOffset||0))
  },
  nudgeRuler(e) {
    const r=this.data.ruler
    const unit=r.calibrating?1:r.scale
    moveMark(this,r.mark.offset+Number(e.currentTarget.dataset.delta)*unit)
  },
  rulerAction(e) {
    const r=this.data.ruler
    const {action,index}=e.currentTarget.dataset
    if (action==='zero') return moveMark(this,0)
    if (action==='lock') return this.setData({'ruler.locked':!r.locked})
    if (action==='calibrate') {
      this.previousRuler={mm:r.mark.mm,locked:r.locked}
      return this.setData({ruler:E.calibration(r.screen,r.scale)})
    }
    if (action==='reference' && r.ref!==Number(index)) {
      const draft=E.calibration(r.screen,r.mark.offset/E.references[r.ref].mm,Number(index))
      this.setData({ruler:{...draft,scale:r.scale,calibrated:r.calibrated}})
    }
  },
  cancelCalibration() {
    const r=this.data.ruler
    if (!r.scale || !this.previousRuler) return
    const {mm,locked}=this.previousRuler
    this.previousRuler=null
    this.setData({ruler:E.measuring(r.screen,r.scale,mm,locked)})
  },
  saveCalibration() {
    const r=this.data.ruler
    if (!r || !r.calibrating) return
    const scale=r.mark.offset/E.references[r.ref].mm
    if (!E.usableScale(r.screen,{key:r.screen.key,scale})) return toast('请重新对齐刻度')
    let stored=true
    try { wx.setStorageSync(scaleKey,{key:r.screen.key,scale}) }
    catch (_) { stored=false }
    this.previousRuler=null
    this.setData({ruler:E.measuring(r.screen,scale)})
    toast(stored?'校准完成':'校准仅本次有效，请检查存储空间')
  },
  boardOption(e) {
    const board=this.data.board
    if (!board || board.playing) return
    const {key,v}=e.currentTarget.dataset
    const value=v===undefined?e.detail.value:v
    const setting=key==='text'?String(value):['landscape','right'].includes(key)?!!Number(value):Number(value)
    this.setData({board:boardData(board.screen,board,{[key]:setting})})
  },
  playBoard() {
    const b=this.data.board
    if (!b || b.playing) return
    if (!b.message) return toast('请先输入字幕')
    if (wx.hideKeyboard) wx.hideKeyboard({fail:()=>{}})
    this.setData({board:boardData(screen(this),b,{playing:true,controls:true,paused:false})})
    awake(true)
    hideControlsSoon(this)
  },
  holdBoard() {}, // 全屏触摸时阻止底层页面滚动
  toggleControls() {
    const b=this.data.board
    if (!b || !b.playing) return
    clearTimeout(this.controlsTimer)
    this.setData({'board.controls':!b.controls})
    if (this.data.board.controls) hideControlsSoon(this)
  },
  toggleBoard() {
    const b=this.data.board
    if (!b || !b.playing) return
    clearTimeout(this.controlsTimer)
    this.setData({'board.paused':!b.paused})
    if (!this.data.board.paused) hideControlsSoon(this)
  },
  stopBoard() {
    clearTimeout(this.controlsTimer)
    awake(false)
    const b=this.data.board
    this.setData({board:boardData(screen(this),b,{playing:false,paused:false,controls:false})})
  }
}
module.exports={methods}
