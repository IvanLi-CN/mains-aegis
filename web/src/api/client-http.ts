import type { ApiErrorEnvelope } from "./types";

export function parseJsonPayload<T>(text: string): T | ApiErrorEnvelope | null {
  if (!text) return null;
  try {
    return JSON.parse(text) as T | ApiErrorEnvelope;
  } catch {
    return null;
  }
}

export function requestPathname(path: string): string {
  try {
    return new URL(path, "http://localhost").pathname;
  } catch {
    return path.split(/[?#]/, 1)[0] ?? path;
  }
}

export function describeHttpFailure(
  response: Response,
  path: string,
  responseText: string,
): string {
  if (path === "/api/v1/defmt/decode" && response.status >= 500) {
    return "defmt decode API is unavailable. Check that the Web dev server proxies /api to the running mains-aegis-devd instance.";
  }
  const statusText = response.statusText || "request failed";
  const body = responseText.trim();
  return body ? `${statusText}: ${body.slice(0, 160)}` : statusText;
}
