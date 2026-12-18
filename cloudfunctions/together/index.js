'use strict'

const cloud = require('wx-server-sdk')
const { createService } = require('./service')
const settings = require('./settings.json')

cloud.init({ env: cloud.DYNAMIC_CURRENT_ENV })
const execute = createService({
  db: cloud.database({ throwOnNotFound: false }),
  send: message => cloud.openapi.subscribeMessage.send(message),
  // 只读取项目所需的配置项，兼容已经在控制台配置的旧环境。
  env: Object.fromEntries(Object.keys(settings).map(k => [k, process.env[k] || settings[k]]))
})

// 身份和触发来源只能来自平台上下文，不能从调用参数里取。
exports.main = async event => execute(event, cloud.getWXContext())
