# Leon Panel 技术与运维说明

当前版本：`0.7.8`（内部结构版本码 `1`）。仓库为 [Tleon-H/leon-panel](https://github.com/Tleon-H/leon-panel)，采用 [MIT License](../LICENSE)。

## 升级到 v0.7.8

1. 先保存本地草稿。升级前[备份数据](#管理员备份与恢复)，保留现有配置、数据库、上传文件和自定义资源的挂载。使用 MySQL 时请另用数据库工具备份。保存旧镜像版本和升级前的备份，旧程序会拒绝恢复更高版本导出的备份包。
2. 使用预构建镜像时，将镜像标签改为 `0.7.8`，拉取并重建容器。使用仓库自带的 Compose 时，在对应版本源码目录执行 `docker compose up -d --build`。从 v0.7.7 升级无须手动改表。保留原数据库后，「记住登录」的会话可继续使用，内存中的临时会话需重新登录。
3. 前后端请一起更新，刷新所有已打开的标签页。确认登录页和「关于」显示 `v0.7.8`，或检查 `POST /api/about` 返回的 `versionName` 为 `0.7.8`、`versionCode` 为 `1`。检查原有分组、卡片顺序和布局。登录后长按小图标或详情卡片，直接拖到新位置，取消编辑后应恢复原顺序。

升级后沿用原主题和壁纸。在「系统应用 → 外观与布局 → 主题」中切换预设时，默认保留全局图标样式。只有勾选「图标样式」才会套用预设的大小图标模式、标题与描述显隐、文字颜色、徽章和单色设置。分组单独设置不变。从预览返回设置时保留本次勾选，关闭设置后清除临时选择。退出预览不会保存修改。

「A 清透」沿用首页原有的动态尺寸和间距，应用卡片和监控卡随布局、字号和可用宽度调整。默认保留当前壁纸。要同时更换背景，勾选「换配套壁纸」或在预览条勾选「壁纸」。如只想换背景，在「应用范围」中仅勾选「壁纸」。配套壁纸按深浅模式和视口比例自动切换。

使用「A 清透」时，按下小图标或详情卡片，卡片会随按压位置轻微倾斜。长按进入桌面编辑后可直接拖动，沿途卡片依次让位。松手时，卡片根据拖动速度回落到目标位置。按住卡片时按 Esc 取消，再松手不会打开链接。搜索框和右侧工具按钮也有按压反馈。

已启用 Komari 的管理员可点击搜索框下的 VPS 入口原地展开概览。下方分组随之下移，概览为右侧工具栏留出空间。再次点击入口或按 Esc 收起，分组回到原位。其他主题沿用原来的弹窗。开启「减少动效」或系统的减弱动效选项后，卡片仍可拖动排序，相邻卡片直接换位，概览直接展开或收起。

「A 清透」以背景模糊为基础，浏览器支持时再叠加折射。镜片加载失败或浏览器忽略 SVG 滤镜时仍可显示磨砂效果。滚动时若连续多帧绘制过慢，滚动区域暂时只保留基础模糊，停止滚动后自动恢复。浏览器不支持背景模糊，或启用减少透明度、增强对比度或强制颜色时，卡片会使用实色背景。

在「A 清透」的监控详情卡上，点击百分比查看明细，再次点击或按 Esc 收起。窗口宽度不超过 640 像素时，明细在监控卡下方单独显示。展开搜索引擎菜单时，按一次 Esc 收起菜单并将焦点移回引擎按钮，保留搜索词、主题预览或桌面编辑草稿。

普通模式下，首页工具栏在右下角竖排，返回顶部按钮随滚动单独出现。窄屏会为按钮留出空间。默认边距和标准字号下，宽度为 360 或 390 像素的页面可能从每行两张详情卡改为一张，卡片顺序不变。桌面编辑操作区和可选的底部 Dock 各自独立。

「系统应用」默认打开「外观与布局」。深浅模式和文字大小仅用于本浏览器当前站点，切换账号共用字号。「标准」沿用原显示，另外两档同步增大卡片、分组、菜单和表单文字。布局、卡片、壁纸和字体仍随账号同步。只想换壁纸或卡片材质时，在「主题」中仅勾选对应范围。导入旧主题也可能更改布局。原「桌面与布局」里的网络、小组件及管理员代码编辑器在「网络与小组件」。

旧页面缺少保存所需的读取基准，服务端会拒绝覆盖已有设置。重置外观分两次保存，若有失败，请留在当前页面重试。多个页面同时修改同一字段或组件顺序时，如遇冲突，请先复制草稿，刷新核对后再编辑。超过 12 个小组件的旧桌面可继续查看和编辑。导入卡片中断时，请保留当前窗口，按提示核对已保存的分组和卡片再继续。

从搜索结果进入排序会先恢复完整列表。若希望只交换同一组的部分卡片，请先在完整列表中开启该组排序，再搜索并拖动命中的卡片。隐藏卡片保留原位置。跨组移动和分组排序请退出单组排序，使用桌面编辑。

v0.7.0 引入的两项功能可独立使用。升级不自动开启网络检测，也不要求配置 Komari。

- **[卡片智能选址](./SMART-NETWORK.md)** 在首页地球菜单保留原有固定偏好。如需自动选址，管理员先保存全站规则，登录用户再选择「自动」并测试连通性。内外网共用同一面板来源时请留空可信来源，按文档配置独立端点或手动选择。
- **[Komari 概览](./komari.md)** 通过服务端环境变量 `KOMARI_BASE_URL` 只读启用，仅管理员可见。使用可信 HTTPS 根来源，无需密钥。未配置时管理员首页仍为窄屏和紧凑布局预留固定间距。

## 功能实现细节

- **首页外观预设、几何壁纸与 Naive UI 主题联动**：外观与布局内置 13 套外观预设（含 5 套极简扁平几何主题与 5 张纯平几何 SVG 壁纸），支持按项预览并局部或整套应用；`src/hooks/useTheme.ts` 与 `src/utils/panel/naiveTheme.ts` 动态同步 Naive UI `themeOverrides` 与 `--leon-ui-*` CSS 变量，保证弹窗、表单与首页风格一致。
- **站点图标包豪斯统一策略**：保留网站原有 Favicon，默认套用统一包豪斯几何徽章容器（`iconBadgeStyle: 'bauhaus'`），支持可选单色滤镜（`iconMonochrome`，悬停恢复原色），并在图标编辑器内置包豪斯色板与 HomeLab 单色图标快选。
- **Leon Studio 内置美化与扩展引擎**：
  - 主题包 JSON 导出 / 校验导入，以及 `standard` / `compact` / `dock` 布局模式；
  - 视觉特效与桌面小组件（增强时钟、云便签、沙箱 Iframe Widget）通过既有 `ModuleConfig`（`module_configs` 表）按账号持久化，零表结构变更；
  - 管理员自定义 CSS/JS 代码片段存储于 `module-leonStudioCustomCode`，后端 `service/api/api_v1/system/ModuleConfig.go` 强制校验管理员角色（非管理员返回 `1005`），并与 `/custom/index.css`、`index.js` 保持兼容；
  - 访问 `/?safe=1`（或 `#/?safe=1`）进入安全模式，跳过自定义 CSS/JS 注入并展示顶部恢复条。
- **品牌静态资源白名单**：`service/router/web.go` 放行 `/favicon.svg`、`/favicon-black.svg`、`/favicon.ico`、`/apple-touch-icon.png`、`/pwa-192x192.png`、`/pwa-512x512.png`，继续保持 `/logo.png` 返回 `404` 的安全路由边界。
- **分组独立卡片样式**：每个分组可单独设置为“跟随全局”“详情图标（大卡片）”或“小图标”。分组表 `item_icon_group` 使用可空字段 `icon_style`（`NULL` 跟随全局，`0` 详情大卡片，`1` 小图标）。
- **首页聚合加载与本地缓存**：首页通过 `includeItems` 一次获取当前账号的分组、每组样式及排序后的卡片；请求期间展示顶部加载条，失败时保留已有卡片并支持重试；按已确认身份隔离缓存首页快照，访问 `/clear` 可清除本地快照。
- **卡片右键双地址打开**：大卡片和小图标均在右键菜单中提供已填写的默认地址与内网地址，支持当前页、新标签页（`noopener`）及页内小窗打开，拒绝不安全协议。
- **搜索栏与自定义引擎**：支持 `/` 快捷键聚焦（编辑文本、中文输入法组合及弹窗期间不抢占按键）；登录后可增删改自定义搜索引擎并排序，仅接受 `http`/`https` 模板。
- **图库与公共图库**：文件按上传入口自动标记分类（图标 / 壁纸 / 未分类），支持按分类筛选、关键词搜索、分页、批量上传和批量删除（服务端逐项核对归属与路径边界）。管理员可将自己的图片标为公共，供其他已登录用户选用但不可删除。
- **多账号切换**：浏览器仅保存登录会话令牌，不保存密码；切换后按目标账号重新加载数据与设置，退出时撤销当前会话。
  同一浏览器中，使用「记住登录」的标签页共享登录状态。若另一页切换账号或退出，旧首页会清空并锁定。点击提示中的「刷新」后，先确认当前账号再继续编辑。未勾选「记住登录」的临时会话仅在当前标签页生效。
- **系统状态监控**：支持查看主机 CPU、内存和磁盘占用；离开页面时停止定时轮询，避免迟到响应写回。后端已升级至 `gopsutil/v4`，Linux 内存已用空间口径与现代 `free` / `htop` 保持一致（`Used = Total - Available`，取代旧版 `gopsutil/v3` 的 `Total - Free - Buffers - Cached`）。

## 管理员备份与恢复

入口位于登录后的「系统应用 → 备份导出」，仅管理员可见与可调用。

### 备份导出（`/api/backup/export`）

- **打包范围**：
  - SQLite 数据库：通过 `VACUUM INTO` 生成一致性快照（`database/database.sqlite`），并在 `manifest.json` 中记录 SQLite 版本与 `integrity_check` 结果，不直接拷贝正在写入的 `.db` / `-wal` / `-shm`。
  - 配置的上传目录（默认 `./uploads`，必须位于应用目录内）。
  - `conf/conf.ini`。
  - `web/custom`（若存在）。
- **安全与限额**：不跟随符号链接、拒绝越界路径、同一时间仅允许一次导出或恢复；单次最多约 2 万个文件、总计 512MB。MySQL 环境不提供在线导出与恢复，请使用 MySQL 原生工具备份。
- **隐私提示**：备份包包含密码哈希、密钥和私人导航配置，请妥善保管，切勿上传到公开位置。

### 整站覆盖恢复（`/api/backup/restore`）

- 页面会明确告知覆盖风险，管理员必须勾选确认并提交确认值才会执行写入。
- 服务端严格校验 `manifest.json`：来源必须为 `Leon Panel`、格式为 `1`、内部结构版本码与当前程序匹配、语义化版本号不高于当前程序；逐文件校验大小和 SHA-256，并对快照执行 `integrity_check`。
- 覆盖前先对临时解压库执行兼容迁移与校验，再将当前数据备份留存用于失败回滚；数据库通过 SQLite 在线备份写回当前连接，不中断服务。
- 端口等 `conf/conf.ini` 配置变更会在下次进程启动时生效。

## 端到端页面检查

仓库提供基于 `puppeteer-core` 的本地端到端检查脚本（需自行准备仅含示例数据的测试实例）：

```sh
BASE_URL=http://127.0.0.1:13002 E2E_USERNAME=admin@leon.local E2E_PASSWORD=你的密码 CHROME_PATH=/usr/local/bin/google-chrome node e2e/leon-flows.mjs
BASE_URL=http://127.0.0.1:13002 E2E_USERNAME=admin@leon.local E2E_PASSWORD=你的密码 E2E_MEMBER_PASSWORD=临时普通账号密码 CHROME_PATH=/usr/local/bin/google-chrome node e2e/own-gallery.mjs
BASE_URL=http://127.0.0.1:13002 E2E_USERNAME=admin@leon.local E2E_PASSWORD=你的密码 E2E_MEMBER_PASSWORD=临时普通账号密码 CHROME_PATH=/usr/local/bin/google-chrome node e2e/batch-delete.mjs
```

CI（`.github/workflows/ci.yml`）基于 Go 1.27 与 Alpine 3.24（容器镜像基线）自动执行前端单元测试、TypeScript 类型检查、生产构建、`go vet ./...`、`go test -race ./...`（内置静态资源通过 Go 标准库 `embed` 直接嵌入）、真实 MySQL 8.0 并发集成测试（`go-mysql`，通过 `LEON_TEST_MYSQL_DSN` 启用）、真实 Redis 7 认证握手与会话守卫集成测试（`go-redis`，通过 `LEON_TEST_REDIS_ADDR` 启用）及 AMD64/ARM64 Docker 镜像构建与容器冒烟验证。

> 从早期使用 `go-bindata` 的本地工作区拉取更新时，可执行 `./build.sh --clean-legacy-bindata` 清理历史生成文件（该命令与 `.dockerignore`、`Dockerfile` 一致，仅在逐文件校验首两行确为 `// Code generated for package ... by go-bindata DO NOT EDIT. (@generated)` 与 `// sources:` 时才删除，不会误删任何手写文件）。

## 自动发布与镜像构建

- **正式发布（`.github/workflows/docker-build-push.yml`）**：监听正式版本标签 `v*`（排除 `v*-*`）与手动 `workflow_dispatch`，拆分为 3 个解耦任务：
  1. `docker`：通过 `scripts/check-version.cjs` 校验 `package.json`、`service/assets/version` 与 Git 标签严格一致，使用 Buildx（启用 GitHub Actions 缓存）构建并仅推送版本镜像 `ghcr.io/tleon-h/leon-panel:<version>`（支持 `linux/amd64`、`linux/arm64`；若配置了 Docker Hub 同步，同时推送 `<DOCKER_IMAGE_NAME>:<version>`），并在镜像标签与 OCI Index/Manifest Annotations 中写入 `org.opencontainers.image.version`。
  2. `promote-latest`：使用共享并发组 `release-latest-tag`（`cancel-in-progress: false`、`queue: max`）排队串行执行，避免并发等待中的手动或标签提升任务被驱逐，并采用状态收敛（level-triggered）策略：由 `scripts/resolve-latest-promotion.cjs` 分别检查每个已启用镜像仓库（GHCR 与可选 Docker Hub）当前实际 `:latest` 的 OCI 版本与远端已发布的最高稳定 SemVer 版本（遇到认证/网络等异常时 fail-closed，绝不盲目覆盖；若存量 `:latest` 缺少 OCI 版本元数据，则按同仓库清单摘要 `sha256` 匹配已知稳定版本作为版本下限，匹配不到时保留既有 `:latest` 不覆盖，首次发布的 404 场景不受影响），仅将 `:latest` 收敛至不低于当前实际 `:latest` 的最高已发布稳定版本（通过 `docker buildx imagetools create` 保留多架构清单并写入 OCI 版本注解）。
  3. `release`：仅依赖 `docker`（与 `promote-latest` 解耦，确保任何完成版本镜像推送的标签都会独立创建 GitHub Release），使用最小权限 `contents: write`，通过 `scripts/extract-release-notes.cjs` 从 `UPDATELOG.md` 提取对应版本说明（未匹配时自动回退至 GitHub 自动生成说明）。
- **预发布（`.github/workflows/docker-build-push-beta.yml`）**：监听 `v*-*` 标签与手动触发，调用 `scripts/check-version.cjs --prerelease` 校验预发布标签格式，仅推送对应预发布标签镜像并发布 GitHub Prerelease，绝不更新 `:latest`。
- **可选 Docker Hub 同步**：当仓库同时配置了 Secrets `DOCKERHUB_USERNAME`、`DOCKERHUB_TOKEN` 与 Variable `DOCKER_IMAGE_NAME` 时，版本构建与受 SemVer 保护的 `:latest` 提升均自动同步至 Docker Hub；未配置时自动跳过并仅发布至 GHCR，不中断发布流程。

### 首次发布验收清单（GHCR 公开可见性与匿名拉取）

GitHub Container Registry（GHCR）首次推送生成的新容器包默认可见性为 **Private**。首次发布完成后请按以下步骤完成公开化与验收：

1. 合并发布流水线 PR 至 `master`，推送 `v0.4.1` 标签并确认 `.github/workflows/docker-build-push.yml` 的 `docker`、`promote-latest`、`release` 任务全部成功。
2. 前往 GitHub 仓库的 **Packages** → `leon-panel` → **Package settings** → **Danger Zone → Change visibility**，将包可见性从 **Private** 修改为 **Public**。
3. 在未登录 GHCR 的环境（或先执行 `docker logout ghcr.io`）运行匿名拉取验收，确认版本标签与 `:latest` 均可免认证拉取：

```sh
docker logout ghcr.io
docker pull ghcr.io/tleon-h/leon-panel:0.4.1
docker pull ghcr.io/tleon-h/leon-panel:latest
```

## 独立测试容器

```sh
docker compose -f docker-compose.leon-test.yml up --build
```

该测试栈使用独立数据目录 `./leon-test-data` 与主机端口 `13002`，不会影响正式数据目录。
