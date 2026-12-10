# USB CDC / Web Serial Protocol

## Scope

This protocol is the USB fallback/control path for Mains Aegis. It runs over ESP32-S3 USB Serial/JTAG CDC and is consumed directly by Chromium Web Serial or by `mains-aegis-devd` when devd owns the USB transport.

The device LAN API is the canonical management contract for current HTTP-capable devices. USB CDC accepts the same bounded settings surface for local cable workflows:

- WiFi SSID/PSK overwrite or clear.
- Manual charge preferences.
- Owner-facing `charge-control` detail read / preview / action.
- Device log level.
- Identity and status reads.
- Bounded front-panel BMS activation and read-only activation status.

High-risk operations such as output enable/disable and fault clear are not part of this protocol. Manual charge `START/STOP` is allowed only through the bounded `charge-control` contract. BMS activation is allowed only through the existing front-panel activation state machine; it does not provide arbitrary charger register writes, forced outputs, or protection overrides.

## Mains Aegis Device Daemon

`mains-aegis` CLI-managed devd is the preferred local device owner. The CLI auto-starts or reuses the singleton IPC daemon for normal local operations. devd manages device scan/list/bind/connect/disconnect/unbind, firmware artifact selection, flash/reset/monitor operations, host power coordination, and USB CDC safe-control. `mains-aegis daemon serve` is a developer/debug foreground IPC daemon; HTTP/Web access is exposed only through explicit `mains-aegis daemon http`.

Development mode uses the Web dev server as the API reverse proxy: the browser talks to the Vite origin, and Vite proxies `/api` to the explicit `mains-aegis daemon http --allow-dev-cors` endpoint, default `http://127.0.0.1:30080`. Hosted mode serves embedded Web assets directly from `mains-aegis daemon http`; if `web/dist` is missing, host-tools builds fail fast and require `bun run build` in `web/`.

devd persists user configuration state in `devices.json` under `directories::ProjectDirs::config_dir()`: device bindings, aliases, recently observed port paths, loaded artifact manifests, and selected artifact ids. Runtime ownership state is deliberately not persisted: connection status, Web leases, monitor handles, logs, and trace buffers reset on daemon restart so devd never reports stale USB connection state.

Device management endpoints:

- `GET /api/v1/devices`
- `POST /api/v1/devices/scan`
- `POST /api/v1/devices/{id}/bind`
- `POST /api/v1/devices/{id}/connect`
- `POST /api/v1/devices/{id}/disconnect`
- `DELETE /api/v1/devices/{id}/binding`
- `GET /api/v1/devices/{id}/identity`
- `GET|POST /api/v1/devices/{id}/artifact`
- `POST /api/v1/devices/{id}/flash`
- `POST /api/v1/devices/{id}/reset`
- `POST /api/v1/devices/{id}/monitor/start`
- `POST /api/v1/devices/{id}/monitor/stop`
- `GET /api/v1/devices/{id}/connection`
- `GET /api/v1/devices/{id}/settings`
- `GET /api/v1/devices/{id}/charge-control`
- `POST /api/v1/devices/{id}/charge-control/preview`
- `POST /api/v1/devices/{id}/control/manual-charge`
- `GET /api/v1/devices/{id}/trace`
- `GET /api/v1/devices/{id}/events`

devd local management endpoints:

- `GET /health`
- `GET /api/v1/ping`
- `GET /api/v1/identity`
- `GET /api/v1/network`
- `GET /api/v1/status`
- `GET /api/v1/settings`
- `GET /api/v1/charge-control`
- `POST /api/v1/charge-control/preview`
- `POST /api/v1/control/manual-charge`
- `GET /api/v1/serial/session?logs_limit=<n>&trace_limit=<n>` (Web compatibility snapshot)
- `POST /api/v1/wifi-config`
- `DELETE /api/v1/wifi-config`
- `POST /api/v1/settings/log-level`
- `POST /api/v1/settings/manual-charge`
- `POST /api/v1/settings/advanced-power`
- `POST /api/v1/settings/advanced-power/reset`
- `GET /api/v1/host/power`
- `POST /api/v1/host/power/profile`
- `POST /api/v1/host/power/suspend`
- `POST /api/v1/host/power/shutdown`
- `GET /api/v1/host/power/events`

The owner-facing query model is `connection / identity / status / settings / trace`. `/api/v1/serial/session` remains only as a Web compatibility snapshot for USB Console hydration and returns bounded `logs`, `trace`, `protocol`, and `settings`. devd keeps bounded in-memory ring buffers and returns a bounded tail by default (`logs_limit=200`, `trace_limit=600`; capped at `500` and `2000`). TX trace payloads redact WiFi PSK before storage or HTTP exposure.

Settings writes are device-scoped. Web/App/CLI callers pass firmware `identity.device_id` as `device_id` in POST bodies, or as the `DELETE /api/v1/wifi-config?device_id=...` query parameter. If `device_id` is omitted, devd only accepts the request when exactly one native USB CDC device is connected with identity available.

Host power control is host-scoped, not device-scoped. It exists for UPS-on-battery coordination when the computer should reduce load while continuing to run. `low_power_running` means a platform power profile such as a Linux PVE cpufreq governor (`powersave` / `schedutil` / `performance`) or macOS Low Power Mode; it is not suspend/sleep. All host power state-changing requests default to `dry_run=true`. Real profile switching, suspend, and shutdown are denied unless devd was started with `--allow-host-power-actions` or `MAINS_AEGIS_DEVD_ALLOW_HOST_POWER_ACTIONS=true`; real shutdown also requires `confirm:"shutdown"`. devd executes the Web App or UPS instruction as requested and does not add shutdown policy decisions; callers must pass `force:true` explicitly when the UPS power-loss window requires forced system compliance. On Linux, forced shutdown is only supported for `delay_sec:0`; nonzero forced delays return `host_power_shutdown_unsupported` because systemd cannot reliably express both at once. On macOS, `force:true` also returns `host_power_shutdown_unsupported` because the pmset/shutdown backend has no forced-compliance command.

Profile request example:

```json
{"profile":"power_saver","dry_run":true}
```

Shutdown request example:

```json
{"delay_sec":60,"dry_run":true,"force":false}
```

Dry-run responses include `backend`, `action`, target profile or delay, `force`, `scheduled_after_sec` for shutdown, and the command that would be executed. Real shutdown returns `dispatch:"command_accepted"` only after the platform command exits successfully; devd does not perform an internal shutdown countdown or make an extra policy decision. `GET /api/v1/host/power/events` streams `host_power` SSE events so local listeners can react to UPS load-shed and graceful-shutdown decisions.

## Framing

- Encoding: UTF-8 JSON.
- Framing: one JSON object per line, terminated by LF (`\n`).
- Protocol name: `mains-aegis.cdc.v1`.
- Every Web write command carries `request_id`.
- Firmware returns `response` or `error` with the same `request_id`.
- `get_diag_snapshot` 使用同一 `request_id` 的 `diag_snapshot` `begin/package/end` 帧；采集或编码失败使用现有 `error` 帧。devd 聚合后仍向 CLI/API 返回单个 schema v2 JSON。
- During bring-up, legacy `defmt` or plain serial bytes may still appear on the same CDC stream. Browser clients ignore non-JSONL and malformed non-protocol lines; protocol responses must still be valid JSONL frames.

## Frame Types

### `hello`

Web:

```json
{"type":"hello","request_id":"web-1"}
```

Firmware:

```json
{"type":"hello","request_id":"web-1","protocol":"mains-aegis.cdc.v1","framing":"jsonl","capabilities":{"status":true,"structured_logs":true,"settings":true,"wifi_config":true,"psk_echo":false},"identity":{}}
```

`identity` uses the same shape as `/api/v1/identity`; USB identity reports `capabilities.write_controls=true`.

### `request`

Supported `op` values:

- `get_identity`
- `get_status`
- `get_settings`
- `get_charge_control`
- `get_diag_snapshot`
- `preview_charge_control`
- `control_manual_charge`
- `set_log_level`
- `set_manual_charge_prefs`
- `set_advanced_power`
- `reset_advanced_power`

Examples:

```json
{"type":"request","request_id":"web-2","op":"get_status"}
{"type":"request","request_id":"web-2b","op":"get_settings"}
{"type":"request","request_id":"web-2c","op":"get_charge_control"}
{"type":"request","request_id":"web-diag","op":"get_diag_snapshot","packages":["tps55288.out_a","ina3221.regs","tmp112.out_a","mcu.runtime"]}
{"type":"request","request_id":"web-3","op":"set_log_level","level":"debug"}
{"type":"request","request_id":"web-4","op":"set_manual_charge_prefs","target":"full_100","speed":"ma_500","timer_h":2,"power_path":"auto"}
{"type":"request","request_id":"web-4a","op":"preview_charge_control","target":"full_100","current_ma":500,"timer_minutes":120,"power_path":"auto"}
{"type":"request","request_id":"web-4b","op":"control_manual_charge","action":"start_reviewed","target":"full_100","speed":"ma_500","timer_h":2,"power_path":"auto","expected_bound_path":"dcin","confirm_loop":false}
{"type":"request","request_id":"web-4c","op":"control_manual_charge","action":"stop"}
{"type":"request","request_id":"web-4d","op":"set_advanced_power","standby_drop_mv":1200,"assist_low_drop_mv":600,"assist_enter_delta_ma":0,"assist_exit_delta_ma":0,"assist_required_samples":2,"assist_ramp_step_mv":100,"assist_ramp_interval_ms":200,"rated_enter_delta_ma":0,"rated_exit_delta_ma":0,"vin_drop_threshold_pct":4,"required_samples":2}
{"type":"request","request_id":"web-4e","op":"reset_advanced_power"}
```

`get_diag_snapshot` 的成功序列如下；`expected_packages` 与 `emitted_packages` 按传输 package 帧计数，`core` 可在一个 package 帧中展开 `mcu.runtime + derived.power`：

```json
{"type":"diag_snapshot","phase":"begin","request_id":"web-diag","schema_version":2,"expected_packages":1}
{"type":"diag_snapshot","phase":"package","request_id":"web-diag","package_id":"tps55288.out_a","result":{"schema_version":2,"packages":{},"errors":{}}}
{"type":"diag_snapshot","phase":"end","request_id":"web-diag","emitted_packages":1,"ok":true}
```

接收端必须拒绝 package-before-begin、重复 package、数量不符、缺失 end 与 schema 不匹配。设备 LAN `/api/v1/diag-snapshot` 使用等价 package 集合，通过 HTTP/1.1 chunked transfer 逐包组成一个合法 JSON。

### `wifi_config`

Set:

```json
{"type":"wifi_config","request_id":"web-5","op":"set","ssid":"LabNet","psk":"example-password"}
```

Clear:

```json
{"type":"wifi_config","request_id":"web-6","op":"clear"}
```

The firmware stores the PSK but never echoes it in `response`, `error`, or `log` frames.

### `response`

```json
{"type":"response","request_id":"web-5","ok":true,"result":{"wifi_configured":true,"psk_present":true,"psk_echoed":false,"ssid":"LabNet","config_generation":8}}
```

带联网运行时的固件在配置保存后回执 `config_generation`。读取同一设备状态时，只有相同代次的 `network.state=connected` 和非空 `network.ipv4` 能确认本次配置已联网。回执缺少代次时只报告保存，不报告连接成功。清除回执也可带代次，对应状态为 `disabled`。

### `status`

```json
{"type":"status","status":{}}
```

`status` uses the same shape as `/api/v1/status`.

### `log`

```json
{"type":"log","level":"info","target":"wifi_config","message":"WiFi credentials updated in EEPROM"}
```

`log` frames are structured Web-facing events. A successful `hello` emits a `usb_cdc` connection log. `get_status` emits an initial status log set for `status`, `output`, `charger`, `battery`, and `network`; later status requests emit periodic summaries and state-change logs for those targets.

The Web App records per-transport CDC trace entries for developer inspection: transmitted request frames, received protocol frames, structured logs, and raw / ignored non-protocol CDC lines. devd-backed USB transport exposes a bounded tail to the browser while keeping the local ring buffer bounded in memory. WiFi PSK values are redacted from transmitted trace payloads. Raw firmware monitor output is decoded only when `mains-aegis-devd` has a selected artifact whose identity matches the connected device; otherwise it remains `unverified`.

### `error`

```json
{"type":"error","request_id":"web-5","error":{"code":"invalid_wifi_psk","message":"WiFi PSK must be 8..63 non-control bytes","retryable":false,"details":null}}
```

The `error` envelope matches the HTTP API error shape.

## WiFi Config Storage

The firmware stores WiFi credentials in EEPROM plaintext by current project decision.

- Offset: `0x0160`.
- Size: 128 bytes, written as four 32-byte EEPROM blocks.
- Layout: magic `MAWF`, version, enabled flag, SSID length, PSK length, SSID bytes, PSK bytes, CRC8.
- Empty or clear record decodes as no configured WiFi credentials.
- When `net_http` is enabled, the firmware loads this EEPROM record before starting WiFi and updates the running WiFi task after a successful USB write. Clearing the record wipes the EEPROM slot, disconnects WiFi immediately, and leaves WiFi disabled until new credentials are written over USB.

The UI must clear the PSK field after submit and must not display stored PSK values.

## Bounded BMS activation

The `hello.capabilities.bms_activation` flag advertises these USB-only operations:

```json
{"type":"request","request_id":"wake-1","op":"activate_bms"}
{"type":"request","request_id":"wake-status-1","op":"get_bms_activation"}
```

`activate_bms` invokes the same firmware entry as the self-check screen's Activate button. It returns immediately with `accepted`, `result`, `reason`, `recovery_action`, `activation_state`, `activation_phase`, `activation_last_reason`, charger telemetry/gates and `bms_state`. A running recovery is rejected as `recovery_already_pending`; an online BMS that does not need activation is rejected as `activation_not_needed`. Input, temperature, current, timeout and protection gates remain authoritative. A manually requested offline Activation phase, or a manually requested online discharge-authorization phase with a fresh healthy BQ40 pack/protection/FET snapshot, may wake with `VBAT_PRESENT_STAT=0` before its absolute deadline. The online path refreshes temperature and SBS charge-request evidence at the decision boundary; missing or unsafe evidence blocks the wake. An isolated BMS PACK terminal can read low despite installed cells. Ordinary charging and automatic boot diagnostics retain their battery-path checks. The bounded target is `VREG<=16.8V / ICHG<=200mA / IINDPM=500mA`; the charger still applies its native trickle/precharge stages, so this is not a promise of measured 200mA. `activation_low_vbat_wake` identifies this permitted exception without falsifying the raw battery-presence telemetry. Activation does not imply discharge authorization or output restoration.

`get_bms_activation` is read-only and never starts or restarts activation. `result` is `idle`, `pending`, `success`, `failed` or `rejected`; only `success` has `ok=true`. `accepted=true,result=pending` means the attempt started, not that charging or the BMS recovered. State describes the live firmware recovery state machine until another recovery or a front-panel state clear replaces it; it is not a durable transaction history. A different recovery kind returns `different_recovery_active`.

The host command `mains-aegis device <id> recovery bms-activation` starts one attempt; append `--status` to observe it. devd IPC uses `device.recovery.bms_activation` with `status=false|true`. The optional devd HTTP bridge offers `POST|GET /api/v1/devices/{id}/recovery/bms-activation`. These routes require the selected native USB transport and never redirect to a companion LAN address. LAN-only devices are rejected with `usb_activation_required`; mock devices return `mock_device`. If a start response is lost, query status before deciding whether to start another attempt; devd does not replay an uncertain activation write.

激活状态查询必须保留终态的恢复种类归属：即使活动请求上下文已复位，放电授权恢复的终态也必须返回 `different_recovery_active`，不得冒充 Activation 的成功或失败。面板清除共享终态后仍按现有 Idle 语义报告。

### 终止与电流诊断

BQ40 诊断保留旧 `current_at_eoc_ma` 字段，并增加 `charge_term_taper_ma`、`charge_term_voltage_mv`、`chg_current_threshold_ma`、`quit_current_ma`、`fet_options`、`sbs_gauging_configuration`、`it_gauging_configuration` 和 `average_current_ma`。`average_current_captured_at_ms` 和 `afe_balance_captured_at_ms` 分别是平均电流与均衡读取的设备单调时间；fresh `Current()` 使用 `bq40.core` 包的 `captured_at_ms`，不能把缓存电流、AverageCurrent 或均衡 mask 当作同步 ADC 结果。配置读取失败保留空值与 `read_errors`，不得填充默认值冒充读回。充电器诊断使用实际 ITERM 和 ctrl0 的 EN_TERM；启动爬坡禁终止，稳定普通阶段才应为 80mA/启用。

策略 `termination_incomplete` 表示硬件终止未获得本轮有效 BQ40 满充资格，需明确 START 且通过安全门控才能重试。终止阻塞原因分别为 `bq40_taper_unavailable`、`bq40_taper_invalid`、`bq40_taper_mismatch`、`termination_target_incompatible`。实际 ITERM/EN_TERM 读回与目标冲突报告 `charger_termination_register_conflict`，读回失败为 `charger_termination_readback_failed`；两者均禁充。

原生串口维护日志可由 CLI `device <id> monitor start --maintenance-profile bq40-charge-termination` 显式开启，仅接受所选 catalog 镜像对应的唯一 apply feature。未获得产品固件身份的 defmt 日志继续标记为未验证，不能据此冒充产品身份验证；应用后必须恢复正式候选固件并重读身份。

显式 START/STOP 可经 `mains-aegis device <id> charge start|stop` 调用既有 `control.manual_charge` IPC。命令绑定设备、默认不确认回路风险，沿用既有安全校验；调整目标和速度仍经独立 settings 命令。该入口不绕过保护或自动重试异常终止。

连续充电观测使用 `bq40.charge`，仅新读 ChargingStatus、GaugingStatus、SafetyAlert/Status、PFStatus、AFE 均衡与 AverageCurrent；包内未读取的配置字段保持空值。温度字段 `cell_temperature_max_c_x10`、`cell_temperature_captured_at_ms`、`temperature_configuration_verified` 明确为安全缓存及其时间，不伪装成同步采样。完整 DF 与历史配置另用 `bq40.manufacturing` 读取，避免每两秒的观测被慢速配置读取占满。诊断导致温度缓存过期时，充电决策重新读取温度配置和 DAStatus2；读取失败仍禁充，有效期仍为 1 秒。

`bq40.core` 同轮新读 BatteryMode(0x03)、RemainingCapacity(0x0F)、FullChargeCapacity(0x10)，保留寄存器原值与各自错误。`remaining_capacity_raw`、`full_charge_capacity_raw` 由 `capacity_unit` 解释：BatteryMode[CAPACITY_MODE]=0 为 `mAh`，置位为 `10mWh`；模式读取失败时单位为空，禁止猜测或直接标为 mAh。

容量过充诊断在完整 `bq40.manufacturing` 读取中补充 `oc_threshold_mah`、`oc_recovery_mah`、`oc_rsoc_recovery_pct`、`design_capacity_mah`、`qmax_pack_mah`、`qmax_cell_mah`、`chemical_id_raw` 和 `gauge_status1_raw`/`gauge_status2_raw`/`gauge_status3_raw`。这些字段均为只读，不参与控制，不写入保护或学习配置。MAC 原始负载必须分别满足 2/32/32/24 字节长度，否则保留空值并报告读取错误。GaugeStatus1 的 TrueRemQ 与 TrueFCCQ 按 R2 TRM 解码；GaugeStatus2 的 DOD0 PassedQ 不能冒充 OC 内部计数器。完整包含多次顺序读取，应在停止充电时取得；充电中的两秒采样仍使用轻量 `bq40.charge`，完整包时间戳不代表各寄存器同时采样。

容量仿真只读参数 `it_term_voltage_mv`、`it_load_select`、`it_load_mode`、`it_reserve_capacity_mah` 分别读取 `0x484A`、`0x491D`、`0x491F`、`0x4924`。放电截止电压不得与充电 Charge Term Voltage 混用。读取失败为空，不补写默认值。
