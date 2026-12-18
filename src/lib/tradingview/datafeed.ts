import { marketInstruments, type Instrument } from "@/lib/market";
import { getMarketCandles, getMarketQuotes } from "@/lib/market.functions";
import {
  intervalMs,
  isFallbackQuote,
  isStaleFeedQuote,
  type ChartInterval,
  type MarketQuote,
} from "@/lib/market-data";
import { latestQuote, subscribeQuote } from "./quote-hub";
import type {
  Bar,
  DatafeedConfiguration,
  DatafeedErrorCallback,
  DatafeedQuoteValues,
  GetMarksCallback,
  HistoryCallback,
  IBasicDataFeed,
  IDatafeedQuotesApi,
  LibrarySymbolInfo,
  Mark,
  OnReadyCallback,
  PeriodParams,
  QuoteData,
  QuotesCallback,
  QuotesErrorCallback,
  ResolutionString,
  ResolveCallback,
  SearchSymbolsCallback,
  ServerTimeCallback,
  SubscribeBarsCallback,
  TimescaleMark,
} from "./types/charting_library";

export type TradingViewPosition = {
  id: string;
  symbol: string;
  side: string;
  lots?: number;
  open_price: number;
  opened_at: string;
};

export type TradingViewPendingOrder = {
  id: string;
  symbol: string;
  side: string;
  lots?: number;
  limit_price: number;
  created_at: string;
  status?: string;
};

export type TradingViewDatafeedOptions = {
  instruments: () => Instrument[];
  accountId: () => string | null;
  quotes?: () => Record<string, MarketQuote>;
  positions?: () => TradingViewPosition[];
  pendingOrders?: () => TradingViewPendingOrder[];
};

const EXCHANGE = "VANTOR";

const RESOLUTION_TO_INTERVAL: Record<string, ChartInterval> = {
  "1": "1min",
  "5": "5min",
  "15": "15min",
  "30": "30min",
  "60": "1h",
  "240": "4h",
  "1D": "1day",
  D: "1day",
  "1W": "1week",
  W: "1week",
  "1M": "1month",
  M: "1month",
};

const INTERVAL_TO_RESOLUTION: Record<ChartInterval, ResolutionString> = {
  "1min": "1" as ResolutionString,
  "5min": "5" as ResolutionString,
  "15min": "15" as ResolutionString,
  "30min": "30" as ResolutionString,
  "1h": "60" as ResolutionString,
  "4h": "240" as ResolutionString,
  "1day": "1D" as ResolutionString,
  "1week": "1W" as ResolutionString,
  "1month": "1M" as ResolutionString,
};

const SUPPORTED_RESOLUTIONS = [
  "1",
  "5",
  "15",
  "30",
  "60",
  "240",
  "1D",
  "1W",
  "1M",
] as ResolutionString[];

const INTRADAY_MULTIPLIERS = ["1", "5", "15", "30", "60", "240"] as ResolutionString[];

export function intervalToResolution(interval: ChartInterval): ResolutionString {
  return INTERVAL_TO_RESOLUTION[interval];
}

export function resolutionToInterval(resolution: string): ChartInterval | null {
  return RESOLUTION_TO_INTERVAL[resolution] ?? null;
}

function symbolType(instrument: Instrument): string {
  const assetClass = (instrument.assetClass ?? "").toLowerCase();
  if (assetClass.startsWith("forex")) return "forex";
  if (assetClass.startsWith("crypto")) return "crypto";
  if (assetClass.includes("index") || assetClass.includes("indices")) return "index";
  if (
    assetClass.includes("commodit") ||
    assetClass.includes("metal") ||
    assetClass.includes("energy")
  )
    return "commodity";
  if (assetClass.startsWith("stock") || assetClass.startsWith("equit")) return "stock";
  return "forex";
}

function sessionFor(instrument: Instrument): string {
  if (symbolType(instrument) === "forex") return "2200-2200";
  return "24x7";
}

function pricescale(instrument: Instrument): number {
  const digits = Math.min(10, Math.max(0, instrument.digits));
  return 10 ** digits;
}

function resolutionSeconds(resolution: string): number {
  const interval = resolutionToInterval(resolution);
  return interval ? Math.max(1, Math.round(intervalMs(interval) / 1000)) : 60;
}

function markTime(seconds: number, resolution: string): number {
  const step = resolutionSeconds(resolution);
  return Math.floor(seconds / step) * step;
}

function quoteValues(
  instrument: Instrument | undefined,
  symbol: string,
  quote: MarketQuote,
): DatafeedQuoteValues {
  const change = quote.change ?? 0;
  return {
    lp: quote.mid,
    ask: quote.ask,
    bid: quote.bid,
    spread: Math.max(0, quote.ask - quote.bid),
    short_name: symbol,
    exchange: EXCHANGE,
    description: instrument?.name ?? symbol,
    ch: change,
    chp: 0,
    ...(quote.high == null ? {} : { high_price: quote.high }),
    ...(quote.low == null ? {} : { low_price: quote.low }),
  };
}

type BarState = { lastBar: Bar | null; lastTickAt: number };

type BarListener = { unsubscribe: () => void; timer: ReturnType<typeof setInterval> };

type QuoteListener = { unsubscribe: () => void; timers: ReturnType<typeof setInterval>[] };

export class VantorDatafeed implements IBasicDataFeed, IDatafeedQuotesApi {
  private readonly options: TradingViewDatafeedOptions;
  private readonly barStates = new Map<string, BarState>();
  private readonly barListeners = new Map<string, BarListener>();
  private readonly quoteListeners = new Map<string, QuoteListener>();

  constructor(options: TradingViewDatafeedOptions) {
    this.options = options;
  }

  private instruments(): Instrument[] {
    const provided = this.options.instruments();
    return provided.length > 0 ? provided : marketInstruments();
  }

  private instrument(symbol: string): Instrument | undefined {
    const normalized = symbol.replace(/^VANTOR:/i, "");
    return this.instruments().find((item) => item.symbol === normalized);
  }

  private barState(symbol: string, resolution: string): BarState {
    const key = `${symbol}:${resolution}`;
    let state = this.barStates.get(key);
    if (!state) {
      state = { lastBar: null, lastTickAt: 0 };
      this.barStates.set(key, state);
    }
    return state;
  }

  onReady(callback: OnReadyCallback): void {
    const configuration: DatafeedConfiguration = {
      supported_resolutions: SUPPORTED_RESOLUTIONS,
      exchanges: [{ value: EXCHANGE, name: "Vantor", desc: "Vantor Markets" }],
      symbols_types: [
        { name: "All", value: "" },
        { name: "Forex", value: "forex" },
        { name: "Crypto", value: "crypto" },
        { name: "Indices", value: "index" },
        { name: "Commodities", value: "commodity" },
        { name: "Stocks", value: "stock" },
      ],
      currency_codes: ["USD", "EUR", "GBP", "JPY", "AUD", "NZD", "CAD", "CHF"],
      supports_time: true,
      supports_marks: true,
      supports_timescale_marks: true,
    };
    setTimeout(() => callback(configuration), 0);
  }

  searchSymbols(
    userInput: string,
    _exchange: string,
    symbolTypeFilter: string,
    onResult: SearchSymbolsCallback,
  ): void {
    const query = userInput.trim().toLowerCase();
    const results = this.instruments()
      .filter((instrument) => {
        if (symbolTypeFilter && symbolType(instrument) !== symbolTypeFilter) return false;
        if (!query) return true;
        return (
          instrument.symbol.toLowerCase().includes(query) ||
          instrument.name.toLowerCase().includes(query)
        );
      })
      .slice(0, 50)
      .map((instrument) => ({
        symbol: instrument.symbol,
        full_name: `${EXCHANGE}:${instrument.symbol}`,
        description: instrument.name,
        exchange: EXCHANGE,
        ticker: instrument.symbol,
        type: symbolType(instrument),
      }));
    onResult(results);
  }

  resolveSymbol(
    symbolName: string,
    onResolve: ResolveCallback,
    onError: DatafeedErrorCallback,
  ): void {
    const instrument = this.instrument(symbolName);
    if (!instrument) {
      onError(`Unknown symbol: ${symbolName}`);
      return;
    }
    const info: LibrarySymbolInfo = {
      name: instrument.symbol,
      ticker: instrument.symbol,
      description: instrument.name,
      type: symbolType(instrument),
      session: sessionFor(instrument),
      exchange: EXCHANGE,
      listed_exchange: EXCHANGE,
      timezone: "Etc/UTC",
      format: "price",
      pricescale: pricescale(instrument),
      minmov: 1,
      has_intraday: true,
      has_daily: true,
      has_weekly_and_monthly: true,
      intraday_multipliers: INTRADAY_MULTIPLIERS,
      supported_resolutions: SUPPORTED_RESOLUTIONS,
      volume_precision: 0,
      data_status: "streaming",
      ...(instrument.quoteCurrency == null
        ? {}
        : {
            currency_code: instrument.quoteCurrency,
            original_currency_code: instrument.quoteCurrency,
          }),
    };
    onResolve(info);
  }

  getBars(
    symbolInfo: LibrarySymbolInfo,
    resolution: ResolutionString,
    periodParams: PeriodParams,
    onResult: HistoryCallback,
    onError: DatafeedErrorCallback,
  ): void {
    const interval = resolutionToInterval(resolution);
    if (!interval) {
      onError(`Unsupported resolution: ${resolution}`);
      return;
    }
    const symbol = symbolInfo.name;
    const points = Math.min(5_000, Math.max(20, Math.round(periodParams.countBack) || 300));
    const before = periodParams.firstDataRequest
      ? null
      : Math.max(1, Math.floor(periodParams.to) * 1000);
    void getMarketCandles({
      data: { symbol, interval, points, accountId: this.options.accountId(), before },
    })
      .then((series) => {
        const bars: Bar[] = [];
        for (const candle of series.candles) {
          if (candle.time >= periodParams.to) continue;
          bars.push({
            time: candle.time * 1000,
            open: candle.open,
            high: candle.high,
            low: candle.low,
            close: candle.close,
            ...(candle.volume == null ? {} : { volume: candle.volume }),
          });
        }
        bars.sort((left, right) => left.time - right.time);
        const state = this.barState(symbol, resolution);
        const last = bars[bars.length - 1];
        if (last) state.lastBar = last;
        onResult(bars, bars.length === 0 ? { noData: true } : {});
      })
      .catch((error: unknown) => {
        onError(error instanceof Error ? error.message : "Market data unavailable");
      });
  }

  subscribeBars(
    symbolInfo: LibrarySymbolInfo,
    resolution: ResolutionString,
    onTick: SubscribeBarsCallback,
    listenerGuid: string,
    _onResetCacheNeededCallback: () => void,
  ): void {
    const interval = resolutionToInterval(resolution);
    if (!interval) return;
    const symbol = symbolInfo.name;
    const state = this.barState(symbol, resolution);
    const stepMs = intervalMs(interval);

    const applyQuote = (quote: MarketQuote) => {
      if (isFallbackQuote(quote) || isStaleFeedQuote(quote)) return;
      const price = quote.mid > 0 ? quote.mid : quote.bid;
      if (!Number.isFinite(price) || price <= 0) return;
      const time = Math.floor(Date.now() / stepMs) * stepMs;
      const previous = state.lastBar;
      const next: Bar =
        !previous || time > previous.time
          ? {
              time,
              open: previous?.close ?? price,
              high: price,
              low: price,
              close: price,
              volume: 0,
            }
          : {
              ...previous,
              high: Math.max(previous.high, price),
              low: Math.min(previous.low, price),
              close: price,
            };
      state.lastBar = next;
      state.lastTickAt = Date.now();
      onTick(next);
    };

    const unsubscribe = subscribeQuote(symbol, applyQuote);
    const known = latestQuote(symbol);
    if (known) applyQuote(known);

    const timer = setInterval(() => {
      if (Date.now() - state.lastTickAt < 20_000) return;
      void getMarketQuotes({
        data: { symbols: [symbol], accountId: this.options.accountId() },
      })
        .then((result) => {
          const quote = result.quotes[symbol];
          if (quote) applyQuote(quote);
        })
        .catch(() => undefined);
    }, 5_000);

    this.barListeners.set(listenerGuid, { unsubscribe, timer });
  }

  unsubscribeBars(listenerGuid: string): void {
    const listener = this.barListeners.get(listenerGuid);
    if (!listener) return;
    listener.unsubscribe();
    clearInterval(listener.timer);
    this.barListeners.delete(listenerGuid);
  }

  getServerTime(callback: ServerTimeCallback): void {
    callback(Math.floor(Date.now() / 1000));
  }

  getMarks(
    symbolInfo: LibrarySymbolInfo,
    from: number,
    to: number,
    onDataCallback: GetMarksCallback<Mark>,
    resolution: ResolutionString,
  ): void {
    const positions = this.options.positions?.() ?? [];
    const marks: Mark[] = [];
    for (const position of positions) {
      if (position.symbol !== symbolInfo.name) continue;
      const openedAt = Date.parse(position.opened_at) / 1000;
      if (!Number.isFinite(openedAt) || openedAt < from || openedAt > to) continue;
      const buy = position.side.toLowerCase() === "buy";
      const size = position.lots == null ? "" : ` ${position.lots}`;
      marks.push({
        id: position.id,
        time: markTime(openedAt, resolution),
        color: buy ? "green" : "red",
        text: `${buy ? "Buy" : "Sell"}${size} ${symbolInfo.name} @ ${position.open_price}`,
        label: buy ? "B" : "S",
        labelFontColor: "#ffffff",
        minSize: 20,
      });
    }
    onDataCallback(marks);
  }

  getTimescaleMarks(
    symbolInfo: LibrarySymbolInfo,
    from: number,
    to: number,
    onDataCallback: GetMarksCallback<TimescaleMark>,
    resolution: ResolutionString,
  ): void {
    const orders = this.options.pendingOrders?.() ?? [];
    const marks: TimescaleMark[] = [];
    for (const order of orders) {
      if (order.symbol !== symbolInfo.name) continue;
      if (order.status && order.status !== "pending") continue;
      const createdAt = Date.parse(order.created_at) / 1000;
      if (!Number.isFinite(createdAt) || createdAt < from || createdAt > to) continue;
      const buy = order.side.toLowerCase() === "buy";
      const size = order.lots == null ? "" : ` ${order.lots}`;
      marks.push({
        id: order.id,
        time: markTime(createdAt, resolution),
        color: buy ? "green" : "red",
        label: "LMT",
        tooltip: [`Limit ${order.side}${size} ${symbolInfo.name}`, `@ ${order.limit_price}`],
      });
    }
    onDataCallback(marks);
  }

  getQuotes(
    symbols: string[],
    onDataCallback: QuotesCallback,
    onErrorCallback: QuotesErrorCallback,
  ): void {
    if (symbols.length === 0) {
      onDataCallback([]);
      return;
    }
    void getMarketQuotes({ data: { symbols, accountId: this.options.accountId() } })
      .then(({ quotes }) => {
        const data: QuoteData[] = symbols.map((symbol) => {
          const quote = quotes[symbol];
          if (!quote) return { s: "error", n: symbol, v: {} };
          return {
            s: "ok",
            n: symbol,
            v: quoteValues(this.instrument(symbol), symbol, quote),
          };
        });
        onDataCallback(data);
      })
      .catch((error: unknown) => {
        onErrorCallback(error instanceof Error ? error.message : "Quotes unavailable");
      });
  }

  subscribeQuotes(
    symbols: string[],
    fastSymbols: string[],
    onRealtimeCallback: QuotesCallback,
    listenerGUID: string,
  ): void {
    const tracked = Array.from(new Set([...symbols, ...fastSymbols]));
    const unsubscribe = tracked.map((symbol) =>
      subscribeQuote(symbol, (quote) =>
        onRealtimeCallback([
          { s: "ok", n: symbol, v: quoteValues(this.instrument(symbol), symbol, quote) },
        ]),
      ),
    );

    const push = (targets: string[]) => {
      if (targets.length === 0) return;
      void getMarketQuotes({ data: { symbols: targets, accountId: this.options.accountId() } })
        .then(({ quotes }) => {
          const data: QuoteData[] = [];
          for (const symbol of targets) {
            const quote = quotes[symbol];
            if (!quote) continue;
            data.push({
              s: "ok",
              n: symbol,
              v: quoteValues(this.instrument(symbol), symbol, quote),
            });
          }
          if (data.length > 0) onRealtimeCallback(data);
        })
        .catch(() => undefined);
    };

    const timers = [
      setInterval(() => push(fastSymbols), 10_000),
      setInterval(() => push(symbols), 60_000),
    ];
    this.quoteListeners.set(listenerGUID, {
      unsubscribe: () => {
        for (const off of unsubscribe) off();
      },
      timers,
    });
  }

  unsubscribeQuotes(listenerGUID: string): void {
    const listener = this.quoteListeners.get(listenerGUID);
    if (!listener) return;
    listener.unsubscribe();
    for (const timer of listener.timers) clearInterval(timer);
    this.quoteListeners.delete(listenerGUID);
  }
}
