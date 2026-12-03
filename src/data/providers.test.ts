import {
  clearMarketstackPreviousCloseCache,
  fetchStockData,
  mapInterval,
  normalizeInterval,
  ProviderId,
} from "./providers";

const jsonResponse = (body: unknown, ok = true): Response =>
  ({ ok, json: async () => body } as Response);

const setFetchMock = (handler: (url: string) => Response) => {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const url = typeof input === "string" ? input : input.toString();
    return handler(url);
  }) as typeof fetch;
};

describe("providers", () => {
  beforeEach(() => {
    clearMarketstackPreviousCloseCache();
  });

  it("normalizes intervals per provider", () => {
    expect(normalizeInterval("twelve-data", "15min")).toBe("15min");
    expect(normalizeInterval("twelve-data", "invalid")).toBe("1min");
    expect(normalizeInterval("twelve-data", "")).toBe("1min");
    expect(mapInterval("twelve-data", "60min")).toBe("1h");
    expect(mapInterval("marketstack", "60min")).toBe("1hour");
    expect(mapInterval("finnhub", "15min")).toBe("15");
    expect(mapInterval("polygon", "60min")).toBe("1hour");
  });

  it("throws on missing token or symbol", async () => {
    await expect(
      fetchStockData({
        provider: "twelve-data",
        apiToken: "",
        symbol: "AAPL",
        interval: "5min",
        rangeMinutes: 60,
        wantSeries: false,
      }),
    ).rejects.toThrow("API token is required");

    await expect(
      fetchStockData({
        provider: "twelve-data",
        apiToken: "token",
        symbol: "",
        interval: "5min",
        rangeMinutes: 60,
        wantSeries: false,
      }),
    ).rejects.toThrow("Stock symbol is required");
  });

  it("throws on an unsupported provider", async () => {
    await expect(
      fetchStockData({
        provider: "not-a-provider" as unknown as ProviderId,
        apiToken: "token",
        symbol: "AAPL",
        interval: "5min",
        rangeMinutes: 60,
        wantSeries: false,
      }),
    ).rejects.toThrow("Unsupported provider");
  });

  it("fetches stock data from Twelve Data", async () => {
    setFetchMock(() =>
      jsonResponse({
        status: "ok",
        meta: { currency: "USD" },
        values: [
          { datetime: "2024-05-01 10:00:00", close: "180.25" },
          { datetime: "2024-05-01 10:05:00", close: "181.10" },
        ],
      }),
    );

    const result = await fetchStockData({
      provider: "twelve-data",
      apiToken: "token",
      symbol: "AAPL",
      interval: "5min",
      rangeMinutes: 60,
      wantSeries: true,
    });

    expect(result.price).toBeCloseTo(181.1, 2);
    expect(result.change).toBeCloseTo(0.85, 2);
    expect(result.currency).toBe("USD");
    expect(result.series?.length).toBeGreaterThan(0);
  });

  it("handles Twelve Data provider errors", async () => {
    setFetchMock(() => jsonResponse({ status: "error", message: "Bad token" }));

    await expect(
      fetchStockData({
        provider: "twelve-data",
        apiToken: "token",
        symbol: "AAPL",
        interval: "5min",
        rangeMinutes: 60,
        wantSeries: false,
      }),
    ).rejects.toThrow("Bad token");
  });

  it("surfaces non-ok responses", async () => {
    setFetchMock(() => ({ ok: false, status: 500, json: async () => ({}) } as Response));

    await expect(
      fetchStockData({
        provider: "twelve-data",
        apiToken: "token",
        symbol: "AAPL",
        interval: "5min",
        rangeMinutes: 60,
        wantSeries: false,
      }),
    ).rejects.toThrow("Request failed: 500");
  });

  it("fetches stock data from Alpha Vantage", async () => {
    setFetchMock(() =>
      jsonResponse({
        "Time Series (5min)": {
          "2024-05-01 10:00:00": { "4. close": "98.5" },
          "2024-05-01 10:05:00": { "4. close": "100.25" },
        },
      }),
    );

    const result = await fetchStockData({
      provider: "alpha-vantage",
      apiToken: "token",
      symbol: "MSFT",
      interval: "5min",
      rangeMinutes: 60,
      wantSeries: true,
    });

    expect(result.price).toBeCloseTo(100.25, 2);
    expect(result.series?.length).toBeGreaterThan(0);
  });

  it("surfaces Alpha Vantage errors", async () => {
    setFetchMock(() => jsonResponse({ "Error Message": "Rate limit" }));

    await expect(
      fetchStockData({
        provider: "alpha-vantage",
        apiToken: "token",
        symbol: "MSFT",
        interval: "5min",
        rangeMinutes: 60,
        wantSeries: false,
      }),
    ).rejects.toThrow("Rate limit");
  });

  it("surfaces Alpha Vantage notes", async () => {
    setFetchMock(() => jsonResponse({ Note: "Try again later" }));

    await expect(
      fetchStockData({
        provider: "alpha-vantage",
        apiToken: "token",
        symbol: "MSFT",
        interval: "5min",
        rangeMinutes: 60,
        wantSeries: false,
      }),
    ).rejects.toThrow("Try again later");
  });

  it("throws when Alpha Vantage payload is missing time series", async () => {
    setFetchMock(() => jsonResponse({}));

    await expect(
      fetchStockData({
        provider: "alpha-vantage",
        apiToken: "token",
        symbol: "MSFT",
        interval: "5min",
        rangeMinutes: 60,
        wantSeries: false,
      }),
    ).rejects.toThrow("Missing time series data");
  });

  it("fetches stock data from Finnhub with series", async () => {
    setFetchMock((url) => {
      if (url.includes("/quote")) {
        return jsonResponse({ c: 220.5, d: 1.2, dp: 0.55, t: 1714500000 });
      }
      return jsonResponse({ c: [219.4, 220.5], t: [1714499000, 1714500000], s: "ok" });
    });

    const result = await fetchStockData({
      provider: "finnhub",
      apiToken: "token",
      symbol: "NVDA",
      interval: "15min",
      rangeMinutes: 60,
      wantSeries: true,
    });

    expect(result.price).toBeCloseTo(220.5, 2);
    expect(result.series?.length).toBe(2);
  });

  it("handles Finnhub with missing series data", async () => {
    setFetchMock((url) => {
      if (url.includes("/quote")) {
        return jsonResponse({ c: 220.5, d: 1.2, dp: 0.55, t: 1714500000 });
      }
      return jsonResponse({ s: "no_data" });
    });

    const result = await fetchStockData({
      provider: "finnhub",
      apiToken: "token",
      symbol: "NVDA",
      interval: "15min",
      rangeMinutes: 60,
      wantSeries: true,
    });

    expect(result.series).toBeUndefined();
  });

  it("fetches stock data from Polygon", async () => {
    setFetchMock(() =>
      jsonResponse({
        results: [
          { c: 190.5, t: 1714500000000 },
          { c: 191.2, t: 1714500600000 },
        ],
      }),
    );

    const result = await fetchStockData({
      provider: "polygon",
      apiToken: "token",
      symbol: "AMZN",
      interval: "60min",
      rangeMinutes: 120,
      wantSeries: true,
    });

    expect(result.price).toBeCloseTo(191.2, 2);
    expect(result.series?.length).toBeGreaterThan(0);
  });

  it("fetches stock data from Marketstack v2 using marketstack_last, newest-first", async () => {
    // Real shape returned by Marketstack v2 for POST on 2026-11-02 (Professional plan):
    // `close` is the PREVIOUS day's close on every record; the live price is `marketstack_last`.
    let requestedUrl = "";
    setFetchMock((url) => {
      requestedUrl = url;
      return jsonResponse({
        data: [
          { close: 83.22, last: null, marketstack_last: 85.41, date: "2026-11-02T19:45:00+0000" },
          { close: 83.22, last: null, marketstack_last: 85.7, date: "2026-11-02T19:30:00+0000" },
          { close: 83.22, last: null, marketstack_last: 85.78, date: "2026-11-02T19:15:00+0000" },
        ],
      });
    });

    const result = await fetchStockData({
      provider: "marketstack",
      apiToken: "token",
      symbol: "POST",
      interval: "15min",
      rangeMinutes: 240,
      wantSeries: true,
    });

    expect(requestedUrl).toContain("https://api.marketstack.com/v2/intraday");
    expect(requestedUrl).toContain("interval=15min");
    // price is the newest record's marketstack_last, not `close`
    expect(result.price).toBeCloseTo(85.41, 2);
    // change badge is day change vs previous close (83.22), not bar-over-bar
    expect(result.change).toBeCloseTo(2.19, 2);
    expect(result.changePercent).toBeCloseTo(2.6316, 3);
    // updatedAt is the NEWEST bar even though the API returned newest-first
    expect(result.updatedAt).toBe(Date.parse("2026-11-02T19:45:00+0000"));
    // series is sorted oldest -> newest and carries the live prices
    expect(result.series?.map((point) => point.value)).toEqual([85.78, 85.7, 85.41]);
  });

  const intradayShapeB = {
    data: [
      { close: 84.5, last: null, marketstack_last: null, date: "2026-12-01T14:35:00+0000" },
      { close: 84.1, last: null, marketstack_last: null, date: "2026-12-01T14:30:00+0000" },
      { close: 83.67, last: null, marketstack_last: null, date: "2026-11-30T21:00:00+0000" },
      { close: 83.8, last: null, marketstack_last: null, date: "2026-11-30T20:55:00+0000" },
    ],
  };
  // Official closes from Marketstack EOD on 2026-12-02 for POST.
  const eodBody = {
    data: [
      { close: 82.76, date: "2026-12-01T00:00:00+0000" },
      { close: 83.73, date: "2026-11-30T00:00:00+0000" },
      { close: 85.33, date: "2026-11-27T00:00:00+0000" },
    ],
  };

  it("uses the official EOD close as previous close when Marketstack sends per-bar closes", async () => {
    const urls: string[] = [];
    setFetchMock((url) => {
      urls.push(url);
      return jsonResponse(url.includes("/v2/eod") ? eodBody : intradayShapeB);
    });

    const result = await fetchStockData({
      provider: "marketstack",
      apiToken: "token",
      symbol: "POST",
      interval: "5min",
      rangeMinutes: 390,
      wantSeries: true,
    });

    const intradayUrl = urls.find((url) => url.includes("/v2/intraday"));
    const eodUrl = urls.find((url) => url.includes("/v2/eod"));
    // limit sized to cover two sessions at this interval: ceil(780/5)+10
    expect(intradayUrl).toContain("limit=166");
    expect(eodUrl).toContain("symbols=POST");
    // price is the newest bar's close
    expect(result.price).toBeCloseTo(84.5, 2);
    // change is vs the OFFICIAL previous close (83.73), not the previous bar and not the
    // last intraday bar of yesterday (83.67)
    expect(result.change).toBeCloseTo(0.77, 2);
    expect(result.changePercent).toBeCloseTo(0.9196, 3);
    expect(result.updatedAt).toBe(Date.parse("2026-12-01T14:35:00+0000"));
    // sparkline only holds today's bars, never yesterday's afternoon
    expect(result.series?.map((point) => point.value)).toEqual([84.1, 84.5]);
  });

  it("caches the EOD previous close per symbol and day", async () => {
    let eodCalls = 0;
    setFetchMock((url) => {
      if (url.includes("/v2/eod")) {
        eodCalls += 1;
        return jsonResponse(eodBody);
      }
      return jsonResponse(intradayShapeB);
    });
    const query = {
      provider: "marketstack" as const,
      apiToken: "token",
      symbol: "POST",
      interval: "5min",
      rangeMinutes: 390,
      wantSeries: false,
    };

    const first = await fetchStockData(query);
    const second = await fetchStockData(query);

    expect(eodCalls).toBe(1);
    expect(first.change).toBeCloseTo(0.77, 2);
    expect(second.change).toBeCloseTo(0.77, 2);
  });

  it("falls back to the previous day's last intraday bar when the EOD request fails", async () => {
    setFetchMock((url) =>
      url.includes("/v2/eod") ? jsonResponse({}, false) : jsonResponse(intradayShapeB),
    );

    const result = await fetchStockData({
      provider: "marketstack",
      apiToken: "token",
      symbol: "POST",
      interval: "5min",
      rangeMinutes: 390,
      wantSeries: false,
    });

    expect(result.price).toBeCloseTo(84.5, 2);
    expect(result.change).toBeCloseTo(0.83, 2);
  });

  it("ignores EOD records that are not before the newest intraday day", async () => {
    setFetchMock((url) =>
      url.includes("/v2/eod")
        ? jsonResponse({ data: [{ close: 82.76, date: "2026-12-01T00:00:00+0000" }, { close: null, date: "2026-11-30T00:00:00+0000" }] })
        : jsonResponse(intradayShapeB),
    );

    const result = await fetchStockData({
      provider: "marketstack",
      apiToken: "token",
      symbol: "POST",
      interval: "5min",
      rangeMinutes: 390,
      wantSeries: false,
    });

    // Dec 1 isn't "before" Dec 1 and Nov 30 has no close, so it falls back to the intraday bar
    expect(result.change).toBeCloseTo(0.83, 2);
  });

  it("sizes the Marketstack limit per interval and caps it at 1000", async () => {
    const seen: string[] = [];
    setFetchMock((url) => {
      seen.push(url);
      return jsonResponse({ data: [] });
    });
    for (const interval of ["1min", "15min", "60min"]) {
      await fetchStockData({
        provider: "marketstack",
        apiToken: "token",
        symbol: "POST",
        interval,
        rangeMinutes: 60,
        wantSeries: false,
      });
    }
    expect(seen[0]).toContain("interval=1min");
    expect(seen[0]).toContain("limit=790");
    expect(seen[1]).toContain("limit=62");
    expect(seen[2]).toContain("interval=1hour");
    expect(seen[2]).toContain("limit=23");
  });

  it("falls back to bar-over-bar when neither EOD nor a previous trading day is available", async () => {
    setFetchMock((url) =>
      url.includes("/v2/eod")
        ? jsonResponse({ data: [] })
        : jsonResponse({
            data: [
              { close: 84.5, last: null, marketstack_last: null, date: "2026-12-01T14:35:00+0000" },
              { close: 84.1, last: null, marketstack_last: null, date: "2026-12-01T14:30:00+0000" },
            ],
          }),
    );

    const result = await fetchStockData({
      provider: "marketstack",
      apiToken: "token",
      symbol: "POST",
      interval: "5min",
      rangeMinutes: 390,
      wantSeries: false,
    });

    expect(result.price).toBeCloseTo(84.5, 2);
    expect(result.change).toBeCloseTo(0.4, 2);
  });

  it("ignores Marketstack records with unparsable dates", async () => {
    setFetchMock(() =>
      jsonResponse({
        data: [
          { close: 84.5, marketstack_last: null, date: "not-a-date" },
          { close: 84.1, marketstack_last: null, date: "2026-12-01T14:30:00+0000" },
        ],
      }),
    );

    const result = await fetchStockData({
      provider: "marketstack",
      apiToken: "token",
      symbol: "POST",
      interval: "5min",
      rangeMinutes: 390,
      wantSeries: true,
    });

    expect(result.price).toBeCloseTo(84.1, 2);
    expect(result.updatedAt).toBe(Date.parse("2026-12-01T14:30:00+0000"));
  });

  it("falls back from marketstack_last to last, then close, on Marketstack", async () => {
    setFetchMock(() =>
      jsonResponse({
        data: [
          { close: 130.5, last: 131.9, marketstack_last: null, date: "2024-05-01T10:05:00+00:00" },
          { close: 130.5, last: null, marketstack_last: null, date: "2024-05-01T10:00:00+00:00" },
        ],
      }),
    );

    const result = await fetchStockData({
      provider: "marketstack",
      apiToken: "token",
      symbol: "SHOP",
      interval: "5min",
      rangeMinutes: 60,
      wantSeries: true,
    });

    expect(result.price).toBeCloseTo(131.9, 2);
    expect(result.series?.map((point) => point.value)).toEqual([130.5, 131.9]);
    expect(result.updatedAt).toBe(Date.parse("2024-05-01T10:05:00+00:00"));
  });

  it("keeps legacy Marketstack records (close only) working", async () => {
    setFetchMock(() =>
      jsonResponse({
        data: [
          { close: 130.5, date: "2024-05-01T10:00:00+00:00" },
          { close: 131.25, date: "2024-05-01T10:05:00+00:00" },
        ],
      }),
    );

    const result = await fetchStockData({
      provider: "marketstack",
      apiToken: "token",
      symbol: "SHOP",
      interval: "5min",
      rangeMinutes: 60,
      wantSeries: true,
    });

    expect(result.price).toBeCloseTo(131.25, 2);
    expect(result.series?.length).toBeGreaterThan(0);
  });

  it("skips the Marketstack day-change override when previous close is unusable", async () => {
    setFetchMock(() =>
      jsonResponse({
        data: [
          { close: 0, marketstack_last: 12.5, date: "2024-05-01T10:05:00+00:00" },
          { close: 0, marketstack_last: 12.0, date: "2024-05-01T10:00:00+00:00" },
        ],
      }),
    );

    const result = await fetchStockData({
      provider: "marketstack",
      apiToken: "token",
      symbol: "SHOP",
      interval: "5min",
      rangeMinutes: 60,
      wantSeries: false,
    });

    // falls back to bar-over-bar from deriveFromSeries
    expect(result.price).toBeCloseTo(12.5, 2);
    expect(result.change).toBeCloseTo(0.5, 2);
  });

  it("returns no updatedAt when Marketstack sends no records", async () => {
    setFetchMock(() => jsonResponse({ data: [] }));

    const result = await fetchStockData({
      provider: "marketstack",
      apiToken: "token",
      symbol: "SHOP",
      interval: "5min",
      rangeMinutes: 60,
      wantSeries: true,
    });

    expect(result.price).toBe(0);
    expect(result.updatedAt).toBeUndefined();
  });

  it("reports the newest bar as updatedAt for newest-first providers", async () => {
    // Twelve Data and Alpha Vantage return newest-first; updatedAt must not be the oldest bar.
    setFetchMock(() =>
      jsonResponse({
        status: "ok",
        values: [
          { datetime: "2024-05-01 10:05:00", close: "181.10" },
          { datetime: "2024-05-01 10:00:00", close: "180.25" },
        ],
      }),
    );

    const twelve = await fetchStockData({
      provider: "twelve-data",
      apiToken: "token",
      symbol: "AAPL",
      interval: "5min",
      rangeMinutes: 60,
      wantSeries: true,
    });

    expect(twelve.price).toBeCloseTo(181.1, 2);
    expect(twelve.updatedAt).toBe(Date.parse("2024-05-01 10:05:00"));

    setFetchMock(() =>
      jsonResponse({
        "Time Series (5min)": {
          "2024-05-01 10:05:00": { "4. close": "100.25" },
          "2024-05-01 10:00:00": { "4. close": "98.5" },
        },
      }),
    );

    const alpha = await fetchStockData({
      provider: "alpha-vantage",
      apiToken: "token",
      symbol: "MSFT",
      interval: "5min",
      rangeMinutes: 60,
      wantSeries: true,
    });

    expect(alpha.price).toBeCloseTo(100.25, 2);
    expect(alpha.updatedAt).toBe(Date.parse("2024-05-01 10:05:00"));
  });

  it("surfaces Marketstack errors", async () => {
    setFetchMock(() => jsonResponse({ error: { message: "Invalid key" } }));

    await expect(
      fetchStockData({
        provider: "marketstack",
        apiToken: "token",
        symbol: "SHOP",
        interval: "5min",
        rangeMinutes: 60,
        wantSeries: false,
      }),
    ).rejects.toThrow("Invalid key");
  });
});
