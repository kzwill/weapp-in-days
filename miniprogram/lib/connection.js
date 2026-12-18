'use strict'

// 浏览器、接口测试号及未完成注册的情况均保留本机模式。
function initialize(api, config) {
  if (!config.env) return {env:'',error:''}
  if (!api.cloud || typeof api.cloud.init!=='function') return {env:'',error:'当前微信版本无法连接云开发'}
  try {
    if (config.appId) {
      const account=api.getAccountInfoSync()
      if (!account || !account.miniProgram || account.miniProgram.appId!==config.appId)
        return {env:'',error:'项目 AppID 与接入配置不一致，请重新核对'}
    }
    api.cloud.init({env:config.env,traceUser:false})
    return {env:config.env,error:''}
  } catch (_) {
    return {env:'',error:'微信云开发初始化失败，请核对环境 ID 和小程序账号'}
  }
}

function reminderState(link, config, now = Date.now()) {
  const off = reminderHint => ({templateReady:false,reminderHint})
  if (!link.enabled) return off('接入微信云开发后可用。当前可以加入手机日历。')
  if (!link.connected) return off('请先在「我的 → 绑定与同步」检查云端连接。')
  const info=link.reminder
  if (!info) return off('请在当前环境重新部署新版 together 云函数。')
  if (!config.templateId || info.state==='unconfigured')
    return off('尚未配置一次性订阅模板，同步不受影响。')
  if (info.templateId!==config.templateId)
    return off('小程序和云函数的模板 ID 不一致，请检查两端配置。')
  if (info.state==='waiting') return off('等待首次定时检查。请用微信开发者工具上传触发器，稍后刷新。')
  if (info.state!=='ready' || !Number.isSafeInteger(info.lastTick) || now-info.lastTick>240000)
    return off('定时检查已中断。请核对微信定时触发器，稍后刷新。')
  return {templateReady:true,reminderHint:'模板已匹配，定时任务运行中。每次提醒需本人订阅。'}
}

function noticeId(query) {
  const id=query && query.notice
  return typeof id==='string' && /^(event|anniv)_[a-zA-Z0-9_-]{1,94}$/.test(id)?id:''
}

module.exports={initialize,reminderState,noticeId}
