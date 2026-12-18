'use strict'

const shortcuts = [
  ['menu','双人点菜','cloche'],['shopping','购物清单','basket'],['gift','记礼金','gift'],['date','加日程','plan'],
  ['fridge','冰箱管理','fridge'],['logs','做饭记录','pot'],['gifts','人情往来','gift'],['anniv','加纪念日','date'],
  ['recipe','写食谱','cloche'],['cook','记做饭','pot']
].map(([route,label,icon])=>({route,label,icon}))
const defaults=shortcuts.slice(0,4).map(a=>a.route)
function personal(value) {
  const p=value||{}
  const text=(s,n)=>typeof s==='string'?s.trim().slice(0,n):''
  const valid=Array.isArray(p.quick) && p.quick.length===4 && new Set(p.quick).size===4 &&
    p.quick.every(key=>shortcuts.some(item=>item.route===key))
  return {
    name:text(p.name,18),alias:text(p.alias,12),partner:text(p.partner,12),
    photo:typeof p.photo==='string' && p.photo.length<=96000 && /^data:image\/jpeg;base64,\/9j\/[A-Za-z\d+/=]+$/.test(p.photo)?p.photo:'',
    diet:['家常菜','减脂餐'].includes(p.diet)?p.diet:'',
    time:typeof p.time==='string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(p.time)?p.time:'09:00',
    quick:valid?p.quick.slice():defaults.slice()
  }
}
module.exports={personal,shortcuts}
