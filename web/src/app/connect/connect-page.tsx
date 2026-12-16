import { useCallback, useMemo, useState } from "react";

import { isHostedHttpServiceApp, isPublicStaticApp, toErrorEnvelope } from "../../api/client";
import type { DevdDevice } from "../../api/types";
import { useDeviceRegistry } from "../../device-registry/context";
import { isWebSerialSupported } from "../../serial/transport";
import { timeAgo } from "../../utils/format";
import { errorFeedback } from "../shared/feedback";
import { PageLayout } from "../shared/page-layout";
import { envDevdTarget, envRuntimeMode } from "../shared/runtime";
import type { FleetDiscoveryStatus, SharedDevdDiscovery, UiFeedback } from "../shared/types";
import { ConnectPageHeading } from "./connect-bits";
import {
  DevdDiscoveryPanel,
  type DevdFirmwareOverride,
  type DevdMessaging,
} from "./connect-devd-panel";
import { LanConnectPanel, LanScanPanel, useLanConnect } from "./connect-lan-panel";
import {
  type BrowserLanCapability,
  type ConnectDemoPreset,
  type ConnectRuntimeMode,
  detectBrowserLanCapability,
  resolveConnectDemoPreset,
  resolveConnectRuntimeMode,
} from "./connect-runtime";
import { SavedDevicesPanel } from "./connect-saved-devices";
import { UsbConnectPanel } from "./connect-usb-panel";

export function ConnectPage({
  initialDevdTarget,
  hostedHttpServiceApp = isHostedHttpServiceApp(),
  sharedDevdDiscovery,
}: {
  initialDevdTarget?: string;
  hostedHttpServiceApp?: boolean;
  sharedDevdDiscovery?: SharedDevdDiscovery;
}) {
  const { records, demoSeed, resetDemo } = useDeviceRegistry();
  const demoMode = demoSeed !== null;
  const setup = useConnectSetup({
    initialDevdTarget,
    hostedHttpServiceApp,
    sharedDevdDiscovery,
    demoMode,
  });
  const devdMessaging = useDevdMessaging(sharedDevdDiscovery);
  const lan = useLanConnect({
    publicStaticBuild: setup.publicStaticBuild,
    browserLanCapability: setup.browserLanCapability,
    runtimeMode: setup.runtimeMode,
    demoPreset: setup.connectDemoPreset,
  });

  return (
    <PageLayout className="connect-wide">
      <ConnectPageHeading
        description={[
          setup.devdTarget ? `devd ${setup.devdSummary}` : "no devd target",
          `${setup.devdDevices.length} ${setup.devdDevices.length === 1 ? "record" : "records"}`,
          `${records.length} saved`,
          setup.showFallbackConnectPanels
            ? setup.serialSupported
              ? "Web Serial ready"
              : "Web Serial unavailable"
            : null,
          setup.devdDiscoveryOnly
            ? "LAN via devd"
            : setup.showLanScanPanel
              ? "LAN direct + CIDR scan"
              : "LAN direct",
        ]
          .filter(Boolean)
          .join(" · ")}
      />
      {setup.devdTarget ? (
        <DevdDiscoveryPanel
          devdTarget={setup.devdTarget}
          devdDevices={setup.devdDevices}
          devdStatus={setup.devdStatus}
          devdLastUpdatedLabel={setup.devdLastUpdatedLabel}
          devdSummary={setup.devdSummary}
          messaging={devdMessaging}
        />
      ) : null}

      {setup.showFallbackConnectPanels ? (
        <div className="connect-grid secondary-connect-grid" data-evidence-target="usb-connect">
          <UsbConnectPanel demoMode={demoMode} />
          <LanConnectPanel
            model={lan}
            showLanFallback={setup.showLanFallback}
            demoMode={demoMode}
            publicStaticBuild={setup.publicStaticBuild}
            browserLanCapability={setup.browserLanCapability}
            resetDemo={resetDemo}
          />
          {setup.showLanScanPanel ? (
            <LanScanPanel model={lan} browserLanCapability={setup.browserLanCapability} />
          ) : null}
        </div>
      ) : null}

      <SavedDevicesPanel
        onChannelSwitched={(transport) => {
          if (transport === "devd" || transport === "http") {
            void devdMessaging.refreshDevdDiscovery();
          }
        }}
      />
    </PageLayout>
  );
}

type ConnectSetup = {
  devdTarget: string;
  devdDevices: DevdDevice[];
  devdStatus: FleetDiscoveryStatus;
  devdLastUpdatedLabel: string;
  devdSummary: string;
  runtimeMode: ConnectRuntimeMode;
  browserLanCapability: BrowserLanCapability;
  publicStaticBuild: boolean;
  showLanScanPanel: boolean;
  showLanFallback: boolean;
  showFallbackConnectPanels: boolean;
  devdDiscoveryOnly: boolean;
  serialSupported: boolean;
  connectDemoPreset: ConnectDemoPreset | null;
};

function useConnectSetup({
  initialDevdTarget,
  hostedHttpServiceApp,
  sharedDevdDiscovery,
  demoMode,
}: {
  initialDevdTarget?: string;
  hostedHttpServiceApp: boolean;
  sharedDevdDiscovery?: SharedDevdDiscovery;
  demoMode: boolean;
}): ConnectSetup {
  const [fallbackDevdTarget] = useState(() =>
    demoMode
      ? (initialDevdTarget ?? "mock:devd")
      : (initialDevdTarget ?? (hostedHttpServiceApp ? "same-origin" : envDevdTarget)),
  );
  const [queryMockBrowserCapability] = useState(
    () => new URLSearchParams(window.location.search).get("mock_browser_capability")?.trim() || "",
  );
  const [connectDemoPreset] = useState(() =>
    resolveConnectDemoPreset(new URLSearchParams(window.location.search), demoMode),
  );
  const serialSupported = isWebSerialSupported();
  const devdDiscoveryOnly = hostedHttpServiceApp;
  // A discovery hook that deliberately reports no devd must win over the
  // fallback target, otherwise a public static build re-creates one.
  const devdTarget = sharedDevdDiscovery
    ? (sharedDevdDiscovery.devdTarget ?? "")
    : fallbackDevdTarget;
  const devdDevices = sharedDevdDiscovery?.devdDevices ?? [];
  const devdStatus = sharedDevdDiscovery?.status ?? "checking";
  const devdLastUpdated = sharedDevdDiscovery?.lastUpdated ?? null;
  const runtimeMode = resolveConnectRuntimeMode({
    hostedHttpServiceApp,
    devdTarget,
  });
  const browserLanCapability = useMemo(() => {
    if (demoMode && queryMockBrowserCapability === "supported") {
      return detectBrowserLanCapability({
        isSecureContext: true,
        userAgent:
          "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
      });
    }
    if (demoMode && queryMockBrowserCapability === "unsupported") {
      return detectBrowserLanCapability({
        isSecureContext: false,
        userAgent:
          "Mozilla/5.0 AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15",
      });
    }
    return detectBrowserLanCapability();
  }, [demoMode, queryMockBrowserCapability]);
  const publicStaticBuild = isPublicStaticApp() || envRuntimeMode === "public_static";
  const showLanScanPanel = publicStaticBuild;
  const devdSummary =
    devdStatus === "checking"
      ? "checking"
      : devdStatus === "available"
        ? "reachable"
        : "not reachable";
  const showLanFallback =
    !devdDiscoveryOnly &&
    (runtimeMode === "standalone_no_devd" ||
      runtimeMode === "public_static" ||
      devdStatus === "unavailable");
  const showFallbackConnectPanels = !devdDiscoveryOnly;
  const devdLastUpdatedLabel = devdLastUpdated ? timeAgo(devdLastUpdated) : "not yet";
  return {
    devdTarget,
    devdDevices,
    devdStatus,
    devdLastUpdatedLabel,
    devdSummary,
    runtimeMode,
    browserLanCapability,
    publicStaticBuild,
    showLanScanPanel,
    showLanFallback,
    showFallbackConnectPanels,
    devdDiscoveryOnly,
    serialSupported,
    connectDemoPreset,
  };
}

function useDevdMessaging(sharedDevdDiscovery?: SharedDevdDiscovery): DevdMessaging {
  const [devdMessage, setDevdMessage] = useState<UiFeedback | null>(null);
  const [devdFirmwareOverrideMessage, setDevdFirmwareOverrideMessage] = useState<UiFeedback | null>(
    null,
  );
  const [devdFirmwareOverride, setDevdFirmwareOverride] = useState<DevdFirmwareOverride | null>(
    null,
  );
  const refreshDevdDiscovery = useCallback(
    async (options: { clearMessage?: boolean } = {}) => {
      if (options.clearMessage) {
        setDevdMessage(null);
        setDevdFirmwareOverrideMessage(null);
        setDevdFirmwareOverride(null);
      }
      if (!sharedDevdDiscovery) return;
      const result = await sharedDevdDiscovery.refresh();
      if (!result.ok && options.clearMessage)
        setDevdMessage(errorFeedback(toErrorEnvelope(result.error)));
    },
    [sharedDevdDiscovery],
  );
  const visibleDevdMessage = devdFirmwareOverrideMessage ?? devdMessage;
  const dismissDevdMessage = useCallback(() => {
    setDevdMessage(null);
    setDevdFirmwareOverrideMessage(null);
  }, []);
  return {
    devdMessage,
    setDevdMessage,
    devdFirmwareOverrideMessage,
    setDevdFirmwareOverrideMessage,
    devdFirmwareOverride,
    setDevdFirmwareOverride,
    visibleDevdMessage,
    dismissDevdMessage,
    refreshDevdDiscovery,
  };
}
