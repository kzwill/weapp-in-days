'use strict'

const { valid } = require('./dates')

const zones = ['冷藏','冷冻','常温']
const meals = ['早餐','午餐','晚餐','加餐']
const tastes = ['好吃','还行','要改进']
const chefs = ['me','partner','both']
const text = (v,n) => typeof v==='string' && v.length<=n
const label = (v,n) => text(v,n) && !!v.trim()
const number = n => Number.isFinite(n) && n>=0 && n<=1e9
const key = (v,prefix) => text(v,100) && v.startsWith(prefix) && /^[a-zA-Z0-9_-]+$/.test(v) &&
  !(v in Object.prototype) && v!=='prototype'
const only = (data,keys) => data && typeof data==='object' && !Array.isArray(data) &&
  Object.keys(data).every(k=>keys.includes(k))
const item = a => label(a.name,40) && number(a.qty) && text(a.unit,12)

function validStock(a) {
  return only(a,['name','qty','unit','zone','date','expires','source','credited']) &&
    item(a) && zones.includes(a.zone) && valid(a.date) && (a.expires==='' || valid(a.expires)) &&
    number(a.credited) && (a.source ? key(a.source,'buy_') : a.source==='' && !a.credited)
}
function validCook(a) {
  return only(a,['title','recipeId','date','meal','chef','owner','taste','note','photo','used']) &&
    label(a.title,60) && (a.recipeId==='' || key(a.recipeId,'recipe_')) && valid(a.date) &&
    meals.includes(a.meal) && chefs.includes(a.chef) && (a.owner==='' || key(a.owner,'')) &&
    (a.taste==='' || tastes.includes(a.taste)) && text(a.note,300) && text(a.photo,96000) &&
    (!a.photo || /^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(a.photo)) &&
    Array.isArray(a.used) && a.used.length<=60 &&
    a.used.every(t=>only(t,['stockId','name','qty','unit']) && key(t.stockId,'stock_') && item(t) && t.qty>0) &&
    new Set(a.used.map(t=>t.stockId)).size===a.used.length
}

module.exports={zones,meals,tastes,chefs,validStock,validCook}
