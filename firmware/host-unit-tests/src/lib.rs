#![allow(dead_code)]

#[cfg(all(
    not(feature = "no-pps"),
    not(any(
        not(feature = "no-pd-sink-5v"),
        not(feature = "no-pd-sink-9v"),
        not(feature = "no-pd-sink-12v"),
        not(feature = "no-pd-sink-15v"),
        not(feature = "no-pd-sink-20v"),
    ))
))]
compile_error!(
    "PPS requires at least one enabled fixed PDO; clear at least one no-pd-sink-* feature"
);

extern crate self as mains_aegis_firmware;

#[no_mangle]
pub extern "Rust" fn _defmt_acquire() {}

#[no_mangle]
pub extern "Rust" fn _defmt_release() {}

#[no_mangle]
pub extern "Rust" fn _defmt_write(_bytes: &[u8]) {}

#[no_mangle]
pub extern "Rust" fn _defmt_timestamp(_fmt: defmt::Formatter<'_>) {}

#[no_mangle]
pub extern "Rust" fn _defmt_flush() {}

pub mod time {
    pub use std::time::{Duration, Instant};
}

pub mod ina3221 {
    pub use ina3221_async::*;
}

pub mod cst816d {
    pub use cst816d::*;
}

#[path = "../../src/bq25792.rs"]
pub mod bq25792;

#[path = "../../src/bq40z50.rs"]
pub mod bq40z50;

#[path = "../../src/charge_temperature.rs"]
pub mod charge_temperature;

#[path = "../../src/boot_recovery.rs"]
pub mod boot_recovery;

#[path = "../../src/display_pipeline.rs"]
pub mod display_pipeline;

#[path = "../../src/display_power.rs"]
pub mod display_power;

#[path = "../../src/fan.rs"]
pub mod fan;

#[path = "../../src/output_protection.rs"]
pub mod output_protection;

#[path = "../../src/output_state.rs"]
pub mod output_state;

#[path = "../../src/output_retry.rs"]
pub mod output_retry;

#[path = "../../src/tmp112.rs"]
pub mod tmp112;

#[path = "../../src/audio.rs"]
pub mod audio;

#[path = "../../src/active_alerts.rs"]
pub mod active_alerts;

#[path = "../../src/front_panel_scene.rs"]
pub mod front_panel_scene;

#[path = "../../src/front_panel_logic.rs"]
pub mod front_panel_logic;

#[path = "../../src/net_types.rs"]
pub mod net_types;

#[path = "../../src/mdns_wire.rs"]
pub mod mdns_wire;

#[path = "../../src/net_contract.rs"]
pub mod net_contract;

#[path = "../../src/net_logic.rs"]
pub mod net_logic;

#[path = "../../src/net_bridge.rs"]
pub mod net_bridge;

#[path = "../../src/usb_cdc_protocol.rs"]
pub mod usb_cdc_protocol;

#[path = "../../build_support/wifi_env.rs"]
pub mod wifi_env;

#[cfg(test)]
pub mod output_tps55288 {
    use core::convert::Infallible;
    use std::collections::BTreeMap;
    use std::vec::Vec;

    use embedded_hal::i2c::{ErrorType, I2c, Operation};
    use tps55288::registers::addr;
    use tps55288::Tps55288;

    #[derive(Default)]
    struct RecordingI2c {
        regs: BTreeMap<u8, u8>,
        writes: Vec<Vec<u8>>,
        reads: Vec<u8>,
    }

    impl RecordingI2c {
        fn with_regs(regs: &[(u8, u8)]) -> Self {
            Self {
                regs: regs.iter().copied().collect(),
                writes: Vec::new(),
                reads: Vec::new(),
            }
        }
    }

    impl ErrorType for RecordingI2c {
        type Error = Infallible;
    }

    impl I2c for RecordingI2c {
        fn transaction(
            &mut self,
            _address: u8,
            operations: &mut [Operation<'_>],
        ) -> Result<(), Self::Error> {
            let mut last_reg = None;
            for operation in operations {
                match operation {
                    Operation::Read(buffer) => {
                        let reg = last_reg.unwrap_or_default();
                        self.reads.push(reg);
                        for (idx, byte) in buffer.iter_mut().enumerate() {
                            *byte = *self.regs.get(&reg.saturating_add(idx as u8)).unwrap_or(&0);
                        }
                    }
                    Operation::Write(bytes) => {
                        self.writes.push(bytes.to_vec());
                        if let Some((&reg, payload)) = bytes.split_first() {
                            last_reg = Some(reg);
                            for (idx, value) in payload.iter().copied().enumerate() {
                                self.regs.insert(reg.saturating_add(idx as u8), value);
                            }
                        }
                    }
                }
            }
            Ok(())
        }
    }

    fn apply_runtime_target_trim(i2c: &mut RecordingI2c, target_vout_mv: u16) {
        // Mirrors firmware runtime behavior in output::tps55288::set_vout_only():
        // update only the VOUT reference, without re-running bring-up.
        let mut tps = Tps55288::with_address(i2c, 0x74);
        tps.set_vout_mv(target_vout_mv).unwrap();
    }

    fn apply_full_configure(i2c: &mut RecordingI2c, target_vout_mv: u16, ilimit_ma: u16) {
        let mut tps = Tps55288::with_address(i2c, 0x74);
        tps.disable_output().unwrap();
        tps.init().unwrap();
        tps.set_vout_mv(target_vout_mv).unwrap();
        tps.set_ilim_ma(ilimit_ma, true).unwrap();
        tps.enable_output().unwrap();
    }

    #[test]
    fn runtime_vout_update_writes_ref_only_without_mode_or_init_sequence() {
        let mut i2c = RecordingI2c::with_regs(&[
            (0x00, 0x00),
            (0x01, 0x00),
            (0x02, 0x80),
            (0x03, 0x00),
            (0x04, 0x03),
            (0x05, 0xe0),
            (0x06, 0x8d),
        ]);

        apply_runtime_target_trim(&mut i2c, 10_800);

        assert!(
            i2c.reads.is_empty(),
            "runtime update must not read MODE/OE first"
        );
        assert_eq!(
            i2c.writes.len(),
            1,
            "runtime update must be a single REF burst"
        );
        assert_eq!(
            i2c.writes[0][0],
            addr::REF0,
            "runtime update must start at REF0"
        );
        assert_eq!(
            i2c.writes[0].len(),
            3,
            "runtime update must write REF0/REF1 only"
        );
        assert_eq!(
            i2c.regs.get(&0x06).copied(),
            Some(0x8d),
            "MODE/OE must stay untouched"
        );
        assert_eq!(
            i2c.regs.get(&0x02).copied(),
            Some(0x80),
            "ILIM must stay untouched"
        );
        assert_eq!(
            i2c.regs.get(&0x03).copied(),
            Some(0x00),
            "slew config must stay untouched"
        );
        assert_eq!(
            i2c.regs.get(&0x04).copied(),
            Some(0x03),
            "feedback config must stay untouched"
        );
        assert_eq!(
            i2c.regs.get(&0x05).copied(),
            Some(0xe0),
            "cable-comp config must stay untouched"
        );
    }

    #[test]
    fn runtime_vout_trim_down_and_restore_only_touches_ref_registers() {
        let mut i2c = RecordingI2c::with_regs(&[
            (0x00, 0x00),
            (0x01, 0x00),
            (0x02, 0x80),
            (0x03, 0x00),
            (0x04, 0x03),
            (0x05, 0xe0),
            (0x06, 0x8d),
        ]);

        apply_runtime_target_trim(&mut i2c, 10_780);
        apply_runtime_target_trim(&mut i2c, 10_800);

        assert!(
            i2c.reads.is_empty(),
            "runtime trims must not read MODE/OE first"
        );
        assert_eq!(i2c.writes.len(), 2, "each trim must be a single REF burst");
        for write in &i2c.writes {
            assert_eq!(write[0], addr::REF0, "runtime trim must start at REF0");
            assert_eq!(write.len(), 3, "runtime trim must write REF0/REF1 only");
        }
        assert_eq!(
            i2c.regs.get(&0x06).copied(),
            Some(0x8d),
            "MODE/OE must stay untouched"
        );
        assert_eq!(
            i2c.regs.get(&0x02).copied(),
            Some(0x80),
            "ILIM must stay untouched"
        );
        assert_eq!(
            i2c.regs.get(&0x03).copied(),
            Some(0x00),
            "slew config must stay untouched"
        );
        assert_eq!(
            i2c.regs.get(&0x04).copied(),
            Some(0x03),
            "feedback config must stay untouched"
        );
        assert_eq!(
            i2c.regs.get(&0x05).copied(),
            Some(0xe0),
            "cable-comp config must stay untouched"
        );
    }

    #[test]
    fn full_configure_reads_and_writes_mode_ilim_and_ref_unlike_runtime_trim() {
        let mut i2c = RecordingI2c::with_regs(&[
            (0x00, 0x00),
            (0x01, 0x00),
            (0x02, 0x80),
            (0x03, 0x00),
            (0x04, 0x03),
            (0x05, 0xe0),
            (0x06, 0x8d),
        ]);

        apply_full_configure(&mut i2c, 12_000, 3_500);

        assert!(
            !i2c.reads.is_empty(),
            "full configure must read MODE/OE and therefore differs from runtime trim"
        );
        assert!(
            i2c.writes.len() > 1,
            "full configure must touch more than the REF registers"
        );
        assert!(
            i2c.writes.iter().any(|write| write[0] == addr::IOUT_LIMIT),
            "full configure must program ILIM"
        );
        assert!(
            i2c.writes.iter().any(|write| write[0] == addr::MODE),
            "full configure must touch MODE/OE"
        );
        assert!(
            i2c.writes.iter().any(|write| write[0] == addr::REF0),
            "full configure still writes REF registers as part of bring-up"
        );
    }
}

pub mod usb_pd;

pub mod output {
    use crate::bq40z50;
    use crate::front_panel_scene::UpsMode;
    use crate::output_state::OutputGateReason;

    const CHARGER_INPUT_IBUS_MAX_MA: i16 = 5_000;
    const CHARGER_INPUT_VBUS_MAX_MV: u16 = 30_000;
    const VIN_MAINS_PRESENT_THRESHOLD_MV: u16 = 3_000;
    const VIN_MAINS_LATCH_FAILURE_LIMIT: u8 = 2;
    const CHARGER_INPUT_POWER_ANOMALY_W10: u32 = 2_000;

    #[derive(Clone, Copy, PartialEq, Eq)]
    pub struct OutputRuntimeState {
        requested_outputs: pure::EnabledOutputs,
        active_outputs: pure::EnabledOutputs,
        recoverable_outputs: pure::EnabledOutputs,
        gate_reason: OutputGateReason,
    }

    impl OutputRuntimeState {
        pub const fn new(
            requested_outputs: pure::EnabledOutputs,
            active_outputs: pure::EnabledOutputs,
            recoverable_outputs: pure::EnabledOutputs,
            gate_reason: OutputGateReason,
        ) -> Self {
            Self {
                requested_outputs,
                active_outputs,
                recoverable_outputs,
                gate_reason,
            }
        }
    }

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub enum AudioChargePhase {
        Unknown,
        NotCharging,
        Charging,
        Completed,
    }

    impl Default for AudioChargePhase {
        fn default() -> Self {
            Self::Unknown
        }
    }

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub enum AudioBatteryLowState {
        Unknown,
        Inactive,
        WithMains,
        NoMains,
    }

    impl Default for AudioBatteryLowState {
        fn default() -> Self {
            Self::Unknown
        }
    }

    #[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
    pub enum AudioMainsSource {
        #[default]
        Unknown,
        Vin,
        AggregateInputPresent,
    }

    #[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
    pub struct StableMainsState {
        present: Option<bool>,
        source: AudioMainsSource,
    }

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    pub enum ChargerInputSampleIssue {
        AdcNotReady,
        VbusMissing,
        VbusOutOfRange,
        IbusMissing,
        IbusOutOfRange,
    }

    impl ChargerInputSampleIssue {
        pub const fn as_str(self) -> &'static str {
            match self {
                Self::AdcNotReady => "adc_not_ready",
                Self::VbusMissing => "vbus_missing",
                Self::VbusOutOfRange => "vbus_out_of_range",
                Self::IbusMissing => "ibus_missing",
                Self::IbusOutOfRange => "ibus_out_of_range",
            }
        }
    }

    #[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
    pub struct ChargerInputPowerSample {
        raw_vbus_mv: Option<u16>,
        raw_ibus_ma: Option<i16>,
        ui_vbus_mv: Option<u16>,
        ui_ibus_ma: Option<i32>,
        raw_power_w10: Option<u32>,
        issue: Option<ChargerInputSampleIssue>,
    }

    #[derive(Clone, Copy)]
    pub struct Bq40z50Snapshot {
        battery_mode: u16,
        temp_k_x10: u16,
        vpack_mv: u16,
        current_ma: i16,
        rsoc_pct: u16,
        remcap: u16,
        fcc: u16,
        batt_status: u16,
        op_status: Option<u32>,
        da_status2: Option<bq40z50::DaStatus2>,
        filter_capacity: Option<bq40z50::FilterCapacity>,
        balance_config: Option<bq40z50::BalanceConfig>,
        afe_register: Option<bq40z50::AfeRegister>,
        cell_mv: [u16; 4],
    }

    fn normalize_charger_input_power_sample(
        input_present: bool,
        adc_ready: bool,
        raw_vbus_mv: Option<u16>,
        raw_ibus_ma: Option<i16>,
    ) -> ChargerInputPowerSample {
        let raw_power_w10 = match (raw_vbus_mv, raw_ibus_ma) {
            (Some(vbus_mv), Some(ibus_ma)) => {
                Some((vbus_mv as u32 * ibus_ma.unsigned_abs() as u32) / 100_000)
            }
            _ => None,
        };

        let mut sample = ChargerInputPowerSample {
            raw_vbus_mv,
            raw_ibus_ma,
            ui_vbus_mv: None,
            ui_ibus_ma: None,
            raw_power_w10,
            issue: None,
        };

        if !input_present {
            return sample;
        }

        if !adc_ready {
            sample.issue = Some(ChargerInputSampleIssue::AdcNotReady);
            return sample;
        }

        let vbus_mv = match raw_vbus_mv {
            Some(vbus_mv) if vbus_mv <= CHARGER_INPUT_VBUS_MAX_MV => vbus_mv,
            Some(_) => {
                sample.issue = Some(ChargerInputSampleIssue::VbusOutOfRange);
                return sample;
            }
            None => {
                sample.issue = Some(ChargerInputSampleIssue::VbusMissing);
                return sample;
            }
        };

        let ibus_ma = match raw_ibus_ma {
            Some(ibus_ma)
                if ibus_ma >= -CHARGER_INPUT_IBUS_MAX_MA
                    && ibus_ma <= CHARGER_INPUT_IBUS_MAX_MA =>
            {
                ibus_ma
            }
            Some(_) => {
                sample.issue = Some(ChargerInputSampleIssue::IbusOutOfRange);
                return sample;
            }
            None => {
                sample.issue = Some(ChargerInputSampleIssue::IbusMissing);
                return sample;
            }
        };

        sample.ui_vbus_mv = Some(vbus_mv);
        sample.ui_ibus_ma = Some(if ibus_ma <= 0 { 0 } else { i32::from(ibus_ma) });
        sample
    }

    fn mains_present_from_vin(vin_vbus_mv: Option<u16>) -> Option<bool> {
        vin_vbus_mv.map(|mv| mv >= VIN_MAINS_PRESENT_THRESHOLD_MV)
    }

    fn stable_mains_present(
        vin_mains_present: Option<bool>,
        vin_vbus_mv: Option<u16>,
        charger_present: Option<bool>,
    ) -> Option<bool> {
        stable_mains_state(vin_mains_present, vin_vbus_mv, charger_present).present
    }

    fn stable_mains_state(
        vin_mains_present: Option<bool>,
        vin_vbus_mv: Option<u16>,
        charger_present: Option<bool>,
    ) -> StableMainsState {
        if let Some(present) = mains_present_from_vin(vin_vbus_mv) {
            return StableMainsState {
                present: Some(present),
                source: AudioMainsSource::Vin,
            };
        }
        if let Some(present) = vin_mains_present {
            return StableMainsState {
                present: Some(present),
                source: AudioMainsSource::Vin,
            };
        }
        if let Some(present) = charger_present {
            return StableMainsState {
                present: Some(present),
                source: AudioMainsSource::AggregateInputPresent,
            };
        }
        StableMainsState::default()
    }

    fn mains_present_edge(prev: StableMainsState, next: StableMainsState) -> Option<bool> {
        if prev.present.is_some() && next.present.is_some() && prev.present != next.present {
            next.present
        } else {
            None
        }
    }

    fn discharge_authorization_input_ready(
        mains_present: Option<bool>,
        charger_present: Option<bool>,
    ) -> bool {
        charger_present == Some(true) || mains_present == Some(true)
    }

    fn requested_outputs_active(
        requested: pure::EnabledOutputs,
        active: pure::EnabledOutputs,
    ) -> bool {
        match requested {
            pure::EnabledOutputs::None => true,
            pure::EnabledOutputs::Only(ch) => active.is_enabled(ch),
            pure::EnabledOutputs::Both => active == pure::EnabledOutputs::Both,
        }
    }

    fn mode_requires_active_tps_outputs(mode: UpsMode, requested: pure::EnabledOutputs) -> bool {
        requested != pure::EnabledOutputs::None
            && matches!(
                mode,
                UpsMode::Standby | UpsMode::Supplement | UpsMode::Backup
            )
    }

    fn gate_owner_mode_on_active_outputs(
        mode: UpsMode,
        requested: pure::EnabledOutputs,
        active: pure::EnabledOutputs,
    ) -> UpsMode {
        if mode_requires_active_tps_outputs(mode, requested)
            && !requested_outputs_active(requested, active)
        {
            UpsMode::Blocked
        } else {
            mode
        }
    }

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    struct RuntimeChargeOverride {
        allow_charge: bool,
        policy_status_text: &'static str,
        policy_notice_text: &'static str,
    }

    const fn runtime_charge_override(mode: UpsMode) -> Option<RuntimeChargeOverride> {
        match mode {
            UpsMode::Supplement => Some(RuntimeChargeOverride {
                allow_charge: false,
                policy_status_text: "LOAD",
                policy_notice_text: "runtime_assist_no_charge",
            }),
            UpsMode::Backup => Some(RuntimeChargeOverride {
                allow_charge: false,
                policy_status_text: "NOAC",
                policy_notice_text: "runtime_backup_no_charge",
            }),
            UpsMode::Blocked => Some(RuntimeChargeOverride {
                allow_charge: false,
                policy_status_text: "LOCK",
                policy_notice_text: "runtime_blocked_no_charge",
            }),
            UpsMode::Standby | UpsMode::Off => None,
        }
    }

    const fn runtime_charge_override_for_charger(
        mode: UpsMode,
        force_allow_charge: bool,
        auto_force_charge: bool,
    ) -> Option<RuntimeChargeOverride> {
        if force_allow_charge || auto_force_charge {
            None
        } else {
            runtime_charge_override(mode)
        }
    }

    #[test]
    fn owner_mode_gate_blocks_modes_that_require_inactive_tps_outputs() {
        assert_eq!(
            gate_owner_mode_on_active_outputs(
                UpsMode::Backup,
                pure::EnabledOutputs::Both,
                pure::EnabledOutputs::None
            ),
            UpsMode::Blocked
        );
        assert_eq!(
            gate_owner_mode_on_active_outputs(
                UpsMode::Supplement,
                pure::EnabledOutputs::Only(channel::OutputChannel::OutA),
                pure::EnabledOutputs::Only(channel::OutputChannel::OutB)
            ),
            UpsMode::Blocked
        );
        assert_eq!(
            gate_owner_mode_on_active_outputs(
                UpsMode::Standby,
                pure::EnabledOutputs::Only(channel::OutputChannel::OutB),
                pure::EnabledOutputs::None
            ),
            UpsMode::Blocked
        );
    }

    #[test]
    fn owner_mode_gate_preserves_modes_when_tps_outputs_are_active_or_not_requested() {
        assert_eq!(
            gate_owner_mode_on_active_outputs(
                UpsMode::Backup,
                pure::EnabledOutputs::Both,
                pure::EnabledOutputs::Both
            ),
            UpsMode::Backup
        );
        assert_eq!(
            gate_owner_mode_on_active_outputs(
                UpsMode::Backup,
                pure::EnabledOutputs::None,
                pure::EnabledOutputs::None
            ),
            UpsMode::Backup
        );
        assert_eq!(
            gate_owner_mode_on_active_outputs(
                UpsMode::Off,
                pure::EnabledOutputs::Both,
                pure::EnabledOutputs::None
            ),
            UpsMode::Off
        );
    }

    #[test]
    fn normal_boot_preserves_required_outputs_independently_of_healthy_subset() {
        use channel::OutputChannel::{OutA, OutB};

        let cases = [
            (
                pure::EnabledOutputs::Both,
                pure::EnabledOutputs::Only(OutB),
                UpsMode::Blocked,
            ),
            (
                pure::EnabledOutputs::Both,
                pure::EnabledOutputs::Only(OutA),
                UpsMode::Blocked,
            ),
            (
                pure::EnabledOutputs::Both,
                pure::EnabledOutputs::Both,
                UpsMode::Standby,
            ),
        ];

        for (desired, active, expected_mode) in cases {
            let contract = pure::boot_output_contract(desired, active, UpsMode::Standby);
            assert_eq!(contract.requested_outputs, pure::EnabledOutputs::Both);
            assert_eq!(contract.active_outputs, active);
            assert_eq!(contract.owner_mode, expected_mode);
        }
    }

    #[test]
    fn explicit_diagnostic_single_channel_request_remains_single_channel() {
        let desired = pure::EnabledOutputs::Only(channel::OutputChannel::OutB);
        let contract = pure::boot_output_contract(desired, desired, UpsMode::Standby);

        assert_eq!(contract.requested_outputs, desired);
        assert_eq!(contract.active_outputs, desired);
        assert_eq!(contract.owner_mode, UpsMode::Standby);
    }

    #[test]
    fn output_bypass_restore_preserves_contract_and_restarts_admission() {
        let state = pure::bypass_restore_output_state(pure::EnabledOutputs::Both);

        assert_eq!(state.requested_outputs, pure::EnabledOutputs::Both);
        assert_eq!(state.active_outputs, pure::EnabledOutputs::None);
        assert_eq!(state.recoverable_outputs, pure::EnabledOutputs::None);
        assert_eq!(state.gate_reason, OutputGateReason::None);
        assert!(pure::output_admission_retry_needed(
            state.requested_outputs,
            state.active_outputs,
            state.recoverable_outputs,
            state.gate_reason,
        ));
    }

    #[test]
    fn runtime_charge_override_blocks_charging_in_output_and_blocked_modes() {
        assert_eq!(
            runtime_charge_override(UpsMode::Supplement),
            Some(RuntimeChargeOverride {
                allow_charge: false,
                policy_status_text: "LOAD",
                policy_notice_text: "runtime_assist_no_charge",
            })
        );
        assert_eq!(
            runtime_charge_override(UpsMode::Backup),
            Some(RuntimeChargeOverride {
                allow_charge: false,
                policy_status_text: "NOAC",
                policy_notice_text: "runtime_backup_no_charge",
            })
        );
        assert_eq!(
            runtime_charge_override(UpsMode::Blocked),
            Some(RuntimeChargeOverride {
                allow_charge: false,
                policy_status_text: "LOCK",
                policy_notice_text: "runtime_blocked_no_charge",
            })
        );
        assert_eq!(runtime_charge_override(UpsMode::Standby), None);
        assert_eq!(runtime_charge_override(UpsMode::Off), None);
    }

    #[test]
    fn runtime_charge_override_does_not_swallow_recovery_force_charge() {
        assert_eq!(
            runtime_charge_override_for_charger(UpsMode::Blocked, true, false),
            None
        );
        assert_eq!(
            runtime_charge_override_for_charger(UpsMode::Backup, false, true),
            None
        );
        assert_eq!(
            runtime_charge_override_for_charger(UpsMode::Blocked, false, false),
            runtime_charge_override(UpsMode::Blocked)
        );
    }

    #[test]
    fn runtime_mode_tracker_resets_assist_streak_after_confirmed_input_loss() {
        let mut tracker = RuntimeModeTracker::new(UpsMode::Standby);

        assert_eq!(
            tracker.update(Some(true), Some(120), true, Some(1), 100, 50, 2),
            UpsMode::Standby
        );
        assert_eq!(
            tracker.update(Some(false), None, false, None, 100, 50, 2),
            UpsMode::Backup
        );
        assert_eq!(
            tracker.update(Some(true), Some(120), true, Some(2), 100, 50, 2),
            UpsMode::Standby
        );
        assert_eq!(
            tracker.update(Some(true), Some(120), true, Some(3), 100, 50, 2),
            UpsMode::Supplement
        );
    }

    fn record_vin_sample_failure(vin_mains_present: &mut Option<bool>, missing_streak: &mut u8) {
        *missing_streak = missing_streak.saturating_add(1);
        if *missing_streak >= VIN_MAINS_LATCH_FAILURE_LIMIT {
            *vin_mains_present = None;
        }
    }

    fn mark_vin_telemetry_unavailable(
        telemetry_include_vin_ch3: bool,
        vin_vbus_mv: &mut Option<u16>,
        vin_iin_ma: &mut Option<i32>,
        vin_mains_present: &mut Option<bool>,
        missing_streak: &mut u8,
    ) {
        if telemetry_include_vin_ch3 {
            record_vin_sample_failure(vin_mains_present, missing_streak);
            if *missing_streak >= VIN_MAINS_LATCH_FAILURE_LIMIT {
                *vin_vbus_mv = None;
                *vin_iin_ma = None;
            }
        } else {
            *vin_vbus_mv = None;
            *vin_iin_ma = None;
            *vin_mains_present = None;
            *missing_streak = 0;
        }
    }

    #[derive(Clone, Copy, Debug, PartialEq, Eq)]
    struct RuntimeModeTracker {
        mains_mode: UpsMode,
        assist_enter_streak: u8,
        standby_enter_streak: u8,
        last_tps_total_iout_sample_seq: Option<u32>,
    }

    impl RuntimeModeTracker {
        const fn new(initial_mode: UpsMode) -> Self {
            let mains_mode = match initial_mode {
                UpsMode::Backup => UpsMode::Backup,
                _ => UpsMode::Standby,
            };
            Self {
                mains_mode,
                assist_enter_streak: 0,
                standby_enter_streak: 0,
                last_tps_total_iout_sample_seq: None,
            }
        }

        fn update(
            &mut self,
            mains_present: Option<bool>,
            tps_total_iout_ma: Option<i32>,
            tps_total_iout_fresh: bool,
            tps_total_iout_sample_seq: Option<u32>,
            assist_enter_ma: i32,
            standby_exit_ma: i32,
            required_samples: u8,
        ) -> UpsMode {
            match mains_present {
                Some(false) => {
                    self.mains_mode = UpsMode::Backup;
                    self.assist_enter_streak = 0;
                    self.standby_enter_streak = 0;
                    if tps_total_iout_fresh {
                        self.last_tps_total_iout_sample_seq = tps_total_iout_sample_seq;
                    }
                    UpsMode::Backup
                }
                Some(true) => {
                    let sample_is_new = tps_total_iout_fresh
                        && tps_total_iout_sample_seq.is_some()
                        && tps_total_iout_sample_seq != self.last_tps_total_iout_sample_seq;
                    if sample_is_new {
                        self.last_tps_total_iout_sample_seq = tps_total_iout_sample_seq;
                        match tps_total_iout_ma {
                            Some(total_iout_ma) if total_iout_ma >= assist_enter_ma => {
                                self.assist_enter_streak =
                                    self.assist_enter_streak.saturating_add(1);
                                self.standby_enter_streak = 0;
                                if self.assist_enter_streak >= required_samples {
                                    self.mains_mode = UpsMode::Supplement;
                                }
                            }
                            Some(total_iout_ma) if total_iout_ma <= standby_exit_ma => {
                                self.standby_enter_streak =
                                    self.standby_enter_streak.saturating_add(1);
                                self.assist_enter_streak = 0;
                                if self.standby_enter_streak >= required_samples {
                                    self.mains_mode = UpsMode::Standby;
                                }
                            }
                            Some(_) => {
                                self.assist_enter_streak = 0;
                                self.standby_enter_streak = 0;
                            }
                            None => {}
                        }
                    }
                    if matches!(self.mains_mode, UpsMode::Backup) {
                        self.mains_mode = UpsMode::Standby;
                    }
                    self.mains_mode
                }
                None => self.mains_mode,
            }
        }
    }

    #[cfg(test)]
    mod front_panel_recovery_completion {
        use crate::front_panel_scene::{BmsActivationState, BmsResultKind};

        struct Snapshot {
            bq40z50_last_result: Option<BmsResultKind>,
        }

        struct RecoveryHarness {
            bms_activation_last_reason: Option<&'static str>,
            bms_activation_state: BmsActivationState,
            bms_activation_result_is_activation: bool,
            ui_snapshot: Snapshot,
            result: BmsResultKind,
        }

        impl RecoveryHarness {
            // Substitute hardware fact collection, not the completion method.
            fn front_panel_bms_discharge_authorization_result(&mut self) -> BmsResultKind {
                self.result
            }
        }

        fn bms_result_name(_: BmsResultKind) -> &'static str {
            "fixture"
        }

        include!(concat!(
            env!("OUT_DIR"),
            "/front_panel_recovery_completion.rs"
        ));

        #[test]
        fn independent_panel_completion_never_reports_an_activation_result() {
            use super::pure::bms_activation_status;
            for prior in [
                BmsActivationState::Idle,
                BmsActivationState::Pending,
                BmsActivationState::Result(BmsResultKind::Success),
            ] {
                for result in [
                    BmsResultKind::Success,
                    BmsResultKind::Abnormal,
                    BmsResultKind::NotDetected,
                ] {
                    for reason in [
                        "front_panel_recovery_completed",
                        "front_panel_recovery_rejected",
                    ] {
                        let mut fixture = RecoveryHarness {
                            bms_activation_last_reason: None,
                            bms_activation_state: prior,
                            bms_activation_result_is_activation: true,
                            ui_snapshot: Snapshot {
                                bq40z50_last_result: None,
                            },
                            result,
                        };
                        fixture.finish_front_panel_bms_discharge_authorization_recovery(reason);
                        assert!(fixture.bms_activation_state == BmsActivationState::Result(result));
                        assert!(fixture.ui_snapshot.bq40z50_last_result == Some(result));
                        assert_eq!(fixture.bms_activation_last_reason, Some(reason));
                        assert_eq!(
                            bms_activation_status(
                                fixture.bms_activation_state,
                                true,
                                fixture.bms_activation_result_is_activation,
                                fixture.bms_activation_last_reason
                            ),
                            (false, "rejected", "different_recovery_active")
                        );
                    }
                }
            }
        }
    }

    #[cfg(test)]
    mod bms_wake_preparation {
        use super::pure::Bq40ChargeEvidence;
        use crate::charge_temperature::{self, Bq40ChargeRequest};
        use crate::front_panel_scene::BmsActivationState;
        use std::cell::Cell;
        thread_local! { static NOW: Cell<u64> = const { Cell::new(22_000) }; }
        #[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
        struct Instant(u64);
        impl Instant {
            fn now() -> Self {
                Self(NOW.with(Cell::get))
            }
        }
        #[derive(Clone, Copy, PartialEq, Eq)]
        enum BmsRecoveryRequestKind {
            Activation,
            DischargeAuthorization,
        }
        #[derive(Clone, Copy, PartialEq, Eq)]
        enum BmsActivationPhase {
            ProbeWithoutCharge,
            WaitChargeOff,
            WaitMinChargeSettle,
            MinChargeProbe,
            WakeProbe,
        }
        fn bms_activation_phase_allows_force_charge(p: BmsActivationPhase) -> bool {
            matches!(
                p,
                BmsActivationPhase::WaitMinChargeSettle
                    | BmsActivationPhase::MinChargeProbe
                    | BmsActivationPhase::WakeProbe
            )
        }
        struct WakeHarness {
            bms_activation_state: BmsActivationState,
            bms_activation_current_is_auto: bool,
            bms_activation_force_charge_requested: bool,
            bms_activation_phase: BmsActivationPhase,
            bms_activation_deadline: Option<Instant>,
            bms_activation_request_kind: BmsRecoveryRequestKind,
            bms_addr: Option<u8>,
            bq40_charge_request_next_poll_at: Instant,
            bq40_charge_request: Option<Bq40ChargeRequest>,
            temperature_at: Option<u64>,
            evidence: Bq40ChargeEvidence,
            safety_ok: bool,
            refresh_ok: bool,
            calls: Vec<&'static str>,
        }
        impl WakeHarness {
            fn fixture() -> Self {
                Self {
                    bms_activation_state: BmsActivationState::Pending,
                    bms_activation_current_is_auto: false,
                    bms_activation_force_charge_requested: true,
                    bms_activation_phase: BmsActivationPhase::WaitMinChargeSettle,
                    bms_activation_deadline: Some(Instant(40_000)),
                    bms_activation_request_kind: BmsRecoveryRequestKind::DischargeAuthorization,
                    bms_addr: Some(11),
                    bq40_charge_request_next_poll_at: Instant(23_000),
                    bq40_charge_request: None,
                    temperature_at: Some(0),
                    evidence: Bq40ChargeEvidence::new(),
                    safety_ok: true,
                    refresh_ok: true,
                    calls: Vec::new(),
                }
            }
            fn read_online_bms_wake_safety(&mut self, _: u8) -> bool {
                self.calls.push("safety");
                self.safety_ok
            }
            fn refresh_bq40_charge_temperature(&mut self, _: u8) {
                self.calls.push("temperature");
                self.temperature_at = self.refresh_ok.then(|| Instant::now().0);
                self.evidence
                    .observe_temperature(self.refresh_ok, Some(true));
            }
            fn refresh_bq40_charge_request(&mut self, now: Instant) {
                if now < self.bq40_charge_request_next_poll_at {
                    return;
                }
                self.calls.push("request");
                self.evidence.observe_charge_request(true, true);
                self.bq40_charge_request = self.refresh_ok.then_some(Bq40ChargeRequest {
                    current_ma: 500,
                    voltage_mv: 16800,
                    observed_at_ms: now.0,
                });
            }
            fn gate(&self) -> bool {
                let temperature = self.temperature_at.map(|at| {
                    if charge_temperature::is_temperature_fresh(Instant::now().0, at) {
                        charge_temperature::ChargeTemperatureDecision::normal()
                    } else {
                        charge_temperature::ChargeTemperatureDecision::no_charge()
                    }
                });
                self.evidence.activation_wake_charge_allowed(
                    Instant::now().0,
                    Some(true),
                    temperature,
                    self.bq40_charge_request,
                )
            }
        }
        include!(concat!(env!("OUT_DIR"), "/bms_wake_preparation.rs"));
        #[test]
        fn online_wake_refreshes_evidence_after_22_second_no_charge_window() {
            let mut h = WakeHarness::fixture();
            h.evidence.observe_temperature(true, Some(true));
            h.evidence.observe_charge_request(true, true);
            assert!(!h.gate());
            let low_bat_exception = h.prepare_bms_wake_charge();
            assert!(low_bat_exception);
            assert!(h.gate());
            assert_eq!(h.calls, ["safety", "temperature", "request"]);
            assert!(super::pure::activation_force_charge_allows_ce(
                true,
                true,
                false,
                false,
                false,
                false,
                true,
                h.gate(),
                low_bat_exception
            ));
            assert!(!super::pure::charger_enable_safety_gate(
                true, false, false, false, false
            ));
        }
        #[test]
        fn failed_evidence_refresh_never_authorizes_charge() {
            let mut h = WakeHarness::fixture();
            h.refresh_ok = false;
            let exception = h.prepare_bms_wake_charge();
            assert!(!super::pure::activation_force_charge_allows_ce(
                true,
                true,
                false,
                false,
                false,
                false,
                true,
                h.gate(),
                exception
            ));
        }
        #[test]
        fn unsafe_online_pack_never_gets_low_bat_exception() {
            let mut h = WakeHarness::fixture();
            h.safety_ok = false;
            assert!(!h.prepare_bms_wake_charge());
        }
        #[test]
        fn wake_exception_requires_manual_bounded_charge_phase() {
            for case in 0..6 {
                let mut h = WakeHarness::fixture();
                match case {
                    0 => h.bms_activation_current_is_auto = true,
                    1 => h.bms_activation_deadline = None,
                    2 => h.bms_activation_deadline = Some(Instant(22_000)),
                    3 => h.bms_activation_phase = BmsActivationPhase::ProbeWithoutCharge,
                    4 => h.bms_activation_phase = BmsActivationPhase::WaitChargeOff,
                    _ => h.bms_activation_state = BmsActivationState::Idle,
                }
                assert!(!h.prepare_bms_wake_charge());
                assert!(h.calls.is_empty());
            }
        }
        #[test]
        fn offline_activation_keeps_quiet_wake_but_missing_online_recovery_does_not() {
            let mut h = WakeHarness::fixture();
            h.bms_addr = None;
            assert!(!h.prepare_bms_wake_charge());
            h.bms_activation_request_kind = BmsRecoveryRequestKind::Activation;
            assert!(h.prepare_bms_wake_charge());
            assert!(h.calls.is_empty());
        }
    }

    pub mod channel {
        include!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../src/output/channel.rs"
        ));
    }

    pub mod pure {
        include!(concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../src/output/pure.rs"
        ));
    }
}
