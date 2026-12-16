import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./app/App";
import { resolveSpaFallbackInitialPath, restoreSpaFallbackHash } from "./app/spaFallback";
import { isDemoSurface, startDemoRuntime } from "./demo/runtime";
import { DeviceRegistryProvider } from "./device-registry/DeviceRegistry";
import { PwaInstallRuntime } from "./pwa/PwaInstallRuntime";
import { PwaUpdateRuntime } from "./pwa/PwaUpdateRuntime";
import "./styles/tokens.css";
import "./styles/globals.css";
import "./styles/demo.css";
import "./styles/feedback.css";

const searchParams = new URLSearchParams(window.location.search);
const initialPath = resolveSpaFallbackInitialPath(searchParams);
restoreSpaFallbackHash(searchParams);

const rootElement = document.getElementById("root");
if (!rootElement) throw new Error("Missing #root element");

// Demo bootstrap is a precondition of rendering: a failed install stops the
// app instead of degrading into real device APIs.
const demoState = isDemoSurface() ? startDemoRuntime(window.location.search) : null;

if (demoState?.status === "failed") {
  rootElement.innerHTML = "";
  const surface = document.createElement("div");
  surface.className = "demo-boot-error";
  surface.setAttribute("role", "alert");
  surface.innerHTML = [
    "<h1>Demo failed to start</h1>",
    "<p>The demo runtime could not be prepared, so no device data was requested.</p>",
    `<pre>${demoState.error.replace(/[<>&]/g, (character) => `&#${character.charCodeAt(0)};`)}</pre>`,
    // The demo bundle owns every route it serves, so the normal console is not
    // reachable from it.
    ...(import.meta.env.VITE_DEMO_BUILD ? [] : ['<p><a href="/">Open the normal console</a></p>']),
  ].join("");
  rootElement.append(surface);
} else {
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
}
