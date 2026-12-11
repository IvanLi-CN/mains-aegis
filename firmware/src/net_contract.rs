use core::fmt::Write as _;

use heapless::String;

use crate::{
    mdns_wire::DeviceIdentity,
    net_types::{
        format_ipv4, Bq40CoreDiagSnapshot, ChargingStatusTraceSnapshot, DerivedPowerBmsSnapshot,
        DerivedPowerChargerSnapshot, DerivedPowerSnapshot, DeviceSettingsSnapshot, DiagReadError,
        DiagReadU16, DiagReadU8, Ina3221DiagSnapshot, Tmp112DiagSnapshot, Tps55288DiagSnapshot,
        UpsStatusSnapshot, WifiSnapshot, API_VERSION, DIAG_READ_ERROR_CAP,
    },
};

const DIAG_SNAPSHOT_DERIVED_POWER_BODY_CAP: usize = 8192;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct BuildInfo {
    pub package_version: &'static str,
    pub build_profile: &'static str,
    pub build_id: &'static str,
    pub git_sha: &'static str,
    pub src_hash: &'static str,
    pub git_dirty: &'static str,
    pub features: &'static str,
}

pub fn accepts_event_stream(header_value: &str) -> bool {
    header_value
        .split(',')
        .any(|part| part.trim().eq_ignore_ascii_case("text/event-stream"))
}

pub fn is_api_v1_path(path: &str) -> bool {
    path == "/health" || path.starts_with("/api/v1/")
}

pub fn render_ping_json<const N: usize>(buf: &mut String<N>) {
    buf.clear();
    let _ = buf.push_str(r#"{"ok":true}"#);
}

pub fn write_error_body<const N: usize>(
    buf: &mut String<N>,
    code: &str,
    message: &str,
    retryable: bool,
    details_json: Option<&str>,
) {
    buf.clear();
    let _ = buf.push_str("{\"error\":{\"code\":\"");
    write_json_string_escaped(buf, code);
    let _ = buf.push_str("\",\"message\":\"");
    write_json_string_escaped(buf, message);
    let _ = buf.push_str("\",\"retryable\":");
    let _ = buf.push_str(if retryable { "true" } else { "false" });
    if let Some(details_json) = details_json {
        let _ = buf.push_str(",\"details\":");
        let _ = buf.push_str(details_json);
    } else {
        let _ = buf.push_str(",\"details\":null");
    }
    let _ = buf.push_str("}}");
}

pub fn render_identity_json<const N: usize>(
    buf: &mut String<N>,
    identity: &DeviceIdentity,
    wifi: WifiSnapshot,
    build: BuildInfo,
) {
    render_identity_json_with_write_controls(buf, identity, wifi, build, false);
}

pub fn render_identity_json_with_write_controls<const N: usize>(
    buf: &mut String<N>,
    identity: &DeviceIdentity,
    wifi: WifiSnapshot,
    build: BuildInfo,
    write_controls: bool,
) {
    let (output_profile, rated_vout_mv) = hardware_output_profile_for_features(build.features);
    buf.clear();
    let _ = buf.push('{');
    json_field_str(buf, "device_id", identity.device_id.as_str(), true);
    json_field_str(buf, "hostname", identity.hostname.as_str(), true);
    json_field_str(buf, "hostname_fqdn", identity.hostname_fqdn.as_str(), true);
    json_field_str(buf, "short_id", identity.short_id.as_str(), true);
    json_field_str(buf, "role", "ups", true);
    let _ = write!(buf, "\"api_version\":\"{}\",", API_VERSION);
    let _ = buf.push_str("\"firmware\":{");
    json_field_str(buf, "package_version", build.package_version, true);
    json_field_str(buf, "build_profile", build.build_profile, true);
    json_field_str(buf, "build_id", build.build_id, true);
    json_field_str(buf, "git_sha", build.git_sha, true);
    json_field_str(buf, "src_hash", build.src_hash, true);
    json_field_str(buf, "git_dirty", build.git_dirty, true);
    json_array_from_csv(buf, "features", build.features, true);
    json_field_str(buf, "protocol", "mains-aegis.cdc.v1", true);
    let _ = buf.push_str(
        "\"defmt\":{\"enabled\":true,\"encoding\":\"defmt-espflash\",\"table_hash\":null}",
    );
    let _ = buf.push_str("},\"network\":");
    write_network_object(buf, wifi);
    let _ = buf.push_str(
        ",\"capabilities\":{\"sse\":true,\"mdns\":true,\"dns_sd\":true,\"write_controls\":",
    );
    let _ = buf.push_str(if write_controls { "true" } else { "false" });
    let _ = buf.push_str("},\"hardware_capabilities\":{");
    let _ = write!(
        buf,
        "\"output_profile\":\"{}\",\"rated_vout_mv\":{}",
        output_profile, rated_vout_mv
    );
    let _ = buf.push_str("}}");
}

fn json_array_from_csv<const N: usize>(buf: &mut String<N>, key: &str, csv: &str, comma: bool) {
    let _ = write!(buf, "\"{}\":[", key);
    let mut first = true;
    for item in csv.split(',').filter(|item| !item.is_empty()) {
        if !first {
            let _ = buf.push(',');
        }
        first = false;
        let _ = buf.push('"');
        write_json_string_escaped(buf, item);
        let _ = buf.push('"');
    }
    let _ = buf.push(']');
    if comma {
        let _ = buf.push(',');
    }
}

fn hardware_output_profile_for_features(features_csv: &str) -> (&'static str, u16) {
    if csv_has_feature(features_csv, "main-vout-19v") {
        ("19v", 19_000)
    } else {
        ("12v", 12_000)
    }
}

fn csv_has_feature(features_csv: &str, expected: &str) -> bool {
    features_csv
        .split(',')
        .map(str::trim)
        .any(|feature| feature == expected)
}

pub fn render_network_json<const N: usize>(
    buf: &mut String<N>,
    identity: &DeviceIdentity,
    wifi: WifiSnapshot,
) {
    buf.clear();
    let _ = buf.push('{');
    json_field_str(buf, "device_id", identity.device_id.as_str(), true);
    json_field_str(buf, "hostname", identity.hostname.as_str(), true);
    json_field_str(buf, "hostname_fqdn", identity.hostname_fqdn.as_str(), true);
    let _ = buf.push_str("\"state\":\"");
    let _ = buf.push_str(wifi.state.as_str());
    let _ = buf.push_str("\",");
    write_network_object_fields(buf, wifi, false);
    let _ = buf.push('}');
}

pub fn render_settings_json<const N: usize>(
    buf: &mut String<N>,
    settings: &DeviceSettingsSnapshot,
) {
    buf.clear();
    let _ = buf.push('{');
    let _ = buf.push_str("\"wifi\":{");
    let _ = write!(
        buf,
        "\"configured\":{}",
        if settings.wifi.configured {
            "true"
        } else {
            "false"
        }
    );
    if let Some(ssid) = settings.wifi.ssid.as_ref() {
        let _ = buf.push_str(",\"ssid\":\"");
        write_json_string_escaped(buf, ssid.as_str());
        let _ = buf.push('"');
    } else {
        let _ = buf.push_str(",\"ssid\":null");
    }
    let _ = buf.push_str("},");
    json_field_str(buf, "log_level", settings.log_level, true);
    let _ = buf.push_str("\"manual_charge\":{");
    json_field_str(buf, "target", settings.manual_charge.target, true);
    json_field_str(buf, "speed", settings.manual_charge.speed, true);
    let _ = write!(
        buf,
        "\"timer_h\":{},\"power_path\":\"{}\"",
        settings.manual_charge.timer_h, settings.manual_charge.power_path
    );
    let _ = buf.push_str("},\"charge_capabilities\":{");
    let _ = write!(
        buf,
        "\"target_voltage_mv\":{},\"normal_current_ma\":{},\"dc_derated_current_ma\":{},\"dcin_input_limit_ma\":{},\"max_output_current_ma\":{},\"usb_pd_high_power_min_voltage_mv\":{},\"usb_pd_high_power_max_voltage_mv\":{},\"usb_pd_high_power_min_power_mw\":{},\"loop_start_max_power_without_confirm_w10\":{},\"loop_stop_power_latched_w10\":{},\"loop_telemetry_miss_limit\":{},",
        settings.charge_capabilities.target_voltage_mv,
        settings.charge_capabilities.normal_current_ma,
        settings.charge_capabilities.dc_derated_current_ma,
        settings.charge_capabilities.dcin_input_limit_ma,
        settings.charge_capabilities.max_output_current_ma,
        settings.charge_capabilities.usb_pd_high_power_min_voltage_mv,
        settings.charge_capabilities.usb_pd_high_power_max_voltage_mv,
        settings.charge_capabilities.usb_pd_high_power_min_power_mw,
        settings
            .charge_capabilities
            .loop_start_max_power_without_confirm_w10,
        settings.charge_capabilities.loop_stop_power_latched_w10,
        settings.charge_capabilities.loop_telemetry_miss_limit,
    );
    write_string_array(
        buf,
        "supported_power_paths",
        &settings.charge_capabilities.supported_power_paths,
        true,
    );
    write_string_array(
        buf,
        "auto_path_priority",
        &settings.charge_capabilities.auto_path_priority,
        false,
    );
    let _ = buf.push_str("},\"advanced_power\":{");
    let _ = write!(
        buf,
        "\"standby_drop_mv\":{},\"input_uvlo_cutoff_mv\":{},\"input_uvlo_recover_mv\":{},\"input_uvlo_required_samples\":{},\"source_limited_enter_delta_ma\":{}",
        settings.advanced_power.standby_drop_mv,
        settings.advanced_power.input_uvlo_cutoff_mv,
        settings.advanced_power.input_uvlo_recover_mv,
        settings.advanced_power.input_uvlo_required_samples,
        settings.advanced_power.source_limited_enter_delta_ma,
    );
    let _ = buf.push_str("},\"advanced_power_capabilities\":{");
    let _ = write!(
        buf,
        "\"rated_vout_mv\":{},\"standby_drop_mv\":{{\"default\":{},\"min\":{},\"max\":{},\"step\":{}}},\"input_uvlo_cutoff_mv\":{{\"default\":{},\"min\":{},\"max\":{},\"step\":{}}},\"input_uvlo_recover_mv\":{{\"default\":{},\"min\":{},\"max\":{},\"step\":{}}},\"input_uvlo_required_samples\":{{\"default\":{},\"min\":{},\"max\":{},\"step\":{}}},\"source_limited_enter_delta_ma\":{{\"default\":{},\"min\":{},\"max\":{},\"step\":{}}}",
        settings.advanced_power_capabilities.rated_vout_mv,
        settings.advanced_power_capabilities.standby_drop_mv.default,
        settings.advanced_power_capabilities.standby_drop_mv.min,
        settings.advanced_power_capabilities.standby_drop_mv.max,
        settings.advanced_power_capabilities.standby_drop_mv.step,
        settings.advanced_power_capabilities.input_uvlo_cutoff_mv.default,
        settings.advanced_power_capabilities.input_uvlo_cutoff_mv.min,
        settings.advanced_power_capabilities.input_uvlo_cutoff_mv.max,
        settings.advanced_power_capabilities.input_uvlo_cutoff_mv.step,
        settings.advanced_power_capabilities.input_uvlo_recover_mv.default,
        settings.advanced_power_capabilities.input_uvlo_recover_mv.min,
        settings.advanced_power_capabilities.input_uvlo_recover_mv.max,
        settings.advanced_power_capabilities.input_uvlo_recover_mv.step,
        settings
            .advanced_power_capabilities
            .input_uvlo_required_samples
            .default,
        settings.advanced_power_capabilities.input_uvlo_required_samples.min,
        settings.advanced_power_capabilities.input_uvlo_required_samples.max,
        settings.advanced_power_capabilities.input_uvlo_required_samples.step,
        settings.advanced_power_capabilities
            .source_limited_enter_delta_ma
            .default,
        settings.advanced_power_capabilities
            .source_limited_enter_delta_ma
            .min,
        settings.advanced_power_capabilities
            .source_limited_enter_delta_ma
            .max,
        settings.advanced_power_capabilities
            .source_limited_enter_delta_ma
            .step,
    );
    let _ = buf.push_str("}}");
}

pub fn render_status_json<const N: usize>(buf: &mut String<N>, status: UpsStatusSnapshot) {
    render_status_json_with_device_id(buf, status, None);
}

pub fn render_status_json_with_device_id<const N: usize>(
    buf: &mut String<N>,
    status: UpsStatusSnapshot,
    device_id: Option<&str>,
) {
    buf.clear();
    let _ = buf.push('{');
    if let Some(device_id) = device_id {
        json_field_str(buf, "device_id", device_id, true);
    }
    json_field_str(buf, "mode", status.mode, true);
    let _ = buf.push_str("\"host\":{");
    json_field_opt_str(buf, "power_profile", status.host_power_profile, false);
    let _ = buf.push_str("},");
    let _ = buf.push_str("\"input\":{");
    json_field_str(buf, "source", status.input_source, true);
    json_field_opt_bool(buf, "mains_present", status.mains_present, true);
    json_field_opt_u16(buf, "input_vbus_mv", status.input_vbus_mv, true);
    json_field_opt_i32(buf, "input_ibus_ma", status.input_ibus_ma, true);
    json_field_opt_u16(buf, "pre_tps_vin_mv", status.pre_tps_vin_mv, true);
    json_field_opt_u16(buf, "vin_vbus_mv", status.vin_vbus_mv, true);
    json_field_opt_str(buf, "input_gate_state", status.input_gate_state, true);
    json_field_opt_str(buf, "input_gate_reason", status.input_gate_reason, true);
    json_field_opt_bool(buf, "input_power_good", status.input_power_good, true);
    json_field_opt_i32(buf, "vin_iin_ma", status.vin_iin_ma, true);
    json_field_opt_i32(buf, "tps_total_iout_ma", status.tps_total_iout_ma, true);
    json_field_opt_i32(
        buf,
        "tps_limit_threshold_ma",
        status.tps_limit_threshold_ma,
        true,
    );
    json_field_str(buf, "pressure_state", status.input_pressure_state, true);
    json_field_opt_u8(
        buf,
        "pressure_score_pct",
        status.input_pressure_score_pct,
        true,
    );
    json_field_opt_str(buf, "pressure_reason", status.input_pressure_reason, true);
    json_field_opt_u16(buf, "vin_baseline_mv", status.input_vin_baseline_mv, true);
    json_field_opt_u16(buf, "vin_drop_mv", status.input_vin_drop_mv, true);
    json_field_opt_str(buf, "assist_power_stage", status.assist_power_stage, true);
    json_field_opt_str(buf, "backup_reason", status.backup_reason, true);
    json_field_opt_u16(
        buf,
        "assist_target_vout_mv",
        status.assist_target_vout_mv,
        false,
    );
    let _ = buf.push_str("},\"output\":{");
    json_field_str(buf, "requested", status.requested_outputs, true);
    json_field_str(buf, "active", status.active_outputs, true);
    json_field_str(buf, "recoverable", status.recoverable_outputs, true);
    json_field_str(buf, "gate_reason", status.output_gate_reason, true);
    let _ = buf.push_str("\"out_a\":{");
    json_field_str(buf, "state", status.out_a_state, true);
    json_field_opt_bool(buf, "enabled", status.out_a_enabled, true);
    json_field_opt_u16(buf, "vbus_mv", status.out_a_vbus_mv, true);
    json_field_opt_i32(buf, "iout_ma", status.out_a_iout_ma, false);
    let _ = buf.push_str("},\"out_b\":{");
    json_field_str(buf, "state", status.out_b_state, true);
    json_field_opt_bool(buf, "enabled", status.out_b_enabled, true);
    json_field_opt_u16(buf, "vbus_mv", status.out_b_vbus_mv, true);
    json_field_opt_i32(buf, "iout_ma", status.out_b_iout_ma, false);
    let _ = buf.push_str("}},\"charger\":{");
    json_field_str(buf, "state", status.charger_state, true);
    json_field_opt_bool(buf, "allow_charge", status.charger_allow_charge, true);
    json_field_opt_u16(buf, "ichg_ma", status.charger_ichg_ma, true);
    json_field_opt_i16(buf, "ibat_ma", status.charger_ibat_ma, true);
    json_field_opt_bool(buf, "vbat_present", status.charger_vbat_present, true);
    json_field_opt_u16(
        buf,
        "policy_target_ichg_ma",
        status.charger_policy_target_ichg_ma,
        true,
    );
    json_field_opt_bool(buf, "limit_active", status.charger_limit_active, true);
    json_field_opt_str(buf, "limit_reason", status.charger_limit_reason, true);
    json_field_opt_str(buf, "limit_detail", status.charger_limit_detail, true);
    json_field_opt_i32(
        buf,
        "limit_threshold_ma",
        status.charger_limit_threshold_ma,
        true,
    );
    json_field_opt_str(buf, "detail_status", status.charger_detail_status, false);
    let _ = buf.push_str("},\"charge_control\":{");
    render_charge_control_summary_object_fields(buf, status.charge_control);
    let _ = buf.push_str("},\"battery\":{");
    json_field_str(buf, "state", status.battery_state, true);
    json_field_opt_u16(buf, "pack_mv", status.battery_pack_mv, true);
    json_field_opt_i16(buf, "current_ma", status.battery_current_ma, true);
    json_field_opt_u16(buf, "soc_pct", status.battery_soc_pct, true);
    json_field_opt_u16(
        buf,
        "remaining_capacity_mah",
        status.battery_remaining_capacity_mah,
        true,
    );
    json_field_opt_u16(
        buf,
        "full_charge_capacity_mah",
        status.battery_full_charge_capacity_mah,
        true,
    );
    json_field_opt_u32(buf, "energy_mwh", status.battery_energy_mwh, true);
    json_field_opt_u32(
        buf,
        "full_capacity_mwh",
        status.battery_full_capacity_mwh,
        true,
    );
    json_field_opt_u16_array(buf, "cell_mv", status.battery_cell_mv, true);
    json_field_opt_i16_array(buf, "cell_temp_c", status.battery_cell_temp_c, true);
    json_field_opt_u16(buf, "cell_delta_mv", status.battery_cell_delta_mv, true);
    json_field_opt_bool(buf, "balance_enabled", status.battery_balance_enabled, true);
    json_field_opt_bool(
        buf,
        "balance_cfg_match",
        status.battery_balance_cfg_match,
        true,
    );
    json_field_opt_bool(buf, "balance_active", status.battery_balance_active, true);
    json_field_opt_u8(buf, "balance_mask", status.battery_balance_mask, true);
    json_field_opt_u8(buf, "balance_cell", status.battery_balance_cell, true);
    json_field_opt_u8(
        buf,
        "balance_min_start_delta_mv",
        status.battery_balance_min_start_delta_mv,
        true,
    );
    json_field_opt_bool(buf, "no_battery", status.battery_no_battery, true);
    json_field_opt_bool(buf, "discharge_ready", status.battery_discharge_ready, true);
    json_field_opt_bool(buf, "charge_fet_on", status.battery_charge_fet_on, true);
    json_field_opt_bool(
        buf,
        "discharge_fet_on",
        status.battery_discharge_fet_on,
        true,
    );
    json_field_opt_bool(
        buf,
        "precharge_fet_on",
        status.battery_precharge_fet_on,
        true,
    );
    json_field_opt_str(buf, "issue_detail", status.battery_issue_detail, true);
    let _ = write!(
        buf,
        "\"recovery_pending\":{}",
        if status.battery_recovery_pending {
            "true"
        } else {
            "false"
        }
    );
    if let Some(last_result) = status.battery_last_result {
        let _ = buf.push_str(",\"last_result\":\"");
        write_json_string_escaped(buf, last_result);
        let _ = buf.push('"');
    }
    let _ = buf.push_str("},\"thermal\":{");
    json_field_str(buf, "tmp_a_state", status.tmp_a_state, true);
    json_field_opt_i16(buf, "tmp_a_c", status.tmp_a_c, true);
    json_field_str(buf, "tmp_b_state", status.tmp_b_state, true);
    json_field_opt_i16(buf, "tmp_b_c", status.tmp_b_c, false);
    let _ = buf.push_str("},\"front_panel\":{");
    json_field_str(buf, "init_state", status.front_panel.init_state, true);
    json_field_str(
        buf,
        "display_power_mode",
        status.front_panel.display_power_mode,
        true,
    );
    json_field_str(buf, "ui_variant", status.front_panel.ui_variant, true);
    json_field_u32(buf, "frame_no", status.front_panel.frame_no, true);
    json_field_bool(buf, "ready", status.front_panel.ready, true);
    json_field_bool(buf, "needs_redraw", status.front_panel.needs_redraw, true);
    json_field_bool(
        buf,
        "attention_hold",
        status.front_panel.attention_hold,
        false,
    );
    let _ = buf.push_str("},\"network\":");
    write_network_summary_object(
        buf,
        status.network.state.as_str(),
        status.network.ipv4,
        status.network.last_error.map(|err| err.as_str()),
        status.network.config_generation,
    );
    let boot = crate::boot_recovery::diagnostics();
    let _ = buf.push_str(",\"boot\":{");
    json_field_str(buf, "reset_cause", boot.reset.as_str(), true);
    json_field_str(buf, "phase", boot.phase_str(), true);
    json_field_u32(buf, "abnormal_boots", boot.abnormal_boots as u32, true);
    json_field_bool(
        buf,
        "safe_mode",
        matches!(boot.phase, crate::boot_recovery::BootPhase::SafeMode),
        true,
    );
    json_field_str(
        buf,
        "safe_mode_reason",
        if matches!(boot.phase, crate::boot_recovery::BootPhase::SafeMode) {
            "repeated_abnormal_boot"
        } else {
            "none"
        },
        true,
    );
    json_field_str(buf, "active_slot", "single_image", true);
    json_field_str(buf, "candidate_state", boot.candidate.as_str(), true);
    json_field_str(buf, "confirmation_state", boot.candidate.as_str(), true);
    json_field_bool(
        buf,
        "confirmed",
        matches!(
            boot.candidate,
            crate::boot_recovery::CandidateState::Confirmed
        ),
        true,
    );
    json_field_bool(buf, "rollback_capable", false, true);
    json_field_str(
        buf,
        "rollback_blocker",
        "missing_rollback_bootloader_otadata_ota_slots",
        false,
    );
    let _ = buf.push('}');
    let _ = buf.push('}');
}

pub fn render_compact_status_json<const N: usize>(buf: &mut String<N>, status: UpsStatusSnapshot) {
    buf.clear();
    let _ = buf.push('{');
    json_field_str(buf, "mode", status.mode, true);
    let _ = buf.push_str("\"host\":{");
    json_field_opt_str(buf, "power_profile", status.host_power_profile, false);
    let _ = buf.push_str("},");
    let _ = buf.push_str("\"input\":{");
    json_field_str(buf, "source", status.input_source, true);
    json_field_opt_bool(buf, "mains_present", status.mains_present, true);
    json_field_opt_u16(buf, "input_vbus_mv", status.input_vbus_mv, true);
    json_field_opt_i32(buf, "input_ibus_ma", status.input_ibus_ma, true);
    json_field_opt_u16(buf, "pre_tps_vin_mv", status.pre_tps_vin_mv, true);
    json_field_opt_u16(buf, "vin_vbus_mv", status.vin_vbus_mv, true);
    json_field_opt_str(buf, "input_gate_state", status.input_gate_state, true);
    json_field_opt_str(buf, "input_gate_reason", status.input_gate_reason, true);
    json_field_opt_bool(buf, "input_power_good", status.input_power_good, true);
    json_field_opt_i32(buf, "vin_iin_ma", status.vin_iin_ma, true);
    json_field_opt_i32(buf, "tps_total_iout_ma", status.tps_total_iout_ma, true);
    json_field_opt_i32(
        buf,
        "tps_limit_threshold_ma",
        status.tps_limit_threshold_ma,
        true,
    );
    json_field_str(buf, "pressure_state", status.input_pressure_state, true);
    json_field_opt_u8(
        buf,
        "pressure_score_pct",
        status.input_pressure_score_pct,
        true,
    );
    json_field_opt_str(buf, "pressure_reason", status.input_pressure_reason, true);
    json_field_opt_u16(buf, "vin_baseline_mv", status.input_vin_baseline_mv, true);
    json_field_opt_u16(buf, "vin_drop_mv", status.input_vin_drop_mv, true);
    json_field_opt_str(buf, "assist_power_stage", status.assist_power_stage, true);
    json_field_opt_str(buf, "backup_reason", status.backup_reason, true);
    json_field_opt_u16(
        buf,
        "assist_target_vout_mv",
        status.assist_target_vout_mv,
        false,
    );
    let _ = buf.push_str("},\"output\":{");
    json_field_str(buf, "requested", status.requested_outputs, true);
    json_field_str(buf, "active", status.active_outputs, true);
    json_field_str(buf, "gate_reason", status.output_gate_reason, true);
    let _ = buf.push_str("\"out_a\":{");
    json_field_str(buf, "state", status.out_a_state, true);
    json_field_opt_bool(buf, "enabled", status.out_a_enabled, true);
    json_field_opt_u16(buf, "vbus_mv", status.out_a_vbus_mv, true);
    json_field_opt_i32(buf, "iout_ma", status.out_a_iout_ma, false);
    let _ = buf.push_str("},\"out_b\":{");
    json_field_str(buf, "state", status.out_b_state, true);
    json_field_opt_bool(buf, "enabled", status.out_b_enabled, true);
    json_field_opt_u16(buf, "vbus_mv", status.out_b_vbus_mv, true);
    json_field_opt_i32(buf, "iout_ma", status.out_b_iout_ma, false);
    let _ = buf.push_str("}},\"charger\":{");
    json_field_str(buf, "state", status.charger_state, true);
    json_field_opt_bool(buf, "allow_charge", status.charger_allow_charge, true);
    json_field_opt_u16(buf, "ichg_ma", status.charger_ichg_ma, true);
    json_field_opt_i16(buf, "ibat_ma", status.charger_ibat_ma, true);
    json_field_opt_bool(buf, "vbat_present", status.charger_vbat_present, true);
    json_field_opt_u16(
        buf,
        "policy_target_ichg_ma",
        status.charger_policy_target_ichg_ma,
        true,
    );
    json_field_opt_bool(buf, "limit_active", status.charger_limit_active, true);
    json_field_opt_str(buf, "limit_reason", status.charger_limit_reason, true);
    json_field_opt_str(buf, "limit_detail", status.charger_limit_detail, true);
    json_field_opt_i32(
        buf,
        "limit_threshold_ma",
        status.charger_limit_threshold_ma,
        false,
    );
    let _ = buf.push_str("},\"charge_control\":{");
    render_charge_control_summary_object_fields(buf, status.charge_control);
    let _ = buf.push_str("},\"battery\":{");
    json_field_str(buf, "state", status.battery_state, true);
    json_field_opt_u16(buf, "pack_mv", status.battery_pack_mv, true);
    json_field_opt_i16(buf, "current_ma", status.battery_current_ma, true);
    json_field_opt_u16(buf, "soc_pct", status.battery_soc_pct, true);
    json_field_opt_bool(buf, "discharge_ready", status.battery_discharge_ready, true);
    json_field_opt_bool(buf, "charge_fet_on", status.battery_charge_fet_on, true);
    json_field_opt_bool(
        buf,
        "discharge_fet_on",
        status.battery_discharge_fet_on,
        false,
    );
    let _ = buf.push_str("},\"front_panel\":{");
    json_field_str(buf, "init_state", status.front_panel.init_state, true);
    json_field_str(
        buf,
        "display_power_mode",
        status.front_panel.display_power_mode,
        true,
    );
    json_field_str(buf, "ui_variant", status.front_panel.ui_variant, true);
    json_field_u32(buf, "frame_no", status.front_panel.frame_no, true);
    json_field_bool(buf, "ready", status.front_panel.ready, true);
    json_field_bool(buf, "needs_redraw", status.front_panel.needs_redraw, true);
    json_field_bool(
        buf,
        "attention_hold",
        status.front_panel.attention_hold,
        false,
    );
    let boot = crate::boot_recovery::diagnostics();
    let _ = buf.push_str("},\"boot\":{");
    json_field_str(buf, "reset_cause", boot.reset.as_str(), true);
    json_field_str(buf, "phase", boot.phase_str(), true);
    json_field_u32(buf, "abnormal_boots", boot.abnormal_boots as u32, true);
    json_field_bool(
        buf,
        "safe_mode",
        matches!(boot.phase, crate::boot_recovery::BootPhase::SafeMode),
        true,
    );
    json_field_str(buf, "candidate_state", boot.candidate.as_str(), true);
    json_field_str(buf, "confirmation_state", boot.candidate.as_str(), true);
    json_field_str(
        buf,
        "safe_mode_reason",
        if matches!(boot.phase, crate::boot_recovery::BootPhase::SafeMode) {
            "repeated_abnormal_boot"
        } else {
            "none"
        },
        true,
    );
    json_field_str(buf, "active_slot", "single_image", true);
    json_field_bool(buf, "rollback_capable", false, true);
    json_field_str(
        buf,
        "rollback_blocker",
        "missing_rollback_bootloader_otadata_ota_slots",
        false,
    );
    let _ = buf.push_str("}}");
}

pub fn render_charge_control_result_json<const N: usize>(
    buf: &mut String<N>,
    detail: crate::net_types::ChargeControlDetailSnapshot,
) {
    buf.clear();
    render_charge_control_detail_object(buf, detail);
}

pub fn render_derived_power_json<const N: usize>(buf: &mut String<N>, diag: DerivedPowerSnapshot) {
    buf.clear();
    let _ = buf.push('{');
    let _ = buf.push_str("\"input\":{");
    json_field_str(buf, "source", diag.input.source, true);
    json_field_opt_bool(buf, "mains_present", diag.input.mains_present, true);
    json_field_opt_u16(buf, "input_vbus_mv", diag.input.input_vbus_mv, true);
    json_field_opt_i32(buf, "input_ibus_ma", diag.input.input_ibus_ma, true);
    json_field_opt_u16(buf, "pre_tps_vin_mv", diag.input.pre_tps_vin_mv, true);
    json_field_opt_u16(buf, "vin_vbus_mv", diag.input.vin_vbus_mv, true);
    json_field_opt_str(buf, "input_gate_state", diag.input.input_gate_state, true);
    json_field_opt_str(buf, "input_gate_reason", diag.input.input_gate_reason, true);
    json_field_opt_bool(buf, "input_power_good", diag.input.input_power_good, true);
    json_field_opt_i32(buf, "vin_iin_ma", diag.input.vin_iin_ma, true);
    json_field_opt_i32(buf, "tps_total_iout_ma", diag.input.tps_total_iout_ma, true);
    json_field_opt_i32(
        buf,
        "tps_limit_threshold_ma",
        diag.input.tps_limit_threshold_ma,
        true,
    );
    json_field_str(buf, "pressure_state", diag.input.pressure_state, true);
    json_field_opt_u8(
        buf,
        "pressure_score_pct",
        diag.input.pressure_score_pct,
        true,
    );
    json_field_opt_str(buf, "pressure_reason", diag.input.pressure_reason, true);
    json_field_opt_u16(buf, "vin_baseline_mv", diag.input.vin_baseline_mv, true);
    json_field_opt_u16(buf, "vin_drop_mv", diag.input.vin_drop_mv, true);
    json_field_opt_str(
        buf,
        "assist_power_stage",
        diag.input.assist_power_stage,
        true,
    );
    json_field_opt_str(buf, "backup_reason", diag.input.backup_reason, true);
    json_field_opt_u16(
        buf,
        "assist_target_vout_mv",
        diag.input.assist_target_vout_mv,
        true,
    );
    json_field_bool(buf, "usb_pd_attached", diag.input.usb_pd_attached, true);
    json_field_bool(
        buf,
        "usb_pd_charge_ready",
        diag.input.usb_pd_charge_ready,
        true,
    );
    json_field_opt_bool(
        buf,
        "usb_pd_vbus_present",
        diag.input.usb_pd_vbus_present,
        true,
    );
    json_field_bool(
        buf,
        "usb_pd_unsafe_source_latched",
        diag.input.usb_pd_unsafe_source_latched,
        true,
    );
    json_field_opt_str(
        buf,
        "usb_pd_contract_kind",
        diag.input.usb_pd_contract_kind,
        true,
    );
    json_field_opt_u16(
        buf,
        "usb_pd_contract_mv",
        diag.input.usb_pd_contract_mv,
        true,
    );
    json_field_opt_u16(
        buf,
        "usb_pd_contract_ma",
        diag.input.usb_pd_contract_ma,
        true,
    );
    json_field_opt_u16(buf, "usb_pd_vac1_mv", diag.input.usb_pd_vac1_mv, true);
    json_field_opt_u16(buf, "usb_pd_vsys_mv", diag.input.usb_pd_vsys_mv, false);
    let _ = buf.push_str("},\"charger\":{");
    json_field_bool(buf, "poll_valid", diag.charger.poll_valid, true);
    json_field_bool(buf, "enabled", diag.charger.enabled, true);
    json_field_bool(buf, "ce_low", diag.charger.ce_low, true);
    json_field_bool(buf, "ilim_hiz_brk_low", diag.charger.ilim_hiz_brk_low, true);
    json_field_bool(buf, "allow_charge", diag.charger.allow_charge, true);
    json_field_bool(
        buf,
        "normal_allow_charge",
        diag.charger.normal_allow_charge,
        true,
    );
    json_field_bool(
        buf,
        "force_allow_charge",
        diag.charger.force_allow_charge,
        true,
    );
    json_field_bool(buf, "can_enable", diag.charger.can_enable, true);
    json_field_bool(
        buf,
        "usb_pd_charge_gate_ready",
        diag.charger.usb_pd_charge_gate_ready,
        true,
    );
    json_field_bool(buf, "input_present", diag.charger.input_present, true);
    json_field_bool(buf, "vbus_present", diag.charger.vbus_present, true);
    json_field_bool(buf, "ac1_present", diag.charger.ac1_present, true);
    json_field_bool(buf, "ac2_present", diag.charger.ac2_present, true);
    json_field_bool(buf, "pg", diag.charger.pg, true);
    json_field_bool(buf, "vbat_present", diag.charger.vbat_present, true);
    json_field_bool(buf, "adc_enabled", diag.charger.adc_enabled, true);
    json_field_bool(buf, "adc_done", diag.charger.adc_done, true);
    json_field_bool(buf, "adc_ready", diag.charger.adc_ready, true);
    json_field_opt_i16(buf, "ibus_adc_ma", diag.charger.ibus_adc_ma, true);
    json_field_opt_i16(buf, "ibat_adc_ma", diag.charger.ibat_adc_ma, true);
    json_field_opt_u16(buf, "vbus_adc_mv", diag.charger.vbus_adc_mv, true);
    json_field_opt_u16(buf, "vbat_adc_mv", diag.charger.vbat_adc_mv, true);
    json_field_opt_u16(buf, "vsys_adc_mv", diag.charger.vsys_adc_mv, true);
    json_field_opt_u16(buf, "vac1_adc_mv", diag.charger.vac1_adc_mv, true);
    json_field_opt_u16(buf, "vac2_adc_mv", diag.charger.vac2_adc_mv, true);
    json_field_opt_u16(buf, "vreg_mv", diag.charger.vreg_mv, true);
    json_field_opt_u16(buf, "ichg_ma", diag.charger.ichg_ma, true);
    json_field_opt_u16(buf, "vindpm_mv", diag.charger.vindpm_mv, true);
    json_field_opt_u16(buf, "iindpm_ma", diag.charger.iindpm_ma, true);
    json_field_opt_u16(
        buf,
        "vbat_lowv_pct_x10",
        diag.charger.vbat_lowv_pct_x10,
        true,
    );
    json_field_opt_u16(buf, "iprechg_ma", diag.charger.iprechg_ma, true);
    json_field_opt_u16(buf, "iterm_ma", diag.charger.iterm_ma, true);
    json_field_opt_bool(
        buf,
        "en_term",
        diag.charger
            .ctrl0
            .map(|raw| raw & crate::bq25792::ctrl0::EN_TERM != 0),
        true,
    );
    json_field_str(buf, "chg_stat", diag.charger.chg_stat, true);
    json_field_str(buf, "vbus_stat", diag.charger.vbus_stat, true);
    json_field_str(buf, "ico_stat", diag.charger.ico_stat, true);
    json_field_bool(buf, "treg", diag.charger.treg, true);
    json_field_bool(buf, "dpdm", diag.charger.dpdm, true);
    json_field_bool(buf, "wd", diag.charger.wd, true);
    json_field_bool(buf, "poorsrc", diag.charger.poorsrc, true);
    json_field_bool(buf, "vindpm", diag.charger.vindpm, true);
    json_field_bool(buf, "iindpm", diag.charger.iindpm, true);
    json_field_bool(buf, "ts_cold", diag.charger.ts_cold, true);
    json_field_bool(buf, "ts_hot", diag.charger.ts_hot, true);
    json_field_opt_u8(buf, "st0", diag.charger.st0, true);
    json_field_opt_u8(buf, "st1", diag.charger.st1, true);
    json_field_opt_u8(buf, "st2", diag.charger.st2, true);
    json_field_opt_u8(buf, "st3", diag.charger.st3, true);
    json_field_opt_u8(buf, "st4", diag.charger.st4, true);
    json_field_opt_u8(buf, "fault0", diag.charger.fault0, true);
    json_field_opt_u8(buf, "fault1", diag.charger.fault1, true);
    json_field_opt_u8(buf, "ctrl0", diag.charger.ctrl0, true);
    json_field_opt_u8(buf, "ctrl2", diag.charger.ctrl2, true);
    json_field_opt_u8(buf, "ctrl3", diag.charger.ctrl3, true);
    json_field_opt_u8(buf, "ctrl4", diag.charger.ctrl4, true);
    json_field_opt_u8(buf, "ctrl5", diag.charger.ctrl5, true);
    json_field_opt_bool(buf, "sfet_present", diag.charger.sfet_present, true);
    json_field_opt_u8(buf, "sdrv_ctrl", diag.charger.sdrv_ctrl, true);
    json_field_str(buf, "acdrv_path", diag.charger.acdrv_path, true);
    json_field_opt_u16(buf, "term_ctrl", diag.charger.term_ctrl, false);
    let _ = buf.push_str("},\"policy\":{");
    json_field_opt_str(buf, "state", diag.policy.state, true);
    json_field_str(buf, "status", diag.policy.status, true);
    json_field_str(buf, "notice", diag.policy.notice, true);
    json_field_str(buf, "input_source", diag.policy.input_source, true);
    json_field_opt_str(buf, "start_reason", diag.policy.start_reason, true);
    json_field_opt_str(buf, "full_reason", diag.policy.full_reason, true);
    json_field_opt_str(
        buf,
        "output_block_reason",
        diag.policy.output_block_reason,
        true,
    );
    json_field_opt_str(buf, "recovery_stage", diag.policy.recovery_stage, true);
    json_field_opt_u16(buf, "target_ichg_ma", diag.policy.target_ichg_ma, true);
    json_field_opt_u16(
        buf,
        "adaptive_cap_ichg_ma",
        diag.policy.adaptive_cap_ichg_ma,
        true,
    );
    json_field_opt_u16(
        buf,
        "effective_target_ichg_ma",
        diag.policy.effective_target_ichg_ma,
        true,
    );
    json_field_bool(buf, "limit_active", diag.policy.limit_active, true);
    json_field_opt_str(buf, "limit_reason", diag.policy.limit_reason, true);
    json_field_opt_str(buf, "limit_detail", diag.policy.limit_detail, true);
    json_field_opt_str(buf, "detail_status", diag.policy.detail_status, true);
    json_field_str(buf, "pressure_state", diag.policy.pressure_state, true);
    json_field_opt_str(buf, "pressure_reason", diag.policy.pressure_reason, true);
    json_field_opt_u8(
        buf,
        "pressure_score_pct",
        diag.policy.pressure_score_pct,
        true,
    );
    json_field_opt_u16(buf, "vin_baseline_mv", diag.policy.vin_baseline_mv, true);
    json_field_opt_u16(buf, "vin_drop_mv", diag.policy.vin_drop_mv, true);
    json_field_opt_i32(
        buf,
        "tps_total_iout_ma",
        diag.policy.tps_total_iout_ma,
        true,
    );
    json_field_opt_i32(
        buf,
        "tps_limit_threshold_ma",
        diag.policy.tps_limit_threshold_ma,
        true,
    );
    json_field_opt_u32(buf, "output_power_w10", diag.policy.output_power_w10, true);
    json_field_bool(buf, "charge_latched", diag.policy.charge_latched, true);
    json_field_bool(buf, "full_latched", diag.policy.full_latched, true);
    json_field_bool(buf, "dc_derated", diag.policy.dc_derated, true);
    json_field_bool(buf, "output_blocked", diag.policy.output_blocked, true);
    json_field_bool(buf, "manual_active", diag.policy.manual_active, true);
    json_field_bool(
        buf,
        "manual_stop_inhibit",
        diag.policy.manual_stop_inhibit,
        true,
    );
    json_field_bool(buf, "uv_suspect", diag.policy.uv_suspect, true);
    json_field_str(
        buf,
        "uv_precharge_state",
        diag.policy.uv_precharge_state,
        true,
    );
    json_field_opt_str(
        buf,
        "uv_precharge_result",
        diag.policy.uv_precharge_result,
        true,
    );
    json_field_opt_str(
        buf,
        "uv_precharge_reason",
        diag.policy.uv_precharge_reason,
        true,
    );
    json_field_bool(
        buf,
        "uv_precharge_baseline_unverified",
        diag.policy.uv_precharge_baseline_unverified,
        true,
    );
    json_field_bool(
        buf,
        "uv_precharge_blocked",
        diag.policy.uv_precharge_blocked,
        true,
    );
    json_field_bool(
        buf,
        "uv_precharge_reset_verified",
        diag.policy.uv_precharge_reset_verified,
        false,
    );
    let _ = buf.push_str("},\"bms\":{");
    json_field_opt_u8(buf, "addr", diag.bms.addr, true);
    json_field_str(buf, "state", diag.bms.state, true);
    json_field_opt_u16(buf, "pack_mv", diag.bms.pack_mv, true);
    json_field_opt_i16(buf, "current_ma", diag.bms.current_ma, true);
    json_field_opt_u16(buf, "soc_pct", diag.bms.soc_pct, true);
    json_field_opt_u16(buf, "cell_min_mv", diag.bms.cell_min_mv, true);
    json_field_opt_u16(buf, "cell_max_mv", diag.bms.cell_max_mv, true);
    json_field_opt_bool(buf, "no_battery", diag.bms.no_battery, true);
    json_field_opt_bool(buf, "discharge_ready", diag.bms.discharge_ready, true);
    json_field_opt_bool(buf, "charge_ready", diag.bms.charge_ready, true);
    json_field_opt_bool(buf, "full", diag.bms.full, true);
    json_field_opt_str(buf, "issue_detail", diag.bms.issue_detail, true);
    json_field_opt_bool(buf, "rca_alarm", diag.bms.rca_alarm, true);
    json_field_opt_u32(buf, "safety_alert", diag.bms.safety_alert, true);
    json_field_opt_u32(buf, "safety_status", diag.bms.safety_status, true);
    json_field_opt_u32(buf, "pf_status", diag.bms.pf_status, true);
    json_field_opt_u32(
        buf,
        "manufacturing_status",
        diag.bms.manufacturing_status,
        true,
    );
    json_field_opt_u32(buf, "gauging_status", diag.bms.gauging_status, true);
    render_charging_status_trace(buf, diag.bms.charging_status_trace, true);
    json_field_opt_u32(buf, "op_status", diag.bms.op_status, true);
    json_field_opt_u8(buf, "op_status_raw_len", diag.bms.op_status_raw_len, true);
    json_field_opt_u8_array(
        buf,
        "op_status_raw_bytes",
        diag.bms
            .op_status_raw_bytes
            .as_ref()
            .map(|bytes| &bytes[..]),
        true,
    );
    json_field_opt_u8(buf, "afe_fet_status", diag.bms.afe_fet_status, true);
    json_field_opt_u8(buf, "afe_fet_control", diag.bms.afe_fet_control, true);
    json_field_opt_u8(buf, "afe_latch_status", diag.bms.afe_latch_status, true);
    json_field_opt_u8(
        buf,
        "afe_cell_balance_status",
        diag.bms.afe_cell_balance_status,
        true,
    );
    json_field_opt_bool(buf, "afe_chg_fet", diag.bms.afe_chg_fet, true);
    json_field_opt_bool(buf, "afe_dsg_fet", diag.bms.afe_dsg_fet, true);
    json_field_opt_bool(buf, "emshut", diag.bms.emshut, true);
    json_field_opt_bool(buf, "pres", diag.bms.pres, true);
    json_field_opt_bool(buf, "xchg", diag.bms.xchg, true);
    json_field_opt_bool(buf, "xdsg", diag.bms.xdsg, true);
    json_field_opt_bool(buf, "op_chg_fet", diag.bms.op_chg_fet, true);
    json_field_opt_bool(buf, "op_dsg_fet", diag.bms.op_dsg_fet, true);
    json_field_opt_bool(buf, "op_pchg_fet", diag.bms.op_pchg_fet, true);
    json_field_opt_bool(buf, "chg_fet", diag.bms.chg_fet, true);
    json_field_opt_bool(buf, "dsg_fet", diag.bms.dsg_fet, true);
    json_field_opt_bool(buf, "pchg_fet", diag.bms.pchg_fet, true);
    json_field_opt_bool(
        buf,
        "discharge_path_contradiction",
        diag.bms.discharge_path_contradiction,
        true,
    );
    json_field_opt_str(
        buf,
        "discharge_path_contradiction_reason",
        diag.bms.discharge_path_contradiction_reason,
        true,
    );
    json_field_opt_bool(buf, "cuv", diag.bms.cuv, true);
    json_field_opt_bool(buf, "cuvc", diag.bms.cuvc, true);
    json_field_opt_bool(buf, "cov", diag.bms.cov, true);
    json_field_opt_bool(buf, "occ1", diag.bms.occ1, true);
    json_field_opt_bool(buf, "occ2", diag.bms.occ2, true);
    json_field_opt_bool(buf, "oc", diag.bms.oc, true);
    json_field_opt_bool(buf, "safety_alert_oc", diag.bms.safety_alert_oc, true);
    json_field_opt_u16(buf, "cuv_recovery_mv", diag.bms.cuv_recovery_mv, true);
    json_field_opt_bool(buf, "cuv_recov_chg", diag.bms.cuv_recov_chg, true);
    json_field_opt_bool(buf, "fet_en", diag.bms.fet_en, true);
    json_field_opt_bool(buf, "chg_en", diag.bms.chg_en, true);
    json_field_opt_bool(buf, "dsg_en", diag.bms.dsg_en, true);
    json_field_opt_bool(buf, "charging_inhibit", diag.bms.charging_inhibit, true);
    json_field_opt_bool(buf, "charging_suspend", diag.bms.charging_suspend, true);
    json_field_opt_bool(buf, "charging_hv", diag.bms.charging_hv, true);
    json_field_opt_u8(buf, "update_status", diag.bms.update_status, true);
    json_field_opt_i16(buf, "oc_threshold_mah", diag.bms.oc_threshold_mah, true);
    json_field_opt_i16(buf, "oc_recovery_mah", diag.bms.oc_recovery_mah, true);
    json_field_opt_u8(
        buf,
        "oc_rsoc_recovery_pct",
        diag.bms.oc_rsoc_recovery_pct,
        true,
    );
    json_field_opt_u16(
        buf,
        "design_capacity_mah",
        diag.bms.design_capacity_mah,
        true,
    );
    json_field_opt_u16(buf, "qmax_pack_mah", diag.bms.qmax_pack_mah, true);
    json_field_opt_u16_array(buf, "qmax_cell_mah", diag.bms.qmax_cell_mah, true);
    json_field_opt_u8_array(
        buf,
        "chemical_id_raw",
        diag.bms.chemical_id_raw.as_ref().map(|v| v.as_slice()),
        true,
    );
    json_field_opt_u16(buf, "it_term_voltage_mv", diag.bms.it_term_voltage_mv, true);
    json_field_opt_u8(buf, "it_load_select", diag.bms.it_load_select, true);
    json_field_opt_u8(buf, "it_load_mode", diag.bms.it_load_mode, true);
    json_field_opt_u16(
        buf,
        "it_reserve_capacity_mah",
        diag.bms.it_reserve_capacity_mah,
        true,
    );
    json_field_opt_u8_array(
        buf,
        "gauge_status1_raw",
        diag.bms.gauge_status1_raw.as_ref().map(|v| v.as_slice()),
        true,
    );
    json_field_opt_u8_array(
        buf,
        "gauge_status2_raw",
        diag.bms.gauge_status2_raw.as_ref().map(|v| v.as_slice()),
        true,
    );
    json_field_opt_u8_array(
        buf,
        "gauge_status3_raw",
        diag.bms.gauge_status3_raw.as_ref().map(|v| v.as_slice()),
        true,
    );
    json_field_opt_u16(
        buf,
        "charge_term_taper_ma",
        diag.bms.charge_term_taper_ma,
        true,
    );
    json_field_opt_u16(
        buf,
        "charge_term_voltage_mv",
        diag.bms.charge_term_voltage_mv,
        true,
    );
    json_field_opt_u16(
        buf,
        "chg_current_threshold_ma",
        diag.bms.chg_current_threshold_ma,
        true,
    );
    json_field_opt_u16(buf, "quit_current_ma", diag.bms.quit_current_ma, true);
    json_field_opt_u8(buf, "fet_options", diag.bms.fet_options, true);
    json_field_opt_u8(
        buf,
        "sbs_gauging_configuration",
        diag.bms.sbs_gauging_configuration,
        true,
    );
    json_field_opt_u16(
        buf,
        "it_gauging_configuration",
        diag.bms.it_gauging_configuration,
        true,
    );
    json_field_opt_i16(
        buf,
        "cell_temperature_max_c_x10",
        diag.bms.cell_temperature_max_c_x10,
        true,
    );
    json_field_opt_u64(
        buf,
        "cell_temperature_captured_at_ms",
        diag.bms.cell_temperature_captured_at_ms,
        true,
    );
    json_field_opt_bool(
        buf,
        "temperature_configuration_verified",
        diag.bms.temperature_configuration_verified,
        true,
    );
    json_field_opt_i16(buf, "average_current_ma", diag.bms.average_current_ma, true);
    json_field_opt_u64(
        buf,
        "average_current_captured_at_ms",
        diag.bms.average_current_captured_at_ms,
        true,
    );
    json_field_opt_u64(
        buf,
        "afe_balance_captured_at_ms",
        diag.bms.afe_balance_captured_at_ms,
        true,
    );
    json_field_opt_u16(buf, "current_at_eoc_ma", diag.bms.current_at_eoc_ma, true);
    json_field_opt_u16(
        buf,
        "no_valid_charge_term",
        diag.bms.no_valid_charge_term,
        true,
    );
    json_field_opt_u16(
        buf,
        "last_valid_charge_term",
        diag.bms.last_valid_charge_term,
        true,
    );
    json_field_opt_u16(buf, "no_of_qmax_updates", diag.bms.no_of_qmax_updates, true);
    json_field_opt_u16(buf, "no_of_ra_updates", diag.bms.no_of_ra_updates, true);
    json_field_opt_u16(buf, "da_configuration", diag.bms.da_configuration, true);
    json_field_opt_u16(buf, "power_config", diag.bms.power_config, true);
    json_field_opt_bool(buf, "emshut_en", diag.bms.emshut_en, true);
    json_field_opt_bool(buf, "emshut_pexit_dis", diag.bms.emshut_pexit_dis, true);
    json_field_opt_bool(buf, "emshut_exit_comm", diag.bms.emshut_exit_comm, true);
    json_field_opt_bool(buf, "emshut_exit_vpack", diag.bms.emshut_exit_vpack, false);
    let _ = buf.push_str("}}");
}

pub fn render_diag_snapshot_json<'a, const N: usize>(
    buf: &mut String<N>,
    requested_packages: &'a [String<32>],
    status: UpsStatusSnapshot,
    diag: DerivedPowerSnapshot,
) {
    buf.clear();
    let _ = buf.push_str("{\"schema_version\":2,\"packages\":{");
    let mut emitted = DiagEmitState::<'a>::default();
    if requested_packages.is_empty() {
        render_diag_snapshot_package(buf, &mut emitted, "mcu.runtime", status, diag);
        render_diag_snapshot_package(buf, &mut emitted, "derived.power", status, diag);
    } else {
        for package in requested_packages {
            match package.as_str() {
                "core" => {
                    render_diag_snapshot_package(buf, &mut emitted, "mcu.runtime", status, diag);
                    render_diag_snapshot_package(buf, &mut emitted, "derived.power", status, diag);
                }
                id => render_diag_snapshot_package(buf, &mut emitted, id, status, diag),
            }
        }
    }
    let _ = buf.push_str("},\"errors\":{");
    let mut first_error = true;
    if let Some(code) = diag.hardware.capture_error {
        first_error = false;
        let _ = buf.push_str("\"capture\":{\"code\":\"");
        write_json_string_escaped(buf, code);
        let _ = write!(
            buf,
            "\",\"retryable\":true,\"retry_after_ms\":{}}}",
            diag.hardware.retry_after_ms.unwrap_or(0)
        );
    }
    for error in emitted.errors.iter() {
        if !first_error {
            let _ = buf.push(',');
        }
        first_error = false;
        let _ = buf.push('"');
        write_json_string_escaped(buf, error);
        let _ = buf.push_str(
            "\":{\"code\":\"unsupported_package\",\"message\":\"diagnostic package is not supported\"}",
        );
    }
    let _ = buf.push_str("}}");
}

#[derive(Default)]
struct DiagEmitState<'a> {
    packages: heapless::Vec<&'a str, 16>,
    errors: heapless::Vec<&'a str, 8>,
}

fn render_diag_snapshot_package<'a, const N: usize>(
    buf: &mut String<N>,
    emitted: &mut DiagEmitState<'a>,
    id: &'a str,
    status: UpsStatusSnapshot,
    diag: DerivedPowerSnapshot,
) {
    if emitted.packages.iter().any(|seen| *seen == id) {
        return;
    }
    match id {
        "mcu.runtime" => {
            render_diag_package_header(buf, emitted, id, "runtime_cache", 0);
            render_diag_mcu_runtime_payload(buf, status, diag);
            let _ = buf.push_str(",\"read_errors\":[]}");
        }
        "bq40.core" => {
            render_diag_bq40_core_package(buf, emitted, id, diag.hardware.bq40_core);
        }
        "bq40.manufacturing" => {
            begin_diag_v2_package_with_source(
                buf,
                emitted,
                id,
                diag.hardware.bq40_errors.iter().all(Option::is_none),
                "fresh_i2c",
                diag.hardware.bq40_captured_at_ms,
                diag.hardware.bq40_duration_ms,
            );
            let _ = write!(
                buf,
                "{{\"device\":{{\"address\":{}}},\"registers\":{{}},\"decoded\":",
                diag.bms.addr.unwrap_or(0)
            );
            render_diag_bms_payload(buf, diag.bms);
            let _ = buf.push_str(",\"measurements\":{},\"runtime\":{}},\"read_errors\":[");
            render_diag_error_list(buf, &diag.hardware.bq40_errors);
            let _ = buf.push_str("]}");
        }
        "bq40.charge" => {
            begin_diag_v2_package_with_source(
                buf,
                emitted,
                id,
                diag.hardware.bq40_charge.errors.iter().all(Option::is_none),
                "fresh_i2c",
                diag.hardware.bq40_charge.captured_at_ms,
                diag.hardware.bq40_charge.duration_ms,
            );
            let _ = write!(
                buf,
                "{{\"device\":{{\"address\":{}}},\"registers\":{{}},\"decoded\":",
                diag.hardware.bq40_charge.bms.addr.unwrap_or(0)
            );
            render_diag_bms_payload(buf, diag.hardware.bq40_charge.bms);
            let _ = buf.push_str(",\"measurements\":{},\"runtime\":{}},\"read_errors\":[");
            render_diag_error_list(buf, &diag.hardware.bq40_charge.errors);
            let _ = buf.push_str("]}");
        }
        "bq25792.regs" => {
            begin_diag_v2_package_with_source(
                buf,
                emitted,
                id,
                diag.hardware.bq25792_errors.iter().all(Option::is_none),
                "fresh_i2c",
                diag.hardware.bq25792_captured_at_ms,
                diag.hardware.bq25792_duration_ms,
            );
            let _ = buf.push_str("{\"device\":{\"address\":107},\"registers\":{},\"decoded\":");
            render_diag_charger_payload(buf, diag.charger);
            let _ = buf.push_str(",\"measurements\":{},\"runtime\":{}},\"read_errors\":[");
            render_diag_error_list(buf, &diag.hardware.bq25792_errors);
            let _ = buf.push_str("]}");
        }
        "tps55288.out_a" => {
            render_diag_tps_package(buf, emitted, id, diag.hardware.tps_a);
        }
        "tps55288.out_b" => {
            render_diag_tps_package(buf, emitted, id, diag.hardware.tps_b);
        }
        "ina3221.regs" => {
            render_diag_ina_package(buf, emitted, id, diag.hardware.ina3221);
        }
        "tmp112.out_a" => {
            render_diag_tmp_package(buf, emitted, id, diag.hardware.tmp_a);
        }
        "tmp112.out_b" => {
            render_diag_tmp_package(buf, emitted, id, diag.hardware.tmp_b);
        }
        "fusb302.regs" => {
            render_diag_package_header(buf, emitted, id, "runtime_latch", 0);
            let _ = buf.push_str("{\"device\":{\"address\":34},\"registers\":{},\"decoded\":");
            render_diag_fusb_payload(buf, diag);
            let _ = buf.push_str(",\"measurements\":{},\"runtime\":{\"read_clear_owner\":\"usbpd.policy\"}},\"read_errors\":[]}");
        }
        "usbpd.policy" => {
            render_diag_package_header(buf, emitted, id, "power_cache", 0);
            render_diag_usbpd_policy_payload(buf, diag);
            let _ = buf.push_str(",\"read_errors\":[]}");
        }
        "front_panel.io" => {
            render_diag_package_header(buf, emitted, id, "status_cache", 0);
            render_diag_front_panel_payload(buf, status);
            let _ = buf.push_str(",\"read_errors\":[]}");
        }
        "derived.power" => {
            render_diag_package_header(buf, emitted, id, "power_cache", 0);
            let mut nested = String::<DIAG_SNAPSHOT_DERIVED_POWER_BODY_CAP>::new();
            render_derived_power_json(&mut nested, diag);
            let _ = buf.push_str(nested.as_str());
            let _ = buf.push_str(",\"read_errors\":[]}");
        }
        _ => {
            let _ = emitted.errors.push(id);
        }
    }
}

fn render_diag_package_header<'a, const N: usize>(
    buf: &mut String<N>,
    emitted: &mut DiagEmitState<'a>,
    id: &'a str,
    source: &str,
    duration_ms: u16,
) {
    if !emitted.packages.is_empty() {
        let _ = buf.push(',');
    }
    let _ = emitted.packages.push(id);
    let _ = buf.push('"');
    write_json_string_escaped(buf, id);
    let _ = buf.push_str("\":{\"ok\":true,\"source\":\"");
    write_json_string_escaped(buf, source);
    let _ = write!(
        buf,
        "\",\"captured_at_ms\":0,\"age_ms\":0,\"duration_ms\":{},\"payload\":",
        duration_ms
    );
}

fn render_diag_mcu_runtime_payload<const N: usize>(
    buf: &mut String<N>,
    status: UpsStatusSnapshot,
    diag: DerivedPowerSnapshot,
) {
    let boot = crate::boot_recovery::diagnostics();
    let _ = buf.push('{');
    json_field_str(buf, "mode", status.mode, true);
    json_field_str(buf, "requested_outputs", status.requested_outputs, true);
    json_field_str(buf, "active_outputs", status.active_outputs, true);
    json_field_str(buf, "recoverable_outputs", status.recoverable_outputs, true);
    json_field_str(buf, "output_gate_reason", status.output_gate_reason, true);
    json_field_str(buf, "input_source", status.input_source, true);
    json_field_str(buf, "reset_cause", boot.reset.as_str(), true);
    json_field_str(buf, "boot_phase", boot.phase_str(), true);
    json_field_u32(buf, "abnormal_boots", boot.abnormal_boots as u32, true);
    json_field_bool(
        buf,
        "safe_mode",
        matches!(boot.phase, crate::boot_recovery::BootPhase::SafeMode),
        true,
    );
    json_field_str(buf, "candidate_state", boot.candidate.as_str(), true);
    json_field_bool(buf, "rollback_capable", false, true);
    json_field_str(
        buf,
        "rollback_blocker",
        "missing_rollback_bootloader_otadata_ota_slots",
        true,
    );
    let interlock = diag.hardware.tps_enable_interlock;
    let _ = buf.push_str("\"tps_enable_interlock\":{");
    json_field_bool(buf, "therm_kill_n_low", interlock.therm_kill_n_low, true);
    json_field_bool(buf, "mcu_drive_low", interlock.mcu_drive_low, true);
    json_field_bool(
        buf,
        "tps_en_effective_inhibit",
        interlock.tps_en_effective_inhibit,
        true,
    );
    json_field_str(buf, "source", interlock.source, true);
    json_field_opt_u64(buf, "asserted_at_ms", interlock.asserted_at_ms, true);
    json_field_opt_u64(
        buf,
        "last_release_at_ms",
        interlock.last_release_at_ms,
        true,
    );
    json_field_opt_str(buf, "failure_channel", interlock.failure_channel, true);
    json_field_opt_str(buf, "failure_stage", interlock.failure_stage, true);
    json_field_opt_str(buf, "failure_code", interlock.failure_code, false);
    let _ = buf.push_str("}");
    let _ = buf.push('}');
}

fn render_charging_status_trace<const N: usize>(
    buf: &mut String<N>,
    trace: ChargingStatusTraceSnapshot,
    trailing_comma: bool,
) {
    let _ = buf.push_str("\"charging_status_trace\":{");
    json_field_opt_u32(buf, "value", trace.value, true);
    json_field_opt_str(buf, "selected_source", trace.selected_source, true);
    json_field_opt_u8(buf, "raw_declared_len", trace.raw_declared_len, true);
    json_field_opt_u8(buf, "raw_payload_len", trace.raw_payload_len, true);
    json_field_opt_u8_array(
        buf,
        "raw_payload",
        trace.raw_payload.as_ref().map(|bytes| &bytes[..]),
        true,
    );
    json_field_opt_str(buf, "pec_status", trace.pec_status, true);
    json_field_opt_u8(buf, "pec_declared_len", trace.pec_declared_len, true);
    json_field_opt_u8(buf, "pec_payload_len", trace.pec_payload_len, true);
    json_field_opt_u8(buf, "pec_prefix_len", trace.pec_prefix_len, true);
    json_field_opt_u8_array(
        buf,
        "pec_prefix",
        trace.pec_prefix.as_ref().map(|bytes| &bytes[..]),
        true,
    );
    json_field_opt_str(buf, "plain_status", trace.plain_status, true);
    json_field_opt_u8(buf, "plain_declared_len", trace.plain_declared_len, true);
    json_field_opt_u8(buf, "plain_payload_len", trace.plain_payload_len, true);
    json_field_opt_u8(buf, "plain_prefix_len", trace.plain_prefix_len, true);
    json_field_opt_u8_array(
        buf,
        "plain_prefix",
        trace.plain_prefix.as_ref().map(|bytes| &bytes[..]),
        false,
    );
    let _ = buf.push('}');
    if trailing_comma {
        let _ = buf.push(',');
    }
}

fn render_diag_bms_payload<const N: usize>(buf: &mut String<N>, bms: DerivedPowerBmsSnapshot) {
    let _ = buf.push('{');
    json_field_opt_u8(buf, "addr", bms.addr, true);
    json_field_str(buf, "state", bms.state, true);
    json_field_opt_u16(buf, "pack_mv", bms.pack_mv, true);
    json_field_opt_i16(buf, "current_ma", bms.current_ma, true);
    json_field_opt_u16(buf, "soc_pct", bms.soc_pct, true);
    json_field_opt_bool(buf, "discharge_ready", bms.discharge_ready, true);
    json_field_opt_bool(buf, "charge_ready", bms.charge_ready, true);
    json_field_opt_str(buf, "issue_detail", bms.issue_detail, true);
    json_field_opt_u32(buf, "safety_alert", bms.safety_alert, true);
    json_field_opt_u32(buf, "safety_status", bms.safety_status, true);
    json_field_opt_u32(buf, "pf_status", bms.pf_status, true);
    json_field_opt_u32(buf, "manufacturing_status", bms.manufacturing_status, true);
    json_field_opt_u32(buf, "gauging_status", bms.gauging_status, true);
    json_field_opt_u32(buf, "charging_status", bms.charging_status, true);
    render_charging_status_trace(buf, bms.charging_status_trace, true);
    json_field_opt_u32(buf, "op_status", bms.op_status, true);
    json_field_opt_u8(buf, "op_status_raw_len", bms.op_status_raw_len, true);
    json_field_opt_u8_array(
        buf,
        "op_status_raw_bytes",
        bms.op_status_raw_bytes.as_ref().map(|bytes| &bytes[..]),
        true,
    );
    json_field_opt_u8(buf, "afe_fet_status", bms.afe_fet_status, true);
    json_field_opt_u8(buf, "afe_fet_control", bms.afe_fet_control, true);
    json_field_opt_u8(buf, "afe_latch_status", bms.afe_latch_status, true);
    json_field_opt_u8(
        buf,
        "afe_cell_balance_status",
        bms.afe_cell_balance_status,
        true,
    );
    json_field_opt_bool(buf, "afe_chg_fet", bms.afe_chg_fet, true);
    json_field_opt_bool(buf, "afe_dsg_fet", bms.afe_dsg_fet, true);
    json_field_opt_bool(buf, "emshut", bms.emshut, true);
    json_field_opt_bool(buf, "pres", bms.pres, true);
    json_field_opt_bool(buf, "xchg", bms.xchg, true);
    json_field_opt_bool(buf, "xdsg", bms.xdsg, true);
    json_field_opt_bool(buf, "op_chg_fet", bms.op_chg_fet, true);
    json_field_opt_bool(buf, "op_dsg_fet", bms.op_dsg_fet, true);
    json_field_opt_bool(buf, "op_pchg_fet", bms.op_pchg_fet, true);
    json_field_opt_bool(buf, "chg_fet", bms.chg_fet, true);
    json_field_opt_bool(buf, "dsg_fet", bms.dsg_fet, true);
    json_field_opt_bool(buf, "pchg_fet", bms.pchg_fet, true);
    json_field_opt_bool(
        buf,
        "discharge_path_contradiction",
        bms.discharge_path_contradiction,
        true,
    );
    json_field_opt_str(
        buf,
        "discharge_path_contradiction_reason",
        bms.discharge_path_contradiction_reason,
        true,
    );
    json_field_opt_bool(buf, "cuv", bms.cuv, true);
    json_field_opt_bool(buf, "cuvc", bms.cuvc, true);
    json_field_opt_bool(buf, "cov", bms.cov, true);
    json_field_opt_bool(buf, "occ1", bms.occ1, true);
    json_field_opt_bool(buf, "occ2", bms.occ2, true);
    json_field_opt_bool(buf, "oc", bms.oc, true);
    json_field_opt_bool(buf, "safety_alert_oc", bms.safety_alert_oc, true);
    json_field_opt_bool(buf, "fet_en", bms.fet_en, true);
    json_field_opt_bool(buf, "chg_en", bms.chg_en, true);
    json_field_opt_bool(buf, "dsg_en", bms.dsg_en, true);
    json_field_opt_bool(buf, "charging_inhibit", bms.charging_inhibit, true);
    json_field_opt_bool(buf, "charging_suspend", bms.charging_suspend, true);
    json_field_opt_bool(buf, "charging_hv", bms.charging_hv, true);
    json_field_opt_u8(buf, "update_status", bms.update_status, true);
    json_field_opt_i16(buf, "oc_threshold_mah", bms.oc_threshold_mah, true);
    json_field_opt_i16(buf, "oc_recovery_mah", bms.oc_recovery_mah, true);
    json_field_opt_u8(buf, "oc_rsoc_recovery_pct", bms.oc_rsoc_recovery_pct, true);
    json_field_opt_u16(buf, "design_capacity_mah", bms.design_capacity_mah, true);
    json_field_opt_u16(buf, "qmax_pack_mah", bms.qmax_pack_mah, true);
    json_field_opt_u16_array(buf, "qmax_cell_mah", bms.qmax_cell_mah, true);
    json_field_opt_u8_array(
        buf,
        "chemical_id_raw",
        bms.chemical_id_raw.as_ref().map(|v| v.as_slice()),
        true,
    );
    json_field_opt_u16(buf, "it_term_voltage_mv", bms.it_term_voltage_mv, true);
    json_field_opt_u8(buf, "it_load_select", bms.it_load_select, true);
    json_field_opt_u8(buf, "it_load_mode", bms.it_load_mode, true);
    json_field_opt_u16(
        buf,
        "it_reserve_capacity_mah",
        bms.it_reserve_capacity_mah,
        true,
    );
    json_field_opt_u8_array(
        buf,
        "gauge_status1_raw",
        bms.gauge_status1_raw.as_ref().map(|v| v.as_slice()),
        true,
    );
    json_field_opt_u8_array(
        buf,
        "gauge_status2_raw",
        bms.gauge_status2_raw.as_ref().map(|v| v.as_slice()),
        true,
    );
    json_field_opt_u8_array(
        buf,
        "gauge_status3_raw",
        bms.gauge_status3_raw.as_ref().map(|v| v.as_slice()),
        true,
    );
    json_field_opt_u16(buf, "charge_term_taper_ma", bms.charge_term_taper_ma, true);
    json_field_opt_u16(
        buf,
        "charge_term_voltage_mv",
        bms.charge_term_voltage_mv,
        true,
    );
    json_field_opt_u16(
        buf,
        "chg_current_threshold_ma",
        bms.chg_current_threshold_ma,
        true,
    );
    json_field_opt_u16(buf, "quit_current_ma", bms.quit_current_ma, true);
    json_field_opt_u8(buf, "fet_options", bms.fet_options, true);
    json_field_opt_u8(
        buf,
        "sbs_gauging_configuration",
        bms.sbs_gauging_configuration,
        true,
    );
    json_field_opt_u16(
        buf,
        "it_gauging_configuration",
        bms.it_gauging_configuration,
        true,
    );
    json_field_opt_i16(
        buf,
        "cell_temperature_max_c_x10",
        bms.cell_temperature_max_c_x10,
        true,
    );
    json_field_opt_u64(
        buf,
        "cell_temperature_captured_at_ms",
        bms.cell_temperature_captured_at_ms,
        true,
    );
    json_field_opt_bool(
        buf,
        "temperature_configuration_verified",
        bms.temperature_configuration_verified,
        true,
    );
    json_field_opt_i16(buf, "average_current_ma", bms.average_current_ma, true);
    json_field_opt_u64(
        buf,
        "average_current_captured_at_ms",
        bms.average_current_captured_at_ms,
        true,
    );
    json_field_opt_u64(
        buf,
        "afe_balance_captured_at_ms",
        bms.afe_balance_captured_at_ms,
        true,
    );
    json_field_opt_u16(buf, "current_at_eoc_ma", bms.current_at_eoc_ma, true);
    json_field_opt_u16(buf, "no_valid_charge_term", bms.no_valid_charge_term, true);
    json_field_opt_u16(
        buf,
        "last_valid_charge_term",
        bms.last_valid_charge_term,
        true,
    );
    json_field_opt_u16(buf, "no_of_qmax_updates", bms.no_of_qmax_updates, true);
    json_field_opt_u16(buf, "no_of_ra_updates", bms.no_of_ra_updates, true);
    json_field_opt_u16(buf, "da_configuration", bms.da_configuration, true);
    json_field_opt_u16(buf, "power_config", bms.power_config, true);
    json_field_opt_bool(buf, "emshut_en", bms.emshut_en, true);
    json_field_opt_bool(buf, "emshut_pexit_dis", bms.emshut_pexit_dis, true);
    json_field_opt_bool(buf, "emshut_exit_comm", bms.emshut_exit_comm, true);
    json_field_opt_bool(buf, "emshut_exit_vpack", bms.emshut_exit_vpack, false);
    let _ = buf.push('}');
}

fn render_diag_bq40_core_package<'a, const N: usize>(
    buf: &mut String<N>,
    emitted: &mut DiagEmitState<'a>,
    id: &'a str,
    snapshot: Bq40CoreDiagSnapshot,
) {
    begin_diag_v2_package_with_source(
        buf,
        emitted,
        id,
        snapshot.errors.iter().all(Option::is_none),
        "fresh_i2c",
        snapshot.captured_at_ms,
        snapshot.duration_ms,
    );
    let _ = write!(
        buf,
        "{{\"device\":{{\"address\":{}}},\"registers\":{{",
        snapshot.address.unwrap_or(0)
    );
    render_diag_register_u16(buf, "BATTERY_MODE", 0x03, snapshot.battery_mode, true);
    render_diag_register_u16(
        buf,
        "REMAINING_CAPACITY",
        0x0f,
        snapshot.remaining_capacity,
        true,
    );
    render_diag_register_u16(
        buf,
        "FULL_CHARGE_CAPACITY",
        0x10,
        snapshot.full_charge_capacity,
        true,
    );
    render_diag_register_u16(buf, "VOLTAGE", 0x09, snapshot.voltage, true);
    render_diag_register_u16(buf, "CURRENT", 0x0a, snapshot.current, true);
    render_diag_register_u16(
        buf,
        "RELATIVE_STATE_OF_CHARGE",
        0x0d,
        snapshot.relative_state_of_charge,
        false,
    );
    let _ = buf.push_str("},\"decoded\":{\"state\":\"");
    write_json_string_escaped(buf, snapshot.state);
    let _ = buf.push_str("\"},\"measurements\":{");
    json_field_opt_u16(buf, "pack_mv", snapshot.voltage.raw, true);
    json_field_opt_i16(
        buf,
        "current_ma",
        snapshot.current.raw.map(|raw| raw as i16),
        true,
    );
    json_field_opt_u16(buf, "soc_pct", snapshot.relative_state_of_charge.raw, true);
    json_field_opt_u16(
        buf,
        "remaining_capacity_raw",
        snapshot.remaining_capacity.raw,
        true,
    );
    json_field_opt_u16(
        buf,
        "full_charge_capacity_raw",
        snapshot.full_charge_capacity.raw,
        true,
    );
    json_field_opt_str(
        buf,
        "capacity_unit",
        snapshot
            .battery_mode
            .raw
            .map(|mode| if mode & 0x8000 == 0 { "mAh" } else { "10mWh" }),
        false,
    );
    let _ = buf.push_str("},\"runtime\":{}},\"read_errors\":[");
    render_diag_error_list(buf, &snapshot.errors);
    let _ = buf.push_str("]}");
}

fn render_diag_charger_payload<const N: usize>(
    buf: &mut String<N>,
    charger: DerivedPowerChargerSnapshot,
) {
    let _ = buf.push('{');
    json_field_bool(buf, "poll_valid", charger.poll_valid, true);
    json_field_bool(buf, "enabled", charger.enabled, true);
    json_field_bool(buf, "allow_charge", charger.allow_charge, true);
    json_field_bool(buf, "input_present", charger.input_present, true);
    json_field_bool(buf, "vbat_present", charger.vbat_present, true);
    json_field_opt_i16(buf, "ibus_adc_ma", charger.ibus_adc_ma, true);
    json_field_opt_i16(buf, "ibat_adc_ma", charger.ibat_adc_ma, true);
    json_field_opt_u16(buf, "vbus_adc_mv", charger.vbus_adc_mv, true);
    json_field_opt_u16(buf, "vbat_adc_mv", charger.vbat_adc_mv, true);
    json_field_opt_u16(buf, "vsys_adc_mv", charger.vsys_adc_mv, true);
    json_field_opt_u16(buf, "vac1_adc_mv", charger.vac1_adc_mv, true);
    json_field_opt_u16(buf, "vac2_adc_mv", charger.vac2_adc_mv, true);
    json_field_opt_u16(buf, "vreg_mv", charger.vreg_mv, true);
    json_field_opt_u16(buf, "ichg_ma", charger.ichg_ma, true);
    json_field_opt_u16(buf, "vindpm_mv", charger.vindpm_mv, true);
    json_field_opt_u16(buf, "iindpm_ma", charger.iindpm_ma, true);
    json_field_opt_u8(buf, "st0", charger.st0, true);
    json_field_opt_u8(buf, "st1", charger.st1, true);
    json_field_opt_u8(buf, "st2", charger.st2, true);
    json_field_opt_u8(buf, "st3", charger.st3, true);
    json_field_opt_u8(buf, "st4", charger.st4, true);
    json_field_opt_u8(buf, "fault0", charger.fault0, true);
    json_field_opt_u8(buf, "fault1", charger.fault1, true);
    json_field_opt_u8(buf, "ctrl0", charger.ctrl0, true);
    json_field_opt_u8(buf, "ctrl2", charger.ctrl2, true);
    json_field_opt_u8(buf, "ctrl3", charger.ctrl3, true);
    json_field_opt_u8(buf, "ctrl4", charger.ctrl4, true);
    json_field_opt_u8(buf, "ctrl5", charger.ctrl5, true);
    json_field_opt_bool(buf, "sfet_present", charger.sfet_present, true);
    json_field_opt_u8(buf, "sdrv_ctrl", charger.sdrv_ctrl, true);
    json_field_str(buf, "acdrv_path", charger.acdrv_path, true);
    json_field_opt_u16(buf, "term_ctrl", charger.term_ctrl, false);
    let _ = buf.push('}');
}

fn begin_diag_v2_package<'a, const N: usize>(
    buf: &mut String<N>,
    emitted: &mut DiagEmitState<'a>,
    id: &'a str,
    ok: bool,
    captured_at_ms: u64,
    duration_ms: u16,
) {
    begin_diag_v2_package_with_source(
        buf,
        emitted,
        id,
        ok,
        "fresh_i2c",
        captured_at_ms,
        duration_ms,
    );
}

fn begin_diag_v2_package_with_source<'a, const N: usize>(
    buf: &mut String<N>,
    emitted: &mut DiagEmitState<'a>,
    id: &'a str,
    ok: bool,
    source: &str,
    captured_at_ms: u64,
    duration_ms: u16,
) {
    if !emitted.packages.is_empty() {
        let _ = buf.push(',');
    }
    let _ = emitted.packages.push(id);
    let _ = buf.push('"');
    write_json_string_escaped(buf, id);
    let _ = write!(buf, "\":{{\"ok\":{},\"source\":\"", ok);
    write_json_string_escaped(buf, source);
    let _ = write!(
        buf,
        "\",\"captured_at_ms\":{},\"age_ms\":0,\"duration_ms\":{},\"payload\":",
        captured_at_ms, duration_ms
    );
}

fn diag_u8_failed(value: DiagReadU8) -> bool {
    value.error.is_some()
}

fn diag_u16_failed(value: DiagReadU16) -> bool {
    value.error.is_some()
}

fn render_diag_register_u8<const N: usize>(
    buf: &mut String<N>,
    name: &str,
    address: u8,
    value: DiagReadU8,
    comma: bool,
) {
    let _ = buf.push('"');
    write_json_string_escaped(buf, name);
    let _ = write!(buf, "\":{{\"address\":{},\"raw\":", address);
    match value.raw {
        Some(raw) => {
            let _ = write!(buf, "{}", raw);
        }
        None => {
            let _ = buf.push_str("null");
        }
    }
    let _ = buf.push('}');
    if comma {
        let _ = buf.push(',');
    }
}

fn render_diag_register_u16<const N: usize>(
    buf: &mut String<N>,
    name: &str,
    address: u8,
    value: DiagReadU16,
    comma: bool,
) {
    let _ = buf.push('"');
    write_json_string_escaped(buf, name);
    let _ = write!(buf, "\":{{\"address\":{},\"raw\":", address);
    match value.raw {
        Some(raw) => {
            let _ = write!(buf, "{}", raw);
        }
        None => {
            let _ = buf.push_str("null");
        }
    }
    let _ = buf.push('}');
    if comma {
        let _ = buf.push(',');
    }
}

fn render_diag_read_error<const N: usize>(
    buf: &mut String<N>,
    first: &mut bool,
    register: &str,
    error: Option<&str>,
) {
    let Some(error) = error else { return };
    if !*first {
        let _ = buf.push(',');
    }
    *first = false;
    let _ = buf.push_str("{\"register\":\"");
    write_json_string_escaped(buf, register);
    let _ = buf.push_str("\",\"phase\":\"read\",\"code\":\"");
    write_json_string_escaped(buf, error);
    let retryable = matches!(
        error,
        "i2c_timeout"
            | "i2c_nack"
            | "i2c_nack_address"
            | "i2c_nack_data"
            | "i2c_nack_unknown"
            | "i2c_arbitration"
            | "i2c"
    );
    let _ = write!(buf, "\",\"retryable\":{}}}", retryable);
}

fn render_diag_error_list<const N: usize>(
    buf: &mut String<N>,
    errors: &[Option<DiagReadError>; DIAG_READ_ERROR_CAP],
) {
    let mut first = true;
    for error in errors.iter().flatten() {
        render_diag_read_error(buf, &mut first, error.register, Some(error.code));
    }
}

fn render_diag_tps_package<'a, const N: usize>(
    buf: &mut String<N>,
    emitted: &mut DiagEmitState<'a>,
    id: &'a str,
    snapshot: Tps55288DiagSnapshot,
) {
    let ok = !diag_u16_failed(snapshot.vref)
        && !diag_u8_failed(snapshot.iout_limit)
        && !diag_u8_failed(snapshot.vout_sr)
        && !diag_u8_failed(snapshot.vout_fs)
        && !diag_u8_failed(snapshot.cdc)
        && !diag_u8_failed(snapshot.mode)
        && !diag_u8_failed(snapshot.status);
    begin_diag_v2_package(
        buf,
        emitted,
        id,
        ok,
        snapshot.captured_at_ms,
        snapshot.duration_ms,
    );
    let _ = write!(
        buf,
        "{{\"device\":{{\"address\":{}}},\"registers\":{{",
        snapshot.address
    );
    render_diag_register_u16(buf, "VREF", 0x00, snapshot.vref, true);
    render_diag_register_u8(buf, "IOUT_LIMIT", 0x02, snapshot.iout_limit, true);
    render_diag_register_u8(buf, "VOUT_SR", 0x03, snapshot.vout_sr, true);
    render_diag_register_u8(buf, "VOUT_FS", 0x04, snapshot.vout_fs, true);
    render_diag_register_u8(buf, "CDC", 0x05, snapshot.cdc, true);
    render_diag_register_u8(buf, "MODE", 0x06, snapshot.mode, true);
    render_diag_register_u8(buf, "STATUS", 0x07, snapshot.status, false);
    let _ = buf.push_str("},\"decoded\":{");
    let vref_code = snapshot.vref.raw.map(|raw| raw & 0x03ff);
    json_field_opt_u16(buf, "vout_code", vref_code, true);
    json_field_opt_u16(
        buf,
        "vout_setting_mv",
        vref_code.map(|code| 800u16.saturating_add(code.saturating_mul(20))),
        true,
    );
    json_field_opt_bool(
        buf,
        "iout_limit_enabled",
        snapshot.iout_limit.raw.map(|raw| raw & 0x80 != 0),
        true,
    );
    json_field_opt_u16(
        buf,
        "iout_limit_ma",
        snapshot
            .iout_limit
            .raw
            .map(|raw| u16::from(raw & 0x7f) * 50),
        true,
    );
    json_field_opt_bool(
        buf,
        "oe",
        snapshot.mode.raw.map(|raw| raw & 0x80 != 0),
        true,
    );
    json_field_opt_bool(
        buf,
        "fpwm",
        snapshot.mode.raw.map(|raw| raw & 0x02 != 0),
        true,
    );
    json_field_opt_bool(
        buf,
        "hiccup",
        snapshot.mode.raw.map(|raw| raw & 0x20 != 0),
        true,
    );
    json_field_opt_bool(
        buf,
        "scp",
        snapshot.status.raw.map(|raw| raw & 0x80 != 0),
        true,
    );
    json_field_opt_bool(
        buf,
        "ocp",
        snapshot.status.raw.map(|raw| raw & 0x40 != 0),
        true,
    );
    json_field_opt_bool(
        buf,
        "ovp",
        snapshot.status.raw.map(|raw| raw & 0x20 != 0),
        true,
    );
    json_field_opt_u8(
        buf,
        "operating_mode",
        snapshot.status.raw.map(|raw| raw & 0x03),
        true,
    );
    json_field_opt_bool(
        buf,
        "scp_masked",
        snapshot.cdc.raw.map(|raw| raw & 0x80 != 0),
        true,
    );
    json_field_opt_bool(
        buf,
        "ocp_masked",
        snapshot.cdc.raw.map(|raw| raw & 0x40 != 0),
        true,
    );
    json_field_opt_bool(
        buf,
        "ovp_masked",
        snapshot.cdc.raw.map(|raw| raw & 0x20 != 0),
        true,
    );
    json_field_opt_u8(
        buf,
        "vout_sr",
        snapshot.vout_sr.raw.map(|raw| raw & 0x03),
        true,
    );
    json_field_opt_u8(buf, "vout_fs", snapshot.vout_fs.raw, false);
    let _ = buf.push_str("},\"measurements\":{");
    json_field_opt_u16(buf, "vbus_mv", snapshot.vbus_mv, true);
    json_field_opt_i32(buf, "iout_ma", snapshot.iout_ma, true);
    json_field_opt_i16(buf, "temp_c_x16", snapshot.temp_c_x16, false);
    let _ = buf.push_str("},\"runtime\":{}},\"read_errors\":[");
    let mut first = true;
    // Keep read errors in wire-transaction order. MODE is deliberately probed
    // before the register dump so the first NACK remains observable to hosts.
    render_diag_read_error(buf, &mut first, "MODE", snapshot.mode.error);
    render_diag_read_error(buf, &mut first, "VREF", snapshot.vref.error);
    render_diag_read_error(buf, &mut first, "IOUT_LIMIT", snapshot.iout_limit.error);
    render_diag_read_error(buf, &mut first, "VOUT_SR", snapshot.vout_sr.error);
    render_diag_read_error(buf, &mut first, "VOUT_FS", snapshot.vout_fs.error);
    render_diag_read_error(buf, &mut first, "CDC", snapshot.cdc.error);
    render_diag_read_error(buf, &mut first, "STATUS", snapshot.status.error);
    let _ = buf.push_str("]}");
}

fn render_diag_ina_package<'a, const N: usize>(
    buf: &mut String<N>,
    emitted: &mut DiagEmitState<'a>,
    id: &'a str,
    snapshot: Ina3221DiagSnapshot,
) {
    let ok = !diag_u16_failed(snapshot.config)
        && !diag_u16_failed(snapshot.manufacturer_id)
        && !diag_u16_failed(snapshot.die_id)
        && snapshot.channel_errors.iter().all(Option::is_none);
    begin_diag_v2_package(
        buf,
        emitted,
        id,
        ok,
        snapshot.captured_at_ms,
        snapshot.duration_ms,
    );
    let _ = buf.push_str("{\"device\":{\"address\":64},\"registers\":{");
    render_diag_register_u16(buf, "CONFIG", 0x00, snapshot.config, true);
    render_diag_register_u16(buf, "MANUFACTURER_ID", 0xFE, snapshot.manufacturer_id, true);
    render_diag_register_u16(buf, "DIE_ID", 0xFF, snapshot.die_id, false);
    let _ = buf.push_str("},\"decoded\":{},\"measurements\":{");
    for index in 0..3 {
        let _ = write!(buf, "\"ch{}_bus_mv\":", index + 1);
        match snapshot.bus_mv[index] {
            Some(v) => {
                let _ = write!(buf, "{}", v);
            }
            None => {
                let _ = buf.push_str("null");
            }
        }
        let _ = write!(buf, ",\"ch{}_shunt_uv\":", index + 1);
        match snapshot.shunt_uv[index] {
            Some(v) => {
                let _ = write!(buf, "{}", v);
            }
            None => {
                let _ = buf.push_str("null");
            }
        }
        if index != 2 {
            let _ = buf.push(',');
        }
    }
    let _ = write!(buf, "}},\"runtime\":{{\"irq_mask_enable_raw\":{},\"irq_latched_bits\":{},\"pv_count\":{},\"warning_count\":{},\"critical_count\":{}}}}},\"read_errors\":[",
        snapshot.irq_mask_enable_raw.map_or(0, |v| v), snapshot.irq_latched_bits,
        snapshot.irq_pv_count, snapshot.irq_warning_count, snapshot.irq_critical_count);
    let mut first = true;
    render_diag_read_error(buf, &mut first, "CONFIG", snapshot.config.error);
    render_diag_read_error(
        buf,
        &mut first,
        "MANUFACTURER_ID",
        snapshot.manufacturer_id.error,
    );
    render_diag_read_error(buf, &mut first, "DIE_ID", snapshot.die_id.error);
    for index in 0..3 {
        let name = match index {
            0 => "CH1",
            1 => "CH2",
            _ => "CH3",
        };
        render_diag_read_error(buf, &mut first, name, snapshot.channel_errors[index]);
    }
    let _ = buf.push_str("]}");
}

fn render_diag_tmp_package<'a, const N: usize>(
    buf: &mut String<N>,
    emitted: &mut DiagEmitState<'a>,
    id: &'a str,
    snapshot: Tmp112DiagSnapshot,
) {
    let ok = !diag_u16_failed(snapshot.temperature)
        && !diag_u16_failed(snapshot.config)
        && !diag_u16_failed(snapshot.tlow)
        && !diag_u16_failed(snapshot.thigh);
    begin_diag_v2_package(
        buf,
        emitted,
        id,
        ok,
        snapshot.captured_at_ms,
        snapshot.duration_ms,
    );
    let _ = write!(
        buf,
        "{{\"device\":{{\"address\":{}}},\"registers\":{{",
        snapshot.address
    );
    render_diag_register_u16(buf, "TEMPERATURE", 0x00, snapshot.temperature, true);
    render_diag_register_u16(buf, "CONFIG", 0x01, snapshot.config, true);
    render_diag_register_u16(buf, "TLOW", 0x02, snapshot.tlow, true);
    render_diag_register_u16(buf, "THIGH", 0x03, snapshot.thigh, false);
    let _ = buf.push_str("},\"decoded\":{},\"measurements\":{},\"runtime\":{}},\"read_errors\":[");
    let mut first = true;
    render_diag_read_error(buf, &mut first, "TEMPERATURE", snapshot.temperature.error);
    render_diag_read_error(buf, &mut first, "CONFIG", snapshot.config.error);
    render_diag_read_error(buf, &mut first, "TLOW", snapshot.tlow.error);
    render_diag_read_error(buf, &mut first, "THIGH", snapshot.thigh.error);
    let _ = buf.push_str("]}");
}

fn render_diag_fusb_payload<const N: usize>(buf: &mut String<N>, diag: DerivedPowerSnapshot) {
    let _ = buf.push('{');
    json_field_bool(buf, "attached", diag.input.usb_pd_attached, true);
    json_field_opt_bool(buf, "vbus_present", diag.input.usb_pd_vbus_present, true);
    json_field_opt_u16(buf, "vac1_mv", diag.input.usb_pd_vac1_mv, false);
    let _ = buf.push('}');
}

fn render_diag_usbpd_policy_payload<const N: usize>(
    buf: &mut String<N>,
    diag: DerivedPowerSnapshot,
) {
    let _ = buf.push('{');
    json_field_bool(buf, "attached", diag.input.usb_pd_attached, true);
    json_field_bool(buf, "charge_ready", diag.input.usb_pd_charge_ready, true);
    json_field_bool(
        buf,
        "unsafe_source_latched",
        diag.input.usb_pd_unsafe_source_latched,
        true,
    );
    json_field_opt_str(buf, "contract_kind", diag.input.usb_pd_contract_kind, true);
    json_field_opt_u16(buf, "contract_mv", diag.input.usb_pd_contract_mv, true);
    json_field_opt_u16(buf, "contract_ma", diag.input.usb_pd_contract_ma, false);
    let _ = buf.push('}');
}

fn render_diag_front_panel_payload<const N: usize>(buf: &mut String<N>, status: UpsStatusSnapshot) {
    let _ = buf.push('{');
    json_field_str(buf, "init_state", status.front_panel.init_state, true);
    json_field_str(
        buf,
        "display_power_mode",
        status.front_panel.display_power_mode,
        true,
    );
    json_field_str(buf, "ui_variant", status.front_panel.ui_variant, true);
    json_field_u32(buf, "frame_no", status.front_panel.frame_no, true);
    json_field_bool(buf, "ready", status.front_panel.ready, true);
    json_field_bool(buf, "needs_redraw", status.front_panel.needs_redraw, true);
    json_field_bool(
        buf,
        "attention_hold",
        status.front_panel.attention_hold,
        false,
    );
    let _ = buf.push_str(",\"input\":");
    if let Some(input) = status.front_panel.input {
        render_diag_front_panel_input_payload(buf, input);
    } else {
        let _ = buf.push_str("null");
    }
    let _ = buf.push('}');
}

fn render_diag_front_panel_input_payload<const N: usize>(
    buf: &mut String<N>,
    input: crate::net_types::FrontPanelInputDiagnosticSnapshot,
) {
    let _ = buf.push('{');
    json_field_u32(buf, "tca_input_raw", input.tca_input_raw as u32, true);
    let _ = buf.push_str("\"buttons\":{");
    json_field_bool(buf, "up", input.up, true);
    json_field_bool(buf, "down", input.down, true);
    json_field_bool(buf, "left", input.left, true);
    json_field_bool(buf, "right", input.right, true);
    json_field_bool(buf, "center", input.center, false);
    let _ = buf.push_str("},");
    json_field_bool(buf, "touch", input.touch, true);
    json_field_bool(buf, "touch_contact", input.touch_contact, true);
    json_field_bool(buf, "ctp_irq_low", input.ctp_irq_low, true);
    let _ = buf.push_str("\"cst816d\":{");
    json_field_u32(buf, "gesture_raw", input.cst816d_gesture_raw as u32, true);
    json_field_u32(buf, "finger_count", input.cst816d_finger_count as u32, true);
    json_field_u32(buf, "raw_x", input.cst816d_raw_x as u32, true);
    json_field_u32(buf, "raw_y", input.cst816d_raw_y as u32, true);
    let (mapped_x, mapped_y) = input
        .mapped_point
        .map_or((None, None), |(x, y)| (Some(x), Some(y)));
    json_field_opt_u16(buf, "mapped_x", mapped_x, true);
    json_field_opt_u16(buf, "mapped_y", mapped_y, false);
    let _ = buf.push_str("}}");
}

pub fn write_sse_event<const N: usize>(
    buf: &mut String<N>,
    event: &str,
    data_json: &str,
    event_id: Option<u32>,
) {
    buf.clear();
    if let Some(event_id) = event_id {
        let _ = write!(buf, "id: {}\n", event_id);
    }
    let _ = buf.push_str("event: ");
    let _ = buf.push_str(event);
    let _ = buf.push('\n');
    let _ = buf.push_str("data: ");
    let _ = buf.push_str(data_json);
    let _ = buf.push_str("\n\n");
}

pub fn write_json_string_escaped<const N: usize>(buf: &mut String<N>, input: &str) {
    for ch in input.chars() {
        match ch {
            '"' => {
                let _ = buf.push_str("\\\"");
            }
            '\\' => {
                let _ = buf.push_str("\\\\");
            }
            '\n' => {
                let _ = buf.push_str("\\n");
            }
            '\r' => {
                let _ = buf.push_str("\\r");
            }
            '\t' => {
                let _ = buf.push_str("\\t");
            }
            c if c < ' ' => {
                let _ = buf.push('?');
            }
            c => {
                let _ = buf.push(c);
            }
        }
    }
}

fn write_network_object<const N: usize>(buf: &mut String<N>, wifi: WifiSnapshot) {
    let _ = buf.push('{');
    write_network_object_fields(buf, wifi, false);
    let _ = buf.push('}');
}

fn write_network_object_fields<const N: usize>(
    buf: &mut String<N>,
    wifi: WifiSnapshot,
    trailing_comma: bool,
) {
    let _ = buf.push_str("\"state\":\"");
    let _ = buf.push_str(wifi.state.as_str());
    let _ = buf.push_str("\",");
    json_field_opt_ipv4(buf, "ipv4", wifi.ipv4, true);
    json_field_opt_ipv4(buf, "gateway", wifi.gateway, true);
    json_field_opt_ipv4(buf, "dns", wifi.dns, true);
    let _ = write!(
        buf,
        "\"is_static\":{}",
        if wifi.is_static { "true" } else { "false" }
    );
    if let Some(last_error) = wifi.last_error {
        let _ = buf.push_str(",\"last_error\":\"");
        let _ = buf.push_str(last_error.as_str());
        let _ = buf.push('"');
    } else {
        let _ = buf.push_str(",\"last_error\":null");
    }
    if let Some(rssi_dbm) = wifi.rssi_dbm {
        let _ = write!(buf, ",\"rssi_dbm\":{}", rssi_dbm);
    } else {
        let _ = buf.push_str(",\"rssi_dbm\":null");
    }
    if trailing_comma {
        let _ = buf.push(',');
    }
}

fn write_network_summary_object<const N: usize>(
    buf: &mut String<N>,
    state: &str,
    ipv4: Option<[u8; 4]>,
    last_error: Option<&str>,
    config_generation: Option<u32>,
) {
    let _ = buf.push('{');
    json_field_str(buf, "state", state, true);
    json_field_opt_ipv4(buf, "ipv4", ipv4, true);
    json_field_opt_str(buf, "last_error", last_error, true);
    json_field_opt_u32(buf, "config_generation", config_generation, false);
    let _ = buf.push('}');
}

fn write_string_array<const N: usize, const M: usize>(
    buf: &mut String<N>,
    key: &str,
    values: &[&str; M],
    trailing_comma: bool,
) {
    let _ = write!(buf, "\"{}\":[", key);
    for (index, value) in values.iter().enumerate() {
        if index != 0 {
            let _ = buf.push(',');
        }
        let _ = buf.push('"');
        write_json_string_escaped(buf, value);
        let _ = buf.push('"');
    }
    let _ = buf.push(']');
    if trailing_comma {
        let _ = buf.push(',');
    }
}

fn render_charge_control_summary_object_fields<const N: usize>(
    buf: &mut String<N>,
    charge_control: crate::net_types::ChargeControlSnapshot,
) {
    json_field_str(buf, "mode", charge_control.mode, true);
    json_field_bool(buf, "manual_active", charge_control.manual_active, true);
    json_field_bool(buf, "takeover", charge_control.takeover, true);
    json_field_bool(buf, "stop_inhibit", charge_control.stop_inhibit, true);
    json_field_str(
        buf,
        "last_stop_reason",
        charge_control.last_stop_reason,
        true,
    );
    json_field_str(
        buf,
        "requested_power_path",
        charge_control.requested_power_path,
        true,
    );
    json_field_opt_str(
        buf,
        "bound_power_path",
        charge_control.bound_power_path,
        true,
    );
    json_field_str(buf, "start_state", charge_control.start_state, true);
    json_field_u32_opt(
        buf,
        "output_power_w10",
        charge_control.output_power_w10,
        true,
    );
    json_field_bool(
        buf,
        "power_telemetry_fresh",
        charge_control.power_telemetry_fresh,
        false,
    );
}

fn render_charge_control_detail_object<const N: usize>(
    buf: &mut String<N>,
    detail: crate::net_types::ChargeControlDetailSnapshot,
) {
    buf.clear();
    let _ = buf.push_str("{\"summary\":{");
    render_charge_control_detail_summary_object_fields(buf, detail.summary);
    let _ = buf.push_str("},\"readiness\":{");
    render_charge_control_readiness_object_fields(buf, detail.readiness);
    let _ = buf.push_str("},\"telemetry\":{");
    render_charge_control_telemetry_object_fields(buf, detail.telemetry);
    let _ = buf.push_str("},\"evidence\":[");
    for index in 0..usize::from(detail.evidence_len) {
        if index != 0 {
            let _ = buf.push(',');
        }
        let _ = buf.push('{');
        render_charge_control_evidence_object_fields(buf, detail.evidence[index]);
        let _ = buf.push('}');
    }
    let _ = buf.push_str("]}");
}

fn render_charge_control_detail_summary_object_fields<const N: usize>(
    buf: &mut String<N>,
    charge_control: crate::net_types::ChargeControlSnapshot,
) {
    json_field_str(buf, "mode", charge_control.mode, true);
    json_field_bool(buf, "manual_active", charge_control.manual_active, true);
    json_field_bool(buf, "takeover", charge_control.takeover, true);
    json_field_bool(buf, "stop_inhibit", charge_control.stop_inhibit, true);
    json_field_str(
        buf,
        "last_stop_reason",
        charge_control.last_stop_reason,
        true,
    );
    json_field_opt_u16(
        buf,
        "remaining_minutes",
        charge_control.remaining_minutes,
        true,
    );
    json_field_bool(
        buf,
        "loop_override_active",
        charge_control.loop_override_active,
        false,
    );
}

fn render_charge_control_readiness_object_fields<const N: usize>(
    buf: &mut String<N>,
    readiness: crate::net_types::ChargeControlReadinessSnapshot,
) {
    json_field_str(buf, "state", readiness.state, true);
    json_field_str(buf, "action", readiness.action, true);
    let _ = buf.push_str("\"planned_path\":{");
    json_field_str(buf, "requested", readiness.planned_path.requested, true);
    json_field_opt_str(buf, "bound", readiness.planned_path.bound, true);
    json_field_opt_str(
        buf,
        "binding_reason",
        readiness.planned_path.binding_reason,
        false,
    );
    let _ = buf.push_str("},\"block\":");
    if let Some(block) = readiness.block {
        let _ = buf.push('{');
        json_field_str(buf, "code", block.code, true);
        json_field_str(buf, "message", block.message, false);
        let _ = buf.push('}');
    } else {
        let _ = buf.push_str("null");
    }
    let _ = buf.push_str(",\"loop_override\":{");
    json_field_bool(buf, "required", readiness.loop_override.required, true);
    json_field_bool(buf, "active", readiness.loop_override.active, true);
    write_string_array(
        buf,
        "allowed_guards",
        &readiness.loop_override.allowed_guards,
        false,
    );
    let _ = buf.push('}');
}

fn render_charge_control_telemetry_object_fields<const N: usize>(
    buf: &mut String<N>,
    telemetry: crate::net_types::ChargeControlTelemetrySnapshot,
) {
    json_field_str(buf, "input_source", telemetry.input_source, true);
    json_field_opt_u16(
        buf,
        "policy_target_ichg_ma",
        telemetry.policy_target_ichg_ma,
        true,
    );
    json_field_opt_i16(buf, "ibat_actual_ma", telemetry.ibat_actual_ma, true);
    json_field_u32(
        buf,
        "target_voltage_mv",
        telemetry.target_voltage_mv as u32,
        true,
    );
    json_field_opt_u16(buf, "iindpm_ma", telemetry.iindpm_ma, true);
    json_field_opt_u16(buf, "vindpm_mv", telemetry.vindpm_mv, true);
    json_field_u32_opt(buf, "output_power_w10", telemetry.output_power_w10, true);
    json_field_bool(
        buf,
        "power_telemetry_fresh",
        telemetry.power_telemetry_fresh,
        true,
    );
    json_field_opt_str(
        buf,
        "input_limit_summary",
        telemetry.input_limit_summary,
        true,
    );
    json_field_opt_str(
        buf,
        "output_limit_summary",
        telemetry.output_limit_summary,
        false,
    );
}

fn render_charge_control_evidence_object_fields<const N: usize>(
    buf: &mut String<N>,
    evidence: crate::net_types::ChargeControlEvidenceEntrySnapshot,
) {
    json_field_str(buf, "source", evidence.source, true);
    json_field_str(buf, "code", evidence.code, true);
    json_field_str(buf, "label", evidence.label, true);
    let _ = buf.push_str("\"value\":");
    match evidence.value {
        crate::net_types::ChargeControlEvidenceValueSnapshot::None => {
            let _ = buf.push_str("null");
        }
        crate::net_types::ChargeControlEvidenceValueSnapshot::Bool(value) => {
            let _ = buf.push_str(if value { "true" } else { "false" });
        }
        crate::net_types::ChargeControlEvidenceValueSnapshot::I32(value) => {
            let _ = write!(buf, "{}", value);
        }
        crate::net_types::ChargeControlEvidenceValueSnapshot::U16(value) => {
            let _ = write!(buf, "{}", value);
        }
        crate::net_types::ChargeControlEvidenceValueSnapshot::U32(value) => {
            let _ = write!(buf, "{}", value);
        }
        crate::net_types::ChargeControlEvidenceValueSnapshot::Str(value) => {
            let _ = buf.push('"');
            write_json_string_escaped(buf, value);
            let _ = buf.push('"');
        }
    }
}

fn json_field_str<const N: usize>(
    buf: &mut String<N>,
    key: &str,
    value: &str,
    trailing_comma: bool,
) {
    let _ = buf.push('"');
    let _ = buf.push_str(key);
    let _ = buf.push_str("\":\"");
    write_json_string_escaped(buf, value);
    let _ = buf.push('"');
    if trailing_comma {
        let _ = buf.push(',');
    }
}

fn json_field_opt_str<const N: usize>(
    buf: &mut String<N>,
    key: &str,
    value: Option<&str>,
    trailing_comma: bool,
) {
    let _ = buf.push('"');
    let _ = buf.push_str(key);
    let _ = buf.push_str("\":");
    if let Some(value) = value {
        let _ = buf.push('"');
        write_json_string_escaped(buf, value);
        let _ = buf.push('"');
    } else {
        let _ = buf.push_str("null");
    }
    if trailing_comma {
        let _ = buf.push(',');
    }
}

fn json_field_opt_bool<const N: usize>(
    buf: &mut String<N>,
    key: &str,
    value: Option<bool>,
    trailing_comma: bool,
) {
    let _ = buf.push('"');
    let _ = buf.push_str(key);
    let _ = buf.push_str("\":");
    match value {
        Some(true) => {
            let _ = buf.push_str("true");
        }
        Some(false) => {
            let _ = buf.push_str("false");
        }
        None => {
            let _ = buf.push_str("null");
        }
    }
    if trailing_comma {
        let _ = buf.push(',');
    }
}

fn json_field_bool<const N: usize>(
    buf: &mut String<N>,
    key: &str,
    value: bool,
    trailing_comma: bool,
) {
    let _ = buf.push('"');
    let _ = buf.push_str(key);
    let _ = buf.push_str("\":");
    let _ = buf.push_str(if value { "true" } else { "false" });
    if trailing_comma {
        let _ = buf.push(',');
    }
}

fn json_field_u32<const N: usize>(
    buf: &mut String<N>,
    key: &str,
    value: u32,
    trailing_comma: bool,
) {
    json_field_opt_num(buf, key, Some(value as i64), trailing_comma);
}

fn json_field_opt_u64<const N: usize>(
    buf: &mut String<N>,
    key: &str,
    value: Option<u64>,
    trailing_comma: bool,
) {
    let _ = buf.push('"');
    let _ = buf.push_str(key);
    let _ = buf.push_str("\":");
    if let Some(value) = value {
        let _ = write!(buf, "{}", value);
    } else {
        let _ = buf.push_str("null");
    }
    if trailing_comma {
        let _ = buf.push(',');
    }
}

fn json_field_u32_opt<const N: usize>(
    buf: &mut String<N>,
    key: &str,
    value: Option<u32>,
    trailing_comma: bool,
) {
    json_field_opt_num(buf, key, value.map(|value| value as i64), trailing_comma);
}

fn json_field_opt_u8<const N: usize>(
    buf: &mut String<N>,
    key: &str,
    value: Option<u8>,
    trailing_comma: bool,
) {
    json_field_opt_num(buf, key, value.map(|value| value as i64), trailing_comma);
}

fn json_field_opt_u16<const N: usize>(
    buf: &mut String<N>,
    key: &str,
    value: Option<u16>,
    trailing_comma: bool,
) {
    json_field_opt_num(buf, key, value.map(|value| value as i64), trailing_comma);
}

fn json_field_opt_u16_array<const N: usize>(
    buf: &mut String<N>,
    key: &str,
    value: [Option<u16>; 4],
    trailing_comma: bool,
) {
    let _ = write!(buf, "\"{}\":[", key);
    for (index, item) in value.iter().enumerate() {
        if index != 0 {
            let _ = buf.push(',');
        }
        if let Some(item) = item {
            let _ = write!(buf, "{}", item);
        } else {
            let _ = buf.push_str("null");
        }
    }
    let _ = buf.push(']');
    if trailing_comma {
        let _ = buf.push(',');
    }
}

fn json_field_opt_i16_array<const N: usize>(
    buf: &mut String<N>,
    key: &str,
    value: [Option<i16>; 4],
    trailing_comma: bool,
) {
    let _ = write!(buf, "\"{}\":[", key);
    for (index, item) in value.iter().enumerate() {
        if index != 0 {
            let _ = buf.push(',');
        }
        if let Some(item) = item {
            let _ = write!(buf, "{}", item);
        } else {
            let _ = buf.push_str("null");
        }
    }
    let _ = buf.push(']');
    if trailing_comma {
        let _ = buf.push(',');
    }
}

fn json_field_opt_u8_array<const N: usize>(
    buf: &mut String<N>,
    key: &str,
    value: Option<&[u8]>,
    trailing_comma: bool,
) {
    let _ = write!(buf, "\"{}\":", key);
    if let Some(values) = value {
        let _ = buf.push('[');
        for (index, item) in values.iter().enumerate() {
            if index != 0 {
                let _ = buf.push(',');
            }
            let _ = write!(buf, "{}", item);
        }
        let _ = buf.push(']');
    } else {
        let _ = buf.push_str("null");
    }
    if trailing_comma {
        let _ = buf.push(',');
    }
}

fn json_field_opt_u32<const N: usize>(
    buf: &mut String<N>,
    key: &str,
    value: Option<u32>,
    trailing_comma: bool,
) {
    json_field_opt_num(buf, key, value.map(|value| value as i64), trailing_comma);
}

fn json_field_opt_i16<const N: usize>(
    buf: &mut String<N>,
    key: &str,
    value: Option<i16>,
    trailing_comma: bool,
) {
    json_field_opt_num(buf, key, value.map(|value| value as i64), trailing_comma);
}

fn json_field_opt_i32<const N: usize>(
    buf: &mut String<N>,
    key: &str,
    value: Option<i32>,
    trailing_comma: bool,
) {
    json_field_opt_num(buf, key, value.map(|value| value as i64), trailing_comma);
}

fn json_field_opt_num<const N: usize>(
    buf: &mut String<N>,
    key: &str,
    value: Option<i64>,
    trailing_comma: bool,
) {
    let _ = buf.push('"');
    let _ = buf.push_str(key);
    let _ = buf.push_str("\":");
    if let Some(value) = value {
        let _ = write!(buf, "{}", value);
    } else {
        let _ = buf.push_str("null");
    }
    if trailing_comma {
        let _ = buf.push(',');
    }
}

fn json_field_opt_ipv4<const N: usize>(
    buf: &mut String<N>,
    key: &str,
    value: Option<[u8; 4]>,
    trailing_comma: bool,
) {
    let _ = buf.push('"');
    let _ = buf.push_str(key);
    let _ = buf.push_str("\":");
    if let Some(value) = value {
        let _ = buf.push('"');
        let mut addr = String::<16>::new();
        format_ipv4(&mut addr, value);
        let _ = buf.push_str(addr.as_str());
        let _ = buf.push('"');
    } else {
        let _ = buf.push_str("null");
    }
    if trailing_comma {
        let _ = buf.push(',');
    }
}

#[cfg(test)]
mod tests {
    use super::{
        accepts_event_stream, render_compact_status_json, render_diag_snapshot_json,
        render_identity_json, render_settings_json, render_status_json,
        render_status_json_with_device_id, write_error_body, write_sse_event, BuildInfo,
    };
    use crate::{
        mdns_wire::derive_device_identity,
        net_types::{
            DerivedPowerSnapshot, DeviceSettingsSnapshot, FrontPanelInputDiagnosticSnapshot,
            ManualChargeSettingsSnapshot, NetworkUiSummary, TpsEnableInterlockSnapshot,
            UpsStatusSnapshot, WifiConnectionState, WifiSettingsSnapshot, WifiSnapshot,
        },
    };
    use heapless::String;
    use serde_json::Value;

    #[test]
    fn event_stream_accept_parser_is_case_insensitive() {
        assert!(accepts_event_stream("application/json, text/event-stream"));
        assert!(accepts_event_stream("TEXT/EVENT-STREAM"));
        assert!(!accepts_event_stream("application/json"));
    }

    #[test]
    fn error_body_uses_shared_envelope() {
        let mut body = String::<256>::new();
        write_error_body(&mut body, "unavailable", "wifi down", true, None);
        assert_eq!(
            body.as_str(),
            r#"{"error":{"code":"unavailable","message":"wifi down","retryable":true,"details":null}}"#
        );
    }

    #[test]
    fn identity_json_includes_capabilities_and_network_state() {
        let mut body = String::<1024>::new();
        render_identity_json(
            &mut body,
            &derive_device_identity([0x30, 0xae, 0xa4, 0x12, 0x34, 0x56]),
            WifiSnapshot {
                state: WifiConnectionState::Connected,
                config_generation: Some(7),
                ipv4: Some([192, 168, 31, 15]),
                gateway: Some([192, 168, 31, 1]),
                dns: Some([1, 1, 1, 1]),
                is_static: false,
                last_error: None,
                rssi_dbm: Some(-48),
                mac: Some([0x30, 0xae, 0xa4, 0x12, 0x34, 0x56]),
            },
            BuildInfo {
                package_version: "0.1.0",
                build_profile: "release",
                build_id: "abc",
                git_sha: "deadbee",
                src_hash: "1234",
                git_dirty: "clean",
                features: "web_serial",
            },
        );
        assert!(body
            .as_str()
            .contains("\"device_id\":\"mains-aegis-123456\""));
        assert!(body.as_str().contains("\"dns_sd\":true"));
        assert!(body.as_str().contains("\"ipv4\":\"192.168.31.15\""));
        assert!(body.as_str().contains(
            "\"hardware_capabilities\":{\"output_profile\":\"12v\",\"rated_vout_mv\":12000}"
        ));
        let parsed =
            serde_json::from_str::<Value>(body.as_str()).expect("identity JSON should be valid");
        assert_eq!(
            parsed["hardware_capabilities"]["output_profile"].as_str(),
            Some("12v")
        );
        assert_eq!(
            parsed["hardware_capabilities"]["rated_vout_mv"].as_u64(),
            Some(12_000)
        );
    }

    #[test]
    fn status_json_keeps_network_summary() {
        // Matches HTTP_RESPONSE_BODY_CAP; the full status must fit with the network tail.
        let mut body = String::<3072>::new();
        let mut status = UpsStatusSnapshot::empty();
        status.mode = "backup";
        status.host_power_profile = Some("power_saver");
        status.input_source = "dcin";
        status.input_pressure_state = "limited";
        status.input_pressure_score_pct = Some(88);
        status.input_pressure_reason = Some("vindpm");
        status.tps_total_iout_ma = Some(128);
        status.tps_limit_threshold_ma = Some(100);
        status.input_vin_baseline_mv = Some(19_400);
        status.input_vin_drop_mv = Some(920);
        status.assist_power_stage = Some("assist_rated");
        status.assist_target_vout_mv = Some(12_000);
        status.charger_policy_target_ichg_ma = Some(300);
        status.charger_limit_active = Some(true);
        status.charger_limit_reason = Some("pressure_vindpm");
        status.charger_limit_threshold_ma = Some(100);
        status.charger_detail_status = Some("LIMIT");
        status.battery_cell_mv = [Some(3812), Some(3817), Some(3809), Some(3822)];
        status.battery_cell_delta_mv = Some(13);
        status.battery_balance_enabled = Some(true);
        status.battery_balance_cfg_match = Some(true);
        status.battery_balance_active = Some(true);
        status.battery_balance_mask = Some(0b1010);
        status.battery_balance_cell = None;
        status.battery_balance_min_start_delta_mv = Some(3);
        status.battery_remaining_capacity_mah = Some(2_750);
        status.battery_full_charge_capacity_mah = Some(5_000);
        status.battery_energy_mwh = Some(41_000);
        status.battery_full_capacity_mwh = Some(76_000);
        status.battery_cell_temp_c = [Some(31), Some(32), Some(30), Some(33)];
        status.battery_charge_fet_on = Some(false);
        status.battery_discharge_fet_on = Some(true);
        status.battery_precharge_fet_on = Some(false);
        status.network = NetworkUiSummary::from_wifi(WifiSnapshot {
            state: WifiConnectionState::Error,
            config_generation: Some(7),
            ipv4: None,
            gateway: None,
            dns: None,
            is_static: false,
            last_error: crate::net_types::WifiErrorKind::LinkLost.into(),
            rssi_dbm: None,
            mac: None,
        });
        status.charge_control = crate::net_types::ChargeControlSnapshot {
            mode: "manual",
            manual_active: true,
            takeover: true,
            stop_inhibit: false,
            last_stop_reason: "timer_expired",
            remaining_minutes: Some(360),
            requested_power_path: "auto",
            bound_power_path: Some("usbc"),
            binding_reason: Some("usb_pd_high_power"),
            start_state: "ready",
            start_block_reason: None,
            loop_confirmation_required: false,
            loop_override_active: false,
            output_power_w10: Some(u32::MAX),
            power_telemetry_fresh: true,
        };
        render_status_json(&mut body, status);
        assert!(body.as_str().contains("\"mode\":\"backup\""));
        assert!(body.as_str().contains("\"config_generation\":7"));
        assert!(body.as_str().contains("\"output_power_w10\":4294967295"));
        assert!(body.len() < body.capacity());
        assert!(body
            .as_str()
            .contains("\"host\":{\"power_profile\":\"power_saver\"}"));
        assert!(body.as_str().contains("\"source\":\"dcin\""));
        assert!(body.as_str().contains("\"pressure_state\":\"limited\""));
        assert!(body.as_str().contains("\"pressure_score_pct\":88"));
        assert!(body.as_str().contains("\"pressure_reason\":\"vindpm\""));
        assert!(body.as_str().contains("\"tps_total_iout_ma\":128"));
        assert!(body.as_str().contains("\"tps_limit_threshold_ma\":100"));
        assert!(body.as_str().contains("\"vin_baseline_mv\":19400"));
        assert!(body.as_str().contains("\"vin_drop_mv\":920"));
        assert!(body
            .as_str()
            .contains("\"assist_power_stage\":\"assist_rated\""));
        assert!(body.as_str().contains("\"assist_target_vout_mv\":12000"));
        assert!(body.as_str().contains("\"policy_target_ichg_ma\":300"));
        assert!(body.as_str().contains("\"limit_active\":true"));
        assert!(body
            .as_str()
            .contains("\"limit_reason\":\"pressure_vindpm\""));
        assert!(body.as_str().contains("\"limit_threshold_ma\":100"));
        assert!(body.as_str().contains("\"detail_status\":\"LIMIT\""));
        assert!(body.as_str().contains("\"cell_mv\":[3812,3817,3809,3822]"));
        assert!(body.as_str().contains("\"cell_delta_mv\":13"));
        assert!(body.as_str().contains("\"balance_enabled\":true"));
        assert!(body.as_str().contains("\"balance_cfg_match\":true"));
        assert!(body.as_str().contains("\"balance_active\":true"));
        assert!(body.as_str().contains("\"balance_mask\":10"));
        assert!(body.as_str().contains("\"balance_min_start_delta_mv\":3"));
        assert!(body.as_str().contains("\"remaining_capacity_mah\":2750"));
        assert!(body.as_str().contains("\"full_charge_capacity_mah\":5000"));
        assert!(body.as_str().contains("\"energy_mwh\":41000"));
        assert!(body.as_str().contains("\"full_capacity_mwh\":76000"));
        assert!(body.as_str().contains("\"cell_temp_c\":[31,32,30,33]"));
        assert!(body.as_str().contains("\"charge_fet_on\":false"));
        render_status_json_with_device_id(&mut body, status, Some("mains-aegis-123456"));
        assert!(body
            .as_str()
            .starts_with("{\"device_id\":\"mains-aegis-123456\","));
        assert!(body.as_str().contains("\"discharge_fet_on\":true"));
        assert!(body.as_str().contains("\"precharge_fet_on\":false"));
        assert!(body.as_str().contains("\"last_error\":\"link_lost\""));
        // A full status must fit the response buffer without truncation.
        assert!(
            body.len() < body.capacity(),
            "status JSON must fit the response buffer"
        );
        let parsed =
            serde_json::from_str::<Value>(body.as_str()).expect("status JSON should be valid");
        assert_eq!(parsed["network"]["last_error"].as_str(), Some("link_lost"));
        assert_eq!(parsed["network"]["config_generation"].as_u64(), Some(7));
    }

    #[test]
    fn compact_status_json_keeps_hil_observation_fields() {
        let mut body = String::<4096>::new();
        let mut status = UpsStatusSnapshot::empty();
        status.mode = "supplement";
        status.input_source = "dcin";
        status.mains_present = Some(true);
        status.vin_vbus_mv = Some(11_920);
        status.vin_iin_ma = Some(2_900);
        status.tps_total_iout_ma = Some(840);
        status.input_vin_baseline_mv = Some(12_020);
        status.input_vin_drop_mv = Some(100);
        status.assist_power_stage = Some("assist_low");
        status.assist_target_vout_mv = Some(11_400);
        status.out_a_vbus_mv = Some(11_380);
        status.out_b_vbus_mv = Some(11_390);
        status.charger_allow_charge = Some(true);
        status.charger_limit_reason = Some("none");
        status.battery_current_ma = Some(-720);
        status.battery_cell_mv = [Some(3812), Some(3817), Some(3809), Some(3822)];
        status.network = NetworkUiSummary::from_wifi(WifiSnapshot {
            state: WifiConnectionState::Error,
            config_generation: Some(7),
            ipv4: None,
            gateway: None,
            dns: None,
            is_static: false,
            last_error: crate::net_types::WifiErrorKind::LinkLost.into(),
            rssi_dbm: None,
            mac: None,
        });

        render_compact_status_json(&mut body, status);

        serde_json::from_str::<Value>(body.as_str())
            .unwrap_or_else(|error| panic!("compact status JSON should be valid: {error}: {body}"));
        assert!(body.len() < body.capacity());
        assert!(body.as_str().contains("\"mode\":\"supplement\""));
        assert!(body.as_str().contains("\"host\":{\"power_profile\":null}"));
        assert!(body.as_str().contains("\"vin_vbus_mv\":11920"));
        assert!(body.as_str().contains("\"vin_iin_ma\":2900"));
        assert!(body.as_str().contains("\"tps_total_iout_ma\":840"));
        assert!(body.as_str().contains("\"vin_baseline_mv\":12020"));
        assert!(body.as_str().contains("\"vin_drop_mv\":100"));
        assert!(body
            .as_str()
            .contains("\"assist_power_stage\":\"assist_low\""));
        assert!(body.as_str().contains("\"assist_target_vout_mv\":11400"));
        assert!(body.as_str().contains("\"vbus_mv\":11380"));
        assert!(body.as_str().contains("\"current_ma\":-720"));
        assert!(!body.as_str().contains("\"cell_mv\""));
        assert!(!body.as_str().contains("\"network\""));
        assert!(body.as_str().contains("\"boot\":{"));
        assert!(body.as_str().contains("\"reset_cause\":"));
        assert!(body.as_str().contains("\"safe_mode_reason\":\"none\""));
        assert!(body.as_str().contains("\"active_slot\":\"single_image\""));
        assert!(body
            .as_str()
            .contains("\"confirmation_state\":\"unsupported_layout\""));
        assert!(body.as_str().contains("\"rollback_capable\":false"));
        assert!(body
            .as_str()
            .contains("\"rollback_blocker\":\"missing_rollback_bootloader_otadata_ota_slots\""));
    }

    #[test]
    fn diag_runtime_exposes_tps_enable_interlock_without_claiming_a_tps_en_pin_read() {
        let mut body = String::<8192>::new();
        let mut diag = DerivedPowerSnapshot::empty();
        diag.hardware.tps_enable_interlock = TpsEnableInterlockSnapshot {
            therm_kill_n_low: true,
            mcu_drive_low: true,
            tps_en_effective_inhibit: true,
            source: "mcu_i2c_retry_exhausted",
            asserted_at_ms: Some(123),
            last_release_at_ms: None,
            failure_channel: Some("out_a"),
            failure_stage: Some("status"),
            failure_code: Some("i2c_nack"),
        };

        render_diag_snapshot_json(&mut body, &[], UpsStatusSnapshot::empty(), diag);

        let value: Value = serde_json::from_str(body.as_str()).expect("valid diagnostic JSON");
        let interlock = &value["packages"]["mcu.runtime"]["payload"]["tps_enable_interlock"];
        assert_eq!(interlock["therm_kill_n_low"], true);
        assert_eq!(interlock["mcu_drive_low"], true);
        assert_eq!(interlock["tps_en_effective_inhibit"], true);
        assert_eq!(interlock["source"], "mcu_i2c_retry_exhausted");
        assert_eq!(interlock["asserted_at_ms"], 123);
        assert_eq!(interlock["failure_channel"], "out_a");
        assert!(
            !interlock
                .as_object()
                .expect("interlock object")
                .contains_key("tps_en_level"),
            "TPS_EN is inferred from THERM_KILL_N, not read from a nonexistent GPIO"
        );
    }

    #[test]
    fn front_panel_diag_payload_exposes_cached_input_without_status_leakage() {
        let mut body = String::<8192>::new();
        let mut package = String::<32>::new();
        package.push_str("front_panel.io").unwrap();
        let packages = [package];
        let mut status = UpsStatusSnapshot::empty();
        status.front_panel.input = Some(FrontPanelInputDiagnosticSnapshot {
            tca_input_raw: 0xf0,
            up: true,
            down: false,
            left: false,
            right: false,
            center: false,
            touch: false,
            touch_contact: false,
            ctp_irq_low: false,
            cst816d_gesture_raw: 0x01,
            cst816d_finger_count: 0,
            cst816d_raw_x: 123,
            cst816d_raw_y: 456,
            mapped_point: None,
        });

        render_diag_snapshot_json(&mut body, &packages, status, DerivedPowerSnapshot::empty());
        let diag: Value = serde_json::from_str(body.as_str()).expect("valid diagnostic JSON");
        let input = &diag["packages"]["front_panel.io"]["payload"]["input"];
        assert_eq!(diag["packages"]["front_panel.io"]["source"], "status_cache");
        assert_eq!(input["tca_input_raw"], 240);
        assert_eq!(input["buttons"]["up"], true);
        assert_eq!(input["cst816d"]["gesture_raw"], 1);
        assert_eq!(input["cst816d"]["raw_x"], 123);
        assert_eq!(input["cst816d"]["mapped_x"], Value::Null);

        let mut status_body = String::<4096>::new();
        render_status_json(&mut status_body, status);
        let status_json: Value =
            serde_json::from_str(status_body.as_str()).expect("valid status JSON");
        assert!(!status_json["front_panel"]
            .as_object()
            .expect("front_panel object")
            .contains_key("input"));
    }

    #[test]
    fn sse_frame_contains_event_and_data_lines() {
        let mut frame = String::<256>::new();
        write_sse_event(&mut frame, "status", r#"{"ok":true}"#, Some(7));
        assert_eq!(
            frame.as_str(),
            "id: 7\nevent: status\ndata: {\"ok\":true}\n\n"
        );
    }

    #[test]
    fn settings_json_redacts_psk_and_exposes_manual_charge() {
        let mut body = String::<3072>::new();
        let mut ssid = String::<32>::new();
        ssid.push_str("LabNet").unwrap();
        render_settings_json(
            &mut body,
            &DeviceSettingsSnapshot {
                wifi: WifiSettingsSnapshot {
                    configured: true,
                    ssid: Some(ssid),
                },
                log_level: "debug",
                manual_charge: ManualChargeSettingsSnapshot {
                    target: "rsoc_80",
                    speed: "ma_500",
                    timer_h: 2,
                    power_path: "auto",
                },
                ..DeviceSettingsSnapshot::defaults()
            },
        );
        let value: serde_json::Value = serde_json::from_str(body.as_str())
            .expect("settings JSON should fit the production buffer and remain valid JSON");
        assert!(body.as_str().contains("\"configured\":true"));
        assert!(body.as_str().contains("\"ssid\":\"LabNet\""));
        assert!(body.as_str().contains("\"log_level\":\"debug\""));
        assert!(body.as_str().contains("\"target\":\"rsoc_80\""));
        assert!(body.as_str().contains("\"advanced_power\":{"));
        assert!(body.as_str().contains("\"advanced_power_capabilities\":{"));
        assert!(!body.as_str().contains("psk"));
        assert_eq!(value["wifi"]["ssid"], "LabNet");
        assert_eq!(value["manual_charge"]["target"], "rsoc_80");
        assert!(value.get("advanced_power").is_some());
        assert!(value.get("advanced_power_capabilities").is_some());
    }
}
