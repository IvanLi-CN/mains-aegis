import type { DeviceRecord } from "../../api/types";
import { formatVoltage } from "../../utils/format";
import type { UpsHardwareCapability } from "./types";

export function resolveUpsHardwareCapability(
  record: Pick<DeviceRecord, "identity" | "settings">,
): UpsHardwareCapability {
  const identityCapability = record.identity?.hardware_capabilities;
  if (identityCapability && typeof identityCapability.rated_vout_mv === "number") {
    return {
      outputProfile:
        normalizeOutputProfile(identityCapability.output_profile) ??
        inferOutputProfileFromRatedVout(identityCapability.rated_vout_mv),
      ratedVoutMv: identityCapability.rated_vout_mv,
      source: "identity",
      outputProfileInferred: !normalizeOutputProfile(identityCapability.output_profile),
    };
  }
  const firmwareOutputProfile = firmwareOutputProfileFallback(record.identity?.firmware.features);
  if (firmwareOutputProfile) {
    return {
      outputProfile: firmwareOutputProfile,
      ratedVoutMv: ratedVoutFromOutputProfile(firmwareOutputProfile),
      source: "firmware",
      outputProfileInferred: false,
    };
  }
  const settingsRatedVout = record.settings?.advanced_power_capabilities?.rated_vout_mv;
  if (typeof settingsRatedVout === "number") {
    return {
      outputProfile: inferOutputProfileFromRatedVout(settingsRatedVout),
      ratedVoutMv: settingsRatedVout,
      source: "settings",
      outputProfileInferred: true,
    };
  }
  return {
    outputProfile: null,
    ratedVoutMv: null,
    source: "unknown",
    outputProfileInferred: false,
  };
}

export function normalizeOutputProfile(outputProfile: string | null | undefined): string | null {
  const value = outputProfile?.trim().toLowerCase();
  return value ? value : null;
}

export function inferOutputProfileFromRatedVout(
  ratedVoutMv: number | null | undefined,
): string | null {
  if (typeof ratedVoutMv !== "number" || !Number.isFinite(ratedVoutMv) || ratedVoutMv <= 0) {
    return null;
  }
  const volts = ratedVoutMv / 1000;
  const normalizedVolts = Number.isInteger(volts)
    ? String(volts)
    : volts.toFixed(1).replace(/\.0$/, "");
  return `${normalizedVolts}v`;
}

export function firmwareOutputProfileFallback(
  features: readonly string[] | null | undefined,
): string | null {
  if (!Array.isArray(features)) return null;
  if (features.includes("main-vout-19v")) return "19v";
  if (features.includes("main-vout-12v")) return "12v";
  return null;
}

export function ratedVoutFromOutputProfile(
  outputProfile: string | null | undefined,
): number | null {
  const normalized = normalizeOutputProfile(outputProfile);
  if (normalized === "19v") return 19_000;
  if (normalized === "12v") return 12_000;
  return null;
}

export function hardwareOutputProfileLabel(outputProfile: string | null | undefined): string {
  const normalized = normalizeOutputProfile(outputProfile);
  if (!normalized) return "--";
  if (normalized.endsWith("v")) {
    return `${normalized.slice(0, -1).toUpperCase()}V`;
  }
  return normalized.toUpperCase();
}

export function ratedVoutMillivoltLabel(value: number | null | undefined): string {
  return typeof value === "number" ? `${value} mV` : "--";
}

export function hardwareCapabilityHeadline(capability: UpsHardwareCapability): string {
  if (capability.outputProfile)
    return `${hardwareOutputProfileLabel(capability.outputProfile)} profile`;
  if (capability.ratedVoutMv !== null) return `${formatVoltage(capability.ratedVoutMv)} rated`;
  return "Capability pending";
}

export function hardwareCapabilityMetricDetail(capability: UpsHardwareCapability): string {
  const segments = [
    `output_profile=${capability.outputProfile ?? "--"}`,
    `rated_vout_mv=${capability.ratedVoutMv ?? "--"}`,
  ];
  if (capability.source === "settings") segments.push("settings fallback");
  if (capability.source === "firmware") segments.push("firmware fallback");
  return segments.join(" · ");
}

export function hardwareCapabilityDetail(capability: UpsHardwareCapability): string {
  const suffix =
    capability.source === "settings"
      ? "This is a settings fallback until hardware identity reports the capability fields."
      : capability.source === "firmware"
        ? "This is inferred from the active firmware output profile until hardware identity reports the capability fields."
        : capability.source === "unknown"
          ? "Hardware capability fields are still pending."
          : "Advanced-power offsets below stay relative to this rated output.";
  return `${hardwareCapabilityMetricDetail(capability)}. ${suffix}`;
}

export function hardwareCapabilityOutputProfileLabel(capability: UpsHardwareCapability): string {
  if (!capability.outputProfile) return "--";
  return capability.outputProfileInferred ||
    capability.source === "settings" ||
    capability.source === "firmware"
    ? `${capability.outputProfile} (inferred)`
    : capability.outputProfile;
}

export function hardwareCapabilitySourceLabel(source: UpsHardwareCapability["source"]): string {
  if (source === "identity") return "Hardware identity";
  if (source === "firmware") return "Firmware output profile fallback";
  if (source === "settings") return "Advanced-power settings fallback";
  return "Not reported";
}
