'use strict'

// 与云函数 validate.js 保持一致。同步请求不携带整个本地状态，也不含个人提醒偏好。
const fields = {
  recipe: ['title', 'type', 'meal', 'minutes', 'photo', 'steps'],
  order: ['day', 'recipeId', 'title', 'owner'],
  buy: ['name', 'qty', 'unit', 'done', 'day', 'generated'],
  stock: ['name', 'qty', 'unit', 'zone', 'date', 'expires', 'source', 'credited'],
  cook: ['title', 'recipeId', 'date', 'meal', 'chef', 'owner', 'taste', 'note', 'photo'],
  anniv: ['title', 'date', 'calendar', 'repeat', 'love']
}
const shared = kind => Object.prototype.hasOwnProperty.call(fields, kind)
const changed = '账号或绑定关系已改变，请重新确认'
const invalid = '同步数据不完整，请稍后重试'

function pick(source, names) {
  const result = {}
  for (const key of names) {
    if (['string', 'boolean', 'number'].includes(typeof source[key])) result[key] = source[key]
  }
  return result
}

function sharedRecord(row) {
  if (!row || !shared(row.kind) || typeof row.id !== 'string' ||
      !Number.isSafeInteger(row.updated) || !row.data) throw new Error(invalid)
  const record = pick(row, ['id', 'kind', 'updated', 'deleted', 'by'])
  record.data = pick(row.data, fields[row.kind])
  if (row.kind === 'recipe' && Array.isArray(row.data.ingredients)) {
    record.data.ingredients = row.data.ingredients.map(item => pick(item, ['name', 'qty', 'unit']))
  }
  if (row.kind === 'cook' && Array.isArray(row.data.used)) {
    record.data.used = row.data.used.map(item => pick(item || {}, ['stockId', 'name', 'qty', 'unit']))
  }
  return record
}

function mergePage(draft, page, sent) {
  const incoming = page.records.slice()
  if (sent) {
    const ack = page.current || (page.accepted && sent)
    if (!ack || ack.id !== sent.id || ack.kind !== sent.kind || ack.updated < sent.updated) {
      throw new Error(invalid)
    }
    incoming.push(ack)
  }
  for (const item of incoming) {
    const row = sharedRecord(item)
    const i = draft.records.findIndex(local => local.id === row.id)
    const local = draft.records[i]
    if (local && local.kind !== row.kind) throw new Error('编号冲突，已保留本机数据')
    if (local && local.updated > row.updated) continue
    if (local && draft.pending[row.id] === local.updated) delete draft.pending[row.id]
    if (local) draft.records[i] = row
    else draft.records.push(row)
  }
  // 只有整页合并并落盘成功，下一次才从新游标继续。失败时允许原版本重放。
  draft.cursor = page.cursor
}

async function request(env, action, payload) {
  let timer
  try {
    const response = Promise.resolve().then(() =>
      wx.cloud.callFunction({ name: 'together', config: { env }, data: { action, ...payload } })
    ).catch(error => {
      const reason=String(error && (error.errMsg || error.message))
      if (/FUNCTION_NOT_FOUND|FunctionName.*not.*found|Function.*does not exist/i.test(reason))
        throw new Error('找不到 together 云函数，请在对应环境上传并部署')
      if (/INVALID_ENV|ENV_NOT_FOUND|environment.*not.*found/i.test(reason))
        throw new Error('找不到云环境，请核对环境 ID 和小程序 AppID')
      throw new Error('暂时无法连接云端，请检查网络后刷新核对')
    })
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('云端响应超时，请先刷新核对操作结果')), 12000)
    })
    const { result } = await Promise.race([response, timeout])
    if (!result || result.ok !== true) {
      const error = new Error(result && result.error || invalid)
      error.code = result && result.code
      throw error
    }
    return result
  } finally {
    clearTimeout(timer)
  }
}

function createLink({ env, store, notify = () => {} }) {
  const enabled = !!(env && typeof wx !== 'undefined' && wx.cloud && wx.cloud.callFunction)
  const call = (action,payload) => request(env,action,payload)
  let connected = false
  let reminder = null
  const scope = () => ({ uid: store.state.uid, room: store.state.room })
  function check(owner) {
    if (store.state.uid !== owner.uid || store.state.room !== owner.room) throw new Error(changed)
  }
  function show(text, error = '') {
    notify({ text, error, busy: text === '同步中' })
  }
  function identity(status) {
    const { uid, room, partner } = status
    if (!uid || typeof uid !== 'string' || typeof room !== 'string' || typeof partner !== 'string') {
      throw new Error(invalid)
    }
    store.identity({ uid, room, partner })
    check({ uid, room })
  }

  async function refreshNotices(owner) {
    check(owner)
    const { notices } = await call('notices')
    check(owner)
    if (!Array.isArray(notices)) throw new Error(invalid)
    if (JSON.stringify(store.state.notices) !== JSON.stringify(notices)) {
      store.change(draft => { draft.notices = notices })
    }
  }

  function nextUpload(blocked) {
    const { pending, records } = store.state
    return records.find(row => shared(row.kind) && pending[row.id] === row.updated &&
      (!blocked || !blocked.has(row.id)))
  }

  async function transfer(owner) {
    const blocked = new Set()
    let issue
    let more = true
    while (true) {
      check(owner)
      const { cursor } = store.state
      const local = nextUpload(blocked)
      if (!local && !more) return issue
      const sent = local && sharedRecord(local)
      let page
      try {
        page = await call('sync', { room: owner.room, cursor, kitchen: true, changes: sent ? [sent] : [] })
      } catch (error) {
        // 一条格式错误的本地记录保留待传，其他记录与对方的更新仍然可以同步。
        if (!sent || !['CLOCK', 'BAD_RECORD', 'TOO_LARGE', 'COLLISION'].includes(error.code)) throw error
        blocked.add(sent.id)
        issue = error
        continue
      }
      check(owner)
      if (store.state.cursor !== cursor) throw new Error('本机数据有变化，请重新同步')
      if (!Array.isArray(page.records) || !Number.isSafeInteger(page.cursor) || page.cursor < 0 ||
          (page.more && page.cursor === cursor)) throw new Error(invalid)
      if (sent || page.records.length || page.cursor !== cursor) {
        store.change(draft => mergePage(draft, page, sent))
      }
      more = page.more
    }
  }

  async function synchronize() {
    const previous = scope()
    show('同步中')
    try {
      const status = await call('status')
      check(previous)
      identity(status)
      reminder = status.reminder || null
      const owner = scope()
      do {
        const issue = owner.room && await transfer(owner)
        await refreshNotices(owner)
        if (issue) throw issue
        // 拉取提醒期间也可能新点菜或勾选清单，结束前再次核对待传内容。
      } while (owner.room && nextUpload())
      connected = true
      show(owner.room ? '已同步' : '待绑定')
      return true
    } catch (error) {
      connected = false
      reminder = null
      show('同步失败', error.message || '请稍后重试')
      return false
    }
  }

  // 轮询、绑定和提醒操作共用队列，避免慢响应覆盖后一次结果，重复点击复用同一请求。
  let tail = Promise.resolve()
  const active = new Map()
  function enqueue(key, task) {
    if (active.has(key)) return active.get(key)
    const job = tail.then(task)
    active.set(key, job)
    const done = () => { active.delete(key) }
    tail = job.then(done, done)
    return job
  }
  function sync() {
    if (enabled) return enqueue('sync' + JSON.stringify(scope()), synchronize)
    show('仅本机')
    return Promise.resolve(false)
  }

  function run(action, payload) {
    if (!enabled) return Promise.reject(new Error('当前仅保存在本机，请先配置微信云开发'))
    const owner = scope()
    const key = JSON.stringify([action, owner, payload])
    return enqueue(key, async () => {
      check(owner)
      if (store.locked) throw new Error(changed)
      if (action === 'schedule' && payload.room && payload.room !== owner.room) throw new Error(changed)
      const result = await call(action, payload)
      check(owner)
      if (action === 'invite') return { code: result.code, expiresAt: result.expiresAt }
      if (action === 'join' || action === 'leave') {
        if (owner.uid && result.uid !== owner.uid) throw new Error(changed)
        identity(result)
        return { ...result, synced: await synchronize() }
      } else {
        // 操作已经得到明确回执。刷新失败仅报告状态，不重复提交订阅。
        try {
          await refreshNotices(owner)
        } catch (error) {
          check(owner)
          if (result.id && result.state) {
            store.change(draft => {
              const old = draft.notices.find(item => item.id === result.id)
              const at = result.at || (old && old.at) || payload.at
              draft.notices = draft.notices.filter(item => item.id !== result.id)
              if (at) draft.notices.push({ id: result.id, at, state: result.state })
            })
          }
          connected = false
          reminder = null
          show('同步失败', error.message)
        }
      }
      return result
    })
  }

  return {
    enabled,
    get connected() { return connected },
    get reminder() { return reminder },
    sync,
    invite: () => run('invite', {}),
    join: code => run('join', { code: String(code).trim().toUpperCase() }),
    leave: () => run('leave', { room: store.state.room }),
    schedule: item => run('schedule', pick(item, ['id', 'title', 'at', 'room', 'kind', 'updated', 'templateId'])),
    cancel: id => run('cancel', { id })
  }
}

module.exports = { createLink }
