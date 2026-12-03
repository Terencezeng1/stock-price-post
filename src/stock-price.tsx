/*!
 * Copyright 2024, Staffbase GmbH and contributors.
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *     http://www.apache.org/licenses/LICENSE-2.0
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import React, {
  ReactElement,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { PulseIcon, TrendIcon } from "./icons/animate-icons";
import {
  fetchStockData,
  normalizeInterval,
  ProviderId,
  providerLabels,
  StockData,
  StockSeriesPoint,
} from "./data/providers";

/**
 * React Component
 */
export interface StockPriceProps {
  contentLanguage?: string;
  [key: string]: string | number | boolean | undefined;
  provider?: ProviderId;
  api_token?: string;
  symbol?: string;
  interval?: string;
  refresh_seconds?: number | string;
  range_minutes?: number | string;
  show_sparkline?: boolean | string;
  show_change?: boolean | string;
  show_provider?: boolean | string;
  show_timestamp?: boolean | string;
  show_currency?: boolean | string;
  time_format?: string;
  number_format?: string;
  compact?: boolean | string;
  decimals?: number | string;
  currency?: string;
  positive_color?: string;
  negative_color?: string;
  background_color?: string;
  text_color?: string;
  border_color?: string;
  radius?: number | string;
}

type NormalizedConfig = {
  provider: ProviderId;
  api_token: string;
  symbol: string;
  interval: string;
  refresh_seconds: number;
  range_minutes: number;
  show_sparkline: boolean;
  show_change: boolean;
  show_provider: boolean;
  show_timestamp: boolean;
  show_currency: boolean;
  time_format: "12h" | "24h" | "auto";
  number_format: "auto" | "en-US" | "en-GB" | "de-DE" | "fr-FR";
  compact: boolean;
  decimals: number;
  currency?: string;
  positive_color: string;
  negative_color: string;
  background_color: string;
  text_color: string;
  border_color: string;
  radius: number;
};

const DEFAULT_CONFIG: NormalizedConfig = {
  provider: "twelve-data",
  api_token: "",
  symbol: "AAPL",
  interval: "5min",
  refresh_seconds: 3600,
  range_minutes: 240,
  show_sparkline: true,
  show_change: true,
  show_provider: true,
  show_timestamp: true,
  show_currency: true,
  time_format: "auto",
  number_format: "auto",
  compact: false,
  decimals: 2,
  currency: undefined,
  positive_color: "#16a34a",
  negative_color: "#dc2626",
  background_color: "#f8fafc",
  text_color: "#0f172a",
  border_color: "#f4f4f4",
  radius: 16,
};

const EXCHANGE_RATE_TTL_MS = 30 * 60 * 1000;
const FALLBACK_SOURCE_CURRENCY = "USD";
const exchangeRateCache = new Map<string, { rate: number; timestamp: number }>();

export const clearExchangeRateCache = (): void => {
  exchangeRateCache.clear();
};

export const normalizeCurrency = (currency: string | undefined): string | undefined =>
  currency?.trim().toUpperCase() || undefined;

const normalizeLocale = (locale: string): string => locale.replace(/_/g, "-");

const fetchRateFromExchangeRateHost = async (from: string, to: string): Promise<number | null> => {
  const url = new URL("https://api.exchangerate.host/latest");
  url.searchParams.set("base", from);
  url.searchParams.set("symbols", to);
  const response = await fetch(url.toString());
  if (!response.ok) {
    return null;
  }
  const data = (await response.json()) as { rates?: Record<string, number> };
  const rate = data.rates?.[to];
  return rate && Number.isFinite(rate) ? rate : null;
};

const fetchRateFromErApi = async (from: string, to: string): Promise<number | null> => {
  const url = new URL(`https://open.er-api.com/v6/latest/${from}`);
  const response = await fetch(url.toString());
  if (!response.ok) {
    return null;
  }
  const data = (await response.json()) as { rates?: Record<string, number> };
  const rate = data.rates?.[to];
  return rate && Number.isFinite(rate) ? rate : null;
};

export const fetchExchangeRate = async (from: string, to: string): Promise<number | null> => {
  if (from === to) {
    return 1;
  }
  const key = `${from}->${to}`;
  const cached = exchangeRateCache.get(key);
  if (cached && Date.now() - cached.timestamp < EXCHANGE_RATE_TTL_MS) {
    return cached.rate;
  }

  const rate =
    (await fetchRateFromExchangeRateHost(from, to)) ??
    (await fetchRateFromErApi(from, to));
  if (!rate || !Number.isFinite(rate)) {
    return null;
  }
  exchangeRateCache.set(key, { rate, timestamp: Date.now() });
  return rate;
};

export const applyExchangeRate = (data: StockData, rate: number, currency: string): StockData => {
  if (!Number.isFinite(rate) || rate <= 0) {
    return data;
  }
  return {
    ...data,
    price: data.price * rate,
    change: data.change * rate,
    currency,
    series: data.series?.map((point) => ({
      ...point,
      value: point.value * rate,
    })),
  };
};

const toBoolean = (value: boolean | string | undefined, fallback: boolean): boolean => {
  if (value === undefined || value === null) {
    return fallback;
  }
  if (typeof value === "boolean") {
    return value;
  }
  return value === "true" || value === "1";
};

const toNumber = (
  value: number | string | undefined,
  fallback: number,
  options?: { min?: number; max?: number },
): number => {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }
  const parsed = typeof value === "number" ? value : Number.parseFloat(value);
  if (!Number.isFinite(parsed)) {
    return fallback;
  }
  const min = options?.min ?? parsed;
  const max = options?.max ?? parsed;
  return Math.min(Math.max(parsed, min), max);
};

const readProp = <T,>(props: StockPriceProps, key: string): T | undefined => {
  const record = props as Record<string, unknown>;
  if (record[key] !== undefined) {
    return record[key] as T;
  }
  const kebab = key.replace(/_/g, "-");
  if (record[kebab] !== undefined) {
    return record[kebab] as T;
  }
  return undefined;
};

const normalizeConfig = (props: StockPriceProps): NormalizedConfig => {
  const providerValue = readProp<ProviderId>(props, "provider");
  const provider = (Object.keys(providerLabels) as ProviderId[]).includes(
    providerValue as ProviderId,
  )
    ? (providerValue as ProviderId)
    : DEFAULT_CONFIG.provider;
  const apiToken = readProp<string>(props, "api_token");
  const symbol = readProp<string>(props, "symbol");
  const intervalValue = readProp<string>(props, "interval");
  const refreshSeconds = readProp<number | string>(props, "refresh_seconds");
  const rangeMinutes = readProp<number | string>(props, "range_minutes");
  const showSparkline = readProp<boolean | string>(props, "show_sparkline");
  const showChange = readProp<boolean | string>(props, "show_change");
  const showProvider = readProp<boolean | string>(props, "show_provider");
  const showTimestamp = readProp<boolean | string>(props, "show_timestamp");
  const showCurrency = readProp<boolean | string>(props, "show_currency");
  const timeFormat = readProp<string>(props, "time_format");
  const numberFormat = readProp<string>(props, "number_format");
  const compact = readProp<boolean | string>(props, "compact");
  const decimals = readProp<number | string>(props, "decimals");
  const currency = readProp<string>(props, "currency");
  const positiveColor = readProp<string>(props, "positive_color");
  const negativeColor = readProp<string>(props, "negative_color");
  const backgroundColor = readProp<string>(props, "background_color");
  const textColor = readProp<string>(props, "text_color");
  const borderColor = readProp<string>(props, "border_color");
  const radius = readProp<number | string>(props, "radius");

  return {
    provider,
    api_token: apiToken ?? DEFAULT_CONFIG.api_token,
    symbol: symbol ?? DEFAULT_CONFIG.symbol,
    interval: normalizeInterval(provider, intervalValue ?? DEFAULT_CONFIG.interval),
    refresh_seconds: toNumber(refreshSeconds, DEFAULT_CONFIG.refresh_seconds, { min: 15 }),
    range_minutes: toNumber(rangeMinutes, DEFAULT_CONFIG.range_minutes, { min: 30 }),
    show_sparkline: toBoolean(showSparkline, DEFAULT_CONFIG.show_sparkline),
    show_change: toBoolean(showChange, DEFAULT_CONFIG.show_change),
    show_provider: toBoolean(showProvider, DEFAULT_CONFIG.show_provider),
    show_timestamp: toBoolean(showTimestamp, DEFAULT_CONFIG.show_timestamp),
    show_currency: toBoolean(showCurrency, DEFAULT_CONFIG.show_currency),
    time_format:
      timeFormat === "12h" || timeFormat === "24h" || timeFormat === "auto"
        ? timeFormat
        : DEFAULT_CONFIG.time_format,
    number_format:
      numberFormat === "auto" ||
      numberFormat === "en-US" ||
      numberFormat === "en-GB" ||
      numberFormat === "de-DE" ||
      numberFormat === "fr-FR"
        ? numberFormat
        : DEFAULT_CONFIG.number_format,
    compact: toBoolean(compact, DEFAULT_CONFIG.compact),
    decimals: toNumber(decimals, DEFAULT_CONFIG.decimals, { min: 0, max: 6 }),
    currency: normalizeCurrency(currency) || DEFAULT_CONFIG.currency,
    positive_color: positiveColor ?? DEFAULT_CONFIG.positive_color,
    negative_color: negativeColor ?? DEFAULT_CONFIG.negative_color,
    background_color: backgroundColor ?? DEFAULT_CONFIG.background_color,
    text_color: textColor ?? DEFAULT_CONFIG.text_color,
    border_color: borderColor ?? DEFAULT_CONFIG.border_color,
    radius: toNumber(radius, DEFAULT_CONFIG.radius, { min: 0, max: 32 }),
  };
};

const buildSparkline = (series: StockData["series"], width = 160, height = 48) => {
  if (!series || series.length < 2) {
    return null;
  }

  const values = series.map((point) => point.value);
  const min = Math.min(...values);
  const max = Math.max(...values);
  const range = max - min || 1;

  const points = series.map((point, index) => {
    const x = (index / (series.length - 1)) * width;
    const y = height - ((point.value - min) / range) * height;
    return {
      x,
      y,
      value: point.value,
      key: `${x.toFixed(2)},${y.toFixed(2)}`,
    };
  });

  const path = `M ${points.map((point) => point.key).join(" L ")}`;
  const areaPath = `${path} L ${width},${height} L 0,${height} Z`;

  return { path, areaPath, min, max, points, width, height };
};

export const filterSeriesByRange = (
  series: StockSeriesPoint[] | undefined,
  rangeMinutes: number,
): StockSeriesPoint[] | undefined => {
  if (!series || series.length === 0) {
    return series;
  }
  if (!Number.isFinite(rangeMinutes) || rangeMinutes <= 0) {
    return series;
  }
  const latestTimestamp = Math.max(...series.map((point) => point.timestamp));
  const cutoff = latestTimestamp - rangeMinutes * 60 * 1000;
  return series.filter((point) => point.timestamp >= cutoff);
};

const withAlpha = (hexColor: string, alpha: number): string => {
  const normalized = hexColor.replace("#", "");
  if (normalized.length !== 6) {
    return `rgba(15, 23, 42, ${alpha})`;
  }
  const r = Number.parseInt(normalized.slice(0, 2), 16);
  const g = Number.parseInt(normalized.slice(2, 4), 16);
  const b = Number.parseInt(normalized.slice(4, 6), 16);
  return `rgba(${r}, ${g}, ${b}, ${alpha})`;
};

const getOverlayStops = (
  backgroundColor: string,
): { top: string; bottom: string; isDark: boolean } => {
  const normalized = backgroundColor.replace("#", "");
  if (normalized.length !== 6) {
    return {
      top: "rgba(255, 255, 255, 0.9)",
      bottom: "rgba(248, 250, 252, 0.7)",
      isDark: false,
    };
  }
  const r = Number.parseInt(normalized.slice(0, 2), 16);
  const g = Number.parseInt(normalized.slice(2, 4), 16);
  const b = Number.parseInt(normalized.slice(4, 6), 16);
  const luma = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  const isDark = luma < 90;
  return isDark
    ? { top: "rgba(12, 18, 32, 0.45)", bottom: "rgba(12, 18, 32, 0.12)", isDark }
    : { top: "rgba(255, 255, 255, 0.9)", bottom: "rgba(248, 250, 252, 0.7)", isDark };
};

// Shadcn-inspired layout and sparkline styling without external dependencies.
const widgetStyles = `
  :host {
    display: block;
  }
  .widget {
    --bg: var(--widget-bg);
    --text: var(--widget-text);
    --accent: var(--widget-accent);
    --positive: var(--widget-positive);
    --negative: var(--widget-negative);
    --border: var(--widget-border);
    --overlay-a: var(--widget-overlay-a);
    --overlay-b: var(--widget-overlay-b);
    background: linear-gradient(135deg, var(--overlay-a), var(--overlay-b)), var(--bg);
    border: 1px solid var(--border);
    border-radius: var(--widget-radius);
    color: var(--text);
    font-family: "Space Grotesk", "Avenir Next", "Segoe UI", sans-serif;
    padding: 16px 18px;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    gap: 12px;
    box-shadow: 0 12px 30px rgba(15, 23, 42, 0.08);
  }
  .widget.compact {
    padding: 10px 12px;
    gap: 6px;
  }
  .header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
  }
  .header.compact {
    gap: 8px;
  }
  .symbol {
    font-size: 14px;
    font-weight: 600;
    letter-spacing: 0.4px;
    text-transform: uppercase;
  }
  .symbol.compact {
    font-size: 12px;
    letter-spacing: 0.3px;
  }
  .provider {
    font-size: 11px;
    text-transform: uppercase;
    letter-spacing: 0.6px;
    color: var(--widget-muted);
  }
  .provider.compact {
    font-size: 9px;
    letter-spacing: 0.4px;
  }
  .price-row {
    display: flex;
    align-items: baseline;
    justify-content: space-between;
    gap: 16px;
  }
  .price-row.compact {
    gap: 10px;
  }
  .price {
    font-size: 30px;
    font-weight: 700;
    letter-spacing: -0.6px;
  }
  .price.compact {
    font-size: 20px;
    letter-spacing: -0.4px;
  }
  .change {
    display: inline-flex;
    align-items: center;
    gap: 6px;
    padding: 6px 10px;
    border-radius: 999px;
    font-size: 12px;
    font-weight: 600;
    background: var(--widget-chip);
  }
  .change.compact {
    gap: 4px;
    padding: 4px 7px;
    font-size: 10px;
  }
  .change.positive {
    color: var(--positive);
  }
  .change.negative {
    color: var(--negative);
  }
  .change.neutral {
    color: var(--accent);
  }
  .sparkline {
    position: relative;
    height: 48px;
    width: 100%;
    min-width: 0;
  }
  .sparkline.compact {
    height: 32px;
  }
  .sparkline svg {
    width: 100%;
    height: 100%;
    display: block;
    shape-rendering: geometricPrecision;
  }
  .sparkline-tooltip {
    position: absolute;
    background: var(--widget-tooltip-bg);
    color: var(--widget-tooltip-text);
    padding: 4px 6px;
    border-radius: 6px;
    font-size: 11px;
    pointer-events: none;
    white-space: nowrap;
    box-shadow: 0 6px 16px rgba(0, 0, 0, 0.25);
  }
  .sparkline-point {
    position: absolute;
    width: 6px;
    height: 6px;
    border-radius: 999px;
    background: var(--widget-point);
    border: 1px solid #ffffff;
    pointer-events: none;
    transform: translate(-50%, -50%);
  }
  .meta {
    display: flex;
    justify-content: space-between;
    font-size: 11px;
    color: var(--widget-muted);
  }
  .meta.compact {
    font-size: 9px;
  }
  .status {
    display: flex;
    align-items: center;
    gap: 8px;
    font-size: 12px;
    color: var(--widget-muted);
  }
  .error {
    color: var(--negative);
    font-size: 12px;
  }
  .stale {
    font-size: 11px;
    color: var(--widget-muted);
  }
  .stale.compact {
    font-size: 9px;
  }
`;

export const StockPrice = (props: StockPriceProps): ReactElement => {
  const config = useMemo(
    () => normalizeConfig(props),
    [
      props.provider,
      props.symbol,
      props.interval,
      props.compact,
      props.decimals,
      props.currency,
      props.api_token,
      props.refresh_seconds,
      props.range_minutes,
      props.show_sparkline,
      props.show_change,
      props.show_provider,
      props.show_timestamp,
      props.show_currency,
      props.time_format,
      props.number_format,
      props.positive_color,
      props.negative_color,
      props.background_color,
      props.text_color,
      props.border_color,
      props.radius,
    ],
  );
  const [data, setData] = useState<StockData | null>(null);
  const [status, setStatus] = useState<"idle" | "loading" | "ready" | "error">("idle");
  const [error, setError] = useState<string | null>(null);
  const [sparklineSize, setSparklineSize] = useState({ width: 160, height: 48 });
  const [hoveredPoint, setHoveredPoint] = useState<{
    x: number;
    y: number;
    left: number;
    top: number;
    value: number;
  } | null>(null);
  const gradientId = useId();
  const sparklineRef = useRef<HTMLDivElement | null>(null);
  const lastGoodData = useRef<StockData | null>(null);

  const fetchData = useCallback(async () => {
    if (!config.api_token) {
      setStatus("error");
      setError("Add an API token to load prices.");
      setData(null);
      return;
    }

    if (!config.symbol) {
      setStatus("error");
      setError("Add a stock symbol to load prices.");
      setData(null);
      return;
    }

    setStatus("loading");
    setError(null);
    try {
      let result = await fetchStockData({
        provider: config.provider,
        apiToken: config.api_token,
        symbol: config.symbol,
        interval: config.interval,
        rangeMinutes: config.range_minutes,
        wantSeries: config.show_sparkline,
      });
      const targetCurrency = normalizeCurrency(config.currency);
      const sourceCurrency = normalizeCurrency(result.currency)
        ?? (targetCurrency ? FALLBACK_SOURCE_CURRENCY : undefined);

      if (targetCurrency && sourceCurrency && targetCurrency !== sourceCurrency) {
        const rate = await fetchExchangeRate(sourceCurrency, targetCurrency);
        if (rate) {
          result = applyExchangeRate(result, rate, targetCurrency);
        }
      }
      lastGoodData.current = result;
      setData(result);
      setStatus("ready");
    } catch (fetchError) {
      const message = fetchError instanceof Error ? fetchError.message : "Failed to load data";
      if (lastGoodData.current) {
        // A refresh failed (provider timeout, CORS on an error response, ...): keep the last
        // good price on screen and say so, rather than replacing the card with an error.
        setData(lastGoodData.current);
        setStatus("ready");
        setError(message);
        return;
      }
      setStatus("error");
      setError(message);
    }
  }, [config]);

  useEffect(() => {
    fetchData();
    if (config.refresh_seconds <= 0) {
      return;
    }
    const interval = window.setInterval(fetchData, config.refresh_seconds * 1000);
    return () => window.clearInterval(interval);
  }, [fetchData, config.refresh_seconds]);

  const seriesForChart = useMemo(
    () => filterSeriesByRange(data?.series, config.range_minutes),
    [data?.series, config.range_minutes],
  );
  const sparkline = useMemo(
    () => buildSparkline(seriesForChart, sparklineSize.width, sparklineSize.height),
    [seriesForChart, sparklineSize.height, sparklineSize.width],
  );
  const trendDirection = data
    ? data.changePercent === 0
      ? "flat"
      : data.changePercent > 0
        ? "up"
        : "down"
    : "flat";
  const trendColor =
    trendDirection === "up"
      ? config.positive_color
      : trendDirection === "down"
        ? config.negative_color
        : "#94a3b8";

  const baseLocale = normalizeLocale(props.contentLanguage || "en-US");
  const numberLocale =
    config.number_format === "auto" ? baseLocale : normalizeLocale(config.number_format);
  const currency = config.currency ?? data?.currency;
  const priceFormatter = useMemo(() => {
    return new Intl.NumberFormat(numberLocale, {
      style: config.show_currency && currency ? "currency" : "decimal",
      currency: currency ?? "USD",
      minimumFractionDigits: config.decimals,
      maximumFractionDigits: config.decimals,
    });
  }, [numberLocale, config.show_currency, currency, config.decimals]);

  const changeFormatter = useMemo(() => {
    return new Intl.NumberFormat(numberLocale, {
      signDisplay: "always",
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    });
  }, [numberLocale]);

  const updatedAt = data?.updatedAt ? new Date(data.updatedAt) : null;
  const timeFormatOptions = useMemo(() => {
    const options: Intl.DateTimeFormatOptions = { hour: "2-digit", minute: "2-digit" };
    if (config.time_format === "12h") {
      options.hour12 = true;
    } else if (config.time_format === "24h") {
      options.hour12 = false;
    }
    return options;
  }, [config.time_format]);
  const overlayStops = useMemo(
    () => getOverlayStops(config.background_color),
    [config.background_color],
  );
  const handleSparklineMove = useCallback(
    (event: React.MouseEvent<HTMLDivElement>) => {
      if (!sparkline?.points?.length) return;
      const rect = event.currentTarget.getBoundingClientRect();
      const relativeX = Math.min(Math.max(event.clientX - rect.left, 0), rect.width);
      const index = Math.round((relativeX / rect.width) * (sparkline.points.length - 1));
      const point = sparkline.points[index];
      if (!point) {
        return;
      }
      setHoveredPoint({
        x: point.x,
        y: point.y,
        left: point.x * (rect.width / sparkline.width),
        top: point.y * (rect.height / sparkline.height),
        value: point.value,
      });
    },
    [sparkline],
  );

  const handleSparklineLeave = useCallback(() => {
    setHoveredPoint(null);
  }, []);

  useEffect(() => {
    const element = sparklineRef.current;
    if (!element) {
      return;
    }
    let frameId = 0;
    const updateSize = () => {
      const rect = element.getBoundingClientRect();
      const width = Math.max(rect.width, element.clientWidth, element.offsetWidth);
      const height = Math.max(rect.height, element.clientHeight, element.offsetHeight);
      if (width > 0 && height > 0) {
        setSparklineSize({ width, height });
      }
    };
    const scheduleUpdate = () => {
      if (typeof window.requestAnimationFrame === "function") {
        frameId = window.requestAnimationFrame(updateSize);
      } else {
        updateSize();
      }
    };
    scheduleUpdate();
    if (typeof ResizeObserver !== "undefined") {
      const observer = new ResizeObserver(scheduleUpdate);
      observer.observe(element);
      return () => {
        observer.disconnect();
        if (frameId) {
          window.cancelAnimationFrame(frameId);
        }
      };
    }
    window.addEventListener("resize", scheduleUpdate);
    return () => {
      window.removeEventListener("resize", scheduleUpdate);
      if (frameId) {
        window.cancelAnimationFrame(frameId);
      }
    };
  }, [config.show_sparkline, data?.series]);

  return (
    <div
      className={`widget${config.compact ? " compact" : ""}`}
      style={
        {
          "--widget-bg": config.background_color,
          "--widget-text": config.text_color,
          "--widget-accent": "#94a3b8",
          "--widget-positive": config.positive_color,
          "--widget-negative": config.negative_color,
          "--widget-border": config.border_color,
          "--widget-radius": `${config.radius}px`,
          "--widget-muted": withAlpha(config.text_color, 0.6),
          "--widget-chip": withAlpha(config.text_color, 0.12),
          "--widget-overlay-a": overlayStops.top,
          "--widget-overlay-b": overlayStops.bottom,
          "--widget-tooltip-bg": overlayStops.isDark
            ? "rgba(15, 23, 42, 0.92)"
            : "rgba(15, 23, 42, 0.9)",
          "--widget-tooltip-text": overlayStops.isDark ? "#f8fafc" : "#ffffff",
          "--widget-point": trendColor,
        } as React.CSSProperties
      }
      aria-live="polite"
    >
      <style>{widgetStyles}</style>
      <div className={`header${config.compact ? " compact" : ""}`}>
        <div className={`symbol${config.compact ? " compact" : ""}`}>{config.symbol}</div>
        {config.show_provider && <div className={`provider${config.compact ? " compact" : ""}`}>{providerLabels[config.provider]}</div>}
      </div>
      {status === "loading" && (
        <div className="status">
          <PulseIcon color="#94a3b8" />
          <span>Fetching latest price…</span>
        </div>
      )}
      {status === "error" && <div className="error">{error ?? "Unable to load data"}</div>}
      {data && status !== "error" && (
        <>
          <div className={`price-row${config.compact ? " compact" : ""}`}>
            <div className={`price${config.compact ? " compact" : ""}`}>{priceFormatter.format(data.price)}</div>
          {config.show_change && (
            <div
              className={`change ${config.compact ? "compact " : ""}${
                trendDirection === "down" ? "negative" : trendDirection === "up" ? "positive" : "neutral"
                }`}
                aria-label={`Change ${data.changePercent.toFixed(2)} percent`}
              >
                <TrendIcon direction={trendDirection} color={trendColor} />
                <span>{changeFormatter.format(data.change)}</span>
                <span>({data.changePercent.toFixed(2)}%)</span>
              </div>
            )}
          </div>
          {config.show_sparkline && sparkline && (
            <div
              className={`sparkline${config.compact ? " compact" : ""}`}
              aria-hidden="true"
              ref={sparklineRef}
              onMouseMove={handleSparklineMove}
              onMouseLeave={handleSparklineLeave}
            >
              <svg
                viewBox={`0 0 ${sparkline.width} ${sparkline.height}`}
                preserveAspectRatio="none"
                role="presentation"
              >
                <defs>
                  <linearGradient id={gradientId} x1="0" y1="0" x2="0" y2="1">
                    <stop offset="0%" stopColor={trendColor} stopOpacity="0.22" />
                    <stop offset="100%" stopColor={trendColor} stopOpacity="0" />
                  </linearGradient>
                </defs>
                <path
                  d={sparkline.areaPath}
                  fill={`url(#${gradientId})`}
                  stroke="none"
                />
                <path
                  d={sparkline.path}
                  fill="none"
                  stroke={trendColor}
                  strokeWidth={1}
                  vectorEffect="non-scaling-stroke"
                  shapeRendering="geometricPrecision"
                />
              </svg>
              {hoveredPoint && (
                <div
                  className="sparkline-point"
                  style={{
                    left: hoveredPoint.left,
                    top: hoveredPoint.top,
                  }}
                />
              )}
              {hoveredPoint && (
                <div
                  className="sparkline-tooltip"
                  style={{
                    left: hoveredPoint.left,
                    top: hoveredPoint.top,
                    transform: "translate(-50%, -140%)",
                  }}
                >
                  {priceFormatter.format(hoveredPoint.value)}
                </div>
              )}
            </div>
          )}
          {(config.show_timestamp || config.show_provider) && (
            <div className={`meta${config.compact ? " compact" : ""}`}>
              {config.show_timestamp && updatedAt ? (
                <span>
                  Updated {updatedAt.toLocaleTimeString(baseLocale, { ...timeFormatOptions, timeZoneName: "short" })},{" "}
                  {updatedAt.toLocaleDateString(baseLocale, { month: "short", day: "numeric" })}
                </span>
              ) : (
                <span />
              )}
              <span>{config.interval}</span>
            </div>
          )}
          {status === "ready" && error && (
            <div className={`stale${config.compact ? " compact" : ""}`} role="status">
              Couldn’t refresh — showing last price
            </div>
          )}
        </>
      )}
    </div>
  );
};
