'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { createPdf } = require('../miniprogram/lib/photoPdf')

const asset = name => fs.readFileSync(path.join(__dirname, '../miniprogram/assets/' + name + '.jpg'))
const home = { width: 1110, height: 555, data: Uint8Array.from(asset('home')).buffer }
const photo = asset('food0')
const padded = Buffer.concat([Buffer.from([1, 2]), photo, Buffer.from([3, 4])])
const dish = { width: 411, height: 411, data: padded.subarray(2, -2) }

// 按阅读器的交叉引用定位每个对象。latin1 保持字符串索引与二进制偏移一致。
function inspect(pages, mode) {
  const file = createPdf(pages, mode)
  assert.ok(file instanceof ArrayBuffer)
  const bytes = Buffer.from(file)
  const pdf = bytes.toString('latin1')
  assert.ok(pdf.startsWith('%PDF-1.4\n%'))
  const start = Number(pdf.match(/startxref\n(\d+)\n%%EOF\n$/)[1])
  const lines = pdf.slice(start).split('\n')
  const count = 3 + 3 * pages.length
  assert.deepEqual(lines.slice(0, 3), ['xref', '0 ' + count, '0000000000 65535 f '])
  const offsets = [0]
  for (let i = 1; i < count; i++) {
    const line = lines[i + 2]
    assert.match(line, /^\d{10} 00000 n $/)
    const offset = Number(line.slice(0, 10))
    assert.ok(pdf.startsWith(i + ' 0 obj\n', offset))
    offsets.push(offset)
  }
  offsets.push(start)
  assert.equal(lines[count + 2], 'trailer')
  assert.equal(lines[count + 3], '<< /Size ' + count + ' /Root 1 0 R >>')
  const object = i => pdf.slice(offsets[i], offsets[i + 1])
  function stream(i) {
    const header = object(i).match(/\/Length (\d+) >>\nstream\n/)
    const start = offsets[i] + header.index + header[0].length
    const end = start + Number(header[1])
    assert.equal(pdf.slice(end, offsets[i + 1]), '\nendstream\nendobj\n')
    return bytes.subarray(start, end)
  }
  assert.match(object(1), /\/Catalog \/Pages 2 0 R/)
  assert.ok(object(2).includes('/Count ' + pages.length + ' /Kids [' +
    pages.map((_, i) => (3 + i * 3) + ' 0 R').join(' ') + ']'))
  return pages.map((page, i) => {
    const id = 3 + i * 3
    const body = object(id)
    assert.ok(body.includes('/Photo ' + (id + 1) + ' 0 R'))
    assert.ok(body.includes('/Contents ' + (id + 2) + ' 0 R'))
    assert.match(object(id + 1), /\/Filter \/DCTDecode/)
    assert.deepEqual(stream(id + 1), Buffer.from(page.data))
    const box = body.match(/\/MediaBox \[0 0 ([\d.]+) ([\d.]+)\]/).slice(1).map(Number)
    const matrix = stream(id + 2).toString().match(/^q\n([\d. ]+) cm\n\/Photo Do\nQ$/)[1].split(' ').map(Number)
    return { box, matrix }
  })
}

test('A4 自动横竖、等比居中，保留原顺序、实际 JPEG 字节和每一个交叉引用', () => {
  const [a, b] = inspect([home, dish])
  assert.deepEqual(a.box, [841.89, 595.28])
  assert.deepEqual(b.box, [595.28, 841.89])
  for (const [page, ratio] of [[a, 2], [b, 1]]) {
    const [w, , , h, x, y] = page.matrix
    assert.equal(w / h, ratio)
    assert.ok(x >= 24 && y >= 24)
    assert.ok(Math.abs(w + x * 2 - page.box[0]) <= 0.002)
    assert.ok(Math.abs(h + y * 2 - page.box[1]) <= 0.002)
  }
})

test('原图比例铺满整页，多图交换顺序后没有裁切或额外白边', () => {
  const [a, b] = inspect([dish, home], 'fit')
  assert.equal(a.box[0], a.box[1])
  assert.equal(b.box[0], b.box[1] * 2)
  for (const { box, matrix } of [a, b]) assert.deepEqual(matrix, [box[0], 0, 0, box[1], 0, 0])
})

test('去掉 JPEG 头部 EXIF、IPTC 和注释，保持原图不变', () => {
  const secret = Buffer.from('Exif\0\0private-photo-location')
  const segments = [0xe1, 0xed, 0xfe].map(marker =>
    Buffer.concat([Buffer.from([0xff, marker, 0, 2 + secret.length]), secret]))
  const data = Buffer.concat([photo.subarray(0, 2), ...segments, photo.subarray(2)])
  const withMetadata = createPdf([{ ...dish, data }])
  assert.deepEqual(Buffer.from(withMetadata), Buffer.from(createPdf([dish])))
  assert.ok(data.includes(secret))
})

test('空输入、尺寸错误、截断图片、无效格式、超页数或总大小受限时拒绝生成', () => {
  assert.throws(() => createPdf([]), /请选择/)
  assert.throws(() => createPdf([home], 'unknown'), /页面尺寸/)
  assert.throws(() => createPdf([home, { ...dish, width: 333 }]), /第 2 张/)
  for (const data of [photo.subarray(0, -1), Buffer.from('bad'), Buffer.from('ffd8ffd9', 'hex'), null])
    assert.throws(() => createPdf([{ ...dish, data }]), /第 1 张/)
  assert.throws(() => createPdf(Array(33).fill(dish)), /分批/)
  assert.throws(() => createPdf([{ ...dish, data: new Uint8Array(32 * 1024 * 1024 + 1) }]), /32 MB/)
})
