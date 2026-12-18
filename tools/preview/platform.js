'use strict'

// Browser-only adapters for local interaction. No credentials, network calls,
// fake pairing, or successful subscription responses are provided here.
const byId = id => document.getElementById(id)
const el = (tag, title = '', cls = '') => Object.assign(document.createElement(tag), { textContent: title, className: cls })
const currentTime = () => document.querySelector('#sys span').textContent =
  new Date().toTimeString().slice(0, 5)
currentTime()
setInterval(currentTime, 15000)

const storagePrefix = 'together.preview:'
const windowInfo = () => ({
  windowWidth: innerWidth, windowHeight: innerHeight, screenWidth: innerWidth, screenHeight: innerHeight,
  pixelRatio: devicePixelRatio, statusBarHeight: 32, screenTop: 0,
  safeArea: { top: 32, bottom: innerHeight - 15, left: 0, right: innerWidth, width: innerWidth, height: innerHeight - 47 }
})
const resizeCallbacks = new Set()
let hideTimer
function showNotice(id, title) {
  const host = byId('wx-' + id)
  host.replaceChildren(el('div', title))
  host.hidden = false
}

// Support the two invocation styles used by WeChat APIs.
function asyncApi(task) {
  return function(options = {}) {
    const result = Promise.resolve().then(() => task(options))
    if (!options.success && !options.fail && !options.complete) return result
    result.then(value => {
      options.success?.(value)
      options.complete?.(value)
    }, err => {
      const reason = err?.errMsg ? err : { errMsg: String(err) }
      options.fail?.(reason)
      options.complete?.(reason)
    })
  }
}
function nativeModal(opts) {
  return new Promise((resolve, reject) => {
    const host = byId('wx-dialog')
    const sheet = Array.isArray(opts.itemList)
    const panel = el('div', '', sheet ? 'sim-sheet' : '')
    panel.setAttribute('role', 'dialog')
    let input
    function finish(response) {
      host.hidden = true
      host.replaceChildren()
      document.removeEventListener('keydown', handleKey)
      if (sheet && response.cancel) reject({ errMsg: 'showActionSheet:fail cancel' })
      else resolve(response)
    }
    const cancel = () => finish({ confirm: false, cancel: true })
    const accept = () => finish({ confirm: true, cancel: false, content: input?.value })
    function handleKey(event) {
      if (event.key === 'Escape' && (sheet || opts.showCancel !== false)) cancel()
      if (event.key === 'Enter' && input) accept()
    }
    function addButton(wrap, title, action, color) {
      const btn = el('button', title)
      btn.style.color = color || ''
      btn.onclick = action
      wrap.append(btn)
    }
    if (sheet) {
      if (opts.alertText) panel.append(el('div', opts.alertText, 'sim-detail'))
      opts.itemList.forEach((title, tapIndex) => addButton(panel, title, () => finish({ tapIndex }), opts.itemColor))
      addButton(panel, '取消', cancel)
    } else {
      const detail = el('div', '', 'sim-detail')
      if (opts.title) detail.append(el('div', opts.title, 'sim-title'))
      if (opts.editable) {
        input = el('input')
        input.value = opts.content || ''
        input.placeholder = opts.placeholderText || ''
        detail.append(input)
      } else if (opts.content) detail.append(el('div', opts.content))
      const actions = el('div')
      actions.style.display = 'flex'
      if (opts.showCancel !== false) addButton(actions, opts.cancelText || '取消', cancel, opts.cancelColor)
      addButton(actions, opts.confirmText || '确定', accept, opts.confirmColor || '#077e4a')
      panel.append(detail, actions)
    }
    host.onclick = event => { if (sheet && event.target === host) cancel() }
    document.addEventListener('keydown', handleKey)
    host.replaceChildren(panel)
    host.hidden = false
    input?.focus()
  })
}

const files = new Map()
const fileTypes = {
  pdf: 'application/pdf',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp', gif: 'image/gif'
}
const extension = path => path.split('.').pop().toLowerCase()
let nextFileId = 0
let nextDownloadId = 0
function bytesToBase64(data) {
  let binary = ''
  const bytes = new Uint8Array(data)
  for (let i = 0; i < bytes.length; i += 8192) binary += String.fromCharCode(...bytes.subarray(i, i + 8192))
  return btoa(binary)
}
const fromBase64 = s => Uint8Array.from(atob(s), ch => ch.charCodeAt(0)).buffer
function saveData(name, data, type = 'application/octet-stream') {
  const url = URL.createObjectURL(new Blob([data], { type }))
  const a = el('a')
  a.download = name
  a.href = url
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(url), 30000)
}
function getFile(file) {
  const info = files.get(file)
  if (!info) throw Error('No preview file at ' + file)
  return info
}
function setFile(data, type, name) {
  // Deleting a compression attempt must never reuse a live result's path.
  const path = 'wxfile://tmp/' + (++nextFileId) + '/' + name
  files.set(path, { data, type })
  return { name, size: data.byteLength, tempFilePath: path, path }
}
function filePicker(opts, images) {
  return new Promise((resolve, reject) => {
    const picker = el('input')
    picker.type = 'file'
    picker.multiple = opts.count > 1
    if (images) picker.accept = 'image/*'
    else if (opts.extension) picker.accept = opts.extension.map(x => '.' + x.replace(/^\./, '')).join(',')
    picker.oncancel = () => reject({ errMsg: (images ? 'chooseMedia' : 'chooseMessageFile') + ':fail cancel' })
    picker.onchange = async () => {
      try {
        const selected = Array.from(picker.files).slice(0, opts.count || 1)
        const tempFiles = await Promise.all(selected.map(async f => setFile(await f.arrayBuffer(), f.type, f.name)))
        resolve({ tempFiles, tempFilePaths: tempFiles.map(f => f.path), type: images ? 'image' : 'file' })
      } catch (error) { reject(error) }
    }
    picker.click()
  })
}
function sourceUrl(src) {
  if (files.has(src)) {
    const f = getFile(src)
    f.url ||= URL.createObjectURL(new Blob([f.data], { type: f.type }))
    return f.url
  }
  if (typeof src !== 'string') return ''
  return bundle.assets[src] || bundle.assets['/' + src] || (/^data:image\//.test(src) ? src : '')
}
async function loadImage(src) {
  const image = new Image()
  image.src = sourceUrl(src)
  await image.decode()
  return image
}
function createCanvasImage() {
  // Keep a native CanvasImageSource, resolving mini-program paths locally.
  const image = new Image()
  Object.defineProperty(image, 'src', {
    get: () => image.getAttribute('src'),
    set: src => image.setAttribute('src', sourceUrl(src))
  })
  return image
}
function createSelectorQuery() {
  const requests = []
  let selector
  const query = {
    in() { return query },
    select(value) { selector = value; return query },
    boundingClientRect(callback) { return query.fields({ rect: true, size: true }, callback) },
    fields(options, callback) {
      requests.push({ selector, options, callback })
      return query
    },
    exec(callback) {
      const pending = requests.splice(0)
      queueMicrotask(() => {
        const results = pending.map(({ selector, options, callback }) => {
          const elem = document.querySelector('page').querySelector(selector)
          let result = null
          if (elem) {
            result = { id: elem.id, dataset: elem.__wx?.dataset || {} }
            if (options.node) {
              if (elem instanceof HTMLCanvasElement) elem.createImage = createCanvasImage
              result.node = elem
            }
            const { width, height, left, right, top, bottom } = elem.getBoundingClientRect()
            if (options.size) Object.assign(result, { width, height })
            if (options.rect) Object.assign(result, { left, right, top, bottom })
          }
          callback?.(result)
          return result
        })
        callback?.(results)
      })
    }
  }
  return query
}
async function canvasToFile({ canvas, x = 0, y = 0, width = canvas.width - x, height = canvas.height - y,
  destWidth = width, destHeight = height, fileType = 'png', quality = 1 }) {
  if (![width, height, destWidth, destHeight].every(n => Number.isFinite(n) && n > 0)) {
    throw Error('图片尺寸无效')
  }
  let output = canvas
  if (x || y || width !== canvas.width || height !== canvas.height || width !== destWidth || height !== destHeight) {
    output = el('canvas')
    output.width = destWidth
    output.height = destHeight
    output.getContext('2d').drawImage(canvas, x, y, width, height, 0, 0, destWidth, destHeight)
  }
  const mime = fileType === 'png' ? 'image/png' : 'image/jpeg'
  const blob = await new Promise(resolve => output.toBlob(resolve, mime, quality))
  if (!blob) throw Error('图片导出失败')
  return setFile(await blob.arrayBuffer(), blob.type, mime === 'image/png' ? 'photo.png' : 'photo.jpg')
}
async function compress({ src, quality = 78, compressedWidth = 620, compressedHeight = 620 }) {
  const image = await loadImage(src)
  const canvas = el('canvas')
  const ratio = Math.min(1, Math.min(compressedWidth, 620) / image.width, Math.min(compressedHeight, 620) / image.height)
  canvas.width = Math.max(1, Math.round(image.width * ratio))
  canvas.height = Math.max(1, Math.round(image.height * ratio))
  const ctx = canvas.getContext('2d')
  ctx.fillStyle = 'white'
  ctx.fillRect(0, 0, canvas.width, canvas.height)
  ctx.drawImage(image, 0, 0, canvas.width, canvas.height)
  return canvasToFile({ canvas, fileType: 'jpg', quality: quality / 100 })
}
const fs = {
  accessSync(file) { fs.statSync(file) },
  readdirSync(dir) {
    const root = dir.replace(/\/+$/, '')
    const names = new Set()
    for (const path of files.keys()) {
      if (path.startsWith(root + '/')) names.add(path.slice(root.length + 1).split('/')[0])
    }
    if (!names.size && root !== wx.env.USER_DATA_PATH && root !== 'wxfile://tmp') {
      throw Error('No preview directory at ' + dir)
    }
    return [...names]
  },
  statSync(file) {
    const item = files.get(file)
    if (!item) fs.readdirSync(file) // Validate the directory, including an empty user root.
    return { size: item ? item.data.byteLength : 0, isFile: () => !!item, isDirectory: () => !item }
  },
  unlinkSync(file) {
    const item = getFile(file)
    if (item.url) URL.revokeObjectURL(item.url)
    files.delete(file)
  },
  writeFileSync(file, data, encoding) {
    let bytes = data
    if (typeof data === 'string') bytes = encoding === 'base64' ? fromBase64(data) : new TextEncoder().encode(data).buffer
    if (ArrayBuffer.isView(data)) bytes = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength)
    if (files.has(file)) fs.unlinkSync(file)
    files.set(file, { data: bytes, type: fileTypes[extension(file)] || 'application/octet-stream' })
  },
  readFileSync(file, encoding) {
    const bytes = getFile(file).data
    if (!encoding) return bytes
    return encoding === 'base64' ? bytesToBase64(bytes) : new TextDecoder(encoding).decode(bytes)
  },
  readFile: asyncApi(o => ({ data: fs.readFileSync(o.filePath, o.encoding) })),
  writeFile: asyncApi(o => fs.writeFileSync(o.filePath, o.data, o.encoding)),
  unlink: asyncApi(o => fs.unlinkSync(o.filePath))
}
const unavailable = name => asyncApi(() => { throw { errMsg: name + ':fail 请在微信内使用' } })
const download = asyncApi(({ filePath, fileName, fileType }) => {
  const { data, type } = getFile(filePath)
  const name = fileName || filePath.split('/').pop()
  const ext = [fileType, extension(filePath), extension(name)].find(x => x === 'pdf' || x === 'docx')
  if (ext) {
    saveData(name.replace(/\.(pdf|docx)$/i, '') + '.' + ext, data, fileTypes[ext])
  } else saveData(name, data, type)
})
const wx = window.wx = {
  __preview: true,
  env: { USER_DATA_PATH: 'wxfile://usr' },
  canIUse: name => typeof wx[name] === 'function' && !/Calendar|Subscribe|Cloud/.test(name),
  getWindowInfo: windowInfo,
  getSystemInfoSync: () => ({ ...windowInfo(), platform: 'devtools', fontSizeSetting: 16 }),
  getMenuButtonBoundingClientRect: () => ({ top: 38, right: innerWidth - 9, width: 87,
    height: 32, bottom: 70, left: innerWidth - 96 }),
  onWindowResize: cb => resizeCallbacks.add(cb),
  offWindowResize: cb => resizeCallbacks.delete(cb),
  getStorageSync(key) {
    const stored = localStorage.getItem(storagePrefix + key)
    return stored === null ? '' : JSON.parse(stored)
  },
  setStorageSync: (key, value) => localStorage.setItem(storagePrefix + key, JSON.stringify(value)),
  removeStorageSync: key => localStorage.removeItem(storagePrefix + key),
  getStorageInfoSync() {
    const keys = Object.keys(localStorage).filter(k => k.startsWith(storagePrefix))
    const encoder = new TextEncoder()
    const bytes = keys.reduce((sum, k) => sum + encoder.encode(k + localStorage.getItem(k)).byteLength, 0)
    return { keys: keys.map(k => k.slice(storagePrefix.length)), limitSize: 5120,
      currentSize: Math.ceil(bytes / 1024) }
  },
  showToast({ title, duration = 1500 }) {
    clearTimeout(hideTimer)
    showNotice('toast', title)
    hideTimer = setTimeout(wx.hideToast, duration)
  },
  hideToast() { byId('wx-toast').hidden = true },
  showModal: asyncApi(nativeModal),
  showActionSheet: asyncApi(nativeModal),
  showLoading({ title, mask }) {
    byId('wx-loading').style.pointerEvents = mask ? 'auto' : 'none'
    showNotice('loading', title || '请稍候…')
  },
  hideLoading() { byId('wx-loading').hidden = true },
  pageScrollTo({ scrollTop = 0, selector, duration, success }) {
    const target = selector && document.querySelector(selector)
    window.scrollTo({ top: target ? target.getBoundingClientRect().top + scrollY : scrollTop, behavior: duration ? 'smooth' : 'instant' })
    success?.()
  },
  nextTick: queueMicrotask,
  setClipboardData: asyncApi(o => navigator.clipboard.writeText(o.data)),
  getClipboardData: asyncApi(async () => ({ data: await navigator.clipboard.readText() })),
  getFileSystemManager: () => fs,
  createSelectorQuery,
  canvasToTempFilePath: asyncApi(canvasToFile),
  saveImageToPhotosAlbum: asyncApi(({ filePath }) => {
    const { data, type } = getFile(filePath)
    const mime = type || fileTypes[extension(filePath)]
    if (!mime?.startsWith('image/')) throw Error('图片格式无效')
    const ext = mime === 'image/jpeg' ? 'jpg' : mime.split('/')[1]
    saveData('photo-' + (++nextDownloadId) + '.' + ext, data, mime)
  }),
  arrayBufferToBase64: bytesToBase64,
  base64ToArrayBuffer: fromBase64,
  chooseMessageFile: asyncApi(o => filePicker(o, false)),
  chooseMedia: asyncApi(o => filePicker(o, true)),
  chooseImage: asyncApi(o => filePicker(o, true)),
  getImageInfo: asyncApi(async o => {
    const { width, height } = await loadImage(o.src)
    const type = files.get(o.src)?.type.split('/')[1]
    return { width, height, path: o.src, type, orientation: 'up' }
  }),
  compressImage: asyncApi(compress),
  previewImage({ current, urls }) {
    const panel = byId('wx-photo')
    panel.onclick = () => { panel.hidden = true; panel.replaceChildren() }
    panel.replaceChildren(Object.assign(el('img'), { src: sourceUrl(current || urls[0]) }))
    panel.hidden = false
  },
  shareFileMessage: download,
  saveFileToDisk: download,
  openDocument: download,
  addPhoneCalendar: unavailable('addPhoneCalendar'),
  addPhoneRepeatCalendar: unavailable('addPhoneRepeatCalendar'),
  requestSubscribeMessage: unavailable('requestSubscribeMessage')
}
