'use strict'

const test = require('node:test')
const assert = require('node:assert/strict')
const { pickPhoto, photoPath, exportBackup, importBackup, exportGifts, cleanupExports } = require('../miniprogram/lib/files')
const { initial, put, restore } = require('../miniprogram/lib/store')

const cancelled = async () => { throw { errMsg: 'api:fail cancel' } }
const jpeg = 'data:image/jpeg;base64,/9j/2Q=='
const gift = {
  person: '小王', reason: '婚礼', date: '2026-01-01', direction: 'out',
  cents: 88008, note: '已到场', item: '花束', relation: '同学'
}

function device(t) {
  const files = new Map()
  const writes = []
  const shares = []
  const fs = {
    readdirSync(dir) { return [...files.keys()].filter(p=>p.startsWith(dir+'/')).map(p=>p.slice(dir.length+1)) },
    accessSync(path) {
      if (!files.has(path)) throw Error('ENOENT')
    },
    readFileSync(path, encoding) {
      this.accessSync(path)
      return files.get(path).toString(encoding)
    },
    writeFileSync(path, data, encoding) {
      writes.push(path)
      files.set(path, Buffer.from(data, encoding))
    },
    unlinkSync(path) { files.delete(path) }
  }
  global.wx = {
    env: { USER_DATA_PATH: 'wxfile://usr' }, getFileSystemManager: () => fs,
    async chooseMedia() { return { tempFiles: [{ tempFilePath: 'input' }] } },
    async getImageInfo() { return { width: 4000, height: 3000 } },
    async compressImage() { return { tempFilePath: 'scaled' } },
    async shareFileMessage({ fileName, filePath }) { shares.push({ fileName, data: files.get(filePath) }) },
    async chooseMessageFile() { return { tempFiles: [{ path: 'backup' }] } }
  }
  t.after(() => { delete global.wx })
  return { files, writes, shares, fs }
}

test('首轮缩到 600px，超限后继续压缩，包含前缀不超过 96000 字符', async t => {
  const { files } = device(t)
  const attempts = []
  wx.compressImage = async opts => {
    attempts.push(opts)
    const bytes = Buffer.alloc(attempts.length === 1 ? 72000 : 62000)
    bytes.writeUIntBE(0xffd8ff, 0, 3)
    files.set('scaled', bytes)
    return { tempFilePath: 'scaled' }
  }
  const result = await pickPhoto()
  assert.match(result, /^data:image\/jpeg;base64,\/9j\//)
  assert.ok(result.length <= 96000)
  assert.equal(attempts.length, 2)
  assert.equal(attempts[0].compressedWidth, 600)
  assert.ok(attempts[1].compressedWidth < 600)
  assert.ok(attempts[1].quality < attempts[0].quality)
  assert.equal(attempts[1].src, 'input')
})

test('错误照片格式不能冒充 JPEG，用户取消无需提示，权限失败提示检查权限', async t => {
  const { files } = device(t)
  files.set('scaled', Buffer.from('NOT JPEG'))
  await assert.rejects(pickPhoto(), /格式不支持/)
  wx.chooseMedia = cancelled
  assert.equal(await pickPhoto(), '')
  wx.chooseMedia = async () => { throw Error('permission denied') }
  await assert.rejects(pickPhoto(), /权限/)
})

test('照片缓存使用短路径，按内容复用，清理后可重建。浏览器直接用 data URI', t => {
  const { files, writes } = device(t)
  assert.equal(photoPath('/assets/food2.jpg'), '/assets/food2.jpg')
  const path = photoPath(jpeg)
  assert.match(path, /^wxfile:\/\/usr\/recipe-[a-z0-9_]+\.jpg$/)
  assert.equal(photoPath(jpeg), path)
  assert.equal(writes.length, 1)
  assert.equal(files.get(path).toString('hex'), 'ffd8ffd9')
  files.delete(path)
  assert.equal(photoPath(jpeg), path)
  assert.equal(writes.length, 2)
  wx.__preview = true
  assert.equal(photoPath(jpeg), jpeg)
  assert.equal(photoPath('https://example.com/other.png'), '')
})

test('完整备份可跨设备恢复，保留照片和礼金，不恢复微信订阅排期', async t => {
  const { files, shares } = device(t)
  const state = initial()
  state.uid = 'me'
  state.notices = [{ id: 'schedule', at: 2000, state: 'scheduled' }]
  const photoId = put(state, 'recipe', { ...state.records[0].data, photo: jpeg })
  const giftId = put(state, 'gift', gift)
  assert.equal(await exportBackup(state), true)
  assert.match(shares[0].fileName, /\.json$/)
  assert.equal(files.size, 1) // 微信可能在接口成功后才读取要发送的文件
  files.set('backup', shares[0].data)
  const phone = initial()
  phone.uid = 'me'
  const value = await importBackup(phone)
  assert.equal(phone.records.some(r => r.id === giftId), false)
  restore(phone, value)
  assert.equal(phone.records.find(r => r.id === photoId).data.photo, jpeg)
  assert.deepEqual(phone.records.find(r => r.id === giftId).data, gift)
  assert.deepEqual(phone.notices, [])
  await assert.rejects(importBackup({ ...phone, uid: 'other' }), /另一个账号/)
  files.set('backup', Buffer.from('{"format":"broken"}'))
  await assert.rejects(importBackup(phone), /不完整/)
})

test('取消、读取失败和写入失败，临时导出文件均会清理', async t => {
  const { files, fs } = device(t)
  wx.shareFileMessage = cancelled
  assert.equal(await exportBackup(initial()), false)
  assert.equal(await exportGifts([gift]), false)
  assert.equal(files.size, 0)
  await assert.rejects(importBackup(initial()), /无法读取/)
  wx.chooseMessageFile = cancelled
  assert.equal(await importBackup(initial()), null)
  fs.writeFileSync = path => { files.set(path, 'partial'); throw Error('quota exceeded') }
  await assert.rejects(exportGifts([gift]), /导出失败/)
  assert.equal(files.size, 0)
})

test('微信回调结束后仍能读取备份，超时清理只移除本次发送的文件', async t=>{
  const {files,fs}=device(t)
  t.mock.timers.enable({apis:['setTimeout']})
  let outgoing
  wx.shareFileMessage=opts=>{outgoing=opts}
  let returned=false
  const result=exportBackup(initial()).then(ok=>{returned=true;return ok})
  await new Promise(resolve=>setImmediate(resolve))
  assert.equal(returned,false)
  assert.equal(files.has(outgoing.filePath),true)
  outgoing.success({errMsg:'shareFileMessage:ok'})
  assert.equal(await result,true)
  t.mock.timers.tick(15000)
  assert.equal(JSON.parse(fs.readFileSync(outgoing.filePath,'utf8')).format,'rizili-1')
  const photo='wxfile://usr/recipe-test.jpg'
  files.set(photo,'photo')
  t.mock.timers.tick(10*60*1000)
  assert.deepEqual([...files.keys()],[photo])
})

test('微信中途关闭后再进来，补清理过期副本并为未过期副本继续计时', t=>{
  const {files}=device(t)
  t.mock.timers.enable({apis:['setTimeout']})
  const name=age=>'wxfile://usr/rzshare_'+(Date.now()-age).toString(36)+'_abcdef123.json'
  const old=name(11*60000),recent=name(8*60000)
  const others=['日子里备份.json','export_test_x.txt','recipe-123.jpg','rzshare_xxx.json'].map(n=>'wxfile://usr/'+n)
  for (const path of [...others,old,recent]) files.set(path,'test')
  cleanupExports()
  assert.deepEqual([...files.keys()],[...others,recent])
  t.mock.timers.tick(121000)
  assert.deepEqual([...files.keys()],others)
})

test('聊天发送失败不会显示已导出，取消和失败都立即清理',async t=>{
  const {files}=device(t)
  wx.shareFileMessage=opts=>opts.fail({errMsg:'shareFileMessage:fail send failed'})
  await assert.rejects(exportBackup(initial()),/发送/)
  assert.equal(files.size,0)
  wx.shareFileMessage=opts=>opts.fail({errMsg:'shareFileMessage:fail cancel'})
  assert.equal(await exportBackup(initial()),false)
  assert.equal(files.size,0)
})

test('TXT 备用导出与 JSON 备份内容相同，聊天回调可读取，仍会拒绝破损文件',async t=>{
  const {files,shares}=device(t)
  const src=initial()
  put(src,'gift',gift)
  await exportBackup(src,'txt')
  await exportBackup(src)
  assert.match(shares[0].fileName,/\.txt$/)
  assert.deepEqual(shares[0].data,shares[1].data)
  files.set('txt',Buffer.concat([Buffer.from('\uFEFF'),shares[0].data]))
  wx.chooseMessageFile=opts=>{
    assert.ok(!opts.extension||['txt','json'].every(x=>opts.extension.includes(x)))
    opts.success({tempFiles:[{tempFilePath:'txt'}]})
  }
  const phone=initial()
  const bundle=await importBackup(phone)
  assert.deepEqual(bundle.records,src.records)
  files.set('txt',Buffer.from(shares[0].data.toString().replace('小王','小明')))
  await assert.rejects(importBackup(phone),/不完整/)
  assert.deepEqual(phone,initial())
})

test('礼金 CSV 有 UTF-8 BOM，按分保留两位，处理公式前缀、引号和换行', async t => {
  const { shares } = device(t)
  assert.equal(await exportGifts([
    { kind: 'gift', data: gift },
    { ...gift, direction: 'in', cents: 1, note: '请帖,"已收"\n另行记录', reason: ' =1+1',
      person: '+123', relation: '-1', item: '@test' },
    { ...gift, cents: 9007199254740990 },
    { kind: 'gift', deleted: 1, data: { ...gift, person: '已删' } },
    { kind: 'event', data: { ...gift, person: '私人提醒' } }
  ]), true)
  assert.match(shares[0].fileName, /\.csv$/)
  const csv = shares[0].data.toString('utf8')
  assert.equal(csv.charCodeAt(0), 0xfeff)
  assert.ok(csv.includes('"小王","同学","婚礼","送出","880.08"'))
  assert.ok(csv.includes('"收到","0.01"'))
  assert.ok(csv.includes('"90071992547409.90"'))
  for (const token of [' =1+1', '+123', '-1', '@test']) assert.ok(csv.includes('"\'' + token + '"'))
  assert.ok(csv.includes('"请帖,""已收""\n另行记录"'))
  assert.doesNotMatch(csv, /已删|私人提醒/)
  await assert.rejects(exportGifts([]), /暂无/)
})
