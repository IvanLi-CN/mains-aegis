import { afterEach, describe, expect, test } from "bun:test";

import { startDemoRuntime, stopDemoRuntime } from "../../demo/runtime";
import { navigationHref } from "./route";

type FakeWindow = {
  location: { href: string; search: string; origin: string; pathname: string; hash: string };
  history: { state: unknown; replaceState(state: unknown, title: string, href: string): void };
};

const globalWithWindow = globalThis as unknown as { window?: FakeWindow };

function installWindow(href: string): FakeWindow {
  const url = new URL(href);
  const fake: FakeWindow = {
    location: {
      href: url.href,
      search: url.search,
      origin: url.origin,
      pathname: url.pathname,
      hash: url.hash,
    },
    history: {
      state: null,
      replaceState(_state, _title, next) {
        const resolved = new URL(next, url.origin);
        fake.location.href = resolved.href;
        fake.location.search = resolved.search;
        fake.location.pathname = resolved.pathname;
        fake.location.hash = resolved.hash;
      },
    },
  };
  globalWithWindow.window = fake;
  return fake;
}

afterEach(() => {
  stopDemoRuntime();
  delete globalWithWindow.window;
});

describe("demo navigation href", () => {
  test("the scene follows the destination route, not the page being left", () => {
    installWindow("https://mains-aegis.example/?demo=fleet");
    startDemoRuntime("?demo=fleet");
    expect(navigationHref("/devices/mains-aegis-a1b2c3/power")).toBe(
      "/devices/mains-aegis-a1b2c3/power?demo=device-power",
    );
    expect(navigationHref("/devices/mains-aegis-a1b2c3/api")).toBe(
      "/devices/mains-aegis-a1b2c3/api?demo=device-api",
    );
  });

  test("the destination keeps the preset and viewer state the link carries", () => {
    installWindow("https://mains-aegis.example/?demo=fleet&d_preset=large&d_net=slow");
    startDemoRuntime("?demo=fleet&d_preset=large&d_net=slow");
    expect(navigationHref("/devices/mains-aegis-a1b2c3/power")).toBe(
      "/devices/mains-aegis-a1b2c3/power?demo=device-power&d_preset=large&d_net=slow",
    );
  });
});
