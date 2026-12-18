'use strict'

const crypto = require('node:crypto')
const {
  check, validId, read, requireMembership, NOTICES, roomDoc, userDoc, recordDoc, noticeDoc, timerDoc
} = require('./storage')
const { label } = require('./validate')

const GRACE = 15 * 60000
const CLAIM_TIMEOUT = 5 * 60000
const TIMER_TTL = 4 * 60000

// 终态不再保存原始 OpenID、日程标题和模板。
function terminal(job, state) {
  const { id, uid, room, at } = job
  return { data: { id, uid, room, at, state, pending: false } }
}

function config(env) {
  const templateId = (env.REMINDER_TEMPLATE_ID || '').trim()
  const titleKey = env.REMINDER_TITLE_KEY || 'thing1'
  const timeKey = env.REMINDER_TIME_KEY || 'time2'
  const version = env.MINIPROGRAM_STATE || 'trial'
  if (!/^[a-zA-Z0-9_-]{10,128}$/.test(templateId) || !/^thing\d+$/.test(titleKey)
    || !/^(date|time)\d+$/.test(timeKey) || !['trial', 'formal', 'developer'].includes(version)) return null
  return { templateId, titleKey, timeKey, version }
}

function payload(job, settings) {
  const { templateId, titleKey, timeKey, version } = settings
  const local = new Date(job.at + 8 * 3600000).toISOString().slice(0, 16).replace('T', ' ')
  return {
    touser: job.openid,
    templateId,
    page: 'pages/index/index?notice=' + encodeURIComponent(job.id),
    miniprogramState: version,
    data: {
      [titleKey]: { value: job.title },
      [timeKey]: { value: timeKey.startsWith('date') ? local.slice(0, 10) : local }
    }
  }
}

function makeReminders(db, send, env, clock) {
  async function readiness() {
    const settings = config(env)
    if (!settings) return { state: 'unconfigured' }
    const last = await read(timerDoc(db))
    const now = clock()
    const lastTick = last && last.templateId === settings.templateId ? last.at : 0
    const fresh = lastTick > 0 && now - lastTick <= TIMER_TTL && lastTick <= now + 60000
    return { state: fresh ? 'ready' : lastTick ? 'stale' : 'waiting', lastTick,
      templateId: settings.templateId }
  }

  async function schedule(uid, openid, input) {
    const settings = config(env)
    check(settings, 'NOT_CONFIGURED', '微信提醒尚未配置，可先添加到手机日历')
    check(input.templateId === settings.templateId, 'TEMPLATE_CHANGED', '模板已变化，请更新小程序并重新订阅')
    check((await readiness()).state === 'ready', 'TIMER_INACTIVE', '定时任务尚未运行，请检查微信定时触发器')
    const { id, kind, at, room = '' } = input
    check(validId(id) && ['anniv', 'event'].includes(kind) && label(input.title))
    check(typeof room === 'string' && (!room || kind === 'anniv'))
    check(Number.isSafeInteger(at) && at > clock() && at < Date.UTC(2101, 0, 1),
      'PAST', '请选择未来的提醒时间')
    return db.runTransaction(async tx => {
      let title = kind === 'event' ? '私人日程' : input.title
      let revision = 0
      const now = clock()
      if (kind === 'anniv' && !room) {
        const user = await read(userDoc(tx, uid))
        check(!user || !user.room, 'RESYNC', '绑定状态已变化，请同步后再订阅纪念日')
        if (Number.isSafeInteger(input.updated)) revision = input.updated
      } else if (room) {
        await requireMembership(tx, room, uid)
        const row = await read(recordDoc(tx, room, id))
        check(row && row.record.kind === 'anniv' && !row.record.deleted
          && (input.updated == null || row.record.updated === input.updated),
          'RESYNC', '纪念日有变化，请先同步再设置提醒')
        title = row.record.data.title
        revision = row.record.updated
        // 与纪念日变更和解绑争用同一事务锁，避免旧快照留下过期计划。
        await roomDoc(tx, room).update({ data: { lastScheduleAt: now } })
      }
      const doc = noticeDoc(tx, uid, id)
      const previous = await read(doc)
      check(!previous || previous.state !== 'sending' || previous.wakeAt <= now,
        'SENDING', '旧提醒正在发送，稍后请再试')
      const shortTitle = Array.from(title.trim().replace(/\s+/g, ' ')).slice(0, 20).join('')
      await doc.set({
        data: {
          uid, id, at, kind, room, revision, openid, title: shortTitle, templateId: settings.templateId,
          pending: true, state: 'scheduled', wakeAt: at
        }
      })
      return { id, at, state: 'scheduled' }
    })
  }

  async function onAnniversarySave(tx, uid, change, room, first) {
    const { id, updated, deleted } = change
    const doc = noticeDoc(tx, uid, id)
    const job = await read(doc)
    if (!job || job.state !== 'scheduled') return
    // 首次上传绑定前的纪念日时，将原计划纳入共享版本检查。
    if (!job.room && (job.kind === 'anniv' || (!job.kind && id.startsWith('anniv_')))) {
      if (first && !deleted && (!job.revision || job.revision === updated)) {
        await doc.update({ data: { room, revision: updated } })
      } else await doc.set(terminal(job, 'cancelled'))
    } else if (job.room === room && !first) {
      await doc.set(terminal(job, 'cancelled'))
    }
  }

  async function cancel(uid, id) {
    check(validId(id))
    return db.runTransaction(async tx => {
      const doc = noticeDoc(tx, uid, id)
      const job = await read(doc)
      if (!job) return { id, state: 'cancelled' }
      check(job.state !== 'sending' && job.state !== 'unknown',
        'SENDING', '旧提醒已开始发送，仍可能收到通知')
      if (job.state !== 'scheduled') return { id, state: job.state }
      await doc.set(terminal(job, 'cancelled'))
      return { id, state: 'cancelled' }
    })
  }

  async function cancelRoom(room) {
    try {
      await db.collection(NOTICES).where({ room, state: 'scheduled' }).update({
        data: { state: 'cancelled', pending: false, openid: '', title: '', templateId: '' }
      })
      return true
    } catch (_) {
      // 房间已失效。列表和实际发送前仍复核房间，确保清理超时也不会投递。
      return false
    }
  }

  async function list(uid) {
    const notices = []
    const now = clock()
    const user = await read(userDoc(db, uid))
    let page
    do {
      page = await db.collection(NOTICES).where({ uid }).orderBy('_id', 'asc')
        .skip(notices.length).limit(100).get()
      for (const job of page.data) {
        let { state } = job
        if (state === 'scheduled') {
          if (job.room && (!user || user.room !== job.room)) state = 'cancelled'
          else if (now - job.at > GRACE) state = 'expired'
        } else if (state === 'sending' && job.wakeAt <= now) state = 'unknown'
        notices.push({ id: job.id, at: job.at, state })
      }
    } while (page.data.length === 100)
    return { notices }
  }

  async function claim(doc) {
    return db.runTransaction(async tx => {
      const ref = tx.collection(NOTICES).doc(doc)
      const job = await read(ref)
      const now = clock()
      if (!job || !job.pending || job.wakeAt > now) return null
      let stop
      if (job.state === 'sending') stop = 'unknown'
      else if (!job.room && job.kind === 'anniv') {
        const user = await read(userDoc(tx, job.uid))
        if (user && user.room) stop = 'cancelled'
      } else if (job.room) {
        const link = await read(roomDoc(tx, job.room))
        const row = await read(recordDoc(tx, job.room, job.id))
        if (!link || !link.members.includes(job.uid) || !row || row.record.deleted
          || row.record.updated !== job.revision) stop = 'cancelled'
      }
      if (!stop && now - job.at > GRACE) stop = 'expired'
      if (stop) {
        await ref.set(terminal(job, stop))
        return null
      }
      // 领取共享提醒和解绑都要写同一份关系文档，禁止基于解绑前的快照补发。
      if (job.room) await roomDoc(tx, job.room).update({ data: { lastClaimAt: now } })
      const token = crypto.randomBytes(12).toString('hex')
      await ref.update({ data: { token, state: 'sending', wakeAt: now + CLAIM_TIMEOUT } })
      return { ...job, token }
    })
  }

  async function deliver(doc) {
    // 微信推送不在数据库事务内执行。多次触发仅一个调用可领取；超时不可盲目重发。
    const job = await claim(doc)
    if (!job) return false
    const settings = config(env)
    let state = 'failed'
    if (settings && settings.templateId === job.templateId) {
      try {
        const result = await send(payload(job, settings))
        const code = result && (result.errCode ?? result.errcode)
        state = code === 0 ? 'sent' : (code == null ? 'unknown' : 'failed')
      } catch (error) {
        state = Number(error && error.errCode) > 0 ? 'failed' : 'unknown'
      }
    }
    await db.runTransaction(async tx => {
      const ref = tx.collection(NOTICES).doc(doc)
      const current = await read(ref)
      if (current && current.token === job.token) await ref.set(terminal(job, state))
    })
    return state === 'sent'
  }

  async function dispatch() {
    const page = await db.collection(NOTICES).where({ pending: true, wakeAt: db.command.lte(clock()) })
      .orderBy('wakeAt', 'asc').limit(8).get()
    const attempts = await Promise.allSettled(page.data.map(row => deliver(row._id)))
    // 仅由可信定时入口在成功扫描后更新。不会向测试账号发送探测通知。
    const settings = config(env)
    if (settings) await timerDoc(db).set({ data: { at: clock(), templateId: settings.templateId } })
    return {
      sent: attempts.filter(item => item.status === 'fulfilled' && item.value).length,
      interrupted: attempts.filter(item => item.status === 'rejected').length
    }
  }

  return { readiness, schedule, cancel, onAnniversarySave, cancelRoom, list, dispatch }
}

module.exports = { makeReminders }
