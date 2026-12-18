import { createFileRoute, Link } from "@tanstack/react-router";
import { useMemo } from "react";
import { useAccount } from "@/hooks/use-account";
import { useMarketCatalog } from "@/hooks/use-market-catalog";
import { useMarketQuotes } from "@/hooks/use-market-data";
import { useNow } from "@/hooks/use-session";
import { useWatchlist, DEFAULT_WATCHLIST } from "@/hooks/use-watchlist";
import { formatMoney } from "@/lib/account-options";
import { fmt } from "@/lib/market";
import {
  isFallbackQuote,
  isStaleFeedQuote,
  mergeQuotes,
  quoteFor,
  type MarketQuote,
} from "@/lib/market-data";
import { calcMargin, calcPnl, closePriceFromQuote, type Side } from "@/lib/trading";
import { Button } from "@/components/ui/button";

export const Route = createFileRoute("/_authenticated/dashboard")({
  head: () => ({
    meta: [{ title: "Dashboard - Vantor" }],
  }),
  component: DashboardPage,
});

function signedMoney(value: number, currency: string) {
  return `${value > 0 ? "+" : ""}${formatMoney(value, currency)}`;
}

function kindLabel(kind: string) {
  if (kind === "real") return "Real";
  if (kind === "demo") return "Demo";
  return kind;
}

function isToday(value: string | null) {
  if (!value) return false;
  const date = new Date(value);
  const today = new Date();
  return (
    date.getFullYear() === today.getFullYear() &&
    date.getMonth() === today.getMonth() &&
    date.getDate() === today.getDate()
  );
}

function quoteLabel(quote: MarketQuote) {
  if (quote.source === "simulated" || isFallbackQuote(quote)) return "Indicative";
  if (isStaleFeedQuote(quote)) return "Stale";
  return "Live";
}

function quoteTone(quote: MarketQuote) {
  if (quote.source === "simulated" || isFallbackQuote(quote) || isStaleFeedQuote(quote)) {
    return "text-warning";
  }
  return "text-positive";
}

function DashboardPage() {
  const now = useNow(1000);
  const { data, activeAccount, isPending, error, refetch } = useAccount();
  const { instruments } = useMarketCatalog();
  const { symbols: watchlist } = useWatchlist();

  const watchSymbols = watchlist.length > 0 ? watchlist : DEFAULT_WATCHLIST;
  const tapeSymbols = useMemo(() => {
    if (!activeAccount) return [];
    return Array.from(
      new Set([...watchSymbols, ...(data?.open ?? []).map((position) => position.symbol)]),
    ).slice(0, 100);
  }, [activeAccount, data?.open, watchSymbols]);
  const { quotes: liveQuotes, realtime } = useMarketQuotes(tapeSymbols, activeAccount?.id ?? null);
  const quotes = useMemo(() => mergeQuotes(data?.quotes, liveQuotes), [data?.quotes, liveQuotes]);
  const instrumentNames = useMemo(
    () => new Map(instruments.map((instrument) => [instrument.symbol, instrument.name])),
    [instruments],
  );

  if (isPending) {
    return (
      <main className="mx-auto max-w-[1440px] px-3 py-6 sm:px-5" role="status">
        Loading
      </main>
    );
  }
  if (error) {
    return (
      <main className="mx-auto max-w-[1440px] space-y-4 px-3 py-6 sm:px-5">
        <p role="alert">{error.message}</p>
        <Button onClick={() => refetch()}>Retry</Button>
      </main>
    );
  }
  if (!activeAccount) {
    return (
      <main className="mx-auto max-w-[1440px] space-y-5 px-3 py-6 sm:px-5">
        <h1 className="text-2xl font-bold tracking-[-0.03em] sm:text-3xl">Dashboard</h1>
        <section className="border-y border-border py-10 text-center">
          <p className="text-sm font-medium">No trading account</p>
          <Button asChild className="mt-4">
            <Link to="/accounts">Open an account</Link>
          </Button>
        </section>
      </main>
    );
  }

  const currency = data?.account.currency ?? activeAccount.currency;
  const kind = data?.account.kind ?? activeAccount.kind;
  const leverage = Number(data?.account.leverage ?? activeAccount.leverage);
  const balance = data?.balance ?? Number(activeAccount.balance);
  const positions = data?.open ?? [];
  const pending = data?.pending ?? [];
  const closed = data?.closed ?? [];
  const transactions = data?.transactions ?? [];
  const fxRate = Number(data?.fxRate ?? 1);

  const floating = positions.reduce((sum, position) => {
    const quote = quoteFor(quotes, position.symbol, now);
    if (isFallbackQuote(quote) || isStaleFeedQuote(quote)) return sum;
    const price = closePriceFromQuote(position.side as Side, quote);
    return (
      sum +
      calcPnl(
        position.symbol,
        position.side as Side,
        Number(position.lots),
        Number(position.open_price),
        price,
      ) *
        fxRate
    );
  }, 0);
  const used = positions.reduce(
    (sum, position) =>
      sum +
      calcMargin(position.symbol, Number(position.lots), Number(position.open_price), leverage) *
        fxRate,
    0,
  );
  const equity = balance + floating;
  const marginLevel = used > 0 ? (equity / used) * 100 : null;
  const realisedToday = closed.reduce(
    (sum, position) => (isToday(position.closed_at) ? sum + Number(position.pnl ?? 0) : sum),
    0,
  );
  const feedLabel =
    realtime === "live"
      ? "Live"
      : realtime === "connecting" || realtime === "reconnecting"
        ? "Connecting"
        : realtime === "stale"
          ? "Cached"
          : "REST";
  const feedTone = realtime === "live" ? "bg-positive" : "bg-warning";

  const visiblePositions = positions.slice(0, 5);
  const visibleWatchlist = watchSymbols.slice(0, 6);
  const visibleTransactions = transactions.slice(0, 5);
  const visibleClosed = closed.slice(0, 5);

  return (
    <main className="mx-auto max-w-[1440px] space-y-5 px-3 py-4 sm:px-5 sm:py-6">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-[-0.03em] sm:text-3xl">Dashboard</h1>
          <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
            <span className="font-medium text-foreground">{activeAccount.nickname}</span>
            <span className="font-mono">#{activeAccount.login}</span>
            <span className="rounded border border-border px-1.5 py-0.5 text-[10px] font-medium">
              {kindLabel(kind)}
            </span>
            <span>{activeAccount.server}</span>
            <span className="inline-flex items-center gap-1.5">
              <span className={`h-1.5 w-1.5 rounded-full ${feedTone}`} aria-hidden="true" />
              {feedLabel}
            </span>
          </div>
        </div>
        <div className="flex gap-2">
          <Button asChild variant="outline" size="sm">
            <Link to="/wallet">Add funds</Link>
          </Button>
          <Button asChild size="sm">
            <Link to="/trade">Trade</Link>
          </Button>
        </div>
      </header>

      <section className="grid border-y border-border sm:grid-cols-[1.4fr_1fr_1fr_1fr]">
        <div className="border-l-2 border-primary py-4 pl-4 sm:py-5 sm:pl-5">
          <p className="text-xs text-muted-foreground">Equity</p>
          <p className="mt-1 font-mono text-4xl font-semibold leading-none tracking-[-0.04em] sm:text-5xl">
            {formatMoney(equity, currency)}
          </p>
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1 text-[11px]">
            <span className={floating >= 0 ? "text-positive" : "text-negative"}>
              {signedMoney(floating, currency)}
            </span>
            <span className="text-muted-foreground">{positions.length} open</span>
            <span className="text-muted-foreground">{pending.length} pending</span>
            {marginLevel != null ? (
              <span className="text-muted-foreground">Margin level {marginLevel.toFixed(0)}%</span>
            ) : null}
          </div>
        </div>
        <Metric label="Balance" value={formatMoney(balance, currency)} sub="Cash" />
        <Metric
          label="Used margin"
          value={formatMoney(used, currency)}
          sub={positions.length > 0 ? "Reserved for open positions" : "No open positions"}
        />
        <Metric
          label="Realised today"
          value={signedMoney(realisedToday, currency)}
          sub={`${closed.filter((position) => isToday(position.closed_at)).length} closed`}
          tone={realisedToday > 0 ? "positive" : realisedToday < 0 ? "negative" : undefined}
        />
      </section>

      <div className="grid gap-6 xl:grid-cols-[minmax(0,1.55fr)_minmax(300px,0.65fr)]">
        <section>
          <SectionHeader
            title="Open positions"
            count={positions.length}
            to="/orders"
            action="All orders"
          />
          <div className="hidden grid-cols-[1.25fr_0.75fr_1fr_0.9fr] gap-3 border-b border-border/70 px-1 pb-2 text-[11px] text-muted-foreground sm:grid">
            <span>Instrument</span>
            <span>Position</span>
            <span>Entry / current</span>
            <span className="text-right">P/L</span>
          </div>
          {visiblePositions.length === 0 ? (
            <div className="border-b border-border py-10 text-center">
              <p className="text-sm text-muted-foreground">No open positions</p>
              <Button asChild variant="outline" size="sm" className="mt-3">
                <Link to="/trade">Open trade</Link>
              </Button>
            </div>
          ) : (
            visiblePositions.map((position) => {
              const quote = quoteFor(quotes, position.symbol, now);
              const current = closePriceFromQuote(position.side as Side, quote);
              const stale = isFallbackQuote(quote) || isStaleFeedQuote(quote);
              const pnl = stale
                ? 0
                : calcPnl(
                    position.symbol,
                    position.side as Side,
                    Number(position.lots),
                    Number(position.open_price),
                    current,
                  ) * fxRate;
              return (
                <Link
                  key={position.id}
                  to="/orders"
                  className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-3 border-b border-border/70 py-3 transition-colors hover:bg-muted/20 sm:grid-cols-[1.25fr_0.75fr_1fr_0.9fr] sm:px-1"
                >
                  <span className="min-w-0">
                    <span className="block text-sm font-semibold">{position.symbol}</span>
                    <span className="block text-[10px] text-muted-foreground sm:hidden">
                      {position.side.toUpperCase()} {Number(position.lots).toFixed(2)} lots
                    </span>
                    <span className="block font-mono text-[10px] text-muted-foreground sm:hidden">
                      {fmt(position.symbol, Number(position.open_price))} /{" "}
                      {stale ? "-" : fmt(position.symbol, current)}
                    </span>
                  </span>
                  <span className="hidden text-xs sm:block">
                    <span
                      className={
                        position.side === "buy"
                          ? "font-semibold text-positive"
                          : "font-semibold text-negative"
                      }
                    >
                      {position.side.toUpperCase()}
                    </span>{" "}
                    <span className="font-mono text-muted-foreground">
                      {Number(position.lots).toFixed(2)}
                    </span>
                  </span>
                  <span className="hidden font-mono text-xs sm:block">
                    <span className="text-muted-foreground">
                      {fmt(position.symbol, Number(position.open_price))}
                    </span>{" "}
                    <span className={stale ? "text-warning" : "text-foreground"}>
                      {stale ? "-" : fmt(position.symbol, current)}
                    </span>
                  </span>
                  <span
                    className={`text-right font-mono text-sm font-semibold ${
                      stale ? "text-warning" : pnl >= 0 ? "text-positive" : "text-negative"
                    }`}
                  >
                    {stale ? "-" : signedMoney(pnl, currency)}
                  </span>
                </Link>
              );
            })
          )}
          {positions.length > visiblePositions.length ? (
            <Link
              to="/orders"
              className="block border-b border-border py-2 text-right text-xs text-muted-foreground hover:text-foreground"
            >
              View {positions.length - visiblePositions.length} more
            </Link>
          ) : null}
        </section>

        <section className="xl:border-l xl:border-border xl:pl-6">
          <SectionHeader title="Watchlist" to="/trade" action="Terminal" />
          {visibleWatchlist.map((symbol) => {
            const quote = quoteFor(quotes, symbol, now);
            return (
              <Link
                key={symbol}
                to="/trade"
                className="flex items-center justify-between gap-3 border-b border-border/70 py-3 transition-colors hover:bg-muted/20"
              >
                <span className="min-w-0">
                  <span className="block text-sm font-semibold">{symbol}</span>
                  <span className="block truncate text-[10px] text-muted-foreground">
                    {instrumentNames.get(symbol) ?? symbol}
                  </span>
                </span>
                <span className="text-right">
                  <span className="block font-mono text-sm">{fmt(symbol, quote.mid)}</span>
                  <span className={`block text-[10px] ${quoteTone(quote)}`}>
                    {quoteLabel(quote)}
                  </span>
                </span>
              </Link>
            );
          })}
        </section>
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
        <section>
          <SectionHeader title="Recent activity" to="/wallet" action="Wallet" />
          {visibleTransactions.length === 0 ? (
            <p className="border-b border-border py-6 text-sm text-muted-foreground">
              No activity yet
            </p>
          ) : (
            visibleTransactions.map((transaction) => (
              <Link
                key={transaction.id}
                to="/wallet"
                className="flex items-center justify-between gap-3 border-b border-border/70 py-3 transition-colors hover:bg-muted/20"
              >
                <span>
                  <span className="block text-sm font-medium capitalize">{transaction.kind}</span>
                  <span className="block text-[10px] text-muted-foreground">
                    {new Date(transaction.created_at).toLocaleString()}
                  </span>
                </span>
                <span
                  className={`font-mono text-sm font-semibold ${
                    transaction.kind === "withdraw" ? "text-negative" : "text-positive"
                  }`}
                >
                  {transaction.kind === "withdraw" ? "-" : "+"}
                  {formatMoney(Math.abs(Number(transaction.amount)), currency)}
                </span>
              </Link>
            ))
          )}
        </section>

        <section>
          <SectionHeader title="Closed trades" to="/history" action="History" />
          {visibleClosed.length === 0 ? (
            <p className="border-b border-border py-6 text-sm text-muted-foreground">
              No closed trades
            </p>
          ) : (
            visibleClosed.map((position) => (
              <Link
                key={position.id}
                to="/history"
                className="flex items-center justify-between gap-3 border-b border-border/70 py-3 transition-colors hover:bg-muted/20"
              >
                <span className="min-w-0">
                  <span className="block text-sm font-semibold">{position.symbol}</span>
                  <span className="block text-[10px] text-muted-foreground">
                    {position.side.toUpperCase()} {Number(position.lots).toFixed(2)} lots /{" "}
                    {new Date(position.closed_at ?? position.opened_at).toLocaleDateString()}
                  </span>
                </span>
                <span
                  className={`font-mono text-sm font-semibold ${
                    Number(position.pnl ?? 0) >= 0 ? "text-positive" : "text-negative"
                  }`}
                >
                  {signedMoney(Number(position.pnl ?? 0), currency)}
                </span>
              </Link>
            ))
          )}
        </section>
      </div>
    </main>
  );
}

function Metric({
  label,
  value,
  sub,
  tone,
}: {
  label: string;
  value: string;
  sub: string;
  tone?: "positive" | "negative" | undefined;
}) {
  return (
    <div className="border-t border-border py-4 sm:border-l sm:border-t-0 sm:px-5 sm:py-5">
      <p className="text-xs text-muted-foreground">{label}</p>
      <p
        className={`mt-1 font-mono text-xl font-semibold ${
          tone === "positive" ? "text-positive" : tone === "negative" ? "text-negative" : ""
        }`}
      >
        {value}
      </p>
      <p className="mt-1 text-[11px] text-muted-foreground">{sub}</p>
    </div>
  );
}

function SectionHeader({
  title,
  count,
  to,
  action,
}: {
  title: string;
  count?: number;
  to: "/orders" | "/trade" | "/wallet" | "/history";
  action: string;
}) {
  return (
    <div className="flex items-end justify-between gap-3 border-b border-border pb-2">
      <div className="flex items-baseline gap-2">
        <h2 className="text-sm font-semibold">{title}</h2>
        {count != null ? (
          <span className="font-mono text-[11px] text-muted-foreground">{count}</span>
        ) : null}
      </div>
      <Link
        to={to}
        className="text-xs font-medium text-muted-foreground transition-colors hover:text-foreground"
      >
        {action}
      </Link>
    </div>
  );
}
