import { Cable } from "lucide-react";

import type { DeviceRecord } from "../../api/types";
import { InfoPanel, MetricLine } from "../shared/info-panel";
import { PageLayout } from "../shared/page-layout";
import { UsbDeveloperConsole } from "../shared/usb-console";

export function ApiDebugPage({ record }: { record: DeviceRecord }) {
  const payload = {
    identity: record.identity,
    network: record.network,
    settings: record.settings,
    status: record.status,
    error: record.error
      ? {
          code: record.error.code,
          message: record.error.message,
          retryable: record.error.retryable,
        }
      : null,
    serial: record.serial
      ? { connected: record.serial.connected, protocol: record.serial.protocol }
      : null,
  };
  return (
    <PageLayout>
      <div className="api-layout">
        <InfoPanel title="Endpoints" icon={Cable}>
          <MetricLine label="Ping" value="/api/v1/ping" />
          <MetricLine label="Identity" value="/api/v1/identity" />
          <MetricLine label="Network" value="/api/v1/network" />
          <MetricLine label="Status" value="/api/v1/status" />
          <MetricLine label="SSE" value="Accept: text/event-stream" />
          <MetricLine
            label="USB CDC"
            value={record.serial?.connected ? "JSONL frames" : "not connected"}
          />
        </InfoPanel>
        <pre className="json-view">{JSON.stringify(payload, null, 2)}</pre>
      </div>
      {record.serial ? (
        <UsbDeveloperConsole logs={record.serial.logs} trace={record.serial.trace} />
      ) : null}
    </PageLayout>
  );
}
