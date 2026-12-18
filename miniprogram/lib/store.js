const { personal } = require('./personal')
const { defaults } = require('./recipes')
const { valid } = require('./dates')
const { validStock, validCook } = require('./foodSchema')
const shared = kind => ['order','recipe','anniv','buy','stock','cook'].includes(kind)
const key = 'rizili.v1'
const copy = v => JSON.parse(JSON.stringify(v))
const initial = () => ({
  uid:'', room:'', partner:'', cursor:0, pending:{}, notices:[], records:defaults(),
  favorites:[], prefs:{}, former:'', archives:[], masked:false, kitchenVersion:1
})
function newId(kind) {
  return kind + '_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2,11)
}
function hash(str) {
  let a = 0, b = 5381
  for (let i=0; i<str.length; i++) {
    a = (Math.imul(31,a) + str.charCodeAt(i)) | 0
    b = Math.imul(33,b) ^ str.charCodeAt(i)
  }
  return (a >>> 0).toString(36) + '_' + (b >>> 0).toString(36)
}

// 照片使用微信用户文件，索引中只存内容标识。向云端或备份导出时再携带完整图像。
const jpeg = 'data:image/jpeg;base64,'
function cachePhoto(api,src) {
  const filename = 'recipe-' + hash(src) + '.jpg'
  const path = api.env.USER_DATA_PATH + '/' + filename
  const fs=api.getFileSystemManager()
  try { fs.accessSync(path) }
  catch (_) { fs.writeFileSync(path,src.slice(jpeg.length),'base64') }
  return filename
}

// 先写分块，最后原子切换索引。分块未写完或空间不足时，保留上一版。
function disk(api) {
  let head = api.getStorageSync(key)
  const externalPhotos = !api.__preview && api.env && api.env.USER_DATA_PATH && api.getFileSystemManager
  function clear(manifest) {
    if (!manifest) return
    for (let i=0; i<manifest.count; i++) {
      try { api.removeStorageSync(manifest.prefix+i) } catch (_) { /* 旧块不再参与读取 */ }
    }
  }
  return {
    read() {
      if (!head) return initial()
      let data = ''
      for (let i=0; i<head.count; i++) data += api.getStorageSync(head.prefix+i)
      if (hash(data) !== head.hash) throw Error('本机数据不完整，请从备份恢复')
      const state = JSON.parse(data,(k,v)=>{
        if (k!=='photo' || !externalPhotos || typeof v!=='string' || !/^recipe-[a-z0-9_]+\.jpg$/.test(v)) return v
        try { return jpeg+api.getFileSystemManager().readFileSync(api.env.USER_DATA_PATH+'/'+v,'base64') }
        catch (_) { return '' }
      })
      // 旧版会跳过冰箱与做饭记录。升级后从头补拉一次，仍按记录版本合并。
      if (!state.kitchenVersion) {
        state.cursor=0
        state.kitchenVersion=1
      }
      return state
    },
    save(state) {
      let data
      try {
        data = JSON.stringify(state,(k,v)=>k==='photo' && externalPhotos && typeof v==='string' &&
          v.startsWith(jpeg) ? cachePhoto(api,v) : v)
      } catch (_) { throw Error('照片未能存入本机，请检查剩余空间') }
      const size = 155000
      const next = { prefix:key+'.'+newId('part')+'.', count:Math.ceil(data.length/size), hash:hash(data) }
      try {
        for (let i=0; i<next.count; i++) api.setStorageSync(next.prefix+i,data.slice(i*size,(i+1)*size))
        api.setStorageSync(key,next)
      } catch (_) {
        clear(next)
        throw Error('本机空间不足，未保存。请先导出备份')
      }
      clear(head)
      head = next
    }
  }
}
function put(d,kind,data,id = newId(kind),deleted = false) {
  const i = d.records.findIndex(row => row.id === id)
  const old = d.records[i]
  if (old && old.kind !== kind) throw Error('记录类型不一致，请重新打开')
  const updated = Math.max(Date.now(), old ? old.updated + 1 : 0)
  const row = { id,kind,data,by:d.uid,updated,deleted:deleted ? updated : 0 }
  if (i === -1) d.records.push(row)
  else d.records[i] = row
  if (shared(kind) && d.room) d.pending[id] = updated
  return id
}
function remove(d,id,restore = false) {
  const row = d.records.find(r => r.id === id)
  if (!row) throw Error('记录已不存在')
  put(d,row.kind,row.data,id,!restore)
  if (!restore && row.kind === 'recipe') {
    for (const r of d.records.filter(x => x.kind==='order' && !x.deleted && x.data.recipeId===id)) remove(d,r.id)
  }
}
function createStore(api, recovery = false) {
  const storage = disk(api)
  return {
    state: recovery ? initial() : storage.read(),
    locked: false,
    change(fn) {
      if (this.locked) throw Error('微信账号与本机记录不一致，请切回原账号')
      const draft = copy(this.state)
      const result = fn(draft)
      storage.save(draft)
      this.state = draft
      return result
    },
    identity({uid,room,partner}) {
      const s = this.state
      // 换账号不能清空原账号的私人数据，也不能携带旧队列绑定新用户。
      this.locked = !!s.uid && s.uid !== uid
      if (this.locked) throw Error('微信账号与本机记录不一致，请切回原账号')
      if (s.uid===uid && s.room===room && s.partner===partner) return
      this.change(d => {
        if (d.room && d.room !== room) d.former = d.room
        d.uid = uid
        d.partner = partner
        d.pending = {}
        d.cursor = 0
        // 解绑后仍可离线查看。再次配对前把旧空间分开，避免把前一段关系的数据发给新人。
        if (room && d.former && d.former !== room) {
          d.archives.push({room:d.former,records:d.records.filter(r => shared(r.kind))})
          d.records = d.records.filter(r => !shared(r.kind)).concat(defaults())
          d.favorites = []
          d.former = ''
        }
        d.room = room
        d.former = room ? '' : d.former
        if (room) d.records.forEach(r => {
          if (['order','cook'].includes(r.kind) && !r.data.owner) r.data.owner=uid
          if (shared(r.kind) && r.updated > 1) d.pending[r.id] = r.updated
        })
      })
    }
  }
}

// 备份只合并用户记录，不能指定云身份、授权、同步游标或排期。
function backup(state) {
  const {uid,room,former,records,prefs,favorites,archives} = state
  const value = JSON.stringify({version:1,uid,space:room||former,records,prefs,favorites,archives,personal:state.personal})
  return JSON.stringify({format:'rizili-1',digest:hash(value),value})
}
const isKey = s => typeof s==='string' && /^[a-zA-Z0-9_-]{1,100}$/.test(s) &&
  !(s in Object.prototype) && s!=='prototype'
const checkText = (s,n=160) => typeof s==='string' && s.length<=n
function validRecord(r) {
  if (!r || !isKey(r.id) || !r.id.startsWith(r.kind+'_') || !Number.isSafeInteger(r.updated) ||
    r.updated < 1 || r.updated>Date.now()+300000 || !Number.isSafeInteger(r.deleted) ||
    r.deleted<0 || r.deleted>r.updated || !r.data || !checkText(r.by,100)) return false
  const a = r.data
  if (r.kind==='stock') return validStock(a)
  if (r.kind==='cook') return validCook(a)
  const food = p => p && checkText(p.name,40) && Number.isFinite(p.qty) && p.qty>=0 && checkText(p.unit,12)
  if (r.kind==='buy') return food(a) && valid(a.day) && typeof a.done==='boolean' && typeof a.generated==='boolean'
  if (r.kind==='gift') return checkText(a.person) && checkText(a.reason) && valid(a.date) &&
    Number.isSafeInteger(a.cents) && a.cents>=0 && ['in','out'].includes(a.direction) &&
    checkText(a.note,1000) && checkText(a.item)
  if (!checkText(a.title)) return false
  if (r.kind==='recipe') return Array.isArray(a.ingredients) && a.ingredients.every(food) &&
    checkText(a.steps,10000) && checkText(a.type,32) && checkText(a.meal,32) && Number.isFinite(a.minutes) &&
    checkText(a.photo,96000) && (!a.photo || /^\/assets\/food\d\.jpg$|^data:image\/jpeg;base64,[A-Za-z0-9+/]+=*$/.test(a.photo))
  if (r.kind==='order') return valid(a.day) && isKey(a.recipeId) && checkText(a.owner)
  return ['event','anniv'].includes(r.kind) && valid(a.date) && ['solar','lunar'].includes(a.calendar) &&
    ['none','day','week','month','year'].includes(a.repeat)
}
function readBackup(text,state) {
  let b
  try {
    const file = JSON.parse(text)
    if (file.format!=='rizili-1' || hash(file.value)!==file.digest) throw Error()
    b = JSON.parse(file.value)
    if (b.version!==1 || (b.uid!=='' && !isKey(b.uid)) || (b.space!=='' && !isKey(b.space)) ||
        !Array.isArray(b.records) || !b.records.every(validRecord) ||
        !Array.isArray(b.favorites) || !b.favorites.every(isKey) || !Array.isArray(b.archives) ||
        !b.archives.every(a=>isKey(a.room) && a.records.every(validRecord)) ||
        !b.prefs || !Object.keys(b.prefs).every(k=>isKey(k) && b.prefs[k] && checkText(b.prefs[k].time,5))) throw Error()
  } catch (_) { throw Error('备份格式或内容不完整，未改动本机数据') }
  if (state.uid && b.uid && b.uid!==state.uid) throw Error('这份备份属于另一个账号')
  if (state.room && state.room!==b.space) throw Error('共享空间不一致，请先解绑再恢复')
  return b
}
function restore(d,b) {
  if (!d.room && b.space) d.former = b.space
  for (const row of b.records) {
    const i = d.records.findIndex(r=>r.id===row.id)
    if (i>=0 && d.records[i].updated>=row.updated) {
      if ((row.kind==='recipe' || row.kind==='cook') && d.records[i].updated===row.updated && !d.records[i].data.photo)
        d.records[i].data.photo=row.data.photo
      continue
    }
    if (row.kind==='cook' && !row.data.owner && d.uid) row.data.owner=d.uid
    if (i>=0) d.records[i] = row
    else d.records.push(row)
    if (d.room && shared(row.kind)) d.pending[row.id] = row.updated
  }
  if (!d.personal && b.personal) d.personal=personal(b.personal)
  d.prefs = Object.assign({},b.prefs,d.prefs)
  d.favorites = Array.from(new Set(d.favorites.concat(b.favorites)))
  for (const a of b.archives) if (!d.archives.some(x=>x.room===a.room)) d.archives.push(a)
}

module.exports = { createStore, put, remove, newId, hash, cachePhoto, backup, readBackup, restore, initial, shared }
