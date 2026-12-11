| `battery.{no_battery,discharge_ready,recovery_pending,issue_detail}` || `network.{dns,is_static,last_error}`：屏幕 `WIFI DETAIL` 呈现，Web Device 页不呈现；错误也可由 `connectionState` 与 `error.message` 表达。 || 告警静音动作：Web 通过设备 HTTP、devd 设备级 HTTP 或 Web Serial 发起，屏幕 Alerts 详情也可静音；Web 请求携带 `instance_id`。 || `host.power_profile`：Web Overview 事实行呈现 `host <profile>`；前面板 snapshot 有字段，但屏幕没有渲染点。 |# UI 数据呈现对账

本文对账同一台 UPS 的两套人机界面：Web App（浏览器）与硬件自带屏幕（前面板，`320x172`）。目标是回答三个问题——某个数据是否存在、在哪个界面哪一处呈现、为什么另一处不呈现。

对账依据是当前代码，不是设计意图：Web 侧为 `web/src/app/App.tsx`、`web/src/app/firmware-page.tsx`、`web/src/api/types.ts`；设备侧契约与渲染为 `firmware/src/net_contract.rs`、`firmware/src/net_types.rs`、`firmware/src/front_panel_scene.rs`、`firmware/src/front_panel.rs`。字段“是否呈现”以实际渲染点检索为准，字段存在但无渲染点即记为“契约有、界面无”。

界面设计本身见 [Web 管理界面规划](web-management-ui.md) 与 [前面板 UI 文档](../firmware/ui/README.md)；本文只负责数据归属与显隐，不重复布局与视觉规则。

## 1. 两套界面的数据边界

两套界面不是同一数据源的两种渲染，而是两个不同的覆盖面。

| 界面 | 数据入口 | 说明 |
| --- | --- | --- |
| Web · 设备 HTTP | `GET /api/v1/identity`、`/network`、`/status`（含 SSE）、`/settings`、`/charge-control`、`/alerts`、`/diag-snapshot` | 设备端状态与配置；逐节温度、REMCAP/FCC 和能量在状态快照内 |
| Web · devd device HTTP | `/api/v1/devices/{device}/identity`、`/network`、`/status`、`/settings`、`/charge-control`、`/alerts`、`/diag-snapshot` 等设备级代理路由；`/api/v1/serial/session` 与 `/events` 管理 USB lease 与 trace | 设备状态与配置由 USB bridge 或设备本体 HTTP 提供；诊断按 package 请求，不是周期状态源 |
| Web · Web Serial | USB CDC JSONL request/response frame（`get_identity`、`get_status`、`get_settings`、`get_charge_control`、`get_alerts`）及推送帧 | 浏览器直接连接 USB CDC，不经 HTTP；不假定具备 devd 设备级诊断路由 |
| 硬件屏幕 | 固件内部 `SelfCheckUiSnapshot`、`DashboardLiveData`、`DashboardDetailSnapshot` | 不经过 HTTP。风扇、板温等仅由屏幕使用；逐节温度和 REMCAP/FCC 与 Web 的状态快照共享 |

由此产生三类事实：仅屏幕可见、仅 Web 可见、两边都不可见。第 5 节汇总。

## 2. 领域与字段清单

来源缩写：`ST`=`/api/v1/status`，`ID`=`/api/v1/identity`，`NW`=`/api/v1/network`，`SET`=`/api/v1/settings`，`CC`=`/api/v1/charge-control`，`AL`=`/api/v1/alerts`，`DIAG`=`/api/v1/diag-snapshot`（显式 package），这些相对路径在设备 HTTP 直连与 devd 设备级 HTTP 代理下分别访问；Web Serial 使用对应 CDC request/response 而非 HTTP；`REG`=Web 本地 `DeviceRegistry` 状态，`SCR`=仅固件内部（屏幕可用、HTTP 不可用）。

每个条目是一级域加来源标注，其下缩进行是该域的二级字段。

```text
运行模式 [ST]
  mode, backup_reason, assist_power_stage, assist_target_vout_mv

输入电力 [ST]
  input.source, mains_present, input_vbus_mv, input_ibus_ma, pre_tps_vin_mv
  vin_vbus_mv, vin_iin_ma, input_gate_state, input_gate_reason, input_power_good

输入压力 [ST]
  pressure_state, pressure_score_pct, pressure_reason
  tps_total_iout_ma, tps_limit_threshold_ma, vin_baseline_mv, vin_drop_mv

输出 [ST]
  output.requested, output.active, output.recoverable, output.gate_reason
  output.out_a.{state,enabled,vbus_mv,iout_ma}
  output.out_b.{state,enabled,vbus_mv,iout_ma}

充电器 [ST]
  charger.state, charger.allow_charge, charger.ichg_ma, charger.ibat_ma
  charger.vbat_present, charger.policy_target_ichg_ma, charger.limit_active
  charger.limit_reason, charger.limit_detail, charger.limit_threshold_ma
  charger.detail_status

充电会话 [ST]
  charge_control.mode, charge_control.manual_active, charge_control.takeover
  charge_control.stop_inhibit, charge_control.last_stop_reason
  charge_control.requested_power_path, charge_control.bound_power_path
  charge_control.start_state, charge_control.output_power_w10
  charge_control.power_telemetry_fresh

充电详情 [CC]
  summary.{mode,manual_active,takeover,stop_inhibit,last_stop_reason,remaining_minutes,loop_override_active}
  readiness.{state,action,planned_path.{requested,bound,binding_reason},block.{code,message},loop_override.{required,active,allowed_guards}}
  telemetry.*, evidence[]

电池与 BMS [ST]
  battery.state, battery.pack_mv, battery.current_ma, battery.soc_pct
  battery.cell_temp_c[4]（元素可为 null）
  battery.remaining_capacity_mah?, battery.full_charge_capacity_mah?（均可为 null）
  battery.energy_mwh, battery.full_capacity_mwh
  battery.cell_mv[4]（元素可为 null）, battery.cell_delta_mv?, battery.balance_enabled?
  battery.balance_cfg_match?, battery.balance_active?, battery.balance_mask?
  battery.balance_cell?, battery.balance_min_start_delta_mv?, battery.no_battery
  battery.discharge_ready, battery.issue_detail, battery.recovery_pending
  battery.last_result, battery.charge_fet_on?, battery.discharge_fet_on?
  battery.precharge_fet_on?（以上 FET 状态可为 null）

热 [ST]
  thermal.tmp_a_state, thermal.tmp_a_c, thermal.tmp_b_state, thermal.tmp_b_c

告警 [AL]
  alerts[].{alert_id,instance_id,severity,sound_state,summary}

身份与固件 [ID]
  device_id, hostname, hostname_fqdn, short_id, role, api_version
  capabilities.{sse,mdns,dns_sd,write_controls}
  hardware_capabilities.{output_profile,rated_vout_mv}
  firmware.{package_version,build_profile,build_id,git_sha,src_hash,git_dirty}
  firmware.features[], firmware.protocol

网络 [NW]
  state, ipv4, gateway, dns, is_static, last_error, rssi_dbm
  network.config_generation [ST，仅校验本次联网，不在 Web 或屏幕展示]

配置 [SET]
  wifi.configured, wifi.ssid, log_level
  manual_charge.{target,speed,timer_h,power_path}
  charge_capabilities.*, advanced_power.*, advanced_power_capabilities.*

主机协同 [ST]
  host.power_profile?（可为 null；Overview 的主机协同摘要展示非空值）

启动可靠性 [ST，Web 契约未解析]
  boot.reset_cause, boot.phase, boot.abnormal_boots, boot.safe_mode
  boot.safe_mode_reason, boot.candidate_state, boot.confirmed, boot.rollback_capable

前面板自身状态 [ST，Web 契约未解析]
  front_panel.init_state, front_panel.display_power_mode, front_panel.ui_variant
  front_panel.frame_no, front_panel.ready, front_panel.needs_redraw
  front_panel.attention_hold

连接与会话 [REG / 本地会话]
  connectionState, streamState, lastUpdated, error, 活动 transport
  serial.connected, serial.protocol, serial.leaseId, serial.logs, serial.trace

深度诊断 [DIAG]
  packages["mcu.runtime"].payload.tps_enable_interlock（TPS_EN 联锁）
  derived.power（policy / charger / bms / usbpd）
  bq40.manufacturing（Safety / PF / Operation raw）, bq40.core
  tps55288.*, bq25792.regs, ina3221.regs, tmp112.*, fusb302.regs, front_panel.io

仅屏幕（HTTP 无对应字段） [SCR]
  board_temp_c
  fan_rpm, fan_pwm_pct, fan_status
  learn_qen, learn_vok, learn_rest
  fc, fd, pf, rca_alarm, xchg, xdsg, charge_ready
  out_a_temp_c, out_b_temp_c
  wifi.mac, 自检模块状态矩阵
  BeeperPrefs.{action_volume,system_volume}；`selected_target` 是当前编辑目标状态
```

## 3. Web App 呈现矩阵

所有页面通过共享 `PageLayout`（`web/src/app/shared/page-layout.tsx`）统一管理内容宽度：`wide` ≤1600px（数据密集页面）、`form` ≤880px（Settings 表单，标题与卡片同一列水平居中）；页面内部间距仍由 `page-flow` 网格提供。

### 3.1 Fleet（`/`）

页面结构为：app bar（`Fleet / Add device / Docs`）→ 结论行（`Fleet clear` / `Every device needs attention` 一类结论词 + 严重级徽标 + 可点击的 critical/warning 计数与总数）→ 工具行（搜索框 + 严重级过滤）→ 响应式设备卡片网格。网格规则以 [web-management-ui.md 网格规则](web-management-ui.md) 为准：手机 1 列、`≥640px` 2 列、`≥1024px` 3 列、`≥1440px` 4 列，卡片最小宽度约 280px，`8px` 圆角与轻边框，状态色只用于 badge、mode pill 与状态点，不整卡染色。

| 数据 | 位置 |
| --- | --- |
| 设备总数、在线数、critical/warning/offline 计数 | 结论行：结论词与事实尾（`<n> devices · <n> online · <n> offline`）；critical/warning 计数是跳转到首个该级设备 Alert 页的按钮 |
| `target.alias`、`identity.hostname`、`target.location` | 卡片顶部（alias 是进入 Overview 的链接，`location · hostname` 等宽字体跟随） |
| `connectionState` | 卡片顶部的状态点 |
| `mode` | 卡片状态行的 mode pill；离线设备显示 `OFFLINE` |
| `deviceSeverity`（含最高告警级别） | 卡片状态行的 severity badge |
| `battery.soc_pct` | 卡片摘要 `SOC` |
| `input.source` + `mains_present` 派生的供电来源 | 卡片摘要 `Source` |
| `output.active` | 卡片摘要 `Load` |
| `battery.{no_battery,state,soc_pct,discharge_ready}` | 卡片摘要 `Battery` |
| `output.gate_reason`、`thermal.*_state`、`battery.issue_detail`、严重级、`error.message` | 卡片摘要 `Attention` |
| 活动 transport | 卡片脚注的渠道词（`WiFi` / `devd` / `USB`） |
| `lastUpdated` | 卡片脚注新鲜度（`updated …`）；离线卡片显示 `last seen …` 以保留 stale 时间 |
| 底部操作 | `Details` 按钮，与 alias 链接目标一致 |
| `hardware_capabilities`、OUT A/B 通道明细、charger、pack voltage | 不在 Fleet 呈现（各自详情页）；API 页 JSON 视图只展示 identity/network/settings/status/error 与 serial connected/protocol，不是任意原始 HTTP payload 或全量 CDC trace。 |

### 3.2 Connect（`/connect`）

页首是 `Add device` 标题加一行事实带（`devd reachable · 2 records · 1 saved · Web Serial ready · LAN via devd`）：devd 可达性、记录数、浏览器已存设备数与能力状态，取代原来页面里的多段说明文字。页面按运行模式只保留适用的区块，区块之间以 `h2` 标题行 + 细线分隔，不再使用嵌套面板框：

| 区块 | 内容与呈现 |
| --- | --- |
| `mains-aegis-devd device records` | 标题行右侧是 devd 状态徽标（`reachable` / `not reachable` / `checking`）与刷新按钮；标题行内是 `n devices · last refresh <…>`。候选设备逐行显示（传输徽标、名称与 endpoint、`Connection` / `Firmware` / `Logs` 三组标签值）；未纳管的 USB 候选显示 `Bind USB`（必要时先选绑定目标），已纳管设备显示 `Open` 与渠道切换。 |
| `Web Serial` | 仅在非 hosted 构建出现；标题行内是 `USB CDC in this browser` 或不可用原因，右侧徽标 `ready` / `unsupported`；下面是 Alias、Location 表单与 `Connect Web Serial`、`Mock USB`。 |
| `LAN device API` | 仅在非 hosted 构建出现；devd 接管发现时只留一行说明（`devd handles LAN discovery; manual entry stays disabled.`），否则显示 Target、Alias、Location 表单与 `Add LAN`；Pages 构建额外提示 Chrome 142+ 与 hostname/FQDN/IP 优先级。 |
| `CIDR scan` | 仅 Pages 构建；标题行内说明 `2-256 hosts`；一个 CIDR 输入加 `Scan LAN`，结果行给出别名、endpoint、Device ID、Status 与 `Add WiFi` / `Open`。 |
| `Saved devices` | 标题行内是 `n devices in this browser`；每行是设备别名与 endpoint、连接渠道徽标、`Open`、多通道时的 `Use WiFi` / `Use USB`、刷新与移除。 |

刻意不呈现：所有者无需在 Connect 页看到的协议细节（JSONL frame 字段、lease 细节）、devd 的持久化/运行态区别说明，以及任何中文或英文的“教程式”段落——这些归文档，不归第一屏。

### 3.3 单设备 Overview（`/devices/:id`）

页面结构为：app bar（`Fleet / Add device / Docs`）→ 面包屑 `Fleet / <alias>`（在详情页，alias 指回 Overview）→ 结论行（一句话结论 + 严重级徽标 + 事实尾）→ 功率路径（Mains input → Charger → Load outputs → Battery，四个节点各自是入口）→ `Needs attention` 列表（仅在有告警或电池保护时出现）→ 读数行（Battery / Alerts / Thermal 三组，组标题是入口，行之间用细线分隔）→ 工具行（Settings、Device、Firmware、API & console）与事实行。没有常驻侧栏，也没有分页 tab。

结论行与读数行都只给带单位的数值/状态与固定词表的结论词，不给自然语言句子；`OUT A/B` 通道明细、TPS 阈值、charger 限流、电芯 delta、gate reason 等硬件细节留在对应详情页。

| 数据 | 位置 |
| --- | --- |
| `mode`、严重级 | 结论行（结论词 + 严重级徽标） |
| `host.power_profile` | 事实行（`host <profile>`） |
| `input.source`、`input.input_vbus_mv`、`input.input_ibus_ma` | 结论行事实尾、功率路径 Mains input 节点（值 + 电压/电流 + `present` / `absent`） |
| `output.active`、`output.out_a/out_b.{vbus_mv,iout_ma}` | 结论行事实尾（`Both outputs live` / `One output live` / `Output off`）、功率路径 Load outputs 节点（状态词 + 合计输出功率） |
| `battery.soc_pct`、`battery.pack_mv`、`battery.current_ma` | 结论行事实尾（`<n>% battery`）、功率路径 Battery 节点（SOC + 电压/电流 + 状态词）、Battery 组 State of charge / Pack / Current 行 |
| `battery.discharge_ready`、`battery.no_battery` | 功率路径 Battery 节点状态词、Battery 组 Backup 行（`Ready` / `Low` / `Not ready` / `No pack`） |
| `battery.issue_detail` | `Needs attention` 行（`batteryIssueGuidance` 文案） |
| 告警计数、严重级、`sound_state`；最高严重级告警标题 | Alerts 组 Active / Critical / Warning / Sound 行；最高严重级告警进入 `Needs attention` 首行，并在结论行事实尾点名 |
| `thermal.{tmp_a_c,tmp_a_state,tmp_b_c,tmp_b_state}` | Thermal 组 TMP A / TMP B / Peak 行 |
| `connectionState`、`streamState`、`lastUpdated` | 结论行事实尾（`Live` / `Polling fallback` 等 + `updated …`） |
| `charge_control.{mode,manual_active,takeover,stop_inhibit}`、`ChargeControlDetail.summary.remaining_minutes` | 事实行会话段 |
| `hardware_capabilities`、`firmware.package_version` | 事实行 |
| `pressure_state`、`pressure_score_pct`、`pressure_reason`、`tps_total_iout_ma`、`tps_limit_threshold_ma` | 不在 Overview（Power 页） |
| `charger.{state,allow_charge,ichg_ma,ibat_ma,limit_*}` | 不在 Overview（Power 页） |
| `battery.cell_delta_mv`、电芯与均衡字段 | 不在 Overview（Battery 页） |
| `output.gate_reason` | 不在 Overview（Thermal / Power 页） |
| `serial` 会话与 trace、`boot.*` | 不呈现，属 API & console 页与第 7 节 |

移动端（≤960px）：结论行折行（结论词降为 20px），功率路径由横排改为竖列并去掉箭头连线（改用细线分隔），读数行仍为单列；`Needs attention` 行的动作标签换行到正文下方；工具行与事实行保留。

### 3.4 Power（`/devices/:id/power`）

页面由**功率流图**主导；其余数据不排成「标签 / 值」行，而是按语义选形态（读数、计量条、刻度、状态链、健康点、短语），并按关系聚类：

1. `Power` h1（带面包屑）。
2. **`Charging` 流图**：三阶段 `Mains input → Charger → Pack`，每阶段是「等宽标签 + 显示体大读数（`clamp(26px,2.4vw,36px)`，等宽数字）+ 副读数 + 状态词」，**连接列承载跨边界的流量**（`1180 mA`、`520 mA`）；输入阶段的压力条画在阶段内部。窄屏（≤900px）阶段堆叠，连接列变成带箭头的行。
3. **`Input` 簇**：域名 + 压力状态徽标；`DC IN pressure` 计量条（填充 = 压力分数；设备未上报压力阈值，故不画阈值刻度），caption 为 `reason <…> · TPS <now> / <limit>`；VIN 以关系句呈现：`baseline <…> → now <…> · drop <…> at <…> in`。
4. **`Charger` 簇**：状态徽标 + `state · detail`；`policy` 与 `actual` 共用一条刻度轴（填充 = 实际电流，竖线 = 策略目标，图例给出两值，差额可直接看出）；门控链 `allow charge → limit → stop cause`；caption 为 `limit threshold <…> · limit reason <…> · IBAT <…>`。
5. **`Control` 簇**：簇头为**两列网格**（左列：`Control` + `AUTO` 徽标，必要时加 `takeover` / `stop held`，内部可换行；右列：`Request manual charge` 按钮，**永不单独占行**）；路由句 `current <…> · requested <…> → bound <…>` 位于正文左栏首行；就绪以**单一状态机节点**呈现：状态徽标 + 当前可用转移（`start available` / `stop available` / `confirm loop needed` / `no action`）；其构成字段（`state` / `next action` / `loop guard`，有会话时加 `remaining`）在**悬停或键盘聚焦时以 tooltip 分解**。说明句**仅在存在阻断/待确认/会话进行中时出现**（有 `readiness.block.message` 时显示具体原因）；配置块默认**折叠**：触发器左侧只显示**当前生效的电流限值**（输入压力 `limited` 时为输入上限，否则为输出上限），右侧为展开箭头；展开后显示**按域分组的配置栅格**（`Voltage` / `Input` / `Output` 三组，每组是「读数 + 角色」行，值在前、角色在后），不是点分隔的标签值句子。该组是**当前生效的充电配置**（AUTO 模式下已在应用），手动 START 会沿用它，不是“下次才生效的草案”。
6. **证据健康行**：作为 `Charging` 区块的**页脚**（`grid-column: 1 / -1`，顶部细线，内边距 8px），只呈现状态型证据（是/否/状态词），每项是「圆点 + 事实 + 值」（`Charger state ok · VBAT present yes · Charge FET yes`）。纯数字证据是原始寄存器码，不在界面呈现；其解码后的读数在手动充电弹窗中出现，避免原始码与带单位读数并置。
7. **`Discharging` 流图**：`DC IN → Outputs` 两级，连接列写 `recoverable <…>`；下方两分支 `OUT A` / `OUT B` 各自带电压/电流/状态。
8. **`Gate` 行**：作为分支区块的**页脚**（`grid-column: 1 / -1`，顶部细线，内边距 10px），gate reason 徽标 + 状态链 `requested → active → recoverable`，与上方两分支对应。

页面无 KV 行、无卡片、无指标瓦片、无段落堆叠；唯一的折叠是 `Control` 簇的配置块（触发器常驻显示当前生效的限值，见步骤 5）。第一屏只回答「能量现在从哪来、到哪去、卡在哪里」。手动充电只在弹窗（浮层配方：`--radius-popover` + 胶囊控件）中发起。

**布局与视口**

- ≥1500px：`Input` / `Charger` / `Control` 三列；900–1499px：`Input` | `Charger` 两列、`Control` 跨两列（内部再分左右两栏：摘要与就绪链 / `preset`）；<900px：单列。
- ≤900px：功率流图由横排改为逐阶段堆叠；每个阶段是一整行（名称、读数、副读数、状态词靠右），连接列变成两端对齐的箭头行，压力条在行末单独占一行。
- 证据健康行在 ≥641px 为等宽网格（`auto-fit, minmax(180px, 1fr)`），≤640px 为可换行的 flex 行；`Gate` 行两端对齐（左侧 `Gate` + 原因徽标，右侧门控链）。
- 验收：390 / 768 / 900 / 1024 / 1280 / 1440 / 1920 实测，每个区块的内容右边界均 ≥ 区块内容宽度的 60%（实测 67–100%），无横向溢出，≤768px 操作控件高度 ≥44px。

| 数据 | 位置 |
| --- | --- |
| `pressure_state`、`pressure_score_pct` | `Charging` 流图输入阶段的状态词 + 阶段内压力条；`Discharging` 流图 `DC IN` 阶段同 |
| `pressure_reason` | `Input` 簇计量条 caption 的 `reason <…>` |
| `input.source`、`mains_present`、`pre_tps_vin_mv`（缺省回退 `vin_vbus_mv`） | 流图输入阶段读数；`Input` 簇头 caption（`DCIN · mains present`）与 VIN 关系句的 `now <…>` |
| `vin_iin_ma` | `Charging` 流图第一条连接列（跨边界流量）+ 输入阶段副读数 + VIN 关系句的 `at <…> in` |
| `tps_total_iout_ma` / `tps_limit_threshold_ma` | `Discharging` 流图 `DC IN` 阶段副读数（`TPS <now> / <limit>`）+ `Input` 簇计量条 caption |
| `vin_baseline_mv`、`vin_drop_mv` | `Input` 簇的 VIN 关系句（`baseline → now · drop`） |
| `charger.ichg_ma` | `Charger` 阶段读数 + `Charger` 簇刻度条的 `actual` |
| `charger.{state,detail_status,allow_charge,policy_target_ichg_ma,limit_active,limit_reason,limit_threshold_ma,ibat_ma}` | `Charger` 阶段状态词与 `limit <…>` 副读数；`Charger` 簇头（`state · detail`）、刻度条（`policy` / `actual`）、门控链（`allow charge` / `limit`）、caption（`limit threshold` / `limit reason` / `IBAT`）；第二条连接列呈现 `IBAT` |
| `charge_control.last_stop_reason` | `Charger` 门控链末节 `stop cause` |
| `ChargeControlDetail.summary.{mode,manual_active,takeover,stop_inhibit,last_stop_reason,remaining_minutes,loop_override_active}` | `Control` 簇头（模式徽标；`takeover` / `stop held` 仅在为真时出现）、按钮文案、状态机节点与 tooltip（`remaining` 仅在存在会话时出现）；`last_stop_reason` 在 `Charger` 门控链的 `stop cause` |
| `readiness.{state,action,block.message,planned_path.requested,planned_path.bound,loop_override.required,loop_override.active}` | `Control` 簇：状态机节点（状态徽标 + 可用转移）与悬停 tooltip 分解（`state` / `next action` / `loop guard`）、阻断说明句、簇头 `requested → bound` 关系（两者相同时只显示一条路径）；`loop guard` 由 `loop_override.required` / `.active` 优先驱动，其次回退到 `state` 与 `planned_path` |
| `telemetry.{input_source,target_voltage_mv,input_limit_summary,output_limit_summary,vindpm_mv,iindpm_ma}` | `Control` 簇头 `current <…>`；配置折叠触发器（当前生效限值：`pressure_state=limited` 时 `input_limit_summary`，否则 `output_limit_summary`）；展开后为按域分组的配置栅格（`Voltage`: target / VINDPM；`Input`: limit / IINDPM；`Output`: limit）；同一批读数也在手动充电弹窗内呈现 |
| `telemetry.power_telemetry_fresh`（缺省回退 `status.charge_control.power_telemetry_fresh`） | `Charger` 簇头的 `fresh` / `stale` 徽标 |
| `evidence[].{label,value}` | 证据健康行（全部状态型条目，不截断：圆点 + 事实 + 值）；纯数字条目为原始寄存器码，不呈现 |
| `output.requested`、`gate_reason` | `Gate` 簇的状态徽标与链首 `requested`；`gate` 同时作为 `Outputs` 阶段副读数 |
| `output.active`、`recoverable` | `Outputs` 阶段状态词（`live` / `off`）、连接列 `recoverable <…>` 与 `Gate` 链 |
| `out_a/out_b.{vbus_mv,iout_ma,state,enabled}` | `Discharging` 流图的两条分支（读数 + 电流 + 状态词）；`enabled` 由状态词体现 |
| `charge_capabilities.*` | 手动充电弹窗内折叠的 "Charge capabilities and rules" |
| 模式（`chargeModeLabel`） | `Control` 簇头：模式徽标（`.charge-control-status` 容器，Storybook 断言依赖） |
| 当前态摘要（`chargeControlSummaryText`） | 本页不重复呈现：其绑定路径、目标电流与就绪信息已由本页其它字段给出；该组合句用于弹窗确认文案与告警文案 |

**本页不呈现的字段及理由**

| 字段 | 理由 |
| --- | --- |
| `input_gate_state`、`input_gate_reason`、`input_power_good`、`input.assist_power_stage`、`input.backup_reason` | 闸门/辅助路径的内部寄存器状态；用户可操作的结论（输入是否在位、输出是否供电）已由流图两端的状态词与 `gate` 给出 |
| `input.input_vbus_mv`、`input.input_ibus_ma` | 连接器侧原始采样；同一输入点已在 Overview 输入卡呈现，本页取 TPS 侧 `pre_tps_vin_mv` / `vin_iin_ma`，不在一页内并列两套采样 |
| `charger.limit_detail` | 限流原始寄存器明细；可读形式 `limit_reason` 已呈现 |
| `telemetry.ibat_actual_ma`、`telemetry.policy_target_ichg_ma` | 与实时寄存器 `charger.ibat_ma` / `charger.policy_target_ichg_ma` 是同一量的两份采样；本页呈现实时寄存器，不重复 |
| `telemetry.output_power_w10` | 充电控制遥测里的输出功率读数，与流图 `OUTPUTS` 阶段由 OUT A/B 实测计算的功率不是同一测量点；本页只保留可解释的那一个，该字段在手动充电弹窗的确认文案与组合摘要句中出现 |
| `readiness.planned_path.binding_reason`、`readiness.block.code` | 机器键（snake_case 代码）；界面只呈现人类可读的 `block.message` 与路径名 |
| `readiness.loop_override.allowed_guards` | 参考清单，非实时状态；在手动充电弹窗的能力区呈现 |
| `evidence[].source`、`evidence[].code` | 机器键（寄存器路径 / 代码）；健康行只呈现 `label` 与 `value` |
| `host.power_profile` | 主机功耗档位；在 Overview 的宿主信息中呈现，不属于功率路径实时数据 |
| `status.charge_control`（摘要级） | 被 `charge_control` 详情取代；仅在详情缺失时作为 freshness 回退源 |
| `status.mode` | 设备运行模式；Fleet 卡与 Overview 结论行已呈现，本页的流图状态词（`headroom` / `charging` / `live` / `off`）已表达其可操作含义 |
| `evidence[]` 中的纯数字条目 | 原始寄存器码；同一量已在 `preset` 行按单位解码呈现 |

### 3.5 Battery（`/devices/:id/battery`）

`battery.{state,soc_pct,pack_mv,current_ma,remaining_capacity_mah?,full_charge_capacity_mah?,energy_mwh?,full_capacity_mwh?,cell_mv[],cell_temp_c[],cell_delta_mv?,balance_enabled?,balance_cfg_match?,balance_active?,balance_mask?,balance_cell?,balance_min_start_delta_mv?,no_battery,discharge_ready,recovery_pending,last_result,issue_detail}` 与 `charge_fet_on?` / `discharge_fet_on?` / `precharge_fet_on?` 均可呈现；这些可选数值与布尔字段可为 `null`，电芯数组元素也可为 `null`，界面按有效值显示而不把缺测当零。逐节温度在 Battery 电芯行内以带温度计图标的 `℃` 列显示，按 `≥45 ℃` 警告、`≥55 ℃` 严重着色；容量与能量以 `remaining / full` 呈现（`mAh` 与 `mWh`）。`cell_temp_c[4]` 由电芯间 NTC 推算：`C1=TS2`、`C2=(TS2+TS3)/2`、`C3=(TS3+TS4)/2`、`C4=TS4`；`TS1` 是板侧温度点，不参与电芯温度。Battery 与 Safety 的 Thermal 面板都呈现电池逐节温度，Safety 里是附加细行。另含 UV precharge 策略区（`UvPrechargePolicy`）。`host.power_profile`、`boot.*`、风扇与板温不在此页；

### 3.6 Safety（`/devices/:id/safety`）

安全、保护与温度同页；`/alerts` 旧链接解析到本页。

- **`Alerts` 面板**：呈现告警 ID 对应的名称、`severity`、`instance_id`、`sound_state` 与 `summary`。静音使用读到告警的当前连接，设备 HTTP 请求为 `POST /api/v1/alerts/{alert_id}/mute`，devd 设备级 HTTP 请求为 `POST /api/v1/devices/{device}/alerts/{alert_id}/mute`，两者 body 均为 `{"instance_id": <当前告警实例>}`；Web Serial 发送 `mute_alert` CDC 请求，payload 同样包含 `alert_id` 和 `instance_id`。静音动作发出前会验证连接/运行时身份仍匹配，切换中的旧目标以 stale operation 拒绝；成功或失败后重读告警快照。2 秒轮询刷新；缺失的快照不表示零告警。
- **`Protection` 面板**：顶部是保护判定（`Clear` / `Blocked` / `Recovering` / `No pack` / `No data`，由充电与放电通路的放行结果、`battery.issue_detail` 与 `recovery_pending` 推出）；其下三行路径，每行是「标签 + 状态链 + 右对齐放行徽标」：`Charge`（`charger.state` → `charge_fet_on` → `allowed` / `blocked`）、`Discharge`（`discharge_fet_on` → `output.gate_reason` → `allowed` / `blocked`）、`Precharge`（`precharge_fet_on` → `idle` / `active`）。电池包存在性（`no_battery`）与 `discharge_ready` 参与判定和放行结果，阻断原因写在判定说明句里。
- **`Thermal` 面板**：TMP A / TMP B 读数与状态（`thermal.tmp_a_c/tmp_a_state/tmp_b_c/tmp_b_state`），整体状态徽章与最高温；逐节温度（`battery.cell_temp_c[]`，`≥45 ℃` 警告、`≥55 ℃` 严重）是**附加信息**，以底部细行呈现。
- **`TPS enable interlock` 面板**：顶部为联锁判定（`Released` / `Inhibited` / `Unavailable`）与来源说明（`mcu_i2c_retry_exhausted` / `external_or_unknown` / `released`）；其下状态链 `THERM_KILL_N → MCU drive → TPS_EN`；断言/释放时刻以设备运行时间呈现（`s` / `min s`）；存在失败通道时追加 `Last TPS failure` 行。释放必须有当前设备的有效 devd USB 租约，且提交前实时读回的 MCU 保持与用户确认的一致。

| 数据 | 位置 |
| --- | --- |
| `alerts[].{alert_id,instance_id,severity,sound_state,summary}` | `Alerts` 面板 |
| `output.gate_reason` | `Protection` 面板 `Discharge` 链的「Output gate」节 |
| `charger.state` | `Protection` 面板 `Charge` 链的「Charger」节 |
| `battery.{charge_fet_on?,discharge_fet_on?,precharge_fet_on?}`（值可为 null） | 三条链的 FET 节，有有效值时呈现 |
| `battery.{no_battery,discharge_ready,recovery_pending,issue_detail}` | 保护判定与链末放行结果 |
| `thermal.{tmp_a_state,tmp_a_c,tmp_b_state,tmp_b_c}` | `Thermal` 面板读数与状态、整体徽章、最高温 |
| `battery.cell_temp_c[]` | `Thermal` 面板底部逐节温度行（附加信息） |
| `packages["mcu.runtime"].payload.tps_enable_interlock.{therm_kill_n_low,mcu_drive_low,tps_en_effective_inhibit,source,asserted_at_ms,last_release_at_ms,failure_channel,failure_stage,failure_code}` | `TPS enable interlock` 面板 |

### 3.7 Device（`/devices/:id/device`）

页面由 **身份 hero** 与三张事实卡组成：

- **身份 hero**：设备别名（大号显示字）、`device_id` 与 `hostname_fqdn` 的等宽行、`api_version` 徽标。
- **`Network` 卡**：`ipv4` 为大号读数，`state` 状态徽标，`gateway` 关系行，`rssi_dbm` 以四格信号条 + 质量词（good / fair / weak）呈现。
- **`Firmware` 卡**：`package_version` 为大号读数，`build_profile` 徽标，`build_id` 与 `git_sha` 为等宽说明行。
- **`Hardware` 卡**：`rated_vout_mv` 为大号读数，`output_profile`（推断时标注 inferred）与来源（硬件身份 / 固件回退 / 设置回退）为说明行。

未呈现：`hostname`（由 `hostname_fqdn` 承载）、`short_id`、`role`、`network.dns`、`network.is_static`、`network.last_error`、`capabilities.*`、`firmware.src_hash`、`firmware.git_dirty`、`firmware.features`、`firmware.defmt`、`rated_vout_mv` 的毫伏原值（只呈现格式化电压）。

### 3.8 Settings（`/devices/:id/settings`）

页面使用 `PageLayout` 的 `form` 宽度（≤880px）并水平居中（面包屑、标题与卡片同一列），由两张卡片组成：

- **`WiFi provisioning`**：设置快照中的 `wifi.ssid`（回填当前 SSID，可编辑）与 PSK 写入/清除的双列表单，附写入说明与校验提示。
- **`Advanced Power`**：`advanced_power.*` 5 个字段的双列栅格编辑与重置，`advanced_power_capabilities.*` 作为默认/范围/步进提示，`19V profile` 说明当前额定输出。

充电控制位于 Power 页；USB 调试台位于 API 页；`log_level` 无界面控件（`setSerialLogLevel` 存在于 registry，无调用点）。

### 3.9 Firmware（`/devices/:id/firmware`）

固件页呈现设备固件摘要、catalog 来源与 artifact、可用烧录 transport、校验/确认、进度和结果；Web Serial 与 devd 依据各自适用条件烧录，详见 [web-management-ui.md 固件烧录](web-management-ui.md)。

### 3.10 API & Console（`/devices/:id/api`）

API & Console 提供 endpoint 验证、响应/SSE、USB CDC 状态、host power dry-run、错误 envelope、structured log 与 USB Console。完整字段与操作约束见 [web-management-ui.md 接口调试](web-management-ui.md)。

## 4. 硬件屏幕呈现矩阵

页面定义见 [dashboard-design.md](../firmware/ui/dashboard-design.md) 与 [dashboard-detail-design.md](../firmware/ui/dashboard-detail-design.md)。

| 屏幕页面 | 呈现数据 |
| --- | --- |
| 顶栏 | `mode`（`BYPASS/STANDBY/ASSIST/BACKUP/BLOCKED`）；`touch_irq` 时显示 `IRQ ON` |
| 主 KPI 面板 | 市电存在时 `PIN W` + `POUT W`；市电缺失时 `POUT W` + `IOUT A`（由 `input_vbus/ibus`、`out_*_vbus/iout` 推算） |
| 次级信息面板 | `BYPASS ACTIVE` / `STANDBY CHARGE` + `TPS OUT`、`BAT CHG`；`ASSIST` 显示 TPS 输出；`BACKUP` 显示 `OUTPUT/VOUT/TEMP/SOC` |
| `BATTERY` 卡 | `battery.soc_pct`、`therm_a_c/therm_b_c` 最大值、状态词（`FAULT/RECOV/NOBAT/ALARM/LIMIT/DSG/CHG/READY`） |
| `CHARGE` 卡 | 充电电流（`bq25792_ibat_ma` 优先，回退 `ichg_ma`）、`Tmax`、token（`CHG/WAIT/FULL/WARM/TEMP/LOAD/LOCK/NOAC`）、使能位 |
| `DISCHG` 卡 | `battery.current_ma` 取绝对值作为放电电流、温度、电源侧 accent |
| `ALERTS` 列表/详情 | 运行态 `alerts[].{alert_id,instance_id,severity,sound_state,summary}`；`MuteAlert` / 静音动作回传固件；页头指示点 |
| `CELL DETAIL`（`Battery` 卡） | `pack_mv`、`soc_pct`、`balance_enabled/active/mask/cell/min_start_delta_mv` 派生的 `BAL STATE`、`cell_mv[4]`、`cell_temp_c[4]` |
| `BMS DETAIL`（`CELL DETAIL` 下钻） | `remcap_mah`、`fcc_mah`、`learn_qen/vok/rest` 徽标、`balance_cfg_match` 徽标、`charge_ready`、`xchg`、`charge_fet_on`、`discharge_ready`、`xdsg`、`discharge_fet_on`、`fc`、`pf`、`fd`、`rca_alarm`、`reason_label` |
| `BATTERY FLOW`（`DISCHG` 卡） | `pack_mv`、`current_ma`、`battery_energy_mwh`、`battery_full_capacity_mwh`、`soc_pct`、`CHG/DSG/PCHG` gate、`battery.state` |
| `OUTPUT DETAIL`（主 KPI） | 输出母线电压、`POUT`、`OUT-A/OUT-B` 电流、`out_*_temp_c`（缺省回退对应 TMP）、`STATE`（`RUN/OFF/HOLD/RECOVER`）、`FAULT` 行 |
| `CHARGER DETAIL`（`CHARGE` 卡） | `IN W`、`CHARGE W`、会话 `ACTIVE`、`STATE`、`IBAT`、`INPUT PRESENT/ABSENT`、`VPACK`、BMS `READY/WARN/FAULT`、充电状态 token |
| `MANUAL`（`CHARGER DETAIL` 下钻） | `manual_charge.{target,speed,timer_h,power_path}`、`mode`（`AUTO/AUTO CHG/MANUAL/TAKEOVER/STOPPED`）、`remaining_minutes` 派生的 footer notice、`START/STOP` |
| `THERMAL DETAIL`（次级面板） | `HOTSPOT`（`tmp_a/tmp_b` 最大值）、`FAN`（`fan_rpm`/`fan_pwm_pct`/`fan_status`）、`TMP-A`、`TMP-B`、`BOARD`（`board_temp_c`）、`BAT`（`battery_temp_c`）、`FAN CTRL`、`RPM` |
| `WIFI DETAIL`（顶栏图标） | `network.{ipv4,gateway,dns,is_static}`、`state`、`rssi_dbm`、`last_error`、`wifi.mac` |
| `MENU` / `AUDIO` | `BeeperPrefs.{action_volume,system_volume}`（音量等级 0..6，`0`=OFF）；可分别调整按键音与系统提示音 |
| `SELF CHECK` | 自检模块矩阵：`gc9307`、`tca6408a`、`fusb302`、`ina3221`、`bq25792`、`bq40z50`、`tps_a`、`tps_b`、`tmp_a`、`tmp_b` 的通讯与端口状态、`requested/active outputs` 一致性 |
| `RECOVERY SAFE MODE` | `boot.reset_cause`、`boot.abnormal_boots`、`BOOT LOOP BLOCKED` |

屏幕未呈现但模型已具备：`assist_power_stage`、`assist_target_vout_mv`、`backup_reason`、`input_pressure_*`、`vin_baseline_mv`、`vin_drop_mv`、`input_gate_*`、`charger.limit_active/limit_reason/limit_detail/limit_threshold_ma`、`device_id`、`hostname`、`wifi.ssid`、`network.config_generation`。

## 5. 跨界面差异

### 5.1 仅屏幕可见（HTTP 无字段或未序列化）

- `board_temp_c`：热分区只有 `tmp_a/tmp_b` 上线。
- `fan_rpm`、`fan_pwm_pct`、`fan_status`：完全未上线。
- `learn_qen/vok/rest`、`fc`、`fd`、`pf`、`xchg`、`xdsg`、`charge_ready`：只在诊断 package 的原始位域里，无直接布尔字段。
- `out_a_temp_c`、`out_b_temp_c`。
- `wifi.mac`：`WifiSnapshot` 有值，`net_contract.rs` 的网络序列化不含 `mac`。
- `BeeperPrefs.{action_volume,system_volume}`：前面板 `MENU / AUDIO` 可分别调整按键音与系统提示音；Web 没有这些音量级别的字段或控件。Web 只显示告警的 `sound_state`，并提供告警静音动作；`selected_target` 仅表示前面板当前编辑目标。
- 自检模块状态矩阵与 `requested/active outputs` 一致性判定。

### 5.2 仅 Web 可见

- 身份与固件元数据：`short_id`、`hostname_fqdn`、`api_version`、`capabilities.*`、`firmware.git_sha/build_id/src_hash/features`。
- `network.{dns,is_static,last_error}`：屏幕 `WIFI DETAIL` 呈现，Web Device 页不呈现；网络连接失败还可通过 `connectionState` 与 `error.message` 表达。
- `host.power_profile`：Web Overview 事实行呈现 `host <profile>`；前面板 snapshot 有字段，但硬件屏幕无渲染点。
- 配置写入面：WiFi SSID/PSK、`advanced_power.*`、`manual_charge` 持久化。
- 充电控制动作：preview 与环路确认仅 Web；`START/STOP` 可由 Web Power 页弹窗与屏幕 `MANUAL` 页面发起。
- 告警静音动作：Web 通过设备 HTTP、devd 设备级 HTTP 或 Web Serial 发起，屏幕 Alerts 详情也可静音；Web 请求携带 `instance_id`。
- TPS_EN 联锁释放、UV precharge 请求。
- 固件烧录与 artifact catalog。
- 结构化日志与 CDC trace。

### 5.3 两边都未呈现

- `boot.*`（除安全模式页的两个字段）：Web 无解析。
- `front_panel.*`：Web 无解析（`attention_hold` 等）。
- 运行时长/uptime：固件未提供。
- 历史趋势：无采样链路。
- 到空续航估算：无字段。
- `log_level`：有读写 API，两端都无界面控件。

## 6. 不呈现的原因分类

评审“为什么不显示”时按以下类别判断，避免把有意隐藏当成遗漏。

| 类别 | 含义 | 例子 |
| --- | --- | --- |
| 冗余 | 与已展示字段同义或可推导 | `out_*.enabled`（Web 只在 Power 页给，Overview 用 `active`）、`vin_vbus_mv`（与 `input_vbus_mv` 重合，仅作回退）、`output_power_w10`（可由电压电流推算） |
| 内部枚举 | 面向固件状态机的词形 | `input_gate_state/reason`、`charger.limit_detail`、`output.gate_reason` 全文、`boot.candidate_state` |
| 需交叉解读 | 单看会误判，必须配合其他字段 | `charge_fet_on/discharge_fet_on/precharge_fet_on`、`xchg/xdsg`、`balance_mask` 原始位 |
| 诊断原料 | 寄存器与原始位域 | `diag-snapshot` 全部 package、`bq40.manufacturing` raw status |
| 体量不可控 | 长度随运行时间增长 | `serial.logs`、`serial.trace` |
| 一次性/事件性 | 非当前态，不进总览 | `battery.last_result` 在 Battery 的 Readiness 块显示；`battery.recovery_pending` 是同一块内的状态标签 |
| 空间约束 | 屏幕或移动端像素不足 | `cell_mv[4]` 与逐节温度在 Web Overview 不出现；移动端只留 6 项 |
| 契约缺失 | 固件未暴露字段 | 风扇、板温、MAC |
| Web 不呈现 | 契约字段在 Web Device 页无渲染点 | `Web Device 页不呈现 `network.{dns,is_static,last_error}`，屏幕 `WIFI DETAIL` 呈现 |
| 敏感 | 不回显 | WiFi PSK（提交后清空，trace 脱敏） |

## 7. 待补齐项

- `assist_target_vout_mv`、`boot.*`、`front_panel.*` 不在 Web 的状态呈现模型内。
- 若要让屏幕呈现 `host.power_profile`，应先补齐 `SAVER/BAL/PERF` 与 `POL --` 标签的绘制。
- 若要在 Web 展示风扇与板温，需要先扩展 `status` 契约（当前仅屏幕可见）。
- REMCAP/FCC 与逐节温度都来自状态快照；不进 Overview 是信息层级取舍，不需要额外请求 `bq40.core`。逐节温度还在 Safety 中作为附加信息呈现。
- `log_level` 需要在 Settings 页提供控件，或明确保留为仅 API 能力。

## 8. 维护规则

- 新增或调整一个字段的可见性时，同时更新第 3 节（Web）与第 4 节（屏幕），两者缺一即视为对账不完整。
- 新增 HTTP 字段先判定它是否也应该出现在屏幕上，反之亦然；只在一端出现的字段必须落入第 5 节的对应小节。
- 决定“不显示”时按第 6 节给出类别，不写“暂时不用”这类无法复核的理由。
- 字段名以代码为准，不使用界面缩写替代；界面词形差异（如 `assist` 对应屏幕 `ASSIST`）在第 4 节说明。
