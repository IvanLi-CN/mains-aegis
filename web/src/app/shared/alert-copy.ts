import type { ActiveAlert } from "../../api/types";

const alertCopy: Record<string, { title: string; summary: string }> = {
  mains_absent_dc: { title: "Mains absent", summary: "DC input power is unavailable." },
  high_stress: { title: "High stress", summary: "The system is operating under thermal stress." },
  battery_low_no_mains: { title: "Battery low", summary: "Battery is low with no mains input." },
  battery_low_with_mains: {
    title: "Battery low",
    summary: "Battery remains low while mains is present.",
  },
  shutdown_protection: {
    title: "Shutdown protection",
    summary: "A protection shutdown is active.",
  },
  io_over_voltage: {
    title: "Output over-voltage",
    summary: "An output voltage limit was exceeded.",
  },
  io_over_current: {
    title: "Output over-current",
    summary: "An output current limit was exceeded.",
  },
  module_fault: { title: "Module fault", summary: "A required hardware module reported a fault." },
  battery_protection: {
    title: "Battery protection",
    summary: "The battery protection path is active.",
  },
};

export function getAlertCopy(alert: ActiveAlert): { title: string; summary: string } {
  const copy = Object.hasOwn(alertCopy, alert.alert_id) ? alertCopy[alert.alert_id] : undefined;
  return copy ?? { title: alert.alert_id, summary: alert.summary ?? "" };
}
