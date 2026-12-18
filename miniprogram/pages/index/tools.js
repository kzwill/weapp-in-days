'use strict'

const C=require('../../lib/photoCanvas')
const G=require('../../lib/geometry')
const {newId}=require('../../lib/store')
const {createPdf}=require('../../lib/photoPdf')
const {createDocx}=require('../../lib/photoDocx')
const {toast,call}=require('./feedback')
const {selectedFiles}=require('../../lib/wxCall')
const cropper=require('./crop')
const options=require('../../lib/photoOptions')
const {createPreview,validKB}=require('./compression')

const everyday=require('./everyday')

function group(title,items) {
  return {title,items:items.map(([kind,title,tone,action=''])=>({kind,title,tone,action}))}
}
const toolGroups=[
  group('图片处理',[
    ['compress','图片压缩','peach','开始压缩'],
    ['stitch','图片拼接','mint','生成拼图'],
    ['crop','图片裁剪','blue','完成裁剪'],
    ['resize','图片尺寸修改','honey','修改尺寸']
  ]),
  group('文档处理',[
    ['pdf','图片转 PDF','rose','生成 PDF'],
    ['idcard','身份证排版','lilac','生成 Word 文件']
  ]),
  group('生活工具',[
    ['ruler','手机电子尺','sand'],
    ['marquee','滚动字幕','aqua']
  ])
]
const entries=toolGroups.reduce((list,group)=>list.concat(group.items),[])
const initial={toolGroups,ruler:null,board:null,photoFormats:options.formats,proof:null,original:false,
  desk:null,crop:null,ratioLabels:cropper.ratioLabels,
  kbOptions:['50','100','200','500'],percentages:['25','50','75','100'],
  directions:[{value:'vertical',label:'竖向'},{value:'horizontal',label:'横向'},{value:'grid',label:'宫格'}],
  colors:['#ffffff','#fcf1e4','#deebdb','#222222'],gaps:[0,8,16,32]}
const temporary=name=>/^rztool_[a-z0-9]+_[a-z0-9]+\.(pdf|docx|jpg)$/.test(name)
function unlink(path) {
  try { wx.getFileSystemManager().unlinkSync(path) } catch (_) { /* 系统也可能已清理临时目录 */ }
}
function cleanupDocuments() {
  if (!wx.getFileSystemManager || !wx.env) return
  try {
    const dir=wx.env.USER_DATA_PATH
    for (const name of wx.getFileSystemManager().readdirSync(dir)) if (temporary(name)) unlink(dir+'/'+name)
  } catch (_) { /* 当前客户端不支持枚举用户文件 */ }
}
function newSession() {
  const owned=new Set()
  return {
    closed:false,
    keep(path) {
      if (this.closed) { unlink(path); throw Error('工具已关闭') }
      owned.add(path)
    },
    drop(path) {
      if (owned.delete(path)) unlink(path)
    },
    prune(desk,crop) {
      const keep=new Set()
      if (desk) {
        for (const file of [...desk.files,...desk.outputs]) keep.add(file.path)
        for (const side of desk.sides) if (side.photo) {keep.add(side.source.path);keep.add(side.photo.path)}
        if (desk.document) keep.add(desk.document.filePath)
      }
      if (crop) keep.add(crop.file.path)
      for (const path of owned) if (!keep.has(path)) this.drop(path)
    }
  }
}
function resize(desk,key,value) {
  const file=desk.files[0]
  value=String(value)
  desk[key]=value
  if (key==='pct') {
    desk.width=value?String(G.round(file.width*Number(value)/100)):''
    desk.height=value?String(G.round(file.height*Number(value)/100)):''
    desk.lock=true
    return
  }
  desk.pct=''
  if (desk.lock && value) {
    const other=key==='height'?'width':'height'
    desk[other]=String(G.round(file[other]*Number(value)/file[key]))
  }
}
function pictureWidth() {
  const win=wx.getWindowInfo?wx.getWindowInfo():wx.getSystemInfoSync()
  return Math.min(496,win.windowWidth*.91)-30
}
function printPhoto(file,session) {
  const fs=wx.getFileSystemManager()
  const path=wx.env.USER_DATA_PATH+'/'+newId('rztool')+'.jpg'
  const buffer=options.at300dpi(fs.readFileSync(file.path))
  session.keep(path)
  fs.writeFileSync(path,buffer)
  session.drop(file.path)
  return {...file,path,size:buffer.byteLength,bytes:C.bytes(buffer.byteLength)}
}
function resetOutput(page) {
  page.updateDesk({...page.data.desk,document:null,outputs:[]},true)
}
function documentFile(desk,session,images) {
  const fs=wx.getFileSystemManager()
  const pdf=desk.kind==='pdf'
  const ext=pdf?'pdf':'docx'
  const name=desk.filename.trim().replace(/\.(docx|pdf)$/i,'')
  if (!name || /[\\/:*?"<>|\x00-\x1f]/.test(name) || /^\.+$/.test(name)) throw Error('请填写有效的文件名')
  let size=0
  const pages=images.map(({path,width,height})=>{
    size+=C.sizeOf(path)
    if (size>32*1024*1024) throw Error('图片总大小超过 32 MB，请分批生成')
    return {width,height,data:fs.readFileSync(path)}
  })
  const content=pdf?createPdf(pages,desk.paper):createDocx(pages)
  const filePath=wx.env.USER_DATA_PATH+'/'+newId('rztool')+'.'+ext
  session.keep(filePath)
  fs.writeFileSync(filePath,content)
  desk.document={filePath,fileType:ext,fileName:name+'.'+ext,bytes:C.bytes(content.byteLength)}
}

const methods={
  ...cropper.methods,
  ...everyday.methods,
  openTool(e) {
    if (this.data.busy || this.data.route!=='tools') return
    const item=entries.find(a=>a.kind===e.currentTarget.dataset.kind)
    if (!item) return
    if (item.kind==='ruler' || item.kind==='marquee') return this.openEveryday(item)
    this.session=newSession()
    if (item.kind==='compress') this.compressor=createPreview(this,newSession)
    const desk={...item,multi:['compress','stitch','pdf'].includes(item.kind),
      files:[],outputs:[],sides:[{label:'正面 · 人像面'},{label:'反面 · 国徽面'}],
      active:0,format:-1,portrait:null,manualKB:false,kb:'100',gap:8,color:'#ffffff',direction:'vertical',paper:'a4',lock:true,
      filename:item.kind==='idcard'?'证件排版':'图片合集',document:null}
    this.changePage('tool',{title:item.title,desk,crop:null,proof:null,original:false})
  },
  closeTool() {
    if (this.data.ruler || this.data.board) return this.closeEveryday()
    if (!this.session) return
    if (this.compressor) this.compressor.close()
    this.compressor=null
    this.session.closed=true
    this.session.prune()
    this.session=null
    this.drag=null
    if (!this.gone) this.setData({desk:null,crop:null,proof:null,original:false})
  },
  finishTool() {
    if (!this.data.busy) this.pop()
  },
  stepToolBack() {
    const {desk,crop}=this.data
    if (!desk) return this.backEveryday()
    if (desk.document || desk.outputs.length) resetOutput(this)
    else if (crop) {
      this.setCrop(null)
      this.session.prune(desk,null)
    } else return false
    return true
  },
  updateDesk(desk,scroll=false,sliding=false) {
    options.prepare(desk,pictureWidth())
    this.setData({desk},()=>{
      if (scroll) wx.pageScrollTo({scrollTop:0,duration:0})
    })
    this.session.prune(desk,this.data.crop)
    if (this.compressor) this.compressor.update(desk,sliding)
  },
  async runPhoto(action,picking=false) {
    if (!this.session || this.data.busy) return
    const session=this.session
    const desk={...this.data.desk,files:this.data.desk.files.slice(),sides:this.data.desk.sides.slice()}
    this.setData({busy:true})
    let canvas,message=''
    try {
      const chosen=[]
      if (picking) {
        // 先显示原始文件。相册返回时画布可能尚未挂载，选图不应依赖导出。
        const result=await call('chooseMedia',{count:desk.multi?9-desk.files.length:1,
          mediaType:['image'],sourceType:['album','camera'],sizeType:['original']})
        const media=selectedFiles(result)
        if (wx.__preview) for (const file of media) session.keep(file.path)
        if (session.closed || !media.length) return
        let failed
        for (const file of media) {
          try { chosen.push(await C.pickFile(this,file)) }
          catch (error) { failed=error }
          if (session.closed) return
        }
        if (!chosen.length) throw failed
        if (failed) message=(media.length-chosen.length)+' 张图片读取失败，其余已添加'
      } else {
        wx.showLoading({title:'正在处理',mask:true})
        canvas=await C.selectCanvas(this)
      }
      await action(desk,canvas,session,chosen)
      if (!session.closed) this.updateDesk(desk,!!desk.document || !!desk.outputs.length)
    } catch (error) {
      if (!session.closed && !/cancel|取消/i.test(error.errMsg||error.message||'')) {
        const detail=error.errMsg||error.message||''
        if (/auth deny|permission|authorize/i.test(detail)) message='请检查微信的相册和相机权限'
        else message=error.message && /[\u4e00-\u9fff]/.test(error.message)?error.message:'处理失败，请检查图片格式或剩余空间'
      }
    } finally {
      if (canvas) {canvas.width=1;canvas.height=1}
      if (!picking) wx.hideLoading()
      if (!session.closed) {
        session.prune(this.data.desk,this.data.crop)
        this.setData({busy:false})
        if (message) toast(message)
      }
    }
  },
  pickImages(e) {
    const {side}=e.currentTarget.dataset
    return this.runPhoto((desk,canvas,session,chosen)=>{
      const file=chosen[0]
      if (desk.kind==='idcard') return this.setCrop(cropper.cropState(file,Number(side)))
      if (desk.kind==='compress' && !desk.files.length && !desk.manualKB) {
        const largest=Math.max(...chosen.map(f=>f.size))
        desk.kb=String(Math.max(1,Math.min(100,Math.floor(largest*.75/1000))))
      }
      desk.files=desk.multi?desk.files.concat(chosen):chosen
      if (desk.kind==='resize') {
        if (desk.format>=0) options.formatPhoto(desk,desk.format)
        else resize(desk,'pct',options.defaultPercent(file))
      }
      if (desk.kind==='crop') this.setCrop(cropper.cropState(file,-1))
    },true)
  },
  arrange(e) {
    if (this.data.busy || this.data.desk.document || this.data.desk.outputs.length) return
    const {index,action}=e.currentTarget.dataset
    const desk={...this.data.desk,files:this.data.desk.files.slice()}
    const i=Number(index)
    if (action==='remove') {
      desk.files.splice(i,1)
      if (desk.active>i) desk.active--
      if (desk.kind==='resize') desk.portrait=null
    } else if (action==='rotate') desk.files[i]=cropper.rotated(desk.files[i])
    else {
      const j=action==='up'?i-1:i+1
      if (j<0||j>=desk.files.length) return
      const moved=desk.files.splice(i,1)[0]
      desk.files.splice(j,0,moved)
      desk.active=j
    }
    this.updateDesk(desk)
  },
  switchSides() {
    const d=this.data.desk
    if (this.data.busy || d.document || !d.sides.every(a=>a.photo)) return
    const sides=d.sides.map(({label},i)=>({...d.sides[1-i],label}))
    this.updateDesk({...d,sides})
  },
  toggleSource() {
    if (this.data.proof && this.data.proof.path) this.setData({original:!this.data.original})
  },
  chooseFormat(e) {
    if (this.data.busy) return
    const desk={...this.data.desk}
    const index=Number(e.currentTarget.dataset.index)
    if (index===desk.format) return
    options.formatPhoto(desk,index)
    if (desk.format<0 && desk.files.length) resize(desk,'pct',options.defaultPercent(desk.files[0]))
    this.updateDesk(desk)
  },
  toolOption(e) {
    if (this.data.busy || this.data.desk.document || this.data.desk.outputs.length) return
    const {key,v}=e.currentTarget.dataset
    const value=v===undefined?e.detail.value:v
    const desk={...this.data.desk}
    if (key==='kb'||key==='slide') {
      desk.kb=key==='slide'?String(options.toKB(Number(value),desk.kbMax)):String(value)
      desk.manualKB=true
    } else if (key==='gap') desk.gap=Number(value)
    else if (key==='active') desk.active=Number(value)
    else if (['width','height','pct'].includes(key)) resize(desk,key,value)
    else if (key==='lock') {
      desk.lock=value
      if (value) resize(desk,'width',desk.width)
    } else desk[key]=value
    this.updateDesk(desk,false,e.type==='changing')
  },
  processImages() {
    this.runPhoto(async (desk,canvas,session)=>{
      const {kind,files}=desk
      if (kind==='idcard') {
        if (!desk.sides.every(a=>a.photo)) throw Error('请先选择并裁剪正反面')
        return documentFile(desk,session,desk.sides.map(s=>s.photo))
      }
      if (!files.length) throw Error('请先选择图片')
      if (kind==='compress') {
        if (!validKB(desk.kb)) throw Error('请输入 1 至 20000 的整数 KB')
        const outputs=[]
        for (const file of files) {
          const max=Number(desk.kb)*1000
          const result=this.compressor.result(file,max)||await C.compress(canvas,session,file,max)
          if (C.sizeOf(result.path)>Number(desk.kb)*1000) throw Error('未达到目标大小，请重新选择')
          outputs.push({...result,before:file.bytes})
        }
        this.compressor.commit(outputs,session)
        desk.outputs=outputs
      }
      if (kind==='stitch') {
        if (files.length<2) throw Error('请至少选择两张图片')
        desk.outputs=[await C.stitch(canvas,session,files,desk.direction,desk.gap,desk.color)]
      }
      if (kind==='resize') {
        const w=Number(desk.width),h=Number(desk.height)
        if (![desk.width,desk.height].every(n=>/^[1-9]\d{0,3}$/.test(n)) ||
          Math.max(w,h)>4096 || w*h>8000000 || (desk.pct && !/^[1-9]\d{0,3}$/.test(desk.pct)))
          throw Error('宽高须为 1–4096 的整数，且总像素不超过 800 万')
        const source=desk.portrait||files[0]
        const output=await C.exportImage(canvas,session,source,w,h,source.points)
        desk.outputs=[desk.portrait?printPhoto(output,session):output]
      }
      if (kind==='pdf') {
        const images=[]
        for (const file of files) {
          const size=G.fit(file.width,file.height,3000,6000000)
          images.push(await C.exportImage(canvas,session,file,size.width,size.height))
        }
        documentFile(desk,session,images)
      }
    })
  },
  viewPhoto(e) {
    const current=e.currentTarget.dataset.path
    wx.previewImage({current,urls:[current]})
  },
  async savePhoto(e) {
    if (this.data.busy) return
    const {index}=e.currentTarget.dataset
    const images=this.data.desk.outputs
    this.setData({busy:true})
    let saved=0
    try {
      for (const image of index===undefined?images:[images[index]]) {
        await call('saveImageToPhotosAlbum',{filePath:image.path})
        saved++
      }
      toast(wx.__preview?'已下载图片':'已保存到相册')
    } catch (_) {toast((saved?'已保存 '+saved+' 张，':'')+'请检查相册权限和剩余空间')}
    finally {this.setData({busy:false})}
  },
  async sendDocument(e) {
    if (this.data.busy) return
    this.setData({busy:true})
    try {
      await call(e.currentTarget.dataset.action==='open'?'openDocument':'shareFileMessage',
        {...this.data.desk.document,showMenu:true})
    } catch (error) {
      if (!/cancel/i.test(error.errMsg||'')) toast('文件操作失败，请检查微信版本')
    } finally {this.setData({busy:false})}
  }
}
module.exports={initial,methods,cleanupDocuments,temporary}
