const years = require('./calendar/years')

const DAY = 86400000
const UTC8 = 8 * 3600000
const FIRST = 1901
const LAST = FIRST + years.length - 1
const MONTHS = ['正', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '腊']

// 日期按自然日计算，只在读取“今天”和生成提醒时间戳时换算北京时间。
function format(ms) {
  const d = new Date(ms)
  const y = d.getUTCFullYear()
  return y >= 1000 && y <= 9999 ? d.toISOString().slice(0, 10) : ''
}

function parse(date) {
  if (typeof date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(date)) return NaN
  const ms = Date.UTC(+date.slice(0, 4), +date.slice(5, 7) - 1, +date.slice(8))
  return format(ms) === date ? ms : NaN
}

function valid(date) {
  return Number.isFinite(parse(date))
}

function today(nowMs = Date.now()) {
  return Number.isFinite(nowMs) ? format(nowMs + UTC8) : ''
}

function shift(date, days) {
  return Number.isInteger(days) ? format(parse(date) + days * DAY) : ''
}

function diff(a, b) {
  return (parse(a) - parse(b)) / DAY
}

function weekday(date) {
  const day = new Date(parse(date)).getUTCDay()
  return Number.isNaN(day) ? '' : '周' + '日一二三四五六'[day]
}

function at(date, time, leadDays = 0) {
  if (!Number.isInteger(leadDays) || leadDays < 0 || typeof time !== 'string' ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(time)) return NaN
  const minutes = +time.slice(0, 2) * 60 + +time.slice(3)
  return parse(date) - leadDays * DAY + minutes * 60000 - UTC8
}

function newYear(year) {
  return Date.UTC(year, 0, 1 + years[year - FIRST][0])
}

function monthLength(mask, index) {
  return 29 + ((mask >> index) & 1)
}

function lunarParts(date) {
  const ms = parse(date)
  if (!Number.isFinite(ms) || ms < newYear(FIRST)) return null
  let year = Math.min(new Date(ms).getUTCFullYear(), LAST)
  if (ms < newYear(year)) year--
  const [, leap, mask] = years[year - FIRST]
  let offset = (ms - newYear(year)) / DAY
  for (let i = 0; i < (leap ? 13 : 12); i++) {
    const size = monthLength(mask, i)
    if (offset < size) {
      return { year, month: leap && i >= leap ? i : i + 1, day: offset + 1, leap: leap === i && i !== 0 }
    }
    offset -= size
  }
  return null
}

function lunar(date) {
  const parts = lunarParts(date)
  if (!parts) return ''
  const { month, day, leap } = parts
  const label = day % 10 === 0
    ? ['初十', '二十', '三十'][day / 10 - 1]
    : '初十廿'[Math.floor(day / 10)] + '一二三四五六七八九'[day % 10 - 1]
  return (leap ? '闰' : '') + MONTHS[month - 1] + '月' + label
}

// 闰月事件每年只过一次。无同名闰月时用普通月份，三十在小月取廿九。
function lunarAnniversary(year, origin) {
  const info = years[year - FIRST]
  if (!info) return ''
  const [, leap, mask] = info
  let index = origin.month - 1
  if (leap && (leap < origin.month || (leap === origin.month && origin.leap))) index++
  let offset = Math.min(origin.day, monthLength(mask, index)) - 1
  for (let i = 0; i < index; i++) offset += monthLength(mask, i)
  return format(newYear(year) + offset * DAY)
}

function solarAnniversary(year, monthIndex, day) {
  const last = new Date(Date.UTC(year, monthIndex + 1, 0)).getUTCDate()
  return format(Date.UTC(year, monthIndex, Math.min(day, last)))
}

// 含当天。一次性事件保留原日期，便于显示逾期。重复始终以原始日期为锚点。
function occurrence(data, fromDate = today()) {
  if (!data || !valid(data.date) || !valid(fromDate)) return ''
  const { date, calendar = 'solar', repeat = 'none' } = data
  if (calendar === 'lunar') {
    const origin = lunarParts(date)
    if (!origin || (repeat !== 'none' && repeat !== 'year')) return ''
    if (repeat === 'none' || date >= fromDate) return date
    const from = lunarParts(fromDate)
    if (!from) return ''
    const next = lunarAnniversary(from.year, origin)
    return next >= fromDate ? next : lunarAnniversary(from.year + 1, origin)
  }
  if (calendar !== 'solar' || !['none', 'day', 'week', 'month', 'year'].includes(repeat)) return ''
  if (repeat === 'none' || date >= fromDate) return date
  if (repeat === 'day') return fromDate
  if (repeat === 'week') return shift(fromDate, (7 - diff(fromDate, date) % 7) % 7)

  const year = +fromDate.slice(0, 4)
  const month = +(repeat === 'month' ? fromDate : date).slice(5, 7) - 1
  const day = +date.slice(8)
  const next = solarAnniversary(year, month, day)
  return next >= fromDate ? next : solarAnniversary(year, month + (repeat === 'month' ? 1 : 12), day)
}

module.exports = { today, shift, diff, valid, weekday, lunar, occurrence, at }
