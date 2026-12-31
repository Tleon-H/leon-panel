# 首页 VPS 概览

管理员可在搜索框下查看 Komari 公开节点。未配置、未登录、公开访问或普通账号均不展示入口。设置对该 Panel 实例的所有管理员生效。

概览位于搜索框和第一个分组之间。为避免加载时移动卡片，管理员首页会预先留出固定间距，未配置时也保留。标准布局在视口宽度不超过 640px 时增加 6px，更宽时不增加。紧凑布局统一增加 10px，不与窄屏间距叠加。普通账号和访客不增加间距。

## 启用和关闭

在服务端进程环境中设置 `KOMARI_BASE_URL` 为自己信任的 HTTPS 根来源，例如 `https://monitor.example.test`，重启 Panel 后生效。仅支持根路径，可带端口。请勿填写用户名、密码、路径、查询参数、片段或 API Key。清除该环境变量并重启即可关闭。前端构建和数据库无须配置。

使用 Compose 时，将下列示例中的 `environment` 合并到现有服务，换成自己的可信来源后执行 `docker compose up -d leon-panel` 重建容器。只重启原容器不会更新环境变量。

```yaml
services:
  leon-panel:
    environment:
      KOMARI_BASE_URL: "https://monitor.example.test"
```

由 Panel 服务端只读查询，容器须能访问该来源并信任其证书。管理员登录后展开概览，确认节点状态和更新时间。若显示未知，先核对证书、匿名访问权限和上报时间。无需在浏览器或服务端保存 Komari API Key。

Komari 需要允许匿名读取这两个 [Common RPC](https://komari-monitor.github.io/komari-document/dev/api.html)。Panel 不会携带任何上游登录凭据，无法读取私有站点。请使用适合向管理员展示的节点名称，避免在名称中包含敏感信息。

- 点击或轻触 VPS 入口即可展开，也可以聚焦入口后按 Enter 或空格键。按 Esc、点击外部或关闭按钮可收起。详情中的「打开 Komari」在新标签页打开配置的根来源。
- 「A 清透」从入口原地展开概览，为右侧工具栏留出空间，下方分组随开合移动。再次点击入口可反向开合。开启「减少动效」或系统的减弱动效选项后直接切换。其他主题保持弹窗，窄屏下使用底部抽屉。
- 选择「隐藏概览」后只保留眼睛按钮，点击可重新显示。浏览器按账号保存隐藏偏好，隐藏时仅确认功能是否配置，停止拉取节点。切换到后台会暂停请求。
- 异常数包含离线和状态未知的节点。仅采信 `online` 布尔值和有效的 `time` 上报时间，缺报、超过两分钟或快于服务器时钟超过 30 秒均记为未知。CPU、内存、磁盘为使用百分比，负载取一分钟均值，网络为收发速率。
- 按带时区的时间戳比较，日期按浏览器本地时区显示。未来 168 小时内到期显示临期，自动续期节点仅标记自动续期。到期时间已过时仍显示已过期。空日期、无效日期及零值时间不告警。
- 上游不可用时显示未知及上次成功更新时间。节点清单失败时不沿用旧清单。状态失败时保留本次可见节点，清空动态指标。

## 接口和缓存

Panel 通过管理员接口 `POST /api/system/komari/overview` 返回经筛选的摘要。服务端只向固定来源的 `/api/rpc2` 并行 POST `common:getNodes` 和 `common:getNodesLatestStatus`，按 UUID 和 client 匹配。隐藏节点、备注、地址字段、令牌、原始 RPC 数据与上游错误均不返回。单次请求超时 4 秒，每个响应最多 2 MiB，不跟随重定向。

每个进程共享约 20 秒的查询缓存，清单和状态同步更新，失败也合并重试。前端在页面可见时异步刷新，不持久化概览。接口响应设置 `private, no-store`，每次读取都须通过 Panel 登录与管理员鉴权。

## 本机回归

以下测试使用虚拟数据。浏览器脚本使用项目现有的 `puppeteer-core` 工作流，需自行提供 Chrome 与可解析的 `puppeteer-core`，无需启动服务或登录。脚本拦截网络请求，只加载本地构建产物和模拟响应。

```sh
(cd service && go test -race -count=1 ./lib/komari ./router -run 'Komari|TestRPC|TestMerge|TestTrustedOrigin|TestExpiry|TestFailureAndRecovery')
node --experimental-strip-types --test src/components/deskModule/KomariOverview/summary.test.ts
pnpm run build
SHOT_DIR="$(mktemp -d)" CHROME_PATH="/path/to/chrome" node e2e/komari-overview.mjs
```

可选的独立诊断程序 `service/cmd/komari-check` 直接调用聚合模块。使用 Go 在 `service` 下构建后，仅为运行该程序的进程提供 `KOMARI_BASE_URL`。程序不启动 Panel 或读取账号。输出仅表明两项查询及至少一条完整新鲜上报的字段核对结果。退出码 0 表示通过，1 表示配置或查询失败，2 表示无完整新鲜上报可核对。
