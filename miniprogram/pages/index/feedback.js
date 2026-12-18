const {call} = require('../../lib/wxCall')

function toast(title) {
  wx.showToast({title,icon:'none',duration:1800})
}
function ask(title,content,confirmText='确定') {
  return new Promise(resolve=>wx.showModal({title,content,confirmText,confirmColor:'#cc502d',
    success:r=>resolve(!!r.confirm),fail:()=>resolve(false)}))
}
module.exports = {toast,ask,call}
