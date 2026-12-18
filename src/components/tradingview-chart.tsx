import { useEffect, useRef, useState } from "react";
import { fmt } from "@/lib/market";
import type { Instrument } from "@/lib/market";
import type { ChartInterval, QuoteMap } from "@/lib/market-data";
import {
  VantorDatafeed,
  intervalToResolution,
  resolutionToInterval,
  type TradingViewPendingOrder,
  type TradingViewPosition,
} from "@/lib/tradingview/datafeed";
import { publishQuotes } from "@/lib/tradingview/quote-hub";
import type {
  ChartingLibraryFeatureset,
  ChartingLibraryWidgetOptions,
  IChartingLibraryWidget,
  LibrarySymbolInfo,
  ResolutionString,
} from "@/lib/tradingview/types/charting_library";

declare global {
  interface Window {
    TradingView?: {
      widget: new (options: ChartingLibraryWidgetOptions) => IChartingLibraryWidget;
    };
  }
}

const LIBRARY_PATH = "/charting_library/";
const LIBRARY_SCRIPT = `${LIBRARY_PATH}charting_library.standalone.js`;

const ENABLED_FEATURES: ChartingLibraryFeatureset[] = [
  "study_templates",
  "chart_template_storage",
  "header_in_fullscreen_mode",
  "side_toolbar_in_fullscreen_mode",
  "display_market_status",
  "show_interval_dialog_on_key_press",
  "use_last_visible_bar_value_in_legend",
  "two_character_bar_marks_labels",
  "confirm_overwrite_if_chart_layout_with_name_exists",
  "determine_first_data_request_size_using_visible_range",
];

const DISABLED_FEATURES: ChartingLibraryFeatureset[] = [
  "pre_post_market_sessions",
  "seconds_resolution",
  "tick_resolution",
  "volume_force_overlay",
  "charting_library_debug_mode",
  "show_dom_first_time",
];

const OVERRIDES: NonNullable<ChartingLibraryWidgetOptions["overrides"]> = {
  "paneProperties.background": "#0e131b",
  "paneProperties.backgroundGradientStartColor": "#0e131b",
  "paneProperties.backgroundGradientEndColor": "#0e131b",
  "paneProperties.vertGridProperties.color": "#1b2230",
  "paneProperties.horzGridProperties.color": "#1b2230",
  "paneProperties.crossHairProperties.color": "#5a6578",
  "scalesProperties.textColor": "#9aa3b2",
  "scalesProperties.lineColor": "#2b3445",
  "mainSeriesProperties.candleStyle.upColor": "#34c77b",
  "mainSeriesProperties.candleStyle.downColor": "#f05a4f",
  "mainSeriesProperties.candleStyle.borderUpColor": "#34c77b",
  "mainSeriesProperties.candleStyle.borderDownColor": "#f05a4f",
  "mainSeriesProperties.candleStyle.wickUpColor": "#34c77b",
  "mainSeriesProperties.candleStyle.wickDownColor": "#f05a4f",
};

let libraryPromise: Promise<void> | null = null;

function loadLibrary(): Promise<void> {
  if (typeof window === "undefined") return Promise.resolve();
  if (window.TradingView?.widget) return Promise.resolve();
  if (!libraryPromise) {
    libraryPromise = new Promise<void>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = LIBRARY_SCRIPT;
      script.async = true;
      script.addEventListener("load", () => resolve());
      script.addEventListener("error", () => {
        libraryPromise = null;
        reject(new Error("Failed to load the charting library"));
      });
      document.head.appendChild(script);
    });
  }
  return libraryPromise;
}

type TradingViewChartProps = {
  symbol: string;
  interval: ChartInterval;
  accountId: string | null;
  instruments: Instrument[];
  quotes: QuoteMap;
  positions?: TradingViewPosition[];
  pendingOrders?: TradingViewPendingOrder[];
  onSymbolChange?: (symbol: string) => void;
  onIntervalChange?: (interval: ChartInterval) => void;
  className?: string;
};

export function TradingViewChart({
  symbol,
  interval,
  accountId,
  instruments,
  quotes,
  positions = [],
  pendingOrders = [],
  onSymbolChange,
  onIntervalChange,
  className,
}: TradingViewChartProps) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const widgetRef = useRef<IChartingLibraryWidget | null>(null);
  const readyRef = useRef(false);
  const symbolRef = useRef(symbol);
  const intervalRef = useRef(interval);
  const [status, setStatus] = useState<"loading" | "ready" | "error">("loading");

  const propsRef = useRef({ symbol, interval, instruments, accountId, positions, pendingOrders });
  propsRef.current = { symbol, interval, instruments, accountId, positions, pendingOrders };

  const onSymbolChangeRef = useRef(onSymbolChange);
  onSymbolChangeRef.current = onSymbolChange;
  const onIntervalChangeRef = useRef(onIntervalChange);
  onIntervalChangeRef.current = onIntervalChange;

  useEffect(() => {
    publishQuotes(quotes);
  }, [quotes]);

  useEffect(() => {
    let disposed = false;
    const container = containerRef.current;
    if (!container) return;

    void loadLibrary()
      .then(() => {
        if (disposed || !containerRef.current || !window.TradingView) return;
        const datafeed = new VantorDatafeed({
          instruments: () => propsRef.current.instruments,
          accountId: () => propsRef.current.accountId,
          positions: () => propsRef.current.positions,
          pendingOrders: () => propsRef.current.pendingOrders,
        });
        const widget = new window.TradingView.widget({
          container: containerRef.current,
          datafeed,
          symbol: propsRef.current.symbol,
          interval: intervalToResolution(propsRef.current.interval),
          library_path: LIBRARY_PATH,
          locale: "en",
          theme: "dark",
          autosize: true,
          fullscreen: false,
          load_last_chart: true,
          auto_save_delay: 5,
          toolbar_bg: "#0f141d",
          enabled_features: ENABLED_FEATURES,
          disabled_features: DISABLED_FEATURES,
          overrides: OVERRIDES,
        });
        widgetRef.current = widget;
        widget.onChartReady(() => {
          if (disposed) return;
          readyRef.current = true;
          const chart = widget.activeChart();
          chart.onSymbolChanged().subscribe(null, (info: LibrarySymbolInfo) => {
            symbolRef.current = info.name;
            onSymbolChangeRef.current?.(info.name);
          });
          chart.onIntervalChanged().subscribe(null, (resolution: ResolutionString) => {
            const next = resolutionToInterval(resolution);
            if (!next) return;
            intervalRef.current = next;
            onIntervalChangeRef.current?.(next);
          });
          setStatus("ready");
        });
      })
      .catch(() => {
        if (!disposed) setStatus("error");
      });

    return () => {
      disposed = true;
      readyRef.current = false;
      widgetRef.current?.remove();
      widgetRef.current = null;
      if (container) container.innerHTML = "";
    };
    // The widget is created once per mount; symbol/interval/account changes are synced below.
  }, []);

  useEffect(() => {
    if (!readyRef.current) return;
    if (symbolRef.current === symbol) return;
    symbolRef.current = symbol;
    void widgetRef.current?.activeChart().setSymbol(symbol);
  }, [symbol]);

  useEffect(() => {
    if (!readyRef.current) return;
    if (intervalRef.current === interval) return;
    intervalRef.current = interval;
    void widgetRef.current?.activeChart().setResolution(intervalToResolution(interval));
  }, [interval]);

  return (
    <div
      className={`relative ${className ?? ""}`}
      data-chart-status={status}
      aria-label="Advanced chart"
    >
      <div ref={containerRef} className="h-full w-full" />
      <BidAskReadout symbol={symbol} instruments={instruments} quotes={quotes} />
      {status !== "ready" ? (
        <div className="pointer-events-none absolute inset-0 grid place-items-center bg-background/70 text-xs text-muted-foreground">
          {status === "loading" ? "Loading advanced chart…" : "Advanced chart unavailable"}
        </div>
      ) : null}
    </div>
  );
}

function BidAskReadout({
  symbol,
  instruments,
  quotes,
}: {
  symbol: string;
  instruments: Instrument[];
  quotes: QuoteMap;
}) {
  const quote = quotes[symbol];
  if (!quote || !(quote.bid > 0) || !(quote.ask > 0)) return null;
  const digits = instruments.find((instrument) => instrument.symbol === symbol)?.digits ?? 5;
  const spread = quote.ask - quote.bid;
  return (
    <div className="pointer-events-none absolute left-1/2 top-2 z-10 hidden -translate-x-1/2 items-center gap-2 rounded-md border border-border/70 bg-card/85 px-2.5 py-1 font-mono text-[10px] shadow-sm backdrop-blur sm:flex">
      <span className="text-muted-foreground">Bid</span>
      <span className="text-[#5aa2ff]">{fmt(symbol, quote.bid)}</span>
      <span className="text-border">|</span>
      <span className="text-muted-foreground">Ask</span>
      <span className="text-[#ff6b6b]">{fmt(symbol, quote.ask)}</span>
      <span className="text-border">|</span>
      <span className="text-muted-foreground">Spr</span>
      <span className="text-foreground">{(spread / 10 ** -digits).toFixed(1)}</span>
    </div>
  );
}
