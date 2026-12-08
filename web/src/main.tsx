import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import { resolveSpaFallbackInitialPath, restoreSpaFallbackHash } from "./app/spaFallback";
import { DeviceRegistryProvider } from "./device-registry/DeviceRegistry";
import { PwaInstallRuntime } from "./pwa/PwaInstallRuntime";
import { PwaUpdateRuntime } from "./pwa/PwaUpdateRuntime";
import "./styles/tokens.css";
import "./styles/globals.css";

const searchParams =
  typeof window === "undefined"
    ? new URLSearchParams()
    : new URLSearchParams(window.location.search);
const initialPath = resolveSpaFallbackInitialPath(searchParams);
restoreSpaFallbackHash(searchParams);

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("Missing #root element");

createRoot(rootElement).render(
  <StrictMode>
    <DeviceRegistryProvider>
      <PwaInstallRuntime>
        <PwaUpdateRuntime>
          <App initialPath={initialPath} />
        </PwaUpdateRuntime>
      </PwaInstallRuntime>
    </DeviceRegistryProvider>
  </StrictMode>,
);
