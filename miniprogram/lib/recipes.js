const types = ['家常菜', '减脂餐']
const meals = ['午晚餐', '早餐', '午餐', '晚餐', '不限', '夜宵']
const seeds = [
  ['番茄炒蛋', 0, 0, 12, '番茄 2个\n鸡蛋 3个\n小葱 1根\n盐 2克',
    '番茄切块，鸡蛋加一小撮盐打散。\n热锅放油，倒入蛋液推至凝固后盛出。\n炒软番茄，倒回鸡蛋，加盐翻匀，撒葱花。'],
  ['照烧鸡腿饭', 0, 0, 25, '鸡腿 2只\n米饭 2碗\n西兰花 150克\n生抽 2勺\n蜂蜜 1勺',
    '鸡腿去骨，擦干表面，西兰花掰小朵焯熟。\n鸡皮朝下放入平底锅，中小火煎至两面金黄。\n加入生抽、蜂蜜和半碗水，焖至完全熟透，开盖收汁，切条配米饭和西兰花。'],
  ['西兰花炒虾仁', 1, 0, 15, '西兰花 250克\n虾仁 180克\n蒜 2瓣\n盐 2克',
    '虾仁去虾线，西兰花掰小朵洗净。\n西兰花焯至翠绿捞出，蒜切末。\n少油炒香蒜末，下虾仁炒至熟透，倒入西兰花，加盐炒匀。'],
  ['糖醋小排', 0, 0, 45, '排骨 500克\n姜 3片\n米醋 3勺\n生抽 2勺\n冰糖 20克',
    '排骨冷水下锅，加入姜片焯水，捞出沥干。\n少油将排骨煎至金黄，加入生抽、米醋和冰糖。\n加热水没过排骨，焖煮约半小时至熟软，再大火收汁。'],
  ['荷包蛋青菜面', 0, 4, 10, '挂面 160克\n鸡蛋 2个\n小青菜 150克\n生抽 1勺',
    '洗净青菜，煎熟两个荷包蛋。\n煮开清水，放入挂面和青菜煮熟。\n碗里加生抽和面汤，捞入面条，摆上鸡蛋和青菜。'],
  ['青椒炒牛肉', 0, 0, 20, '牛肉 250克\n青椒 2个\n红椒 1个\n生抽 2勺\n淀粉 1勺',
    '牛肉逆纹切丝，加一勺生抽和淀粉拌匀，青红椒切丝。\n热锅放油，快速炒散牛肉盛出。\n青红椒炒至断生，倒回牛肉翻炒至熟透，补入剩下的生抽。'],
  ['莓果燕麦酸奶碗', 1, 1, 5, '原味酸奶 300克\n即食燕麦 60克\n香蕉 1根\n草莓 6颗\n蓝莓 40克',
    '洗净莓果，草莓对半切开，香蕉切片。\n将酸奶分装两碗，拌入即食燕麦。\n铺上水果即可享用。'],
  ['全麦鸡蛋三明治', 1, 1, 10, '全麦吐司 4片\n鸡蛋 2个\n生菜 4片\n番茄 1个',
    '番茄切薄片，生菜洗净沥干。\n鸡蛋煮熟切片，吐司烤至微脆。\n铺上生菜、番茄、鸡蛋，合起吐司，沿对角线切开。'],
  ['茄汁嫩豆腐', 1, 0, 15, '番茄 2个\n嫩豆腐 300克\n小葱 1根\n生抽 1勺',
    '豆腐切小块，番茄切丁，葱花备用。\n少油炒软番茄，加半碗水和生抽煮开。\n滑入豆腐，轻推拌匀，焖煮五分钟，出锅撒葱花。']
]

function ingredients(text) {
  return text.split(/\n/).map(line => line.trim()).filter(Boolean).map(line => {
    const m = line.match(/^(.+?)\s*(\d+(?:\.\d+)?)\s*([^\d\s]*)$/)
    const entry = m ? { name:m[1].trim(), qty:Number(m[2]), unit:m[3] } : { name:line, qty:0, unit:'' }
    if (!entry.name || entry.name.length > 40 || entry.qty > 100000 || entry.unit.length > 12 || (m && !entry.qty)) {
      throw Error('请检查食材名称和用量，每种食材写一行')
    }
    return entry
  })
}
function describe(a) { return a.name + (a.qty ? ' ' + a.qty + a.unit : '') }
function defaults() {
  return seeds.map(([title, type, meal, minutes, list, steps], i) => ({
    id:'recipe_seed' + i, kind:'recipe', by:'', updated:1, deleted:0,
    data:{ title, type:types[type], meal:meals[meal], minutes, steps,
      photo:'/assets/food' + i + '.jpg', ingredients:ingredients(list) }
  }))
}
function matches(recipe, type, meal) {
  return (!type || recipe.type === type) && (!meal || recipe.meal === meal ||
    recipe.meal === '不限' || (recipe.meal === '午晚餐' && ['午餐','晚餐'].includes(meal)))
}
function choose(pool, count, previous = [], random = Math.random) {
  const next = []
  const left = pool.slice()
  while (left.length && next.length < count) {
    const fresh = left.filter(x => !previous.includes(x.id))
    const options = fresh.length ? fresh : left
    const picked = options[Math.floor(random() * options.length)]
    next.push(picked.id)
    left.splice(left.indexOf(picked), 1)
  }
  return next
}
module.exports = { defaults, ingredients, describe, choose, matches, meals, types }
