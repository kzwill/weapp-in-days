'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createService } = require('../cloudfunctions/together/service')
const { NOTICES, RECORDS } = require('../cloudfunctions/together/storage')
const config = require('../cloudfunctions/together/config.json')

// 模拟云数据库文档、条件查询和事务快照。并行写同一文档时从新快照重试。
function memoryDB() {
  const rows = new Map()
  function view(snapshot, writes) {
    return {
      collection(name) {
        const doc = _id => {
          const key = name + '/' + _id
          const get = () => writes.has(key) ? writes.get(key) : snapshot.get(key)
          const set = async ({ data }) => {
            assert.equal(data._id, undefined)
            writes.set(key, { ...structuredClone(data), _id })
          }
          return {
            get: async () => ({ data: structuredClone(get() || null) }),
            set,
            remove: async () => { writes.set(key, null) },
            update: async ({ data }) => {
              assert.ok(get())
              const { _id, ...fields } = get()
              return set({ data: { ...fields, ...data } })
            }
          }
        }
        return {
          doc,
          where(filter) {
            assert.equal(writes, rows, '云事务不能执行批量查询')
            const match = row => Object.entries(filter).every(([key, expected]) =>
              typeof expected === 'function' ? expected(row[key]) : expected === row[key])
            let data = Array.from(rows).filter(([key, row]) =>
              row && key.startsWith(name + '/') && match(row)).map(([, row]) => row)
            return {
              orderBy(field, direction) {
                const sign = direction === 'asc' ? 1 : -1
                data.sort((a, b) => a[field] > b[field] ? sign : -sign)
                return this
              },
              skip(count) { data = data.slice(count); return this },
              limit(count) { data = data.slice(0, count); return this },
              get: async () => ({ data: structuredClone(data) }),
              update: async patch => {
                for (const item of data) await doc(item._id).update(patch)
              }
            }
          }
        }
      }
    }
  }
  return {
    ...view(rows, rows),
    command: { gt: x => v => v > x, lte: x => v => v <= x },
    async runTransaction(callback) {
      for (let attempt = 0; attempt < 3; attempt++) {
        const snapshot = new Map(rows)
        const writes = new Map()
        const result = await callback(view(snapshot, writes))
        if (Array.from(writes.keys()).some(k => snapshot.get(k) !== rows.get(k))) continue
        for (const [k, v] of writes) rows.set(k, v)
        return result
      }
      throw Error('transaction conflict')
    }
  }
}

const START = Date.UTC(2027, 0, 1, 23, 59)
const AT = START + 60000
const ENV = { REMINDER_TEMPLATE_ID: 'test_template_id' }
const due = { id: 'event_task1', title: '私人日程', kind: 'event', at: AT, templateId: ENV.REMINDER_TEMPLATE_ID }
const shared = { id: 'anniv_day1', title: '纪念日', date: '2027-01-02', calendar: 'solar', repeat: 'year', love: true }
const anniversary = timestamp => {
  const { id, ...data } = shared
  return { id, kind: 'anniv', data, updated: timestamp, deleted: 0 }
}
const groceries = (id, updated = START, done = false) => ({
  id: 'buy_' + id, kind: 'buy', by: 'forged', data: { name: '番茄', qty: 2, unit: '只', done, day: '2027-01-01', generated: true },
  updated, deleted: 0
})
const stock = {
  id: 'stock_egg', kind: 'stock', updated: START, deleted: 0, by: 'forged',
  data: { name: '鸡蛋', qty: 3, unit: '个', zone: '冷藏', date: '2027-01-01',
    expires: '2027-01-15', source: 'buy_egg', credited: 3 }
}
const cook = {
  id: 'cook_egg', kind: 'cook', updated: START, deleted: 0, by: 'forged',
  data: { title: '番茄炒蛋', recipeId: 'recipe_seed0', date: '2027-01-02', meal: '晚餐',
    chef: 'both', owner: 'a', taste: '好吃', note: '少油', photo: 'data:image/jpeg;base64,YQ==',
    used: [{ stockId: stock.id, name: '鸡蛋', qty: 3, unit: '个' }] }
}

function fixture({ send, env = ENV } = {}) {
  const db = memoryDB()
  const sent = []
  let now = START
  const run = createService({
    db, env, clock: () => now,
    send: async payload => {
      sent.push(payload)
      return send ? send(payload) : { errCode: 0 }
    }
  })
  const call = (openid, action, input = {}) => run({ ...input, action },
    { APPID: 'wx_test', OPENID: openid, SOURCE: 'wx_client' })
  const pair = async (a = 'a', b = 'b') => {
    const { code } = await call(a, 'invite')
    const result = await call(b, 'join', { code })
    assert.equal(result.ok, true)
    return result.room
  }
  return {
    db, call, pair, sent, run,
    clock: value => { now = value },
    tick: () => run({ Type: 'Timer' }, { SOURCE: 'wx_trigger' }),
    sync: (uid, room, change, cursor = 0) => call(uid, 'sync', { room, cursor, kitchen: true, changes: change ? [change] : [] }),
    states: async who => (await call(who, 'notices')).notices.map(n => n.state)
  }
}

test('仅用微信上下文确认身份，普通调用不能伪装定时器', async () => {
  const { run, call } = fixture()
  assert.deepEqual(config.permissions.openapi, ['subscribeMessage.send'])
  assert.equal(config.triggers[0].config, '0 * * * * * *')
  assert.equal((await run({ OPENID: 'a', action: 'status' }, {})).code, 'LOGIN')
  assert.equal((await run({ action: 'status' }, { OPENID: 'a', APPID: 'x', SOURCE: 'wx_http' })).code, 'LOGIN')
  assert.equal((await call('a', 'tick', { Type: 'Timer', SOURCE: 'wx_trigger' })).code, 'INVALID')
  const me = await call('a', 'status', { OPENID: 'b' })
  assert.match(me.uid, /^[a-f0-9]{32}$/)
  assert.equal(me.room, '')
  assert.notEqual(me.uid, (await call('b', 'status')).uid)
})

test('身份与提醒预检拒绝错 AppID、未运行或停滞的定时器、错模板，普通调用不能伪造运行状态', async () => {
  const { run, call, clock, tick, sent } = fixture({ env: { ...ENV, APP_ID: 'wx_test' } })
  assert.equal((await run({action:'status'},{SOURCE:'wx_client',OPENID:'a',APPID:'other'})).code,'APP_MISMATCH')
  assert.equal((await call('a','status')).reminder.state,'waiting')
  assert.equal((await call('a','schedule',due)).code,'TIMER_INACTIVE')
  await call('a','dispatch',{Type:'Timer',SOURCE:'wx_trigger'})
  assert.equal((await call('a','status')).reminder.state,'waiting')
  await run({Type:'Timer'},{SOURCE:'wx_trigger',OPENID:'stale-from-previous-call'})
  assert.equal((await call('a','status')).reminder.state,'ready')
  assert.equal((await call('a','schedule',{...due,templateId:'wrong'})).code,'TEMPLATE_CHANGED')
  clock(START+300000)
  assert.equal((await call('a','status')).reminder.state,'stale')
  assert.equal((await call('a','schedule',{...due,at:AT+300000})).code,'TIMER_INACTIVE')
  await tick()
  assert.equal((await call('a','status')).reminder.state,'ready')
  assert.equal(sent.length,0)
})

test('绑定前订阅的纪念日首次上传后随伴侣改期失效，禁止绕过共享空间重新订阅', async () => {
  const { call,tick,pair,sync,states,sent,clock }=fixture()
  await tick()
  const task={...due,id:shared.id,kind:'anniv',updated:START}
  assert.equal((await call('a','schedule',task)).state,'scheduled')
  const room=await pair()
  await sync('a',room,anniversary(START))
  assert.deepEqual(await states('a'),['scheduled'])
  assert.equal((await call('a','schedule',task)).code,'RESYNC')
  await sync('b',room,anniversary(START+1))
  assert.deepEqual(await states('a'),['cancelled'])
  clock(AT)
  await tick()
  assert.equal(sent.length,0)
})

test('邀请码有效期十分钟，不允许自绑或重复使用，竞争邀请仅一人成功', async () => {
  const { call, clock } = fixture()
  const previous = await call('a', 'invite')
  const active = await call('a', 'invite')
  assert.match(active.code, /^[A-HJ-NP-Z2-9]{8}$/)
  assert.equal(active.expiresAt, START + 600000)
  assert.equal((await call('b', 'join', { code: previous.code })).code, 'BAD_CODE')
  assert.equal((await call('a', 'join', { code: active.code })).code, 'SELF')
  clock(active.expiresAt)
  assert.equal((await call('b', 'join', { code: active.code })).code, 'BAD_CODE')
  const { code } = await call('a', 'invite')
  const contestants = await Promise.all(['b', 'c'].map(user => call(user, 'join', { code: code.toLowerCase() })))
  assert.equal(contestants.filter(r => r.ok).length, 1)
  const winner = contestants.find(r => r.ok)
  const inviter = await call('a', 'status')
  assert.equal(inviter.partner, winner.uid)
  assert.equal(winner.partner, inviter.uid)
  assert.equal(inviter.room, winner.room)
  assert.equal((await call('d', 'join', { code })).code, 'BAD_CODE')
  assert.equal((await call('a', 'invite')).code, 'PAIRED')
})

test('房间权限跨请求校验，解绑同时失效，重新绑定无旧空间数据', async () => {
  const { call, pair, sync } = fixture()
  const inviteB = await call('b', 'invite')
  const room = await pair()
  assert.equal((await call('c', 'join', { code: inviteB.code })).code, 'BAD_CODE')
  assert.equal((await sync('a', room, groceries('x'))).accepted, true)
  assert.equal((await sync('c', room)).code, 'ROOM_CHANGED')
  assert.equal((await sync('c', room, groceries('x'))).code, 'ROOM_CHANGED')
  assert.equal((await call('c', 'leave', { room })).code, 'ROOM_CHANGED')
  assert.equal((await call('b', 'leave', { room })).ok, true)
  assert.equal((await call('a', 'status')).room, '')
  assert.equal((await call('b', 'status')).room, '')
  assert.equal((await sync('a', room)).code, 'ROOM_CHANGED')
  const second = await pair('a', 'c')
  assert.notEqual(room, second)
  assert.equal((await call('a', 'leave', { room })).code, 'ROOM_CHANGED')
  assert.equal((await sync('a', second)).records.length, 0)
})

test('共享字段白名单拒绝私密、畸形数据和超大图片，禁止客户端伪造提交人', async () => {
  const { pair, call, sync } = fixture()
  const room = await pair()
  const record = groceries('first')
  for (const kind of ['event', 'gift', 'fav', 'constructor', 'toString']) {
    assert.equal((await sync('a', room, { ...record, kind })).code, 'PRIVATE')
  }
  assert.equal((await sync('a', room, { ...record, id: '__proto__' })).ok, false)
  assert.equal((await sync('a', room, { ...record, data: { ...record.data, phone: 'private' } })).code, 'BAD_RECORD')
  assert.equal((await sync('a', room, groceries('future', START + 3600000))).code, 'CLOCK')
  const data = {
    title: '番茄炒蛋', type: 'home', meal: 'lunch', minutes: 15,
    photo: 'data:image/jpeg;base64,' + 'YQ==', ingredients: [{ name: '鸡蛋', qty: 2, unit: '个' }], steps: '打散'
  }
  const recipe = { ...record, id: 'recipe_dish', kind: 'recipe', data }
  assert.equal((await sync('a', room, { ...recipe, data: { ...data, photo: data.photo + 'x'.repeat(96000) } })).ok, false)
  assert.equal((await sync('a', room, { ...recipe, data: { ...data, ingredients: [{ ...data.ingredients[0], gift: {} }] } })).ok, false)
  const created = await sync('a', room, recipe)
  assert.equal(created.current.by, (await call('a', 'status')).uid)
  assert.equal((await sync('b', room, { ...record, id: 'gift_private' })).code, 'BAD_RECORD')
  const order = { ...record, id: 'order_1', kind: 'order', data: { day: '2027-01-01', recipeId: recipe.id, title: '番茄炒蛋', owner: 'a' } }
  assert.equal((await sync('b', room, order)).accepted, true)
  assert.equal((await sync('a', room)).records.length, 2)
})

test('双方可共享冰箱和做饭记录，第三人无法读写，重放不重复记账或恢复已删记录', async () => {
  const { pair, call, sync } = fixture()
  const room = await pair()
  for (const [writer, reader, row] of [['a', 'b', stock], ['b', 'a', cook]]) {
    const saved = await sync(writer, room, row)
    assert.deepEqual(saved.current, { ...row, by: (await call(writer, 'status')).uid })
    const replay = await sync(writer, room, row, saved.cursor)
    assert.equal(replay.accepted, false)
    assert.equal(replay.cursor, saved.cursor)
    assert.deepEqual(replay.records, [])
    assert.equal((await sync('c', room, row)).code, 'ROOM_CHANGED')
    assert.deepEqual((await sync(reader, room)).records.at(-1), saved.current)
  }
  assert.equal((await sync('c', room)).code, 'ROOM_CHANGED')
  const empty = { ...stock, updated: AT, data: { ...stock.data, qty: 0 } }
  assert.equal((await sync('b', room, empty)).accepted, true)
  assert.equal((await sync('a', room, stock)).current.data.qty, 0)
  const deleted = await sync('a', room, { ...cook, data: {}, deleted: AT, updated: AT })
  assert.deepEqual(deleted.current.data, cook.data)
  assert.equal((await sync('b', room, cook)).current.deleted, AT)
  assert.equal((await sync('a', room)).cursor, 4)
})

test('旧版客户端可跨过整页冰箱和做饭记录，继续同步原有清单', async () => {
  const { pair, call, sync } = fixture()
  const room = await pair()
  for (const row of [stock, cook, { ...stock, id: 'stock_b' }, { ...cook, id: 'cook_b' }, groceries('after')]) {
    assert.equal((await sync('a', room, row)).accepted, true)
  }
  const ids = []
  let cursor = 0
  let more = true
  while (more) {
    const page = await call('b', 'sync', { room, cursor })
    assert.ok(page.cursor > cursor && page.cursor <= 5)
    ids.push(...page.records.map(row => row.id))
    cursor = page.cursor
    more = page.more
  }
  assert.deepEqual(ids, ['buy_after'])
  assert.equal(cursor, 5)
  assert.deepEqual((await sync('b', room)).records.map(row => row.kind), ['stock', 'cook', 'stock', 'cook'])
})

test('冰箱、做饭记录及每条用量要求所有字段，拒绝私密字段、非法值和重复批次', async () => {
  const { pair, sync } = fixture()
  const room = await pair()
  const used = cook.data.used[0]
  const missing = data => Object.keys(data).map(key => {
    const partial = { ...data }
    delete partial[key]
    return partial
  })
  const invalid = async (row, data) => {
    const result = await sync('a', room, { ...row, data })
    assert.equal(result.code, 'BAD_RECORD', row.kind + ' 字段校验失败')
  }
  for (const row of [stock, cook]) {
    for (const data of missing(row.data)) await invalid(row, data)
    await invalid(row, { ...row.data, gift: '私人礼金' })
  }
  for (const patch of [
    { name: ' ' }, { name: '蛋'.repeat(41) }, { qty: -1 }, { qty: '1' }, { qty: 1e9 + 1 },
    { unit: '克'.repeat(13) }, { zone: '厨房' }, { date: '2027-02-29' }, { date: '0999-01-01' }, { expires: '2027-04-31' },
    { source: 'gift_x' }, { source: 'buy_!' }, { source: '' }, { credited: -1 }, { credited: Infinity },
    { credited: 1e9 + 1 }, { credited: '3' }
  ]) await invalid(stock, { ...stock.data, ...patch })
  for (const patch of [
    { title: ' ' }, { title: '菜'.repeat(61) }, { recipeId: 'event_a' }, { recipeId: 'recipe_?' },
    { date: '2027-1-1' }, { meal: '夜宵' }, { chef: 'everyone' }, { owner: '__proto__' },
    { taste: '不错' }, { note: '字'.repeat(301) }, { photo: '/assets/food0.jpg' },
    { photo: 'data:image/jpeg;base64,!' }, { photo: 'data:image/jpeg;base64,'.padEnd(96001, 'A') },
    { used: {} }, { used: [null] }, { used: [used, used] },
    { used: Array.from({ length: 61 }, (_, i) => ({ ...used, stockId: 'stock_' + i })) }
  ]) await invalid(cook, { ...cook.data, ...patch })
  for (const item of missing(used)) await invalid(cook, { ...cook.data, used: [item] })
  for (const patch of [
    { event: '私人日程' }, { stockId: 'gift_x' }, { stockId: 'stock_!' }, { name: '' },
    { name: '蛋'.repeat(41) }, { qty: 0 }, { qty: -1 }, { qty: 1e9 + 1 }, { qty: '2' }, { unit: null }
  ]) await invalid(cook, { ...cook.data, used: [{ ...used, ...patch }] })
  assert.equal((await sync('b', room)).cursor, 0)
})

test('手填库存、空白可选值、60 条用量可同步，整条记录仍按 125000 字节限额校验', async () => {
  const { pair, sync } = fixture()
  const room = await pair()
  const manual = { ...stock.data, qty: 1e9, unit: '', expires: '', zone: '常温', source: '', credited: 0 }
  assert.equal((await sync('a', room, { ...stock, data: manual })).accepted, true)
  const simple = { ...cook.data, recipeId: '', owner: '', photo: '', taste: '', note: '', used: [] }
  assert.equal((await sync('a', room, { ...cook, data: simple })).accepted, true)
  const photo = 'data:image/jpeg;base64,'.padEnd(96000, 'A')
  const used = Array.from({ length: 60 }, (_, i) => ({
    stockId: 'stock_' + String(i).padStart(94, '0'), name: '蛋'.repeat(40), unit: '', qty: 1e9
  }))
  const large = { ...cook, updated: AT, data: { ...simple, photo, used, note: '字'.repeat(300) } }
  assert.equal((await sync('a', room, large)).accepted, true)
  // 控制字符在 JSON 内转义后占用更多字节，单个字段都未超限。
  const escaped = used.map(item => ({ ...item, name: '\u0001'.repeat(40), unit: '\u0001'.repeat(12) }))
  const tooLarge = { ...large, data: { ...large.data, used: escaped, note: '\u0001'.repeat(300) } }
  assert.ok(Buffer.byteLength(JSON.stringify(tooLarge)) > 125000)
  assert.equal((await sync('a', room, tooLarge)).code, 'TOO_LARGE')
})

test('分页补拉按服务端提交顺序，离线更改、同毫秒冲突与删除重放不丢记录', async () => {
  const { db, pair, sync } = fixture()
  const room = await pair()
  for (let i = 0; i < 10; i++) await sync('a', room, groceries('item' + i, START - i))
  const page = await sync('b', room)
  assert.equal(page.records.length, 4)
  assert.equal(page.cursor, 4)
  assert.equal(page.more, true)
  await Promise.all([sync('a', room, groceries('item0', START + 1, true)), sync('b', room, groceries('item1', START + 1, true))])
  const all = new Map(page.records.map(r => [r.id, r]))
  let cursor = page.cursor
  let more = true
  while (more) {
    const batch = await sync('b', room, null, cursor)
    assert.ok(batch.cursor > cursor)
    batch.records.forEach(r => all.set(r.id, r))
    cursor = batch.cursor
    more = batch.more
  }
  assert.equal(cursor, 12)
  assert.equal(all.size, 10)
  assert.equal(all.get('buy_item0').data.done, true)
  assert.equal(all.get('buy_item1').data.done, true)
  const change = groceries('item0', START + 2)
  const race = await Promise.all([sync('a', room, change), sync('b', room, { ...change, data: { ...change.data, done: true } })])
  assert.equal(race.filter(r => r.accepted).length, 1)
  assert.deepEqual(race[0].current, race[1].current)
  const tombstone = { ...change, data: {}, deleted: AT, updated: AT }
  await sync('a', room, tombstone)
  const replay = await sync('b', room, change)
  assert.equal(replay.accepted, false)
  assert.equal(replay.current.deleted, AT)
  assert.equal(replay.current.data.name, '番茄')
  assert.equal((await sync('a', room, null, 13)).records[0].deleted, AT)
  assert.equal((await db.collection(RECORDS).where({ room }).get()).data.length, 10)
})

test('未配置、时间已过及无效的共享来源不标记成功；调用方无法冒用他人身份', async () => {
  const missing = fixture({ env: {} })
  assert.equal((await missing.call('a', 'schedule', due)).code, 'NOT_CONFIGURED')
  const { pair, call, states, tick } = fixture()
  await tick()
  assert.equal((await call('a', 'schedule', { ...due, at: START })).code, 'PAST')
  const room = await pair()
  assert.equal((await call('b', 'schedule', { ...due, room, kind: 'anniv' })).code, 'RESYNC')
  assert.equal((await call('x', 'schedule', { ...due, room, kind: 'anniv' })).code, 'ROOM_CHANGED')
  assert.equal((await call('a', 'schedule', { ...due, touser: 'b' })).state, 'scheduled')
  assert.deepEqual(await states('b'), [])
  await call('b', 'cancel', { id: due.id })
  assert.deepEqual(await states('a'), ['scheduled'])
})

test('重复调度只发送一次，使用平台身份、体验版、北京时间，终态清理原始信息', async () => {
  const { db, call, tick, sent, clock } = fixture()
  await tick()
  await call('a', 'schedule', due)
  await call('a', 'schedule', { ...due, openid: 'b', title: '不应出现在通知中的名称' })
  await tick()
  assert.equal(sent.length, 0)
  clock(AT)
  await Promise.all([tick(), tick(), tick()])
  await tick()
  assert.deepEqual(sent, [{
    touser: 'a', page: 'pages/index/index?notice=event_task1', miniprogramState: 'trial', templateId: ENV.REMINDER_TEMPLATE_ID,
    data: { thing1: { value: '私人日程' }, time2: { value: '2027-01-02 08:00' } }
  }])
  assert.deepEqual((await call('a', 'notices')).notices, [{ id: due.id, at: AT, state: 'sent' }])
  const [job] = (await db.collection(NOTICES).where({}).get()).data
  assert.equal(job.openid, undefined)
  assert.equal(job.title, undefined)
})

test('双方独立订阅，改期撤销双方旧计划，解绑不影响私人日程', async () => {
  const { pair, sync, call, clock, tick, sent, states } = fixture()
  await tick()
  const room = await pair()
  const task = { ...due, room, id: shared.id, kind: 'anniv' }
  await sync('a', room, anniversary(START))
  await call('a', 'schedule', task)
  await call('b', 'schedule', task)
  await call('b', 'cancel', { id: shared.id })
  assert.deepEqual(await states('a'), ['scheduled'])
  assert.deepEqual(await states('b'), ['cancelled'])
  await call('b', 'schedule', task)
  await sync('b', room, anniversary(START + 1))
  assert.deepEqual(await states('a'), ['cancelled'])
  assert.deepEqual(await states('b'), ['cancelled'])
  assert.equal((await call('a', 'schedule', { ...task, updated: START })).code, 'RESYNC')
  await call('a', 'schedule', task)
  await call('b', 'schedule', due)
  await call('a', 'leave', { room })
  clock(AT)
  await tick()
  assert.equal(sent.length, 1)
  assert.equal(sent[0].touser, 'b')
  assert.deepEqual(await states('a'), ['cancelled'])
})

test('改期、超期、明确拒绝和网络结果未知均不会重复发出', async () => {
  const { call, clock, tick, sent, states } = fixture({
    send: async msg => {
      if (msg.touser === 'a') return { errCode: 43101 }
      throw Error('timeout')
    }
  })
  await tick()
  for (const uid of ['a', 'b', 'c']) await call(uid, 'schedule', due)
  await call('c', 'schedule', { ...due, at: AT + 60000 })
  clock(AT)
  await tick()
  assert.deepEqual(await states('a'), ['failed'])
  assert.deepEqual(await states('b'), ['unknown'])
  assert.deepEqual(await states('c'), ['scheduled'])
  clock(AT + 20 * 60000)
  await tick()
  assert.deepEqual(await states('c'), ['expired'])
  assert.equal(sent.length, 2)
})

test('发送后回执超时标记未知，晚到的旧回执不能覆盖新计划', async () => {
  let resolveSend
  const { call, tick, clock, states, sent } = fixture({ send: () => new Promise(resolve => { resolveSend = resolve }) })
  await tick()
  await call('a', 'schedule', due)
  clock(AT)
  const hanging = tick()
  await new Promise(resolve => setImmediate(resolve))
  assert.deepEqual(await states('a'), ['sending'])
  assert.equal((await call('a', 'cancel', { id: due.id })).code, 'SENDING')
  clock(AT + 6 * 60000)
  await tick()
  assert.deepEqual(await states('a'), ['unknown'])
  await call('a', 'schedule', { ...due, at: AT + 3600000 })
  resolveSend({ errCode: 0 })
  await hanging
  assert.deepEqual(await states('a'), ['scheduled'])
  assert.equal(sent.length, 1)
})

function phones(t) {
  const { AsyncLocalStorage } = require('node:async_hooks')
  const { createLink } = require('../miniprogram/lib/link')
  const { createStore, put } = require('../miniprogram/lib/store')
  const { run, clock } = fixture()
  clock(Date.now())
  const session = new AsyncLocalStorage()
  global.wx = { cloud: { async callFunction({ name, data }) {
    assert.equal(name, 'together')
    return { result: await run(data, { SOURCE: 'wx_client', APPID: 'app', OPENID: session.getStore() }) }
  } } }
  t.after(() => { delete global.wx })
  return function phone(openid, files = new Map()) {
    const store = createStore({
      getStorageSync: name => files.get(name),
      setStorageSync: (name, value) => files.set(name, value),
      removeStorageSync: name => files.delete(name)
    })
    const link = createLink({ env: 'test', store })
    return {
      store,
      async sync() { assert.equal(await session.run(openid, link.sync), true) },
      async call(action, ...args) { return session.run(openid, link[action], ...args) },
      save: (type, data, id) => store.change(d => put(d, type, data, id)),
      rows: kind => store.state.records.filter(r => r.kind === kind)
    }
  }
}

test('小程序入口到云函数：未就绪不弹授权，拒绝不排期，同意后可取消，私密通知点开直达且不覆盖表单', async t=>{
  const {put}=require('../miniprogram/lib/store')
  const D=require('../miniprogram/lib/dates')
  const config=require('../miniprogram/config')
  const before={...config}
  const {run,clock,tick,sent}=fixture()
  const now=Date.now()
  clock(now)
  const app={},toasts=[],calls=[],disk=new Map()
  let page,approval='reject',requests=0,init
  t.after(()=>{
    if (page) page.onUnload()
    Object.assign(config,before)
    for(const k of ['App','Page','getApp','wx']) delete global[k]
  })
  Object.assign(config,{appId:'wx_test',env:'env_for_test',templateId:ENV.REMINDER_TEMPLATE_ID})
  global.App=def=>Object.assign(app,def)
  global.Page=def=>{ page=def }
  global.getApp=()=>app
  global.wx={
    getWindowInfo:()=>({windowWidth:375,windowHeight:815,statusBarHeight:32}),
    getAccountInfoSync:()=>({miniProgram:{appId:'wx_test'}}),
    getStorageSync:k=>disk.get(k),setStorageSync:(k,v)=>disk.set(k,v),removeStorageSync:k=>disk.delete(k),
    pageScrollTo:()=>{},showToast:({title})=>toasts.push(title),
    requestSubscribeMessage:({tmplIds,success})=>{
      requests++
      assert.deepEqual(tmplIds,[ENV.REMINDER_TEMPLATE_ID])
      success({[tmplIds[0]]:approval})
    },
    cloud:{init:opts=>{init=opts},async callFunction({name,config:scope,data}){
      assert.equal(name,'together')
      assert.equal(scope.env,'env_for_test')
      calls.push(data)
      return {result:await run(data,{OPENID:'owner',APPID:'wx_test',SOURCE:'wx_client'})}
    }}
  }
  require('../miniprogram/app')
  app.onLaunch()
  assert.deepEqual(init,{env:'env_for_test',traceUser:false})
  require('../miniprogram/pages/index/index')
  page.setData=(changes,callback)=>{Object.assign(page.data,changes);if(callback)callback()}
  page.onLoad()
  await page.link.sync()
  assert.equal(page.data.connected,true)
  assert.equal(page.data.templateReady,false)
  const id=page.store.change(d=>put(d,'event',{title:'私人备注不要上传',calendar:'solar',repeat:'none',
    note:'这是本机内容',date:D.shift(D.today(),1)}))
  page.changePage('day',{focus:id})
  await page.subscribe()
  assert.equal(requests,0)
  await tick()
  await page.link.sync()
  assert.equal(page.data.templateReady,true)
  await page.subscribe()
  assert.equal(requests,1)
  assert.equal(calls.filter(c=>c.action==='schedule').length,0)
  approval='accept'
  await Promise.all([page.subscribe(),page.subscribe()])
  assert.equal(requests,2)
  assert.equal(page.data.event.active,true)
  assert.equal(calls.filter(c=>c.action==='schedule').length,1)
  assert.doesNotMatch(JSON.stringify(calls),/私人备注不要上传|这是本机内容/)
  await page.cancelNotice()
  assert.equal(page.data.event.active,false)
  assert.equal(page.data.event.notice,'已取消微信提醒')
  await page.subscribe()
  const at=page.data.event.at
  clock(at)
  await tick()
  assert.equal(sent.length,1)
  assert.equal(sent[0].page,'pages/index/index?notice='+id)
  await page.cancelNotice()
  assert.match(toasts.at(-1),/已发送/)
  page.rootPage('home')
  app.onShow({query:{notice:id}})
  page.onShow()
  await page.link.sync()
  assert.equal(page.data.route,'day')
  assert.equal(page.data.event.title,'私人备注不要上传')
  assert.equal(page.data.event.notice,'微信已发送')
  page.rootPage('kitchen')
  page.changePage('recipe',{dirty:true,form:{title:'未保存'}})
  app.onShow({query:{notice:id}})
  page.onShow()
  await page.link.sync()
  assert.equal(page.data.form.title,'未保存')
})

test('首次绑定共享已有库存和做饭记录，旧版升级补拉，换绑后旧照片及用料仅留在归档', async t => {
  const phone = phones(t)
  const files = new Map()
  const a = phone('a')
  const b = phone('b', files)
  a.save('stock', stock.data, stock.id)
  b.save('cook', { ...cook.data, owner: '' }, cook.id)
  await b.call('join', (await a.call('invite')).code)
  await a.sync()
  await b.sync()
  assert.deepEqual(b.rows('stock')[0].data, stock.data)
  assert.deepEqual(a.rows('cook')[0].data, { ...cook.data, owner: b.store.state.uid })

  // 模拟旧客户端已读到最后一页，但没有保存未知种类。
  assert.ok(b.store.state.cursor > 0)
  b.store.change(draft => {
    delete draft.kitchenVersion
    draft.records = draft.records.filter(row => !['stock', 'cook'].includes(row.kind))
  })
  const updated = phone('b', files)
  assert.equal(updated.store.state.cursor, 0)
  await updated.sync()
  assert.equal(phone('b', files).store.state.cursor, a.store.state.cursor)
  for (const kind of ['stock', 'cook']) assert.deepEqual(updated.rows(kind), a.rows(kind))

  await a.call('leave')
  await updated.sync()
  const c = phone('c')
  await c.call('join', (await updated.call('invite')).code)
  await updated.sync()
  await c.sync()
  const archived = updated.store.state.archives[0].records
  for (const kind of ['stock', 'cook']) {
    assert.deepEqual(archived.filter(r => r.kind === kind), a.rows(kind))
    assert.deepEqual(updated.rows(kind), [])
    assert.deepEqual(c.rows(kind), [])
  }
})

test('两台手机使用真实本地存储、同步和备份代码，模拟微信传输与云数据库', async t => {
  const { backup, readBackup, restore } = require('../miniprogram/lib/store')
  const kitchen = require('../miniprogram/lib/kitchen')
  const phone = phones(t)
  const a = phone('a')
  const b = phone('b')
  await a.sync()
  await b.sync()
  const invite = await a.call('invite')
  await b.call('join', invite.code)
  await a.sync()
  const day = '2027-01-02'
  const recipe = a.rows('recipe')[0]
  a.save('recipe', { ...recipe.data, title: '改良番茄炒蛋' }, recipe.id)
  a.store.change(d => kitchen.order(d, day, [recipe.id]))
  b.store.change(d => kitchen.order(d, day, [b.rows('recipe')[8].id]))
  a.save('gift', { person: 'A 的私密往来', reason: '婚宴', date: day, cents: 99900, direction: 'out', note: '', item: '' })
  a.save('event', { title: '给她挑礼物', date: day, calendar: 'solar', repeat: 'none' })
  const anniv = a.save('anniv', anniversary(START).data)
  await Promise.all([a.sync(), b.sync()])
  await Promise.all([a.sync(), b.sync()])
  assert.equal(b.rows('recipe')[0].data.title, '改良番茄炒蛋')
  assert.equal(b.rows('order').length, 2)
  assert.equal(a.rows('order').length, 2)
  assert.equal(b.rows('anniv')[0].id, anniv)
  assert.doesNotMatch(backup(b.store.state), /私密往来|挑礼物/)
  a.store.change(d => kitchen.generate(d, day))
  await a.sync()
  await b.sync()
  const count = a.rows('buy').length
  assert.equal(kitchen.grouped(b.rows('buy')).find(item => item.name === '番茄').qty, 4)
  for (const [client, name] of [[a, '鸡蛋'], [b, '番茄']]) {
    const row = kitchen.grouped(client.rows('buy')).find(item => item.name === name)
    client.store.change(d => kitchen.updateGroup(d, row.ids, true))
  }
  await Promise.all([a.sync(), b.sync()])
  await Promise.all([a.sync(), b.sync()])
  for (const client of [a, b]) {
    assert.equal(client.rows('buy').filter(item => item.data.done).length, 2)
    assert.deepEqual(client.store.state.pending, {})
  }
  const copy = phone('a')
  await copy.sync()
  const imported = readBackup(backup(a.store.state), copy.store.state)
  copy.store.change(draft => restore(draft, imported))
  await copy.sync()
  assert.equal(copy.rows('gift').length, 1)
  assert.equal(copy.rows('order').length, 2)
  assert.equal(copy.rows('buy').length, count)
  await copy.call('leave')
  await b.sync()
  assert.equal(b.store.state.room, '')
  assert.equal(b.rows('order').length, 2)
  const c = phone('c')
  await c.sync()
  const fresh = await b.call('invite')
  await c.call('join', fresh.code)
  await b.sync()
  await c.sync()
  assert.equal(c.rows('order').length, 0)
  assert.equal(b.store.state.archives.length, 1)
})
