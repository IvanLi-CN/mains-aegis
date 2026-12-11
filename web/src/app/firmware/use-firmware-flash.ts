import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { flashDevdDevice, selectDevdArtifact } from "../../api/client";
import type { DevdDevice, DeviceRecord, FirmwareArtifact } from "../../api/types";
import type { DeviceRegistryContextValue } from "../../device-registry/context";
import type { ResolvedFirmwareArtifact } from "../../firmware/catalog";
import { flashArtifactWithWebSerial } from "../../firmware/webSerialFlasher";
import { setNavigationLock } from "../shared/route";
import {
  appendFlashLog,
  artifactMatchesOutputProfile,
  emptyFlashProgress,
  type FlashLogEntry,
  type FlashMethod,
  type FlashRunState,
  type FlashUiProgress,
  initialFlashLog,
  makeFlashLogEntry,
  makeFlashUiProgress,
  resolveFlashReadiness,
  runMockFlash,
} from "./flash-model";

export type FirmwareFlashController = {
  confirmed: boolean;
  setConfirmed: (confirmed: boolean) => void;
  flashState: FlashRunState;
  flashLocked: boolean;
  progress: FlashUiProgress;
  message: string | null;
  flashLog: FlashLogEntry[];
  canFlash: boolean;
  disableReason: string | null;
  webSerialAvailable: boolean;
  devdArtifactLocal: boolean;
  reset: () => void;
  onFlash: () => Promise<void>;
};

type FlashInput = {
  record: DeviceRecord;
  registry: DeviceRegistryContextValue;
  method: FlashMethod;
  selectedArtifact: FirmwareArtifact | null;
  selectedEntry: ResolvedFirmwareArtifact | null;
  selectedArtifactId: string;
  currentDevdDevice: DevdDevice | null;
  resolveCurrentDevdDevice: () => Promise<DevdDevice | null>;
};

type FlashReporter = {
  progress: (next: FlashUiProgress) => void;
  log: (level: FlashLogEntry["level"], message: string) => void;
};

type FlashRunContext = {
  input: FlashInput;
  artifact: FirmwareArtifact;
  entry: ResolvedFirmwareArtifact;
  devdArtifactLocal: boolean;
  reporter: FlashReporter;
  isCurrent: () => boolean;
};

export function useFirmwareFlash(input: FlashInput): FirmwareFlashController {
  const confirmationKey = JSON.stringify([
    input.record.target.deviceId,
    input.record.runtimeId,
    input.record.target.baseUrl,
    input.record.serial?.leaseId,
    input.selectedArtifactId,
    input.method,
  ]);
  const [confirmedKey, setConfirmedKey] = useState<string | null>(null);
  const currentKey = useRef<string | null>(null);
  useLayoutEffect(() => {
    currentKey.current = confirmationKey;
    return () => {
      currentKey.current = null;
    };
  }, [confirmationKey]);
  const confirmed = confirmedKey === confirmationKey;
  const runInProgress = useRef(false);
  const [flashState, setFlashState] = useState<FlashRunState>("idle");
  const [progress, setProgress] = useState<FlashUiProgress>(emptyFlashProgress);
  const [message, setMessage] = useState<string | null>(null);
  const [flashLog, setFlashLog] = useState<FlashLogEntry[]>(initialFlashLog);
  const flashLocked = flashState === "running";

  const reset = useCallback(() => {
    if (runInProgress.current) return;
    setConfirmedKey(null);
    setMessage(null);
    setFlashState("idle");
    setProgress(emptyFlashProgress());
    setFlashLog(initialFlashLog());
  }, []);

  useEffect(() => {
    reset();
  }, [confirmationKey, reset]);

  useFlashLockGuard(flashLocked);

  const readiness = resolveFlashReadiness({
    method: input.method,
    record: input.record,
    selectedArtifact: input.selectedArtifact,
    selectedEntry: input.selectedEntry,
    currentDevdDevice: input.currentDevdDevice,
    confirmed,
    flashState,
  });

  const onFlash = async () => {
    const artifact = input.selectedArtifact;
    const entry = input.selectedEntry;
    if (runInProgress.current || !artifact || !entry || !readiness.canFlash) return;
    runInProgress.current = true;
    setNavigationLock(true);
    setFlashState("running");
    setProgress(emptyFlashProgress());
    setMessage(null);
    setFlashLog([
      makeFlashLogEntry(
        "info",
        `Starting ${input.method === "devd" ? "devd adapter" : "Web Serial"} flash for ${artifact.artifact_id}.`,
      ),
    ]);
    const reporter: FlashReporter = {
      progress: (next) => setProgress(next),
      log: (level, text) => setFlashLog((current) => appendFlashLog(current, level, text)),
    };
    const context: FlashRunContext = {
      input,
      artifact,
      entry,
      devdArtifactLocal: readiness.devdArtifactLocal,
      reporter,
      isCurrent: () => currentKey.current === confirmationKey,
    };
    try {
      if (input.record.target.mock) {
        await runMockFlash((next) => {
          reporter.progress(next);
          reporter.log("info", next.message);
        });
        setFlashState("success");
        setMessage("Mock flash completed");
        setFlashLog((current) => appendFlashLog(current, "success", "Mock flash completed."));
        return;
      }
      if (input.method === "web_serial") {
        await runWebSerialFlash(context);
      } else {
        await runDevdFlash(context);
      }
      setFlashState("success");
      setMessage("Flash completed. Reconnect the device if the USB CDC session was reset.");
    } catch (error) {
      const errorMessage = error instanceof Error ? error.message : "Firmware flash failed";
      setFlashState("error");
      setProgress((current) =>
        makeFlashUiProgress(
          input.method,
          "error",
          errorMessage,
          current.percent,
          current.written,
          current.total,
        ),
      );
      setMessage(errorMessage);
      setFlashLog((current) => appendFlashLog(current, "error", errorMessage));
    } finally {
      runInProgress.current = false;
      setConfirmedKey(null);
      setNavigationLock(false);
    }
  };

  return {
    confirmed,
    setConfirmed: (value) => setConfirmedKey(value ? confirmationKey : null),
    flashState,
    flashLocked,
    progress,
    message,
    flashLog,
    canFlash: readiness.canFlash,
    disableReason: readiness.disableReason,
    webSerialAvailable: readiness.webSerialAvailable,
    devdArtifactLocal: readiness.devdArtifactLocal,
    reset,
    onFlash,
  };
}

async function runWebSerialFlash(context: FlashRunContext): Promise<void> {
  const { input, entry, reporter, isCurrent } = context;
  await flashArtifactWithWebSerial({
    artifactMatch: entry,
    preparePort: () =>
      isCurrent()
        ? input.registry.prepareWebSerialFlashPort(input.record.target.deviceId)
        : Promise.resolve(null),
    onProgress: (next) => {
      reporter.progress({ ...next, source: "web_serial" });
      reporter.log("info", next.message);
    },
  });
}

async function runDevdFlash(context: FlashRunContext): Promise<void> {
  const { input, artifact, entry, devdArtifactLocal, reporter, isCurrent } = context;
  if (!devdArtifactLocal) {
    throw new Error(
      "devd flashing requires a bundled artifact because the daemon reads firmware files from local disk.",
    );
  }
  const currentDevice = await input.resolveCurrentDevdDevice();
  if (!isCurrent())
    throw new Error("The devd flash target changed. Confirm the current device again.");
  if (!currentDevice?.binding || currentDevice.connection !== "connected") {
    throw new Error("Open Connect, bind the devd device, then return here to flash.");
  }
  if (!artifactMatchesOutputProfile(artifact, currentDevice.identity ?? null)) {
    throw new Error("Firmware output profile could not be verified for the current devd device.");
  }
  reporter.progress(makeFlashUiProgress("devd", "verify", "Selecting devd artifact", 12, 0, 0));
  reporter.log("info", "Selecting devd artifact.");
  await selectDevdArtifact(
    currentDevice.id,
    {
      artifact,
      artifact_id: artifact.artifact_id,
      ...(entry.manifest_path ? { manifest_path: entry.manifest_path } : {}),
    },
    input.record.target.baseUrl,
  );
  reporter.progress(makeFlashUiProgress("devd", "verify", "Running dry-run", 36, 0, 0));
  reporter.log("info", "Running devd dry-run.");
  await flashDevdDevice(
    currentDevice.id,
    { artifact_id: artifact.artifact_id, dry_run: true },
    input.record.target.baseUrl,
  );
  if (!isCurrent())
    throw new Error("The devd flash target changed. Confirm the current device again.");
  reporter.progress(makeFlashUiProgress("devd", "write", "devd flash running", 58, 0, 0));
  reporter.log("info", "Writing firmware through devd.");
  await flashDevdDevice(
    currentDevice.id,
    { artifact_id: artifact.artifact_id },
    input.record.target.baseUrl,
  );
  reporter.progress(makeFlashUiProgress("devd", "done", "devd flash completed", 100, 0, 0));
  reporter.log("success", "devd flash completed.");
}

function useFlashLockGuard(flashLocked: boolean) {
  useEffect(() => {
    if (!flashLocked) return;
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeUnload);
    return () => {
      window.removeEventListener("beforeunload", warnBeforeUnload);
    };
  }, [flashLocked]);
}
