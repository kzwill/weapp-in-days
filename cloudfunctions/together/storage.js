'use strict'

const crypto = require('node:crypto')

const META = 'together_meta'
const RECORDS = 'together_records'
const NOTICES = 'together_notices'

class Problem extends Error {
  constructor(code, message) {
    super(message)
    this.code = code
  }
}

function check(condition, code = 'INVALID', message = '提交的内容不完整，请检查后重试') {
  if (!condition) throw new Problem(code, message)
}

// 微信云数据库文档 ID 长度有限。业务键加入命名空间，避免跨用户、跨空间同名。
function key(...parts) {
  return crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32)
}

const userDoc = (db, uid) => db.collection(META).doc(key('user', uid))
const roomDoc = (db, room) => db.collection(META).doc(key('room', room))
const inviteDoc = (db, codeHash) => db.collection(META).doc(codeHash)
const recordDoc = (db, room, id) => db.collection(RECORDS).doc(key(room, id))
const noticeDoc = (db, uid, id) => db.collection(NOTICES).doc(key(uid, id))
const timerDoc = db => db.collection(META).doc(key('togetherReminders', 'heartbeat'))

async function read(doc) {
  const { data } = await doc.get()
  return data
}

async function requireMembership(db, room, uid) {
  check(typeof room === 'string' && /^[0-9a-f]{32}$/.test(room), 'ROOM_CHANGED', '请先确认双人绑定状态')
  const link = await read(roomDoc(db, room))
  check(link && link.members.includes(uid), 'ROOM_CHANGED', '绑定关系已变化，请重新确认')
  return link
}

function validId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value)
    && !Object.prototype.hasOwnProperty.call(Object.prototype, value) && value !== 'prototype'
}

module.exports = {
  Problem, check, key, validId, read, requireMembership, RECORDS, NOTICES,
  userDoc, roomDoc, inviteDoc, recordDoc, noticeDoc, timerDoc
}
