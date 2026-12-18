'use strict'

// 只处理本地的公开标识，不请求微信接口，也不读取 project.private.config.json。
const fs = require('node:fs')
const path = require('node:path')
const readline = require('node:readline')

const project = 'project.config.json'
const client = 'miniprogram/config.js'
const server = 'cloudfunctions/together/settings.json'
const files = [server, client, project]
// 接口测试号与正式 AppID 格式相同，可在本机单独标记自己的测试号。
const testIdFile = path.resolve(__dirname, '..', '.wechat-test-appid')
const localTestId = fs.existsSync(testIdFile) ? fs.readFileSync(testIdFile, 'utf8').trim() : ''
const testAccount = id => !id || id === 'touristappid' || id === localTestId
const mask = value => value ? value.slice(0, 3) + '…' + value.slice(-4) : '未填写'
const validFields = (title, time) => /^thing0*[1-9]\d*$/.test(title) && /^(date|time)0*[1-9]\d*$/.test(time)

function validate({ appId, env, templateId, titleKey, timeKey }) {
  if (testAccount(appId)) throw Error('本项目的测试号仅用于本机预览。请先注册自己的正式小程序账号。')
  if (!/^wx[0-9a-f]{16}$/.test(appId)) throw Error('AppID 应为 wx 开头的 18 位小程序 ID。')
  if (env && (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{2,63}$/.test(env) || /^wx[0-9a-f]{16}$/i.test(env))) {
    throw Error('请填写云开发控制台里的环境 ID，不能填写 AppID、网址或环境名称。')
  }
  if (!templateId) return
  if (!env) throw Error('使用订阅提醒前需要填写云环境 ID。')
  if (!/^[a-zA-Z0-9_-]{10,128}$/.test(templateId) || templateId === env || /^wx[0-9a-f]{16}$/i.test(templateId)) {
    throw Error('请复制「我的模板」中的完整模板 ID。')
  }
  if (!validFields(titleKey, timeKey)) {
    throw Error('请按模板详情填写真实的事项字段 thingN 和时间字段 timeN 或 dateN，N 为字段编号。')
  }
}

function safe(value) {
  if (typeof value !== 'string' || /secret|password|access[_-]?token|bearer|^AKID|^sk-|^[a-z0-9]{32}$|^[a-f0-9]{32,}$/i.test(value)) {
    throw Error('检测到疑似密钥或格式异常。请勿粘贴 AppSecret、密码或令牌。')
  }
  return value
}

function parse(text, name) {
  try {
    let source = text.replace(/^\uFEFF/, '')
    if (/"(?:app_?secret|secret_?(?:id|key)|access_?token|private_?key)"\s*:/i.test(source)) throw Error()
    if (name === client) {
      // 不执行项目配置中的 JavaScript。仅接受三个字符串组成的静态对象。
      source = source.replace(/^\s*\/\/[^\r\n]*/gm, '').trim()
      if (!/^module\.exports\s*=/.test(source)) throw Error()
      source = source.replace(/^module\.exports\s*=\s*/, '').replace(/;$/, '')
        .replace(/\b(env|templateId|appId)\s*:/g, '"$1":').replace(/'/g, '"').replace(/,\s*}/, '}')
    }
    const value = JSON.parse(source)
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error()
    if (name !== project) {
      const allowed = name === client ? ['env', 'templateId', 'appId'] :
        ['APP_ID', 'REMINDER_TEMPLATE_ID', 'REMINDER_TITLE_KEY', 'REMINDER_TIME_KEY', 'MINIPROGRAM_STATE']
      if (Object.keys(value).some(k => !allowed.includes(k)) ||
          allowed.some(k => k !== 'appId' && !Object.hasOwn(value, k))) throw Error()
      Object.values(value).forEach(safe)
    }
    return value
  } catch (_) { throw Error(name + ' 格式异常或含多余字段。请检查原文件，不要填写密钥。') }
}

function read(root) {
  const original = Object.fromEntries(files.map(name => [name, fs.readFileSync(path.join(root, name), 'utf8')]))
  const id = safe(parse(original[project], project).appid)
  const c = parse(original[client], client), s = parse(original[server], server)
  const current = { appId: id, env: c.env, templateId: c.templateId, titleKey: s.REMINDER_TITLE_KEY, timeKey: s.REMINDER_TIME_KEY }
  const match = (!c.appId && !s.APP_ID && !c.env && !c.templateId || c.appId === id && s.APP_ID === id)
    && s.REMINDER_TEMPLATE_ID === c.templateId && s.MINIPROGRAM_STATE === 'trial'
    && (!c.templateId || validFields(current.titleKey, current.timeKey))
  return { original, current, match }
}

function summary(v) {
  const template = v.templateId ? mask(v.templateId) + '（' + v.titleKey + '、' + v.timeKey + '）' : '未配置'
  return [
    '小程序 AppID　' + (testAccount(v.appId) ? '当前项目为测试号，仅可本机预览' : mask(v.appId)),
    '双人同步　　　' + (v.env ? '环境 ' + mask(v.env) : '未配置，仅本机保存'),
    '微信订阅提醒　' + template
  ].join('\n')
}

function check(root, print = console.log) {
  const { current, match } = read(root)
  print('微信接入检查（只读、离线）。无法核实账号权限、云部署、定时触发或手机收信。')
  if (!match) throw Error('项目、客户端和云函数配置不一致，请重新运行「微信接入配置.cmd」核对。')
  if (!testAccount(current.appId) || current.env || current.templateId) validate(current)
  print(summary(current))
  if (testAccount(current.appId)) print('先在 mp.weixin.qq.com 注册小程序，再双击「微信接入配置.cmd」填入正式 AppID。')
  else if (!current.env) print('准备好云开发环境后，再次运行向导填写环境 ID。')
  else print('请按 docs/cloud.md 完成云函数部署、双人绑定和真机验证。')
}

function render(original, v) {
  const { appId, env, templateId, titleKey, timeKey } = v
  const clientCode = '// 可运行「微信接入配置.cmd」。留空时只使用本机存储，切勿填写密钥。\n' +
    'module.exports = ' + JSON.stringify({ env, templateId, appId }, null, 2) + '\n'
  const settings = { APP_ID: appId, REMINDER_TEMPLATE_ID: templateId, REMINDER_TITLE_KEY: titleKey,
    REMINDER_TIME_KEY: timeKey, MINIPROGRAM_STATE: 'trial' }
  const changed = original[project].replace(/("appid"\s*:\s*)"[^"]*"/, '$1' + JSON.stringify(appId))
  const expected = { ...parse(original[project], project), appid: appId }
  if (JSON.stringify(parse(changed, project)) !== JSON.stringify(expected)) throw Error('无法只修改项目的 AppID，请核对 project.config.json。')
  return { [project]: changed, [client]: clientCode, [server]: JSON.stringify(settings, null, 2) + '\n' }
}

function save(root, original, next) {
  const changed = files.filter(name => next[name] !== original[name])
  if (!changed.length) return ''
  const base = path.join(root, '.cache', 'cloud-setup')
  fs.mkdirSync(base, { recursive: true })
  const backup = fs.mkdtempSync(path.join(base, Date.now() + '-'))
  const staged = name => path.join(backup, path.basename(name) + '.new')
  const written = []
  try {
    for (const name of files) {
      const copy = path.join(backup, name)
      fs.mkdirSync(path.dirname(copy), { recursive: true })
      fs.writeFileSync(copy, original[name])
      if (changed.includes(name)) fs.writeFileSync(staged(name), next[name])
    }
    for (const name of files) {
      const target = path.join(root, name)
      if (fs.readFileSync(target, 'utf8') !== original[name]) throw Error()
      if (!changed.includes(name)) continue
      fs.renameSync(staged(name), target)
      written.push(name)
    }
  } catch (_) {
    let restored = true
    for (const name of written.reverse()) {
      try {
        const target = path.join(root, name)
        if (fs.readFileSync(target, 'utf8') !== next[name]) throw Error()
        fs.copyFileSync(path.join(backup, name), target)
      } catch (_) { restored = false }
    }
    throw Error('保存失败，请检查文件权限或是否被其他程序修改。' +
      (restored ? '向导没有留下配置变更。' : '未能全部还原，请从以下目录按原路径恢复文件。\n' + backup))
  } finally {
    for (const name of changed) {
      try { fs.rmSync(staged(name), { force: true }) } catch (_) { /* 保留原始备份 */ }
    }
  }
  return backup
}

async function setup(root, ask, print = console.log) {
  const { original, current, match } = read(root)
  print('日子里 · 微信接入配置\n只修改本地配置，不联网、不开通服务、不部署。请勿输入 AppSecret 或密码。')
  if (match) print(summary(current))
  else print('原配置不一致，将重新询问环境和模板，未确认前不会修改。')
  const input = async prompt => safe((await ask(prompt + '  ')).trim())
  const test = testAccount(current.appId)
  if (test) print('请先在 mp.weixin.qq.com 注册小程序，进入「开发管理 → 开发设置」复制 AppID。')
  const appId = await input('1. 正式小程序 AppID（回车' + (test ? '退出' : '保留原值') + '）') || (test ? '' : current.appId)
  if (!appId) return print('尚未写入配置。拿到正式 AppID 后再运行即可。')
  validate({ appId })
  const sameApp = match && current.appId === appId
  const field = async (label, old) => {
    const value = await input(label + (old ? '（回车保留，输入 - 清除）' : '（暂未准备好可回车跳过）'))
    return value === '-' ? '' : value || old || ''
  }
  if (!sameApp && current.env) print('切换账号或修复配置时不会沿用原有环境和模板。')
  const env = await field('2. 微信云开发控制台的环境 ID', sameApp && current.env)
  validate({ appId, env })
  const oldTemplate = sameApp && env === current.env && current.templateId
  const templateId = env ? await field('3. 订阅消息 → 我的模板中的一次性模板 ID', oldTemplate) : ''
  let titleKey = 'thing1', timeKey = 'time2'
  validate({ appId, env, templateId, titleKey, timeKey })
  if (templateId) {
    print('请核对模板只有事项名称和提醒时间两项。按详情填写字段编号，例如 {{thing4.DATA}} 填 thing4。')
    const keyword = async (label, old) => old && templateId === oldTemplate
      ? await input(label + '（回车确认 ' + old + '）') || old : input(label)
    titleKey = await keyword('事项名称字段 thingN', current.titleKey)
    timeKey = await keyword('提醒时间字段 timeN 或 dateN', current.timeKey)
  }
  const values = { appId, env, templateId, titleKey, timeKey }
  validate(values)
  const next = render(original, values)
  print('\n请确认以下本地配置，消息跳转目标为体验版。\n' + summary(values))
  if (current.env && (!sameApp || current.env !== env || current.templateId !== templateId)) {
    print('变更不会取消旧云端的提醒。切换前请先备份数据、取消旧提醒。')
  }
  if (!/^(y|确认)$/i.test(await input('输入 Y 确认保存，回车取消。'))) return print('已取消，文件未改动。')
  const backup = save(root, original, next)
  print(backup ? '已保存。原文件按项目路径备份在\n' + backup : '配置未变化。')
  print(env ? '下一步按 docs/cloud.md 部署 together 云函数' + (templateId ? '并上传微信定时触发器。' : '。')
    : '请用正式账号重新导入微信开发者工具。准备好环境 ID 后再次运行向导。')
}

async function main() {
  const root = path.resolve(__dirname, '..')
  if (!fs.existsSync(path.join(root, project))) {
    throw Error('请先在项目根目录将 project.config.example.json 复制为 project.config.json，再运行配置向导。')
  }
  const args = process.argv.slice(2)
  if (args.length === 1 && args[0] === '--check') return check(root)
  if (args.length) throw Error('请直接运行向导。只读检查可用 node tools/cloud-setup.js --check。')
  const terminal = readline.createInterface({ input: process.stdin, output: process.stdout, crlfDelay: Infinity })
  const lines = terminal[Symbol.asyncIterator]()
  try {
    await setup(root, async message => {
      terminal.setPrompt(message)
      terminal.prompt()
      const line = await lines.next()
      if (line.done) throw Error('输入已结束，未更改配置。')
      return line.value
    })
  } finally { terminal.close() }
}

if (require.main === module) main().catch(error => {
  console.error(error.code ? '无法访问项目配置，请检查文件和目录权限。' : error.message)
  process.exitCode = 1
})
module.exports = { setup, check }
