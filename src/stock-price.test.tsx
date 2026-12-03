import React, { act } from "react"
import {fireEvent, render, screen, waitFor} from "@testing-library/react"

import {
    StockPrice,
    applyExchangeRate,
    clearExchangeRateCache,
    fetchExchangeRate,
    filterSeriesByRange,
    normalizeCurrency,
} from "./stock-price";

const setFetchResponse = (body: unknown, options?: { ok?: boolean; status?: number }) => {
    const ok = options?.ok ?? true;
    const status = options?.status ?? (ok ? 200 : 500);
    globalThis.fetch = (async () =>
        ({
            ok,
            status,
            json: async () => body,
        }) as Response) as typeof fetch;
};

const setFetchByUrl = (handler: (url: string) => Response) => {
    globalThis.fetch = (async (input: RequestInfo | URL) => {
        const url = typeof input === "string" ? input : input.toString();
        return handler(url);
    }) as typeof fetch;
};

const setFetchReject = (error: unknown) => {
    globalThis.fetch = (async () => {
        throw error;
    }) as typeof fetch;
};

const escapeRegExp = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

describe("StockPrice", () => {
    it("should render the component", async () => {
        setFetchResponse({
            status: "ok",
            meta: { currency: "USD" },
            values: [
                { datetime: "2024-05-01 10:00:00", close: "180.25" },
                { datetime: "2024-05-01 10:05:00", close: "181.10" },
            ],
        });

        render(
            <StockPrice
                contentLanguage="en-US"
                provider="twelve-data"
                api_token="test-token"
                symbol="AAPL"
                show_sparkline={false}
            />
        );

        expect(await screen.findByText("AAPL")).toBeInTheDocument();
        expect(await screen.findByText(/\$181.10/)).toBeInTheDocument();
    })

    it("honors boolean props passed as strings", async () => {
        setFetchResponse({
            status: "ok",
            meta: { currency: "USD" },
            values: [
                { datetime: "2024-05-01 10:00:00", close: "180.25" },
                { datetime: "2024-05-01 10:05:00", close: "181.10" },
            ],
        });

        render(
            <StockPrice
                contentLanguage="en-US"
                provider="twelve-data"
                api_token="test-token"
                symbol="AAPL"
                show_sparkline="false"
                show_change="false"
                show_provider="false"
            />
        );

        expect(await screen.findByText("AAPL")).toBeInTheDocument();
        expect(screen.queryByText("Twelve Data")).toBeNull();
        expect(document.querySelector(".sparkline")).toBeNull();
    })

    it("uses number formatting override", async () => {
        setFetchResponse({
            status: "ok",
            meta: { currency: "USD" },
            values: [
                { datetime: "2024-05-01 10:00:00", close: "180.25" },
                { datetime: "2024-05-01 10:05:00", close: "181.10" },
            ],
        });

        render(
            <StockPrice
                contentLanguage="en-US"
                provider="twelve-data"
                api_token="test-token"
                symbol="AAPL"
                number_format="de-DE"
                show_currency={false}
                show_sparkline={false}
            />
        );

        expect(await screen.findByText(/181,10/)).toBeInTheDocument();
    })

    it("formats timestamps using 24h time format", async () => {
        setFetchResponse({
            status: "ok",
            values: [
                { datetime: "2024-05-01 12:05:00", close: "180.25" },
                { datetime: "2024-05-01 13:10:00", close: "181.10" },
            ],
        });
        const updatedAt = new Date(Date.parse("2024-05-01 13:10:00"));
        const expected = new Intl.DateTimeFormat("en-US", {
            hour: "2-digit",
            minute: "2-digit",
            hour12: false,
        }).format(updatedAt);

        render(
            <StockPrice
                contentLanguage="en-US"
                provider="twelve-data"
                api_token="test-token"
                symbol="AAPL"
                time_format="24h"
                show_sparkline={false}
            />
        );

        expect(await screen.findByText(new RegExp(`Updated ${escapeRegExp(expected)}`))).toBeInTheDocument();
    })

    it("formats timestamps using 12h time format", async () => {
        setFetchResponse({
            status: "ok",
            values: [
                { datetime: "2024-05-01 12:05:00", close: "180.25" },
                { datetime: "2024-05-01 13:10:00", close: "181.10" },
            ],
        });
        const updatedAt = new Date(Date.parse("2024-05-01 13:10:00"));
        const expected = new Intl.DateTimeFormat("en-US", {
            hour: "2-digit",
            minute: "2-digit",
            hour12: true,
        }).format(updatedAt);

        render(
            <StockPrice
                contentLanguage="en-US"
                provider="twelve-data"
                api_token="test-token"
                symbol="AAPL"
                time_format="12h"
                show_sparkline={false}
            />
        );

        expect(await screen.findByText(new RegExp(`Updated ${escapeRegExp(expected)}`))).toBeInTheDocument();
    })

    it("shows timezone and date next to the updated time", async () => {
        setFetchResponse({
            status: "ok",
            values: [
                { datetime: "2024-05-01 12:05:00", close: "180.25" },
                { datetime: "2024-05-01 13:10:00", close: "181.10" },
            ],
        });
        const updatedAt = new Date(Date.parse("2024-05-01 13:10:00"));
        const expectedDate = updatedAt.toLocaleDateString("en-US", { month: "short", day: "numeric" });
        const expectedTime = updatedAt.toLocaleTimeString("en-US", {
            hour: "2-digit",
            minute: "2-digit",
            timeZoneName: "short",
        });

        render(
            <StockPrice
                contentLanguage="en-US"
                provider="twelve-data"
                api_token="test-token"
                symbol="AAPL"
                show_sparkline={false}
            />
        );

        const label = await screen.findByText(/^Updated/);
        expect(label.textContent).toContain(expectedTime);
        expect(label.textContent).toContain(expectedDate);
    })

    it("keeps the last good price on screen when a refresh fails", async () => {
        setFetchResponse({
            status: "ok",
            meta: { currency: "USD" },
            values: [
                { datetime: "2024-05-01 10:00:00", close: "180.25" },
                { datetime: "2024-05-01 10:05:00", close: "181.10" },
            ],
        });

        const view = render(
            <StockPrice
                contentLanguage="en-US"
                provider="twelve-data"
                api_token="test-token"
                symbol="AAPL"
                show_sparkline={false}
            />
        );

        expect(await screen.findByText(/\$181.10/)).toBeInTheDocument();

        // Next fetch fails (e.g. provider timeout). Changing a prop triggers a re-fetch.
        setFetchReject(new TypeError("Failed to fetch"));
        view.rerender(
            <StockPrice
                contentLanguage="en-US"
                provider="twelve-data"
                api_token="test-token"
                symbol="AAPL"
                show_sparkline={false}
                decimals={3}
            />
        );

        expect(await screen.findByText(/Couldn’t refresh/)).toBeInTheDocument();
        // price still visible (now with 3 decimals), no error card
        expect(screen.getByText(/\$181.100/)).toBeInTheDocument();
        expect(screen.queryByText("Failed to fetch")).not.toBeInTheDocument();
    })

    it("shows a loading state when fetch is pending", async () => {
        globalThis.fetch = (async () => new Promise(() => {})) as typeof fetch;

        render(
            <StockPrice
                contentLanguage="en-US"
                provider="twelve-data"
                api_token="test-token"
                symbol="AAPL"
            />
        );

        expect(await screen.findByText("Fetching latest price…")).toBeInTheDocument();
    })

    it("shows an error when api token is missing", async () => {
        render(
            <StockPrice
                contentLanguage="en-US"
                provider="twelve-data"
                symbol="AAPL"
            />
        );

        expect(await screen.findByText("Add an API token to load prices.")).toBeInTheDocument();
    })

    it("shows an error when symbol is missing", async () => {
        render(
            <StockPrice
                contentLanguage="en-US"
                provider="twelve-data"
                api_token="test-token"
                symbol=""
            />
        );

        expect(await screen.findByText("Add a stock symbol to load prices.")).toBeInTheDocument();
    })

    it("surfaces fetch errors", async () => {
        setFetchResponse({}, { ok: false, status: 500 });

        render(
            <StockPrice
                contentLanguage="en-US"
                provider="twelve-data"
                api_token="test-token"
                symbol="AAPL"
            />
        );

        expect(await screen.findByText("Request failed: 500")).toBeInTheDocument();
    })

    it("handles non-error throws during fetch", async () => {
        setFetchReject("nope");

        render(
            <StockPrice
                contentLanguage="en-US"
                provider="twelve-data"
                api_token="test-token"
                symbol="AAPL"
            />
        );

        expect(await screen.findByText("Failed to load data")).toBeInTheDocument();
    })

    it("renders sparkline for flat data and clamps numeric config values", async () => {
        setFetchResponse({
            status: "ok",
            meta: { currency: "USD" },
            values: [
                { datetime: "invalid-date", close: "100.00" },
                { datetime: "invalid-date", close: "100.00" },
            ],
        });

        const props = {
            contentLanguage: "en_US",
            provider: "twelve-data" as const,
            symbol: "AAPL",
            show_sparkline: true,
            refresh_seconds: "0",
            decimals: "10",
            radius: "40",
            text_color: "not-a-hex",
            ["api-token"]: "test-token",
        };

        render(<StockPrice {...(props as unknown as React.ComponentProps<typeof StockPrice>)} />);

        expect(await screen.findByText(/0.00%/)).toBeInTheDocument();
        expect(document.querySelector(".sparkline")).toBeNull();
        const widget = document.querySelector(".widget");
        expect(widget?.getAttribute("style")).toContain("--widget-radius: 32px");
        expect(widget?.getAttribute("style")).toContain("--widget-muted: rgba(15, 23, 42, 0.6)");
    })

    it("falls back to default overlay when background color is invalid", async () => {
        setFetchResponse({
            status: "ok",
            values: [
                { datetime: "2024-05-01 10:00:00", close: "105.00" },
                { datetime: "2024-05-01 10:05:00", close: "110.00" },
            ],
        });

        render(
            <StockPrice
                contentLanguage="en-US"
                provider="twelve-data"
                api_token="test-token"
                symbol="AAPL"
                background_color="not-a-hex"
            />
        );

        await screen.findByText(/110\.00/);
        const widget = document.querySelector(".widget");
        expect(widget?.getAttribute("style")).toContain("--widget-overlay-a: rgba(255, 255, 255, 0.9)");
        expect(widget?.getAttribute("style")).toContain("--widget-overlay-b: rgba(248, 250, 252, 0.7)");
    })

    it("skips sparkline rendering when series is too short", async () => {
        setFetchResponse({
            status: "ok",
            meta: { currency: "USD" },
            values: [
                { datetime: "2024-05-01 10:00:00", close: "95.00" },
            ],
        });

        render(
            <StockPrice
                contentLanguage="en-US"
                provider="twelve-data"
                api_token="test-token"
                symbol="AAPL"
                show_sparkline={true}
            />
        );

        expect(await screen.findByText("AAPL")).toBeInTheDocument();
        expect(document.querySelector(".sparkline")).toBeNull();
    })

    it("renders negative change with compact layout", async () => {
        setFetchResponse({
            status: "ok",
            values: [
                { datetime: "2024-05-01 10:00:00", close: "105.00" },
                { datetime: "2024-05-01 10:05:00", close: "100.00" },
            ],
        });

        render(
            <StockPrice
                contentLanguage="en-US"
                provider="twelve-data"
                api_token="test-token"
                symbol="AAPL"
                compact={true}
                show_change="1"
                show_currency="false"
                decimals="bad"
                radius="-5"
            />
        );

        expect(await screen.findByText(/-5.00/)).toBeInTheDocument();
        expect(document.querySelector(".change.negative")).not.toBeNull();
        const widget = document.querySelector(".widget");
        expect(widget?.getAttribute("style")).toContain("--widget-radius: 0px");
    })

    it("filters the series based on range minutes", () => {
        const now = Date.now();
        const series = [
            { timestamp: now - 60 * 60 * 1000, value: 100 },
            { timestamp: now - 30 * 60 * 1000, value: 110 },
            { timestamp: now - 5 * 60 * 1000, value: 120 },
        ];

        const filtered = filterSeriesByRange(series, 20);
        expect(filtered?.length).toBe(1);
        expect(filtered?.[0].value).toBe(120);

        const full = filterSeriesByRange(series, 120);
        expect(full?.length).toBe(3);
    })

    it("keeps the full series when range is invalid", () => {
        const now = Date.now();
        const series = [
            { timestamp: now - 60 * 60 * 1000, value: 100 },
            { timestamp: now - 30 * 60 * 1000, value: 110 },
        ];

        const unchanged = filterSeriesByRange(series, 0);
        expect(unchanged).toBe(series);
    })

    it("darkens overlay when background is dark", async () => {
        setFetchResponse({
            status: "ok",
            values: [
                { datetime: "2024-05-01 10:00:00", close: "105.00" },
                { datetime: "2024-05-01 10:05:00", close: "110.00" },
            ],
        });

        render(
            <StockPrice
                contentLanguage="en-US"
                provider="twelve-data"
                api_token="test-token"
                symbol="AAPL"
                background_color="#000000"
                text_color="#ffffff"
            />
        );

        await screen.findByText(/110\.00/);
        const widget = document.querySelector(".widget");
        expect(widget?.getAttribute("style")).toContain("--widget-overlay-a: rgba(12, 18, 32, 0.45)");
        expect(widget?.getAttribute("style")).toContain("--widget-overlay-b: rgba(12, 18, 32, 0.12)");
    })

    it("normalizes currency codes", () => {
        expect(normalizeCurrency(" usd ")).toBe("USD");
        expect(normalizeCurrency("")).toBeUndefined();
    })

    it("applies exchange rate to data", () => {
        const result = applyExchangeRate(
            { price: 10, change: 1, changePercent: 10, series: [{ timestamp: 1, value: 10 }] },
            2,
            "EUR",
        );

        expect(result.price).toBe(20);
        expect(result.change).toBe(2);
        expect(result.currency).toBe("EUR");
        expect(result.series?.[0].value).toBe(20);
    })

    it("keeps data when exchange rate is invalid", () => {
        const data = { price: 10, change: 1, changePercent: 10, series: [{ timestamp: 1, value: 10 }] };
        const result = applyExchangeRate(data, 0, "EUR");
        expect(result).toBe(data);
    })

    it("fetches exchange rate with cache", async () => {
        clearExchangeRateCache();
        setFetchByUrl(() =>
            ({
                ok: true,
                json: async () => ({ rates: { EUR: 1.25 } }),
            }) as Response,
        );

        const rate = await fetchExchangeRate("USD", "EUR");
        expect(rate).toBeCloseTo(1.25, 2);

        setFetchByUrl(() =>
            ({
                ok: true,
                json: async () => ({ rates: { EUR: 2 } }),
            }) as Response,
        );
        const cached = await fetchExchangeRate("USD", "EUR");
        expect(cached).toBeCloseTo(1.25, 2);
    })

    it("returns a fixed rate for matching currencies", async () => {
        const rate = await fetchExchangeRate("USD", "USD");
        expect(rate).toBe(1);
    })

    it("returns null when exchange rate providers fail", async () => {
        clearExchangeRateCache();
        setFetchByUrl(() =>
            ({
                ok: false,
                status: 500,
                json: async () => ({}),
            }) as Response,
        );

        const rate = await fetchExchangeRate("USD", "EUR");
        expect(rate).toBeNull();
    })

    it("falls back to the secondary exchange rate provider", async () => {
        clearExchangeRateCache();
        setFetchByUrl((url) => {
            if (url.includes("exchangerate.host")) {
                return {
                    ok: true,
                    json: async () => ({ rates: {} }),
                } as Response;
            }
            return {
                ok: true,
                json: async () => ({ rates: { EUR: 1.5 } }),
            } as Response;
        });

        const rate = await fetchExchangeRate("USD", "EUR");
        expect(rate).toBeCloseTo(1.5, 2);
    })

    it("renders sparkline tooltip on hover", async () => {
        setFetchResponse({
            status: "ok",
            meta: { currency: "USD" },
            values: [
                { datetime: "2024-05-01 10:00:00", close: "100.00" },
                { datetime: "2024-05-01 10:05:00", close: "101.00" },
            ],
        });

        render(
            <StockPrice
                contentLanguage="en-US"
                provider="twelve-data"
                api_token="test-token"
                symbol="AAPL"
            />
        );

        await screen.findByText(/\$101\.00/);
        const sparkline = document.querySelector(".sparkline") as HTMLDivElement | null;
        expect(sparkline).not.toBeNull();

        if (!sparkline) {
            return;
        }

        Object.defineProperty(sparkline, "getBoundingClientRect", {
            value: () => ({
                width: 200,
                height: 48,
                left: 0,
                top: 0,
                right: 200,
                bottom: 48,
            }),
        });

        fireEvent.mouseMove(sparkline, { clientX: 200, clientY: 24 });
        const tooltip = await screen.findByText(/\$101\.00/, {
            selector: ".sparkline-tooltip",
        });
        expect(tooltip).toBeInTheDocument();

        fireEvent.mouseLeave(sparkline);
        expect(document.querySelector(".sparkline-tooltip")).toBeNull();
    })

    it("handles sparkline hover when rect width is zero", async () => {
        setFetchResponse({
            status: "ok",
            meta: { currency: "USD" },
            values: [
                { datetime: "2024-05-01 10:00:00", close: "100.00" },
                { datetime: "2024-05-01 10:05:00", close: "101.00" },
            ],
        });

        render(
            <StockPrice
                contentLanguage="en-US"
                provider="twelve-data"
                api_token="test-token"
                symbol="AAPL"
            />
        );

        await screen.findByText(/\$101\.00/);
        const sparkline = document.querySelector(".sparkline") as HTMLDivElement | null;
        expect(sparkline).not.toBeNull();

        if (!sparkline) {
            return;
        }

        Object.defineProperty(sparkline, "getBoundingClientRect", {
            value: () => ({
                width: 0,
                height: 48,
                left: 0,
                top: 0,
                right: 0,
                bottom: 48,
            }),
        });

        fireEvent.mouseMove(sparkline, { clientX: 0, clientY: 24 });
        expect(document.querySelector(".sparkline-tooltip")).toBeNull();
    })

    it("updates sparkline size without requestAnimationFrame", async () => {
        const originalRaf = window.requestAnimationFrame;
        const originalResizeObserver = window.ResizeObserver;
        const originalGlobalResizeObserver = globalThis.ResizeObserver;
        // @ts-expect-error requestAnimationFrame is writable in tests
        window.requestAnimationFrame = undefined;
        // @ts-expect-error ResizeObserver is writable in tests
        window.ResizeObserver = undefined;
        // @ts-expect-error ResizeObserver is writable in tests
        globalThis.ResizeObserver = undefined;

        setFetchResponse({
            status: "ok",
            meta: { currency: "USD" },
            values: [
                { datetime: "2024-05-01 10:00:00", close: "100.00" },
                { datetime: "2024-05-01 10:05:00", close: "101.00" },
            ],
        });

        const { unmount } = render(
            <StockPrice
                contentLanguage="en-US"
                provider="twelve-data"
                api_token="test-token"
                symbol="AAPL"
            />
        );

        await screen.findByText(/\$101\.00/);
        const sparkline = document.querySelector(".sparkline") as HTMLDivElement | null;
        expect(sparkline).not.toBeNull();

        if (!sparkline) {
            return;
        }

        Object.defineProperty(sparkline, "getBoundingClientRect", {
            value: () => ({
                width: 300,
                height: 48,
                left: 0,
                top: 0,
                right: 300,
                bottom: 48,
            }),
        });
        Object.defineProperty(sparkline, "clientWidth", { value: 300 });
        Object.defineProperty(sparkline, "clientHeight", { value: 48 });
        Object.defineProperty(sparkline, "offsetWidth", { value: 300 });
        Object.defineProperty(sparkline, "offsetHeight", { value: 48 });

        act(() => {
            fireEvent(window, new Event("resize"));
        });
        const svg = sparkline.querySelector("svg");
        await waitFor(() => {
            expect(svg?.getAttribute("viewBox")).toBe("0 0 300 48");
        });

        unmount();
        window.requestAnimationFrame = originalRaf;
        window.ResizeObserver = originalResizeObserver;
        globalThis.ResizeObserver = originalGlobalResizeObserver;
    })

    it("uses ResizeObserver and cancels animation frame on cleanup", async () => {
        const originalResizeObserver = window.ResizeObserver;
        const originalGlobalResizeObserver = globalThis.ResizeObserver;
        const originalRaf = window.requestAnimationFrame;
        const originalCancel = window.cancelAnimationFrame;
        const cancelMock = jest.fn();
        let resizeCallback: ResizeObserverCallback | undefined;

        window.requestAnimationFrame = (callback: FrameRequestCallback) => {
            callback(0);
            return 42;
        };
        window.cancelAnimationFrame = cancelMock;

        class ResizeObserverMock {
            constructor(callback: ResizeObserverCallback) {
                resizeCallback = callback;
            }
            observe() {}
            disconnect() {}
        }

        window.ResizeObserver = ResizeObserverMock as unknown as typeof ResizeObserver;
        globalThis.ResizeObserver = ResizeObserverMock as unknown as typeof ResizeObserver;

        setFetchResponse({
            status: "ok",
            meta: { currency: "USD" },
            values: [
                { datetime: "2024-05-01 10:00:00", close: "100.00" },
                { datetime: "2024-05-01 10:05:00", close: "101.00" },
            ],
        });

        const { unmount } = render(
            <StockPrice
                contentLanguage="en-US"
                provider="twelve-data"
                api_token="test-token"
                symbol="AAPL"
            />
        );

        await screen.findByText(/\$101\.00/);
        const sparkline = document.querySelector(".sparkline") as HTMLDivElement | null;
        expect(sparkline).not.toBeNull();

        if (!sparkline) {
            return;
        }

        Object.defineProperty(sparkline, "getBoundingClientRect", {
            value: () => ({
                width: 240,
                height: 48,
                left: 0,
                top: 0,
                right: 240,
                bottom: 48,
            }),
        });
        Object.defineProperty(sparkline, "clientWidth", { value: 240 });
        Object.defineProperty(sparkline, "clientHeight", { value: 48 });
        Object.defineProperty(sparkline, "offsetWidth", { value: 240 });
        Object.defineProperty(sparkline, "offsetHeight", { value: 48 });

        const callback = resizeCallback;
        if (callback) {
            act(() => {
                callback([], sparkline as unknown as ResizeObserver);
            });
        }
        unmount();
        expect(cancelMock).toHaveBeenCalled();

        window.ResizeObserver = originalResizeObserver;
        globalThis.ResizeObserver = originalGlobalResizeObserver;
        window.requestAnimationFrame = originalRaf;
        window.cancelAnimationFrame = originalCancel;
    })

    it("converts price when target currency differs from provider currency", async () => {
        clearExchangeRateCache();
        setFetchByUrl((url) => {
            if (url.includes("twelvedata")) {
                return {
                    ok: true,
                    json: async () => ({
                        status: "ok",
                        meta: { currency: "USD" },
                        values: [
                            { datetime: "2024-05-01 10:00:00", close: "100.00" },
                            { datetime: "2024-05-01 10:05:00", close: "101.00" },
                        ],
                    }),
                } as Response;
            }
            if (url.includes("exchangerate.host") || url.includes("open.er-api.com")) {
                return {
                    ok: true,
                    json: async () => ({ rates: { EUR: 2 } }),
                } as Response;
            }
            return { ok: false, status: 500, json: async () => ({}) } as Response;
        });

        render(
            <StockPrice
                contentLanguage="en-US"
                provider="twelve-data"
                api_token="test-token"
                symbol="AAPL"
                currency="EUR"
            />
        );

        expect(await screen.findByText(/€202\.00/)).toBeInTheDocument();
    })

    it("converts price when provider currency is missing", async () => {
        clearExchangeRateCache();
        setFetchByUrl((url) => {
            if (url.includes("twelvedata")) {
                return {
                    ok: true,
                    json: async () => ({
                        status: "ok",
                        values: [
                            { datetime: "2024-05-01 10:00:00", close: "50.00" },
                            { datetime: "2024-05-01 10:05:00", close: "55.00" },
                        ],
                    }),
                } as Response;
            }
            if (url.includes("exchangerate.host") || url.includes("open.er-api.com")) {
                return {
                    ok: true,
                    json: async () => ({ rates: { EUR: 2 } }),
                } as Response;
            }
            return { ok: false, status: 500, json: async () => ({}) } as Response;
        });

        render(
            <StockPrice
                contentLanguage="en-US"
                provider="twelve-data"
                api_token="test-token"
                symbol="AAPL"
                currency="EUR"
            />
        );

        expect(await screen.findByText(/€110\.00/)).toBeInTheDocument();
    })
})
