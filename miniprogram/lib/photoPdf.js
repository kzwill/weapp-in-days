'use strict'

// 只接受本机画布已校正方向的 RGB JPEG。直接嵌入压缩图像，避免再编码或转 Base64。
const MAX_BYTES = 32 * 1024 * 1024

function readJpeg(bytes, width, height) {
  const last = bytes.length - 2
  const word = i => bytes[i] * 256 + bytes[i + 1]
  if (word(0) !== 0xffd8 || word(last) !== 0xffd9) return null
  let frame = false
  let clean, start = 0, written = 0
  for (let i = 2; i < last;) {
    const markerStart = i
    if (bytes[i++] !== 0xff) return null
    while (bytes[i] === 0xff) i++
    const marker = bytes[i++]
    const size = word(i)
    if (size < 2 || i + size >= last) return null
    // 排除 JPEG 头部可能带有位置、原始缩略图或作者信息的 EXIF/XMP、IPTC 和注释段。
    if (marker === 0xe1 || marker === 0xed || marker === 0xfe) {
      if (!clean) clean = new Uint8Array(bytes.length)
      clean.set(bytes.subarray(start, markerStart), written)
      written += markerStart - start
      start = i + size
    }
    // SOF0、SOF1、SOF2 分别覆盖基线、扩展顺序和渐进式 JPEG。
    if (marker >= 0xc0 && marker <= 0xc2) {
      if (frame || size !== 17 || bytes[i + 2] !== 8 || bytes[i + 7] !== 3 ||
          word(i + 3) !== height || word(i + 5) !== width) return null
      frame = true
    }
    if (marker === 0xda) {
      const channels = bytes[i + 2]
      if (!frame || channels < 1 || channels > 3 || size !== 6 + 2 * channels) return null
      if (!clean) return bytes
      clean.set(bytes.subarray(start), written)
      return clean.subarray(0, written + bytes.length - start)
    }
    i += size
  }
  return null
}

function prepareJpegs(pages) {
  const images = []
  let imageBytes = 0
  for (let i = 0; i < pages.length; i++) {
    const { width, height, data } = pages[i] || {}
    const bytes = data instanceof ArrayBuffer ? new Uint8Array(data) : data
    if (bytes instanceof Uint8Array) imageBytes += bytes.length
    if (imageBytes > MAX_BYTES) throw Error('图片总大小超过 32 MB，请先压缩或分批生成')
    const jpeg = bytes instanceof Uint8Array && Number.isInteger(width) && Number.isInteger(height) &&
      width > 0 && height > 0 && readJpeg(bytes, width, height)
    if (!jpeg) throw Error('第 ' + (i + 1) + ' 张图片格式或尺寸异常，请重新选择')
    images.push(jpeg)
  }
  return images
}

const points = n => Number(n.toFixed(3))
function layout(width, height, mode) {
  if (mode === 'fit') {
    const scale = Math.min(0.75, 14400 / Math.max(width, height))
    const w = points(width * scale), h = points(height * scale)
    return { page: [w, h], matrix: [w, 0, 0, h, 0, 0] }
  }
  const [w, h] = width > height ? [841.89, 595.28] : [595.28, 841.89]
  const scale = Math.min((w - 48) / width, (h - 48) / height)
  const x = width * scale, y = height * scale
  return { page: [w, h], matrix: [x, 0, 0, y, (w - x) / 2, (h - y) / 2].map(points) }
}

function createPdf(pages, mode = 'a4') {
  if (!Array.isArray(pages) || !pages.length) throw Error('请选择要转为 PDF 的图片')
  if (pages.length > 32) throw Error('图片过多，请分批生成 PDF')
  if (mode !== 'a4' && mode !== 'fit') throw Error('请选择有效的 PDF 页面尺寸')
  const images = prepareJpegs(pages)

  // 每个片段是单字节控制文本或 JPEG 视图。记录真实字节偏移，最后只分配一次文件缓冲区。
  const parts = [], offsets = []
  let length = 0
  function append(part) {
    parts.push(part)
    length += part.length
  }
  function object(body, stream) {
    offsets.push(length)
    append(offsets.length + ' 0 obj\n<< ' + body)
    if (stream) {
      append(' /Length ' + stream.length + ' >>\nstream\n')
      append(stream)
      append('\nendstream\nendobj\n')
    } else append(' >>\nendobj\n')
  }

  append('%PDF-1.4\n%\xe2\xe3\xcf\xd3\n')
  object('/Type /Catalog /Pages 2 0 R')
  const kids = pages.map((_, i) => (3 + i * 3) + ' 0 R').join(' ')
  object('/Type /Pages /Count ' + pages.length + ' /Kids [' + kids + ']')
  for (let i = 0; i < pages.length; i++) {
    const { width, height } = pages[i]
    const { page, matrix } = layout(width, height, mode)
    const imageId = 4 + 3 * i
    object('/Type /Page /Parent 2 0 R /MediaBox [0 0 ' + page.join(' ') + ']' +
      ' /Resources << /XObject << /Photo ' + imageId + ' 0 R >> >> /Contents ' + (imageId + 1) + ' 0 R')
    object('/Type /XObject /Subtype /Image /Width ' + width + ' /Height ' + height +
      ' /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode', images[i])
    object('', 'q\n' + matrix.join(' ') + ' cm\n/Photo Do\nQ')
  }
  const xref = length, count = offsets.length + 1
  append('xref\n0 ' + count + '\n0000000000 65535 f \n')
  for (const offset of offsets) append(String(offset).padStart(10, '0') + ' 00000 n \n')
  append('trailer\n<< /Size ' + count + ' /Root 1 0 R >>\nstartxref\n' + xref + '\n%%EOF\n')

  const output = new Uint8Array(length)
  let cursor = 0
  for (const part of parts) {
    if (typeof part === 'string') {
      for (let i = 0; i < part.length; i++) output[cursor++] = part.charCodeAt(i)
    } else {
      output.set(part, cursor)
      cursor += part.length
    }
  }
  return output.buffer
}

module.exports = { createPdf, prepareJpegs, layout }
