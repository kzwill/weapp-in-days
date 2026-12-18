'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { setup, check } = require('../tools/cloud-setup')

const testId = 'touristappid'
const appId = 'wx123456789abcdef0'
const env = 'cloud1-test-12345'
const template = 'example_subscription_template_0000000000000'
const project = 'project.config.json'
const client = 'miniprogram/config.js'
const server = 'cloudfunctions/together/settings.json'
const privateFile = 'project.private.config.json'

function fixture(t) {
  const tmp = path.resolve(os.tmpdir())
  const root = fs.mkdtempSync(path.join(tmp, 'wx-接入 测试-'))
  t.after(() => {
    if (path.dirname(root) === tmp && path.basename(root).startsWith('wx-接入 测试-')) {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
  function write(name, data) {
    const target = path.join(root, name)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, data)
  }
  write(project, '\uFEFF{ "appid": "' + testId + '", "setting": {"es6":true}, "description":"项目" }\r\n')
  write(privateFile, '不得读取或覆盖这里')
  write(client, "// 仅本机\nmodule.exports = { env: '', templateId: '', appId: '' }\n")
  write(server, JSON.stringify({ APP_ID: '', REMINDER_TEMPLATE_ID: '', REMINDER_TITLE_KEY: 'thing1',
    REMINDER_TIME_KEY: 'time2', MINIPROGRAM_STATE: 'trial' }))
  const lines = []
  const read = name => fs.readFileSync(path.join(root, name), 'utf8')
  return {
    root, read, write, lines,
    inspect: () => check(root, text => lines.push(text)),
    run: (...answers) => setup(root, async prompt => {
      lines.push(prompt)
      assert.ok(answers.length, '出现意外问题 ' + prompt)
      return answers.shift()
    }, text => lines.push(text)),
    config: () => JSON.parse(read(client).split('module.exports = ')[1]),
    settings: () => JSON.parse(read(server)),
    snapshot: () => [project, client, server, privateFile].map(read),
    backups: () => {
      const dir = path.join(root, '.cache/cloud-setup')
      return fs.existsSync(dir) ? fs.readdirSync(dir).map(id => path.join(dir, id)) : []
    }
  }
}

test('只读检查说明当前测试号限制，不允许开启云，不创建文件', async t => {
  const f = fixture(t)
  const before = f.snapshot()
  f.inspect()
  assert.match(f.lines.join(' '), /测试号.*本机/)
  await f.run('')
  await assert.rejects(f.run(testId), /测试号/)
  await f.run(appId, env, '', '')
  assert.deepEqual(f.snapshot(), before)
  assert.equal(fs.existsSync(path.join(f.root, '.cache')), false)
})

test('正式 AppID、双人同步、一次性订阅可分三次配置，原私有文件和项目其他设置保留', async t => {
  const f = fixture(t)
  const before = f.snapshot()
  await f.run(appId, '', 'Y')
  assert.equal(f.read(project), before[0].replace(testId, appId))
  assert.deepEqual(f.config(), { appId, env: '', templateId: '' })
  assert.equal(f.settings().APP_ID, appId)
  const [backup] = f.backups()
  for (const [i, name] of [project, client, server].entries()) {
    assert.equal(fs.readFileSync(path.join(backup, name), 'utf8'), before[i])
  }
  assert.equal(fs.existsSync(path.join(backup, privateFile)), false)
  await f.run('', env, '', '确认')
  assert.deepEqual(f.config(), { appId, env, templateId: '' })
  await f.run('', '', template, 'thing4', 'date8', 'y')
  assert.deepEqual(f.config(), { appId, env, templateId: template })
  assert.deepEqual(f.settings(), { APP_ID: appId, REMINDER_TEMPLATE_ID: template, REMINDER_TITLE_KEY: 'thing4',
    REMINDER_TIME_KEY: 'date8', MINIPROGRAM_STATE: 'trial' })
  f.inspect()
  assert.match(f.lines.join(' '), /thing4、date8/)
  assert.equal(f.read(privateFile), before[3])
  assert.equal(f.backups().length, 3)
  await f.run('', '', '', '', '', 'Y')
  assert.equal(f.backups().length, 3)
})

test('更换 AppID 或环境不沿用旧模板，可单独停用提醒或返回本机模式', async t => {
  const f = fixture(t)
  await f.run(appId, env, template, 'thing1', 'time2', 'Y')
  await f.run('', '', '-', 'Y')
  assert.deepEqual(f.config(), { appId, env, templateId: '' })
  await f.run('', '', template, 'thing3', 'time7', 'Y')
  await f.run('', 'cloud-next', '', 'Y')
  assert.equal(f.settings().REMINDER_TEMPLATE_ID, '')
  await f.run('', '', template, 'thing3', 'time7', 'Y')
  const other = 'wx2222222222222222'
  await f.run(other, '', 'Y')
  assert.deepEqual(f.config(), { appId: other, env: '', templateId: '' })
  assert.equal(f.settings().APP_ID, other)
  assert.equal(f.settings().REMINDER_TEMPLATE_ID, '')
  await f.run('', env, '', 'Y')
  await f.run('', '-', 'Y')
  assert.equal(f.config().env, '')
})

test('拒绝疑似密钥、错误字段和无效格式，不输出输入内容，不写备份', async t => {
  const f = fixture(t)
  const before = f.snapshot()
  const key = 'abcd1234'.repeat(4)
  for (const args of [[key], [appId, key], [appId, env, key], [appId, env, 'AppSecret=invalid']]) {
    await assert.rejects(f.run(...args), /密钥/)
  }
  assert.ok(!f.lines.join(' ').includes(key))
  await assert.rejects(f.run('not-an-app'), /AppID/)
  await assert.rejects(f.run(appId, 'https://invalid'), /环境 ID/)
  await assert.rejects(f.run(appId, env, 'wrong'), /模板 ID/)
  await assert.rejects(f.run(appId, env, env), /模板 ID/)
  for (const [title, time] of [['name1', 'time2'], ['thing2', 'time'], ['', 'date2'], ['thing3', 'date0']]) {
    await assert.rejects(f.run(appId, env, template, title, time), /真实的事项字段/)
  }
  assert.deepEqual(f.snapshot(), before)
  assert.equal(f.backups().length, 0)
})

test('不执行客户端配置代码，异步改动或第二个文件替换失败时原文件可恢复', async t => {
  const f = fixture(t)
  const before = f.snapshot()
  f.write(client, 'module.exports = (()=>{throw Error("不应执行")})()')
  assert.throws(f.inspect, /格式异常/)
  f.write(client, before[1])
  const rename = fs.renameSync
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (to === path.join(f.root, client)) throw Error('模拟文件锁定')
    rename(from, to)
  })
  await assert.rejects(f.run(appId, env, '', 'Y'), /没有留下配置变更/)
  assert.deepEqual(f.snapshot(), before)
  assert.equal(f.backups().length, 1)
  t.mock.restoreAll()
  const answers = [appId, '', 'Y']
  await assert.rejects(setup(f.root, async () => {
    if (answers.length === 1) f.write(project, before[0] + ' ')
    return answers.shift()
  }, () => {}), /没有留下配置变更/)
  assert.deepEqual(f.snapshot(), [before[0] + ' ', ...before.slice(1)])
})

test('手动切换项目账号或模板不一致时检查报错，修复过程不继承原云配置', async t => {
  const f = fixture(t)
  await f.run(appId, env, template, 'thing1', 'time2', 'Y')
  f.write(server, JSON.stringify({ ...f.settings(), REMINDER_TEMPLATE_ID: '' }))
  assert.throws(f.inspect, /不一致/)
  await f.run('', '', 'Y')
  assert.deepEqual(f.config(), { appId, env: '', templateId: '' })
  f.inspect()
})
