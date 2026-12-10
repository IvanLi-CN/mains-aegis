import { useCallback, useEffect, useState } from "react";
import { flashDevdDevice, selectDevdArtifact } from "../../api/client";
import type { DevdDevice, DeviceRecord, FirmwareArtifact } from "../../api/types";
import type { DeviceRegistryContextValue } from "../../device-registry/context";
import type { ResolvedFirmwareArtifact } from "../../firmware/catalog";
import { flashArtifactWithWebSerial } from "../../firmware/webSerialFlasher";
import { setNavigationLock } from "../shared/route";
import {
  appendFlashLog,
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
};

export function useFirmwareFlash(input: FlashInput): FirmwareFlashController {
  const [confirmed, setConfirmed] = useState(false);
  const [flashState, setFlashState] = useState<FlashRunState>("idle");
  const [progress, setProgress] = useState<FlashUiProgress>(emptyFlashProgress);
  const [message, setMessage] = useState<string | null>(null);
  const [flashLog, setFlashLog] = useState<FlashLogEntry[]>(initialFlashLog);
  const flashLocked = flashState === "running";

  const reset = useCallback(() => {
    setConfirmed(false);
    setMessage(null);
    setFlashState("idle");
    setProgress(emptyFlashProgress());
    setFlashLog(initialFlashLog());
  }, []);

  useEffect(() => {
    reset();
  }, [input.selectedArtifactId, input.method, reset]);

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
    if (!artifact || !entry) return;
    setFlashState("running");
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
    const context: FlashRunContext = {
      input,
      artifact,
      entry,
      devdArtifactLocal: readiness.devdArtifactLocal,
      reporter,
    };
    try {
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
      setProgress(
        makeFlashUiProgress(
          input.method,
          "error",
          errorMessage,
          progress.percent,
          progress.written,
          progress.total,
        ),
      );
      setMessage(errorMessage);
      setFlashLog((current) => appendFlashLog(current, "error", errorMessage));
    }
  };

  return {
    confirmed,
    setConfirmed,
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
  const { input, artifact, entry, reporter } = context;
  const port = await input.registry.prepareWebSerialFlashPort(input.record.target.deviceId);
  if (!port) {
    throw new Error(
      "The current Web Serial connection is not available. Connect USB before flashing.",
    );
  }
  await flashArtifactWithWebSerial({
    artifact,
    artifactMatch: entry,
    port,
    onProgress: (next) => {
      reporter.progress({ ...next, source: "web_serial" });
      reporter.log("info", next.message);
    },
  });
}

async function runDevdFlash(context: FlashRunContext): Promise<void> {
  const { input, artifact, entry, devdArtifactLocal, reporter } = context;
  if (!devdArtifactLocal) {
    throw new Error(
      "devd flashing requires a bundled artifact because the daemon reads firmware files from local disk.",
    );
  }
  const currentDevice = input.currentDevdDevice ?? (await input.resolveCurrentDevdDevice());
  if (!currentDevice?.binding) {
    throw new Error("Open Connect, bind the devd device, then return here to flash.");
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
    setNavigationLock(flashLocked);
    return () => setNavigationLock(false);
  }, [flashLocked]);
  useEffect(() => {
    if (!flashLocked) return;
    const warnBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = "";
    };
    window.addEventListener("beforeunload", warnBeforeUnload);
    return () => window.removeEventListener("beforeunload", warnBeforeUnload);
  }, [flashLocked]);
}
