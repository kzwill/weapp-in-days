'use strict'

const { cachePhoto, newId, backup, readBackup } = require('./store')
const { today } = require('./dates')
const { call, selectedFiles } = require('./wxCall')

const JPEG = 'data:image/jpeg;base64,'
const MAX_PHOTO = 96000
const cancelled = error => /cancel|取消/i.test(error && (error.errMsg || error.message || error))

async function pickPhoto() {
  let src
  try {
    const result = await wx.chooseMedia({
      count: 1, mediaType: ['image'], sourceType: ['album', 'camera'], sizeType: ['compressed']
    })
    const file = result.tempFiles[0]
    if (!file) return ''
    src = file.tempFilePath
  } catch (error) {
    if (cancelled(error)) return ''
    throw Error('无法选择照片，请检查微信的相册和相机权限')
  }

  try {
    const { width, height } = await wx.getImageInfo({ src })
    const fs = wx.getFileSystemManager()
    // 从原图等比缩放，避免多次压缩前一次的结果。给图片前缀也预留空间。
    for (const [limit, quality] of [[600, 82], [520, 72], [400, 65], [300, 55], [220, 45]]) {
      const scale = Math.min(1, limit / Math.max(width, height))
      const { tempFilePath } = await wx.compressImage({
        src, quality, compressedWidth: Math.max(1, Math.round(width * scale))
      })
      const body = fs.readFileSync(tempFilePath, 'base64')
      if (!body.startsWith('/9j/')) break
      if (body.length + JPEG.length <= MAX_PHOTO) return JPEG + body
    }
  } catch (error) {
    if (cancelled(error)) return ''
    throw Error('照片读取或压缩失败，请重新选择')
  }
  throw Error('照片过大或格式不支持，请换一张较小的 JPG 照片')
}

// 自定义照片随食谱和备份存储。视图只接收可重建的短文件路径，避免 setData 携带图片本体。
function photoPath(src) {
  if (!src || typeof src !== 'string') return ''
  if (src.startsWith('/assets/')) return src
  if (src.length > MAX_PHOTO || !src.startsWith(JPEG)) return ''
  if (wx.__preview) return src
  try {
    return wx.env.USER_DATA_PATH + '/' + cachePhoto(wx,src)
  } catch (_) {
    return ''
  }
}

// 聊天页可能在分享接口返回以后才读取文件。只清理本程序生成的导出副本。
const EXPORT_TTL = 10 * 60 * 1000
function erase(fs, path) {
  try { fs.unlinkSync(path) } catch (_) { /* 未生成或已被系统清理 */ }
}
function eraseLater(fs, path, delay) {
  if (delay <= 0) return erase(fs, path)
  const timer = setTimeout(() => erase(fs, path), Math.min(delay, EXPORT_TTL))
  if (timer && timer.unref) timer.unref()
}
function cleanupExports() {
  if (wx.__preview || !wx.env || !wx.getFileSystemManager) return
  try {
    const dir = wx.env.USER_DATA_PATH
    const fs = wx.getFileSystemManager()
    for (const name of fs.readdirSync(dir)) {
      const match = /^rzshare_([a-z0-9]+)_[a-z0-9]+\.(json|txt|csv)$/.exec(name)
      if (match) eraseLater(fs, dir + '/' + name, parseInt(match[1], 36) + EXPORT_TTL - Date.now())
    }
  } catch (_) { /* 部分客户端不能枚举文件，仍保留定时清理 */ }
}

// 在点击事件中直接调用分享。微信返回成功只表示已交给客户端，不能确认消息已送达。
async function share(label, extension, content) {
  const fs = wx.getFileSystemManager()
  const fileName = label + '-' + today() + '.' + extension
  const filePath = wx.env.USER_DATA_PATH + '/' + newId('rzshare') + '.' + extension
  try {
    fs.writeFileSync(filePath, content, 'utf8')
  } catch (_) {
    erase(fs, filePath)
    throw Error('导出失败，请检查本机剩余空间')
  }
  try {
    await call('shareFileMessage', { filePath, fileName })
  } catch (error) {
    erase(fs, filePath)
    if (cancelled(error)) return false
    throw Error(extension === 'json' ? '发送失败，请试用下方的 TXT 备份' : '发送失败，请检查网络后重试')
  }
  eraseLater(fs, filePath, wx.__preview ? 0 : EXPORT_TTL)
  return true
}

async function exportBackup(state, format) {
  return share('日子里备份', format === 'txt' ? 'txt' : 'json', backup(state))
}

async function importBackup(state) {
  let text
  try {
    const result = await call('chooseMessageFile', { count: 1, type: 'file', extension: ['json', 'txt'] })
    const file = selectedFiles(result)[0]
    if (!file) return null
    if (!file.path) throw Error()
    text = wx.getFileSystemManager().readFileSync(file.path, 'utf8')
    if (typeof text !== 'string') throw Error()
  } catch (error) {
    if (cancelled(error)) return null
    throw Error('无法读取备份，请先在聊天中下载原文件')
  }
  return readBackup(text.replace(/^\uFEFF/, ''), state)
}

function csvCell(value) {
  let text = String(value == null ? '' : value).replace(/\0/g, '')
  // 引号封装防止逗号、换行或双引号生成额外列。危险开头按纯文本处理。
  if (/^[\t\r\n]|^\s*[=+@＝＋－＠-]/.test(text)) text = "'" + text
  return '"' + text.replace(/"/g, '""') + '"'
}

async function exportGifts(rows) {
  const table = [['日期', '姓名', '关系', '事由', '方向', '金额（元）', '礼品', '备注']]
  for (const row of rows) {
    if (row.deleted || (row.kind && row.kind !== 'gift')) continue
    const gift = row.data || row
    if (!['in', 'out'].includes(gift.direction)) continue
    const cents = Number.isSafeInteger(gift.cents) && gift.cents >= 0 ? String(gift.cents).padStart(3, '0') : ''
    const amount = cents && cents.slice(0, -2) + '.' + cents.slice(-2)
    table.push([gift.date, gift.person, gift.relation, gift.reason,
      gift.direction === 'in' ? '收到' : '送出', amount, gift.item, gift.note])
  }
  if (table.length === 1) throw Error('暂无可导出的人情记录')
  return share('人情往来', 'csv', '\uFEFF' + table.map(row => row.map(csvCell).join(',')).join('\r\n'))
}

module.exports = { pickPhoto, photoPath, cleanupExports, exportBackup, importBackup, exportGifts }
