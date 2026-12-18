'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const { createLink } = require('../miniprogram/lib/link')
const { initialize,reminderState,noticeId } = require('../miniprogram/lib/connection')

test('环境与账号匹配后才初始化，模板不一致或触发器过期时不让用户白白授权',()=>{
  const config={appId:'wx_owner',env:'dedicated',templateId:'template'}
  const init=[]
  const wx={getAccountInfoSync:()=>({miniProgram:{appId:'wx_other'}}),cloud:{init:v=>init.push(v)}}
  assert.match(initialize(wx,config).error,/AppID/)
  assert.equal(initialize(wx,{...config,env:''}).env,'')
  assert.equal(init.length,0)
  wx.getAccountInfoSync=()=>({miniProgram:{appId:config.appId}})
  assert.equal(initialize(wx,config).env,config.env)
  assert.deepEqual(init,[{env:config.env,traceUser:false}])
  const now=Date.now()
  const link={enabled:true,connected:true,reminder:{state:'ready',templateId:'other',lastTick:now}}
  assert.equal(reminderState(link,config,now).templateReady,false)
  link.reminder.templateId=config.templateId
  assert.equal(reminderState(link,config,now).templateReady,true)
  assert.equal(reminderState(link,config,now+300000).templateReady,false)
  assert.equal(noticeId({notice:'anniv_ok'}),'anniv_ok')
  assert.equal(noticeId({notice:'event_id&admin=1'}),'')
  assert.equal(noticeId({notice:'gift_x'}),'')
})

const paired = { uid: 'me', room: 'both', partner: 'you' }
const alone = { uid: 'me', room: '', partner: '' }
const buy = (id, updated, done = false) => ({
  id, updated, kind: 'buy', deleted: 0, by: 'me',
  data: { name: '鸡蛋', unit: '枚', qty: 3, done, generated: false }
})

function fixture(t, handler, state = {}, env = 'test') {
  const calls = []
  const reports = []
  const store = {
    state: { ...paired, records: [], pending: {}, cursor: 0, notices: [], ...state },
    change(fn) {
      const draft = structuredClone(this.state)
      fn(draft)
      if (store.failSave) throw Error('存储空间不足')
      this.state = draft
    },
    identity({ uid, room, partner }) {
      if (this.state.uid !== uid || this.state.room !== room) {
        this.state = { uid, room, partner, records: [], cursor: 0, pending: {}, notices: [] }
      }
    }
  }
  const defaults = {
    status: () => ({ ...paired }),
    sync: ({ changes, cursor }) => ({
      current: changes[0], accepted: true, records: [], more: false, cursor: cursor + changes.length
    }),
    notices: () => ({ notices: [] })
  }
  global.wx = { cloud: {
    async callFunction({ name, data }) {
      assert.equal(name, 'together')
      calls.push(structuredClone(data))
      const result = await (handler[data.action] || defaults[data.action])(data)
      return { result: { ok: true, ...result } }
    }
  } }
  t.after(() => { delete global.wx })
  const link = createLink({ env, store, notify: status => reports.push(status) })
  return { link, store, reports, calls, actions: () => calls.map(item => item.action) }
}

test('未配置时保留本机内容，不调用任何云接口', async t => {
  const { link, store, reports, calls } = fixture(t, {}, { records: [buy('a', 1)] }, '')
  const before = structuredClone(store.state)
  assert.equal(link.enabled, false)
  assert.equal(await link.sync(), false)
  await assert.rejects(link.invite(), /仅保存在本机/)
  assert.deepEqual(calls, [])
  assert.deepEqual(store.state, before)
  assert.deepEqual(reports.pop(), { text: '仅本机', busy: false, error: '' })
})

test('并发同步合并，逐条上传，过滤私人记录及共享内容中的私密字段', async t => {
  const recipe = {
    id: 'a', updated: 1, kind: 'recipe', deleted: 0, by: 'me', private: '机密',
    data: { title: '蒸蛋', note: '机密', ingredients: [{ name: '蛋', qty: 2, unit: '枚', note: '机密' }] }
  }
  const gift = { id: 'g', kind: 'gift', updated: 2, data: { name: '机密' } }
  const event = { ...gift, kind: 'event', id: 'e' }
  const { link, calls, store, reports, actions } = fixture(t, {}, {
    records: [recipe, gift, event, buy('b', 3)], pending: { a: 1, b: 3, e: 2, g: 2 }
  })
  assert.deepEqual(await Promise.all([link.sync(), link.sync()]), [true, true])
  assert.deepEqual(actions(), ['status', 'sync', 'sync', 'notices'])
  assert.equal(calls[1].changes.length, 1)
  assert.equal(calls[2].cursor, 1)
  assert.doesNotMatch(JSON.stringify(calls), /机密/)
  assert.equal(store.state.cursor, 2)
  assert.deepEqual(store.state.pending, { e: 2, g: 2 })
  assert.deepEqual(store.state.records[1], gift)
  assert.equal(reports[0].busy, true)
  assert.deepEqual(reports.pop(), { text: '已同步', busy: false, error: '' })
})

test('冰箱和做饭记录双向同步均过滤额外字段，保留照片、来源和逐批用量', async t => {
  const stock = {
    id: 'stock_a', updated: 1, kind: 'stock', deleted: 0, by: 'me',
    data: { name: '鸡蛋', unit: '枚', qty: 0, zone: '冷藏', date: '2027-01-01',
      expires: '2027-01-15', source: 'buy_a', credited: 3 }
  }
  const cook = {
    id: 'cook_a', updated: 2, kind: 'cook', deleted: 0, by: 'me',
    data: { title: '蒸蛋', recipeId: 'recipe_a', date: '2027-01-02', meal: '午餐', chef: 'both',
      owner: 'me', taste: '好吃', note: '下次少放盐', photo: 'data:image/jpeg;base64,YQ==',
      used: [{ stockId: stock.id, name: '鸡蛋', qty: 3, unit: '枚' }] }
  }
  function addPrivate(row) {
    const data = { ...row.data, gift: '机密' }
    if (data.used) data.used = data.used.map(item => ({ ...item, event: '机密' }))
    return { ...row, prefs: '机密', data }
  }
  const { link, store, calls } = fixture(t, {
    sync: ({ changes, cursor }) => ({
      current: addPrivate(changes[0]), records: [], cursor: cursor + 1, more: false
    })
  }, { records: [stock, cook].map(addPrivate), pending: { stock_a: 1, cook_a: 2 } })
  assert.equal(await link.sync(), true)
  const uploads = calls.filter(call => call.action === 'sync')
  assert.deepEqual(uploads.map(call => call.changes), [[stock], [cook]])
  assert.ok(uploads.every(call => call.kitchen === true))
  assert.doesNotMatch(JSON.stringify(calls), /机密/)
  assert.deepEqual(store.state.records, [stock, cook])
  assert.deepEqual(store.state.pending, {})
})

test('分页合并，不漏页，同毫秒以云端为准，删除保留可恢复数据', async t => {
  const remote = { ...buy('a', 3, true), by: 'you' }
  const deleted = { ...buy('b', 4), deleted: 4 }
  const { link, store, calls } = fixture(t, {
    sync: ({ cursor }) => cursor === 0
      ? { current: remote, accepted: false, records: [buy('b', 2)], cursor: 1, more: true }
      : { records: [deleted], cursor: 3, more: false }
  }, { records: [buy('a', 3)], pending: { a: 3 } })
  assert.equal(await link.sync(), true)
  assert.deepEqual(calls[2], { action: 'sync', changes: [], room: 'both', cursor: 1, kitchen: true })
  assert.deepEqual(store.state.records, [remote, deleted])
  assert.deepEqual(store.state.pending, {})
  assert.equal(store.state.cursor, 3)
})

test('请求返回前本地再次修改，旧回执不清除新版本，重试只推新版本', async t => {
  const { link, store, calls } = fixture(t, {
    sync: ({ changes }) => {
      if (changes[0].updated === 1) {
        store.change(draft => {
          draft.records[0] = buy('a', 2, true)
          draft.pending.a = 2
        })
        return { current: changes[0], records: changes, cursor: 1, more: false }
      }
      throw new Error('network')
    }
  }, { records: [buy('a', 1)], pending: { a: 1 } })
  assert.equal(await link.sync(), false)
  assert.equal(calls[2].changes[0].updated, 2)
  assert.deepEqual(store.state.records[0], buy('a', 2, true))
  assert.deepEqual(store.state.pending, { a: 2 })
  assert.equal(store.state.cursor, 1)
})

test('磁盘失败保留游标和已上传版本，重放由云端实际值确认', async t => {
  const { link, store, reports } = fixture(t, {
    sync: () => ({ current: buy('a', 1), accepted: false, cursor: 1, more: false, records: [] })
  }, { records: [buy('a', 1)], pending: { a: 1 } })
  store.failSave = true
  assert.equal(await link.sync(), false)
  assert.equal(store.state.cursor, 0)
  assert.deepEqual(store.state.pending, { a: 1 })
  assert.match(reports.pop().error, /存储空间不足/)
  store.failSave = false
  assert.equal(await link.sync(), true)
  assert.deepEqual(store.state.pending, {})
  assert.equal(store.state.cursor, 1)
})

test('上传过程中换账号，不回写前账号数据，不把待传队列发送到新房间', async t => {
  const other = { uid: 'other', room: 'another', partner: 'any' }
  const { link, store, actions } = fixture(t, {
    sync: () => {
      store.identity(other)
      return { cursor: 1, more: true, records: [buy('x', 1)] }
    }
  }, { records: [buy('a', 1), buy('b', 1)], pending: { a: 1, b: 1 } })
  assert.equal(await link.sync(), false)
  assert.deepEqual(actions(), ['status', 'sync'])
  assert.equal(store.state.uid, other.uid)
  assert.deepEqual(store.state.records, [])
})

test('旧房间在服务端解绑后，轮询不会发送旧记录', async t => {
  const { link, store, actions, reports } = fixture(t, { status: () => alone },
    { records: [buy('a', 1)], pending: { a: 1 } })
  assert.equal(await link.sync(), true)
  assert.deepEqual(actions(), ['status', 'notices'])
  assert.equal(store.state.room, '')
  assert.equal(reports.pop().text, '待绑定')
})

test('邀请码防重、失败可见，成功绑定和解除后同步状态', async t => {
  let status = alone
  const code = 'ABCD1234'
  const { link, actions, store } = fixture(t, {
    status: () => status,
    invite: () => ({ code, expiresAt: 123 }),
    join: data => data.code === code ? (status = paired) : { ok: false, error: '邀请码已过期' },
    leave: data => data.room === paired.room ? (status = alone) : { ok: false, error: '已解绑' }
  }, alone)
  const [first, second] = await Promise.all([link.invite(), link.invite()])
  assert.deepEqual(first, { code, expiresAt: 123 })
  assert.deepEqual(first, second)
  await assert.rejects(link.join('expired'), /邀请码已过期/)
  await link.join(' abcd1234 ')
  assert.equal(store.state.partner, 'you')
  await link.leave()
  assert.equal(store.state.room, '')
  assert.deepEqual(actions(), ['invite', 'join', 'join', 'status', 'sync', 'notices', 'leave', 'status', 'notices'])
})

test('绑定后首次同步失败时不误报成功，重试成功后可读取提醒配置',async t=>{
  let fail=true
  const {link,store}=fixture(t,{
    join:()=>paired,
    status:()=>({...paired,reminder:{state:'ready',lastTick:123}}),
    sync:()=>fail?{ok:false,error:'首次断线'}:{cursor:0,records:[],more:false}
  },alone)
  const result=await link.join('TEST1234')
  assert.equal(store.state.room,paired.room)
  assert.equal(result.synced,false)
  assert.equal(link.connected,false)
  assert.equal(link.reminder,null)
  fail=false
  assert.equal(await link.sync(),true)
  assert.equal(link.connected,true)
  assert.equal(link.reminder.lastTick,123)
})

test('订阅和取消后刷新本人的状态，重复提交合并，拒绝保留旧结果', async t => {
  const item = { title: '周年', at: 100, updated: 1, room: paired.room, kind: 'anniv', id: 'a' }
  let state = 'scheduled'
  const { link, calls, store } = fixture(t, {
    schedule: () => ({ id: item.id, state }),
    cancel: ({ id }) => id === 'a' ? { id, state: (state = 'cancelled') } : { ok: false, error: '已发送' },
    notices: () => ({ notices: [{ id: 'a', state, at: 100 }] })
  })
  await Promise.all([link.schedule({ ...item, note: '机密' }), link.schedule(item)])
  assert.deepEqual(calls[0], { action: 'schedule', ...item })
  assert.equal(calls.length, 2)
  assert.equal(store.state.notices[0].state, 'scheduled')
  await assert.rejects(link.cancel('b'), /已发送/)
  assert.equal(store.state.notices[0].state, 'scheduled')
  await link.cancel('a')
  assert.equal(store.state.notices[0].state, 'cancelled')
})

test('无效记录保留待传且不阻断其他记录和云端下行', async t => {
  const { link, store, reports } = fixture(t, {
    sync: ({ changes }) => changes[0].id === 'bad'
      ? { ok: false, code: 'BAD_RECORD', error: '内容错误' }
      : { accepted: true, current: changes[0], cursor: 2, records: [buy('fromPartner', 5)], more: false }
  }, { records: [buy('bad', 1), buy('b', 1)], pending: { bad: 1, b: 1 } })
  assert.equal(await link.sync(), false)
  assert.match(reports.pop().error, /内容错误/)
  assert.deepEqual(store.state.pending, { bad: 1 })
  assert.equal(store.state.records[2].id, 'fromPartner')
})

test('收到提醒状态前再次勾选，在本轮同步结束前推送新勾选', async t => {
  let read = false
  const { link, store, actions } = fixture(t, {
    notices() {
      if (!read) {
        read = true
        store.change(draft => {
          draft.records = [buy('a', 1, true)]
          draft.pending = { a: 1 }
        })
      }
      return { notices: [] }
    }
  })
  assert.equal(await link.sync(), true)
  assert.deepEqual(store.state.pending, {})
  assert.deepEqual(actions(), ['status', 'sync', 'notices', 'sync', 'notices'])
})

test('超时后旧响应不再修改当前状态，同一动作可以重新发起', async t => {
  let expire
  t.mock.method(global, 'setTimeout', fn => { expire = fn; return 1 })
  let resume
  let first = true
  const { link, store, reports } = fixture(t, {
    status() {
      if (first) {
        first = false
        return new Promise(resolve => { resume = resolve })
      }
      return paired
    }
  })
  const stale = link.sync()
  await new Promise(resolve => setImmediate(resolve))
  expire()
  assert.equal(await stale, false)
  assert.match(reports.pop().error, /超时/)
  assert.equal(await link.sync(), true)
  resume(alone)
  await new Promise(resolve => setImmediate(resolve))
  assert.equal(store.state.room, paired.room)
  assert.equal(reports.pop().text, '已同步')
})

test('排期收到明确成功回执后，状态查询失败仍保留单次订阅，无重复提交', async t => {
  const item = { id: 'e', at: 300, kind: 'event', title: '见面' }
  const receipt = { id: item.id, at: item.at, state: 'scheduled' }
  const { link, actions, store, reports } = fixture(t, {
    schedule: () => receipt,
    notices() { throw Error('network') }
  })
  await assert.rejects(link.schedule({ ...item, room: 'previous' }), /绑定关系已改变/)
  await link.schedule(item)
  assert.deepEqual(actions(), ['schedule', 'notices'])
  assert.deepEqual(store.state.notices, [receipt])
  assert.equal(reports.pop().text, '同步失败')
})
