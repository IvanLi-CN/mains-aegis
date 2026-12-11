import type { ReactNode } from "react";
import { Badge } from "../../components/ui/badge";
import type { FirmwareCatalogSource } from "../../firmware/catalog";

export function SourceBadge({ source }: { source: FirmwareCatalogSource }) {
  const label = formatSourceLabel(source);
  const className =
    source === "github_release"
      ? "ui-badge-info"
      : source === "bundled_overrides_release"
        ? "ui-badge-warning"
        : "ui-badge-ok";
  return <Badge className={className}>{label}</Badge>;
}

export function formatSourceLabel(source: FirmwareCatalogSource) {
  return source === "github_release"
    ? "GitHub Release"
    : source === "bundled_overrides_release"
      ? "Bundled override"
      : "Bundled";
}

export function StatusTile({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="firmware-status-tile">
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}

export function IdentityRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="firmware-identity-row">
      <span>{label}</span>
      <code title={value}>{value}</code>
    </div>
  );
}

export function MetricRow({
  label,
  value,
  wide = false,
}: {
  label: string;
  value: ReactNode;
  wide?: boolean;
}) {
  return (
    <div className={`firmware-metric-row ${wide ? "is-wide" : ""}`}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}
