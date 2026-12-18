const test = require('node:test')
const assert = require('node:assert/strict')
const { today, shift, diff, valid, weekday, lunar, occurrence, at } = require('../miniprogram/lib/dates')

test('北京时间切日、跨年提前提醒与星期', () => {
  assert.equal(today(Date.UTC(2026, 11, 31, 15, 59, 59, 999)), '2026-12-31')
  assert.equal(today(Date.UTC(2026, 11, 31, 16)), '2027-01-01')
  assert.equal(at('2027-01-02', '09:30', 3), Date.UTC(2026, 11, 30, 1, 30))
  assert.equal(at('2027-01-01', '00:00'), Date.UTC(2026, 11, 31, 16))
  assert.equal(weekday('2026-12-17'), '周四')
  assert.equal(weekday('2026-12-20'), '周日')
})

test('自然日严格校验，错误日期和时间不生成有效时间戳', () => {
  assert.equal(valid('2000-02-29'), true)
  for (const date of ['1900-02-29', '2100-02-29', '2026-4-1', '2026-04-31', '2026-13-01', '', null]) {
    assert.equal(valid(date), false)
    assert.equal(weekday(date), '')
    assert.equal(shift(date, 1), '')
    assert.equal(occurrence({ date }), '')
    assert.ok(Number.isNaN(at(date, '09:00')))
  }
  for (const time of ['8:00', '09:60', '24:00', '23:20:50', '']) {
    assert.ok(Number.isNaN(at('2026-01-01', time)))
  }
  assert.ok(Number.isNaN(at('2026-01-01', '10:00', -1)))
  assert.equal(shift('2024-03-01', -1), '2024-02-29')
  assert.equal(diff('2024-02-28', '2024-03-01'), -2)
})

test('单次保留逾期日期，每日每周含当天，未来的起始日不提前', () => {
  const date = '2026-12-17'
  assert.equal(occurrence({ date }, '2027-01-01'), date)
  assert.equal(occurrence({ date, repeat: 'day' }, '2027-01-01'), '2027-01-01')
  assert.equal(occurrence({ date, repeat: 'day' }, '2026-12-16'), date)
  assert.equal(occurrence({ date, repeat: 'week' }, '2026-12-24'), '2026-12-24')
  assert.equal(occurrence({ date, repeat: 'week' }, '2026-12-25'), '2026-12-31')
  assert.equal(occurrence({ date, repeat: 'other' }, date), '')
})

test('每月和每年保留原始锚点，二月借用月末，之后还原', () => {
  const month = { date: '2023-01-31', repeat: 'month' }
  assert.equal(occurrence(month, '2023-02-10'), '2023-02-28')
  assert.equal(occurrence(month, '2024-02-29'), '2024-02-29')
  assert.equal(occurrence(month, '2024-03-01'), '2024-03-31')
  assert.equal(occurrence({ date: '2023-01-15', repeat: 'month' }, '2026-12-29'), '2027-01-15')
  const year = { date: '2024-02-29', repeat: 'year' }
  assert.equal(occurrence(year, '2026-02-28'), '2026-02-28')
  assert.equal(occurrence(year, '2027-03-01'), '2028-02-29')
})

test('公历换算农历，覆盖春节、端午、中秋、闰月和表边界', () => {
  assert.equal(lunar('1901-02-18'), '')
  assert.equal(lunar('1901-02-19'), '正月初一')
  assert.equal(lunar('2025-06-25'), '六月初一')
  assert.equal(lunar('2025-07-25'), '闰六月初一')
  assert.equal(lunar('2026-02-17'), '正月初一')
  assert.equal(lunar('2026-06-19'), '五月初五')
  assert.equal(lunar('2026-09-25'), '八月十五')
  assert.equal(lunar('2033-12-22'), '闰十一月初一')
  assert.equal(lunar('2101-01-28'), '腊月廿九')
  assert.equal(lunar('2101-01-29'), '')
})

test('农历年跨公历年，闰六月无闰则取普通六月，腊月三十遇小月取廿九', () => {
  const annual = date => ({ date, repeat: 'year', calendar: 'lunar' })
  assert.equal(occurrence(annual('2024-02-09'), '2026-01-01'), '2026-02-16')
  assert.equal(occurrence(annual('2024-02-09'), '2026-02-17'), '2027-02-05')
  assert.equal(occurrence(annual('2025-07-25'), '2026-07-14'), '2026-07-14')
  assert.equal(occurrence(annual('2025-07-25'), '2036-01-01'), '2036-07-23')
  assert.equal(occurrence(annual('2025-06-25'), '2025-06-26'), '2026-07-14')
  assert.equal(occurrence(annual('2025-10-06'), '2026-09-24'), '2026-09-25')
  assert.equal(occurrence(annual('2033-12-22'), '2101-01-29'), '')
  assert.equal(occurrence({ date: '2024-02-09', calendar: 'lunar', repeat: 'month' }, '2025-01-01'), '')
})
