'use strict'

const { check, validId } = require('./storage')

const text = (value, max = 160) => typeof value === 'string' && value.length <= max
const label = value => text(value) && value.trim().length > 0
const amount = value => Number.isFinite(value) && value >= 0 && value <= 1e9
const object = value => value && typeof value === 'object'
  && (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
const ownKeys = (value, names) => object(value) && Object.keys(value).every(name => names.includes(name))
const date = value => text(value, 10) && /^\d{4}-\d\d-\d\d$/.test(value)
  && Number.isFinite(Date.parse(value)) && new Date(value).toISOString().slice(0, 10) === value

const food = value => label(value.name) && value.name.length <= 40 && amount(value.qty) && text(value.unit, 12)
const ingredient = value => ownKeys(value, ['name', 'qty', 'unit']) && food(value)
const photo = value => text(value, 96000) && (value === '' ||
  /^data:image\/jpeg;base64,[a-zA-Z0-9+/]+=*$/.test(value))
const image = value => photo(value) || (text(value) && /^\/assets\/food\d\.jpg$/.test(value))

// 与小程序 foodSchema 及 dates.valid 的四位年份范围保持一致。
const kitchenDate = value => date(value) && value[0] !== '0'
const ref = (value, prefix) => validId(value) && value.startsWith(prefix)
function validUsed(items) {
  if (!Array.isArray(items) || items.length > 60) return false
  const seen = new Set()
  for (const item of items) {
    if (!ownKeys(item, ['stockId', 'name', 'qty', 'unit']) || !ref(item.stockId, 'stock_')
      || seen.has(item.stockId) || !food(item) || item.qty <= 0) return false
    seen.add(item.stockId)
  }
  return true
}

// 私人礼金、日程、提醒偏好不能随嵌套字段传入。
const validators = {
  recipe: d => ownKeys(d, ['title', 'type', 'meal', 'minutes', 'photo', 'ingredients', 'steps'])
    && label(d.title) && text(d.type, 32) && text(d.meal, 32)
    && amount(d.minutes) && image(d.photo)
    && Array.isArray(d.ingredients) && d.ingredients.length <= 100 && d.ingredients.every(ingredient)
    && text(d.steps, 10000),
  order: d => ownKeys(d, ['day', 'recipeId', 'title', 'owner'])
    && date(d.day) && validId(d.recipeId) && d.recipeId.startsWith('recipe_') && label(d.title) && text(d.owner),
  buy: d => ownKeys(d, ['name', 'qty', 'unit', 'done', 'day', 'generated'])
    && food(d) && date(d.day) && typeof d.done === 'boolean' && typeof d.generated === 'boolean',
  stock: d => ownKeys(d, ['name', 'qty', 'unit', 'zone', 'date', 'expires', 'source', 'credited'])
    && food(d) && ['冷藏', '冷冻', '常温'].includes(d.zone) && kitchenDate(d.date)
    && (d.expires === '' || kitchenDate(d.expires)) && amount(d.credited)
    && (d.source === '' ? d.credited === 0 : ref(d.source, 'buy_')),
  cook: d => ownKeys(d, ['title', 'recipeId', 'date', 'meal', 'chef', 'owner', 'taste', 'note', 'photo', 'used'])
    && label(d.title) && d.title.length <= 60 && (d.recipeId === '' || ref(d.recipeId, 'recipe_'))
    && kitchenDate(d.date) && ['早餐', '午餐', '晚餐', '加餐'].includes(d.meal)
    && ['me', 'partner', 'both'].includes(d.chef) && (d.owner === '' || validId(d.owner))
    && ['', '好吃', '还行', '要改进'].includes(d.taste) && text(d.note, 300) && photo(d.photo)
    && validUsed(d.used),
  anniv: d => ownKeys(d, ['title', 'date', 'calendar', 'repeat', 'love'])
    && label(d.title) && date(d.date) && ['solar', 'lunar'].includes(d.calendar)
    && ['none', 'day', 'week', 'month', 'year'].includes(d.repeat) && typeof d.love === 'boolean'
}

function record(change, uid, now) {
  check(ownKeys(change, ['id', 'kind', 'updated', 'deleted', 'by', 'data']),
    'BAD_RECORD', '记录包含不支持的字段')
  const { id, kind, updated, deleted = 0, data } = change
  check(typeof kind === 'string' && Object.prototype.hasOwnProperty.call(validators, kind),
    'PRIVATE', '此类记录不允许共享')
  check(validId(id) && id.startsWith(kind + '_'), 'BAD_RECORD', '共享记录编号有误')
  check(Number.isSafeInteger(updated) && updated > 0 && updated <= now + 300000,
    'CLOCK', '记录时间异常，请核对手机时间')
  check(Number.isSafeInteger(deleted) && deleted >= 0 && deleted <= updated)
  check((deleted > 0 && ownKeys(data, [])) || validators[kind](data),
    'BAD_RECORD', '共享内容格式不正确，请检查后重试')
  check(Buffer.byteLength(JSON.stringify(change)) <= 125000, 'TOO_LARGE', '记录太大，请缩小图片或减少文字')
  return { id, kind, updated, deleted, by: uid, data }
}

module.exports = { record, label }
