import { isPublicStaticApp, normalizeBaseUrl } from "../../api/client";
import type { DeviceRecord, Identity } from "../../api/types";
import type { AddDeviceInput } from "../../device-registry/context";
import { envRuntimeMode } from "../shared/runtime";
import type { ScanProgress, UiFeedback } from "../shared/types";

export type ConnectRuntimeMode =
  | "hosted_devd"
  | "public_static"
  | "standalone_with_devd"
  | "standalone_no_devd";

export type BrowserLanCapability = {
  supported: boolean;
  reason: string | null;
  chromeVersion: number | null;
};

export type ScanCandidate = {
  key: string;
  deviceId: string;
  alias: string;
  endpoints: string[];
  baseUrl: string;
  mdnsBaseUrl: string;
  mdnsHost: string | null;
  fallbackBaseUrl: string | null;
  identity: Identity;
  existingRecord: DeviceRecord | null;
};

export type ScanState = {
  status: "idle" | "scanning" | "done";
  cidr: string;
  message: UiFeedback | null;
  candidates: ScanCandidate[];
  progress: ScanProgress | null;
};

export const credentiallessInputProps = {
  autoComplete: "off",
  autoCorrect: "off",
  spellCheck: false,
  "data-1p-ignore": "true",
  "data-lpignore": "true",
  "data-form-type": "other",
} as const;

export function ownerFacingDevdTargetParam(searchParams: URLSearchParams): string | null {
  return searchParams.get("devd_target") ?? searchParams.get("mock_devd_target");
}

export function resolveStartupDevdTarget(
  searchParams: URLSearchParams,
  demoMode: boolean,
): string | undefined {
  return resolveOwnerFacingDevdTarget(ownerFacingDevdTargetParam(searchParams), demoMode);
}

export function resolveOwnerFacingDevdTarget(
  value: string | null | undefined,
  demoMode: boolean,
): string | undefined {
  const candidate = value?.trim();
  if (!candidate) return undefined;
  if (!demoMode && candidate.startsWith("mock:")) return undefined;
  return candidate;
}

export function resolveConnectRuntimeMode(options: {
  hostedHttpServiceApp: boolean;
  devdTarget: string | null;
  publicStaticBuild?: boolean;
}): ConnectRuntimeMode {
  if (options.hostedHttpServiceApp) return "hosted_devd";
  const publicStaticBuild =
    options.publicStaticBuild ?? (isPublicStaticApp() || envRuntimeMode === "public_static");
  if (publicStaticBuild) {
    return options.devdTarget ? "standalone_with_devd" : "public_static";
  }
  return options.devdTarget ? "standalone_with_devd" : "standalone_no_devd";
}

export function detectBrowserLanCapability(
  options: { isSecureContext?: boolean; userAgent?: string } = {},
): BrowserLanCapability {
  if (typeof navigator === "undefined" && options.userAgent === undefined) {
    return {
      supported: false,
      reason: "Browser capability checks are unavailable in this environment.",
      chromeVersion: null,
    };
  }
  const secureContext =
    options.isSecureContext ?? (typeof window !== "undefined" ? window.isSecureContext : false);
  if (!secureContext) {
    return {
      supported: false,
      reason: "Secure context is required for browser-direct LAN access.",
      chromeVersion: null,
    };
  }
  const ua = options.userAgent ?? navigator.userAgent;
  const chromeMatch = ua.match(/Chrom(?:e|ium)\/(\d+)/);
  const chromeVersion = chromeMatch ? Number.parseInt(chromeMatch[1] ?? "", 10) : null;
  if (!chromeVersion) {
    return {
      supported: false,
      reason: "Use Chrome 142+ for GitHub Pages LAN access.",
      chromeVersion: null,
    };
  }
  if (chromeVersion < 142) {
    return {
      supported: false,
      reason: `Chrome 142+ is required; detected Chrome ${chromeVersion}.`,
      chromeVersion,
    };
  }
  return { supported: true, reason: null, chromeVersion };
}

export function parseIpv4Address(input: string): number | null {
  const parts = input.trim().split(".");
  if (parts.length !== 4) return null;
  const octets = parts.map((part) => Number.parseInt(part, 10));
  if (
    octets.some(
      (octet, index) =>
        Number.isNaN(octet) || octet < 0 || octet > 255 || `${octet}` !== parts[index],
    )
  ) {
    return null;
  }
  return (
    ((((octets[0] ?? 0) << 24) >>> 0) |
      ((octets[1] ?? 0) << 16) |
      ((octets[2] ?? 0) << 8) |
      (octets[3] ?? 0)) >>>
    0
  );
}

export function ipv4NumberToString(value: number): string {
  return [(value >>> 24) & 255, (value >>> 16) & 255, (value >>> 8) & 255, value & 255].join(".");
}

export function expandIpv4Cidr(input: string): {
  hosts: string[];
  normalized: string;
} {
  const match = /^(\d+\.\d+\.\d+\.\d+)\/(0|[1-9]\d?)$/.exec(input.trim());
  const ip = match ? parseIpv4Address(match[1]) : null;
  const prefix = match ? Number(match[2]) : -1;
  if (ip === null || prefix < 0 || prefix > 32) {
    throw new Error("Use a valid IPv4 CIDR.");
  }
  const hostBits = 32 - prefix;
  const blockSize = 2 ** hostBits;
  const hostCount = blockSize - 2;
  if (hostCount < 2 || hostCount > 256) {
    throw new Error("CIDR scan must expand to between 2 and 256 hosts.");
  }
  const mask = prefix === 0 ? 0 : (0xffffffff << hostBits) >>> 0;
  const network = ip & mask;
  const hosts: string[] = [];
  for (let current = network + 1; current < network + blockSize - 1; current += 1) {
    hosts.push(ipv4NumberToString(current >>> 0));
  }
  return {
    hosts,
    normalized: `${ipv4NumberToString(network >>> 0)}/${prefix}`,
  };
}

export function isIpv4Host(value: string): boolean {
  const [host] = value.trim().split(":", 2);
  return parseIpv4Address(host ?? "") !== null;
}

export function resolveManualHttpRememberedChannel(
  target: string,
): Partial<Pick<AddDeviceInput, "rememberedHttpBaseUrl" | "rememberedHttpFallbackBaseUrl">> {
  const normalizedTarget = normalizeBaseUrl(target);
  if (!normalizedTarget) return {};
  const host = normalizedTarget.replace(/^https?:\/\//i, "").replace(/\/+$/, "");
  if (isIpv4Host(host)) {
    return { rememberedHttpFallbackBaseUrl: normalizedTarget };
  }
  return { rememberedHttpBaseUrl: normalizedTarget };
}

export function isLanIdentityCandidate(identity: Identity): boolean {
  return (
    identity.role === "ups" && identity.api_version === "v1" && identity.device_id.trim().length > 0
  );
}

export const CONNECT_DEMO_PRESET_PARAM = "mock_connect_preset";

export type ConnectDemoPreset = {
  /** Prefilled CIDR so a preset scan needs one click. */
  cidr: string;
  /** Simulated per-host latency; mock hosts answer instantly and would leave no progress to watch. */
  scanHostDelayMs: number;
  /** Preseeded scan error so the dismiss control is visible without waiting for a real failure. */
  scanMessage: UiFeedback | null;
};

/**
 * Demo-only presets that make the scan progress and the dismissible callout
 * observable from a plain URL. Ignored outside demo mode so a real build can
 * never inherit them.
 */
export function resolveConnectDemoPreset(
  searchParams: URLSearchParams,
  demoMode: boolean,
): ConnectDemoPreset | null {
  if (!demoMode) return null;
  const preset = searchParams.get(CONNECT_DEMO_PRESET_PARAM)?.trim().toLowerCase();
  if (preset !== "feedback") return null;
  return {
    cidr: "192.168.31.0/24",
    // A /24 is 254 hosts over 8 workers, so a 300ms floor stays observable for
    // roughly ten seconds instead of finishing before the panel repaints.
    scanHostDelayMs: 300,
    scanMessage: {
      tone: "error",
      message: "transport_error: Failed to fetch http://192.168.31.42/api/v1/identity",
    },
  };
}
