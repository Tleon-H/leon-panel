<div align="center">

<img src="./doc/images/logo.png" width="88" height="88" alt="Leon Panel" />

# Leon Panel

轻量、简洁的服务器 / NAS 导航面板与浏览器首页。单容器开箱即用，支持多套外观主题、内外网自动选址与常用桌面小组件。

</div>

- 当前版本：`0.7.8`
- 代码仓库：[Tleon-H/leon-panel](https://github.com/Tleon-H/leon-panel)
- 开源协议：[MIT](./LICENSE)
- 预构建镜像：`ghcr.io/tleon-h/leon-panel:latest`（支持 `linux/amd64`、`linux/arm64`）

## 核心特点

- **单容器轻量部署**：内置 SQLite 数据库，一条 Docker 命令即可在 NAS 或服务器上运行，默认只需挂载配置、上传与数据库 3 个目录（也可在配置文件中按需切换 MySQL / Redis）。
- **多套外观与明暗自动切换**：内置 13 套主题预设（含「A 清透」、晴空液态玻璃、午夜棱镜、黑曜精密、包豪斯几何等），支持按项实时预览与局部应用；深浅模式默认跟随系统，也可固定浅色/深色或每天 06:00 / 18:00 定时切换。
- **分组卡片与桌面小组件**：支持长按拖拽整理分组与卡片、按分组独立切换详情大卡片 / 小图标，内置搜索栏（`/` 快捷键、仅搜本地、自定义搜索引擎）、主机 CPU/内存/磁盘监控，以及时钟、待办清单、续期倒计时、云端便签与 Iframe 小组件。
- **内外网智能选址**：卡片可同时填写默认地址与内网地址，点击首页地球按钮可在「固定默认地址」「固定内网」「自动」间切换；右键卡片还可临时指定地址，并以当前页、新标签页或页内小窗打开。
- **管理员只读 Komari VPS 概览**：在服务端设置 `KOMARI_BASE_URL` 环境变量后，管理员可在搜索框下方查看 Komari 公开节点的在线状态、资源占用与到期提醒，无需 API Key，未配置时自动隐藏。
- **多账号、登录保活与整站备份**：支持多账号隔离、同浏览器多账号会话快速切换（不保存密码）与访客公开模式；登录勾选「记住登录」后重启或升级容器可保留会话；管理员可在页面一键导出或覆盖恢复整站 SQLite 备份包。

## 快速开始

### Docker Compose（推荐）

新建 `docker-compose.yml`：

```yaml
services:
  leon-panel:
    image: ghcr.io/tleon-h/leon-panel:latest # 也可固定版本，例如 :0.7.8
    container_name: leon-panel
    restart: unless-stopped
    ports:
      - "3002:3002"
    volumes:
      - ./conf:/app/conf
      - ./uploads:/app/uploads
      - ./database:/app/database
    # 可选：启用管理员只读 Komari VPS 概览（填写可信的 HTTPS 根来源）
    # environment:
    #   KOMARI_BASE_URL: "https://monitor.example.test"
```

启动服务：

```sh
docker compose up -d
```

> 若要在克隆的仓库目录中本地构建镜像，直接使用仓库自带的 `docker-compose.yml` 执行 `docker compose up -d --build` 即可。

### Docker Run

```sh
docker run -d \
  --name leon-panel \
  --restart unless-stopped \
  -p 3002:3002 \
  -v "$PWD/conf:/app/conf" \
  -v "$PWD/uploads:/app/uploads" \
  -v "$PWD/database:/app/database" \
  ghcr.io/tleon-h/leon-panel:latest
```

### 访问与默认账号

启动后在浏览器打开 `http://<你的服务器或NAS IP>:3002`。首次初始化会自动创建默认管理员账号，**登录后请立即在「系统应用 → 我的信息」修改密码**：

- 默认账号：`admin@leon.local`
- 默认密码：`12345678`

### 更新版本

使用预构建镜像时，在 `docker-compose.yml` 所在目录执行（若固定了版本号，先修改镜像标签）：

```sh
docker compose pull
docker compose up -d
```

### 更新时保留登录

- 升级前建议先在「系统应用 → 备份导出」下载备份，并继续沿用原有的 `./conf`、`./uploads`、`./database` 挂载目录。
- 单容器沿用原数据库重建后，勾选「记住登录」的会话会自动保留；未勾选的临时会话需重新登录。
- 多实例共用 Redis 时，请先在入口之外启动并验证新版实例再切换流量，并确保 Redis ACL 允许 `session_boot_lease:` 键的 `GET`、`SET` 与 `+eval`（详见 [更新日志 v0.5.0](./UPDATELOG.md#v050) 与 [升级到 v0.7.8](./doc/LEON-PANEL.md#升级到-v078)）。

## 简单使用提示

- **切换外观与明暗模式**：打开「系统应用 → 外观与布局」，在「常用」切换深浅模式与本机字号，在「主题」中预览或应用 13 套预设（默认保留当前图标样式，按需勾选即可替换）。
- **整理分组与卡片**：长按任意卡片或点击右下角编辑按钮进入桌面编辑模式，可直接拖拽排序、跨组移动或调整分组顺序；右键卡片可临时选择默认地址或内网地址及打开方式。
- **配置内外网自动选址**：在卡片中同时填写默认地址和内网地址后，管理员可在「系统应用 → 网络与小组件 → 网络」保存内网识别规则，登录用户在首页地球按钮选择「自动」并测试连通性即可（详见 [卡片智能选址](./doc/SMART-NETWORK.md)）。
- **管理桌面小组件与自定义代码**：在「系统应用 → 网络与小组件」可添加桌面小组件，或由管理员保存自定义 CSS / JS；若自定义脚本导致页面异常，访问 `/?safe=1` 即可进入安全模式跳过注入。
- **数据备份与恢复**：所有运行数据保存在挂载的 `./conf`（配置）、`./uploads`（图库）与 `./database`（SQLite 数据库）目录；管理员也可以在「系统应用 → 备份导出」下载或覆盖恢复整站快照。

<details>
<summary>展开查看页内小窗示例截图</summary>

![SSH 小窗口](./doc/images/window-ssh.png)
![下载工具小窗口](./doc/images/window-xunlei.png)

</details>

## 本地开发与构建

环境要求：Node.js 22.6+、pnpm 8.15.9、Go 1.27+（内置静态资源通过 Go 标准库 `embed` 自动打包）。

```sh
pnpm install && pnpm run version:check && pnpm run test:unit && pnpm run build
cd service && go vet ./... && go test -race ./... && go build -o leon-panel main.go
```

- 从包含旧版 `go-bindata` 生成文件的本地工作区更新时，请先执行 `./build.sh --clean-legacy-bindata` 安全清理残留文件。
- 独立试运行栈（使用 `./leon-test-data` 与主机端口 `13002`，不影响正式数据）：`docker compose -f docker-compose.leon-test.yml up --build`。

## 更多文档与开源协议

- [技术与运维说明（升级、备份恢复、架构与发布流程）](./doc/LEON-PANEL.md)
- [卡片智能选址配置指南](./doc/SMART-NETWORK.md)
- [Komari VPS 概览配置指南](./doc/komari.md)
- [更新日志](./UPDATELOG.md)

本项目基于 [MIT](./LICENSE) 协议开源，完整版权声明见 [LICENSE](./LICENSE)。
