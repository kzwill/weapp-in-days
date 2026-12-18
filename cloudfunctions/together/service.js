'use strict'

const crypto = require('node:crypto')
const {
  Problem, check, key, read, requireMembership, RECORDS,
  userDoc, inviteDoc, roomDoc, recordDoc
} = require('./storage')
const { record } = require('./validate')
const { makeReminders } = require('./reminders')

const ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'
const PAGE_SIZE = 4

async function status(db, uid) {
  const user = await read(userDoc(db, uid))
  const room = (user && user.room) || ''
  const link = room && await requireMembership(db, room, uid)
  return { uid, member: uid, room, partner: link ? link.members.find(id => id !== uid) : '' }
}

async function invite(db, uid, now) {
  const code = Array.from({ length: 8 }, () => ALPHABET[crypto.randomInt(ALPHABET.length)]).join('')
  const expiresAt = now + 10 * 60000
  const token = key('invite', code)
  return db.runTransaction(async tx => {
    const owner = userDoc(tx, uid)
    const user = await read(owner)
    check(!user || !user.room, 'PAIRED', '已绑定，请刷新双方状态')
    const target = inviteDoc(tx, token)
    check(!await read(target), 'RETRY', '暂时无法生成邀请码，请重试')
    if (user && user.token) await inviteDoc(tx, user.token).remove()
    await target.set({ data: { uid, expiresAt } })
    await owner.set({ data: { token } })
    return { code, expiresAt }
  })
}

async function join(db, uid, input, now) {
  const code = typeof input === 'string' ? input.trim().toUpperCase() : ''
  check(/^[A-HJ-NP-Z2-9]{8}$/.test(code), 'BAD_CODE', '请检查 8 位邀请码')
  const token = key('invite', code)
  const room = crypto.randomBytes(16).toString('hex')
  return db.runTransaction(async tx => {
    const target = inviteDoc(tx, token)
    const invitation = await read(target)
    const invalid = '邀请码无效或已过期，请对方重新生成'
    check(invitation && invitation.expiresAt > now, 'BAD_CODE', invalid)
    const partner = invitation.uid
    check(partner !== uid, 'SELF', '不能使用自己的邀请码')
    const owner = await read(userDoc(tx, partner))
    const me = await read(userDoc(tx, uid))
    check(owner && owner.token === token && !owner.room, 'BAD_CODE', invalid)
    check(!me || !me.room, 'PAIRED', '已绑定，请刷新双方状态')
    // 房间与两人的唯一绑定、两个邀请的失效必须一起提交。
    await userDoc(tx, partner).set({ data: { room } })
    await userDoc(tx, uid).set({ data: { room } })
    await roomDoc(tx, room).set({ data: { members: [partner, uid], seq: 0 } })
    await target.remove()
    if (me && me.token) await inviteDoc(tx, me.token).remove()
    return { uid, member: uid, room, partner }
  })
}

async function leave(db, uid, room, reminders) {
  await db.runTransaction(async tx => {
    const { members } = await requireMembership(tx, room, uid)
    for (const id of members) await userDoc(tx, id).remove()
    await roomDoc(tx, room).remove()
  })
  // 房间被移除后，定时器也不会再领取该房间任务。批量清理不影响解除绑定结果。
  const cleaned = await reminders.cancelRoom(room)
  return { uid, member: uid, room: '', partner: '', cleanupPending: !cleaned }
}

async function save(db, uid, room, change, reminders) {
  return db.runTransaction(async tx => {
    const link = await requireMembership(tx, room, uid)
    const doc = recordDoc(tx, room, change.id)
    const old = await read(doc)
    if (old) {
      check(old.record.kind === change.kind, 'COLLISION', '记录编号重复，请重新添加')
      if (old.record.updated >= change.updated) return { accepted: false, current: old.record }
    }
    // 保留删除时的内容供回收站、备份恢复使用，不向客户端下发空记录。
    let current = change
    if (change.deleted && !Object.keys(change.data).length) {
      check(old, 'BAD_RECORD', '请保留已删除条目的内容，以便恢复')
      current = { ...change, data: old.record.data }
    }
    // 同一房间内分配连续版本号，避免离线旧副本把已删除记录复活。
    const seq = link.seq + 1
    await roomDoc(tx, room).update({ data: { seq } })
    await doc.set({ data: { room, seq, record: current } })
    if (change.kind === 'anniv') {
      for (const member of link.members) {
        await reminders.onAnniversarySave(tx, member, current, room, !old)
      }
    }
    return { accepted: true, current }
  })
}

async function sync(db, uid, input, now, reminders) {
  const { changes = [], room, cursor = 0 } = input
  check(Array.isArray(changes) && changes.length <= 1 && Number.isSafeInteger(cursor) && cursor >= 0)
  let result = {}
  if (changes.length) result = await save(db, uid, room, record(changes[0], uid, now), reminders)
  const link = await requireMembership(db, room, uid)
  // 云数据库事务只支持单文档访问。分页用服务端版本号，读完再复核身份。
  const after = cursor > link.seq ? 0 : cursor
  if (after === link.seq) return { ...result, records: [], cursor: after, more: false }
  const page = await db.collection(RECORDS).where({ room, seq: db.command.gt(after) })
    .orderBy('seq', 'asc').limit(PAGE_SIZE + 1).get()
  await requireMembership(db, room, uid)
  const records = page.data.slice(0, PAGE_SIZE)
  // 旧版无法识别新增类型。游标按扫描过的记录推进，避免整页新类型阻塞旧版。
  const visible = input.kitchen === true ? records :
    records.filter(item => !['stock','cook'].includes(item.record.kind))
  return {
    ...result,
    records: visible.map(item => item.record),
    cursor: records.length ? records[records.length - 1].seq : after,
    more: page.data.length > PAGE_SIZE
  }
}

function createService({ db, send, env = {}, clock = Date.now }) {
  const reminders = makeReminders(db, send, env, clock)
  async function handle(input, context) {
    const { OPENID, APPID, FROM_APPID, SOURCE } = context
    // 只按平台标明的本次来源分流，定时调用不使用复用实例内可能残留的用户身份。
    if (SOURCE === 'wx_trigger') return reminders.dispatch()
    check(['wx_client', 'wx_devtools', 'wx_localdebug'].includes(SOURCE) && OPENID && APPID
      && (!FROM_APPID || FROM_APPID === APPID), 'LOGIN', '请使用本小程序的微信账号登录')
    check(!env.APP_ID || APPID === env.APP_ID, 'APP_MISMATCH', '云函数所属小程序不一致，请检查接入配置')
    const uid = key('uid', APPID, OPENID)
    switch (input.action) {
      case 'status': {
        const me = await status(db, uid)
        if (!me.room) await read(recordDoc(db, 'check', 'collections'))
        return { ...me, reminder: await reminders.readiness() }
      }
      case 'invite': return invite(db, uid, clock())
      case 'join': return join(db, uid, input.code, clock())
      case 'leave': return leave(db, uid, input.room, reminders)
      case 'sync': return sync(db, uid, input, clock(), reminders)
      case 'schedule': return reminders.schedule(uid, OPENID, input)
      case 'cancel': return reminders.cancel(uid, input.id)
      case 'notices': return reminders.list(uid)
      default: throw new Problem('INVALID', '不支持的操作')
    }
  }

  return async (input, context) => {
    try {
      const result = await handle(input || {}, context || {})
      return { ok: true, ...result }
    } catch (error) {
      if (error instanceof Problem) return { ok: false, code: error.code, error: error.message }
      if (/collection.*(not exist|does not exist|不存在)|DATABASE_COLLECTION_NOT_EXIST/i.test(String(error.errMsg || error.message))) {
        return { ok: false, code: 'MISSING_COLLECTION', error: '请先在当前环境创建三个 together 数据集合' }
      }
      // 不将平台异常、原始记录、用户标识或数据库详情返回给客户端。
      return { ok: false, code: 'BUSY', error: '云端暂时无法确认，请稍后刷新核对' }
    }
  }
}

module.exports = { createService }
