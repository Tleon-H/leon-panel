<div align="center">

<img src="./doc/images/logo.png" width="100" height="100" alt="Leon Panel" />

# Leon Panel

[![GitHub](https://img.shields.io/badge/GitHub-Tleon--H%2Fleon--panel-181717?logo=github)](https://github.com/Tleon-H/leon-panel)
[![Release](https://img.shields.io/github/v/release/Tleon-H/leon-panel?color=0ea5e9)](https://github.com/Tleon-H/leon-panel/releases)
[![Stars](https://img.shields.io/github/stars/Tleon-H/leon-panel?style=flat&color=f59e0b)](https://github.com/Tleon-H/leon-panel/stargazers)
[![License](https://img.shields.io/badge/License-MIT-10b981)](./LICENSE)
[![GHCR](https://img.shields.io/badge/GHCR-leon--panel-2496ed?logo=docker&logoColor=white)](https://github.com/Tleon-H/leon-panel/pkgs/container/leon-panel)

[[ 快速部署 ]](#-快速部署) | [[ 详细文档 ]](./doc/LEON-PANEL.md) | [[ 更新日志 ]](./UPDATELOG.md)

A lightweight server & NAS navigation panel and browser homepage.
<br>
一个轻量、简洁的服务器 / NAS 导航面板与浏览器首页。

</div>

![Leon Panel 首页预览](./doc/images/preview-hero.png)

## ✨ 特色功能

- 🎨 **13 套内置主题**：含「A 清透」与液态玻璃，支持跟随系统或定时切换明暗
- 🐳 **单容器轻量部署**：内置 SQLite，多架构支持 `amd64` / `arm64`，开箱即用
- 🌐 **内外网智能选址**：一键切换默认/内网地址，支持按规则自动识别当前网络
- 🧩 **自由分组与小组件**：拖拽排序、主机监控、时钟、待办、倒计时与云端便签
- 📡 **Komari VPS 概览**：配置 `KOMARI_BASE_URL` 即可在首页只读查看公开节点状态
- 👥 **多账号与登录保活**：支持多账号隔离、记住登录、浏览器快切与访客公开模式
- 🪟 **页内小窗打开**：右键卡片可选默认或内网地址，直接以当前页、新标签或小窗打开
- 🛠️ **深度自定义与安全模式**：支持管理员自定义 CSS/JS，异常时用 `/?safe=1` 一键恢复
- 💾 **整站备份与恢复**：管理员可导出 SQLite 备份，在满足存储和停写要求的环境中覆盖恢复

## 🖼️ 界面预览

### 「A 清透」浅色主题与 Komari VPS 概览

![「A 清透」浅色主题与 Komari VPS 概览](./doc/images/preview-clear-light.png)

### 「午夜棱镜」液态玻璃与桌面小组件

![「午夜棱镜」液态玻璃与桌面小组件](./doc/images/preview-glass-dark.png)

### 13 套内置主题与实时预览

![外观与布局主题切换](./doc/images/preview-themes.png)

## 🐳 快速部署

**升级到 0.7.9 前请阅读[快照、兼容检查与恢复步骤](./doc/LEON-PANEL.md#升级到-v079)。** 旧程序无法校验新密码摘要，请保留旧镜像和升级前的完整快照。下方示例使用 `latest`，如需固定到本版，请在[正式发布](https://github.com/Tleon-H/leon-panel/releases)后将镜像标签改为 `0.7.9`。

示例的 3002 端口只提供 HTTP。请先配置可信 HTTPS 或受保护的本地转发，限制访问来源，确认挂载目录可写且只有管理员和应用能读取设置码。远程电脑的 `127.0.0.1` 指向电脑本身。首次使用可按下方内容创建 `docker-compose.yml`。

```yaml
services:
  leon-panel:
    image: ghcr.io/tleon-h/leon-panel:latest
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

**从 0.7.9 开始，首次设置需要本机生成的一次性设置码。** 空库首次启动后，用 NAS 管理员文件管理器打开挂载目录 `./conf/admin-setup/` 下的文本文件。请在 30 分钟内通过可信 HTTPS 或本机回环地址打开 `/#/login`，账号填 `admin@leon.local`，密码栏填文件第一行的设置码，再按提示设置自己的密码。设置码过期后重启服务可换发。已有账号仍使用原密码。

<details>
<summary>展开查看 Docker Run 与更新命令</summary>

**Docker Run**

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

**更新版本**

升级或恢复前，请先让所有实例停写、排空请求并另存完整快照。整站恢复只保留一个管理员维护入口。示例直接挂载上传根，启动、上传和导出可继续使用。覆盖恢复请先在可改名的普通子目录中[隔离暂存和核验](./doc/LEON-PANEL.md#管理员备份与恢复)。连接中断或回滚异常时保持停写，保留副本并[核对恢复状态](./doc/LEON-PANEL.md#管理员备份与恢复)，避免重复覆盖。

```sh
docker compose pull && docker compose up -d
```

</details>

## 📚 更多文档与开源协议

- 当前版本：`0.7.9`
- 详细文档：[技术与运维说明](./doc/LEON-PANEL.md) · [卡片智能选址](./doc/SMART-NETWORK.md) · [Komari VPS 概览](./doc/komari.md) · [更新日志](./UPDATELOG.md)
- 开源协议：本项目基于 [MIT](./LICENSE) 协议开源

<details>
<summary>升级保留登录与本地开发说明</summary>

### 更新时保留登录

- 升级前建议先在「系统应用 → 备份导出」备份，并保留原 `./conf`、`./uploads`、`./database` 挂载目录；单容器沿用原数据库重建后，勾选「记住登录」的会话自动保留。
- 多实例共用 Redis 时需先隔离验证，统一停写并同时升级所有实例，并确保 Redis ACL 允许 `session_boot_lease:` 键的 `GET`、`SET` 与 `+eval`（详见 [更新日志 v0.5.0](./UPDATELOG.md#v050) 与 [升级到 v0.7.9](./doc/LEON-PANEL.md#升级到-v079)）。

### 本地开发与构建

- 环境要求：Node.js 22.6+、pnpm 8.15.9、Go 1.27+（内置静态资源通过 Go `embed` 自动打包）；旧版 `go-bindata` 工作区请先执行 `./build.sh --clean-legacy-bindata` 安全清理。
- 本地构建：`pnpm install && pnpm run build`，后端 `cd service && go test -race ./... && go build -o leon-panel main.go`；独立测试容器可执行 `docker compose -f docker-compose.leon-test.yml up --build`（端口 `13002`）。

</details>
