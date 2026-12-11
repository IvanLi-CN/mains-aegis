import { useCallback, useMemo } from "react";
import {
  getDevdDeviceChargeControl,
  getDevdDeviceSettings,
  getDeviceChargeControl,
  getSettings,
  type ManualChargeControlRequest,
  previewDevdDeviceChargeControl,
  previewDeviceChargeControl,
  resetDevdAdvancedPower,
  resetDeviceAdvancedPower,
  setDevdAdvancedPower,
  setDevdManualChargeControl,
  setDevdManualChargePrefs,
  setDeviceAdvancedPower,
  setDeviceManualChargeControl,
  setDeviceManualChargePrefs,
  toErrorEnvelope,
} from "../../api/client";
import type { ChargeControlDetail, DeviceRecord } from "../../api/types";
import { errorFromSerialFailure } from "../../serial/transport";
import type {
  AdvancedPowerInput,
  CommandResult,
  ManualChargeControlInput,
  ManualChargePrefsInput,
} from "../context";
import {
  devdBaseUrlForRecord,
  devdDeviceIdForRecord,
  devdLeaseIdForRecord,
  deviceControlScope,
  isDevdWriteAvailable,
  rememberedHttpBaseUrl,
  resolvePreferredTransport,
  unavailableCommandChannel,
  withRememberedHttpFallback,
} from "../registry-channels";
import type { DeviceRegistryCore } from "../registry-core";
import {
  chargeControlDetailFromErrorDetails,
  chargeControlPatchFromDetail,
  defaultDeviceSettings,
  deviceNotFoundResult,
  manualChargePreviewInput,
  mergeLanDeviceSnapshot,
  patchSerialStatusRecord,
  serialCommandUnavailable,
  staleDeviceOperationResult,
  updateSerialSettings,
} from "../registry-records";
import type { DeviceReads } from "./use-device-reads";

type PowerCommandDeps = {
  core: DeviceRegistryCore;
  records: DeviceRecord[];
  currentDeviceOperation: DeviceReads["currentDeviceOperation"];
  invalidateDeviceReads: DeviceReads["invalidateDeviceReads"];
  setSerialCommandError: DeviceReads["setSerialCommandError"];
  beginDeviceRead: DeviceReads["beginDeviceRead"];
  markDeviceReadSuccess: DeviceReads["markDeviceReadSuccess"];
  updateDevdSerialSnapshot: DeviceReads["updateDevdSerialSnapshot"];
};

export type PowerCommands = {
  setManualChargePrefs: (deviceId: string, prefs: ManualChargePrefsInput) => Promise<CommandResult>;
  refreshChargeControlDetail: (deviceId: string) => Promise<CommandResult>;
  previewManualCharge: (deviceId: string, prefs: ManualChargePrefsInput) => Promise<CommandResult>;
  controlManualCharge: (
    deviceId: string,
    input: ManualChargeControlInput,
  ) => Promise<CommandResult>;
  setAdvancedPower: (deviceId: string, advancedPower: AdvancedPowerInput) => Promise<CommandResult>;
  resetAdvancedPower: (deviceId: string) => Promise<CommandResult>;
};

function applyChargeControlPatch(
  core: DeviceRegistryCore,
  deviceId: string,
  detail: ChargeControlDetail,
  message: string,
): void {
  core.setRecords((current) =>
    current.map((candidate) =>
      candidate.target.deviceId === deviceId
        ? patchSerialStatusRecord(
            candidate,
            chargeControlPatchFromDetail(detail),
            "manual_charge",
            message,
          )
        : candidate,
    ),
  );
}

function chargeControlCommandFailure(
  deps: PowerCommandDeps,
  deviceId: string,
  operationToken: number,
  envelope: NonNullable<DeviceRecord["error"]>,
): CommandResult {
  if (!deps.currentDeviceOperation(deviceId, operationToken)) return staleDeviceOperationResult();
  const detail = chargeControlDetailFromErrorDetails(envelope.details);
  if (detail)
    applyChargeControlPatch(
      deps.core,
      deviceId,
      detail,
      "Charge control detail updated from action failure",
    );
  deps.setSerialCommandError(deviceId, envelope, "command", undefined, operationToken);
  return { ok: false, error: envelope, detail };
}

async function setManualChargePrefsHttp(
  deps: PowerCommandDeps,
  record: DeviceRecord,
  deviceId: string,
  prefs: ManualChargePrefsInput,
  operationToken: number,
): Promise<CommandResult> {
  try {
    const { value: settings } = await withRememberedHttpFallback(
      record,
      async (httpBaseUrl) => {
        await setDeviceManualChargePrefs(httpBaseUrl, prefs);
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
          ? mergeLanDeviceSnapshot(
              candidate,
              undefined,
              settings,
              "Manual charge preferences updated",
            )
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

async function setManualChargePrefsDevd(
  deps: PowerCommandDeps,
  record: DeviceRecord,
  deviceId: string,
  prefs: ManualChargePrefsInput,
  operationToken: number,
): Promise<CommandResult | null> {
  const devdBaseUrl = devdBaseUrlForRecord(record);
  if (devdBaseUrl === null) return unavailableCommandChannel("devd");
  if (!isDevdWriteAvailable(record) || deps.core.closingDeviceRuntimes.current.has(deviceId))
    return unavailableCommandChannel("devd");
  const devdDeviceId = devdDeviceIdForRecord(record);
  if (!devdDeviceId) return unavailableCommandChannel("devd");
  try {
    const leaseId = devdLeaseIdForRecord(record);
    await setDevdManualChargePrefs(devdBaseUrl, devdDeviceId, leaseId, prefs);
    if (leaseId) {
      if (
        !(await deps.updateDevdSerialSnapshot(record.target.deviceId, devdBaseUrl, operationToken))
      )
        return staleDeviceOperationResult();
    } else {
      const settings = await getDevdDeviceSettings(devdBaseUrl, devdDeviceId);
      if (!deps.currentDeviceOperation(deviceId, operationToken))
        return staleDeviceOperationResult();
      deps.invalidateDeviceReads(deviceId);
      deps.core.setRecords((current) =>
        current.map((candidate) =>
          candidate.target.deviceId === deviceId
            ? mergeLanDeviceSnapshot(
                candidate,
                undefined,
                settings,
                "Manual charge preferences updated",
              )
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
  return null;
}

async function setManualChargePrefsSerial(
  deps: PowerCommandDeps,
  deviceId: string,
  prefs: ManualChargePrefsInput,
  operationToken: number,
): Promise<CommandResult | null> {
  const session = deps.core.serialSessions.current.get(deviceId);
  if (!session) return serialCommandUnavailable();
  try {
    await session.setManualChargePrefs(prefs);
  } catch (error) {
    const envelope = errorFromSerialFailure(error);
    deps.setSerialCommandError(deviceId, envelope, "command", undefined, operationToken);
    return { ok: false, error: envelope };
  }
  return null;
}

function chargeControlReadRequest(deps: PowerCommandDeps, record: DeviceRecord, deviceId: string) {
  const selectedTransport = record.target.mock
    ? (record.target.transport ?? "http")
    : resolvePreferredTransport(record, deps.core.serialSessions.current);
  const readRequest = deps.beginDeviceRead(
    deviceId,
    selectedTransport,
    selectedTransport === "http" ? (rememberedHttpBaseUrl(record) ?? undefined) : undefined,
  );
  return { selectedTransport, readRequest };
}

async function refreshChargeControlHttp(
  deps: PowerCommandDeps,
  record: DeviceRecord,
  readRequest: ReturnType<PowerCommandDeps["beginDeviceRead"]>,
): Promise<CommandResult> {
  try {
    const { value: detail } = await withRememberedHttpFallback(record, (httpBaseUrl) =>
      getDeviceChargeControl(httpBaseUrl, undefined, {
        expectedDeviceId: record.target.deviceId,
      }),
    );
    deps.markDeviceReadSuccess(readRequest, chargeControlPatchFromDetail(detail));
    return { ok: true, detail };
  } catch (error) {
    const envelope = toErrorEnvelope(error);
    deps.setSerialCommandError(record.target.deviceId, envelope, "read", readRequest);
    return {
      ok: false,
      error: envelope,
      detail: chargeControlDetailFromErrorDetails(envelope.details),
    };
  }
}

async function refreshChargeControlDevd(
  deps: PowerCommandDeps,
  record: DeviceRecord,
  readRequest: ReturnType<PowerCommandDeps["beginDeviceRead"]>,
): Promise<CommandResult> {
  const devdBaseUrl = devdBaseUrlForRecord(record);
  if (devdBaseUrl === null) return unavailableCommandChannel("devd");
  const devdDeviceId = devdDeviceIdForRecord(record);
  if (!devdDeviceId) return unavailableCommandChannel("devd");
  try {
    const detail = await getDevdDeviceChargeControl(devdBaseUrl, devdDeviceId);
    deps.markDeviceReadSuccess(readRequest, chargeControlPatchFromDetail(detail));
    return { ok: true, detail };
  } catch (error) {
    const envelope = toErrorEnvelope(error);
    deps.setSerialCommandError(record.target.deviceId, envelope, "read", readRequest);
    return {
      ok: false,
      error: envelope,
      detail: chargeControlDetailFromErrorDetails(envelope.details),
    };
  }
}

async function refreshChargeControlSerial(
  deps: PowerCommandDeps,
  deviceId: string,
  readRequest: ReturnType<PowerCommandDeps["beginDeviceRead"]>,
): Promise<CommandResult> {
  const session = deps.core.serialSessions.current.get(deviceId);
  if (!session) return serialCommandUnavailable();
  try {
    const detail = await session.requestChargeControl();
    deps.markDeviceReadSuccess(readRequest, chargeControlPatchFromDetail(detail));
    return { ok: true, detail };
  } catch (error) {
    const envelope = errorFromSerialFailure(error);
    deps.setSerialCommandError(deviceId, envelope, "read", readRequest);
    return {
      ok: false,
      error: envelope,
      detail: chargeControlDetailFromErrorDetails(envelope.details),
    };
  }
}

async function previewManualChargeHttp(
  deps: PowerCommandDeps,
  record: DeviceRecord,
  readRequest: ReturnType<PowerCommandDeps["beginDeviceRead"]>,
  input: ReturnType<typeof manualChargePreviewInput>,
): Promise<CommandResult> {
  try {
    const { value: detail } = await withRememberedHttpFallback(
      record,
      (httpBaseUrl) =>
        previewDeviceChargeControl(httpBaseUrl, input, undefined, {
          expectedDeviceId: record.target.deviceId,
        }),
      { allowFallback: false },
    );
    deps.markDeviceReadSuccess(readRequest);
    return { ok: true, detail };
  } catch (error) {
    const envelope = toErrorEnvelope(error);
    deps.setSerialCommandError(record.target.deviceId, envelope, "read", readRequest);
    return {
      ok: false,
      error: envelope,
      detail: chargeControlDetailFromErrorDetails(envelope.details),
    };
  }
}

async function previewManualChargeDevd(
  deps: PowerCommandDeps,
  record: DeviceRecord,
  readRequest: ReturnType<PowerCommandDeps["beginDeviceRead"]>,
  input: ReturnType<typeof manualChargePreviewInput>,
): Promise<CommandResult> {
  const devdBaseUrl = devdBaseUrlForRecord(record);
  if (devdBaseUrl === null) return unavailableCommandChannel("devd");
  const devdDeviceId = devdDeviceIdForRecord(record);
  if (!devdDeviceId) return unavailableCommandChannel("devd");
  try {
    const detail = await previewDevdDeviceChargeControl(
      devdBaseUrl,
      devdDeviceId,
      devdLeaseIdForRecord(record),
      input,
    );
    deps.markDeviceReadSuccess(readRequest);
    return { ok: true, detail };
  } catch (error) {
    const envelope = toErrorEnvelope(error);
    deps.setSerialCommandError(record.target.deviceId, envelope, "read", readRequest);
    return {
      ok: false,
      error: envelope,
      detail: chargeControlDetailFromErrorDetails(envelope.details),
    };
  }
}

async function previewManualChargeSerial(
  deps: PowerCommandDeps,
  deviceId: string,
  readRequest: ReturnType<PowerCommandDeps["beginDeviceRead"]>,
  input: ReturnType<typeof manualChargePreviewInput>,
): Promise<CommandResult> {
  const session = deps.core.serialSessions.current.get(deviceId);
  if (!session) return serialCommandUnavailable();
  try {
    const detail = await session.previewChargeControl(input);
    deps.markDeviceReadSuccess(readRequest);
    return { ok: true, detail };
  } catch (error) {
    const envelope = errorFromSerialFailure(error);
    deps.setSerialCommandError(deviceId, envelope, "read", readRequest);
    return {
      ok: false,
      error: envelope,
      detail: chargeControlDetailFromErrorDetails(envelope.details),
    };
  }
}

function manualChargeSuccessMessage(input: ManualChargeControlInput): string {
  if (input.action === "stop") return "Manual charge stopped";
  return input.confirm_loop
    ? "Manual charge started with USB-C loop override"
    : "Manual charge started";
}

function applyManualChargeSuccess(
  deps: PowerCommandDeps,
  deviceId: string,
  detail: ChargeControlDetail,
  successMessage: string,
): void {
  deps.invalidateDeviceReads(deviceId);
  applyChargeControlPatch(deps.core, deviceId, detail, successMessage);
}

async function controlManualChargeHttp(
  deps: PowerCommandDeps,
  record: DeviceRecord,
  deviceId: string,
  input: ManualChargeControlRequest,
  operationToken: number,
  successMessage: string,
): Promise<CommandResult> {
  const scope = deviceControlScope(record);
  const requestBody =
    input.action === "start_reviewed" ? { ...input, device_id: record.target.deviceId } : input;
  try {
    const { value: detail } = await withRememberedHttpFallback(
      record,
      (httpBaseUrl) =>
        setDeviceManualChargeControl(httpBaseUrl, requestBody, {
          expectedDeviceId: record.target.deviceId,
        }),
      {
        allowFallback: false,
        beforeOperation: () => {
          const current = deps.core.recordsRef.current.find(
            (candidate) => candidate.target.deviceId === deviceId,
          );
          return (
            !!current &&
            deviceControlScope(current) === scope &&
            deps.currentDeviceOperation(deviceId, operationToken)
          );
        },
      },
    );
    if (!deps.currentDeviceOperation(deviceId, operationToken)) return staleDeviceOperationResult();
    applyManualChargeSuccess(deps, deviceId, detail, successMessage);
    return { ok: true, message: successMessage, detail };
  } catch (error) {
    return chargeControlCommandFailure(deps, deviceId, operationToken, toErrorEnvelope(error));
  }
}

async function controlManualChargeDevd(
  deps: PowerCommandDeps,
  record: DeviceRecord,
  deviceId: string,
  input: ManualChargeControlRequest,
  operationToken: number,
  successMessage: string,
): Promise<CommandResult> {
  const devdBaseUrl = devdBaseUrlForRecord(record);
  if (devdBaseUrl === null) return unavailableCommandChannel("devd");
  if (!isDevdWriteAvailable(record) || deps.core.closingDeviceRuntimes.current.has(deviceId))
    return unavailableCommandChannel("devd");
  const devdDeviceId = devdDeviceIdForRecord(record);
  if (!devdDeviceId) return unavailableCommandChannel("devd");
  try {
    const leaseId = devdLeaseIdForRecord(record);
    const detail = await setDevdManualChargeControl(devdBaseUrl, devdDeviceId, leaseId, input);
    if (!deps.currentDeviceOperation(deviceId, operationToken)) return staleDeviceOperationResult();
    applyManualChargeSuccess(deps, deviceId, detail, successMessage);
    return { ok: true, message: successMessage, detail };
  } catch (error) {
    return chargeControlCommandFailure(deps, deviceId, operationToken, toErrorEnvelope(error));
  }
}

async function controlManualChargeSerial(
  deps: PowerCommandDeps,
  deviceId: string,
  input: ManualChargeControlRequest,
  operationToken: number,
  successMessage: string,
): Promise<CommandResult> {
  const session = deps.core.serialSessions.current.get(deviceId);
  if (!session) return serialCommandUnavailable();
  try {
    const detail = await session.controlManualCharge(input);
    if (!deps.currentDeviceOperation(deviceId, operationToken)) return staleDeviceOperationResult();
    applyManualChargeSuccess(deps, deviceId, detail, successMessage);
    return { ok: true, message: successMessage, detail };
  } catch (error) {
    return chargeControlCommandFailure(
      deps,
      deviceId,
      operationToken,
      errorFromSerialFailure(error),
    );
  }
}

async function setAdvancedPowerHttp(
  deps: PowerCommandDeps,
  record: DeviceRecord,
  deviceId: string,
  advancedPower: AdvancedPowerInput,
  operationToken: number,
): Promise<CommandResult> {
  try {
    const { value: settings } = await withRememberedHttpFallback(
      record,
      async (httpBaseUrl) => {
        await setDeviceAdvancedPower(httpBaseUrl, advancedPower);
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
          ? mergeLanDeviceSnapshot(
              candidate,
              undefined,
              settings,
              "Advanced power settings updated",
            )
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

async function setAdvancedPowerDevd(
  deps: PowerCommandDeps,
  record: DeviceRecord,
  deviceId: string,
  advancedPower: AdvancedPowerInput,
  operationToken: number,
): Promise<CommandResult | null> {
  const devdBaseUrl = devdBaseUrlForRecord(record);
  if (devdBaseUrl === null) return unavailableCommandChannel("devd");
  if (!isDevdWriteAvailable(record) || deps.core.closingDeviceRuntimes.current.has(deviceId))
    return unavailableCommandChannel("devd");
  const devdDeviceId = devdDeviceIdForRecord(record);
  if (!devdDeviceId) return unavailableCommandChannel("devd");
  try {
    const leaseId = devdLeaseIdForRecord(record);
    await setDevdAdvancedPower(devdBaseUrl, devdDeviceId, leaseId, advancedPower);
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
            ? mergeLanDeviceSnapshot(
                candidate,
                undefined,
                settings,
                "Advanced power settings updated",
              )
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

async function setAdvancedPowerSerial(
  deps: PowerCommandDeps,
  deviceId: string,
  advancedPower: AdvancedPowerInput,
  operationToken: number,
): Promise<CommandResult | null> {
  const session = deps.core.serialSessions.current.get(deviceId);
  if (!session) return serialCommandUnavailable();
  try {
    await session.setAdvancedPower(advancedPower);
    const settings = await session.requestSettings();
    if (!deps.currentDeviceOperation(deviceId, operationToken)) return staleDeviceOperationResult();
    deps.invalidateDeviceReads(deviceId);
    deps.core.setRecords((current) =>
      current.map((candidate) =>
        candidate.target.deviceId === deviceId
          ? updateSerialSettings(
              candidate,
              {
                advanced_power: settings.advanced_power,
                advanced_power_capabilities: settings.advanced_power_capabilities,
              },
              "usb_cdc",
              "Advanced power settings updated",
            )
          : candidate,
      ),
    );
    return { ok: true };
  } catch (error) {
    const envelope = errorFromSerialFailure(error);
    deps.setSerialCommandError(deviceId, envelope, "command", undefined, operationToken);
    return { ok: false, error: envelope };
  }
}

async function resetAdvancedPowerHttp(
  deps: PowerCommandDeps,
  record: DeviceRecord,
  deviceId: string,
  operationToken: number,
): Promise<CommandResult> {
  try {
    const { value: settings } = await withRememberedHttpFallback(
      record,
      async (httpBaseUrl) => {
        await resetDeviceAdvancedPower(httpBaseUrl);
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
          ? mergeLanDeviceSnapshot(candidate, undefined, settings, "Advanced power settings reset")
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

async function resetAdvancedPowerDevd(
  deps: PowerCommandDeps,
  record: DeviceRecord,
  deviceId: string,
  operationToken: number,
): Promise<CommandResult | null> {
  const devdBaseUrl = devdBaseUrlForRecord(record);
  if (devdBaseUrl === null) return unavailableCommandChannel("devd");
  if (!isDevdWriteAvailable(record) || deps.core.closingDeviceRuntimes.current.has(deviceId))
    return unavailableCommandChannel("devd");
  const devdDeviceId = devdDeviceIdForRecord(record);
  if (!devdDeviceId) return unavailableCommandChannel("devd");
  try {
    const leaseId = devdLeaseIdForRecord(record);
    await resetDevdAdvancedPower(devdBaseUrl, devdDeviceId, leaseId);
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
            ? mergeLanDeviceSnapshot(
                candidate,
                undefined,
                settings,
                "Advanced power settings reset",
              )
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

async function resetAdvancedPowerSerial(
  deps: PowerCommandDeps,
  deviceId: string,
  operationToken: number,
): Promise<CommandResult | null> {
  const session = deps.core.serialSessions.current.get(deviceId);
  if (!session) return serialCommandUnavailable();
  try {
    await session.resetAdvancedPower();
    const settings = await session.requestSettings();
    if (!deps.currentDeviceOperation(deviceId, operationToken)) return staleDeviceOperationResult();
    deps.invalidateDeviceReads(deviceId);
    deps.core.setRecords((current) =>
      current.map((candidate) =>
        candidate.target.deviceId === deviceId
          ? updateSerialSettings(
              candidate,
              {
                advanced_power: settings.advanced_power,
                advanced_power_capabilities: settings.advanced_power_capabilities,
              },
              "usb_cdc",
              "Advanced power settings reset",
            )
          : candidate,
      ),
    );
    return { ok: true };
  } catch (error) {
    const envelope = errorFromSerialFailure(error);
    deps.setSerialCommandError(deviceId, envelope, "command", undefined, operationToken);
    return { ok: false, error: envelope };
  }
}

export function useChargeReadCommands(
  deps: PowerCommandDeps,
): Pick<
  PowerCommands,
  "setManualChargePrefs" | "refreshChargeControlDetail" | "previewManualCharge"
> {
  const { currentDeviceOperation, invalidateDeviceReads, markDeviceReadSuccess, records } = deps;

  const setManualChargePrefs = useCallback(
    async (deviceId: string, prefs: ManualChargePrefsInput): Promise<CommandResult> => {
      const record = records.find((candidate) => candidate.target.deviceId === deviceId);
      if (!record) return deviceNotFoundResult(deviceId);
      const operationToken = invalidateDeviceReads(deviceId);
      const selectedTransport = resolvePreferredTransport(record, deps.core.serialSessions.current);
      if (selectedTransport === "http")
        return setManualChargePrefsHttp(deps, record, deviceId, prefs, operationToken);
      if (selectedTransport === "devd") {
        const result = await setManualChargePrefsDevd(
          deps,
          record,
          deviceId,
          prefs,
          operationToken,
        );
        if (result) return result;
      } else if (!record.target.mock) {
        const result = await setManualChargePrefsSerial(deps, deviceId, prefs, operationToken);
        if (result) return result;
      }
      if (!currentDeviceOperation(deviceId, operationToken)) return staleDeviceOperationResult();
      invalidateDeviceReads(deviceId);
      deps.core.setRecords((current) =>
        current.map((candidate) =>
          candidate.target.deviceId === deviceId
            ? updateSerialSettings(
                candidate,
                { manual_charge: prefs },
                "manual_charge",
                "Manual charge preferences updated",
              )
            : candidate,
        ),
      );
      return { ok: true };
    },
    [currentDeviceOperation, deps, invalidateDeviceReads, records],
  );

  const refreshChargeControlDetail = useCallback(
    async (deviceId: string): Promise<CommandResult> => {
      const record = records.find((candidate) => candidate.target.deviceId === deviceId);
      if (!record) return deviceNotFoundResult(deviceId);
      const { selectedTransport, readRequest } = chargeControlReadRequest(deps, record, deviceId);
      if (record.target.mock) {
        const detail = await getDeviceChargeControl(record.target.baseUrl, undefined, {
          expectedDeviceId: record.target.deviceId,
        });
        markDeviceReadSuccess(readRequest, chargeControlPatchFromDetail(detail));
        return { ok: true, detail };
      }
      if (selectedTransport === "http") return refreshChargeControlHttp(deps, record, readRequest);
      if (selectedTransport === "devd") return refreshChargeControlDevd(deps, record, readRequest);
      return refreshChargeControlSerial(deps, deviceId, readRequest);
    },
    [deps, markDeviceReadSuccess, records],
  );

  const previewManualCharge = useCallback(
    async (deviceId: string, prefs: ManualChargePrefsInput): Promise<CommandResult> => {
      const record = deps.core.recordsRef.current.find(
        (candidate) => candidate.target.deviceId === deviceId,
      );
      if (!record) return deviceNotFoundResult(deviceId);
      const input = manualChargePreviewInput(prefs);
      const { selectedTransport, readRequest } = chargeControlReadRequest(deps, record, deviceId);
      if (record.target.mock) {
        const detail = await previewDeviceChargeControl(record.target.baseUrl, input, undefined, {
          expectedDeviceId: record.target.deviceId,
        });
        markDeviceReadSuccess(readRequest);
        return { ok: true, detail, previewTransport: selectedTransport };
      }
      const result =
        selectedTransport === "http"
          ? await previewManualChargeHttp(deps, record, readRequest, input)
          : selectedTransport === "devd"
            ? await previewManualChargeDevd(deps, record, readRequest, input)
            : await previewManualChargeSerial(deps, deviceId, readRequest, input);
      return result.ok ? { ...result, previewTransport: selectedTransport } : result;
    },
    [deps, markDeviceReadSuccess],
  );

  return { setManualChargePrefs, refreshChargeControlDetail, previewManualCharge };
}

export function useManualChargeControlCommand(
  deps: PowerCommandDeps,
): Pick<PowerCommands, "controlManualCharge"> {
  const { currentDeviceOperation, invalidateDeviceReads } = deps;

  const controlManualCharge = useCallback(
    async (deviceId: string, input: ManualChargeControlInput): Promise<CommandResult> => {
      const record = deps.core.recordsRef.current.find(
        (candidate) => candidate.target.deviceId === deviceId,
      );
      if (!record) return deviceNotFoundResult(deviceId);
      const selectedTransport = resolvePreferredTransport(record, deps.core.serialSessions.current);
      let request: ManualChargeControlRequest = { action: "stop" };
      if (input.action === "start_reviewed") {
        const { scope, transport, ...body } = input;
        if (scope !== deviceControlScope(record) || transport !== selectedTransport)
          return staleDeviceOperationResult();
        const detail = record.chargeControlDetail;
        if (
          !detail ||
          detail.readiness.action !== (input.confirm_loop ? "confirm_loop" : "start") ||
          detail.readiness.planned_path.bound !== input.expected_bound_path ||
          detail.summary.manual_active ||
          record.connectionState !== "online"
        )
          return {
            ok: false,
            error: {
              code: "manual_charge_preview_changed",
              message: "Current device state no longer matches the reviewed charge preview.",
              retryable: true,
              details: detail ?? null,
            },
          };
        request = body;
      }
      const operationToken = invalidateDeviceReads(deviceId);
      const successMessage = manualChargeSuccessMessage(input);
      if (selectedTransport === "http")
        return controlManualChargeHttp(
          deps,
          record,
          deviceId,
          request,
          operationToken,
          successMessage,
        );
      if (selectedTransport === "devd")
        return controlManualChargeDevd(
          deps,
          record,
          deviceId,
          request,
          operationToken,
          successMessage,
        );
      if (!record.target.mock)
        return controlManualChargeSerial(deps, deviceId, request, operationToken, successMessage);
      let detail: ChargeControlDetail;
      try {
        detail = await setDeviceManualChargeControl(record.target.baseUrl, request, {
          expectedDeviceId: record.target.deviceId,
        });
      } catch (error) {
        return chargeControlCommandFailure(deps, deviceId, operationToken, toErrorEnvelope(error));
      }
      if (!currentDeviceOperation(deviceId, operationToken)) return staleDeviceOperationResult();
      applyManualChargeSuccess(deps, deviceId, detail, successMessage);
      return { ok: true, message: successMessage, detail };
    },
    [currentDeviceOperation, deps, invalidateDeviceReads],
  );

  return { controlManualCharge };
}

export function useAdvancedPowerCommands(
  deps: PowerCommandDeps,
): Pick<PowerCommands, "setAdvancedPower" | "resetAdvancedPower"> {
  const { currentDeviceOperation, invalidateDeviceReads, records } = deps;

  const setAdvancedPower = useCallback(
    async (deviceId: string, advancedPower: AdvancedPowerInput): Promise<CommandResult> => {
      const record = records.find((candidate) => candidate.target.deviceId === deviceId);
      if (!record) return deviceNotFoundResult(deviceId);
      const operationToken = invalidateDeviceReads(deviceId);
      const selectedTransport = resolvePreferredTransport(record, deps.core.serialSessions.current);
      if (selectedTransport === "http")
        return setAdvancedPowerHttp(deps, record, deviceId, advancedPower, operationToken);
      if (selectedTransport === "devd") {
        const result = await setAdvancedPowerDevd(
          deps,
          record,
          deviceId,
          advancedPower,
          operationToken,
        );
        if (result) return result;
      } else if (!record.target.mock) {
        const result = await setAdvancedPowerSerial(deps, deviceId, advancedPower, operationToken);
        if (result) return result;
      }
      if (!currentDeviceOperation(deviceId, operationToken)) return staleDeviceOperationResult();
      invalidateDeviceReads(deviceId);
      deps.core.setRecords((current) =>
        current.map((candidate) =>
          candidate.target.deviceId === deviceId
            ? updateSerialSettings(
                candidate,
                { advanced_power: advancedPower },
                "mock",
                "Advanced power settings updated",
              )
            : candidate,
        ),
      );
      return { ok: true };
    },
    [currentDeviceOperation, deps, invalidateDeviceReads, records],
  );

  const resetAdvancedPower = useCallback(
    async (deviceId: string): Promise<CommandResult> => {
      const record = records.find((candidate) => candidate.target.deviceId === deviceId);
      if (!record) return deviceNotFoundResult(deviceId);
      const operationToken = invalidateDeviceReads(deviceId);
      const selectedTransport = resolvePreferredTransport(record, deps.core.serialSessions.current);
      if (selectedTransport === "http")
        return resetAdvancedPowerHttp(deps, record, deviceId, operationToken);
      if (selectedTransport === "devd") {
        const result = await resetAdvancedPowerDevd(deps, record, deviceId, operationToken);
        if (result) return result;
      } else if (!record.target.mock) {
        const result = await resetAdvancedPowerSerial(deps, deviceId, operationToken);
        if (result) return result;
      }
      if (!currentDeviceOperation(deviceId, operationToken)) return staleDeviceOperationResult();
      invalidateDeviceReads(deviceId);
      deps.core.setRecords((current) =>
        current.map((candidate) =>
          candidate.target.deviceId === deviceId
            ? updateSerialSettings(
                candidate,
                {
                  advanced_power: defaultDeviceSettings().advanced_power,
                  advanced_power_capabilities: defaultDeviceSettings().advanced_power_capabilities,
                },
                "mock",
                "Advanced power settings reset",
              )
            : candidate,
        ),
      );
      return { ok: true };
    },
    [currentDeviceOperation, deps, invalidateDeviceReads, records],
  );

  return { setAdvancedPower, resetAdvancedPower };
}

export function usePowerCommands(
  core: DeviceRegistryCore,
  records: DeviceRecord[],
  reads: DeviceReads,
): PowerCommands {
  const {
    beginDeviceRead,
    currentDeviceOperation,
    invalidateDeviceReads,
    markDeviceReadSuccess,
    setSerialCommandError,
    updateDevdSerialSnapshot,
  } = reads;
  const deps = useMemo<PowerCommandDeps>(
    () => ({
      core,
      records,
      currentDeviceOperation,
      invalidateDeviceReads,
      setSerialCommandError,
      beginDeviceRead,
      markDeviceReadSuccess,
      updateDevdSerialSnapshot,
    }),
    [
      beginDeviceRead,
      core,
      currentDeviceOperation,
      invalidateDeviceReads,
      markDeviceReadSuccess,
      records,
      setSerialCommandError,
      updateDevdSerialSnapshot,
    ],
  );

  const chargeReads = useChargeReadCommands(deps);
  const manualChargeControl = useManualChargeControlCommand(deps);
  const advancedPower = useAdvancedPowerCommands(deps);

  return { ...chargeReads, ...manualChargeControl, ...advancedPower };
}
