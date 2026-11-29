import { test, expect } from "@playwright/test";
import AxeBuilder from "@axe-core/playwright";
import WebSocket from "ws";

test("plan form validates input and displays a labelled fallback", async ({
  page,
}) => {
  await page.goto("/");
  await page
    .getByRole("button", { name: "Create my cleaner-air plan" })
    .click();
  await expect(page.getByLabel("City or neighbourhood")).toBeFocused();
  await page.getByLabel("City or neighbourhood").fill("Delhi");
  await page
    .getByLabel("Who is at home?")
    .selectOption({ label: "Young children" });
  await page
    .getByLabel("Usual travel")
    .selectOption({ label: "Car or two-wheeler" });
  await page
    .getByLabel("Home situation")
    .selectOption({ label: "Near a busy road" });
  await page.getByLabel("What needs to work today?").fill("School pickup");
  await page
    .getByRole("button", { name: "Create my cleaner-air plan" })
    .click();
  await expect(
    page.getByRole("heading", { name: "Your practical plan" }),
  ).toBeVisible();
  await expect(page.locator("#source")).toContainText("Safety fallback");
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});

test("a failed new plan does not leave stale advice visible", async ({
  page,
}) => {
  const headers = { "cf-connecting-ip": `stale-${Date.now()}` };
  await page.setExtraHTTPHeaders(headers);
  await page.goto("/");
  await page.getByLabel("City or neighbourhood").fill("Delhi");
  await page
    .getByLabel("Who is at home?")
    .selectOption({ label: "Young children" });
  await page
    .getByLabel("Usual travel")
    .selectOption({ label: "Car or two-wheeler" });
  await page
    .getByLabel("Home situation")
    .selectOption({ label: "Near a busy road" });
  await page.getByLabel("What needs to work today?").fill("School pickup");
  await page
    .getByRole("button", { name: "Create my cleaner-air plan" })
    .click();
  await expect(page.locator("#result")).toBeVisible();
  const profile = {
    location: "Delhi",
    household: "Adults",
    travel: "Bus",
    home: "Apartment",
    priorities: "Errands",
  };
  for (let i = 0; i < 9; i++)
    expect(
      (
        await page.request.post("/api/plan", { data: profile, headers })
      ).status(),
    ).toBe(200);
  await page
    .getByRole("button", { name: "Create my cleaner-air plan" })
    .click();
  await expect(page.locator("#result")).toBeHidden();
  await expect(page.locator("#error")).toContainText("daily plan limit");
});

test("public visitors cannot delete pledges", async ({ request }) => {
  const response = await request.post("/api/delete", {
    data: { id: "someone-elses-pledge" },
  });
  expect([401, 403, 404]).toContain(response.status());
});

test("direct WebSocket writes are denied while public reads remain available", async ({
  page,
  request,
}) => {
  await page.goto("/");
  const text = `__unauthorized-${Date.now()}__`;
  const ack = await page.evaluate(async (value) => {
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(
        `${location.protocol === "https:" ? "wss:" : "ws:"}//${location.host}/api/live`,
      );
      const timeout = setTimeout(() => {
        ws.close();
        reject(new Error("No mutation acknowledgement"));
      }, 10000);
      ws.onopen = () =>
        ws.send(
          JSON.stringify({
            type: "core.put",
            payload: {
              collection: "items",
              recordId: value,
              data: { text: value },
              requestId: value,
            },
          }),
        );
      ws.onmessage = (event) => {
        const message = JSON.parse(event.data);
        if (
          message.type === "records.ack" &&
          message.payload.requestId === value
        ) {
          clearTimeout(timeout);
          ws.close();
          resolve(message.payload);
        }
      };
      ws.onerror = () => {
        clearTimeout(timeout);
        reject(new Error("WebSocket error"));
      };
    });
  }, text);
  expect(ack.success).toBe(false);
  expect(ack.error).toMatch(/denied/i);
  const records = await (await request.get("/api/items")).json();
  expect(records.some((record) => record.text === text)).toBe(false);
  expect(
    (
      await request.post("/api/tools/execute", {
        headers: { "X-App-Action": "true" },
        data: {},
      })
    ).status(),
  ).toBe(404);
});

test("public pledge writes are bounded by an independent durable limit", async ({
  request,
}) => {
  const headers = { "cf-connecting-ip": `pledge-test-${Date.now()}` };
  for (let i = 0; i < 10; i++) {
    const response = await request.post("/api/items", {
      headers,
      data: { text: `__quota_test_${i}__` },
    });
    expect(response.status()).toBe(200);
  }
  const limited = await request.post("/api/items", {
    headers,
    data: { text: "__quota_test_over__" },
  });
  expect(limited.status()).toBe(429);
  expect(Number(limited.headers()["retry-after"])).toBeGreaterThan(0);
});

test("forged privileged WebSocket headers cannot authorize record creation", async ({
  request,
}) => {
  const id = `__forged-${Date.now()}__`;
  const ack = await new Promise((resolve, reject) => {
    const socket = new WebSocket("ws://127.0.0.1:5198/api/live", {
      headers: { "X-App-Action": "true", "X-User-Id": "forged" },
    });
    const timeout = setTimeout(() => {
      socket.terminate();
      reject(new Error("No acknowledgement"));
    }, 10000);
    socket.on("open", () =>
      socket.send(
        JSON.stringify({
          type: "core.put",
          payload: {
            collection: "items",
            recordId: id,
            data: { text: id },
            requestId: id,
          },
        }),
      ),
    );
    socket.on("message", (payload) => {
      const message = JSON.parse(payload.toString());
      if (message.type === "records.ack" && message.payload.requestId === id) {
        clearTimeout(timeout);
        socket.close();
        resolve(message.payload);
      }
    });
    socket.on("error", (error) => {
      clearTimeout(timeout);
      reject(error);
    });
  });
  expect(ack.success).toBe(false);
  const records = await (await request.get("/api/items")).json();
  expect(records.some((record) => record.text === id)).toBe(false);
});

test("pledge routes reject forged identity and invalid or cross-origin writes", async ({
  request,
}) => {
  const forged = await request.get("/api/items", {
    headers: { authorization: "Bearer forged-token" },
  });
  expect(forged.status()).toBe(401);
  const crossOrigin = await request.post("/api/items", {
    headers: { origin: "https://untrusted.example" },
    data: { text: "A valid pledge" },
  });
  expect(crossOrigin.status()).toBe(403);
  const blank = await request.post("/api/items", { data: { text: "  " } });
  expect(blank.status()).toBe(400);
  const tooLong = await request.post("/api/items", {
    data: { text: "x".repeat(241) },
  });
  expect(tooLong.status()).toBe(400);
});

test("the real durable rate limiter stops repeated requests", async ({
  request,
}) => {
  const profile = {
    location: "Delhi",
    household: "Adults",
    travel: "Bus",
    home: "Apartment",
    priorities: "Errands",
  };
  const headers = { "cf-connecting-ip": `test-${Date.now()}` };
  for (let i = 0; i < 10; i++) {
    expect(
      (await request.post("/api/plan", { data: profile, headers })).status(),
    ).toBe(200);
  }
  const limited = await request.post("/api/plan", { data: profile, headers });
  expect(limited.status()).toBe(429);
  expect(Number(limited.headers()["retry-after"])).toBeGreaterThan(0);
});

test("a pledge appears in a second visitor session without reloading", async ({
  browser,
}) => {
  const first = await browser.newContext();
  const second = await browser.newContext();
  try {
    const alice = await first.newPage();
    const bob = await second.newPage();
    await Promise.all([
      alice.goto("http://127.0.0.1:5198/"),
      bob.goto("http://127.0.0.1:5198/"),
    ]);
    await expect(bob.locator("#live-status")).toContainText("connected");
    const text = `__test-${Date.now()}__ Share a ride to school`;
    await alice.getByLabel("Community pledge").fill(text);
    await alice.getByRole("button", { name: "Share pledge" }).click();
    await expect(alice.getByText(text)).toBeVisible();
    await expect(bob.getByText(text)).toBeVisible({ timeout: 10000 });
  } finally {
    await first.close();
    await second.close();
  }
});

test("weather search renders selected location and historical values", async ({
  page,
}) => {
  await page.route("https://geocoding-api.open-meteo.com/**", (route) =>
    route.fulfill({
      json: {
        results: [
          {
            name: "Delhi",
            admin1: "Delhi",
            country: "India",
            latitude: 28.67,
            longitude: 77.22,
          },
        ],
      },
      headers: { "access-control-allow-origin": "*" },
    }),
  );
  await page.route("https://api.open-meteo.com/**", (route) =>
    route.fulfill({
      json: {
        timezone: "Asia/Kolkata",
        current: {
          time: "2026-11-29T12:00",
          temperature_2m: 20,
          relative_humidity_2m: 50,
          wind_speed_10m: 8,
        },
        daily: {
          time: ["2026-11-28", "2026-11-29"],
          temperature_2m_max: [22, 23],
          temperature_2m_min: [12, 13],
          precipitation_sum: [0, 0],
        },
      },
      headers: { "access-control-allow-origin": "*" },
    }),
  );
  await page.route("https://air-quality-api.open-meteo.com/**", (route) =>
    route.fulfill({
      json: {
        timezone: "Asia/Kolkata",
        current: { time: "2026-11-29T12:00", pm2_5: 45 },
        hourly: {
          time: ["2026-11-28T00:00", "2026-11-28T01:00"],
          pm2_5: [20, 30],
        },
      },
      headers: { "access-control-allow-origin": "*" },
    }),
  );
  await page.goto("/weather.html");
  await page.getByRole("button", { name: "Find locations" }).click();
  await page.getByRole("button", { name: "Show conditions" }).click();
  await expect(
    page.getByRole("heading", { name: "Delhi, Delhi, India" }),
  ).toBeVisible();
  await expect(page.locator("#history")).toContainText("25 µg/m³");
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});

test("air history remains available if the weather service fails", async ({
  page,
}) => {
  await page.route("https://geocoding-api.open-meteo.com/**", (route) =>
    route.fulfill({
      json: {
        results: [
          {
            name: "Delhi",
            country: "India",
            latitude: 28.67,
            longitude: 77.22,
          },
        ],
      },
      headers: { "access-control-allow-origin": "*" },
    }),
  );
  await page.route("https://api.open-meteo.com/**", (route) => route.abort());
  await page.route("https://air-quality-api.open-meteo.com/**", (route) =>
    route.fulfill({
      json: {
        timezone: "Asia/Kolkata",
        current: { time: "2026-11-29T12:00", pm2_5: 45 },
        hourly: {
          time: ["2026-11-28T00:00", "2026-11-28T01:00", "2026-11-29T00:00"],
          pm2_5: [20, 30, 45],
        },
      },
      headers: { "access-control-allow-origin": "*" },
    }),
  );
  await page.goto("/weather.html");
  await page.getByRole("button", { name: "Find locations" }).click();
  await page.getByRole("button", { name: "Show conditions" }).click();
  await expect(page.locator("#temperature")).toHaveText("Not available");
  await expect(page.locator("#history")).toContainText("25 µg/m³");
  await expect(page.locator("#history")).not.toContainText("2026-11-29");
});

test("weather page keeps available conditions when the air service fails", async ({
  page,
}) => {
  await page.route("https://geocoding-api.open-meteo.com/**", (route) =>
    route.fulfill({
      json: {
        results: [
          {
            name: "Delhi",
            country: "India",
            latitude: 28.67,
            longitude: 77.22,
          },
        ],
      },
      headers: { "access-control-allow-origin": "*" },
    }),
  );
  await page.route("https://api.open-meteo.com/**", (route) =>
    route.fulfill({
      json: {
        timezone: "Asia/Kolkata",
        current: { temperature_2m: 20 },
        daily: { time: [] },
      },
      headers: { "access-control-allow-origin": "*" },
    }),
  );
  await page.route("https://air-quality-api.open-meteo.com/**", (route) =>
    route.abort(),
  );
  await page.goto("/weather.html");
  await page.getByRole("button", { name: "Find locations" }).click();
  await page.getByRole("button", { name: "Show conditions" }).click();
  await expect(page.locator("#temperature")).toHaveText("20 °C");
  await expect(page.locator("#pm")).toHaveText("Not available");
  await expect(page.getByRole("status")).toContainText(
    "Some data is unavailable",
  );
});

test("weather search exposes a clear accessible empty state", async ({
  page,
}) => {
  await page.route("https://geocoding-api.open-meteo.com/**", (route) =>
    route.fulfill({
      json: { results: [] },
      headers: { "access-control-allow-origin": "*" },
    }),
  );
  await page.goto("/weather.html");
  await page.getByLabel("City or town").fill("Nowhere");
  await page.getByRole("button", { name: "Find locations" }).click();
  await expect(page.getByRole("status")).toContainText(
    "No matching locations found",
  );
  await expect(
    page.getByRole("button", { name: "Find locations" }),
  ).toBeEnabled();
  const results = await new AxeBuilder({ page }).analyze();
  expect(results.violations).toEqual([]);
});

test("weather page reports a retryable failure when both data services fail", async ({
  page,
}) => {
  await page.route("https://geocoding-api.open-meteo.com/**", (route) =>
    route.fulfill({
      json: {
        results: [
          {
            name: "Delhi",
            country: "India",
            latitude: 28.67,
            longitude: 77.22,
          },
        ],
      },
      headers: { "access-control-allow-origin": "*" },
    }),
  );
  await page.route("https://api.open-meteo.com/**", (route) => route.abort());
  await page.route("https://air-quality-api.open-meteo.com/**", (route) =>
    route.abort(),
  );
  await page.goto("/weather.html");
  await page.getByRole("button", { name: "Find locations" }).click();
  await page.getByRole("button", { name: "Show conditions" }).click();
  await expect(page.getByRole("status")).toContainText(
    "Weather and air quality are unavailable",
  );
  await expect(
    page.getByRole("button", { name: "Show conditions" }),
  ).toBeEnabled();
  await expect(page.locator("#dashboard")).toBeHidden();
});

test("weather search can be completed with keyboard controls", async ({
  page,
}) => {
  await page.route("https://geocoding-api.open-meteo.com/**", (route) =>
    route.fulfill({
      json: { results: [] },
      headers: { "access-control-allow-origin": "*" },
    }),
  );
  await page.goto("/weather.html");
  await page.getByLabel("City or town").focus();
  await page.keyboard.press("ControlOrMeta+A");
  await page.keyboard.type("Delhi");
  await page.keyboard.press("Enter");
  await expect(page.getByRole("status")).toContainText(
    "No matching locations found",
  );
  await expect(page.getByLabel("City or town")).toBeFocused();
});

for (const path of ["/", "/weather.html"]) {
  test(`accessibility: ${path} has no automated WCAG violations`, async ({
    page,
  }) => {
    await page.goto(path);
    const results = await new AxeBuilder({ page }).analyze();
    expect(results.violations).toEqual([]);
  });
}

test("mobile layout keeps controls inside the viewport", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  for (const path of ["/", "/weather.html"]) {
    await page.goto(path);
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true);
    await expect(page.getByRole("button").first()).toBeVisible();
  }
});
