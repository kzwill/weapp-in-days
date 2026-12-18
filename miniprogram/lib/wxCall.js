'use strict'

// 保持在原点击事件中调用。非 Promise 的返回值（包括 undefined）不代表操作完成。
function call(name, options) {
  return new Promise((resolve, reject) => {
    if (typeof wx[name] !== 'function') return reject(Error('当前微信版本不支持'))
    const result = wx[name]({ ...options, success:resolve, fail:reject })
    if (result && typeof result.then === 'function') result.then(resolve, reject)
  })
}

function selectedFiles(result) {
  const files = result.tempFiles || []
  const paths = result.tempFilePaths || []
  return Array.from({length:Math.max(files.length, paths.length)}, (_, i) => {
    const item = files[i] || {}
    const path = typeof item === 'string' ? item : item.tempFilePath || item.path || paths[i]
    return { path, size:item.size, width:item.width, height:item.height }
  })
}

module.exports = { call, selectedFiles }
