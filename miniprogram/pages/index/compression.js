'use strict'

const C=require('../../lib/photoCanvas')

function validKB(value) {
  return /^[1-9]\d{0,4}$/.test(value) && Number(value)<=20000
}

// 拖动时只排队最后一个目标，当前试压图可继续显示，松手后的结果按选图和上限严格匹配。
// 每次试压独占临时文件。只有最终核验过的版本才可转为正式结果。
function createPreview(page,newSession) {
  let cache={},pending=null,running=false,serial=0,current=null,request='',closed=false,timer
  const key=(file,max)=>JSON.stringify([file.path,max])
  function clear() {
    if (current) current.session.prune()
    current=null
  }
  function paint(draft) {
    const file=current && current.file
    const proof=file?{...file,saved:current.saved,draft,pending:false}:{pending:true}
    page.setData({proof,original:false})
  }
  function relevant(job) {
    if (closed) return false
    if (job.serial===serial) return true
    return job.draft && pending && pending.draft && pending.file.path===job.file.path
  }
  async function next() {
    if (running || !pending || closed) return
    const job=pending
    pending=null
    running=true
    const session=newSession()
    let canvas
    try {
      canvas=await C.selectCanvas(page,'liveCanvas')
      if (!relevant(job)) return
      const file=await C.compress(canvas,session,job.file,job.max,cache,job.draft?2:6)
      if (!relevant(job)) return
      const old=current
      const saved=Math.max(0,Math.round(100*(1-file.size/(job.file.originSize||job.file.size))))
      current={session,file,saved,key:job.key,source:job.file.path,draft:job.draft}
      paint(job.draft)
      if (old) old.session.prune()
    } catch (_) {
      if (job.serial===serial && !job.draft) {
        clear()
        page.setData({proof:{error:true}})
      }
    } finally {
      if (!current || current.session!==session) session.prune()
      if (canvas) {canvas.width=1;canvas.height=1}
      running=false
      if (pending) next()
    }
  }
  function update(desk,draft=false) {
    if (closed) return
    clearTimeout(timer)
    const file=desk.current
    const valid=file && !desk.outputs.length && validKB(desk.kb)
    const max=Number(desk.kb)*1000
    const id=valid?key(file,max):''
    const target=valid && draft?id+'~':id
    if (draft && valid) timer=setTimeout(()=>update(desk),180)
    if (request===target) return
    request=target
    serial++
    pending=null
    if (!valid || (current && current.source!==file.path)) clear()
    if (!valid) {
      cache={}
      page.setData({proof:null,original:false})
      return
    }
    if (current && !current.draft && current.key===id) return paint(false)
    if (!draft || !current) page.setData({proof:{pending:true,path:current?current.file.path:''},original:false})
    else paint(true)
    pending={serial,file,max,key:id,draft}
    next()
  }
  return {
    update,
    result(file,max) {
      return current && !current.draft && current.key===key(file,max)?current.file:null
    },
    commit(outputs,session) {
      if (!current || !outputs.some(f=>f.path===current.file.path)) return
      if (current.file.path!==current.source) session.keep(current.file.path)
      current=null
    },
    close() {
      closed=true
      clearTimeout(timer)
      serial++
      pending=null
      cache={}
      clear()
    }
  }
}

module.exports={createPreview,validKB}
