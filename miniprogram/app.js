const config = require('./config')
const {initialize,noticeId} = require('./lib/connection')
App({
  onLaunch() {
    this.connection = initialize(wx,config)
  },
  onShow(options) {
    this.notice = noticeId(options && options.query)
  }
})
