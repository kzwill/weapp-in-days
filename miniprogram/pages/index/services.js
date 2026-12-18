const {toast,ask,call} = require('./feedback')
const {createStore,restore} = require('../../lib/store')
const {at} = require('../../lib/dates')
const files = require('../../lib/files')
const config = require('../../config')
const {reminderState} = require('../../lib/connection')
module.exports={
  async runTask(task) {
    if (this.data.busy) return
    this.setData({busy:true})
    try { await task() }
    catch (e) {
      if (!/cancel/i.test(e.errMsg||'')) toast(e.message||'操作未完成，请稍后重试')
    } finally { this.setData({busy:false}) }
  },
  refresh() {
    return this.runTask(async()=>{
      if (await this.link.sync()) toast(this.data.paired?'同步完成':'已刷新绑定状态')
    })
  },
  invite() {
    return this.runTask(async()=>{
      if (!await ask('生成双人邀请码？',this.data.former?'旧空间的内容将保留在备份里，不会发给新成员。':'绑定后会共享食谱、点菜、购物清单、冰箱、做饭记录（含照片和备注）和纪念日。只把邀请码告诉另一半。','生成')) return
      const {code,expiresAt}=await this.link.invite()
      this.inviteExpiresAt=expiresAt
      const inviteUntil=new Date(expiresAt+8*3600000).toISOString().slice(11,16)
      this.setData({inviteCode:code,inviteUntil})
    })
  },
  copyInvite() {
    const code=this.data.inviteCode
    if (!code || this.store.state.room || Date.now()>=this.inviteExpiresAt) {
      this.setData({inviteCode:'',inviteUntil:''})
      return toast('邀请码已失效，请重新生成')
    }
    call('setClipboardData',{data:code}).catch(()=>toast('复制失败，请长按邀请码复制'))
  },
  join() {
    return this.runTask(async()=>{
      const code=this.data.code.trim().toUpperCase()
      if (!/^[A-Z0-9]{8}$/.test(code)) throw Error('请输入 8 位邀请码')
      if (!await ask('确认与邀请人绑定？',this.data.former?'旧空间的内容将归档，不会带入新的双人空间。':'双方将共享已有的食谱、点菜、购物清单、冰箱、做饭记录（含照片和备注）和纪念日。私人日程和礼簿保持独立。','绑定')) return
      const result=await this.link.join(code)
      this.setData({code:'',inviteCode:''})
      this.paint()
      toast(result.synced?'已绑定并同步':'已绑定，请刷新同步状态')
    })
  },
  leave() {
    return this.runTask(async()=>{
      if (!await ask('解除两个人的绑定？','双方停止共享，已同步内容保留在各自手机上。再次绑定会将此前的共享内容归档。建议先导出备份。','解绑')) return
      await this.link.leave()
      this.setData({inviteCode:'',code:''})
      this.paint()
      toast('已解除绑定')
    })
  },
  preference(e) {
    const a=this.data.event
    if (a.active) return toast('请先取消本次微信提醒，再修改时间')
    const {lead}=e.currentTarget.dataset
    this.write(d=>{
      d.prefs[a.id]={lead:lead===undefined?a.lead:Number(lead),time:lead===undefined?e.detail.value:a.time}
    },false)
  },
  async beforeChange(id) {
    if (!this.store.state.notices.some(n=>n.id===id && ['scheduled','sending'].includes(n.state))) return true
    if (!await ask('先取消原微信提醒？','改期后需要重新订阅。已加入手机日历的事项请在系统日历中单独调整。','继续')) return false
    try { await this.link.cancel(id); return true }
    catch (_) {toast('未能确认取消，原提醒可能仍会发送');return false}
  },
  cancelNotice() {
    return this.runTask(async()=>{
      const receipt=await this.link.cancel(this.data.focus)
      this.paint()
      toast(receipt.state==='cancelled'?'已取消微信提醒':receipt.state==='sent'?'消息已发送，无法撤回':'原提醒已结束，请核对状态')
    })
  },
  subscribe() {
    return this.runTask(async()=>{
      const a=this.data.event
      if (!a || a.active || a.completed) throw Error('本次提醒状态已变化，请刷新核对')
      const ready=reminderState(this.link,config)
      if (!ready.templateReady) {
        this.setData(ready)
        throw Error('微信提醒还未就绪，请刷新同步状态')
      }
      if (a.at<=Date.now()) throw Error('提醒时间已过，请选未来时间')
      const templateId=config.templateId
      const approval=await call('requestSubscribeMessage',{tmplIds:[templateId]}).catch(error=>{
        if (Number(error && error.errCode)===20004) throw Error('请在微信设置里开启订阅消息')
        if (Number(error && error.errCode)===20001) throw Error('订阅模板不可用，请核对模板 ID')
        throw Error('未能打开订阅授权，日期已保留')
      })
      if (!approval || approval[templateId]!=='accept') throw Error('未获得订阅许可，日期仍保留')
      if (!await this.link.sync()) throw Error('同步未完成，未安排提醒')
      const r=this.store.state.records.find(t=>t.id===a.id)
      const current=this.data.event
      if (!r || r.deleted || r.updated!==a.updated || this.store.state.pending[a.id] ||
          !current || current.id!==a.id || current.at!==a.at || current.active)
        throw Error('记录有变化，请核对后重试')
      const receipt=await this.link.schedule({id:a.id,kind:a.kind,title:a.personal?'私人日程':a.title,at:a.at,
        room:a.personal?'':this.store.state.room,updated:a.updated,templateId})
      if (receipt.id!==a.id || receipt.at!==a.at || receipt.state!=='scheduled')
        throw Error('未确认提醒状态，请刷新核对')
      this.paint()
      toast('已安排本次微信提醒')
    })
  },
  phoneCalendar() {
    this.runTask(async()=>{
      if (wx.__preview) throw Error('请在微信中添加到系统日历')
      const a=this.data.event
      if (a.at<=Date.now()) throw Error('提醒时间已过，请调整时间')
      const startTime=at(a.next,a.time)/1000
      const repeat=a.repeat!=='none' && a.calendar!=='lunar' && !(a.repeat==='month' && Number(a.date.slice(8))>28) && a.date.slice(5)!=='02-29'
      const payload={title:a.title,startTime,endTime:startTime+1800,alarm:true,alarmOffset:a.lead*86400}
      if (repeat) payload.repeatInterval=a.repeat
      await call(repeat?'addPhoneRepeatCalendar':'addPhoneCalendar',payload)
        .catch(()=>{throw Error('未能添加，请检查日历授权')})
      toast(repeat?'已添加重复日历事件':'已将本次加入手机日历')
    })
  },
  download(e) {
    this.runTask(async()=>{
      const {type}=e.currentTarget.dataset
      const done=type==='gift'?await files.exportGifts(this.data.gifts):await files.exportBackup(this.store.state,type)
      if (done) toast(wx.__preview?'已导出':'请在聊天中确认文件已送达')
    })
  },
  recover() {
    this.runTask(async()=>{
      const fresh=createStore(wx,true)
      const bundle=await files.importBackup(fresh.state)
      if (!bundle || !await ask('从备份重新开始？','将用这份备份替换无法读取的数据。备份之后新增的记录可能丢失。','恢复')) return
      fresh.change(d=>restore(d,bundle))
      this.setData({fatal:''})
      this.onLoad()
      this.onShow()
      toast('已恢复备份')
    })
  },
  importData() {
    this.runTask(async()=>{
      const {uid,room}=this.store.state
      const bundle=await files.importBackup(this.store.state)
      if (!bundle || !await ask('合并这份备份？','包含 '+bundle.records.length+' 条记录。保留同一条记录中更新的版本。微信提醒需重新检查。','恢复')) return
      if (uid!==this.store.state.uid || room!==this.store.state.room) throw Error('绑定状态改变，请重新导入')
      if (this.write(d=>restore(d,bundle))) toast('已恢复备份')
    })
  }
}
