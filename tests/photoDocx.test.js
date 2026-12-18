'use strict'

const { test } = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')
const { crc32 } = require('node:zlib')
const { createDocx } = require('../miniprogram/lib/photoDocx')

// 测试用项目自带图片，给第二张加标准 JFIF 段以便识别正反顺序。
const raw = fs.readFileSync(path.join(__dirname, '../miniprogram/assets/home.jpg'))
const jfif = Buffer.from('ffe000104a46494600010100000100010000', 'hex')
const second = Buffer.concat([raw.subarray(0, 2), jfif, raw.subarray(2)])
const front = { width: 1110, height: 555, data: Uint8Array.from(raw).buffer }
const padded = Buffer.concat([Buffer.from('outside'), second, Buffer.from('outside')])
const back = { ...front, data: padded.subarray(7, -7) }

// 从目录反查本地文件头，不假定数据区顺序。独立计算每个成员的 CRC。
function readZip(file) {
  assert.ok(file instanceof ArrayBuffer)
  const bytes = Buffer.from(file)
  const end = bytes.length - 22
  assert.equal(bytes.readUInt32LE(end), 0x06054b50)
  const count = bytes.readUInt16LE(end + 10)
  let at = bytes.readUInt32LE(end + 16)
  assert.equal(at + bytes.readUInt32LE(end + 12), end)
  const parts = new Map()
  for (let i = 0; i < count; i++) {
    assert.equal(bytes.readUInt32LE(at), 0x02014b50)
    const local = bytes.readUInt32LE(at + 42)
    assert.equal(bytes.readUInt32LE(local), 0x04034b50)
    assert.deepEqual(bytes.subarray(local + 4, local + 30), bytes.subarray(at + 6, at + 32))
    assert.equal(bytes.readUInt16LE(at + 10), 0)
    const size = bytes.readUInt32LE(at + 20)
    assert.equal(size, bytes.readUInt32LE(at + 24))
    const nameLength = bytes.readUInt16LE(at + 28)
    const name = bytes.toString('ascii', at + 46, at + 46 + nameLength)
    assert.equal(bytes.toString('ascii', local + 30, local + 30 + nameLength), name)
    const start = local + 30 + nameLength + bytes.readUInt16LE(local + 28)
    const data = bytes.subarray(start, start + size)
    assert.equal(crc32(data), bytes.readUInt32LE(at + 16))
    parts.set(name, data)
    at += 46 + nameLength + bytes.readUInt16LE(at + 30) + bytes.readUInt16LE(at + 32)
  }
  assert.equal(at, end)
  assert.equal(parts.size, 6)
  return parts
}

test('Word 的图片按人像面、国徽面依次内嵌，没有外链、原始路径或附加数据', () => {
  const file = createDocx([{ ...front, path: 'private/path/to/card.jpg' }, back])
  const parts = readZip(file)
  assert.deepEqual(parts.get('word/media/front.jpg'), raw)
  assert.deepEqual(parts.get('word/media/back.jpg'), second)
  assert.ok(!Buffer.from(file).includes('private/path'))
  assert.match(parts.get('[Content_Types].xml').toString(), /wordprocessingml\.document\.main\+xml/)
  assert.match(parts.get('_rels/.rels').toString(), /officeDocument" Target="word\/document\.xml"/)
  const links = parts.get('word/_rels/document.xml.rels').toString()
  assert.doesNotMatch(links, /External/)
  assert.match(links, /Id="rId1"[^>]*Target="media\/front.jpg"/)
  assert.match(links, /Id="rId2"[^>]*Target="media\/back.jpg"/)
  const document = parts.get('word/document.xml').toString()
  assert.deepEqual(document.match(/r:embed="[^"]*"/g), ['r:embed="rId1"', 'r:embed="rId2"'])
})

test('竖向 A4 一页无文字，两张可编辑行内图居中，实际尺寸 85.60 × 53.98 mm', () => {
  const xml = readZip(createDocx([front, back])).get('word/document.xml').toString()
  assert.match(xml, /<w:pgSz w:w="11906" w:h="16838" w:orient="portrait"/)
  assert.doesNotMatch(xml, /<w:(?:t|br|pageBreakBefore)\b/)
  assert.match(xml, /w:top="2268"/)
  assert.match(xml, /w:after="850"/)
  const paragraphs = xml.match(/<w:p>.*?<\/w:p>/g)
  assert.equal(paragraphs.length, 2)
  for (const p of paragraphs) {
    assert.match(p, /<w:jc w:val="center"/)
    assert.match(p, /<wp:inline><wp:extent cx="3081600" cy="1943280"/)
    assert.match(p, /<a:ext cx="3081600" cy="1943280"/)
  }
})

test('证件缺面、超量、方向不对或伪造 JPEG 时阻止导出', () => {
  for (const pages of [null, [], [front], [front, back, back]]) assert.throws(() => createDocx(pages), /两张/)
  const square = fs.readFileSync(path.join(__dirname, '../miniprogram/assets/food0.jpg'))
  assert.throws(() => createDocx([front, { data: square, width: 411, height: 411 }]), /横向/)
  for (const bad of [null, { ...back, data: raw.subarray(0, -2) }, { ...back, width: 1111 }])
    assert.throws(() => createDocx([front, bad]), /第 2 张/)
})
