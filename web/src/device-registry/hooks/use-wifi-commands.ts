import { useCallback, useMemo } from "react";
import {
  clearDevdWifiConfig,
  clearDeviceWifiConfig,
  getDevdDeviceSettings,
  getSettings,
  sendDevdWifiConfig,
  sendDeviceWifiConfig,
  setDevdLogLevel,
  setDeviceLogLevel,
  toErrorEnvelope,
} from "../../api/client";
import type { DeviceRecord, DeviceSettings } from "../../api/types";
import { errorFromSerialFailure } from "../../serial/transport";
import type { CommandResult, WifiConfigInput, WifiProvisioningProgress } from "../context";
import {
  devdBaseUrlForRecord,
  devdDeviceIdForRecord,
  devdLeaseIdForRecord,
  isDevdWriteAvailable,
  resolvePreferredTransport,
  unavailableCommandChannel,
  withRememberedHttpFallback,
} from "../registry-channels";
import type { DeviceRegistryCore } from "../registry-core";
import {
  mergeLanDeviceSnapshot,
  serialCommandUnavailable,
  staleDeviceOperationResult,
  updateSerialSettings,
} from "../registry-records";
import {
  waitForHttpWifiConnected,
  waitForSerialWifiConnected,
  waitForSerialWifiDisabled,
  wifiConnectedMessage,
  wifiDisabledMessage,
} from "../registry-serial";
import type { DeviceReads } from "./use-device-reads";

type WifiCommandDeps = {
  core: DeviceRegistryCore;
  records: DeviceRecord[];
  currentDeviceOperation: DeviceReads["currentDeviceOperation"];
  invalidateDeviceReads: DeviceReads["invalidateDeviceReads"];
  setSerialCommandError: DeviceReads["setSerialCommandError"];
  updateDevdSerialSnapshot: DeviceReads["updateDevdSerialSnapshot"];
};

type ProgressHandler = (progress: WifiProvisioningProgress) => void;

export type WifiCommands = {
  sendWifiConfig: (
    deviceId: string,
    input: WifiConfigInput,
    onProgress?: ProgressHandler,
  ) => Promise<CommandResult>;
  clearWifiConfig: (deviceId: string, onProgress?: ProgressHandler) => Promise<CommandResult>;
  setSerialLogLevel: (
    deviceId: string,
    level: DeviceSettings["log_level"],
  ) => Promise<CommandResult>;
};

function sendMockWifiConfig(
  deps: WifiCommandDeps,
  deviceId: string,
  input: WifiConfigInput,
  operationToken: number,
  onProgress?: ProgressHandler,
): CommandResult {
  onProgress?.({
    phase: "connected",
    message: `WiFi connected to ${input.ssid} at 192.168.31.42`,
    network: {
      state: "connected",
      ipv4: "192.168.31.42",
      last_error: null,
    },
  });
  if (!deps.currentDeviceOperation(deviceId, operationToken)) return staleDeviceOperationResult();
  deps.invalidateDeviceReads(deviceId);
  deps.core.setRecords((current) =>
    current.map((candidate) =>
      candidate.target.deviceId === deviceId
        ? updateSerialSettings(
            candidate,
            {
              wifi_configured: true,
              wifi_ssid: input.ssid,
            },
            "wifi_config",
            `WiFi credentials saved for ${input.ssid}`,
          )
        : candidate,
    ),
  );
  return { ok: true };
}

async function sendHttpWifiConfig(
  deps: WifiCommandDeps,
  record: DeviceRecord,
  deviceId: string,
  input: WifiConfigInput,
  operationToken: number,
  onProgress?: ProgressHandler,
): Promise<CommandResult> {
  try {
    onProgress?.({
      phase: "saving",
      message: "Writing WiFi credentials over LAN",
    });
    const { value } = await withRememberedHttpFallback(
      record,
      async (httpBaseUrl) => {
        const ack = await sendDeviceWifiConfig(httpBaseUrl, input);
        if (typeof ack?.config_generation !== "number") return null;
        onProgress?.({
          phase: "connecting",
          message: `Connecting to ${input.ssid} and waiting for an IP address`,
        });
        const status = await waitForHttpWifiConnected(
          httpBaseUrl,
          input.ssid,
          deviceId,
          () => deps.currentDeviceOperation(deviceId, operationToken),
          onProgress,
          ack.config_generation,
        );
        const settings = await getSettings(httpBaseUrl);
        return { status, settings };
      },
      {
        allowFallback: false,
        beforeOperation: () => deps.currentDeviceOperation(deviceId, operationToken),
      },
    );
    if (!deps.currentDeviceOperation(deviceId, operationToken)) return staleDeviceOperationResult();
    if (!value)
      return {
        ok: true,
        wifiConfigAcceptedOnly: true,
        message: "WiFi configuration accepted; connection not verified.",
      };
    const { status, settings } = value;
    const message = wifiConnectedMessage(input.ssid, status.network);
    onProgress?.({
      phase: status.network.ipv4 ? "connected" : "ip",
      message,
      network: status.network,
    });
    if (!deps.currentDeviceOperation(deviceId, operationToken)) return staleDeviceOperationResult();
    deps.invalidateDeviceReads(deviceId);
    deps.core.setRecords((current) =>
      current.map((candidate) =>
        candidate.target.deviceId === deviceId
          ? mergeLanDeviceSnapshot(candidate, status, settings, message)
          : candidate,
      ),
    );
    return { ok: true, message, network: status.network };
  } catch (error) {
    const envelope = toErrorEnvelope(error);
    deps.setSerialCommandError(deviceId, envelope, "command", undefined, operationToken);
    return { ok: false, error: envelope };
  }
}

async function sendDevdWifiCommand(
  deps: WifiCommandDeps,
  record: DeviceRecord,
  deviceId: string,
  input: WifiConfigInput,
  operationToken: number,
  onProgress?: ProgressHandler,
): Promise<CommandResult> {
  if (!isDevdWriteAvailable(record) || deps.core.closingDeviceRuntimes.current.has(deviceId))
    return unavailableCommandChannel("devd");
  const devdBaseUrl = devdBaseUrlForRecord(record);
  if (devdBaseUrl === null) return unavailableCommandChannel("devd");
  const devdDeviceId = devdDeviceIdForRecord(record) ?? record.target.deviceId;
  try {
    const leaseId = devdLeaseIdForRecord(record);
    onProgress?.({
      phase: "saving",
      message: "Writing WiFi credentials to hardware",
    });
    onProgress?.({
      phase: "connecting",
      message: `Connecting to ${input.ssid} and waiting for an IP address`,
    });
    const applyResult = await sendDevdWifiConfig(devdBaseUrl, devdDeviceId, leaseId, input);
    const network = applyResult.verification === "verified" ? applyResult.network : null;
    if (!deps.currentDeviceOperation(deviceId, operationToken)) return staleDeviceOperationResult();
    if (!leaseId && !network) {
      return {
        ok: true,
        wifiConfigAcceptedOnly: true,
        message: "WiFi configuration accepted; connection not verified.",
      };
    }
    const settings = leaseId ? null : await getDevdDeviceSettings(devdBaseUrl, devdDeviceId);
    if (leaseId) {
      if (
        !(await deps.updateDevdSerialSnapshot(record.target.deviceId, devdBaseUrl, operationToken))
      )
        return staleDeviceOperationResult();
    }
    const message = network
      ? wifiConnectedMessage(input.ssid, network)
      : "WiFi credentials saved; connection not verified.";
    if (network) onProgress?.({ phase: "connected", message, network });
    if (!deps.currentDeviceOperation(deviceId, operationToken)) return staleDeviceOperationResult();
    deps.invalidateDeviceReads(deviceId);
    deps.core.setRecords((current) =>
      current.map((candidate) =>
        candidate.target.deviceId === deviceId
          ? settings
            ? mergeLanDeviceSnapshot(candidate, undefined, settings, message)
            : updateSerialSettings(
                candidate,
                {
                  wifi_configured: true,
                  wifi_ssid: input.ssid,
                },
                "wifi_config",
                message,
              )
          : candidate,
      ),
    );
    return { ok: true, message, network: network ?? undefined };
  } catch (error) {
    const envelope = toErrorEnvelope(error);
    deps.setSerialCommandError(deviceId, envelope, "command", undefined, operationToken);
    return { ok: false, error: envelope };
  }
}

async function sendSerialWifiConfig(
  deps: WifiCommandDeps,
  deviceId: string,
  input: WifiConfigInput,
  operationToken: number,
  onProgress?: ProgressHandler,
): Promise<CommandResult> {
  const session = deps.core.serialSessions.current.get(deviceId);
  if (!session) return serialCommandUnavailable();
  try {
    onProgress?.({
      phase: "saving",
      message: "Writing WiFi credentials to hardware",
    });
    const ack = await session.setWifiConfig(input.ssid, input.psk);
    if (!deps.currentDeviceOperation(deviceId, operationToken)) return staleDeviceOperationResult();
    const isCurrent = () => deps.currentDeviceOperation(deviceId, operationToken);
    const network =
      typeof ack?.config_generation === "number"
        ? (
            await waitForSerialWifiConnected(
              session,
              input.ssid,
              isCurrent,
              onProgress,
              ack.config_generation,
            )
          ).network
        : undefined;
    const message = network
      ? wifiConnectedMessage(input.ssid, network)
      : "WiFi credentials saved; connection not verified.";
    if (network) onProgress?.({ phase: "connected", message, network });
    if (!deps.currentDeviceOperation(deviceId, operationToken)) return staleDeviceOperationResult();
    deps.invalidateDeviceReads(deviceId);
    deps.core.setRecords((current) =>
      current.map((candidate) =>
        candidate.target.deviceId === deviceId
          ? updateSerialSettings(
              candidate,
              {
                wifi_configured: true,
                wifi_ssid: input.ssid,
              },
              "wifi_config",
              message,
            )
          : candidate,
      ),
    );
    return { ok: true, message, network };
  } catch (error) {
    const envelope = errorFromSerialFailure(error);
    deps.setSerialCommandError(deviceId, envelope, "command", undefined, operationToken);
    return { ok: false, error: envelope };
  }
}

function clearMockWifiConfig(
  deps: WifiCommandDeps,
  deviceId: string,
  operationToken: number,
  onProgress?: ProgressHandler,
): CommandResult {
  onProgress?.({
    phase: "disabled",
    message: "WiFi credentials cleared and WiFi disconnected",
    network: { state: "disabled", ipv4: null, last_error: null },
  });
  if (!deps.currentDeviceOperation(deviceId, operationToken)) return staleDeviceOperationResult();
  deps.invalidateDeviceReads(deviceId);
  deps.core.setRecords((current) =>
    current.map((candidate) =>
      candidate.target.deviceId === deviceId
        ? updateSerialSettings(
            candidate,
            { wifi_configured: false, wifi_ssid: null },
            "wifi_config",
            "WiFi credentials cleared",
          )
        : candidate,
    ),
  );
  return { ok: true };
}

async function clearHttpWifiConfig(
  deps: WifiCommandDeps,
  record: DeviceRecord,
  deviceId: string,
  operationToken: number,
  onProgress?: ProgressHandler,
): Promise<CommandResult> {
  try {
    onProgress?.({
      phase: "clearing",
      message: "Clearing WiFi credentials over LAN",
    });
    await withRememberedHttpFallback(record, clearDeviceWifiConfig, {
      allowFallback: false,
      beforeOperation: () => deps.currentDeviceOperation(deviceId, operationToken),
    });
    const message = "Device acknowledged clearing WiFi credentials. The LAN connection may drop.";
    if (!deps.currentDeviceOperation(deviceId, operationToken)) return staleDeviceOperationResult();
    deps.invalidateDeviceReads(deviceId);
    deps.core.setRecords((current) =>
      current.map((candidate) =>
        candidate.target.deviceId === deviceId
          ? updateSerialSettings(
              candidate,
              { wifi_configured: false, wifi_ssid: null },
              "lan_http",
              message,
            )
          : candidate,
      ),
    );
    return { ok: true, message };
  } catch (error) {
    const envelope = toErrorEnvelope(error);
    deps.setSerialCommandError(deviceId, envelope, "command", undefined, operationToken);
    return { ok: false, error: envelope };
  }
}

async function clearDevdWifiCommand(
  deps: WifiCommandDeps,
  record: DeviceRecord,
  deviceId: string,
  operationToken: number,
  onProgress?: ProgressHandler,
): Promise<CommandResult> {
  if (!isDevdWriteAvailable(record) || deps.core.closingDeviceRuntimes.current.has(deviceId))
    return unavailableCommandChannel("devd");
  const devdBaseUrl = devdBaseUrlForRecord(record);
  if (devdBaseUrl === null) return unavailableCommandChannel("devd");
  const devdDeviceId = devdDeviceIdForRecord(record) ?? record.target.deviceId;
  try {
    const leaseId = devdLeaseIdForRecord(record);
    onProgress?.({
      phase: "clearing",
      message: "Clearing WiFi credentials from hardware",
    });
    const applyResult = await clearDevdWifiConfig(devdBaseUrl, devdDeviceId, leaseId);
    const settings = leaseId ? null : await getDevdDeviceSettings(devdBaseUrl, devdDeviceId);
    if (leaseId) {
      if (
        !(await deps.updateDevdSerialSnapshot(record.target.deviceId, devdBaseUrl, operationToken))
      )
        return staleDeviceOperationResult();
    }
    const message = wifiDisabledMessage(applyResult.network);
    onProgress?.({
      phase: "disabled",
      message,
      network: applyResult.network,
    });
    if (!deps.currentDeviceOperation(deviceId, operationToken)) return staleDeviceOperationResult();
    deps.invalidateDeviceReads(deviceId);
    deps.core.setRecords((current) =>
      current.map((candidate) =>
        candidate.target.deviceId === deviceId
          ? settings
            ? mergeLanDeviceSnapshot(candidate, undefined, settings, message)
            : updateSerialSettings(
                candidate,
                { wifi_configured: false, wifi_ssid: null },
                "wifi_config",
                message,
              )
          : candidate,
      ),
    );
    return { ok: true, message, network: applyResult.network };
  } catch (error) {
    const envelope = toErrorEnvelope(error);
    deps.setSerialCommandError(deviceId, envelope, "command", undefined, operationToken);
    return { ok: false, error: envelope };
  }
}

async function clearSerialWifiConfig(
  deps: WifiCommandDeps,
  deviceId: string,
  operationToken: number,
  onProgress?: ProgressHandler,
): Promise<CommandResult> {
  const session = deps.core.serialSessions.current.get(deviceId);
  if (!session) return serialCommandUnavailable();
  try {
    onProgress?.({
      phase: "clearing",
      message: "Clearing WiFi credentials from hardware",
    });
    await session.clearWifiConfig();
    const status = await waitForSerialWifiDisabled(
      session,
      () => deps.currentDeviceOperation(deviceId, operationToken),
      onProgress,
    );
    const message = wifiDisabledMessage(status.network);
    onProgress?.({ phase: "disabled", message, network: status.network });
    if (!deps.currentDeviceOperation(deviceId, operationToken)) return staleDeviceOperationResult();
    deps.invalidateDeviceReads(deviceId);
    deps.core.setRecords((current) =>
      current.map((candidate) =>
        candidate.target.deviceId === deviceId
          ? updateSerialSettings(
              candidate,
              { wifi_configured: false, wifi_ssid: null },
              "wifi_config",
              message,
            )
          : candidate,
      ),
    );
    return { ok: true, message, network: status.network };
  } catch (error) {
    const envelope = errorFromSerialFailure(error);
    deps.setSerialCommandError(deviceId, envelope, "command", undefined, operationToken);
    return { ok: false, error: envelope };
  }
}

async function setLogLevelHttp(
  deps: WifiCommandDeps,
  record: DeviceRecord,
  deviceId: string,
  level: DeviceSettings["log_level"],
  operationToken: number,
): Promise<CommandResult> {
  try {
    const { value: settings } = await withRememberedHttpFallback(
      record,
      async (httpBaseUrl) => {
        await setDeviceLogLevel(httpBaseUrl, level);
        return getSettings(httpBaseUrl);
      },
      {
        allowFallback: false,
        beforeOperation: () => deps.currentDeviceOperation(deviceId, operationToken),
      },
    );
    if (!deps.currentDeviceOperation(deviceId, operationToken)) return staleDeviceOperationResult();
    deps.invalidateDeviceReads(deviceId);
    deps.core.setRecords((current) =>
      current.map((candidate) =>
        candidate.target.deviceId === deviceId
          ? mergeLanDeviceSnapshot(candidate, undefined, settings, `Log level set to ${level}`)
          : candidate,
      ),
    );
    return { ok: true };
  } catch (error) {
    const envelope = toErrorEnvelope(error);
    deps.setSerialCommandError(deviceId, envelope, "command", undefined, operationToken);
    return { ok: false, error: envelope };
  }
}

async function setLogLevelDevd(
  deps: WifiCommandDeps,
  record: DeviceRecord,
  deviceId: string,
  level: DeviceSettings["log_level"],
  operationToken: number,
): Promise<CommandResult> {
  if (!isDevdWriteAvailable(record) || deps.core.closingDeviceRuntimes.current.has(deviceId))
    return unavailableCommandChannel("devd");
  const devdBaseUrl = devdBaseUrlForRecord(record);
  if (devdBaseUrl === null) return unavailableCommandChannel("devd");
  if (!isDevdWriteAvailable(record) || deps.core.closingDeviceRuntimes.current.has(deviceId))
    return unavailableCommandChannel("devd");
  const devdDeviceId = devdDeviceIdForRecord(record) ?? record.target.deviceId;
  try {
    const leaseId = devdLeaseIdForRecord(record);
    await setDevdLogLevel(devdBaseUrl, devdDeviceId, leaseId, level);
    if (leaseId) {
      if (
        !(await deps.updateDevdSerialSnapshot(record.target.deviceId, devdBaseUrl, operationToken))
      )
        return staleDeviceOperationResult();
      return { ok: true };
    } else {
      const settings = await getDevdDeviceSettings(devdBaseUrl, devdDeviceId);
      if (!deps.currentDeviceOperation(deviceId, operationToken))
        return staleDeviceOperationResult();
      deps.invalidateDeviceReads(deviceId);
      deps.core.setRecords((current) =>
        current.map((candidate) =>
          candidate.target.deviceId === deviceId
            ? mergeLanDeviceSnapshot(candidate, undefined, settings, `Log level set to ${level}`)
            : candidate,
        ),
      );
      return { ok: true };
    }
  } catch (error) {
    const envelope = toErrorEnvelope(error);
    deps.setSerialCommandError(deviceId, envelope, "command", undefined, operationToken);
    return { ok: false, error: envelope };
  }
}

async function setLogLevelSerial(
  deps: WifiCommandDeps,
  deviceId: string,
  level: DeviceSettings["log_level"],
  operationToken: number,
): Promise<CommandResult | null> {
  const session = deps.core.serialSessions.current.get(deviceId);
  if (!session) return serialCommandUnavailable();
  try {
    await session.setLogLevel(level);
  } catch (error) {
    const envelope = errorFromSerialFailure(error);
    deps.setSerialCommandError(deviceId, envelope, "command", undefined, operationToken);
    return { ok: false, error: envelope };
  }
  return null;
}

export function useWifiCommands(
  core: DeviceRegistryCore,
  records: DeviceRecord[],
  reads: DeviceReads,
): WifiCommands {
  const {
    currentDeviceOperation,
    invalidateDeviceReads,
    setSerialCommandError,
    updateDevdSerialSnapshot,
  } = reads;
  const deps = useMemo<WifiCommandDeps>(
    () => ({
      core,
      records,
      currentDeviceOperation,
      invalidateDeviceReads,
      setSerialCommandError,
      updateDevdSerialSnapshot,
    }),
    [
      core,
      currentDeviceOperation,
      invalidateDeviceReads,
      records,
      setSerialCommandError,
      updateDevdSerialSnapshot,
    ],
  );

  const sendWifiConfig = useCallback(
    async (
      deviceId: string,
      input: WifiConfigInput,
      onProgress?: ProgressHandler,
    ): Promise<CommandResult> => {
      const record = records.find((candidate) => candidate.target.deviceId === deviceId);
      if (!record) return serialCommandUnavailable();
      const operationToken = invalidateDeviceReads(deviceId);
      if (record.target.mock)
        return sendMockWifiConfig(deps, deviceId, input, operationToken, onProgress);
      const selectedTransport = resolvePreferredTransport(record, core.serialSessions.current);
      if (selectedTransport === "http")
        return sendHttpWifiConfig(deps, record, deviceId, input, operationToken, onProgress);
      if (selectedTransport === "devd")
        return sendDevdWifiCommand(deps, record, deviceId, input, operationToken, onProgress);
      return sendSerialWifiConfig(deps, deviceId, input, operationToken, onProgress);
    },
    [core, deps, invalidateDeviceReads, records],
  );

  const clearWifiConfig = useCallback(
    async (deviceId: string, onProgress?: ProgressHandler): Promise<CommandResult> => {
      const record = records.find((candidate) => candidate.target.deviceId === deviceId);
      if (!record) return serialCommandUnavailable();
      const operationToken = invalidateDeviceReads(deviceId);
      if (record.target.mock)
        return clearMockWifiConfig(deps, deviceId, operationToken, onProgress);
      const selectedTransport = resolvePreferredTransport(record, core.serialSessions.current);
      if (selectedTransport === "http")
        return clearHttpWifiConfig(deps, record, deviceId, operationToken, onProgress);
      if (selectedTransport === "devd")
        return clearDevdWifiCommand(deps, record, deviceId, operationToken, onProgress);
      return clearSerialWifiConfig(deps, deviceId, operationToken, onProgress);
    },
    [core, deps, invalidateDeviceReads, records],
  );

  const setSerialLogLevel = useCallback(
    async (deviceId: string, level: DeviceSettings["log_level"]): Promise<CommandResult> => {
      const record = records.find((candidate) => candidate.target.deviceId === deviceId);
      if (!record) return serialCommandUnavailable();
      const operationToken = invalidateDeviceReads(deviceId);
      const selectedTransport = resolvePreferredTransport(record, core.serialSessions.current);
      if (selectedTransport === "http")
        return setLogLevelHttp(deps, record, deviceId, level, operationToken);
      if (selectedTransport === "devd")
        return setLogLevelDevd(deps, record, deviceId, level, operationToken);
      if (!record.target.mock) {
        const result = await setLogLevelSerial(deps, deviceId, level, operationToken);
        if (result) return result;
      }
      if (!currentDeviceOperation(deviceId, operationToken)) return staleDeviceOperationResult();
      invalidateDeviceReads(deviceId);
      core.setRecords((current) =>
        current.map((candidate) =>
          candidate.target.deviceId === deviceId
            ? updateSerialSettings(
                candidate,
                { log_level: level },
                "usb_cdc",
                `Log level set to ${level}`,
              )
            : candidate,
        ),
      );
      return { ok: true };
    },
    [core, currentDeviceOperation, deps, invalidateDeviceReads, records],
  );

  return { sendWifiConfig, clearWifiConfig, setSerialLogLevel };
}
