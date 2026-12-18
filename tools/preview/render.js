// Lightweight WXML renderer for this page. All expressions and module bodies
// come from bundled source files. Values from storage are rendered as text.
const expressions = new Map()
const cssUnits = str => str.replace(/(-?[\d.]+)rpx\b/g, (_, n) => Number(n) * innerWidth / 750 + 'px')
  .replace(/(?:env|constant)\(safe-area-inset-bottom(?:,[^)]*)?\)/g, 'var(--safe-bottom)')
function evaluate(source, scope) {
  if (!expressions.has(source)) expressions.set(source, new Function('ctx', 'with(ctx){return (' + source + ')}'))
  try {
    return expressions.get(source)(scope)
  } catch (e) {
    if (e instanceof ReferenceError || e instanceof TypeError) return undefined
    throw e
  }
}
function binding(value, scope) {
  if (typeof value !== 'string' || !value.includes('{{')) return value
  if (value.startsWith('{{') && value.indexOf('}}') === value.length - 2) return evaluate(value.slice(2, -2), scope)
  return value.replace(/\{\{([\s\S]*?)\}\}/g, (_, code) => evaluate(code, scope) ?? '')
}
const templates = {}
function nodes(children, scope, prefix = '') {
  const result = []
  let branch = false
  children.forEach(({ text, tag, attrs: a, children: kids }, i) => {
    const id = prefix + i
    if (!tag) {
      result.push({ key: id, text: String(binding(text, scope) ?? '') })
      return
    }
    if (tag === 'template' && a.name) {
      templates[a.name] = kids
      return
    }
    function render(key, ctx) {
      if ('wx:if' in a) {
        branch = !!binding(a['wx:if'], ctx)
        if (!branch) return
      } else if ('wx:elif' in a) {
        if (branch) return
        branch = !!binding(a['wx:elif'], ctx)
        if (!branch) return
      } else if ('wx:else' in a && branch) return
      if (tag === 'block') result.push(...nodes(kids, ctx, key + '.'))
      else if (tag === 'template') {
        const name = binding(a.is, ctx)
        const data = a.data ? evaluate('{' + a.data.slice(2, -2) + '}', ctx) : ctx
        result.push(...nodes(templates[name] || [], data, key + '.' + name + '.'))
      } else {
        const attrs = {}, dataset = {}
        for (const [name, value] of Object.entries(a)) {
          if (name.startsWith('wx:')) continue
          attrs[name] = binding(value, ctx)
          if (name.startsWith('data-')) {
            dataset[name.slice(5).replace(/-(\w)/g, (_, s) => s.toUpperCase())] = attrs[name]
          }
        }
        result.push({ key, tag, attrs, dataset, children: nodes(kids, ctx) })
      }
    }
    if ('wx:for' in a) {
      const items = binding(a['wx:for'], scope)
      Object.entries(items || {}).forEach(([index, item]) => {
        const loop = Object.create(scope)
        loop[a['wx:for-index'] || 'index'] = Array.isArray(items) ? Number(index) : index
        loop[a['wx:for-item'] || 'item'] = item
        const key = a['wx:key'] === '*this' ? item : item?.[a['wx:key']]
        render(id + ':' + String(key ?? index), loop)
      })
    } else render(id, scope)
  })
  return result
}

const events = /^(bind|catch):?(tap|change|changing|input|focus|blur|confirm|error|load|scroll|touchstart|touchmove|touchend|touchcancel)$/
const domEvent = {
  tap: 'click', changing: 'input', confirm: 'keydown',
  touchstart: 'pointerdown', touchmove: 'pointermove', touchend: 'pointerup', touchcancel: 'pointercancel'
}
const activeTouches = new Map()
let draggedPointer = null
function touchPoint({ pointerId, clientX, clientY, pageX, pageY }) {
  return { identifier: pointerId, clientX, clientY, pageX, pageY }
}
// Update once per pointer, even if several nested handlers receive the event.
document.addEventListener('pointerdown', e => {
  draggedPointer = null
  if (e.button === 0) {
    const point = touchPoint(e)
    activeTouches.set(e.pointerId, { start: point, point })
  }
}, true)
document.addEventListener('pointermove', e => {
  const touch = activeTouches.get(e.pointerId)
  if (!touch) return
  touch.point = touchPoint(e)
  if (touch.handled && Math.hypot(e.clientX - touch.start.clientX, e.clientY - touch.start.clientY) > 5) {
    touch.dragged = true
  }
}, true)
for (const name of ['pointerup', 'pointercancel']) {
  document.addEventListener(name, e => {
    if (activeTouches.get(e.pointerId)?.dragged) draggedPointer = e.pointerId
    activeTouches.delete(e.pointerId)
  }, true)
}
function details(elem) {
  return { id: elem.id, dataset: elem.__wx?.dataset || {} }
}
function listen(elem, prop) {
  const [, mode, type] = prop.match(events)
  const touch = type.startsWith('touch')
  if (type === 'tap') elem.dataset.simTap = ''
  elem.addEventListener(domEvent[type] || type, e => {
    if (type === 'confirm' && (e.key !== 'Enter' || e.isComposing)) return
    // Browsers can synthesize a click after a captured drag. Keep genuine taps.
    if (type === 'tap' && e.detail && draggedPointer != null && (e.pointerId == null || e.pointerId === draggedPointer)) return
    if (touch) {
      const active = activeTouches.get(e.pointerId)
      if ((type === 'touchstart' || type === 'touchmove') && !active) return
      if (type === 'touchend' && e.button !== 0) return
      if (type === 'touchstart') {
        active.handled = true
        if (e.isTrusted) e.target.setPointerCapture(e.pointerId)
      }
    }
    if (mode === 'catch') {
      e.stopPropagation()
      if (touch && e.cancelable) e.preventDefault()
    }
    const node = elem.__wx
    const handler = node.attrs[prop]
    if (!handler || node.attrs.disabled) return
    if (!page[handler]) throw Error('Missing Page handler: ' + handler)
    const input = e.target
    let value = input.value
    if (node.tag === 'slider') value = Number(input.value)
    if (node.tag === 'switch') value = input.checked
    if (node.tag === 'picker' && input.nodeName === 'SELECT') value = input.selectedIndex
    const res = page[handler]({
      type, target: details(input), currentTarget: details(elem), timeStamp: e.timeStamp,
      ...(touch && { touches: Array.from(activeTouches.values(), t => t.point), changedTouches: [touchPoint(e)] }),
      detail: { value, cursor: input.selectionStart, scrollTop: elem.scrollTop, x: e.clientX, y: e.clientY }
    })
    if (type === 'input' && typeof res === 'string' && !e.isComposing) input.value = res
  })
}

function updatePicker(elem, attrs) {
  const mode = attrs.mode || 'selector'
  let field = elem.lastElementChild
  if (field?.dataset?.mode !== mode) {
    if (field?.classList.contains('sim-native')) field.remove()
    field = el(mode === 'selector' ? 'select' : 'input', '', 'sim-native')
    field.dataset.mode = mode
    elem.append(field)
  }
  field.disabled = !!attrs.disabled
  const label = elem.firstElementChild !== field ? elem.firstElementChild?.textContent.trim() : ''
  field.setAttribute('aria-label', attrs['aria-label'] || label || '选择')
  if (mode === 'selector') {
    const list = (attrs.range || []).map(v => String(attrs['range-key'] ? v[attrs['range-key']] : v))
    if (JSON.stringify(list) !== field.dataset.options) {
      field.dataset.options = JSON.stringify(list)
      field.replaceChildren(...list.map((label, i) => new Option(label, String(i))))
    }
    // A selector without an explicit value can display the current option in
    // its label. Do not reset it to 0 on every setData, or "全部" cannot fire.
    field.selectedIndex = attrs.value == null ? Math.max(0, list.indexOf(label)) : Number(attrs.value)
  } else {
    field.type = mode === 'time' ? 'time' : attrs.fields === 'month' ? 'month' : 'date'
    field.min = attrs.start || ''
    field.max = attrs.end || ''
    field.value = attrs.value || ''
    field.onclick = () => {
      if (field.showPicker && !field.disabled) {
        try { field.showPicker() } catch (_) { /* use the built-in input */ }
      }
    }
  }
}
function updateElement(elem, node) {
  const { attrs, tag } = node
  const prev = elem.__wx?.attrs || {}
  elem.__wx = node
  for (const [key, value] of Object.entries(attrs)) {
    if (events.test(key) && !(key in prev)) listen(elem, key)
    if (value === prev[key]) continue
    if (key === 'style') elem.style.cssText = cssUnits(value || '')
    else if (key === 'class') elem.className = value || ''
    else if (key === 'hidden' || key === 'disabled') elem[key] = !!value
    else if (['id', 'placeholder', 'name', 'alt'].includes(key) || /^(data-|aria-)/.test(key)) {
      elem.setAttribute(key, value ?? '')
    }
  }
  if (tag === 'image') {
    if (prev.src !== attrs.src) elem.src = sourceUrl(attrs.src)
    if (attrs.mode === 'widthFix') elem.style.height = 'auto'
    if (attrs.mode === 'aspectFill') elem.style.objectFit = 'cover'
    if (attrs.mode === 'aspectFit') elem.style.objectFit = 'contain'
  } else if (tag === 'input' || tag === 'textarea') {
    if (!elem.__ime) {
      elem.__ime = true
      elem.addEventListener('compositionstart', () => { elem.__composing = true })
      elem.addEventListener('compositionend', () => { elem.__composing = false })
    }
    if (tag === 'input') {
      elem.type = attrs.password ? 'password' : 'text'
      elem.inputMode = ({ number: 'numeric', digit: 'decimal' })[attrs.type] || 'text'
    }
    if (Number(attrs.maxlength) >= 0) elem.maxLength = Number(attrs.maxlength)
    if (!elem.__composing && 'value' in attrs && elem.value !== String(attrs.value ?? '')) elem.value = attrs.value ?? ''
    if (attrs.focus && !prev.focus) queueMicrotask(() => elem.focus())
  } else if (tag === 'scroll-view') {
    if (attrs['scroll-x']) elem.style.overflowX = 'auto'
    if (attrs['scroll-y']) elem.style.overflowY = 'auto'
    if (prev['scroll-top'] !== attrs['scroll-top']) elem.scrollTop = Number(attrs['scroll-top'])
  } else if (tag === 'slider') {
    let control = elem.firstChild
    if (!control) {
      control = el('input', '', 'sim-native')
      control.type = 'range'
      elem.append(control)
    }
    control.min = attrs.min ?? 0
    control.max = attrs.max ?? 100
    control.step = attrs.step ?? 1
    if (String(attrs.value) !== control.value) control.value = attrs.value ?? 0
    control.style.accentColor = attrs.activeColor || '#eb633c'
    control.style.setProperty('--pos',100*(control.value-control.min)/(control.max-control.min || 1)+'%')
    control.disabled = !!attrs.disabled
    control.setAttribute('aria-label', attrs['aria-label'] || '拖动调整')
  } else if (tag === 'switch') {
    let checkbox = elem.firstChild
    if (!checkbox) {
      checkbox = el('input', '', 'sim-native')
      checkbox.type = 'checkbox'
      elem.append(checkbox)
    }
    checkbox.style.setProperty('--switch-color', attrs.color || '#07c160')
    checkbox.checked = !!attrs.checked
    checkbox.disabled = !!attrs.disabled
  }
}

// Reuse keyed DOM nodes so input focus, IME composition and scroll positions
// survive setData. Picker and switch controls are maintained separately.
function patch(parent, children) {
  const old = new Map()
  for (const child of parent.childNodes) if (child.__wx) old.set(child.__wx.key, child)
  const next = children.map(node => {
    const existing = old.get(node.key)
    if (existing && existing.__wx.tag === node.tag) {
      old.delete(node.key)
      return existing
    }
    if (!node.tag) return document.createTextNode('')
    return document.createElement(node.tag === 'image' ? 'img' : node.tag)
  })
  old.forEach(item => item.remove())
  children.forEach((node, i) => {
    const elem = next[i]
    if (parent.childNodes[i] !== elem) parent.insertBefore(elem, parent.childNodes[i] || null)
    if (!node.tag) {
      elem.__wx = node
      if (elem.data !== node.text) elem.data = node.text
    } else {
      updateElement(elem, node)
      if (node.tag !== 'switch' && node.tag !== 'slider') patch(elem, node.children)
      if (node.tag === 'picker') updatePicker(elem, node.attrs)
    }
  })
}

const cache = {}
function loadModule(id) {
  const path = [id, id + '.js', id + '/index.js', id + '.json'].find(p => p in bundle.modules)
  if (!path) throw Error('Module missing: ' + id)
  if (cache[path]) return cache[path].exports
  const module = cache[path] = { exports: {} }
  const require = name => {
    const file = new URL(name, 'https://local.invalid' + path).pathname
    return loadModule(decodeURIComponent(file))
  }
  new Function('module', 'exports', 'require', bundle.modules[path] + '\n//# sourceURL=' + path)(module, module.exports, require)
  return module.exports
}
const host = document.querySelector('page')
const draw = () => patch(host, nodes(bundle.tree, page.data))
function reflow() {
  byId('app-wxss').textContent = cssUnits(bundle.css)
  if (page) draw()
}
let page
window.Page = definition => {
  page = definition
  page.setData = function(changes, done) {
    for (const [path, value] of Object.entries(changes)) {
      let ctx = page.data
      const parts = path.replace(/\[(\d+)\]/g, '.$1').split('.')
      if (parts.some(k => ['__proto__', 'constructor', 'prototype'].includes(k))) continue
      const last = parts.pop()
      for (const part of parts) ctx = ctx[part] ||= {}
      ctx[last] = value
    }
    draw()
    if (done) queueMicrotask(() => done.call(page))
  }
  // Exposed only in this standalone preview for layout regression tests.
  window.__miniPage = page
}
window.getCurrentPages = () => [page]
loadModule(bundle.entry)
reflow()
page.onLoad?.({})
page.onShow?.()
page.onReady?.()
document.addEventListener('visibilitychange', () => document.hidden ? page.onHide?.() : page.onShow?.())
window.addEventListener('resize', () => {
  const detail = { size: { windowWidth: innerWidth, windowHeight: innerHeight } }
  resizeCallbacks.forEach(fn => fn(detail))
  page.onResize?.(detail)
  reflow()
})
window.addEventListener('scroll', () => page.onPageScroll?.({ scrollTop: scrollY }), { passive: true })
window.addEventListener('pagehide', () => page.onUnload?.())
