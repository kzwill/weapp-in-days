# 日子里 · 微信小程序

日子里是给两个人用的生活手账。选好今晚的菜，它会合并食材、对照冰箱余量列出购物清单。做完饭可以记录口味和用量，平时还能记纪念日、查礼金往来、处理照片和打印证件。

**想先看看效果？** 下载项目并解压，双击根目录的 [预览.html](预览.html) 即可。浏览器预览和微信本机模式都可以离线使用，双人同步和微信通知按需接入云开发。

![日子里的今天、厨房、生活、工具和我的五个页面](docs/五个菜单.png)

## 快速启动

### 1. 获取项目

在 GitHub 仓库页面点 **Code → Download ZIP** 并解压。已配置 GitHub SSH 的开发者也可以运行以下命令。

```sh
git clone git@github.com:kzwill/weapp-in-days.git
cd weapp-in-days
```

### 2. 在电脑上体验

用 Chrome 或 Edge 打开解压后的 `预览.html`。无需安装依赖、启动服务或登录微信。浏览器数据与手机微信分开保存，建议先用示例数据。

试着在「厨房」给 **番茄炒蛋** 和 **茄汁嫩豆腐** 各点一次「＋」，再点「已点 → 生成购物清单」。新建的清单会把两道菜用的番茄合并成 **4 个**。勾选后刷新页面，可以检查购买状态是否保留。

### 3. 在微信开发者工具和手机上运行

1. 安装[微信开发者工具](https://developers.weixin.qq.com/miniprogram/dev/devtools/download.html)，用微信扫码登录。
2. 在项目根目录把 `project.config.example.json` **复制一份**，将副本命名为 `project.config.json`。已有此文件时保留原配置。Windows 用户也可在项目根目录打开 PowerShell 执行下面的命令。

   ```powershell
   if (-not (Test-Path -LiteralPath .\project.config.json)) {
       Copy-Item -LiteralPath .\project.config.example.json -Destination .\project.config.json
   }
   ```

3. 在开发者工具选择「小程序 → 导入」，选中包含 `project.config.json` 的**项目根目录**。配置已将代码目录指向 `miniprogram/`。
4. 模板中的 `touristappid` 是占位值。导入时选择自己的测试号，或使用有开发权限的小程序 AppID。前端使用原生 WXML、WXSS 和 JavaScript，可直接点「编译」，无需构建 npm 或开通云开发。
5. 模拟器显示「今天」后，点顶部「预览」，用有权限的手机微信扫描二维码。若预览不可用，先到「详情」核对当前 AppID 和开发者权限。

准备换 AppID 或换手机时，请先在原设备「我的 → 备份与恢复」导出完整备份。**JSON 和 TXT 都是明文备份**，包含私人记录，请单独保管。

## 功能一览

| 菜单 | 常用功能 |
| --- | --- |
| 今天 | 随机选餐、日常与减脂推荐、临期食材、近期提醒 |
| 厨房 | 食谱、点菜、购物清单、冰箱管理、做饭记录 |
| 生活 | 人情礼簿、纪念日、私人日程、公历与农历 |
| 工具 | 按大小压缩图片、拼接、裁剪、改尺寸、转 PDF、身份证正反面排版为 Word、手机电子尺、滚动字幕 |
| 我的 | 资料与偏好、双人绑定、备份与恢复、回收站、存储空间 |

[图文使用指南](docs/使用指南.md) 介绍了冰箱入库与扣减、证件照处理、电子尺校准和换机恢复等操作。

## 数据与双人使用

- **默认模式**下，每台设备单独保存数据。两台手机扫同一个预览码后，记录仍然各自独立。
- **配置云开发并绑定后**，双方共享食谱、点菜、购物清单、冰箱、做饭记录和纪念日。礼金和私人日程不向另一方共享，工具处理的照片与文档也不参与同步。
- **微信提醒**需要配置订阅消息模板和定时触发器，并由本人授权。私人提醒使用「私人日程」作为通知标题。保存日期后仍需单独安排通知。

需要两人使用时，准备正式小程序 AppID 和 Node.js 22，按 [双人同步与微信提醒](docs/cloud.md) 创建云环境、设置数据库权限、部署 `together` 云函数并验证。项目无需自建服务器，开通前请核对云开发费用。Windows 可双击 `微信接入配置.cmd`，也可在项目根目录运行以下命令。

```sh
node tools/cloud-setup.js
node tools/cloud-setup.js --check
```

第一条启动配置向导，第二条只检查本地配置。向导不会注册账号或部署服务。若要标记自己的接口测试号，可将该测试号 AppID 单独写在根目录的 `.wechat-test-appid` 文件中，向导会拦截用它配置云服务的操作。

Git 已忽略 `project.config.json`、`project.private.config.json` 和 `.wechat-test-appid`。配置向导还会更新 `miniprogram/config.js` 和 `cloudfunctions/together/settings.json`，提交前请检查这两个文件的差异，保留仓库里的空白默认值。**无需填写 AppSecret。**

## 开发与验证

以下命令在项目根目录执行，开发脚本和自动化测试使用 Node.js 22。页面修改后运行第一条命令更新 `预览.html`，第二条运行单元测试。云端逻辑使用模拟接口和内存数据库测试。

```sh
node tools/preview/build.js
node --test "tests/*.test.js"
```

浏览器回归需安装 Chrome 和 Playwright。若 Chrome 不在默认位置，可通过 `CHROME_PATH` 指定预览测试使用的浏览器路径。

```sh
npm install --no-save --package-lock=false playwright
node tests/preview.test-browser.js
node tests/tools.test-browser.js
```

在安装了微信开发者工具的 Windows 电脑上，还可以运行 `node tools/check-wechat.js` 检查 WXML、WXSS 及事件绑定。如果找不到编译器，将 `WECHAT_COMPILERS` 指向包含 `wcc.exe` 和 `wcsc.exe` 的 `wcc-exec` 目录。

| 路径 | 内容 |
| --- | --- |
| [miniprogram/pages/index/](miniprogram/pages/index/) | 小程序页面、交互与样式 |
| [miniprogram/lib/](miniprogram/lib/) | 本地存储、日期、厨房、图片和文档处理 |
| [cloudfunctions/together/](cloudfunctions/together/) | 可选的双人绑定、数据同步与订阅提醒 |
| [tools/](tools/) | 浏览器预览生成器、微信配置向导与原生编译检查 |
| [tests/](tests/) | 单元测试和浏览器操作测试 |
| [docs/](docs/) | 使用说明、云开发接入、界面截图及[美术素材说明](docs/美术素材.md) |

农历换算使用的年份数据保留了 [.NET Foundation 的 MIT 许可](miniprogram/lib/calendar/LICENSE)。
