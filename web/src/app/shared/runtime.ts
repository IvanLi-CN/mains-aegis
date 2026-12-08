import { isPublicStaticApp } from "../../api/client";

export const envRuntimeMode = (import.meta.env.VITE_APP_RUNTIME_MODE ?? "").trim();
export const rawEnvDevdTarget = (
  import.meta.env.VITE_DEFAULT_DEVD_URL ??
  import.meta.env.VITE_DEVD_API_BASE ??
  ""
).trim();
export const envDevdTarget = rawEnvDevdTarget || "same-origin";
export const lightBrandLogoAsset = "mains-aegis-logo-mark-color-light.svg";
export const darkBrandLogoAsset = "mains-aegis-logo-mark-color-dark.svg";

export function resolveDevdTarget(
  initialDevdTarget: string | undefined,
  hostedHttpServiceApp: boolean,
  demoMode: boolean,
): string | null {
  if (demoMode && !hostedHttpServiceApp && !initialDevdTarget && !rawEnvDevdTarget) return null;
  if (
    (isPublicStaticApp() || envRuntimeMode === "public_static") &&
    !initialDevdTarget &&
    !rawEnvDevdTarget
  )
    return null;
  const candidate = (
    initialDevdTarget ?? (hostedHttpServiceApp ? "same-origin" : envDevdTarget)
  ).trim();
  if (!candidate) return null;
  return candidate;
}

export function resolveBrandLogoAsset(
  _searchParams: URLSearchParams,
  _demoMode: boolean,
  demoTheme: "light" | "dark" | null = null,
): string {
  return demoTheme === "dark" ? darkBrandLogoAsset : lightBrandLogoAsset;
}

export function resolveDemoTheme(
  searchParams: URLSearchParams,
  demoMode: boolean,
): "light" | "dark" | null {
  if (!demoMode) return null;
  const requested = searchParams.get("theme")?.trim();
  return requested === "light" || requested === "dark" ? requested : null;
}
