import {
  buildAdvancedPowerCapabilities,
  buildAdvancedPowerDefaults,
} from "../api/runtimeModeProfiles";
import type { DeviceSettings } from "../api/types";

export function defaultMockDeviceSettings(ratedVoutMv = 12_000): DeviceSettings {
  return {
    wifi: { configured: false, ssid: null },
    log_level: "info",
    manual_charge: {
      target: "full_100",
      speed: "ma_500",
      timer_h: 2,
      power_path: "auto",
    },
    charge_capabilities: {
      target_voltage_mv: 16_800,
      normal_current_ma: 500,
      dc_derated_current_ma: 100,
      dcin_input_limit_ma: 1_000,
      max_output_current_ma: 3_500,
      usb_pd_high_power_min_voltage_mv: 9_000,
      usb_pd_high_power_max_voltage_mv: 20_000,
      usb_pd_high_power_min_power_mw: 20_000,
      loop_start_max_power_without_confirm_w10: 20,
      loop_stop_power_latched_w10: 30,
      loop_telemetry_miss_limit: 2,
      supported_power_paths: ["auto", "dcin", "usbc"],
      auto_path_priority: ["usbc_pd_high_power", "dcin", "usbc"],
    },
    advanced_power: buildAdvancedPowerDefaults(ratedVoutMv),
    advanced_power_capabilities: buildAdvancedPowerCapabilities(ratedVoutMv),
  };
}
