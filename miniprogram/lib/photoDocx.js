'use strict'

const { prepareJpegs } = require('./photoPdf')

// ZIP 使用 STORE，JPEG 本身已经压缩。文件名和 XML 只包含固定 ASCII 文本。
const crcTable = new Uint32Array(256)
for (let n = 0; n < 256; n++) {
  let c = n
  for (let bit = 0; bit < 8; bit++) c = (c >>> 1) ^ ((c & 1) ? 0xedb88320 : 0)
  crcTable[n] = c
}

function crc32(bytes) {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) c = (c >>> 8) ^ crcTable[(c ^ bytes[i]) & 255]
  return (c ^ 0xffffffff) >>> 0
}

function ascii(text) {
  const bytes = new Uint8Array(text.length)
  for (let i = 0; i < text.length; i++) bytes[i] = text.charCodeAt(i)
  return bytes
}

function zip(files) {
  const entries = files.map(([name, value]) => {
    const data = typeof value === 'string' ? ascii(value) : value
    return { name: ascii(name), data, crc: crc32(data) }
  })
  const size = entries.reduce((n, file) => n + 30 + 46 + 2 * file.name.length + file.data.length, 22)
  const out = new Uint8Array(size)
  const view = new DataView(out.buffer)
  let cursor = 0
  function u16(value) { view.setUint16(cursor, value, true); cursor += 2 }
  function u32(value) { view.setUint32(cursor, value, true); cursor += 4 }
  function put(bytes) { out.set(bytes, cursor); cursor += bytes.length }
  function fields(file) {
    u16(20)
    u16(0)
    u16(0) // STORE
    u16(0)
    u16(0x21) // 固定日期 1980-01-01
    u32(file.crc)
    u32(file.data.length)
    u32(file.data.length)
    u16(file.name.length)
    u16(0)
  }
  for (const file of entries) {
    file.offset = cursor
    u32(0x04034b50)
    fields(file)
    put(file.name)
    put(file.data)
  }
  const directory = cursor
  for (const file of entries) {
    u32(0x02014b50)
    u16(20)
    fields(file)
    u16(0)
    u16(0)
    u16(0)
    u32(0)
    u32(file.offset)
    put(file.name)
  }
  const length = cursor - directory
  u32(0x06054b50)
  u16(0)
  u16(0)
  u16(entries.length)
  u16(entries.length)
  u32(length)
  u32(directory)
  u16(0)
  return out.buffer
}

const xml = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>'
const ns = 'http://schemas.openxmlformats.org/'
const relationships = ns + 'officeDocument/2006/relationships'
const picture = ns + 'drawingml/2006/picture'
const types = xml + '<Types xmlns="' + ns + 'package/2006/content-types">' +
  '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
  '<Default Extension="xml" ContentType="application/xml"/>' +
  '<Default Extension="jpg" ContentType="image/jpeg"/>' +
  '<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>' +
  '</Types>'

function rels(type, paths) {
  return xml + '<Relationships xmlns="' + ns + 'package/2006/relationships">' +
    paths.map((path, i) => '<Relationship Id="rId' + (i + 1) + '" Type="' + relationships + '/' + type +
      '" Target="' + path + '"/>').join('') + '</Relationships>'
}

// 1 mm = 36000 EMU。行内图和图片本身都设为 85.60 × 53.98 mm，可在 Word 中分别选中编辑。
const extent = ' cx="3081600" cy="1943280"'
function card(id, gap) {
  const label = ' id="' + id + '" name="Picture ' + id + '"'
  return '<w:p><w:pPr><w:spacing w:before="0" w:after="' + gap + '" w:line="240" w:lineRule="auto"/>' +
    '<w:jc w:val="center"/></w:pPr><w:r><w:drawing><wp:inline>' +
    '<wp:extent' + extent + '/><wp:docPr' + label + '/>' +
    '<wp:cNvGraphicFramePr><a:graphicFrameLocks noChangeAspect="1"/></wp:cNvGraphicFramePr>' +
    '<a:graphic><a:graphicData uri="' + picture + '"><pic:pic>' +
    '<pic:nvPicPr><pic:cNvPr' + label + '/><pic:cNvPicPr/></pic:nvPicPr>' +
    '<pic:blipFill><a:blip r:embed="rId' + id + '"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>' +
    '<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext' + extent + '/></a:xfrm>' +
    '<a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic>' +
    '</wp:inline></w:drawing></w:r></w:p>'
}

// 页面单位为 1/20 磅。竖版 A4，上留约 40 mm，两图间加 15 mm 段距。
const documentXml = xml + '<w:document xmlns:w="' + ns + 'wordprocessingml/2006/main"' +
  ' xmlns:wp="' + ns + 'drawingml/2006/wordprocessingDrawing" xmlns:a="' + ns + 'drawingml/2006/main"' +
  ' xmlns:pic="' + picture + '" xmlns:r="' + relationships + '"><w:body>' +
  card(1, 850) + card(2, 0) +
  '<w:sectPr><w:pgSz w:w="11906" w:h="16838" w:orient="portrait"/>' +
  '<w:pgMar w:top="2268" w:right="1134" w:bottom="1134" w:left="1134" w:header="0" w:footer="0" w:gutter="0"/>' +
  '</w:sectPr></w:body></w:document>'

// 调用端先按证件比例裁好并校正方向，顺序固定为人像面、国徽面。
function createDocx(pages) {
  if (!Array.isArray(pages) || pages.length !== 2) throw Error('请选择人像面和国徽面两张图片')
  const images = prepareJpegs(pages)
  if (pages.some(p => p.width <= p.height)) throw Error('请先将证件两面调整为横向')
  return zip([
    ['[Content_Types].xml', types],
    ['_rels/.rels', rels('officeDocument', ['word/document.xml'])],
    ['word/document.xml', documentXml],
    ['word/_rels/document.xml.rels', rels('image', ['media/front.jpg', 'media/back.jpg'])],
    ['word/media/front.jpg', images[0]],
    ['word/media/back.jpg', images[1]]
  ])
}

module.exports = { createDocx }
