import { bridgeAuthToken, isMockBaseUrl } from "./client";
import type { UpsStatus } from "./types";

export type StatusStream = {
  close: () => void;
};
const APP_SESSION_QUERY_PARAM = "app_session";

export function subscribeStatusStream(
  baseUrl: string,
  callbacks: {
    onStatus: (status: UpsStatus) => void;
    onHeartbeat: () => void;
    onError: (error: Event) => void;
  },
  options: { bridgeAuth?: boolean } = {},
): StatusStream {
  if (isMockBaseUrl(baseUrl)) {
    return { close: () => undefined };
  }

  const params = new URLSearchParams();
  const token = options.bridgeAuth ? bridgeAuthToken(baseUrl) : null;
  if (token) params.set(APP_SESSION_QUERY_PARAM, token);
  const query = params.toString();
  const eventSource = new EventSource(`${baseUrl}/api/v1/status${query ? `?${query}` : ""}`);

  eventSource.addEventListener("status", (event) => {
    let status: UpsStatus;
    try {
      status = JSON.parse((event as MessageEvent<string>).data) as UpsStatus;
    } catch {
      callbacks.onError(event);
      return;
    }
    if (!status || typeof status !== "object") {
      callbacks.onError(event);
      return;
    }
    callbacks.onStatus(status);
  });

  eventSource.addEventListener("heartbeat", () => {
    callbacks.onHeartbeat();
  });

  eventSource.onerror = (event) => {
    callbacks.onError(event);
  };

  return {
    close: () => eventSource.close(),
  };
}
