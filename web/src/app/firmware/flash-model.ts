import type { DevdDevice, DeviceRecord, FirmwareArtifact, Identity } from "../../api/types";
import {
  firmwareArtifactHasWebFlashImages,
  type ResolvedFirmwareArtifact,
} from "../../firmware/catalog";
import {
  isWebSerialFlashSupported,
  type WebSerialFlashProgress,
} from "../../firmware/webSerialFlasher";

export type FlashMethod = "web_serial" | "devd";
export type FlashRunState = "idle" | "running" | "success" | "error";

export type FlashUiProgress = WebSerialFlashProgress & {
  source: FlashMethod | "mock";
};

export type FlashLogEntry = {
  id: string;
  level: "info" | "success" | "error";
  message: string;
};

export type FlashReadiness = {
  webSerialAvailable: boolean;
  webSerialReady: boolean;
  devdArtifactLocal: boolean;
  devdReady: boolean;
  canFlash: boolean;
  disableReason: string | null;
};

export function resolveFlashMethod(record: DeviceRecord): FlashMethod {
  return record.target.transport === "devd" ? "devd" : "web_serial";
}

export function artifactMatchesOutputProfile(
  artifact: FirmwareArtifact,
  identity: Identity | null,
): boolean {
  const profile = identity?.hardware_capabilities?.output_profile;
  if (artifact.features.includes("main-vout-19v")) {
    return profile === "19v" && !artifact.features.includes("main-vout-12v");
  }
  return profile === "12v";
}

export function emptyFlashProgress(): FlashUiProgress {
  return {
    stage: "idle",
    message: "Not started yet",
    percent: 0,
    written: 0,
    total: 0,
    fileIndex: null,
    source: "mock",
  };
}

export function initialFlashLog(): FlashLogEntry[] {
  return [makeFlashLogEntry("info", "Ready. Flash has not started.")];
}

export function makeFlashUiProgress(
  source: FlashMethod | "mock",
  stage: WebSerialFlashProgress["stage"],
  message: string,
  percent: number,
  written: number,
  total: number,
): FlashUiProgress {
  return {
    source,
    stage,
    message,
    percent,
    written,
    total,
    fileIndex: null,
  };
}

export function makeFlashLogEntry(level: FlashLogEntry["level"], message: string): FlashLogEntry {
  return {
    id: `${Date.now()}-${Math.random().toString(16).slice(2)}`,
    level,
    message,
  };
}

export function appendFlashLog(
  current: FlashLogEntry[],
  level: FlashLogEntry["level"],
  message: string,
): FlashLogEntry[] {
  const last = current[current.length - 1];
  if (last?.level === level && last.message === message) return current;
  return [...current, makeFlashLogEntry(level, message)].slice(-8);
}

export function resolveFlashReadiness(input: {
  method: FlashMethod;
  record: DeviceRecord;
  selectedArtifact: FirmwareArtifact | null;
  selectedEntry: ResolvedFirmwareArtifact | null;
  currentDevdDevice: DevdDevice | null;
  confirmed: boolean;
  flashState: FlashRunState;
}): FlashReadiness {
  const webSerialAvailable = isWebSerialFlashSupported();
  const webSerialReady =
    input.method === "web_serial" &&
    webSerialAvailable &&
    input.record.serial?.source === "web_serial" &&
    input.record.serial.connected &&
    Boolean(input.selectedArtifact && firmwareArtifactHasWebFlashImages(input.selectedArtifact));
  const devdArtifactLocal = input.selectedEntry?.source !== "github_release";
  const devdReady =
    input.method === "devd" &&
    devdArtifactLocal &&
    input.record.target.transport === "devd" &&
    Boolean(input.currentDevdDevice?.binding && input.currentDevdDevice.connection === "connected");
  const compatible = Boolean(
    input.selectedArtifact &&
      artifactMatchesOutputProfile(input.selectedArtifact, input.record.identity),
  );
  const canFlash =
    Boolean(input.selectedArtifact) &&
    input.confirmed &&
    input.flashState !== "running" &&
    (input.record.target.mock || (compatible && (webSerialReady || devdReady)));
  const disableReason = flashDisableReason({
    method: input.method,
    selectedArtifact: input.selectedArtifact,
    webSerialAvailable,
    webSerialReady,
    devdReady,
    devdArtifactLocal,
    confirmed: input.confirmed,
    flashState: input.flashState,
    record: input.record,
    compatible,
  });
  return {
    webSerialAvailable,
    webSerialReady,
    devdArtifactLocal,
    devdReady,
    canFlash,
    disableReason,
  };
}

function flashDisableReason(input: {
  method: FlashMethod;
  selectedArtifact: FirmwareArtifact | null;
  webSerialAvailable: boolean;
  webSerialReady: boolean;
  devdReady: boolean;
  devdArtifactLocal: boolean;
  confirmed: boolean;
  flashState: FlashRunState;
  record: DeviceRecord;
  compatible: boolean;
}): string | null {
  if (!input.selectedArtifact) return "Choose a firmware version from the list.";
  if (!input.confirmed) return "Confirm this device and firmware to enable flashing.";
  if (input.flashState === "running")
    return "Flash is running. Keep this tab open; controls and drawer close are locked until it finishes.";
  if (input.record.target.mock) return null;
  if (!input.compatible)
    return "The firmware output profile does not match the connected device, or the device profile is unavailable.";
  if (input.method === "web_serial") {
    if (!input.webSerialAvailable)
      return "Use Chrome or Edge with Web Serial, or reconnect through devd.";
    if (!firmwareArtifactHasWebFlashImages(input.selectedArtifact))
      return "Choose a Web-flash image artifact, or connect through devd to flash an ELF.";
    if (!input.webSerialReady) return "Connect this device over Web Serial before flashing.";
    return null;
  }
  if (input.record.target.transport !== "devd")
    return "Connect this device through the devd adapter before flashing.";
  if (!input.devdArtifactLocal)
    return "devd can flash only bundled artifacts with local files. Use Web Serial for this GitHub Release artifact.";
  if (!input.devdReady) return "Open Connect, bind the devd device, then return to Firmware.";
  return null;
}

export async function runMockFlash(onProgress: (progress: FlashUiProgress) => void): Promise<void> {
  onProgress(
    makeFlashUiProgress("mock", "fetch", "Fetching mock firmware", 10, 512 * 1024, 1024 * 1024),
  );
  await wait(180);
  onProgress(
    makeFlashUiProgress("mock", "write", "Writing mock firmware", 62, 640 * 1024, 1024 * 1024),
  );
  await wait(320);
  onProgress(
    makeFlashUiProgress("mock", "reset", "Resetting mock device", 94, 1024 * 1024, 1024 * 1024),
  );
  await wait(120);
  onProgress(
    makeFlashUiProgress("mock", "done", "Mock flash completed", 100, 1024 * 1024, 1024 * 1024),
  );
}

function wait(ms: number) {
  return new Promise((resolve) => window.setTimeout(resolve, ms));
}

export function formatByteCount(value: number): string {
  if (!value) return "0 B";
  const units = ["B", "KB", "MB", "GB"];
  let index = 0;
  let next = value;
  while (next >= 1024 && index < units.length - 1) {
    next /= 1024;
    index += 1;
  }
  return `${next.toFixed(next >= 100 || index === 0 ? 0 : 1)} ${units[index]}`;
}
