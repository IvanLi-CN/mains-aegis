import type { Gauge } from "lucide-react";
import type { ReactNode } from "react";

export function InfoPanel({
  title,
  icon: Icon,
  children,
  className,
}: {
  title: string;
  icon: typeof Gauge;
  children: ReactNode;
  className?: string;
}) {
  return (
    <section className={className ? `info-panel ${className}` : "info-panel"}>
      <header>
        <Icon size={18} />
        <h2>{title}</h2>
      </header>
      {children}
    </section>
  );
}

export function MetricLine({
  label,
  value,
  title,
}: {
  label: string;
  value: string;
  title?: string;
}) {
  return (
    <div className="metric-line" title={title}>
      <span>{label}</span>
      <strong>{value}</strong>
    </div>
  );
}
