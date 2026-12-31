<div align="center">

<img src="./doc/images/logo.png" width="100" height="100" alt="Leon Panel" />

# Leon Panel

极简扁平几何风格的轻量级服务器 / NAS 导航面板与浏览器首页，内置 **Leon Studio** 美化与扩展引擎。

A minimalist flat-geometric navigation panel for servers, NAS devices, and browser start pages, powered by the native **Leon Studio** customization engine.

</div>

- 当前版本：`0.7.8`
- 代码仓库：[Tleon-H/leon-panel](https://github.com/Tleon-H/leon-panel)
- 开源协议：[MIT](./LICENSE)
- 兼容性：**100% 兼容**旧版迁移配置、数据库结构、`docker-compose.yml` 挂载以及 `/custom/index.css` & `/custom/index.js`

更详细的架构说明、Leon Studio 持久化机制、备份恢复与自动化检查见 [doc/LEON-PANEL.md](./doc/LEON-PANEL.md)。

## 核心特性

### 视觉设计与主题系统
- 在「系统应用 → 外观与布局 → 常用 → 深浅模式」中选择**定时切换**，面板会按设备本地时间每天 06:00 切换为浅色、18:00 切换为深色。默认选项为「跟随系统」，也可固定使用浅色或深色。
- **包豪斯极简扁平几何视觉**：全新几何品牌标识（含完整 SVG / ICO / PWA / Apple Touch Icon 套件与无冗余首屏启动动画），覆盖首页、登录页、设置中心与弹窗组件。
- 在「外观与布局 → 主题」中可以预览和应用 **13 套内置外观预设**。切换预设默认保留全局图标样式。勾选「图标样式」才会套用预设的图标模式、标题与描述显隐、颜色和徽章。分组单独设置不变。
  - **A 清透**沿用首页原有的动态尺寸和间距。卡片、搜索框和工具栏以磨砂玻璃为基础，在浏览器支持时叠加折射。默认保留当前壁纸，勾选「换配套壁纸」后，波纹背景会随深浅模式和屏幕比例切换。
    - 按下卡片时，卡片会向按压处轻微倾斜。长按拖动时，相邻卡片让出位置，松手后卡片回落。搜索框和右侧工具按钮也有按压反馈。
    - 启用 Komari 后，管理员可在搜索框下原地展开 VPS 概览，下方分组随之下移。开启「减少动效」或系统的减弱动效选项后，卡片和概览会跳过弹性过渡。
  - 晴空液态玻璃、午夜棱镜、黑曜精密和云母素白 4 套预设。
  - 5 套极简扁平几何预设：**包豪斯网格（Bauhaus Grid）**、**瑞士素白（Swiss Paper）**、**极简墨黑（Mono Ink）**、**建筑蓝图（Blueprint Slate）**、**北欧冷灰（Nordic Stone）**，配套 5 张内置纯平几何 SVG 壁纸；
  - 完整保留 **海蓝玻璃**、**雾白纸感**、**深夜石墨** 3 套经典预设，支持按项（壁纸 / 卡片 / 图标）实时预览与局部应用。
- **全站 Naive UI 主题联动**：动态同步 Naive UI `themeOverrides` 与 CSS 变量，设置中心、按钮、开关、输入框与首页风格保持完全统一。
- **站点图标视觉统一策略**：默认保留每个网站自有的 Favicon / 自定义图标，通过统一包豪斯几何徽章容器（`bauhaus`）规整观感，支持一键开启**单色极简滤镜**（悬停还原彩色）；图标编辑器内置包豪斯色板与常用 HomeLab 单色图标快选。

### Leon Studio 原生美化与扩展引擎
「系统应用」中可在「外观与布局」调整显示，在「网络与小组件」管理组件和管理员代码。无需额外容器或修改现有 `docker-compose.yml`。
- **主题包 JSON 导入导出**：一键导出当前外观配置为可分享的主题包 JSON，支持导入校验与即时应用。
- **多布局与 Dock 模式**：支持在 **标准（Standard）**、**紧凑（Compact）** 与 **底部几何 Dock（Dock）** 三种首页布局模式间切换。
- **视觉特效与桌面小组件**：可视化开关装饰网格、扁平硬投影等视觉特效；基于现有 `ModuleConfig` 持久化支持 **增强时钟与问候语**、**云端便签（Memo）** 与 **沙箱 Iframe / Widget 卡片**。
- **管理员自定义 CSS / JS 管理器**：仅管理员可编辑的数据库持久化代码片段（前端 `try/catch` 隔离、哈希去重注入），与既有 `/custom/index.css`、`/custom/index.js` 共存互补。
- **防锁死安全模式（Safe Mode）**：访问 `/?safe=1`（或 Hash 路由 `#/?safe=1`）即可跳过自定义 CSS/JS 注入并显示顶部救援提示条，避免错误脚本导致页面无法操作。

### 导航与运维基础能力
- **分组与卡片管理**支持拖拽排序，也可为每个分组独立设置卡片样式（详情大卡片 / 小图标 / 跟随全局）。右键可临时指定默认地址或内网地址，在当前页、新标签页或页内小窗打开。
- **[卡片智能选址](./doc/SMART-NETWORK.md)** 可从首页地球菜单选择「固定默认地址」「固定内网」或「自动」。默认不检测。管理员在「系统应用 → 网络与小组件 → 网络」保存规则后，登录用户可选择「自动」并点击「测试连通性」。内外网共用同一来源时请留空可信来源，改用独立的内网 HTTPS 识别端点或手动选择。
- **[Komari VPS 概览](./doc/komari.md)** 仅管理员可见。在 Panel 服务端将 `KOMARI_BASE_URL` 设为可信的 HTTPS 根来源并重启，即可在搜索框下展开只读概览，查看公开节点的在线状态、资源用量和到期提醒。无需 API Key，未配置时隐藏。
- **高性能首页加载**：一次请求加载分组、样式与排序后的卡片；支持顶部加载条、加载失败保留卡片并重试、按已确认身份隔离的本地卡片缓存与 `/clear` 缓存清理页。
- **搜索栏与自定义引擎**：支持 `/` 快捷键快速聚焦（不抢占输入框与中文输入法）、按标题、描述和主机名筛选项目，可选择「仅搜本地」。支持登录用户自定义搜索引擎增删改与排序。
- **自有图库与公共图库**：上传文件管理支持按图标 / 壁纸 / 未分类筛选、按文件名搜索、分页、批量上传与批量删除；管理员可将自己的图片设为公共图库供其他已登录账号选用。
- **多账号切换与公开模式**：支持多账号隔离与访客公开模式；可在同一浏览器记住多个已登录会话并快速切换（不保存密码）。
- **整站备份与覆盖恢复**：管理员支持导出 SQLite 一致性快照（含数据库、上传文件、`conf/conf.ini`、`web/custom` 及 SHA-256 清单），并支持带二次确认和失败回滚的整站覆盖恢复。
- **系统状态监控**：支持查看主机 CPU、内存与磁盘使用率。

## 设计资产与 Tokens

仓库内置完整的设计规范与图标构建流水线，可直接导入 Figma Tokens Studio 或用于二次定制：

- `design/logos/`：3 套纯平几何矢量 Logo 原稿（含单色版本，默认启用 Concept B 包豪斯圆方几何 `L`）
- `design/tokens.json`：兼容 Figma Tokens Studio / W3C Design Tokens 的全局与 5 套主题 Token 定义
- `scripts/build-brand-assets.py`：一键从矢量原稿生成 `favicon.svg`、`favicon-black.svg`、`favicon.ico`、`logo.png`、`doc/images/logo.png`、`pwa-192x192.png`、`pwa-512x512.png` 与 `apple-touch-icon.png`

```sh
python3 scripts/build-brand-assets.py --logo b
```

## 快速部署（Docker）

默认使用内置 SQLite 数据库，无需额外部署数据库服务。正式发布后可直接拉取 GitHub Container Registry（GHCR）多架构预构建镜像（支持 `linux/amd64`、`linux/arm64`）：

```sh
docker pull ghcr.io/tleon-h/leon-panel:latest
# 或指定版本：docker pull ghcr.io/tleon-h/leon-panel:0.7.8
```

> 从旧版本升级前请先备份并保留原挂载。使用预构建镜像时，拉取指定版本后用新镜像重建容器。详见[升级与配置](./doc/LEON-PANEL.md#升级到-v078)。

或在仓库根目录本地构建并启动：

```sh
docker compose up -d --build
```

启动后访问 `http://<你的IP>:3002`。默认持久化挂载目录为 `./conf`、`./uploads` 和 `./database`。

首次初始化将自动生成默认管理员账号，**部署后请务必立即修改密码**：

- 默认账号：`admin@leon.local`
- 默认密码：`12345678`

> 若从旧版本迁移，直接沿用原有持久化目录即可，无需变更数据库表结构或挂载配置。

### 更新时保留登录

使用单容器时，沿用现有数据库和挂载目录，拉取新镜像后重建容器。新版中勾选「记住登录」的会话会随数据库保留。使用内存缓存时，进程重启会立即使之前的临时会话失效。

多个实例共用 Redis 时，可先部署新版实例，再整体切换入口：

1. 让旧实例继续处理流量。在负载均衡器之外启动新版实例，沿用共享数据库与 Redis 配置。若用过会向 Redis 写入记住登录映射的预览构建，先停止该构建并等这些映射的 24 小时缓存期结束，再让 v0.4.1 实例使用同一 Redis 命名空间。
2. 在新版实例直连地址用测试账号勾选「记住登录」并登录。验证令牌能在另一台新版实例使用，退出返回 `code: 0` 和 `data.revoked: true`，再次使用同一令牌会被拒绝。
3. 将旧实例从对外入口摘除并排空在途请求，再向新版实例开放流量。首页、静态资源和整个 `/api` 使用同一新版实例池。已有页面刷新后会载入新版。切换后，让处理新版会话的入口继续指向支持记住登录的实例，直至这些会话吊销或到期。旧预览版签发的临时会话切换后需要重新登录。若页面提示可重试错误，可手动退出后登录。

新版客户端收到 v0.4.1 的退出响应时会保留本地登录和已保存账号，可在切换完成后重试。共享 Redis 中的临时会话遵循以下规则：

- 跨实例授权要求 Redis 同时确认签发实例的身份和有效心跳。正常停机或轮换时，收到 Redis 确认后，其他实例立即拒绝该标识下的临时会话。退役状态取代身份记录，有效期为 12 小时零 1 分钟。迟到的续租无法刷新退役状态或重建已丢失的身份。两种键沿用 `session_boot_lease:` 命名空间，无需调整 Redis 淘汰策略。
- 身份记录自 Redis 接受登记或最近一次续期起 5 分钟后自动回收，即使登记回执丢失、实例异常退出或退役写入失败。运行中的实例默认每 10 秒续期，给短时 Redis 中断留出恢复余量。异常退出或退役写入失败后，对端授权窗口仍以最后一次写入 Redis 的心跳为准，默认心跳有效期为 30 秒。若日志报告退役写入失败，请检查 Redis 连通性和 `SET` 权限。
- Redis 读失败、身份记录缺失，或对端发现心跳到期时，仍在有效期内的临时会话会收到可重试错误。身份仍有效且原实例恢复续租时，原会话可继续使用。若身份已到期或被淘汰，实例确认记录丢失后会登记新标识，用户需要手动退出旧会话后重新登录。健康实例可持续续期身份，临时会话自签发起最长有效 12 小时。
- 租约使用的 Redis 命令最低支持 Redis 2.6.12。若使用 Redis 6.0 起提供的 ACL，应用在现有 `GET`、`SET` 和键范围权限之外仅需增加 `+eval`。单键脚本原子检查身份并通过 `SET XX` 续期。脚本被禁用或缺少 `EVAL` 权限时，登记和首次心跳仍可成功，后续续期会失败。对端在心跳到期后拒绝授权，签发实例在身份到期后也拒绝授权。 [Redis SET](https://redis.io/docs/latest/commands/set/) · [Redis EVAL](https://redis.io/docs/latest/commands/eval/) · [Redis ACL](https://redis.io/docs/latest/operate/oss_and_stack/management/security/acl/)
- 若曾运行会写入无 TTL 身份记录的预览版，请先摘除并停止所有这类预览实例，等它们的心跳到期。清理限于相应 Redis 命名空间内值为 `registered`、`PTTL` 为 `-1` 且对应 `:active` 心跳已不存在的旧身份键，由管理员在确认旧实例已停止写入后按需删除。应用依靠 Redis 的 TTL 回收新版记录。

### 独立测试容器

如需在独立目录与端口上试运行（使用 `./leon-test-data` 与主机端口 `13002`）：

```sh
docker compose -f docker-compose.leon-test.yml up --build
```

浏览器打开 `http://127.0.0.1:13002`。

## 本地开发与构建

环境要求：Node.js 22.6+、pnpm 8.15.9、Go 1.27+（内置静态资源通过 Go 标准库 `embed` 自动打包，无需 `go-bindata`）。

> 若从早期包含 `go-bindata` 的本地工作区更新代码，请先执行以下命令安全清理残留生成文件（脚本会逐文件校验首两行确为 `// Code generated for package ... by go-bindata DO NOT EDIT. (@generated)` 与 `// sources:` 后才删除，不会误删任何手写文件）：
>
> ```sh
> ./build.sh --clean-legacy-bindata
> ```

```sh
pnpm install
pnpm run version:check
pnpm run test:unit
pnpm run type-check
pnpm run build

cd service
go vet ./...
go test -race ./...
go build -o leon-panel main.go
```

### 版本约定与自动发布

- `package.json` 与 `service/assets/version` 必须保持一致（SemVer 格式 `X.Y.Z`），由 `pnpm run version:check` 和 CI 校验。
- 正式版本 Git 标签使用 `v<version>`（例如 `v0.4.1`），推送后由 `.github/workflows/docker-build-push.yml` 自动校验版本、构建并推送多架构版本镜像至 `ghcr.io/tleon-h/leon-panel:<version>`（若配置了 Docker Hub 凭据与变量，也会同步推送），再通过串行化的 SemVer 防降级任务仅在当前版本大于等于最高稳定版本时将 `:latest` 提升至该版本，最后基于 `UPDATELOG.md` 自动创建 GitHub Release。
- 预发布标签使用 `v<version>-<prerelease>`（例如 `v0.4.1-beta.1`），由 `.github/workflows/docker-build-push-beta.yml` 推送预发布镜像并创建 GitHub Prerelease，不会覆盖 `:latest`。
- 首次正式发布后需将 GHCR 包可见性由 Private 改为 Public 并执行匿名拉取验收，详见 [doc/LEON-PANEL.md](./doc/LEON-PANEL.md#首次发布验收清单ghcr-公开可见性与匿名拉取)。

## 功能截图参考

<details>
<summary>展开查看页内小窗与基础卡片模式示例</summary>

![SSH 小窗口](./doc/images/window-ssh.png)
![下载工具小窗口](./doc/images/window-xunlei.png)

</details>

## 许可证

本项目采用 [MIT License](./LICENSE) 开源。
