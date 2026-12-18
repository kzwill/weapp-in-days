'use strict'

// Build directly from the Mini Program sources. Only local application modules
// are included. The preview never needs an HTTP server or an account.
const fs = require('node:fs')
const path = require('node:path')
const root = path.resolve(__dirname, '../..')
const entry = '/pages/index/index'
const read = file => fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, '')
const mime = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.webp': 'image/webp', '.svg': 'image/svg+xml', '.gif': 'image/gif', '.woff2': 'font/woff2' }

// XML parsers reject the unescaped && and comparison operators in WXML.
// Keep bindings as text until their lexical scope is known at render time.
function parseWxml(source) {
  const root = { children: [] }
  const stack = [root]
  const entity = { amp: '&', lt: '<', gt: '>', apos: "'", quot: '"', nbsp: '\xa0' }
  const decode = s => s.replace(/&(amp|lt|gt|apos|quot|nbsp);/g, (_, key) => entity[key])
  const tokens = /<!--[\s\S]*?-->|<\/?[\w-]+(?:"[^"]*"|'[^']*'|[^"'>])*>|(?:\{\{[\s\S]*?\}\}|[^{<]|\{(?!\{))+/gy
  let offset = 0
  for (const [token] of source.matchAll(tokens)) {
    offset += token.length
    if (token.startsWith('<!--')) continue
    const parent = stack[stack.length - 1]
    if (token.startsWith('</')) {
      if (token.slice(2, -1).trim() !== parent.tag) throw Error('Unbalanced WXML near ' + token)
      stack.pop()
    } else if (token[0] === '<') {
      const [, tag, tail] = token.match(/^<([\w-]+)([\s\S]*)>$/)
      const attrs = {}
      for (const [, key, a, b] of tail.matchAll(/([\w.:-]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'))?/g)) {
        attrs[key] = (a ?? b) === undefined ? true : decode(a ?? b)
      }
      const node = { tag, attrs, children: [] }
      parent.children.push(node)
      if (!token.endsWith('/>')) stack.push(node)
    } else if (token.trim()) {
      parent.children.push({ text: decode(token.replace(/^\s*\n\s*|\s*\n\s*$/g, '')) })
    }
  }
  if (offset !== source.length || stack.length !== 1) throw Error('Invalid WXML near ' + source.slice(offset, offset + 90))
  return root.children
}

function sources(dir) {
  function local(file) { return path.join(dir, file) }
  function resolve(from, name) { return path.posix.resolve(path.posix.dirname(from), name) }
  function wxml(file) {
    return read(local(file)).replace(/<(?:include|import)\s+src=["']([^"']+)["']\s*\/?>/g,
      (_, name) => wxml(resolve(file, name)))
  }
  function wxss(file) {
    if (!fs.existsSync(local(file))) return ''
    return read(local(file))
      .replace(/@import\s+["']([^"']+)["']\s*;?/g, (_, name) => wxss(resolve(file, name)))
      .replace(/url\(\s*['"]?((?:\.\.?\/|\/assets\/)[^)'"]+)['"]?\s*\)/g, (_, name) =>
        'url("' + assets[resolve(file, name)] + '")')
      .replace(/(^|[\s,>{}])image(?=[:\s,>{.])/g, '$1img')
  }
  const assets = {}, modules = {}
  function images(folder) {
    if (!fs.existsSync(local(folder))) return
    for (const f of fs.readdirSync(local(folder), { withFileTypes: true })) {
      const file = folder + '/' + f.name
      const type = mime[path.extname(file).toLowerCase()]
      if (f.isDirectory()) images(file)
      else if (type) assets[file] = 'data:' + type + ';base64,' + fs.readFileSync(local(file)).toString('base64')
    }
  }
  function add(file) {
    const id = [file, file + '.js', file + '/index.js', file + '.json'].find(name =>
      fs.statSync(local(name), { throwIfNoEntry: false })?.isFile())
    if (!id) throw Error('Cannot resolve ' + file)
    if (Object.hasOwn(modules, id)) return
    // A published local demo should not contain the owner's cloud identifiers.
    const code = id === '/config.js' ? "module.exports = {env:'', templateId:''}" : read(local(id))
    modules[id] = id.endsWith('.json') ? 'module.exports = ' + code : code
    for (const [, name] of code.matchAll(/\brequire\s*\(\s*['"]([./][^'"]*)['"]\s*\)/g)) {
      add(resolve(id, name))
    }
  }
  images('/assets')
  add(entry)
  const tree = parseWxml(wxml(entry + '.wxml'))
  const css = wxss('/app.wxss') + '\n' + wxss(entry + '.wxss')
  const license = modules['/lib/calendar/years.js'] && read(local('/lib/calendar/LICENSE'))
  return { entry, tree, modules, assets, css, license }
}

const inline = s => JSON.stringify(s).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029')
function renderHTML(info) {
  const resource = file => read(path.join(__dirname, file))
  const app = resource('device.html').replace('/* BUNDLED_CODE */', () => [
    'const bundle = ' + inline(info) + ';',
    resource('platform.js'), resource('render.js')
  ].join('\n'))
  const page = resource('shell.html').replace('/* DEVICE */', () => inline(app))
  return info.license ? page + '\n<!--\n' + info.license + '\n-->\n' : page
}

if (require.main === module) {
  const result = renderHTML(sources(path.join(root, 'miniprogram')))
  const out = path.join(root, '预览.html')
  fs.writeFileSync(out, result)
  console.log('Generated ' + out + ' (' + Math.round(Buffer.byteLength(result) / 1024) + ' KB)')
}

module.exports = { sources, parseWxml, renderHTML }
