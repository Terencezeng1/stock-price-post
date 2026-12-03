export type ProviderId =
  | "twelve-data"
  | "alpha-vantage"
  | "finnhub"
  | "polygon"
  | "marketstack";

export type StockSeriesPoint = {
  timestamp: number;
  value: number;
};

export type StockData = {
  price: number;
  change: number;
  changePercent: number;
  currency?: string;
  updatedAt?: number;
  series?: StockSeriesPoint[];
};

export type StockQuery = {
  provider: ProviderId;
  apiToken: string;
  symbol: string;
  interval: string;
  rangeMinutes: number;
  wantSeries: boolean;
};

const last = <T>(items: T[]): T | undefined => items[items.length - 1];

/**
 * Newest timestamp in a set of points, regardless of the order the provider returned them in.
 * Several providers (Marketstack, Twelve Data, Alpha Vantage) return newest-first, so taking
 * the last array element would report the OLDEST bar as the "Updated" time.
 */
const newestTimestamp = (points: Array<{ timestamp: number }>): number | undefined => {
  const stamps = points.map((point) => point.timestamp).filter((stamp) => Number.isFinite(stamp));
  return stamps.length ? Math.max(...stamps) : undefined;
};

/** Minutes in a regular US trading session (09:30-16:00 ET). */
const TRADING_SESSION_MINUTES = 390;

/** Marketstack intraday `interval` -> minutes per bar. */
const marketstackIntervalMinutes = (interval: string): number => {
  if (interval === "1hour") {
    return 60;
  }
  const parsed = Number.parseInt(interval, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : 15;
};

/**
 * Enough records to always reach back into the previous trading day in one request
 * (two sessions' worth of bars plus a little slack), capped at Marketstack's max of 1000.
 */
const marketstackLimit = (interval: string): number =>
  Math.min(1000, Math.ceil((2 * TRADING_SESSION_MINUTES) / marketstackIntervalMinutes(interval)) + 10);

/** YYYY-MM-DD in UTC. A US trading session never crosses a UTC date boundary. */
const utcDay = (timestamp: number): string => new Date(timestamp).toISOString().slice(0, 10);

const toSeries = (values: Array<{ timestamp: number; value: number }>, limit: number): StockSeriesPoint[] =>
  values
    .filter((point) => Number.isFinite(point.value))
    .sort((a, b) => a.timestamp - b.timestamp)
    .slice(-limit);

const formatSeriesFromValues = (
  values: Array<{ timestamp: number; close: number }>,
  limit = 30,
): StockSeriesPoint[] =>
  toSeries(values.map((point) => ({ timestamp: point.timestamp, value: point.close })), limit);

const deriveFromSeries = (series: StockSeriesPoint[]): Pick<StockData, "price" | "change" | "changePercent"> => {
  const points = series.filter((point) => Number.isFinite(point.value));
  const latest = last(points);
  const previous = points.length > 1 ? points[points.length - 2] : undefined;

  const price = latest?.value ?? 0;
  const previousValue = previous?.value ?? price;
  const change = price - previousValue;
  const changePercent = previousValue ? (change / previousValue) * 100 : 0;

  return { price, change, changePercent };
};

const fetchJson = async <T>(url: string): Promise<T> => {
  // no-store: never let the browser serve a cached quote on a normal page reload
  const response = await fetch(url, { cache: "no-store" });
  if (!response.ok) {
    throw new Error(`Request failed: ${response.status}`);
  }
  return (await response.json()) as T;
};

const buildRange = (rangeMinutes: number): { from: number; to: number } => {
  const to = Math.floor(Date.now() / 1000);
  const from = to - rangeMinutes * 60;
  return { from, to };
};

const fetchTwelveData = async (query: StockQuery): Promise<StockData> => {
  const url = new URL("https://api.twelvedata.com/time_series");
  url.searchParams.set("symbol", query.symbol);
  url.searchParams.set("interval", mapInterval(query.provider, query.interval));
  url.searchParams.set("outputsize", "60");
  url.searchParams.set("apikey", query.apiToken);

  const data = await fetchJson<{
    status?: string;
    message?: string;
    meta?: { currency?: string };
    values?: Array<{ datetime: string; close: string }>;
  }>(url.toString());

  if (data.status === "error") {
    throw new Error(data.message ?? "Provider error");
  }

  const values = (data.values ?? [])
    .map((value) => ({
      timestamp: Date.parse(value.datetime),
      close: Number.parseFloat(value.close),
    }))
    .filter((value) => Number.isFinite(value.close));

  const series = query.wantSeries ? formatSeriesFromValues(values) : undefined;
  const derived = series?.length ? deriveFromSeries(series) : deriveFromSeries(formatSeriesFromValues(values, 2));

  return {
    ...derived,
    series,
    currency: data.meta?.currency,
    updatedAt: newestTimestamp(values),
  };
};

type AlphaVantageResponse = {
  "Error Message"?: string;
  Note?: string;
  [key: string]: Record<string, { "4. close": string }> | string | undefined;
};

const fetchAlphaVantage = async (query: StockQuery): Promise<StockData> => {
  const url = new URL("https://www.alphavantage.co/query");
  url.searchParams.set("function", "TIME_SERIES_INTRADAY");
  url.searchParams.set("symbol", query.symbol);
  url.searchParams.set("interval", mapInterval(query.provider, query.interval));
  url.searchParams.set("apikey", query.apiToken);
  url.searchParams.set("outputsize", "compact");

  const data = await fetchJson<AlphaVantageResponse>(url.toString());

  const errorMessage = typeof data["Error Message"] === "string" ? data["Error Message"] : undefined;
  const noteMessage = typeof data.Note === "string" ? data.Note : undefined;
  if (errorMessage || noteMessage) {
    const message = errorMessage || noteMessage || "Provider error";
    throw new Error(message);
  }
  const seriesKey = Object.keys(data).find((key) => key.startsWith("Time Series"));

  if (!seriesKey) {
    throw new Error("Missing time series data");
  }

  const seriesRecord = data[seriesKey] as Record<string, { "4. close": string }> | undefined;
  const points = Object.entries(seriesRecord ?? {}).map(([timestamp, value]) => ({
    timestamp: Date.parse(timestamp),
    close: Number.parseFloat(value["4. close"]),
  }));

  const series = query.wantSeries ? formatSeriesFromValues(points) : undefined;
  const derived = series?.length ? deriveFromSeries(series) : deriveFromSeries(formatSeriesFromValues(points, 2));

  return {
    ...derived,
    series,
    updatedAt: newestTimestamp(points),
  };
};

const fetchFinnhub = async (query: StockQuery): Promise<StockData> => {
  const quoteUrl = new URL("https://finnhub.io/api/v1/quote");
  quoteUrl.searchParams.set("symbol", query.symbol);
  quoteUrl.searchParams.set("token", query.apiToken);

  const quote = await fetchJson<{ c: number; d: number; dp: number; t: number }>(quoteUrl.toString());
  const series = query.wantSeries ? await fetchFinnhubSeries(query) : undefined;

  return {
    price: quote.c,
    change: quote.d,
    changePercent: quote.dp,
    series,
    updatedAt: quote.t ? quote.t * 1000 : undefined,
  };
};

const fetchFinnhubSeries = async (query: StockQuery): Promise<StockSeriesPoint[] | undefined> => {
  const { from, to } = buildRange(query.rangeMinutes);
  const url = new URL("https://finnhub.io/api/v1/stock/candle");
  url.searchParams.set("symbol", query.symbol);
  url.searchParams.set("resolution", mapInterval(query.provider, query.interval));
  url.searchParams.set("from", from.toString());
  url.searchParams.set("to", to.toString());
  url.searchParams.set("token", query.apiToken);

  const data = await fetchJson<{ c?: number[]; t?: number[]; s?: string }>(url.toString());
  if (!data.c || !data.t || data.s !== "ok") {
    return undefined;
  }

  return formatSeriesFromValues(
    data.c.map((close, index) => ({
      timestamp: data.t![index] * 1000,
      close,
    })),
  );
};

const fetchPolygon = async (query: StockQuery): Promise<StockData> => {
  const { from, to } = buildRange(query.rangeMinutes);
  const polygonInterval = mapInterval(query.provider, query.interval);
  const match = polygonInterval.match(/^(\d+)(min|hour)$/);
  const multiplier = match ? match[1] : "1";
  const timespan = match?.[2] === "hour" ? "hour" : "minute";
  const url = new URL(
    `https://api.polygon.io/v2/aggs/ticker/${query.symbol}/range/${multiplier}/${timespan}/${from * 1000}/${to * 1000}`,
  );
  url.searchParams.set("adjusted", "true");
  url.searchParams.set("sort", "asc");
  url.searchParams.set("limit", "120");
  url.searchParams.set("apiKey", query.apiToken);

  const data = await fetchJson<{ results?: Array<{ c: number; t: number }> }>(url.toString());
  const points = (data.results ?? []).map((result) => ({
    timestamp: result.t,
    close: result.c,
  }));

  const series = query.wantSeries ? formatSeriesFromValues(points) : undefined;
  const derived = series?.length ? deriveFromSeries(series) : deriveFromSeries(formatSeriesFromValues(points, 2));

  return {
    ...derived,
    series,
    updatedAt: newestTimestamp(points),
  };
};

/** Official previous close per (symbol, trading day), so the EOD call happens once a day per viewer. */
const marketstackPreviousCloseCache = new Map<string, number>();

export const clearMarketstackPreviousCloseCache = (): void => {
  marketstackPreviousCloseCache.clear();
};

/**
 * Official close of the last trading day before `newestDay` (YYYY-MM-DD), from Marketstack's EOD
 * endpoint. Returns undefined on any failure so the caller can fall back to intraday data.
 */
const fetchMarketstackPreviousClose = async (
  apiToken: string,
  symbol: string,
  newestDay: string,
): Promise<number | undefined> => {
  const key = `${symbol}:${newestDay}`;
  const cached = marketstackPreviousCloseCache.get(key);
  if (cached !== undefined) {
    return cached;
  }
  try {
    const url = new URL("https://api.marketstack.com/v2/eod");
    url.searchParams.set("access_key", apiToken);
    url.searchParams.set("symbols", symbol);
    url.searchParams.set("limit", "5");
    const data = await fetchJson<{ data?: Array<{ close?: number | null; date?: string }> }>(url.toString());
    const match = (data.data ?? []).find(
      (entry) =>
        typeof entry.close === "number" &&
        entry.close > 0 &&
        typeof entry.date === "string" &&
        entry.date.slice(0, 10) < newestDay,
    );
    if (match && typeof match.close === "number") {
      marketstackPreviousCloseCache.set(key, match.close);
      return match.close;
    }
  } catch {
    // EOD lookup is best-effort; the intraday fallback below still works.
  }
  return undefined;
};

/**
 * Marketstack (v2).
 *
 * Marketstack has served two different intraday record shapes:
 *   A) "live" shape (seen early Nov 2026): `close` = PREVIOUS day's close, constant across the
 *      whole day; the price as of the bar is in `marketstack_last`.
 *   B) "finalized" shape (seen from late Nov 2026, on live days too): `marketstack_last` is null
 *      and `close` is the bar's own close.
 * Price: `marketstack_last ?? last ?? close` works for both.
 * Previous close (day-change badge): under A it's `close` on the newest record; under B it's the
 * official close from the EOD endpoint (one call per symbol per day, cached), falling back to the
 * `close` of the last bar of the previous trading day, which is fetched in the same request by
 * sizing `limit` to cover two sessions. Records come back newest-first.
 * The sparkline series is restricted to the newest trading day so it never stitches yesterday's
 * afternoon onto this morning.
 */
const fetchMarketstack = async (query: StockQuery): Promise<StockData> => {
  const interval = mapInterval(query.provider, query.interval);
  const url = new URL("https://api.marketstack.com/v2/intraday");
  url.searchParams.set("access_key", query.apiToken);
  url.searchParams.set("symbols", query.symbol);
  url.searchParams.set("interval", interval);
  url.searchParams.set("limit", String(marketstackLimit(interval)));

  const data = await fetchJson<{
    data?: Array<{
      close: number;
      last?: number | null;
      marketstack_last?: number | null;
      date: string;
    }>;
    error?: { message?: string };
  }>(url.toString());

  if (data.error?.message) {
    throw new Error(data.error.message);
  }

  const records = (data.data ?? [])
    .map((entry) => ({
      timestamp: Date.parse(entry.date),
      close: entry.close,
      value: entry.marketstack_last ?? entry.last ?? entry.close,
      liveField: typeof entry.marketstack_last === "number",
    }))
    .filter((entry) => Number.isFinite(entry.timestamp) && Number.isFinite(entry.value));

  const newestTs = records.length ? Math.max(...records.map((entry) => entry.timestamp)) : undefined;
  const newestDay = newestTs === undefined ? undefined : utcDay(newestTs);
  const todayRecords = records.filter((entry) => utcDay(entry.timestamp) === newestDay);
  const newest = todayRecords.find((entry) => entry.timestamp === newestTs);

  const points = todayRecords.map((entry) => ({ timestamp: entry.timestamp, close: entry.value }));
  const series = query.wantSeries ? formatSeriesFromValues(points, 400) : undefined;
  const derived = series?.length ? deriveFromSeries(series) : deriveFromSeries(formatSeriesFromValues(points, 2));

  // Shape A signature: live field populated and `close` constant across today's records.
  const isLiveShape =
    newest?.liveField === true &&
    todayRecords.length >= 2 &&
    todayRecords.every((entry) => entry.close === newest.close);

  let previousClose: number | undefined;
  if (isLiveShape) {
    previousClose = newest.close;
  } else {
    // Prefer the official EOD close (exact, matches finance sites); fall back to the last
    // intraday bar of the previous day (within a few cents, IEX-only).
    if (newestDay !== undefined) {
      previousClose = await fetchMarketstackPreviousClose(query.apiToken, query.symbol, newestDay);
    }
    const previousDayLast = records
      .filter((entry) => newestDay !== undefined && utcDay(entry.timestamp) < newestDay)
      .reduce<(typeof records)[number] | undefined>(
        (best, entry) => (!best || entry.timestamp > best.timestamp ? entry : best),
        undefined,
      );
    previousClose ??= previousDayLast?.close;
  }

  const dayChange =
    typeof previousClose === "number" && Number.isFinite(previousClose) && previousClose > 0
      ? {
          change: derived.price - previousClose,
          changePercent: ((derived.price - previousClose) / previousClose) * 100,
        }
      : {};

  return {
    ...derived,
    ...dayChange,
    series,
    updatedAt: newestTs,
  };
};

export const fetchStockData = async (query: StockQuery): Promise<StockData> => {
  if (!query.apiToken) {
    throw new Error("API token is required");
  }

  if (!query.symbol) {
    throw new Error("Stock symbol is required");
  }

  switch (query.provider) {
    case "twelve-data":
      return fetchTwelveData(query);
    case "alpha-vantage":
      return fetchAlphaVantage(query);
    case "finnhub":
      return fetchFinnhub(query);
    case "polygon":
      return fetchPolygon(query);
    case "marketstack":
      return fetchMarketstack(query);
    default:
      throw new Error("Unsupported provider");
  }
};

export const providerLabels: Record<ProviderId, string> = {
  "twelve-data": "Twelve Data",
  "alpha-vantage": "Alpha Vantage",
  "finnhub": "Finnhub",
  "polygon": "Polygon.io",
  "marketstack": "Marketstack",
};

export const providerIntervals: Record<ProviderId, string[]> = {
  "twelve-data": ["1min", "5min", "15min", "30min", "60min"],
  "alpha-vantage": ["1min", "5min", "15min", "30min", "60min"],
  "finnhub": ["1min", "5min", "15min", "30min", "60min"],
  "polygon": ["1min", "5min", "15min", "30min", "60min"],
  "marketstack": ["1min", "5min", "15min", "30min", "60min"],
};

export const normalizeInterval = (provider: ProviderId, interval: string): string => {
  if (!interval) {
    return providerIntervals[provider][0];
  }

  const allowed = providerIntervals[provider];
  const normalized = interval.trim();
  return allowed.includes(normalized) ? normalized : allowed[0];
};

export const mapInterval = (provider: ProviderId, interval: string): string => {
  const normalized = normalizeInterval(provider, interval);

  if (provider === "twelve-data") {
    return normalized === "60min" ? "1h" : normalized;
  }

  if (provider === "marketstack") {
    return normalized === "60min" ? "1hour" : normalized;
  }

  if (provider === "finnhub") {
    return normalized.replace("min", "");
  }

  if (provider === "polygon") {
    return normalized === "60min" ? "1hour" : normalized;
  }

  return normalized;
};
