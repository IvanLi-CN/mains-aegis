# Web management UI

> 当前有效规范以本文为准；实现覆盖与当前状态见 `./IMPLEMENTATION.md`，关键演进原因见 `./HISTORY.md`。

## 接管说明

- 本规格完成的是 Web 管理端 v1 基线；当前 LAN 设置语义与 hosted Connect 收敛以 [`lan-management-convergence`](../lan-management-convergence/SPEC.md) 为准，本规格保留 UI foundation 与 USB / devd 会话约束的历史记录。
- Web 无 devd 的 LAN 管理、LAN/USB logical device 收敛、`safeSettings` 废弃与新的 `connection / settings / trace` 信息架构，已转由 [`lan-management-convergence`](../lan-management-convergence/SPEC.md) 接管。
- 本规格保留 Fleet、Connect、DeviceRegistry、USB CDC / Web Serial、firmware mismatch gate 等 v1 UI foundation 的历史记录。

## Related ADRs

- [ADR 0001: Assign summaries to their owning pages](../../adr/0001-assign-summary-ownership-to-pages.md)

## 背景 / 问题陈述

- `mains-aegis` 已具备设备侧只读 `v1` HTTP API、mDNS / DNS-SD 与 `/api/v1/status` SSE 底座，但缺少浏览器侧管理界面。
- UPS 可能有多台硬件同时在线；单设备 Dashboard 不能作为唯一入口。
- 管理界面必须优先支持多设备快速扫视；LAN 设备始终通过设备本体 HTTP API 连接，USB CDC / Web Serial 则承担本地可写 USB 会话，只允许安全设置与 WiFi 配网。

## 目标 / 非目标

### Goals

- 新增独立 `web/` 管理端，使用 Vite + React + TypeScript + Bun。
- 使用根目录 `DESIGN.md` 的 Cohere 风格作为视觉基线。
- 实现多设备 Fleet 卡片网格，覆盖 online、offline、warning、critical、assist、backup 等状态。
- 实现设备接入页、单设备总览、电源路径、电池与 BMS、温度与保护、设备信息、API 调试页面。
- 对接设备侧现有只读接口：`/api/v1/ping`、`/api/v1/identity`、`/api/v1/network`、`/api/v1/status` 和 status SSE。
- 提供 mock fixtures 和正式路由 seed 场景，使无实机环境也能稳定预览、交互测试与截图验证。
- 提供真实可安装 PWA：manifest、maskable icons、service worker app-shell precache、首开后离线恢复、非打断式安装推荐，以及新版本后台下载后的手动升级提示。
- 在现有 `web/` 管理台上新增 USB CDC / Web Serial 数据源，复用 `Identity`、`NetworkSummary`、`UpsStatus` 状态模型。
- 使用 CLI-managed devd 作为本地 USB 控制 owner；普通 CLI 命令通过 `mains-aegis` 自动复用或按需启动 singleton IPC daemon，Web/App 通过显式 `mains-aegis daemon http` 使用同一 USB CDC 安全控制面。
- 通过 USB CDC structured JSONL 协议支持握手、状态读取、结构化日志、安全设置与 WiFi 配网。
- 当前写入范围限制为 WiFi SSID/PSK 覆盖或清除、手动充电偏好、USB session 日志级别与 Advanced Power 高级设置；PSK 不在 API、日志或 UI 中回显。

### Non-goals

- LAN HTTP/SSE 不实现远程写控制、清故障、切输出、改充电动作或高风险 UPS 状态改变。
- 不实现 broker、桌面 companion、多消费者串口分发或 WebUSB 首版路径；devd 是允许的单 owner CDC 本地控制层。
- 不新增设备侧聚合 API；多设备汇总由浏览器端 `DeviceRegistry` 完成。
- 不做用户账号、鉴权、设备绑定、TLS、跨网段发现或云端服务。
- 不改造 `docs-site/`；文档站与管理端保持独立。
- Demo 复用 Web 管理端正式路由和正式交互，仅通过 mock 数据源替换真实设备接口；截图资产默认作为 owner-facing evidence，不自动进入 PR 正文。
- PWA 离线能力只覆盖 Web app shell、构建产物、Pages fallback、PWA 图标和 bundled static firmware artifacts；真实设备 `/api`、`/events`、LAN HTTP/SSE、USB/Web Serial 与 GitHub Release live catalog 不做离线模拟。
- PWA 新版本使用 prompt 模式：service worker 安装阶段在后台下载新 app shell，`onNeedRefresh` 后显示非阻塞更新提示；用户点击 `Update` 并确认后才允许刷新页面并切换版本。
- 安装推荐不自动触发浏览器原生安装框，不引入账号、远端埋点或跨设备安装状态；所有频率控制只保留在当前浏览器本地。
- Demo Mode 不展示安装推荐或侧栏安装入口；安装后的 PWA 始终启动正常管理台，不能承诺保留 mock 场景。

## 功能规格

### PWA 安装推荐

- `Install Eligibility` 仅在应用尚未安装，且当前浏览器已提供原生 PWA 安装动作或可展示 iOS 安装指引时成立；应用在 standalone display mode 运行或收到原生安装成功事件后，必须停止推荐。
- Chromium 等提供 `beforeinstallprompt` 的浏览器中，Web 必须保留该事件并抑制浏览器默认时机；只有用户点击明确的 `Install app` 命令后，才可调用原生安装框。
- iOS 安装路径使用应用内、可关闭的说明对话框，指导用户在浏览器的分享菜单选择 `Add to Home Screen` 并确认 `Add`；不得假设特定浏览器、伪造系统 UI 或尝试自动跳转。
- 侧栏中的 `Install app` 是命令按钮，不是指向空路由的链接。它只在 `Install Eligibility` 成立时显示，并在应用已安装或当前浏览器没有可用安装路径时隐藏。
- Fleet 或 Connect 页面在用户完成首次交互约五秒后，才能显示非打断式底部安装推荐；侧栏入口可立即使用。安装推荐不得显示在设备操作页、固件烧录流程或对话框期间，且 PWA 更新提示优先。
- 用户关闭安装推荐、关闭 iOS 指引或拒绝原生安装后，当前浏览器静默三十天；成功安装后不再显示。不得把打开 iOS 指引本身视为安装完成。
- Demo Mode 必须隐藏底部安装推荐和侧栏 `Install app` 命令。

### Fleet 总览

- `/` 为默认入口，使用响应式设备卡片网格。
- 每张卡片固定展示设备别名/hostname、位置、在线状态、运行模式、最高告警、SOC、供电来源、负载是否供电、电池是否可用、是否需要处理、连接状态和 stale 时间。
- Fleet 卡片不得默认展示 OUT A/B、charger、pack voltage 等技术细节；这些字段保留在单设备详情与 API 调试页。
- 支持搜索设备、hostname、位置，并支持 `all / critical / warning / offline` 过滤。
- 排序规则：Critical 优先，Warning 次之，Info/OK 在后，Offline 保留并显示 stale 时间。

### 设备管理

- `/connect` 在 hosted/self-hosted devd UI 中只保留 devd discovery，USB 设备通过 devd 接入，LAN 设备则按 devd 提供的地址直连硬件 HTTP API。GitHub Pages/public-static 构建明确收口为 browser-direct LAN 入口：默认显示手动 LAN 目标和手动 IPv4 CIDR 扫描，不再隐式假设 same-origin devd。
- USB 连接入口必须显示浏览器支持状态、连接/断开状态、用户取消授权、串口不可用或已占用等错误。
- devd 入口在发现多个 USB CDC candidates 时必须显示候选设备选择器；用户明确选择某个 devd device id 后才可创建控制 session。Web 不得基于已连接、已识别、第一个或最近使用自动替用户选择硬件。
- 若 USB `Bind USB` 成功后 devd 返回 `companion_lan_candidate`，Connect 必须在同一卡片内就地显示 inline `Bind LAN companion` 提示，展示 mDNS 与 `IP:Port`；在用户确认前，该候选不得自动变成 `Use WiFi` 按钮，也不得写入 localStorage。
- companion-LAN 确认成功后，Web 本地记录必须同时保存可直连的 mDNS HTTP 地址与回退 `IP:Port`：`rememberedChannels.http.baseUrl=http://<hostname_fqdn>`、`rememberedChannels.http.mdnsHost=<hostname_fqdn>`、`rememberedChannels.http.fallbackBaseUrl=http://<ip>:<port>`，并把 `preferredTransport` 切到 `http`；devd companion 仍保留在同一 logical device 的 remembered `devd` channel 中。
- Web 的默认直连选择统一遵循 [`client-transport-priority`](../client-transport-priority/SPEC.md)；本规格不再重复定义 `hostname_fqdn > hostname > ip:port` 矩阵，只要求未确认 companion 时不得把 pending candidate 自动提升为默认连接路径。
- 真实 USB `SerialPort` 不写入 localStorage；刷新页面后需要重新授权。mock USB 设备可用于视觉证据与无硬件验证。
- 添加时按 `ping -> identity -> network -> status` 探活；失败显示 API-compatible error envelope。
- GitHub Pages/public-static 构建中的手动 LAN 目标合同固定为：接受 `hostname` / `FQDN` / `IPv4` / `IPv4:port`，兼容完整 `http://...` URL；输入缺省时自动补成 `http://`。若探活命中的是 devd HTTP service，而不是设备本体 API，则必须拒绝并把用户导向 devd discovery 面板。
- GitHub Pages/public-static 构建中的 browser-direct LAN 只正式支持 `Chrome 142+` 且 secure context；不满足条件时，Connect 必须保留只读说明与迁移指引，并禁用手动连接和 CIDR 扫描按钮。
- GitHub Pages/public-static 构建中的手动 IPv4 CIDR 扫描只在用户点击后执行，发现阶段只请求 `GET /api/v1/identity`，固定并发 `8`、单地址超时 `800ms`，且只接受展开后 `2..256` 个 host 的 IPv4 CIDR。扫描命中先作为 session-local 候选显示，不得自动写入 localStorage。
- 扫描进行中必须持续展示已完成 host 数、host 总数与命中数，并同步渲染进度条；不得只把按钮文案改成忙碌态后让用户干等。
- CIDR 扫描候选必须按 `identity.device_id` 与现有 saved record 合并；只有用户显式点击 `Add WiFi` 或 `Open` 后，才运行完整 `probeDevice` 并刷新/持久化对应 `DeviceRegistry` 记录。
- 浏览器侧保存 `DeviceRegistry` 到 `localStorage`，并提供 demo fleet reset。

### 单设备详情

- Fleet Summary 只在 `/` 渲染；`/connect` 和所有 `/devices/:device_id/*` 页面不得重复设备数量、在线数或 fleet `Critical` / `Warning` 指标。
- 每个单设备页面必须在内容区拥有其能力的 `h1` 和对应内容。设备别名与连接态属于紧凑 Device Context，不能替代该标题或展开为摘要卡组。当前 Web App 不提供跨设备通知或全局告警入口。
- 设备通道切换、同通道重连和 companion 确认必须以设备操作代次 fence 旧请求；替换前关闭旧 SSE、串口 session、heartbeat 与 devd Web lease，等待租约释放后才安装新通道。旧通道的事件、恢复读取和迟到结果不得覆盖新通道或更新的读取代次。
- 单设备深链的未知 section 归一化到 Overview；设备加载或暂时不可用时仍保留当前路由的 `h1`，并在次级页用紧凑上下文明确 Connecting、Offline 或 Connection error。记录级 transport error 也必须触发该上下文，不得把保留的旧 telemetry 标为 Live。仅由当前 devd discovery 暂时纳管的设备在后续快照消失后不得继续作为 Fleet 或路由设备；设备仍在当前快照时，即使已完成 hydration 也必须以最新 discovery entry 作为对象权威，但临时 registry 已记录的明确 connection/stream failure 只能覆盖其失败状态；已保存记录仍随当前 discovery 恢复，恢复到 connected 时清除过期的 transport failure、stream error 与旧 telemetry；在线 transport 的命令失败保留在当前 entry 上并显示为动作错误，不得误报为连接中断；只读的 charge-control detail 与 preview 请求失败必须使用 transport/data-error 上下文，不因 HTTP 状态码而归类为动作失败；读取成功后必须恢复对应的 online/streaming 或 polling 状态并清除该读取错误；首个 status 尚未到达时显示 Waiting。
- `/devices/:device_id` 在其 `h1` 后展示完整单设备运行状态带与关键摘要。该完整 Device Overview 不得在 Power、Battery、Alerts、Thermal、Device、Firmware、Settings 或 API 页重复渲染。
- 活动告警只在当前设备的 Alerts 页展示，并通过既有设备导航进入；单设备页面不得渲染全局告警图标、徽标或跨设备快捷入口。
- `/devices/:device_id/power` 展示 input、charger、output gate、OUT A/B。
- `/devices/:device_id/battery` 展示 pack status、四节 cell voltage、cell delta、均衡起步阈值、BAL 状态、BMS readiness、三路 BMS MOS 状态与 issue detail。
- Cell voltage 面板必须把每串相对最低电芯的 mV 偏差写在 tile 内，并在当前 `balance_mask` 命中的 cell 上标注 `BAL`；颜色分级只做辅助，不能替代 delta 与 BAL 文本。
- `/devices/:device_id/thermal` 展示 TMP A/B 与保护上下文。
- `/devices/:device_id/device` 展示 identity、network、firmware。
- `/devices/:device_id/firmware` 展示 firmware artifact 选择、来源去重、Web Serial 直烧与 devd 代理烧录。
- `/devices/:device_id/settings` 对 LAN、USB CDC 或 devd 连接设备开放，提供 WiFi 配网、手动充电偏好、日志级别与 Advanced Power 高级设置。
- `/devices/:device_id/api` 展示固定只读 endpoints 与当前 JSON snapshot。

### USB CDC / Web Serial 协议

- Framing: USB CDC 串口上使用 LF 分隔 JSON frame（JSONL）。
- 固定 frame type: `hello`、`status`、`log`、`request`、`response`、`error`、`wifi_config`。
- Web 写命令必须带 `request_id`；固件以同一 `request_id` 返回 `response` 或 `error`。
- `hello` 返回协议名 `mains-aegis.cdc.v1`、capabilities、identity；USB identity 的 `capabilities.write_controls=true`。
- Web Serial 与 devd 在建立可写 USB session 前必须用 `identity.firmware.build_id`、`build_profile` 与 `features` 匹配可用 firmware artifact catalog；不匹配时必须阻断连接并显示 `firmware_artifact_mismatch` 气泡警告。用户只有点击显式的 “Ignore warning and connect” 后，才允许继续建立会话。
- USB Console 可以保留 raw/ignored 串口记录用于调试，但不得为缺少 defmt decoder 额外发明显著诊断标签；连接前的固件 artifact 匹配门禁才负责拦截不匹配固件。
- `request` 支持 `get_identity`、`get_status`、`get_settings`、`set_log_level`、`set_manual_charge_prefs`、`set_advanced_power`、`reset_advanced_power`；`set_advanced_power` 必须与设备 capabilities 同构，整块提交全部 11 个数字字段。
- `wifi_config` 支持 `op=set` 与 `op=clear`；`set` 接收 `ssid` 与 `psk`，固件仅回传 SSID 与 ack，不回传 PSK；`clear` 必须清空 EEPROM WiFi slot 并让固件运行时 WiFi 立即进入 `disabled`。
- WiFi 保存/清除在固件 ack 与后续 `status.network` 反馈完成前，Settings UI 必须保持对应按钮 loading/spinning，不能提前显示成功。
- `log` frame 是结构化开发日志入口，字段至少包含 `level`、`target`、`message`。
- Web App 将非 JSON legacy serial line 降级为 `raw_serial` debug log；协议响应必须保持 JSONL，以免阻塞 request ack。
- `error` frame 与 HTTP error envelope 对齐：`{ code, message, retryable, details }`。

### 固件烧录

- Web App 合并 bundled static catalog 与 GitHub Release catalog，按 `artifact_id` 去重，bundled 优先；`artifact_id` 必须包含 `build_id` 级身份，避免同 commit 的 dirty/local build 遮蔽 clean release build。
- Web Serial 只烧录带 `flash_address` 的 `image` 文件，并在写入前校验 `sha256`。
- devd 通过现有 artifact select + dry-run + flash API 完成代理烧录，仍然要求绑定设备；devd 只允许烧录本地 staged bundled artifact，不能把 GitHub Release-only artifact 当作 daemon 本地文件。
- devd 烧录目标必须用 `identity.device_id` 精确匹配当前 Firmware record；多设备或 identity 缺失时必须阻断，不得选择任意 bound/connected device。

### mains-aegis-devd 本地控制面

- host tools 位于 `tools/mains-aegis-host/`，使用 Rust 实现，并产出 `mains-aegis` CLI 与 `mains-aegis-devd`。
- devd 通过 scan/list/bind/connect 管理设备；真实写入要求已连接且 identity 可用的 USB CDC 设备。
- Web App 的 devd 入口先执行 devd scan；没有候选时显示无设备，单候选时可直接提交，多个候选时必须渲染选择器并等待用户选择。多设备场景不得自动选择，也不得要求用户拔掉其它设备作为常规工作流。
- hosted/self-hosted devd UI 不再重复渲染 Web Serial 与手动 LAN fallback 面板；devd discovery 中的 LAN 候选连接后必须落为 direct HTTP record，而不是 `devd transport` record。
- Web devd 控制必须由 devd Web lease 支撑。Web 创建 lease 后按 devd 返回的 `heartbeat_interval_ms` 续租；所有 WiFi config、settings、USB Console hydration 与 event stream 请求必须携带有效 lease。
- Web 正常断开、移除设备或页面关闭时必须尽量优雅释放 lease：优先普通 `DELETE`，页面卸载时使用 keepalive request 或 `sendBeacon`。释放成功后 UI 移除 USB connected 标记，但保留同一设备的 LAN/WiFi 记录。
- 网络抖动时 UI 不应立即误报断开：SSE 断开或单次 heartbeat 失败先进入 reconnecting / degraded 状态；只要在 devd TTL 内续租恢复，USB 标记保持。devd 返回 `web_session_expired` 后，UI 才移除 USB connected 标记并提示重新连接。
- Web 不得在本地 localStorage 中持久化 devd lease；刷新页面后必须重新创建 lease，不能复用过期 session。
- 连接硬件、保存 WiFi、清除 WiFi 与 settings 失败必须以气泡 callout 展示；成功反馈可以保留为低噪音 inline status。
- 失败气泡 callout 必须提供显式关闭入口（`aria-label="Dismiss message"`）；关闭只清除当前这条提示，不得阻止下一次失败再次展示。
- devd 连接在创建 Web lease 并读取 identity 后必须执行同样的 firmware artifact 匹配门禁；不匹配时释放刚创建的 lease，不得继续占用 USB，除非用户显式忽略警告并重新发起连接。
- devd 对 Web/App 暴露显式 localhost HTTP service：`/api/v1/ping`、`/api/v1/identity`、`/api/v1/network`、`/api/v1/status`、`/api/v1/settings`、WiFi config、settings endpoints，以及 Web Console 兼容 hydration；CLI 使用 IPC。
- Trace 查询返回 bounded tail logs/trace，默认 `logs_limit=200`、`trace_limit=600`，上限分别为 `500` 和 `2000`。
- 同一 `identity.device_id` 通过 LAN 与 USB 同时发现时，Web App 合并为一条 `DeviceRecord`，并显示 WiFi/LAN 与 USB 两个连接标记。

### 纯前端 Demo

- Demo 站点与正式站点使用同一套前端、同一套路由、同一套导航和交互，只把设备接口替换为 `mock:` 数据源。
- Demo 提供独立 build target `bun run web:build:demo`，产物为 `web/dist-demo`，独立部署在其 root（`DEMO_BASE` 可覆盖），与正式站点共用同一 App 树、正式路由和视觉组件，不复制页面。
- Demo 模式由构建产物或正式 build 上的 `demo=` 参数开启，绝不由 URL path 决定：demo build 的所有路由都是 Demo surface，正式 build 带 `demo=` 时进入同一套 mock 运行态。路由与正式站点一致（`/`、`/connect`、`/devices/<id>/...`），不带 `/demo` 之类的前缀。缺省或未知的场景与预设分别在 bootstrap 时归一化为 `demo=fleet` 与场景默认预设，并用 replace 语义写回地址栏。
- 分享状态由两个正交维度组成：`demo=<scene-id>` 只选择界面（路由与页面），`d_preset=<preset-id>` 只选择 mock 层初始数据；`d_preset` 等于该场景默认预设时省略。`d_persona` / `d_net` / `d_stale` 承载查看者、网络与遥测状态。场景与预设 registry 定义在 `web/src/demo/registry.ts`，未知值分别回落到 `fleet` 与场景默认预设。场景覆盖 Fleet、Connect 与全部设备分区（overview / safety / power / battery / device / firmware / settings / api），`route.section` 与场景一一对应，任意路由都能解析出所属场景。
- Demo runtime 必须在 React 渲染前完成：`main.tsx` 先解析分享状态并启动 runtime，失败时只渲染安全错误面，不得渲染 App 或回退真实 device API。
- Demo Inspector 属于演示契约：Demo 模式下页面内始终存在独立浮动入口，收起态是 pill bubble，展开后在原位显示面板；bubble 可整块拖拽，位置在视口内 clamp，拖动结束不得被当成点按而误展开。入口不得占用或改写 `app-bar` 的品牌位，品牌标记保持正式形态。面板至少提供 scene（界面）、preset（数据）、viewer、network、stale telemetry、simulated action 记录与 share link；模拟写操作只更新内存 mock 模型并在面板内记录。切换预设只改 URL 参数并重载 mock 记录，不改变当前路由。
- 面板布局（停靠边、位置、收起）只存 localStorage，场景与分享状态写 URL；场景切换与状态变更走 client-side navigation，不触发整页 reload。
- Demo 部署 root 下的产品路由必须有静态深链恢复：`web/scripts/demo-preview.mjs` 以 history fallback 服务无扩展名路径，刷新分享链接不得落到 404；缺失的静态资源仍返回 404。
- Demo 构建不注册 service worker，也不请求任何真实后端。
- `mock_hosted=1`、`mock_devd_target=...`、`stored_target_preset=...`、`mock_browser_capability=...`、`theme=...` 只用于 mock UI 复现 devd / companion / 浏览器能力 / 主题状态，不得出现在 owner-facing 真机操作文档、真实 handoff URL 或实机验收步骤中。
- 上述参数中 `mock_hosted`、`stored_target_preset`、`mock_browser_capability`、`theme` 只在 Demo 模式生效；`stored_target_preset` 在 bootstrap 与用户切换场景或预设时必须被移除，否则刷新会恢复 preset 设备而不是所选场景与数据。`mock_devd_target` 保留对非 `mock:` 值时等价于 `devd_target` 的兼容回退，只有 `mock:` 值要求 Demo 模式。
- `mock_connect_preset=feedback` 只在 Demo 模式生效，用于预填 `/connect` 的 CIDR 扫描目标、注入一条可关闭的扫描失败提示，并放慢每个 host 的探测节奏，使扫描进度可观察；非 Demo 构建必须忽略该参数。
- 典型演示脚本：
  - 普通路径：`/?demo=fleet` -> 点卡片 -> `/devices/<id>?demo=device-overview` -> `/devices/<id>/api?demo=device-api`；站内导航按目标路由重写场景，`d_*` 原样带过去
  - 异常路径：`/devices/mains-aegis-a1b2c3/battery?demo=device-battery&d_preset=power-cooldown`
  - 空数据路径：`/connect?demo=connect`（该场景默认预设即 `empty`），或在 Fleet 场景把预设切到 `Empty fleet`
  - 大数量路径：`/?demo=fleet&d_preset=large`
  - 同一界面换数据：`/?demo=fleet&d_preset=offline`
  - 连接反馈路径：`/connect?demo=connect&mock_connect_preset=feedback`，关闭预置失败提示后点 `Scan LAN` 观察扫描进度与候选卡片

## 接口与数据流

- Web 端以 `docs/specs/wifi-service-discovery-api-foundation/contracts/http-apis.md` 为只读 API 契约来源。
- `DeviceRegistry` 保存 `device_id -> base_url -> latest snapshot -> connection state`。
- 在线设备优先使用 `EventSource` 订阅 `/api/v1/status`；SSE 失败后关闭 stream 并回退到 `GET /api/v1/status` 轮询。
- mock 设备使用 `mock:` base URL，不发真实网络请求，供视觉验证和开发预览使用。
- 所有错误统一映射为 `{ code, message, retryable, details }`，页面不得拼接非契约形状错误。

## 验收标准

- `bun install` 成功，并保留根项目 commitlint workflow。
- `bun run web:check` 通过。
- `bun run web:build` 通过。
- `web/dist` 包含 `manifest.webmanifest`、`sw.js`、192px/512px maskable PNG icons；manifest 的 `start_url` / `scope` 必须同时支持 `PAGES_BASE=./` 与显式子路径部署。
- PWA service worker precache 必须覆盖 app shell、Vite 构建产物、Pages `404.html`、相对 base 深链 navigation helper、PWA icons 和 bundled firmware static artifacts；不得把 `/api`、`/events` 或真实设备 runtime endpoints 当作离线数据缓存。
- PWA 更新提示必须静默处理安装缓存阶段；新版本 ready 后显示非阻塞提示，点击 `Update` 先弹出确认，确认后才调用 service worker update 并刷新。
- PWA 安装推荐只在 `Install Eligibility` 成立时出现；Chromium 原生安装框必须由用户点击触发，iOS 必须提供可关闭的手动安装指引，关闭或拒绝后本地静默三十天，且 standalone / 已安装状态不再推荐。
- Fleet mock 页至少显示 6 台设备，覆盖 standby、assist、backup、warning、critical、offline。
- `/connect` 能显示已保存设备，支持添加设备与探活错误显示。
- GitHub Pages/public-static 构建默认不轮询 same-origin `/api/v1/devices`；无 hosted metadata、无显式 devd URL 时必须直接显示 browser-direct LAN 入口。
- `/connect` 能连接 USB CDC 设备、附加 mock USB 设备、断开 USB session，并展示 Web Serial 不支持或串口不可用错误。
- `/connect` 在 devd 报告多个 USB candidates 时显示候选列表，用户选择后才占用设备；未选择时不得连接。
- `/connect` 通过 Web Serial 或 devd 连接 USB 设备时必须先校验 firmware artifact 是否匹配；不匹配时显示 `Firmware mismatch` 气泡并要求用户显式忽略警告后才可继续。
- Web devd session 正常断开后 devd 立即释放 USB 占用；异常断开后按 devd lease TTL 自动释放，UI 在 TTL 内抖动恢复时不误删设备。
- USB 设备连接后能在 `/devices/:device_id/settings` 写入 WiFi SSID/PSK、清除 WiFi、调整日志级别和手动充电偏好；PSK 提交后清空且不回显。
- `/devices/:device_id/api` 或 settings 页面能显示 USB structured logs。
- 正式路由能通过 `demo=true` 打开可复现 mock-only Demo，并通过页面内 Demo 控制面板切换 mock 场景，同时保持与正式产品一致的导航和页面结构。
- 单设备详情页可从 Fleet 卡片进入，并展示 power、battery、thermal、device、api 子页。
- 在 `393x852` 的 mock-only 移动视口中，Power、Battery、Alerts、Thermal、Device、Firmware、Settings 和 API 页不得渲染 Fleet Summary 或完整 Device Overview；页面 `h1` 与首个能力内容必须在首屏可见。Overview 在其 `h1` 后保留完整 Device Overview，Fleet 在首屏保留 Fleet Summary。
- 浏览器视觉验证覆盖 desktop Fleet、mobile Fleet、empty Fleet、large Fleet、单设备 Dashboard、USB Connect、USB structured logs 和 WiFi settings。
- Storybook 或等价稳定预览必须覆盖：Pages direct LAN 支持态、非支持浏览器降级态、手动目标成功态、CIDR 扫描命中态，PWA update prompt 的 ready、activating、offline ready、error、mobile 状态，以及 PWA 安装推荐的原生可安装、iOS 指引、已安装/不支持隐藏、静默和移动状态。

## 文档更新

- `DESIGN.md`: Cohere 设计基线。
- `docs/web-management-ui.md`: 管理端信息架构与实现结构。
- `docs/README.md`: 增加 Web management UI plan 入口。
- `docs/specs/README.md`: 增加当前 spec 索引。
- `docs/firmware-catalog.md`: 记录 image `flash_address`、bundled 优先去重和 Web Serial flashing 约束。
- `docs/web-management-ui.md`: 增加 Firmware/Flash 信息架构。

## References

- `vite-plugin-pwa`: https://github.com/vite-pwa/vite-plugin-pwa
- Web app manifest: https://web.dev/learn/pwa/web-app-manifest
- Chrome installable manifest audit: https://developer.chrome.com/docs/lighthouse/pwa/installable-manifest

## Visual Evidence


视觉证据由 Vite 纯前端 mock UI 生成，使用正式路由和 mock fixtures，不连接真实 UPS 设备。以下截图用于 owner review；未标记 `PR: include`，因此不默认进入 PR 正文。

- source_type: mock_ui
  demo_entry_or_title: `/`
  requested_viewport: `1440x1000`
  viewport_strategy: `devtools-emulate`
  capture_scope: `browser-viewport`
  target_program: `mock-only`
  scenario: desktop fleet overview
  evidence_note: 验证多设备卡片网格、严重程度排序、owner-facing 摘要字段，以及总览页不暴露 OUT A/B、charger、API 等技术细节。

![Fleet desktop frontend demo evidence](./assets/fleet-desktop-demo.png)

- source_type: mock_ui
  demo_entry_or_title: `/`
  requested_viewport: `390x844`
  viewport_strategy: `devtools-emulate`
  capture_scope: `browser-viewport`
  target_program: `mock-only`
  scenario: mobile fleet overview
  evidence_note: 验证 Fleet 卡片在移动端单列布局下可读、可扫描，顶部统计和设备摘要不横向溢出，并保留主要设备操作入口。

![Fleet mobile frontend demo evidence](./assets/fleet-mobile-demo.png)

- source_type: mock_ui
  demo_entry_or_title: `/?demo=true`
  requested_viewport: `390x844`
  viewport_strategy: `devtools-emulate`
  capture_scope: `browser-viewport`
  target_program: `mock-only`
  scenario: mobile empty fleet
  evidence_note: 验证空数据场景复用正式 Fleet 路由，并提供进入 Connect 的自然恢复路径。

![Empty fleet mobile evidence](./assets/fleet-empty-mobile.png)

- source_type: mock_ui
  demo_entry_or_title: `/?demo=true`
  requested_viewport: `1440x1000`
  viewport_strategy: `devtools-emulate`
  capture_scope: `browser-viewport`
  target_program: `mock-only`
  scenario: large fleet
  evidence_note: 验证大数量 mock 设备仍使用正式 Fleet 路由、排序和卡片网格，且顶部计数与列表一致。

![Large fleet desktop evidence](./assets/fleet-large-desktop.png)

- source_type: mock_ui
  demo_entry_or_title: `/devices/mains-aegis-e4f5a6/battery?demo=true`
  requested_viewport: `1280x900`
  viewport_strategy: `devtools-emulate`
  capture_scope: `browser-viewport`
  target_program: `mock-only`
  scenario: critical device battery
  evidence_note: 验证单设备 critical 状态、battery fault、BMS readiness 和 issue detail 的视觉层级。

![Critical device frontend demo evidence](./assets/device-critical-demo.png)

- source_type: mock_ui
  demo_entry_or_title: `/devices/mains-aegis-a1b2c3/settings?demo=true`
  requested_viewport: `1680x2600`
  viewport_strategy: `headless-browser`
  capture_scope: `browser-viewport`
  target_program: `mock-only`
  scenario: advanced power settings editor
  evidence_note: 验证 Settings 页展示与设备 capabilities 同构的 Advanced Power 编辑器，显示 `rated_vout_mv` 基线、11 个偏移/阈值/时间窗字段的语义、范围/步进/默认值，以及 Apply/Reset 动作。

![Advanced Power settings evidence](./assets/advanced-power-settings-storybook.png)

- source_type: mock_ui
  demo_entry_or_title: `/devices/mains-aegis-a1b2c3/battery?demo=true`
  requested_viewport: `1800x980`
  viewport_strategy: `headless-browser`
  capture_scope: `browser-viewport`
  target_program: `mock-only`
  scenario: battery cell balance and BMS MOS
  evidence_note: 验证 Battery 页展示四节 cell voltage、delta、BAL 状态、起步阈值、当前均衡 cell 标记和 CHG / DSG / PCHG 三路 BMS MOS 状态，且 mock 数据路径不依赖真实 UPS 设备。

![Battery cell and MOS evidence](./assets/device-battery-cell-mos.png)

- source_type: target_app_window
  demo_entry_or_title: `/connect`
  requested_viewport: `browser-default`
  viewport_strategy: `element-screenshot`
  capture_scope: `element`
  target_program: `mains-aegis-web Vite preview backed by live mains-aegis-devd records`
  scenario: hosted add-device records flow
  evidence_note: 验证 `/connect` 已收口为 `Add device` 页面，顶部说明聚焦“添加新设备 / 绑定新 USB / 添加 LAN endpoint”，同时展示实时 devd device records，不再使用旧 `Connect` 语义。

![Hosted add-device records evidence](./assets/add-device-devd-records-hosted.png)

- source_type: mock_ui
  demo_entry_or_title: `/connect?demo=true&mock_hosted=1&mock_devd_target=mock:devd-bind-target&stored_target_preset=lan-companion-bind-target`
  requested_viewport: `1440x1024`
  viewport_strategy: `devtools-emulate`
  capture_scope: `element`
  target_program: `mock-only`
  scenario: USB bind triggers LAN companion prompt
  evidence_note: 验证用户先把 pending USB 绑定到已有 logical device，绑定成功后同一卡片立即出现 `LAN companion detected` / `Bind LAN companion` 提示，并保留 `Bound USB for ...` 成功反馈；连接方式切换收纳到 `Open` 自带的下拉里，不再平铺额外主按钮。这里的 `mock_devd_target` 仅用于 mock-only 视觉复现，不代表真机 URL 或真实 devd handoff 参数。

![USB bind triggers LAN companion prompt evidence](./assets/connect-lan-companion-after-usb-bind-mock-ui.png)

- source_type: mock_ui
  demo_entry_or_title: `/connect?mock_hosted=1&mock_devd_target=mock:devd-multi&stored_target_preset=lan-companion-confirmed`
  requested_viewport: `1440x1024`
  viewport_strategy: `devtools-emulate`
  capture_scope: `element`
  target_program: `mock-only`
  scenario: confirmed LAN companion dual-channel state
  evidence_note: 验证确认后同一 logical device 同时保留 WiFi 与 devd channel，默认偏好切到 WiFi，remembered state 可见 `Web direct http://<hostname_fqdn>`、`WiFi fallback http://<ip>:<port>` 与 `devd mDNS <hostname_fqdn>`，且不再重复显示 pending companion 提示。这里的 `mock_devd_target` 同样是 mock-only 状态种子，不是 owner-facing 实机表述。

![Confirmed LAN companion remembered evidence](./assets/connect-lan-companion-confirmed-mock-ui.png)

- source_type: storybook_canvas
  story_id_or_title: `UPS Management/Connect/Firmware mismatch warning`
  requested_viewport: `none`
  viewport_strategy: `storybook-viewport`
  capture_scope: `element`
  target_program: `mock-only`
  scenario: USB firmware mismatch connection gate
  evidence_note: 验证 Web Serial/devd 可写连接前的 firmware artifact 不匹配会显示 `Firmware mismatch` 气泡并提供显式 `Ignore warning and connect` 继续入口；该门禁独立于 USB Console raw/ignored 日志保留策略。

![Storybook firmware mismatch warning](./assets/storybook-firmware-mismatch-warning.png)

- source_type: target_app_window
  demo_entry_or_title: `/`
  requested_viewport: `browser-default`
  viewport_strategy: `element-screenshot`
  capture_scope: `element`
  target_program: `mains-aegis-web Vite preview backed by live mains-aegis-devd records`
  scenario: hosted fleet records overview
  evidence_note: 验证 Fleet 首屏直接展示当前 devd records；未保存设备仍以 `devd record` 标记出现，卡片只保留单一 `Open` 入口，不再出现旧的 connect 分流按钮。

![Hosted fleet devd records evidence](./assets/fleet-devd-records-hosted.png)

- source_type: target_app_window
  demo_entry_or_title: `/devices/fixture-mains-aegis`
  requested_viewport: `browser-default`
  viewport_strategy: `element-screenshot`
  capture_scope: `element`
  target_program: `mains-aegis-web Vite preview backed by live mains-aegis-devd records`
  scenario: hosted temporary record hydration
  evidence_note: 验证从 devd record 直接打开未添加设备详情页后，Overview 会完成只读 hydration，并把 `DATA` 状态翻到 `Live data`，页面不再停留在全 `--` 的空壳状态。

![Hosted device overview live-data evidence](./assets/device-overview-live-data-hosted.png)

- source_type: mock_ui
  demo_entry_or_title: `/devices/mains-aegis-usb-demo/settings`
  requested_viewport: `1440x1000`
  viewport_strategy: `devtools-emulate`
  capture_scope: `browser-viewport`
  target_program: `mock-only`
  scenario: USB WiFi settings
  evidence_note: 验证 USB settings 页包含 WiFi SSID/PSK 写入、清除、手动充电偏好、日志级别和 structured log 面板；PSK 提交后清空且不出现在页面文本中。

![USB WiFi settings evidence](./assets/usb-wifi-settings-desktop.png)

- source_type: storybook_canvas
  story_id_or_title: `UPS Management/Settings/WiFi Provisioning Feedback/State Gallery`
  requested_viewport: `none`
  viewport_strategy: `storybook-viewport`
  capture_scope: `element`
  target_program: `mock-only`
  scenario: WiFi provisioning feedback state gallery
  evidence_note: 验证连接硬件、保存 WiFi、清除 WiFi 的失败均以气泡 callout 展示；保存/清除在固件确认前保持按钮 spinning 且禁用并发写入；保存失败保留固件错误码 `wifi_connect_failed`，不再误标为 `serial_transport_error`；成功状态只显示低噪音硬件结果反馈。

![Storybook WiFi feedback state gallery](./assets/wifi-feedback-gallery-canvas.png)

- source_type: mock_ui
  demo_entry_or_title: `/devices/mains-aegis-usb-demo/settings?demo=true`
  requested_viewport: `1440x1000`
  viewport_strategy: `devtools-emulate`
  capture_scope: `browser-viewport`
  target_program: `mock-only`
  scenario: USB Console desktop
  evidence_note: 验证 Settings 页只保留 USB Console，过滤器、搜索、折行开关、全屏入口、计数指标和虚拟滚动日志区域位于同一控制面，且 mock trace 至少覆盖 100 条 CDC records。

![USB Console desktop evidence](./assets/usb-console-settings-desktop.png)

- source_type: mock_ui
  demo_entry_or_title: `/devices/mains-aegis-usb-demo/settings?demo=true`
  requested_viewport: `390x844`
  viewport_strategy: `devtools-emulate`
  capture_scope: `browser-viewport`
  target_program: `mock-only`
  scenario: USB Console mobile
  evidence_note: 验证小屏下 USB Console 控件仍可访问，日志区域使用稳定高度与虚拟滚动，不依赖桌面宽度。

![USB Console mobile evidence](./assets/usb-console-settings-mobile.png)

- source_type: mock_ui
  demo_entry_or_title: `/devices/mains-aegis-usb-demo/api`
  requested_viewport: `1440x1000`
  viewport_strategy: `devtools-emulate`
  capture_scope: `browser-viewport`
  target_program: `mock-only`
  scenario: USB structured logs and API debug
  evidence_note: 验证 API debug 页保留 endpoint 视图，同时显示 USB CDC JSONL 状态、settings snapshot 和 structured log。

![USB structured logs evidence](./assets/usb-logs-api-desktop.png)

- source_type: mock_ui
  demo_entry_or_title: `/devices/mains-aegis-e4f5a6/firmware?demo=true`
  requested_viewport: `1440x1000`
  viewport_strategy: `devtools-emulate`
  capture_scope: `browser-viewport`
  target_program: `mock-only`
  scenario: firmware flash desktop
  evidence_note: 验证 Firmware 页的 catalog 去重提示、Web Serial 缺少 image 时的禁用文案、确认区、进度面板和完成态结果摘要。

![Firmware flash desktop evidence](./assets/firmware-flash-desktop.png)

- source_type: mock_ui
  demo_entry_or_title: `/devices/mains-aegis-e4f5a6/firmware?demo=true`
  requested_viewport: `390x844`
  viewport_strategy: `devtools-emulate`
  capture_scope: `browser-viewport`
  target_program: `mock-only`
  scenario: firmware flash mobile
  evidence_note: 验证 Firmware 页在移动端保持可读、可滚动，确认区和进度摘要不横向溢出。

![Firmware flash mobile evidence](./assets/firmware-flash-mobile.png)

- source_type: mock_ui
  demo_entry_or_title: `/devices/mains-aegis-devd-service/firmware?demo=true`
  requested_viewport: `390x844`
  viewport_strategy: `devtools-emulate`
  capture_scope: `browser-viewport`
  target_program: `mock-only`
  scenario: firmware devd bound mobile
  evidence_note: 验证 devd 路径在 mock 已绑定设备上默认选中代理烧录方式，并展示绑定设备选择、确认区和进度摘要的移动端布局。

![Firmware devd bound mobile evidence](./assets/firmware-devd-bound-mobile.png)

- source_type: mock_ui
  demo_entry_or_title: `/devices/mains-aegis-a1b2c3/firmware?demo=true`
  requested_viewport: `1440x1000`
  viewport_strategy: `chrome-devtools-protocol`
  capture_scope: `browser-viewport`
  target_program: `mock-only`
  scenario: firmware mock flash running lock
  evidence_note: 验证 Web Serial mock 烧录运行中会拦截页面刷新/关闭，禁用抽屉关闭、确认框与烧录按钮，并保持进度和阶段日志可见。

![Firmware mock flash running lock evidence](./assets/firmware-mock-flash-running-locked.png)

- source_type: mock_ui
  demo_entry_or_title: `/devices/mains-aegis-a1b2c3/firmware?demo=true`
  requested_viewport: `1440x1000`
  viewport_strategy: `chrome-devtools-protocol`
  capture_scope: `browser-viewport`
  target_program: `mock-only`
  scenario: firmware mock flash completion unlock
  evidence_note: 验证 Web Serial mock 烧录完成后解除页面刷新/关闭拦截，恢复抽屉关闭能力，并保留成功状态与完整阶段日志。

![Firmware mock flash completion unlock evidence](./assets/firmware-mock-flash-done-unlocked.png)

- source_type: ui_demo
  demo_entry_or_title: `/connect?demo=true&mock_browser_capability=supported`
  requested_viewport: `1440x1080`
  viewport_strategy: `ui-demo-source`
  capture_scope: `element`
  target_program: `mock-only`
  scenario: Pages direct LAN supported
  evidence_note: 验证 GitHub Pages/public-static 构建默认直接展示 browser-direct LAN 入口与 CIDR scan，不再依赖 same-origin devd 发现。

![Pages direct LAN supported evidence](./assets/pages-direct-lan-supported.png)

- source_type: ui_demo
  demo_entry_or_title: `/connect?demo=true&mock_browser_capability=unsupported`
  requested_viewport: `1440x1080`
  viewport_strategy: `ui-demo-source`
  capture_scope: `element`
  target_program: `mock-only`
  scenario: Pages unsupported browser downgrade
  evidence_note: 验证 public-static 构建在非支持浏览器或非 secure context 下显示明确迁移指引，并禁用 Add LAN / Scan LAN 操作。

![Pages direct LAN unsupported evidence](./assets/pages-direct-lan-unsupported.png)

- source_type: ui_demo
  demo_entry_or_title: `/connect?demo=true&mock_browser_capability=supported`
  requested_viewport: `1440x1080`
  viewport_strategy: `ui-demo-source`
  capture_scope: `element`
  target_program: `mock-only`
  scenario: Pages CIDR scan candidate actions
  evidence_note: 验证手动 IPv4 CIDR 扫描命中后，候选卡片以局部元素级证据清晰展示 URL、保存提示和显式 `Add WiFi` 操作，不再被整页布局或 Storybook chrome 干扰。

![Pages direct LAN CIDR action evidence](./assets/pages-direct-lan-cidr-actions.png)

- source_type: storybook_canvas
  story_id_or_title: `UPS Management/Device/Settings advanced power`
  requested_viewport: `1280x720`
  viewport_strategy: `storybook-viewport`
  capture_scope: `browser-viewport`
  target_program: `mock-only`
  scenario: pointer-fine compact settings selectors
  evidence_note: 验证非触摸屏 fine pointer / hover 环境下，Settings 页中间 `Device settings` 的三个 compact 单选器保持桌面密度；实测单选器高度为 `38px`、内部按钮高度为 `32px`，同时右侧 Advanced Power 列不再把中间列拉伸成大号控件。

![Settings pointer-fine compact selectors evidence](./assets/settings-pointer-fine-compact-selectors.png)

- source_type: ui_demo
  demo_entry_or_title: `/?demo=true`
  requested_viewport: `393x852`
  viewport_strategy: `devtools-emulate`
  capture_scope: `browser-viewport`
  target_program: `mock-only`
  scenario: mobile Fleet page context ownership
  evidence_note: 验证 Fleet 页面保留 Fleet Summary 与 KPI，移动导航只显示 Fleet 路由上下文。

![Fleet page context mobile evidence](./assets/fleet-page-context-mobile.png)

- source_type: ui_demo
  demo_entry_or_title: `/devices/mains-aegis-a1b2c3/overview?demo=true`
  requested_viewport: `393x852`
  viewport_strategy: `devtools-emulate`
  capture_scope: `browser-viewport`
  target_program: `mock-only`
  scenario: mobile Device Overview page context ownership
  evidence_note: 验证 Overview 标题后保留完整 Device Overview，移动导航显示设备别名、连接态与当前页。

![Device Overview page context mobile evidence](./assets/device-overview-context-mobile.png)

- source_type: ui_demo
  demo_entry_or_title: `/devices/mains-aegis-a1b2c3/battery?demo=true`
  requested_viewport: `393x852`
  viewport_strategy: `devtools-emulate`
  capture_scope: `browser-viewport`
  target_program: `mock-only`
  scenario: mobile secondary device page context ownership
  evidence_note: 验证 Battery 直接从页面标题进入能力内容，不渲染 Fleet Summary 或完整 Device Overview。

![Battery page context mobile evidence](./assets/device-battery-context-mobile.png)

- source_type: ui_demo
  demo_entry_or_title: `/devices/mains-aegis-a1b2c3/firmware?demo=true`
  requested_viewport: `393x852`
  viewport_strategy: `devtools-emulate`
  capture_scope: `browser-viewport`
  target_program: `mock-only`
  scenario: mobile Firmware page context ownership
  evidence_note: 验证 Firmware 直接从页面标题进入版本能力内容，不渲染 Fleet Summary 或完整 Device Overview。

![Firmware page context mobile evidence](./assets/device-firmware-context-mobile.png)

- source_type: storybook_canvas
  story_id_or_title: `UPS Management/PWA Install/Native install available`
  requested_viewport: `1280x720`
  viewport_strategy: `storybook-viewport`
  capture_scope: `element`
  target_program: `mock-only`
  scenario: native PWA installation recommendation
  evidence_note: 验证 Chromium 原生安装推荐以非阻塞提示条展示，只有明确的 `Install` 操作触发安装动作，关闭入口保持可见。

![PWA native install recommendation](./assets/pwa-install-native.png)

- source_type: storybook_canvas
  story_id_or_title: `UPS Management/PWA Install/iPhone and iPad guide`
  requested_viewport: `1280x720`
  viewport_strategy: `storybook-viewport`
  capture_scope: `element`
  target_program: `mock-only`
  scenario: iOS Add to Home Screen guide
  evidence_note: 验证 iPhone/iPad 路径使用可关闭的 Radix dialog，并固定展示 `Open the browser Share menu, choose Add to Home Screen, then select Add.` 三步英文指引。

![PWA iOS installation guide](./assets/pwa-install-ios-guide.png)

- source_type: storybook_canvas
  story_id_or_title: `UPS Management/Fleet/Install available visual`
  requested_viewport: `1280x720`
  viewport_strategy: `storybook-viewport`
  capture_scope: `browser-viewport`
  target_program: `mock-only`
  scenario: Fleet sidebar install command
  evidence_note: 验证正常 Fleet app-shell 在 Docs 后展示带 Lucide 图标的语义 `Install app` 按钮；Demo story 单独验证该入口隐藏。

![Fleet sidebar install command](./assets/fleet-install-sidebar.png)
