import { FormEvent, useCallback, useEffect, useRef, useState } from "react";

type View =
  | "summary"
  | "overview"
  | "variation"
  | "savings"
  | "liberty"
  | "pension"
  | "stocks"
  | "markets";
type Period = {
  id: number;
  month: string;
  status: "draft" | "closed";
  notes?: string | null;
  current_account_cents?: number | null;
  savings_account_cents?: number | null;
  pias_cents?: number | null;
  liberty_cents?: number | null;
  pension_cents?: number | null;
  stocks_cents?: number | null;
  total_cents?: number | null;
  closed_at?: string | null;
  savings_saved_at?: string | null;
  liberty_saved_at?: string | null;
  pension_saved_at?: string | null;
  stocks_saved_at?: string | null;
};
type Instrument = {
  id: number;
  category: "liberty" | "stocks" | "pension";
  name: string;
  isin?: string | null;
  ticker?: string | null;
  reference_symbol?: string | null;
  currency: string;
  units?: number | null;
  average_cost_cents?: number | null;
  invested_cents?: number | null;
  withdrawn_cents?: number | null;
  price_eur_minor?: number | null;
  market_value_cents?: number | null;
  quote_source?: string | null;
  quoted_at?: string | null;
  is_locked?: number | null;
};
type Preview = {
  instrumentId: number;
  units: number;
  quote?: {
    symbol: string;
    price: number;
    currency: string;
    priceEur: number;
    fxToEur: number;
    source: string;
    quotedAt: string;
  };
  error?: string;
};
type PensionEntry = {
  employer_cents: number;
  personal_cents: number;
  current_value_cents: number;
  cumulative_contributions_cents: number;
};
type PensionHistory = PensionEntry & {
  period_id: number;
  month: string;
  cumulative_employer_cents: number;
  cumulative_personal_cents: number;
  gain_cents: number;
  month_change_cents: number;
};
type HistoryPoint = {
  month: string;
  value_cents: number;
  contributions_cents?: number;
};
type StockReturnPoint = {
  month: string;
  market_value_cents: number;
  contributed_cents: number;
  withdrawn_cents: number;
  dividends_cents: number;
  result_cents: number;
  return_rate: number | null;
};
type StockOverview = Instrument & {
  buy_fees_cents: number;
  sell_fees_cents: number;
  bought_units: number;
  execution_cents: number;
  total_bought_cents: number;
  total_sold_cents: number;
  external_contributed_cents: number;
  external_withdrawn_cents: number;
  total_dividends_cents: number;
  reinvested_cents: number;
  net_invested_cents: number;
  result_cents: number;
  variation: number | null;
  dividend_return: number | null;
  equilibrium_price: number | null;
};
type StockTransaction = {
  fee_cents: number;
  trade_tax_cents: number;
  reward_date: string | null;
  reward_cents: number | null;
  reward_tax_cents: number | null;
  net_cents: number;
  saveback: number;
  reinvestment_price: number | null;
  reinvestment: number;
  dividend_id: number | null;
  id: number;
  trade_date: string;
  kind: "A" | "D" | "R" | "E";
  side: "buy" | "sell";
  cash_scope: "external" | "internal";
  units: number;
  price_minor: number;
  price_scale: number;
  total_cents: number;
  currency: string;
  broker?: string | null;
  source: string;
  instrument_id: number;
  instrument_name: string;
};

// Match sales to the oldest remaining purchases of the same instrument.
// Allocate net proceeds proportionally and value unsold units at the selected quote.
function purchaseReferences(transactions: StockTransaction[], quotes: Map<number, number | null>) {
  const lots = new Map<number, { item: StockTransaction; remaining: number; proceeds: number }[]>();
  const references = new Map<number, number | null>();
  for (const item of [...transactions].reverse()) {
    const queue = lots.get(item.instrument_id) ?? [];
    if (item.side === "buy") {
      queue.push({ item, remaining: item.units, proceeds: 0 });
      lots.set(item.instrument_id, queue);
      continue;
    }
    let sold = Math.abs(item.units);
    for (const lot of queue) {
      if (sold <= 0) break;
      const matched = Math.min(lot.remaining, sold);
      lot.proceeds += matched * (item.net_cents / item.units) / 100;
      lot.remaining -= matched;
      sold -= matched;
    }
  }
  for (const [instrument, queue] of lots) {
    const price = quotes.get(instrument);
    for (const lot of queue) {
      if (lot.remaining === lot.item.units) continue;
      references.set(lot.item.id, price == null && lot.remaining > 1e-8 ? null :
        (lot.proceeds + lot.remaining * (price ?? 0)) / lot.item.units);
    }
  }
  return references;
}
type StockSortKey =
  | "name"
  | "symbol"
  | "price"
  | "units"
  | "value"
  | "weight"
  | "net"
  | "paid"
  | "withdrawn"
  | "dividends"
  | "result"
  | "variation"
  | "status";
type SavingsEntry = {
  period_id: number;
  month: string;
  bucket: "cash" | "deposit" | "funds" | "indexed";
  contribution_cents: number;
  current_value_cents: number;
  interest_cents: number;
  cumulative_contribution_cents: number;
  month_difference_cents: number;
  cumulative_interest_cents: number;
};
type SavingsFundTransaction = {
  id: number;
  fund_name: string;
  trade_date: string;
  units: number;
  amount_cents: number;
  price_minor: number;
  price_scale: number;
  source: string;
};
type SavingsSetting = {
  bucket: SavingsEntry["bucket"];
  label: string;
};
type SavingsFund = {
  id: number;
  name: string;
  isin?: string | null;
  ticker?: string | null;
  currency: string;
};
type Dividend = {
  withholding_cents: number;
  reinvestment_id: number | null;
  id: number;
  payment_date: string;
  instrument_id: number;
  instrument_name: string;
  gross_minor: number;
  amount_scale: number;
  currency: string;
  fx_to_eur: number;
  amount_eur_cents: number;
  per_share_minor?: number | null;
  per_share_scale?: number | null;
  invested_at_payment_cents?: number | null;
  note?: string | null;
};
type MarketReference = {
  id: number;
  name: string;
  ticker?: string | null;
  reference_symbol?: string | null;
  isin?: string | null;
  currency: string;
  quoted_at?: string | null;
  price_minor?: number | null;
  price_scale?: number | null;
  price_currency?: string | null;
  price_eur_minor?: number | null;
  source?: string | null;
};

const euro = new Intl.NumberFormat("es-ES", {
  style: "currency",
  currency: "EUR",
});
const decimal = new Intl.NumberFormat("es-ES", { maximumFractionDigits: 6 });
const percent = new Intl.NumberFormat("es-ES", {
  style: "percent",
  maximumFractionDigits: 2,
});
const monthFormat = new Intl.DateTimeFormat("es-ES", {
  month: "short",
  year: "numeric",
});
const cents = (value?: number | null) => euro.format((value ?? 0) / 100);
const toCents = (value: string) =>
  Math.round((Number(value.replace(",", ".")) || 0) * 100);
const fromCents = (value?: number | null) => ((value ?? 0) / 100).toFixed(2);
const labelMonth = (month: string) =>
  monthFormat.format(new Date(`${month.slice(0, 7)}-01T12:00:00`));
const savedDateFormat = new Intl.DateTimeFormat("es-ES", {
  day: "numeric",
  month: "short",
  year: "numeric",
});
const labelSavedDate = (value?: string | null) =>
  value
    ? savedDateFormat.format(new Date(`${value.slice(0, 10)}T12:00:00`))
    : null;
const apiPrefix =
  window.location.pathname === "/cuentasyahorro" ||
  window.location.pathname.startsWith("/cuentasyahorro/")
    ? "/cuentasyahorro"
    : "";

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(`${apiPrefix}${url}`, {
    credentials: "include",
    ...init,
    headers: { "content-type": "application/json", ...(init?.headers || {}) },
  });
  const payload = (await response.json().catch(() => ({}))) as {
    error?: string;
  } & Record<string, unknown>;
  if (!response.ok)
    throw new Error(payload.error || "No se pudo completar la operación");
  return payload as T;
}

const titles: Record<View, string> = {
  summary: "Resumen actual",
  overview: "Resumen general",
  variation: "Variación",
  savings: "Ahorro",
  liberty: "Fondo personal",
  pension: "Fondo empresa",
  stocks: "Bolsa",
  markets: "Mercados",
};

type SummaryDraft = Partial<Record<"current" | "savings" | "pias" | "notes", string>>;

function summaryAmount(value?: string) {
  if (value === undefined) return undefined;
  const raw = value.trim();
  const amount = /^-?\d{1,3}(?:\.\d{3})+,\d{1,2}$/.test(raw)
    ? raw.replaceAll(".", "")
    : raw;
  if (!/^-?\d+(?:[.,]\d{1,2})?$/.test(amount) || !Number.isSafeInteger(toCents(amount)))
    throw new Error("Introduce un importe válido con hasta dos decimales.");
  return toCents(amount);
}

function App() {
  const [auth, setAuth] = useState({
    loading: true,
    protected: false,
    authenticated: false,
  });
  const [pin, setPin] = useState("");
  const [periods, setPeriods] = useState<Period[]>([]);
  const [selectedId, setSelectedId] = useState<number | null>(null);
  const [drafts, setDrafts] = useState<Record<number, SummaryDraft>>({});
  const [savingId, setSavingId] = useState<number | null>(null);
  const hasDrafts = Object.keys(drafts).length > 0;
  useEffect(() => {
    if (!hasDrafts) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = true;
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [hasDrafts]);
  const [view, setView] = useState<View>("summary");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const refreshPeriods = useCallback(async () => {
    const data = await api<{ periods: Period[] }>("/api/summary", { cache: "no-store" });
    if (!Array.isArray(data.periods)) throw new Error("No se pudo leer el resumen.");
    setPeriods(data.periods);
    setSelectedId((current) => current ?? data.periods.at(-1)?.id ?? null);
    return data.periods;
  }, []);
  const loadSummary = useCallback(async () => { await refreshPeriods(); }, [refreshPeriods]);
  useEffect(() => {
    api<{ protected: boolean; authenticated: boolean }>("/api/auth/status")
      .then((result) => {
        setAuth({ loading: false, ...result });
        if (result.authenticated) return loadSummary();
      })
      .catch((cause) => setError(cause.message));
  }, [loadSummary]);
  const login = async (event: FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api("/api/auth/login", {
        method: "POST",
        body: JSON.stringify({ password: pin }),
      });
      setAuth((value) => ({ ...value, authenticated: true }));
      await loadSummary();
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "No se pudo iniciar sesión",
      );
    } finally {
      setBusy(false);
    }
  };
  if (auth.loading) return <Splash />;
  if (!auth.authenticated)
    return (
      <Login
        pin={pin}
        setPin={setPin}
        onSubmit={login}
        busy={busy}
        error={error}
      />
    );
  const selected = periods.find((period) => period.id === selectedId) ?? null;
  const clearDraft = (id: number) => {
    setDrafts((all) => {
      const next = { ...all };
      delete next[id];
      return next;
    });
  };
  const saveSummary = async (period: Period) => {
    const draft = drafts[period.id] ?? {};
    setSavingId(period.id);
    setError("");
    try {
      const currentAccountCents = summaryAmount(draft.current);
      const savingsAccountCents = summaryAmount(draft.savings);
      const piasCents = summaryAmount(draft.pias);
      const notes = draft.notes === "" ? null : draft.notes;
      await api(`/api/periods/${period.id}/summary`, {
        method: "PATCH",
        body: JSON.stringify({ currentAccountCents, savingsAccountCents, piasCents, notes }),
      });
      const saved = (await refreshPeriods()).find((p) => p.id === period.id);
      if (!saved || saved.month !== period.month ||
          (currentAccountCents !== undefined && saved.current_account_cents !== currentAccountCents) ||
          (savingsAccountCents !== undefined && saved.savings_account_cents !== savingsAccountCents) ||
          (piasCents !== undefined && saved.pias_cents !== piasCents) ||
          (notes !== undefined && saved.notes !== notes))
        throw new Error("Los datos recibidos no coinciden con los enviados. Revisa los importes.");
      clearDraft(period.id);
    } catch (cause) {
      setError(`No se pudo confirmar el resumen de ${labelMonth(period.month)}. ${cause instanceof Error ? cause.message : "Inténtalo de nuevo."}`);
    } finally {
      setSavingId(null);
    }
  };
  const createNextMonth = async () => {
    const source = selected ?? periods.at(-1);
    if (source && drafts[source.id]) {
      setError(`Guarda o descarta los cambios del resumen de ${labelMonth(source.month)} antes de crear el siguiente mes.`);
      setView("summary");
      return;
    }
    const base = source
      ? new Date(`${source.month.slice(0, 7)}-01T12:00:00`)
      : new Date();
    if (source) base.setMonth(base.getMonth() + 1);
    base.setDate(1);
    setBusy(true);
    setError("");
    try {
      const result = await api<{ id: number }>("/api/periods", {
        method: "POST",
        body: JSON.stringify({
          month: base.toISOString().slice(0, 10),
          copyPrevious: true,
        }),
      });
      await loadSummary();
      setSelectedId(result.id);
      setView("summary");
    } catch (cause) {
      setError(
        cause instanceof Error ? cause.message : "No se pudo crear el mes",
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="app-shell">
      <aside className="sidebar">
        <div className="brand">
          <span className="brand-mark">C</span>
          <div>
            <strong>Cuentas</strong>
            <small>y Ahorro</small>
          </div>
        </div>
        <nav>
          <NavItem
            active={view === "summary"}
            onClick={() => setView("summary")}
            icon="home"
          >
            Resumen actual
          </NavItem>
          <NavItem
            active={view === "overview"}
            onClick={() => setView("overview")}
            icon="overview"
          >
            Resumen general
          </NavItem>
          <NavItem
            active={view === "variation"}
            onClick={() => setView("variation")}
            icon="variation"
          >
            Variación
          </NavItem>
          <NavItem
            active={view === "savings"}
            onClick={() => setView("savings")}
            icon="savings"
          >
            Ahorro
          </NavItem>
          <NavItem
            active={view === "liberty"}
            onClick={() => setView("liberty")}
            icon="personal"
          >
            Fondo personal
          </NavItem>
          <NavItem
            active={view === "pension"}
            onClick={() => setView("pension")}
            icon="company"
          >
            Fondo empresa
          </NavItem>
          <NavItem
            active={view === "stocks"}
            onClick={() => setView("stocks")}
            icon="stocks"
          >
            Bolsa
          </NavItem>
          <NavItem
            active={view === "markets"}
            onClick={() => setView("markets")}
            icon="markets"
          >
            Mercados
          </NavItem>
        </nav>
        <div className="sidebar-note">
          <span>Datos privados</span>
          <small>Persistencia en Cloudflare D1</small>
        </div>
      </aside>
      <main>
        <header className="topbar">
          <div>
            <p className="eyebrow">Patrimonio personal</p>
            <h1>{titles[view]}</h1>
          </div>
          <div className="period-actions">
            <select
              value={selectedId ?? ""}
              onChange={(event) => setSelectedId(Number(event.target.value))}
            >
              {periods.map((period) => (
                <option key={period.id} value={period.id}>
                  {labelMonth(period.month)}
                </option>
              ))}
            </select>
            <button
              className="button secondary"
              onClick={createNextMonth}
              disabled={busy || savingId !== null}
              title="Al crear un mes se cierra el anterior y se protege su histórico de Bolsa"
            >
              + Nuevo mes
            </button>
          </div>
        </header>
        {error && (
          <div className="alert" onClick={() => setError("")}>
            {error}
            <span>×</span>
          </div>
        )}
        {periods.filter(p => drafts[p.id] && !(view === "summary" && selectedId === p.id)).map(p => (
          <div className="inline-message" key={p.id}>
            Resumen de {labelMonth(p.month)} pendiente de guardar.{" "}
            <button className="button secondary" onClick={() => {
              setSelectedId(p.id);
              setView("summary");
            }}>Revisar resumen</button>
          </div>
        ))}
        {!selected ? (
          <EmptyState onCreate={createNextMonth} />
        ) : view === "summary" ? (
          <Summary
            period={selected}
            periods={periods}
            draft={drafts[selected.id]}
            edit={(field, value) => setDrafts(all => ({
              ...all, [selected.id]: { ...all[selected.id], [field]: value },
            }))}
            saving={savingId !== null}
            save={() => saveSummary(selected)}
            discard={() => {
              if (window.confirm(`¿Descartar los cambios del resumen de ${labelMonth(selected.month)}?`)) {
                clearDraft(selected.id);
                setError("");
              }
            }}
          />
        ) : view === "overview" ? (
          <Overview periods={periods} />
        ) : view === "variation" ? (
          <Variation periods={periods} />
        ) : view === "savings" ? (
          <Savings period={selected} onRefresh={loadSummary} />
        ) : view === "pension" ? (
          <Pension period={selected} onRefresh={loadSummary} />
        ) : view === "stocks" ? (
          <Stocks
            period={selected}
            isLatest={selected.id === periods.at(-1)?.id}
            onRefresh={loadSummary}
          />
        ) : view === "markets" ? (
          <Markets />
        ) : (
          <Liberty period={selected} onRefresh={loadSummary} />
        )}
      </main>
    </div>
  );
}

type NavIconName =
  | "home"
  | "overview"
  | "variation"
  | "savings"
  | "personal"
  | "company"
  | "stocks"
  | "markets";

function NavIcon({ name }: { name: NavIconName }) {
  const paths: Record<NavIconName, React.ReactNode> = {
    home: <><path d="M3 11.5 12 4l9 7.5" /><path d="M5.5 10v10h13V10M9 20v-6h6v6" /></>,
    overview: <><rect x="4" y="4" width="6" height="6" rx="1" /><rect x="14" y="4" width="6" height="6" rx="1" /><rect x="4" y="14" width="6" height="6" rx="1" /><rect x="14" y="14" width="6" height="6" rx="1" /></>,
    variation: <><path d="M4 18 9 12l4 3 7-9" /><path d="M15 6h5v5" /></>,
    savings: <><path d="M4 7.5h15a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h12" /><path d="M16 13h5M17.5 13h.01" /></>,
    personal: <><circle cx="12" cy="8" r="3.5" /><path d="M5 20c.8-4 3.1-6 7-6s6.2 2 7 6" /></>,
    company: <><path d="M4 20V7h10v13M14 11h6v9M8 11h2M8 15h2M8 19h2M17 15h1M17 18h1" /></>,
    stocks: <><path d="M5 5v5M5 14v5M3 10h4v4H3zM12 3v4M12 11v10M10 7h4v4h-4zM19 5v8M19 17v3M17 13h4v4h-4z" /></>,
    markets: <><circle cx="12" cy="12" r="9" /><path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9S14.5 18.4 12 21M12 3C9.5 5.6 8.2 8.6 8.2 12S9.5 18.4 12 21" /></>,
  };
  return (
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {paths[name]}
    </svg>
  );
}

function NavItem({
  active,
  onClick,
  icon,
  children,
}: {
  active: boolean;
  onClick: () => void;
  icon: NavIconName;
  children: React.ReactNode;
}) {
  return (
    <button
      className={`nav-item ${active ? "active" : ""}`}
      onClick={onClick}
      aria-label={typeof children === "string" ? children : undefined}
      title={typeof children === "string" ? children : undefined}
    >
      <span><NavIcon name={icon} /></span>
      {children}
    </button>
  );
}
function Splash() {
  return (
    <div className="center-screen">
      <div className="loader" />
      <p>Preparando tus cuentas…</p>
    </div>
  );
}
function Login({
  pin,
  setPin,
  onSubmit,
  busy,
  error,
}: {
  pin: string;
  setPin: (value: string) => void;
  onSubmit: (event: FormEvent) => void;
  busy: boolean;
  error: string;
}) {
  return (
    <div className="login-page">
      <div className="login-copy">
        <div className="brand light">
          <span className="brand-mark">C</span>
          <div>
            <strong>Cuentas</strong>
            <small>y Ahorro</small>
          </div>
        </div>
        <h1>
          Todo tu patrimonio,
          <br />
          sin perder el detalle.
        </h1>
        <p>
          Cierres mensuales, cotizaciones y evolución histórica en un único
          lugar privado.
        </p>
      </div>
      <form className="login-card" onSubmit={onSubmit}>
        <p className="eyebrow">Acceso privado</p>
        <h2>Bienvenido de nuevo</h2>
        <label>
          PIN
          <input
            autoFocus
            inputMode="numeric"
            type="password"
            value={pin}
            onChange={(event) => setPin(event.target.value)}
            placeholder="Introduce tu PIN"
          />
        </label>
        {error && <p className="field-error">{error}</p>}
        <button className="button primary" disabled={busy}>
          {busy ? "Entrando…" : "Entrar"}
        </button>
      </form>
    </div>
  );
}
function EmptyState({ onCreate }: { onCreate: () => void }) {
  return (
    <section className="empty">
      <span>＋</span>
      <h2>Crea tu primer cierre mensual</h2>
      <p>Será el punto de partida para todas las secciones.</p>
      <button className="button primary" onClick={onCreate}>
        Crear mes actual
      </button>
    </section>
  );
}

const columns = [
  ["Cuenta corriente", "current_account_cents"],
  ["Cuenta ahorro", "savings_account_cents"],
  ["Ahorro", "pias_cents"],
  ["Fondo personal", "liberty_cents"],
  ["Fondo empresa", "pension_cents"],
  ["Bolsa", "stocks_cents"],
  ["Total", "total_cents"],
] as const;
function Overview({ periods }: { periods: Period[] }) {
  return (
    <section className="panel table-panel overview-panel">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">Vista completa</p>
          <h3>Patrimonio por mes</h3>
        </div>
        <span>{periods.length} cierres guardados</span>
      </div>
      <div className="table-scroll">
        <table className="history-table">
          <thead>
            <tr>
              <th>Mes</th>
              {columns.map(([label]) => (
                <th className="number" key={label}>
                  {label}
                </th>
              ))}
              <th>Nota</th>
            </tr>
          </thead>
          <tbody>
            {[...periods].reverse().map((period) => (
              <tr key={period.id}>
                <td>
                  <strong>{labelMonth(period.month)}</strong>
                </td>
                {columns.map(([label, key]) => (
                  <td
                    data-label={label}
                    className={`number ${key === "total_cents" ? "total-cell" : ""}`}
                    key={label}
                  >
                    {cents(period[key])}
                  </td>
                ))}
                <td data-label="Nota" className="summary-note">{period.notes || "—"}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}
function Variation({ periods }: { periods: Period[] }) {
  const rows = periods
    .slice(1)
    .map((period, index) => ({ period, previous: periods[index] }))
    .reverse();
  return (
    <section className="panel table-panel overview-panel">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">Comparación mensual</p>
          <h3>Variación frente al mes anterior</h3>
        </div>
        <span>Importe y porcentaje</span>
      </div>
      <div className="table-scroll">
        <table className="variation-table">
          <thead>
            <tr>
              <th>Periodo</th>
              {columns.map(([label]) => <th className="number" key={label}>{label}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map(({ period, previous }) => (
              <tr key={period.id}>
                <td>
                  <strong>
                    {labelMonth(previous.month)} → {labelMonth(period.month)}
                  </strong>
                </td>
                {columns.map(([label, key]) => {
                  const current = Number(period[key] ?? 0);
                  const before = Number(previous[key] ?? 0);
                  const delta = current - before;
                  const ratio = current ? delta / Math.abs(current) : null;
                  const tone =
                    delta > 0 ? "positive" : delta < 0 ? "negative" : "";
                  return (
                    <td className={`number ${tone}`} data-label={label} key={label}>
                      {cents(delta)}
                      <small>{ratio === null ? "—" : percent.format(ratio)}</small>
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function Summary({
  period, periods, draft, edit, saving, save, discard,
}: {
  period: Period;
  periods: Period[];
  draft?: SummaryDraft;
  edit: (field: keyof SummaryDraft, value: string) => void;
  saving: boolean;
  save: () => void;
  discard: () => void;
}) {
  const form = {
    current: fromCents(period.current_account_cents),
    savings: fromCents(period.savings_account_cents),
    pias: fromCents(period.pias_cents),
    notes: period.notes || "",
    ...draft,
  };
  const [zoomMonths, setZoomMonths] = useState(Math.min(24, periods.length));
  const previous =
    periods[periods.findIndex((item) => item.id === period.id) - 1];
  const change =
    (period.total_cents ?? 0) -
    (previous?.total_cents ?? period.total_cents ?? 0);
  return (
    <>
      <section className="hero-card">
        <div>
          <p className="eyebrow">
            Patrimonio total · {labelMonth(period.month)}
          </p>
          <h2>{cents(period.total_cents)}</h2>
          <p className={change >= 0 ? "positive" : "negative"}>
            {change >= 0 ? "+" : ""}
            {cents(change)} frente al mes anterior
          </p>
        </div>
        <div className="status-pill" role="status">
          <i className={draft ? "draft" : period.status} />
          {saving ? "Guardando…" : draft ? "Cambios sin guardar" : period.status === "closed" ? "Mes cerrado" : period.closed_at ? "Mes en curso · Datos guardados" : "Mes en curso"}
        </div>
      </section>
      <section className="metric-grid">
        <EditableMetric
          label="Cuenta corriente"
          value={form.current}
          disabled={saving}
          onChange={(value) => edit("current", value)}
          tone="mint"
          detail={period.closed_at ? `Cierre guardado el ${labelSavedDate(period.closed_at)}` : "Cierre pendiente de guardar"}
        />
        <EditableMetric
          label="Cuenta ahorro"
          value={form.savings}
          disabled={saving}
          onChange={(value) => edit("savings", value)}
          tone="blue"
          detail={period.closed_at ? `Cierre guardado el ${labelSavedDate(period.closed_at)}` : "Cierre pendiente de guardar"}
        />
        <EditableMetric
          label="Ahorro"
          value={form.pias}
          disabled={saving}
          onChange={(value) => edit("pias", value)}
          tone="gold"
          detail={period.savings_saved_at ? `Guardado el ${labelSavedDate(period.savings_saved_at)}` : "Sin fecha de guardado"}
        />
        <Metric
          label="Fondo personal"
          value={period.liberty_cents}
          tone="violet"
          detail={period.liberty_saved_at ? `Guardado el ${labelSavedDate(period.liberty_saved_at)}` : "Sin fecha de guardado"}
        />
        <Metric
          label="Fondo empresa"
          value={period.pension_cents}
          tone="coral"
          detail={period.pension_saved_at ? `Guardado el ${labelSavedDate(period.pension_saved_at)}` : "Sin fecha de guardado"}
        />
        <Metric
          label="Bolsa"
          value={period.stocks_cents}
          tone="green"
          detail={period.stocks_saved_at ? `Guardado el ${labelSavedDate(period.stocks_saved_at)}` : "Sin fecha de guardado"}
        />
      </section>
      <section className="two-column">
        <div className="panel chart-panel">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">Evolución</p>
              <h3>Patrimonio total</h3>
            </div>
            <span>
              {zoomMonths >= periods.length
                ? `Todo el histórico · ${periods.length} meses`
                : `Últimos ${zoomMonths} meses`}
            </span>
          </div>
          <div className="chart-zoom">
            <label>
              Zoom temporal
              <input
                type="range"
                min={Math.min(6, periods.length)}
                max={Math.max(periods.length, 6)}
                value={zoomMonths}
                onChange={(event) => setZoomMonths(Number(event.target.value))}
              />
            </label>
            <button
              className="button secondary compact"
              onClick={() => setZoomMonths(periods.length)}
            >
              Ver todo
            </button>
          </div>
          <LineChart
            points={periods
              .slice(-zoomMonths)
              .map((item) => ({
                month: item.month,
                value_cents: item.total_cents ?? 0,
              }))}
          />
        </div>
        <div className="panel">
          <div className="panel-heading">
            <div>
              <p className="eyebrow">Este mes</p>
              <h3>Notas y contexto</h3>
            </div>
          </div>
          <textarea
            value={form.notes}
            disabled={saving}
            onChange={(event) => edit("notes", event.target.value)}
            placeholder="Movimiento o contexto del mes…"
          />
          <button
            className="button primary full"
            onClick={save}
            disabled={saving}
          >
            {saving ? "Guardando…" : "Guardar resumen de " + labelMonth(period.month)}
          </button>
          {draft && !saving && (
            <button className="button secondary full" onClick={discard}>
              Descartar cambios
            </button>
          )}
        </div>
      </section>
    </>
  );
}
function EditableMetric({
  disabled,
  label,
  value,
  onChange,
  tone,
  detail = "Dato manual",
}: {
  disabled: boolean;
  label: string;
  value: string;
  onChange: (value: string) => void;
  tone: string;
  detail?: string;
}) {
  return (
    <div className={`metric ${tone}`}>
      <span>{label}</span>
      <div className="money-input">
        <input
          aria-label={label}
          disabled={disabled}
          inputMode="decimal"
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
        <b>€</b>
      </div>
      <small>{detail}</small>
    </div>
  );
}
function Metric({
  label,
  value,
  tone,
  detail = "Calculado desde el detalle",
}: {
  label: string;
  value?: number | null;
  tone: string;
  detail?: string;
}) {
  return (
    <div className={`metric ${tone}`}>
      <span>{label}</span>
      <strong>{cents(value)}</strong>
      <small>{detail}</small>
    </div>
  );
}

function LineChart({
  points,
  secondKey,
}: {
  points: HistoryPoint[];
  secondKey?: "contributions_cents";
}) {
  const [hovered, setHovered] = useState<number | null>(null);
  if (points.length < 2)
    return (
      <div className="chart-empty">
        La gráfica aparecerá al guardar varios meses.
      </div>
    );
  const recent = points;
  const values = recent.flatMap((point) => [
    point.value_cents ?? 0,
    secondKey ? (point[secondKey] ?? 0) : (point.value_cents ?? 0),
  ]);
  const rawMin = Math.min(...values);
  const rawMax = Math.max(...values);
  const padding = Math.max((rawMax - rawMin) * 0.08, Math.abs(rawMax) * 0.02, 100);
  const min = rawMin - padding;
  const max = rawMax + padding;
  const coordinates = (key: "value_cents" | "contributions_cents") =>
    recent.map((point, index) => ({
      x: 10 + (index / (recent.length - 1)) * 88,
      y:
        88 -
        (((point[key] ?? 0) - min) / Math.max(max - min, 1)) * 72,
    }));
  const makePoints = (key: "value_cents" | "contributions_cents") =>
    coordinates(key)
      .map((point) => `${point.x},${point.y}`)
      .join(" ");
  const main = makePoints("value_cents");
  const mainCoordinates = coordinates("value_cents");
  const tickIndexes = [...new Set([0, Math.floor((recent.length - 1) / 2), recent.length - 1])];
  const yTicks = [max, (max + min) / 2, min].map((value, index) => ({
    value,
    y: 16 + index * 36,
  }));
  return (
    <div className="line-chart">
      <div className="chart-canvas">
      <svg viewBox="0 0 100 100" preserveAspectRatio="none">
        <defs>
          <linearGradient
            id={`fill-${secondKey || "main"}`}
            x1="0"
            x2="0"
            y1="0"
            y2="1"
          >
            <stop offset="0" stopColor="#62c7a5" stopOpacity=".28" />
            <stop offset="1" stopColor="#62c7a5" stopOpacity="0" />
          </linearGradient>
        </defs>
        {yTicks.map((tick) => (
          <line
            key={tick.y}
            x1="10"
            x2="98"
            y1={tick.y}
            y2={tick.y}
            className="chart-grid-line"
            vectorEffect="non-scaling-stroke"
          />
        ))}
        <polygon
          points={`10,92 ${main} 98,92`}
          fill={`url(#fill-${secondKey || "main"})`}
        />
        <polyline
          points={main}
          fill="none"
          stroke="#218b6d"
          strokeWidth="2.2"
          vectorEffect="non-scaling-stroke"
        />
        {secondKey && (
          <polyline
            points={makePoints(secondKey)}
            fill="none"
            stroke="#d99a43"
            strokeDasharray="4 3"
            strokeWidth="1.7"
            vectorEffect="non-scaling-stroke"
          />
        )}
      </svg>
      <div className="chart-y-axis" aria-hidden="true">
        {yTicks.map((tick) => (
          <span key={tick.y} style={{ top: `${tick.y}%` }}>
            {cents(Math.round(tick.value))}
          </span>
        ))}
      </div>
      {mainCoordinates.map((coordinate, index) => (
        <button
          type="button"
          key={`${recent[index].month}-${index}`}
          className={`chart-point ${hovered === index ? "active" : ""}`}
          style={{ left: `${coordinate.x}%`, top: `${coordinate.y}%` }}
          aria-label={`${labelMonth(recent[index].month)} · ${cents(recent[index].value_cents)}`}
          onMouseEnter={() => setHovered(index)}
          onMouseLeave={() => setHovered(null)}
          onFocus={() => setHovered(index)}
          onBlur={() => setHovered(null)}
        />
      ))}
      </div>
      {hovered !== null && (
        <div
          className="chart-tooltip"
          style={{ left: `${mainCoordinates[hovered].x}%` }}
        >
          <strong>{labelMonth(recent[hovered].month)}</strong>
          <span>{cents(recent[hovered].value_cents)}</span>
        </div>
      )}
      <div className="chart-labels chart-labels-with-axis">
        {tickIndexes.map((index) => (
          <span key={recent[index].month}>{labelMonth(recent[index].month)}</span>
        ))}
        {secondKey && (
          <span className="chart-legend">— Valor ··· Aportaciones</span>
        )}
      </div>
    </div>
  );
}

function usePortfolio(category: "liberty" | "stocks", periodId: number) {
  const [items, setItems] = useState<Instrument[]>([]);
  const [previews, setPreviews] = useState<Record<number, Preview>>({});
  const [manual, setManual] = useState<Record<number, string>>({});
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const load = useCallback(async () => {
    const data = await api<{ instruments: Instrument[] }>(
      `/api/portfolio/${category}?periodId=${periodId}`,
    );
    setItems(
      data.instruments.map((item) => ({ ...item, units: item.units ?? 0 })),
    );
    setPreviews({});
    setManual({});
  }, [category, periodId]);
  useEffect(() => {
    void load();
  }, [load]);
  const preview = async () => {
    setBusy(true);
    setMessage("");
    try {
      const data = await api<{ quotes: Preview[] }>("/api/quotes/preview", {
        method: "POST",
        body: JSON.stringify({ periodId, category }),
      });
      setPreviews(
        Object.fromEntries(
          data.quotes.map((quote) => [quote.instrumentId, quote]),
        ),
      );
      const failed = data.quotes.filter((quote) => quote.error).length;
      setMessage(
        failed
          ? `Cotizaciones consultadas. No se encontraron ${failed}; puedes introducirlas manualmente.`
          : "Cotizaciones actualizadas.",
      );
    } catch (cause) {
      setMessage(
        cause instanceof Error
          ? cause.message
          : "No se pudieron consultar las cotizaciones",
      );
    } finally {
      setBusy(false);
    }
  };
  return {
    items,
    setItems,
    previews,
    manual,
    setManual,
    busy,
    setBusy,
    message,
    setMessage,
    load,
    preview,
  };
}
function quoteFor(
  item: Instrument,
  previews: Record<number, Preview>,
  manual: Record<number, string>,
) {
  const live = previews[item.id]?.quote;
  const manualPrice = Number((manual[item.id] || "").replace(",", "."));
  if (live) return live;
  if (manualPrice > 0)
    return {
      symbol: item.reference_symbol || item.ticker || item.name,
      price: manualPrice,
      currency: "EUR",
      priceEur: manualPrice,
      fxToEur: 1,
      source: "Manual",
      quotedAt: new Date().toISOString(),
    };
  return null;
}
function QuoteStatus({
  preview,
  saved,
  manual,
}: {
  preview?: Preview;
  saved: boolean;
  manual: boolean;
}) {
  return preview?.quote ? (
    <span className="quote live">En vivo</span>
  ) : manual ? (
    <span className="quote saved">Manual</span>
  ) : preview?.error ? (
    <span className="quote error">Revisar</span>
  ) : saved ? (
    <span className="quote saved">Guardado</span>
  ) : (
    <span className="quote">Pendiente</span>
  );
}

function InstrumentEditor({
  items,
  category,
  onClose,
  onSaved,
}: {
  items: Instrument[];
  category: "liberty" | "stocks";
  onClose: () => void;
  onSaved: () => Promise<void>;
}) {
  const [drafts, setDrafts] = useState(items.map((item) => ({ ...item })));
  const [newItem, setNewItem] = useState({
    name: "",
    isin: "",
    ticker: "",
    referenceSymbol: "",
    currency: "EUR",
  });
  const [saving, setSaving] = useState(false);
  const [adding, setAdding] = useState(false);
  const [message, setMessage] = useState("");
  const update = (id: number, field: keyof Instrument, value: string) =>
    setDrafts(
      drafts.map((item) =>
        item.id === id ? { ...item, [field]: value } : item,
      ),
    );
  const add = async (event: FormEvent) => {
    event.preventDefault();
    setAdding(true);
    setMessage("");
    try {
      const inserted = await api<Instrument>("/api/instruments", {
        method: "POST",
        body: JSON.stringify({
          category,
          name: newItem.name,
          isin: newItem.isin || null,
          ticker: newItem.ticker || null,
          referenceSymbol: newItem.referenceSymbol || null,
          currency: newItem.currency,
        }),
      });
      setDrafts((current) => [...current, inserted]);
      setNewItem({
        name: "",
        isin: "",
        ticker: "",
        referenceSymbol: "",
        currency: "EUR",
      });
      await onSaved();
      setMessage(
        category === "stocks"
          ? "Activo añadido a la lista."
          : "Fondo añadido a la lista.",
      );
    } catch (cause) {
      setMessage(
        cause instanceof Error ? cause.message : "No se pudo añadir",
      );
    } finally {
      setAdding(false);
    }
  };
  const save = async () => {
    setSaving(true);
    setMessage("");
    try {
      await Promise.all(
        drafts.map((item) =>
          api(`/api/instruments/${item.id}`, {
            method: "PATCH",
            body: JSON.stringify({
              name: item.name,
              isin: item.isin || null,
              ticker: item.ticker || null,
              referenceSymbol: item.reference_symbol || null,
              currency: item.currency,
            }),
          }),
        ),
      );
      await onSaved();
      onClose();
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "No se pudo guardar");
    } finally {
      setSaving(false);
    }
  };
  return (
    <div className="modal-backdrop" onMouseDown={onClose}>
      <section
        className="modal-card instrument-modal"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <div className="modal-heading">
          <div>
            <p className="eyebrow">Edición</p>
            <h2>Valores e identificadores</h2>
          </div>
          <button className="icon-button" onClick={onClose}>
            ×
          </button>
        </div>
        <p className="modal-copy">
          Puedes añadir y corregir nombre, ISIN, ticker, símbolo de referencia
          y divisa. Los cambios se usarán en la siguiente consulta de
          cotizaciones.
        </p>
        {message && <div className="inline-message">{message}</div>}
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Nombre</th>
                <th>ISIN</th>
                <th>Ticker API</th>
                <th>Símbolo</th>
                <th>Divisa</th>
              </tr>
            </thead>
            <tbody>
              {drafts.map((item) => (
                <tr key={item.id}>
                  <td data-label="Nombre">
                    <input
                      value={item.name}
                      onChange={(event) =>
                        update(item.id, "name", event.target.value)
                      }
                    />
                  </td>
                  <td data-label="ISIN">
                    <input
                      value={item.isin || ""}
                      onChange={(event) =>
                        update(
                          item.id,
                          "isin",
                          event.target.value.toUpperCase(),
                        )
                      }
                    />
                  </td>
                  <td data-label="Ticker API">
                    <input
                      value={item.ticker || ""}
                      onChange={(event) =>
                        update(item.id, "ticker", event.target.value)
                      }
                    />
                  </td>
                  <td data-label="Símbolo">
                    <input
                      value={item.reference_symbol || ""}
                      onChange={(event) =>
                        update(item.id, "reference_symbol", event.target.value)
                      }
                    />
                  </td>
                  <td data-label="Divisa">
                    <input
                      className="currency-field"
                      value={item.currency}
                      onChange={(event) =>
                        update(
                          item.id,
                          "currency",
                          event.target.value.toUpperCase(),
                        )
                      }
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <form className="instrument-add-form" onSubmit={add}>
          <div className="instrument-add-heading">
            <p className="eyebrow">Nuevo</p>
            <h3>{category === "stocks" ? "Añadir activo" : "Añadir fondo"}</h3>
          </div>
          <label>
            Nombre
            <input
              required
              maxLength={160}
              value={newItem.name}
              onChange={(event) =>
                setNewItem({ ...newItem, name: event.target.value })
              }
            />
          </label>
          <label>
            ISIN
            <input
              maxLength={12}
              value={newItem.isin}
              onChange={(event) =>
                setNewItem({
                  ...newItem,
                  isin: event.target.value.toUpperCase(),
                })
              }
            />
          </label>
          <label>
            Ticker API
            <input
              maxLength={32}
              value={newItem.ticker}
              onChange={(event) =>
                setNewItem({ ...newItem, ticker: event.target.value })
              }
            />
          </label>
          <label>
            Símbolo
            <input
              maxLength={32}
              value={newItem.referenceSymbol}
              onChange={(event) =>
                setNewItem({
                  ...newItem,
                  referenceSymbol: event.target.value,
                })
              }
            />
          </label>
          <label>
            Divisa
            <input
              required
              className="currency-field"
              minLength={3}
              maxLength={3}
              value={newItem.currency}
              onChange={(event) =>
                setNewItem({
                  ...newItem,
                  currency: event.target.value.toUpperCase(),
                })
              }
            />
          </label>
          <button className="button primary" disabled={adding}>
            {adding ? "Añadiendo…" : "+ Añadir"}
          </button>
        </form>
        <div className="modal-actions">
          <button className="button secondary" onClick={onClose}>
            Cancelar
          </button>
          <button className="button primary" onClick={save} disabled={saving}>
            {saving ? "Guardando…" : "Guardar cambios"}
          </button>
        </div>
      </section>
    </div>
  );
}

function Liberty({
  period,
  onRefresh,
}: {
  period: Period;
  onRefresh: () => Promise<void>;
}) {
  const state = usePortfolio("liberty", period.id);
  const [editing, setEditing] = useState(false);
  const [fundValues, setFundValues] = useState<Record<number, string>>({});
  const [snapshot, setSnapshot] = useState<{
    contributed_cents: number;
    monthly_contribution_cents: number;
    gain_cents: number;
    monthly_gain_cents: number;
    return_rate: number | null;
  } | null>(null);
  useEffect(() => setFundValues({}), [period.id]);
  const unitPrice = (item: Instrument) =>
    quoteFor(item, state.previews, state.manual)?.priceEur ??
    (item.price_eur_minor ?? 0) / 10000;
  const hasValueOverride = (id: number) =>
    Object.prototype.hasOwnProperty.call(fundValues, id);
  const enteredFundValue = (item: Instrument) =>
    Number((fundValues[item.id] || "").replace(",", ".")) || 0;
  const effectiveUnits = (item: Instrument) => {
    const price = unitPrice(item);
    return hasValueOverride(item.id) && enteredFundValue(item) > 0 && price > 0
      ? enteredFundValue(item) / price
      : Number(item.units || 0);
  };
  const effectiveFundValue = (item: Instrument) => {
    if (hasValueOverride(item.id)) return enteredFundValue(item);
    const calculated = Number(item.units || 0) * unitPrice(item);
    return calculated || (item.market_value_cents ?? 0) / 100;
  };
  const total = state.items.reduce(
    (sum, item) => sum + effectiveFundValue(item),
    0,
  );
  useEffect(() => {
    api<{ snapshot: typeof snapshot }>(
      `/api/liberty/snapshot?periodId=${period.id}`,
    ).then((data) => setSnapshot(data.snapshot));
  }, [period.id]);
  const save = async () => {
    const positions = state.items.filter(
      (item) =>
        Math.abs(effectiveUnits(item)) > 0.00000001 ||
        effectiveFundValue(item) > 0,
    );
    const quoted = positions
      .map((item) => ({
        item,
        quote: quoteFor(item, state.previews, state.manual),
      }))
      .filter((row) => row.quote);
    if (quoted.length !== positions.length)
      return state.setMessage(
        "Antes de guardar debes consultar o introducir manualmente el precio unitario de todos los fondos con unidades.",
      );
    state.setBusy(true);
    state.setMessage("");
    try {
      await api(`/api/periods/${period.id}/holdings`, {
        method: "PUT",
        body: JSON.stringify({
          category: "liberty",
          items: quoted.map(({ item, quote }) => ({
            instrumentId: item.id,
            units: effectiveUnits(item),
            averageCostCents: item.average_cost_cents ?? null,
            investedCents: item.invested_cents ?? null,
            withdrawnCents: item.withdrawn_cents ?? 0,
            price: quote!.price,
            priceCurrency: quote!.currency,
            fxToEur: quote!.fxToEur,
            priceEur: quote!.priceEur,
            quoteSource: quote!.source,
            quotedAt: quote!.quotedAt,
          })),
        }),
      });
      await Promise.all([state.load(), onRefresh()]);
      state.setMessage("Fondo personal guardado para este mes.");
    } catch (cause) {
      state.setMessage(
        cause instanceof Error ? cause.message : "No se pudo guardar",
      );
    } finally {
      state.setBusy(false);
    }
  };
  const missing = Object.values(state.previews).filter((item) => item.error);
  return (
    <>
      <section className="detail-hero">
        <div>
          <p className="eyebrow">{labelMonth(period.month)}</p>
          <h2>{euro.format(total)}</h2>
          <p>Valor total del fondo personal</p>
        </div>
        <div className="action-row">
          <button className="button secondary" onClick={() => setEditing(true)}>
            ✎ Editar fondos
          </button>
          <button
            className="button secondary"
            onClick={state.preview}
            disabled={state.busy}
          >
            ↻ Consultar cotizaciones
          </button>
          <button
            className="button primary"
            onClick={save}
            disabled={state.busy}
          >
            Guardar fondo personal
          </button>
        </div>
      </section>
      {state.message && <div className="inline-message">{state.message}</div>}
      {missing.length > 0 && (
        <div className="quote-warning">
          <strong>No se encontraron {missing.length} cotizaciones.</strong>{" "}
          Revisa el ISIN o símbolo en “Editar fondos”, o introduce el precio
          manualmente.
        </div>
      )}
      <section className="metric-grid liberty-metrics">
        <div className="metric blue">
          <span>Aportado</span>
          <strong>{cents(snapshot?.contributed_cents ?? 0)}</strong>
          <small>
            Cuota del mes {cents(snapshot?.monthly_contribution_cents ?? 0)} ·
            sube un 3 % cada mayo
          </small>
        </div>
        <Metric
          label="Ganancia acumulada"
          value={snapshot?.gain_cents ?? 0}
          tone="green"
        />
        <Metric
          label="Variación del mes"
          value={snapshot?.monthly_gain_cents ?? 0}
          tone="gold"
        />
        <div className="metric violet">
          <span>Rentabilidad</span>
          <strong>
            {snapshot?.return_rate == null
              ? "—"
              : percent.format(snapshot.return_rate)}
          </strong>
          <small>Respecto a las aportaciones</small>
        </div>
      </section>
      <section className="panel table-panel">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">Posiciones</p>
            <h3>Fondos personales</h3>
          </div>
          <span>
            Escribe unidades o valor total; con el precio unitario se calcula el
            otro dato. Consulta precios antes de guardar un mes nuevo.
          </span>
        </div>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Fondo</th>
                <th>ISIN / símbolo</th>
                <th className="number">Unidades</th>
                <th className="number">Precio unitario EUR</th>
                <th className="number">Valor del fondo</th>
                <th className="number">Peso en el fondo</th>
                <th>Consulta</th>
              </tr>
            </thead>
            <tbody>
              {state.items.map((item, index) => {
                const quote = quoteFor(item, state.previews, state.manual);
                const price = unitPrice(item);
                const units = effectiveUnits(item);
                const value = effectiveFundValue(item);
                return (
                  <tr key={item.id}>
                    <td data-label="Fondo">
                      <strong>{item.name}</strong>
                      <small>{item.currency}</small>
                    </td>
                    <td data-label="ISIN / símbolo">
                      {item.isin ||
                        item.reference_symbol ||
                        item.ticker ||
                        "Pendiente de editar"}
                    </td>
                    <td data-label="Unidades" className="number">
                      <input
                        className="number-field"
                        value={Number.isFinite(units) ? units : 0}
                        onChange={(event) => {
                          setFundValues((values) => {
                            const next = { ...values };
                            delete next[item.id];
                            return next;
                          });
                          state.setItems(
                            state.items.map((entry, itemIndex) =>
                              itemIndex === index
                                ? {
                                    ...entry,
                                    units: Number(event.target.value),
                                  }
                                : entry,
                            ),
                          );
                        }}
                      />
                    </td>
                    <td data-label="Precio unitario EUR" className="number">
                      {quote ? (
                        <strong>{decimal.format(quote.priceEur)} €</strong>
                      ) : (
                        <input
                          className="number-field"
                          placeholder="Manual"
                          value={state.manual[item.id] || ""}
                          onChange={(event) =>
                            state.setManual({
                              ...state.manual,
                              [item.id]: event.target.value,
                            })
                          }
                        />
                      )}
                    </td>
                    <td data-label="Valor del fondo" className="number">
                      <input
                        className="number-field fund-value-field"
                        inputMode="decimal"
                        aria-label={`Valor total de ${item.name}`}
                        value={
                          hasValueOverride(item.id)
                            ? fundValues[item.id]
                            : value.toFixed(2)
                        }
                        onChange={(event) =>
                          setFundValues({
                            ...fundValues,
                            [item.id]: event.target.value,
                          })
                        }
                      />
                    </td>
                    <td data-label="Peso en el fondo" className="number">
                      {total ? percent.format(value / total) : "—"}
                    </td>
                    <td data-label="Consulta">
                      <QuoteStatus
                        preview={state.previews[item.id]}
                        saved={Boolean(item.quoted_at)}
                        manual={Boolean(state.manual[item.id])}
                      />
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="table-total">
          <span>Total fondo personal</span>
          <strong>{euro.format(total)}</strong>
        </div>
      </section>
      <ReturnHistory category="liberty" periodId={period.id} />
      {editing && (
        <InstrumentEditor
          items={state.items}
          category="liberty"
          onClose={() => setEditing(false)}
          onSaved={state.load}
        />
      )}
    </>
  );
}

const savingsDefaultLabels: Record<SavingsEntry["bucket"], string> = {
  cash: "Cuenta corriente / Sabadell / Renault / Mintos",
  deposit: "Depósito Facto / Trade",
  funds: "Fondos / ETF",
  indexed: "Cartera indexada",
};
const savingsBuckets = ["cash", "deposit", "funds", "indexed"] as const;
function Savings({
  period,
  onRefresh,
}: {
  period: Period;
  onRefresh: () => Promise<void>;
}) {
  const [entries, setEntries] = useState<SavingsEntry[]>([]);
  const [funds, setFunds] = useState<SavingsFundTransaction[]>([]);
  const [settings, setSettings] = useState<SavingsSetting[]>([]);
  const [savingsFunds, setSavingsFunds] = useState<SavingsFund[]>([]);
  const [editing, setEditing] = useState(false);
  const [showMovement, setShowMovement] = useState(false);
  const [newFund, setNewFund] = useState({
    name: "",
    isin: "",
    ticker: "",
    currency: "EUR",
  });
  const [movement, setMovement] = useState({
    fundId: "",
    tradeDate: new Date().toISOString().slice(0, 10),
    units: "",
    amount: "",
  });
  const [current, setCurrent] = useState<
    Record<string, { contribution: string; value: string; interest: string }>
  >({});
  const [message, setMessage] = useState("");
  const [saving, setSaving] = useState(false);
  const load = useCallback(async () => {
    const data = await api<{
      entries: SavingsEntry[];
      fundTransactions: SavingsFundTransaction[];
      settings: SavingsSetting[];
      savingsFunds: SavingsFund[];
    }>(`/api/savings?periodId=${period.id}`);
    setEntries(data.entries);
    setFunds(data.fundTransactions);
    setSettings(data.settings);
    setSavingsFunds(data.savingsFunds);
    const selected = data.entries.filter(
      (entry) => entry.period_id === period.id,
    );
    setCurrent(
      Object.fromEntries(
        savingsBuckets.map((bucket) => {
          const entry = selected.find((item) => item.bucket === bucket);
          return [
            bucket,
            {
              contribution: fromCents(entry?.contribution_cents),
              value: fromCents(entry?.current_value_cents),
              interest: fromCents(entry?.interest_cents),
            },
          ];
        }),
      ),
    );
  }, [period.id]);
  useEffect(() => {
    void load();
  }, [load]);
  const update = (
    bucket: string,
    field: "contribution" | "value" | "interest",
    value: string,
  ) =>
    setCurrent({
      ...current,
      [bucket]: {
        ...(current[bucket] || {
          contribution: "0",
          value: "0",
          interest: "0",
        }),
        [field]: value,
      },
    });
  const save = async () => {
    setSaving(true);
    setMessage("");
    try {
      await api(`/api/periods/${period.id}/savings`, {
        method: "PUT",
        body: JSON.stringify({
          entries: savingsBuckets.map((bucket) => ({
            bucket,
            contributionCents: toCents(current[bucket]?.contribution || "0"),
            currentValueCents: toCents(current[bucket]?.value || "0"),
            interestCents: toCents(current[bucket]?.interest || "0"),
          })),
        }),
      });
      await Promise.all([load(), onRefresh()]);
      setMessage("Detalle de ahorro guardado.");
    } catch (cause) {
      setMessage(cause instanceof Error ? cause.message : "No se pudo guardar");
    } finally {
      setSaving(false);
    }
  };
  const total = savingsBuckets.reduce(
    (sum, bucket) => sum + toCents(current[bucket]?.value || "0"),
    0,
  );
  const contribution = savingsBuckets.reduce(
    (sum, bucket) => sum + toCents(current[bucket]?.contribution || "0"),
    0,
  );
  const months = [...new Set(entries.map((entry) => entry.month))].reverse();
  const labels = Object.fromEntries(
    savingsBuckets.map((bucket) => [
      bucket,
      settings.find((item) => item.bucket === bucket)?.label ||
        savingsDefaultLabels[bucket],
    ]),
  ) as Record<SavingsEntry["bucket"], string>;
  const updateLabel = (bucket: SavingsEntry["bucket"], label: string) =>
    setSettings([
      ...settings.filter((item) => item.bucket !== bucket),
      { bucket, label },
    ]);
  const saveSettings = async () => {
    await Promise.all([
      api("/api/savings/settings", {
        method: "PUT",
        body: JSON.stringify({
          settings: savingsBuckets.map((bucket) => ({
            bucket,
            label: labels[bucket],
          })),
        }),
      }),
      ...savingsFunds.map((fund) =>
        api(`/api/savings/funds/${fund.id}`, {
          method: "PATCH",
          body: JSON.stringify({
            name: fund.name,
            isin: fund.isin || null,
            ticker: fund.ticker || null,
            currency: fund.currency,
          }),
        }),
      ),
    ]);
    setEditing(false);
    await load();
  };
  const addFund = async (event: FormEvent) => {
    event.preventDefault();
    await api("/api/savings/funds", {
      method: "POST",
      body: JSON.stringify(newFund),
    });
    setNewFund({ name: "", isin: "", ticker: "", currency: "EUR" });
    await load();
  };
  const addFundMovement = async (event: FormEvent) => {
    event.preventDefault();
    await api("/api/savings/fund-transactions", {
      method: "POST",
      body: JSON.stringify({
        fundId: Number(movement.fundId),
        tradeDate: movement.tradeDate,
        units: Number(movement.units.replace(",", ".")),
        amount: Number(movement.amount.replace(",", ".")),
      }),
    });
    setMovement({ ...movement, units: "", amount: "" });
    setShowMovement(false);
    await load();
  };
  return (
    <>
      <section className="detail-hero">
        <div>
          <p className="eyebrow">{labelMonth(period.month)}</p>
          <h2>{cents(total)}</h2>
          <p>Ahorro total del mes</p>
        </div>
        <div className="action-row">
          <button className="button secondary" onClick={() => setEditing(true)}>
            ✎ Configurar
          </button>
          <button
            className="button secondary"
            onClick={() => setShowMovement((value) => !value)}
          >
            + Movimiento de fondo
          </button>
          <button className="button primary" onClick={save} disabled={saving}>
            {saving ? "Guardando…" : "Guardar ahorro"}
          </button>
        </div>
      </section>
      {message && <div className="inline-message">{message}</div>}
      {showMovement && (
        <form className="panel movement-form" onSubmit={addFundMovement}>
          <div>
            <p className="eyebrow">Fondos / ETF</p>
            <h3>Nuevo movimiento</h3>
          </div>
          <label>
            Fondo
            <select
              required
              value={movement.fundId}
              onChange={(event) =>
                setMovement({ ...movement, fundId: event.target.value })
              }
            >
              <option value="">Seleccionar</option>
              {savingsFunds.map((fund) => (
                <option key={fund.id} value={fund.id}>
                  {fund.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Fecha
            <input
              required
              type="date"
              value={movement.tradeDate}
              onChange={(event) =>
                setMovement({ ...movement, tradeDate: event.target.value })
              }
            />
          </label>
          <label>
            Participaciones
            <input
              required
              inputMode="decimal"
              value={movement.units}
              onChange={(event) =>
                setMovement({ ...movement, units: event.target.value })
              }
            />
          </label>
          <label>
            Importe EUR
            <input
              required
              inputMode="decimal"
              value={movement.amount}
              onChange={(event) =>
                setMovement({ ...movement, amount: event.target.value })
              }
            />
          </label>
          <button className="button primary">Guardar movimiento</button>
        </form>
      )}
      <section className="metric-grid savings-editor">
        {savingsBuckets.map((bucket) => (
          <article className="panel savings-card" key={bucket}>
            <p className="eyebrow">{labels[bucket]}</p>
            <label>
              Aportación del mes
              <input
                value={current[bucket]?.contribution || "0.00"}
                onChange={(event) =>
                  update(bucket, "contribution", event.target.value)
                }
              />
            </label>
            <label>
              Valor actual
              <input
                value={current[bucket]?.value || "0.00"}
                onChange={(event) =>
                  update(bucket, "value", event.target.value)
                }
              />
            </label>
            {bucket === "deposit" && (
              <label>
                Interés del mes
                <input
                  value={current[bucket]?.interest || "0.00"}
                  onChange={(event) =>
                    update(bucket, "interest", event.target.value)
                  }
                />
              </label>
            )}
          </article>
        ))}
      </section>
      <section className="metric-grid">
        <Metric label="Aportación del mes" value={contribution} tone="blue" />
        <Metric label="Valor actual" value={total} tone="green" />
        <Metric
          label="Diferencia del mes"
          value={entries
            .filter((entry) => entry.period_id === period.id)
            .reduce((sum, entry) => sum + entry.month_difference_cents, 0)}
          tone="gold"
        />
      </section>
      <section className="panel table-panel savings-history">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">Como en Detalle Ahorro</p>
            <h3>Evolución completa por bloques</h3>
          </div>
          <span>{months.length} meses</span>
        </div>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Mes</th>
                {savingsBuckets.map((bucket) => (
                  <th className="number" key={`${bucket}-c`}>
                    {labels[bucket]} · Aport.
                  </th>
                ))}
                {savingsBuckets.map((bucket) => (
                  <th className="number" key={`${bucket}-v`}>
                    {labels[bucket]} · Actual
                  </th>
                ))}
                <th className="number">Total actual</th>
                <th className="number">Diferencia mes</th>
                <th className="number">Dif. aportaciones</th>
              </tr>
            </thead>
            <tbody>
              {months.map((month) => {
                const rows = entries.filter((entry) => entry.month === month);
                const value = rows.reduce(
                  (sum, entry) => sum + entry.current_value_cents,
                  0,
                );
                const diff = rows.reduce(
                  (sum, entry) => sum + entry.month_difference_cents,
                  0,
                );
                const gain = rows.reduce(
                  (sum, entry) =>
                    sum +
                    (entry.bucket === "deposit"
                      ? entry.cumulative_interest_cents
                      : entry.current_value_cents -
                        entry.cumulative_contribution_cents),
                  0,
                );
                return (
                  <tr key={month}>
                    <td data-label="Mes">
                      <strong>{labelMonth(month)}</strong>
                    </td>
                    {savingsBuckets.map((bucket) => (
                      <td
                        className="number"
                        data-label={`${labels[bucket]} · Aportación`}
                        key={`${month}-${bucket}-c`}
                      >
                        {cents(
                          rows.find((entry) => entry.bucket === bucket)
                            ?.contribution_cents,
                        )}
                      </td>
                    ))}
                    {savingsBuckets.map((bucket) => (
                      <td
                        className="number"
                        data-label={`${labels[bucket]} · Valor actual`}
                        key={`${month}-${bucket}-v`}
                      >
                        {cents(
                          rows.find((entry) => entry.bucket === bucket)
                            ?.current_value_cents,
                        )}
                      </td>
                    ))}
                    <td className="number" data-label="Total actual">
                      <strong>{cents(value)}</strong>
                    </td>
                    <td
                      className={`number ${diff >= 0 ? "positive" : "negative"}`}
                      data-label="Diferencia del mes"
                    >
                      {cents(diff)}
                    </td>
                    <td
                      className={`number ${gain >= 0 ? "positive" : "negative"}`}
                      data-label="Diferencia de aportaciones"
                    >
                      {cents(gain)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </section>
      <section className="panel table-panel">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">Fondos / ETF</p>
            <h3>Movimientos importados</h3>
          </div>
          <span>{funds.length} operaciones</span>
        </div>
        <div className="table-scroll ledger-scroll">
          <table>
            <thead>
              <tr>
                <th>Fecha</th>
                <th>Fondo</th>
                <th className="number">Participaciones</th>
                <th className="number">Importe</th>
                <th className="number">Precio participación</th>
              </tr>
            </thead>
            <tbody>
              {funds.map((item) => (
                <tr key={item.id}>
                  <td data-label="Fecha">
                    {new Intl.DateTimeFormat("es-ES").format(
                      new Date(`${item.trade_date}T12:00:00`),
                    )}
                  </td>
                  <td data-label="Fondo">
                    <strong>{item.fund_name}</strong>
                  </td>
                  <td data-label="Participaciones" className="number">{decimal.format(item.units)}</td>
                  <td data-label="Importe"
                    className={`number ${item.amount_cents < 0 ? "negative" : ""}`}
                  >
                    {cents(item.amount_cents)}
                  </td>
                  <td data-label="Precio participación" className="number">
                    {euro.format(item.price_minor / item.price_scale)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
      {editing && (
        <div className="modal-backdrop" onMouseDown={() => setEditing(false)}>
          <section
            className="modal-card savings-config-modal"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="modal-heading">
              <div>
                <p className="eyebrow">Configuración</p>
                <h2>Tarjetas y fondos de Ahorro</h2>
              </div>
              <button className="icon-button" onClick={() => setEditing(false)}>
                ×
              </button>
            </div>
            <div className="config-section">
              <h3>Nombres de tarjetas y columnas</h3>
              <div className="settings-grid">
                {savingsBuckets.map((bucket) => (
                  <label key={bucket}>
                    {bucket}
                    <input
                      value={labels[bucket]}
                      onChange={(event) => updateLabel(bucket, event.target.value)}
                    />
                  </label>
                ))}
              </div>
            </div>
            <div className="config-section">
              <h3>Fondos configurados</h3>
              <div className="table-scroll">
                <table>
                  <thead><tr><th>Nombre</th><th>ISIN</th><th>Ticker</th><th>Divisa</th></tr></thead>
                  <tbody>
                    {savingsFunds.map((fund) => (
                      <tr key={fund.id}>
                        <td data-label="Nombre"><input value={fund.name} onChange={(event) => setSavingsFunds(savingsFunds.map((item) => item.id === fund.id ? { ...item, name: event.target.value } : item))} /></td>
                        <td data-label="ISIN"><input value={fund.isin || ""} onChange={(event) => setSavingsFunds(savingsFunds.map((item) => item.id === fund.id ? { ...item, isin: event.target.value.toUpperCase() } : item))} /></td>
                        <td data-label="Ticker"><input value={fund.ticker || ""} onChange={(event) => setSavingsFunds(savingsFunds.map((item) => item.id === fund.id ? { ...item, ticker: event.target.value } : item))} /></td>
                        <td data-label="Divisa"><input className="currency-field" value={fund.currency} onChange={(event) => setSavingsFunds(savingsFunds.map((item) => item.id === fund.id ? { ...item, currency: event.target.value.toUpperCase() } : item))} /></td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
            <form className="fund-add-row" onSubmit={addFund}>
              <input required placeholder="Nuevo fondo" value={newFund.name} onChange={(event) => setNewFund({ ...newFund, name: event.target.value })} />
              <input placeholder="ISIN" value={newFund.isin} onChange={(event) => setNewFund({ ...newFund, isin: event.target.value.toUpperCase() })} />
              <input placeholder="Ticker" value={newFund.ticker} onChange={(event) => setNewFund({ ...newFund, ticker: event.target.value })} />
              <button className="button secondary">Añadir fondo</button>
            </form>
            <div className="modal-actions">
              <button className="button secondary" onClick={() => setEditing(false)}>Cancelar</button>
              <button className="button primary" onClick={saveSettings}>Guardar configuración</button>
            </div>
          </section>
        </div>
      )}
    </>
  );
}

function Pension({
  period,
  onRefresh,
}: {
  period: Period;
  onRefresh: () => Promise<void>;
}) {
  const empty: PensionEntry = {
    employer_cents: 0,
    personal_cents: 0,
    current_value_cents: 0,
    cumulative_contributions_cents: 0,
  };
  const [entry, setEntry] = useState<PensionEntry>(empty);
  const [history, setHistory] = useState<PensionHistory[]>([]);
  const [form, setForm] = useState({
    employer: "0.00",
    personal: "0.00",
    current: "0.00",
  });
  const [saving, setSaving] = useState(false);
  useEffect(() => {
    Promise.all([
      api<{ pension: PensionEntry | null }>(
        `/api/portfolio/pension?periodId=${period.id}`,
      ),
      api<{ history: PensionHistory[] }>(
        `/api/pension/details?periodId=${period.id}`,
      ),
    ]).then(([{ pension }, details]) => {
        const value = pension || empty;
        setEntry(value);
        setHistory(details.history);
        setForm({
          employer: fromCents(value.employer_cents),
          personal: fromCents(value.personal_cents),
          current: fromCents(value.current_value_cents),
        });
      });
  }, [period.id]);
  const expected =
    entry.cumulative_contributions_cents -
    entry.employer_cents -
    entry.personal_cents +
    toCents(form.employer) +
    toCents(form.personal);
  const current = toCents(form.current);
  const benefit = current - expected;
  const selectedHistory = history.at(-1);
  const employerCumulative =
    Number(selectedHistory?.cumulative_employer_cents || 0) -
    entry.employer_cents +
    toCents(form.employer);
  const personalCumulative =
    Number(selectedHistory?.cumulative_personal_cents || 0) -
    entry.personal_cents +
    toCents(form.personal);
  const save = async () => {
    setSaving(true);
    try {
      await api(`/api/periods/${period.id}/pension`, {
        method: "PUT",
        body: JSON.stringify({
          employerCents: toCents(form.employer),
          personalCents: toCents(form.personal),
          currentValueCents: current,
        }),
      });
      await onRefresh();
    } finally {
      setSaving(false);
    }
  };
  return (
    <>
      <section className="detail-hero pension-hero">
        <div>
          <p className="eyebrow">Valor actual</p>
          <h2>{cents(current)}</h2>
          <p className={benefit >= 0 ? "positive" : "negative"}>
            {benefit >= 0 ? "+" : ""}
            {cents(benefit)} sobre aportaciones
          </p>
        </div>
        <button className="button primary" onClick={save} disabled={saving}>
          {saving ? "Guardando…" : "Guardar fondo de empresa"}
        </button>
      </section>
      <section className="pension-grid">
        <div className="panel form-panel">
          <p className="eyebrow">Datos del mes</p>
          <h3>Aportaciones y valor</h3>
          <label>
            Aportación empresa
            <div className="suffix-input">
              <input
                value={form.employer}
                onChange={(e) => setForm({ ...form, employer: e.target.value })}
              />
              <span>€</span>
            </div>
          </label>
          <label>
            Aportación personal
            <div className="suffix-input">
              <input
                value={form.personal}
                onChange={(e) => setForm({ ...form, personal: e.target.value })}
              />
              <span>€</span>
            </div>
          </label>
          <label>
            Valor actual
            <div className="suffix-input">
              <input
                value={form.current}
                onChange={(e) => setForm({ ...form, current: e.target.value })}
              />
              <span>€</span>
            </div>
          </label>
        </div>
        <div className="panel pension-summary">
          <p className="eyebrow">Cálculo automático</p>
          <h3>Resultado acumulado</h3>
          <dl>
            <div>
              <dt>Aportaciones acumuladas</dt>
              <dd>{cents(expected)}</dd>
            </div>
            <div>
              <dt>Diferencia</dt>
              <dd className={benefit >= 0 ? "positive" : "negative"}>
                {cents(benefit)}
              </dd>
            </div>
            <div>
              <dt>Rentabilidad</dt>
              <dd>{expected ? percent.format(benefit / expected) : "—"}</dd>
            </div>
          </dl>
        </div>
      </section>
      <section className="metric-grid pension-metrics">
        <Metric label="Aportado por la empresa" value={employerCumulative} tone="blue" />
        <Metric label="Aportado personalmente" value={personalCumulative} tone="violet" />
        <Metric label="Aportación este mes" value={toCents(form.employer) + toCents(form.personal)} tone="gold" />
        <Metric label="Ganancia acumulada" value={benefit} tone={benefit >= 0 ? "green" : "coral"} />
      </section>
      <section className="panel table-panel pension-history-table">
        <div className="panel-heading">
          <div><p className="eyebrow">Detalle mensual</p><h3>Histórico del fondo empresa</h3></div>
          <span>{history.length} meses</span>
        </div>
        <div className="table-scroll">
          <table>
            <thead><tr><th>Mes</th><th className="number">Empresa</th><th className="number">Personal</th><th className="number">Aportado acum.</th><th className="number">Valor</th><th className="number">Ganancia</th><th className="number">Rentabilidad</th><th className="number">Variación mes</th></tr></thead>
            <tbody>{[...history].reverse().map((item) => <tr key={item.period_id}><td data-label="Mes"><strong>{labelMonth(item.month)}</strong></td><td className="number" data-label="Empresa">{cents(item.employer_cents)}</td><td className="number" data-label="Personal">{cents(item.personal_cents)}</td><td className="number" data-label="Aportado acumulado">{cents(item.cumulative_contributions_cents)}</td><td className="number" data-label="Valor"><strong>{cents(item.current_value_cents)}</strong></td><td className={`number ${item.gain_cents >= 0 ? "positive" : "negative"}`} data-label="Ganancia">{cents(item.gain_cents)}</td><td className={`number ${item.gain_cents >= 0 ? "positive" : "negative"}`} data-label="Rentabilidad">{item.cumulative_contributions_cents ? percent.format(item.gain_cents / item.cumulative_contributions_cents) : "—"}</td><td className={`number ${item.month_change_cents >= 0 ? "positive" : "negative"}`} data-label="Variación del mes">{cents(item.month_change_cents)}</td></tr>)}</tbody>
          </table>
        </div>
      </section>
      <HistoryPanel
        category="pension"
        title="Evolución del fondo empresa"
      />
    </>
  );
}
function HistoryPanel({
  category,
  title,
}: {
  category: "liberty" | "pension" | "stocks";
  title: string;
}) {
  const [points, setPoints] = useState<HistoryPoint[]>([]);
  useEffect(() => {
    api<{ points: HistoryPoint[] }>(`/api/history/${category}`).then((data) =>
      setPoints(data.points),
    );
  }, [category]);
  return (
    <section className="panel history-panel">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">Histórico</p>
          <h3>{title}</h3>
        </div>
        <span>Todo el histórico · {points.length} meses</span>
      </div>
      <LineChart
        points={points}
        secondKey={category === "pension" ? "contributions_cents" : undefined}
      />
    </section>
  );
}

function ReturnHistory({
  periodId,
  category,
  refreshKey = 0,
}: {
  periodId: number;
  category: "liberty" | "stocks";
  refreshKey?: number;
}) {
  const [points, setPoints] = useState<StockReturnPoint[]>([]);
  const [mode, setMode] = useState<"amount" | "percent">("amount");
  const [zoomMonths, setZoomMonths] = useState(24);
  const [hovered, setHovered] = useState<number | null>(null);
  const [keepZeroVisible, setKeepZeroVisible] = useState(category === "liberty");
  useEffect(() => {
    api<{ points: StockReturnPoint[] }>(
      `/api/${category}/returns-history?periodId=${periodId}`,
    ).then((data) => {
      const active = data.points.filter((point) => point.contributed_cents > 0);
      setPoints(active);
      setZoomMonths((current) =>
        Math.min(active.length || 1, Math.max(6, current)),
      );
      setHovered(null);
    });
  }, [category, periodId, refreshKey]);
  const visibleCount = Math.min(zoomMonths, points.length);
  const recent = points.slice(-visibleCount);
  const values = recent.map((point) =>
    mode === "amount" ? point.result_cents : (point.return_rate ?? 0),
  );
  const scaleValues = keepZeroVisible ? [...values, 0] : values;
  const rawMin = Math.min(...scaleValues);
  const rawMax = Math.max(...scaleValues);
  const padding = Math.max((rawMax - rawMin) * 0.12, mode === "amount" ? 100 : 0.01);
  const min = rawMin - padding;
  const max = rawMax + padding;
  const coordinates = recent.map((point, index) => {
    const value = mode === "amount" ? point.result_cents : (point.return_rate ?? 0);
    return {
      value,
      x: recent.length > 1 ? 10 + (index / (recent.length - 1)) * 88 : 54,
      y: 88 - ((value - min) / Math.max(max - min, 1e-9)) * 72,
    };
  });
  const polyline = coordinates.map((point) => `${point.x},${point.y}`).join(" ");
  const zeroY = 88 - ((0 - min) / Math.max(max - min, 1e-9)) * 72;
  const tickIndexes = recent.length
    ? [...new Set([0, Math.floor((recent.length - 1) / 2), recent.length - 1])]
    : [];
  const formatValue = (value: number) =>
    mode === "amount" ? cents(value) : percent.format(value);
  const showZeroLine = keepZeroVisible || (min <= 0 && max >= 0);
  const yTicks = [max, (max + min) / 2, min].map((value, index) => ({
    value,
    y: 16 + index * 36,
  }));
  if (
    showZeroLine &&
    !yTicks.some((tick) => Math.abs(tick.value) < Math.max(max - min, 1) * 0.015)
  ) {
    yTicks.push({ value: 0, y: zeroY });
    yTicks.sort((left, right) => left.y - right.y);
  }
  const title = category === "liberty" ? "Resultado total del fondo personal" : "Resultado total de Bolsa";
  return (
    <section className="panel history-panel return-history-panel">
      <div className="panel-heading">
        <div>
          <p className="eyebrow">Rentabilidad histórica</p>
          <h3>{title}</h3>
        </div>
        <div className="chart-mode" aria-label="Unidad de la gráfica">
          <button
            type="button"
            className={mode === "amount" ? "active" : ""}
            onClick={() => setMode("amount")}
          >
            Valor absoluto
          </button>
          <button
            type="button"
            className={mode === "percent" ? "active" : ""}
            onClick={() => setMode("percent")}
          >
            Porcentaje
          </button>
        </div>
      </div>
      <p className="return-formula">
        {category === "liberty"
          ? "Valor del fondo personal menos las aportaciones acumuladas desde mayo de 2015."
          : "Posiciones + efectivo en Bolsa + ventas retiradas + dividendos sin reinvertir − dinero nuevo aportado. Las operaciones internas cambian entre activos y efectivo, pero no son entradas ni salidas de la cartera."}
      </p>
      {category === "liberty" && (
        <label className="zero-toggle">
          <input
            type="checkbox"
            checked={keepZeroVisible}
            onChange={(event) => setKeepZeroVisible(event.target.checked)}
          />
          Mantener la cota 0 visible
        </label>
      )}
      <div className="chart-zoom">
        <label>
          Zoom temporal
          <input
            type="range"
            min={Math.min(6, Math.max(points.length, 1))}
            max={Math.max(points.length, 1)}
            value={Math.max(1, visibleCount)}
            disabled={points.length < 2}
            onChange={(event) => setZoomMonths(Number(event.target.value))}
          />
        </label>
        <button
          type="button"
          className="button secondary compact"
          disabled={!points.length}
          onClick={() => setZoomMonths(points.length)}
        >
          Ver todo
        </button>
      </div>
      {recent.length < 2 ? (
        <div className="chart-empty">
          La gráfica aparecerá cuando haya al menos dos cierres con aportaciones.
        </div>
      ) : (
        <div className="line-chart return-chart">
          <div className="chart-canvas">
            <svg viewBox="0 0 100 100" preserveAspectRatio="none">
              {yTicks.map((tick, index) => (
                <line
                  key={`${tick.y}-${index}`}
                  x1="10"
                  x2="98"
                  y1={tick.y}
                  y2={tick.y}
                  className={tick.value === 0 ? "zero-line" : "chart-grid-line"}
                  vectorEffect="non-scaling-stroke"
                />
              ))}
              <polyline
                points={polyline}
                fill="none"
                stroke="#6f61b5"
                strokeWidth="2.2"
                vectorEffect="non-scaling-stroke"
              />
            </svg>
            <div className="chart-y-axis" aria-hidden="true">
              {yTicks.map((tick, index) => (
                <span key={`${tick.y}-${index}`} style={{ top: `${tick.y}%` }}>
                  {formatValue(tick.value)}
                </span>
              ))}
            </div>
            {coordinates.map((coordinate, index) => (
              <button
                type="button"
                key={`${recent[index].month}-${mode}`}
                className={`chart-point return-point ${coordinate.value < 0 ? "negative-point" : ""} ${hovered === index ? "active" : ""}`}
                style={{ left: `${coordinate.x}%`, top: `${coordinate.y}%` }}
                aria-label={`${labelMonth(recent[index].month)} · ${formatValue(coordinate.value)}`}
                onMouseEnter={() => setHovered(index)}
                onMouseLeave={() => setHovered(null)}
                onFocus={() => setHovered(index)}
                onBlur={() => setHovered(null)}
              />
            ))}
          </div>
          {hovered !== null && (
            <div
              className="chart-tooltip"
              style={{ left: `${coordinates[hovered].x}%` }}
            >
              <strong>{labelMonth(recent[hovered].month)}</strong>
              <span>{formatValue(coordinates[hovered].value)}</span>
              <small>
                Aportado {cents(recent[hovered].contributed_cents)}
              </small>
            </div>
          )}
          <div className="chart-labels chart-labels-with-axis">
            {tickIndexes.map((index) => (
              <span key={recent[index].month}>
                {labelMonth(recent[index].month)}
              </span>
            ))}
          </div>
        </div>
      )}
    </section>
  );
}

function StockBreakdown({
  items,
  overview,
}: {
  items: Instrument[];
  overview: StockOverview[];
}) {
  const currentData = items
    .map((item) => {
      const info = overview.find((entry) => entry.id === item.id);
      return {
        name: item.name,
        value: item.market_value_cents || 0,
        result: info?.result_cents || 0,
      };
    })
    .filter((item) => item.value > 0)
    .sort((a, b) => b.value - a.value);
  const historicalData = overview
    .map((item) => ({
      name: item.name,
      result: Number(item.result_cents || 0),
      activity:
        Number(item.total_bought_cents || 0) +
        Number(item.total_sold_cents || 0) +
        Number(item.total_dividends_cents || 0),
    }))
    .filter((item) => item.activity > 0)
    .sort((a, b) => Math.abs(b.result) - Math.abs(a.result));
  const maxValue = Math.max(...currentData.map((item) => item.value), 1);
  const maxResult = Math.max(
    ...historicalData.map((item) => Math.abs(item.result)),
    1,
  );
  return (
    <section className="two-column stock-charts">
      <div className="panel">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">Distribución</p>
            <h3>Peso por activo</h3>
          </div>
        </div>
        <div className="bar-chart">
          {currentData.map((item) => (
            <div className="bar-row" key={item.name}>
              <span>{item.name}</span>
              <i>
                <b style={{ width: `${(item.value / maxValue) * 100}%` }} />
              </i>
              <strong>{cents(item.value)}</strong>
            </div>
          ))}
        </div>
      </div>
      <div className="panel">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">Resultados</p>
            <h3>Ganancia / pérdida histórica por activo</h3>
          </div>
          <span>Incluye posiciones vendidas</span>
        </div>
        <div className="bar-chart result-bars">
          {historicalData.map((item) => (
            <div className="bar-row" key={item.name}>
              <span>{item.name}</span>
              <i>
                <b
                  className={item.result >= 0 ? "positive-bar" : "negative-bar"}
                  style={{
                    width: `${(Math.abs(item.result) / maxResult) * 100}%`,
                  }}
                />
              </i>
              <strong className={item.result >= 0 ? "positive" : "negative"}>
                {cents(item.result)}
              </strong>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function DetailDialog({ title, subtitle, fields, children, onClose, busy = false }: {
  title: string;
  subtitle: string;
  fields: [string, React.ReactNode][];
  children?: React.ReactNode;
  onClose: () => void;
  busy?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog className="detail-dialog" ref={ref} aria-labelledby="detail-title"
      onCancel={event => { event.preventDefault(); if (!busy) onClose(); }}
      onClick={event => { if (!busy && event.target === event.currentTarget) onClose(); }}>
      <div>
        <header className="modal-heading">
          <div>
            <p className="eyebrow">{subtitle}</p>
            <h2 id="detail-title">{title}</h2>
          </div>
          <button type="button" className="edit-row-button" aria-label="Cerrar" disabled={busy} onClick={onClose}>×</button>
        </header>
        <dl>{fields.map(([label, value]) => (
          <div key={label}><dt>{label}</dt><dd>{value ?? "—"}</dd></div>
        ))}</dl>
        {children}
      </div>
    </dialog>
  );
}

function EntryDialog({ title, subtitle, children, onSave, onDelete, onClose, warning }: {
  title: string;
  subtitle: string;
  children: React.ReactNode;
  onSave: () => Promise<void>;
  onDelete?: () => Promise<void>;
  onClose: () => void;
  warning: string;
}) {
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState("");
  async function run(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    try { await action(); }
    catch (e) { setError(e instanceof Error ? e.message : "No se pudo completar la operación"); }
    finally { setBusy(false); }
  }
  return (
    <DetailDialog title={title} subtitle={subtitle} fields={[]} onClose={onClose} busy={busy}>
      <form className="entry-form" onSubmit={event => {
        event.preventDefault();
        if (!busy && !confirm) void run(onSave);
      }}>
        <fieldset disabled={busy || confirm}>{children}</fieldset>
        {error && <p className="field-error" role="alert">{error}</p>}
        {confirm && <p className="delete-warning" role="alert">{warning} Esta acción no se puede deshacer.</p>}
        <footer>
          {confirm && onDelete ? <>
            <button type="button" className="button secondary" disabled={busy} onClick={() => setConfirm(false)}>Cancelar</button>
            <button type="button" className="button danger" disabled={busy} onClick={() => void run(onDelete)}>Confirmar eliminación</button>
          </> : <>
            {onDelete && <button type="button" className="button remove" disabled={busy} onClick={() => setConfirm(true)}>Eliminar</button>}
            <button type="button" className="button secondary" disabled={busy} onClick={onClose}>Cancelar</button>
            <button type="submit" className="button primary" disabled={busy}>{busy ? "Guardando…" : "Guardar"}</button>
          </>}
        </footer>
      </form>
    </DetailDialog>
  );
}

const inputNumber = (value: string) => Number(value.replace(",", "."));
const inputCents = (value: string) => Math.round(inputNumber(value) * 100);

function movementName(item: StockTransaction) {
  return item.saveback ? "Saveback" : item.reinvestment ? "Reinversión de dividendo" : item.side === "buy" ? "Compra" : "Venta";
}

function movementResult(item: StockTransaction, reference?: number | null) {
  const price = item.reinvestment_price ?? item.price_minor / item.price_scale;
  const gain = item.side === "buy" && reference != null ? item.units * reference - item.net_cents / 100 : null;
  const rate = gain != null && item.net_cents > 0 ? gain * 100 / item.net_cents : null;
  return { price, gain, rate };
}

function MovementDialog({ item, linked, salePrice, currentPrice, onEdit, onClose, onDelete }: {
  item: StockTransaction;
  linked?: Dividend;
  salePrice?: number | null;
  currentPrice?: number | null;
  onEdit: () => void;
  onClose: () => void;
  onDelete: () => Promise<void>;
}) {
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const buy = item.side === "buy";
  const external = item.cash_scope === "external";
  const reference = salePrice === undefined ? currentPrice : salePrice;
  const { price, gain, rate } = movementResult(item, reference);
  const gross = item.reinvestment && !price ? linked?.amount_eur_cents ?? 0 :
    item.reinvestment ? Math.round(price * item.units * 100) : Math.abs(item.total_cents);
  const fields: [string, React.ReactNode][] = [
    [buy ? "Desembolso personal o de cartera" : "Cobro neto", cents(Math.abs(item.net_cents))],
    ["Unidades", decimal.format(item.units)],
    ["Precio de ejecución", decimal.format(price) + " " + item.currency],
    ["Importe bruto", cents(gross)],
    ["Comisión", cents(item.fee_cents)],
    ["Comisión sobre bruto", gross ? percent.format(item.fee_cents / gross) : null],
    ["Precio efectivo", decimal.format((gross + (buy ? 1 : -1) * item.fee_cents) / Math.abs(item.units) / 100) + " €"],
    ["Bróker", item.broker || "Sin indicar"],
    [buy ? "Origen del dinero" : "Destino del dinero", buy
      ? item.saveback ? "Saveback" : item.reinvestment ? "Dividendo" : external ? "Dinero nuevo" : "Saldo de la cartera"
      : external ? "Retirado" : "Permanece en cartera"],
    ["Movimiento", "#" + item.id],
  ];
  if (item.trade_tax_cents) fields.push(["Impuesto de la operación", cents(item.trade_tax_cents)]);
  if (item.saveback && item.reward_date) fields.push(
    ["Abono de Saveback", labelSavedDate(item.reward_date)],
    ["Recompensa bruta", cents(item.reward_cents)],
    ["Retención de la recompensa", cents(item.reward_tax_cents)],
  );
  if (item.reinvestment) fields.push(["Dividendo vinculado", linked
    ? cents(linked.amount_eur_cents) + " · " + labelSavedDate(linked.payment_date) : "Sin vincular"]);
  if (buy) fields.push(
    [salePrice !== undefined ? "Referencia neta FIFO" : "Precio de referencia", reference == null ? null : euro.format(reference)],
    ["Resultado estimado", gain == null ? null : euro.format(gain) + (rate == null ? "" : " · " + percent.format(rate))],
  );
  return (
    <DetailDialog title={item.instrument_name} subtitle={movementName(item) + " · " + labelSavedDate(item.trade_date)}
      fields={fields} onClose={onClose} busy={busy}>
      {salePrice !== undefined && <p className="modal-copy">Las ventas se asignan a las compras más antiguas del activo. La referencia incluye las comisiones de venta y valora las unidades restantes a la cotización seleccionada.</p>}
      {confirming && <p className="delete-warning" role="alert">
        ¿Eliminar este movimiento? Se recalcularán la cartera y los cierres desde el mes del movimiento.
        {linked && " El dividendo se conservará en efectivo."} Esta acción no se puede deshacer.
      </p>}
      {error && <p className="field-error" role="alert">{error}</p>}
      <footer className="modal-actions">
        {confirming ? <>
          <button className="button secondary" disabled={busy} onClick={() => setConfirming(false)}>Cancelar</button>
          <button className="button danger" disabled={busy} onClick={async () => {
            setBusy(true);
            try { await onDelete(); }
            catch (e) { setError(e instanceof Error ? e.message : "No se pudo eliminar"); setBusy(false); }
          }}>{busy ? "Eliminando…" : "Confirmar eliminación"}</button>
        </> : <>
          <button className="button remove" onClick={() => setConfirming(true)}>Eliminar</button>
          <button className="button primary" onClick={onEdit}>Editar movimiento</button>
        </>}
      </footer>
    </DetailDialog>
  );
}

const stockLabels: Record<StockSortKey, string> = {
  name: "Activo", symbol: "Símbolo", price: "Precio", units: "Unidades", value: "Valor",
  weight: "Peso", net: "Invertido neto", paid: "Compras", withdrawn: "Ventas",
  dividends: "Dividendos", result: "Resultado", variation: "Variación", status: "Estado",
};

function Stocks({
  period,
  isLatest,
  onRefresh,
}: {
  period: Period;
  isLatest: boolean;
  onRefresh: () => Promise<void>;
}) {
  const state = usePortfolio("stocks", period.id);
  const [overview, setOverview] = useState<StockOverview[]>([]);
  const [cashBalanceCents, setCashBalanceCents] = useState(0);
  const [transactions, setTransactions] = useState<StockTransaction[]>([]);
  const [dividends, setDividends] = useState<Dividend[]>([]);
  const [showForm, setShowForm] = useState(false);
  const [showDividend, setShowDividend] = useState(false);
  const [editingMovementId, setEditingMovementId] = useState<number | null>(null);
  const [editingDividendId, setEditingDividendId] = useState<number | null>(null);
  const [returnRefresh, setReturnRefresh] = useState(0);
  const [editing, setEditing] = useState(false);
  const [stockSort, setStockSort] = useState<{
    key: StockSortKey;
    direction: "asc" | "desc";
  }>({ key: "value", direction: "desc" });
  const [movement, setMovement] = useState({
    tax: "0", fee: "0", saveback: false, execution: "",
    tradeDate: new Date().toISOString().slice(0, 10),
    instrumentId: "",
    side: "buy" as "buy" | "sell",
    reinvestment: false,
    dividendId: "",
    cashScope: "external" as "external" | "internal",
    units: "",
    price: "",
    broker: "",
  });
  const [dividend, setDividend] = useState({
    withholding: "0",
    paymentDate: new Date().toISOString().slice(0, 10),
    instrumentId: "",
    perShare: "",
    amount: "",
    currency: "EUR",
    fxToEur: "",
  });
  const loadDetail = useCallback(async () => {
    const [summary, ledger, income] = await Promise.all([
      api<{ items: StockOverview[]; cashBalanceCents: number }>(
        `/api/stocks/overview?periodId=${period.id}`,
      ),
      api<{ transactions: StockTransaction[] }>(
        `/api/stocks/transactions?periodId=${period.id}`,
      ),
      api<{ dividends: Dividend[] }>(
        `/api/stocks/dividends?periodId=${period.id}`,
      ),
    ]);
    setOverview(summary.items);
    setCashBalanceCents(summary.cashBalanceCents);
    setTransactions(ledger.transactions);
    setDividends(income.dividends);
  }, [period.id]);
  useEffect(() => {
    void loadDetail();
  }, [loadDetail]);
  const locked =
    period.status === "closed" || state.items.some((item) => item.is_locked);
  const priceForStock = (item: Instrument) => {
    const saved = (item.price_eur_minor ?? 0) / 10000;
    const current = quoteFor(item, state.previews, state.manual)?.priceEur;
    if (locked && !isLatest) return saved;
    return current ?? saved;
  };
  const incomplete = state.items.some(item => Math.abs(item.units ?? 0) > 1e-8 && !(priceForStock(item) > 0));
  const positionsTotal = state.items.reduce(
    (sum, item) =>
      sum + Math.round(Number(item.units || 0) * priceForStock(item) * 100) / 100,
    0,
  );
  const total = positionsTotal + cashBalanceCents / 100;
  const save = async () => {
    if (locked)
      return state.setMessage(
        "Este cierre de Bolsa ya está guardado y permanece bloqueado.",
      );
    const positions = state.items.filter(
      (item) => Math.abs(Number(item.units || 0)) > 0.00000001,
    );
    const quoted = positions
      .map((item) => ({
        item,
        quote: quoteFor(item, state.previews, state.manual),
      }))
      .filter((row) => row.quote);
    if (quoted.length !== positions.length)
      return state.setMessage(
        "Consulta o introduce manualmente el precio unitario de todas las posiciones antes de guardar.",
      );
    state.setBusy(true);
    try {
      await api(`/api/periods/${period.id}/holdings`, {
        method: "PUT",
        body: JSON.stringify({
          category: "stocks",
          items: quoted.map(({ item, quote }) => ({
            instrumentId: item.id,
            units: Number(item.units || 0),
            averageCostCents: item.average_cost_cents ?? null,
            investedCents: item.invested_cents ?? null,
            withdrawnCents: item.withdrawn_cents ?? 0,
            price: quote!.price,
            priceCurrency: quote!.currency,
            fxToEur: quote!.fxToEur,
            priceEur: quote!.priceEur,
            quoteSource: quote!.source,
            quotedAt: quote!.quotedAt,
          })),
        }),
      });
      await Promise.all([state.load(), loadDetail(), onRefresh()]);
      setReturnRefresh((value) => value + 1);
      state.setMessage("Cierre de Bolsa guardado y bloqueado.");
    } catch (cause) {
      state.setMessage(
        cause instanceof Error ? cause.message : "No se pudo guardar",
      );
    } finally {
      state.setBusy(false);
    }
  };
  const linkedPayment = dividends.find(d => d.id === Number(movement.dividendId));
  const gross = movement.reinvestment && !movement.execution && linkedPayment ? linkedPayment.amount_eur_cents :
    Math.round(inputNumber(movement.units) * inputNumber(movement.reinvestment ? movement.execution : movement.price) * 100);
  const fee = inputCents(movement.fee);
  const tradeTax = inputCents(movement.tax);
  const net = (movement.saveback || movement.reinvestment ? 0 : gross) + (movement.side === "buy" ? 1 : -1) * (fee + tradeTax);
  const addMovement = async () => {
    if (!(inputNumber(movement.units) > 0) || !(inputNumber(movement.price) >= 0) || !(inputNumber(movement.execution) >= 0))
      throw new Error("Introduce unidades positivas y un precio válido.");
    if (net < 0) throw new Error("La comisión supera el importe de la venta.");
    await api(
      editingMovementId
        ? `/api/stocks/transactions/${editingMovementId}`
        : "/api/stocks/transactions",
      {
      method: editingMovementId ? "PUT" : "POST",
      body: JSON.stringify({
        tradeDate: movement.tradeDate,
        instrumentId: Number(movement.instrumentId),
        feeCents: fee,
        tradeTaxCents: tradeTax,
        saveback: movement.saveback,
        reinvestmentPrice: movement.reinvestment && movement.execution ? inputNumber(movement.execution) : null,
        side: movement.side,
        cashScope: movement.cashScope,
        reinvestment: movement.reinvestment,
        dividendId: Number(movement.dividendId) || null,
        units: Number(movement.units.replace(",", ".")),
        price: Number(movement.price.replace(",", ".")),
        broker: movement.broker || null,
        currency: "EUR",
      }),
    });
    setMovement({ ...movement, units: "", price: "" });
    setEditingMovementId(null);
    setShowForm(false);
    await Promise.all([state.load(), loadDetail(), onRefresh()]);
    setReturnRefresh((value) => value + 1);
  };
  const openNewMovement = () => {
    setEditingMovementId(null);
    setMovement({
      tradeDate: new Date().toISOString().slice(0, 10),
      instrumentId: "",
      tax: "0", fee: "0", saveback: false, execution: "",
      side: "buy",
      reinvestment: false,
      dividendId: "",
      cashScope: "external",
      units: "",
      price: "",
      broker: "",
    });
    setShowDividend(false);
    setShowForm(true);
  };
  const editMovement = (item: StockTransaction) => {
    setEditingMovementId(item.id);
    setMovement({
      tradeDate: item.trade_date,
      instrumentId: String(item.instrument_id),
      tax: String(item.trade_tax_cents / 100),
      fee: String(item.fee_cents / 100),
      saveback: Boolean(item.saveback),
      execution: String(item.reinvestment_price ?? ""),
      side: item.side,
      reinvestment: Boolean(item.reinvestment),
      dividendId: String(item.dividend_id ?? ""),
      cashScope: item.cash_scope,
      units: String(Math.abs(item.units)),
      price: String(item.price_minor / item.price_scale),
      broker: item.broker || "",
    });
    setShowDividend(false);
    setShowForm(true);
  };
  const openDividend = () => {
    setShowForm(false);
    setEditingMovementId(null);
    setEditingDividendId(null);
    setDividend({
      withholding: "0",
      paymentDate: new Date().toISOString().slice(0, 10),
      instrumentId: "",
      perShare: "",
      amount: "",
      currency: "EUR",
      fxToEur: "",
    });
    setShowDividend(true);
  };
  const editDividend = (item: Dividend) => {
    setShowForm(false);
    setEditingMovementId(null);
    setEditingDividendId(item.id);
    setDividend({
      withholding: String(item.withholding_cents / 100),
      paymentDate: item.payment_date,
      instrumentId: String(item.instrument_id),
      perShare:
        item.per_share_minor != null && item.per_share_scale
          ? String(item.per_share_minor / item.per_share_scale)
          : "",
      amount: String(item.gross_minor / item.amount_scale),
      currency: item.currency,
      fxToEur: item.currency === "EUR" ? "" : String(item.fx_to_eur),
    });
    setShowDividend(true);
  };
  const saveDividend = async () => {
    await api(
      editingDividendId
        ? `/api/stocks/dividends/${editingDividendId}`
        : "/api/stocks/dividends",
      {
      method: editingDividendId ? "PUT" : "POST",
      body: JSON.stringify({
        withholdingCents: inputCents(dividend.withholding),
        note: dividends.find(d => d.id === editingDividendId)?.note,
        paymentDate: dividend.paymentDate,
        instrumentId: Number(dividend.instrumentId),
        perShare: dividend.perShare
          ? Number(dividend.perShare.replace(",", "."))
          : undefined,
        amount: dividend.amount
          ? Number(dividend.amount.replace(",", "."))
          : undefined,
        currency: dividend.currency,
        fxToEur: dividend.fxToEur
          ? Number(dividend.fxToEur.replace(",", "."))
          : undefined,
      }),
    });
    setDividend({ ...dividend, perShare: "", amount: "" });
    setEditingDividendId(null);
    setShowDividend(false);
    await Promise.all([loadDetail(), onRefresh()]);
    setReturnRefresh((value) => value + 1);
  };
  const deleteDividend = async (id: number) => {
    await api(`/api/stocks/dividends/${id}`, { method: "DELETE" });
    setShowDividend(false);
    setReturnRefresh(value => value + 1);
    await Promise.all([loadDetail(), onRefresh()]);
  };
  const deleteMovement = async (id: number) => {
    await api(`/api/stocks/transactions/${id}`, { method: "DELETE" });
    setTransactionId(null);
    setShowForm(false);
    setReturnRefresh(value => value + 1);
    try { await Promise.all([state.load(), loadDetail(), onRefresh()]); }
    catch { state.setMessage("Movimiento eliminado. Recarga la página para actualizar los datos."); }
  };
  const byId = new Map(overview.map((item) => [item.id, item]));
  const contributedTotal = overview.reduce(
    (sum, item) => sum + Number(item.external_contributed_cents || 0),
    0,
  );
  const withdrawnTotal = overview.reduce(
    (sum, item) => sum + Number(item.external_withdrawn_cents || 0),
    0,
  );
  const dividendTotal = overview.reduce(
    (sum, item) => sum + Number(item.total_dividends_cents || 0),
    0,
  );
  const periodDividends = dividends.filter(d => d.payment_date.slice(0, 7) <= period.month.slice(0, 7));
  const linkedDividends = new Set(transactions.map(t => t.dividend_id).filter(Boolean));
  const unlinkedCount = transactions.filter(t => t.reinvestment && !t.dividend_id).length;
  const feesTotal = overview.reduce((sum, item) => sum + item.buy_fees_cents + item.sell_fees_cents, 0);
  const reinvestedTotal = overview.reduce((sum, item) => sum + item.reinvested_cents, 0);
  const resultTotal =
    Math.round(total * 100) - contributedTotal + withdrawnTotal + dividendTotal - reinvestedTotal;
  const totalReturn = !incomplete && contributedTotal
    ? resultTotal / Math.abs(contributedTotal)
    : null;
  const dividendReturn = contributedTotal
    ? dividendTotal / Math.abs(contributedTotal)
    : null;
  const missing = Object.values(state.previews).filter((item) => item.error);
  const currentStockPrices = new Map(
    state.items.map((item) => {
      const price =
        state.previews[item.id]?.quote?.priceEur ?? priceForStock(item);
      return [item.id, price > 0 ? price : null] as const;
    }),
  );
  const closingSalePrices = purchaseReferences(transactions, currentStockPrices);
  const stockRows = state.items
    .map((item) => {
      const info = byId.get(item.id);
      const livePrice = state.previews[item.id]?.quote?.priceEur;
      const price = priceForStock(item);
      const usesCurrentPrice = locked && isLatest && livePrice != null;
      const value = Number(item.units || 0) * price;
      const result =
        value * 100 -
        Number(info?.total_bought_cents || 0) +
        Number(info?.total_sold_cents || 0) +
        Number(info?.total_dividends_cents || 0) - Number(info?.reinvested_cents || 0);
      const net = Number(info?.net_invested_cents || 0);
      const status = state.previews[item.id]?.quote
        ? "En vivo"
        : state.previews[item.id]?.error
          ? "Revisar"
          : state.manual[item.id]
            ? "Manual"
            : item.quoted_at
              ? "Guardado"
              : "Pendiente";
      const sortValues: Record<StockSortKey, string | number> = {
        name: item.name,
        symbol: item.reference_symbol || item.ticker || "",
        price,
        units: Number(item.units || 0),
        value,
        weight: total ? value / total : 0,
        net,
        paid: Number(info?.total_bought_cents || 0),
        withdrawn: Number(info?.total_sold_cents || 0),
        dividends: Number(info?.total_dividends_cents || 0),
        result,
        variation: Number(info?.total_bought_cents || 0)
          ? result / Math.abs(Number(info?.total_bought_cents || 0))
          : 0,
        status,
      };
      return {
        item,
        info,
        livePrice,
        price,
        usesCurrentPrice,
        value,
        result,
        net,
        sortValues,
      };
    })
    .sort((left, right) => {
      const a = left.sortValues[stockSort.key];
      const b = right.sortValues[stockSort.key];
      const compared =
        typeof a === "string" && typeof b === "string"
          ? a.localeCompare(b, "es", { sensitivity: "base" })
          : Number(a) - Number(b);
      return stockSort.direction === "asc" ? compared : -compared;
    });
  const [positionId, setPositionId] = useState<number | null>(null);
  const [transactionId, setTransactionId] = useState<number | null>(null);
  const position = stockRows.find(row => row.item.id === positionId);
  const transaction = transactions.find(row => row.id === transactionId);
  useEffect(() => {
    setPositionId(null);
    setTransactionId(null);
  }, [period.id]);
  const changeStockSort = (key: StockSortKey) =>
    setStockSort((current) => ({
      key,
      direction:
        current.key === key && current.direction === "asc" ? "desc" : "asc",
    }));
  const sortableHeader = (
    label: string,
    key: StockSortKey,
    numeric = false,
  ) => (
    <th className={numeric ? "number" : undefined}>
      <button
        type="button"
        className={`sort-button ${stockSort.key === key ? "active" : ""}`}
        onClick={() => changeStockSort(key)}
      >
        {label}
        <span aria-hidden="true">
          {stockSort.key === key
            ? stockSort.direction === "asc"
              ? "↑"
              : "↓"
            : "↕"}
        </span>
      </button>
    </th>
  );
  return (
    <>
      <section className="detail-hero">
        <div>
          <p className="eyebrow">{labelMonth(period.month)}</p>
          <h2>{incomplete ? "Valoración incompleta" : euro.format(total)}</h2>
          <p>
            {locked
              ? isLatest
                ? "Cierre guardado: consulta el valor actual sin sobrescribirlo"
                : "Cierre histórico guardado: la foto mensual no se sobrescribe"
              : "Valor estimado de la cartera"}
          </p>
        </div>
        <div className="action-row">
          <button className="button secondary" onClick={() => setEditing(true)}>
            ✎ Activos
          </button>
          <button
            className="button secondary"
            onClick={openNewMovement}
          >
            + Movimiento
          </button>
          <button
            className="button secondary"
            onClick={openDividend}
          >
            + Dividendo
          </button>
          <button
            className="button secondary"
            onClick={state.preview}
            disabled={state.busy || !isLatest}
            title={
              isLatest
                ? "Consultar cotizaciones actuales"
                : "Las cotizaciones solo se actualizan en el último mes"
            }
          >
            {state.busy
              ? "Consultando…"
              : isLatest
                ? "↻ Cotizaciones"
                : "Cotizaciones históricas"}
          </button>
          <button
            className="button primary"
            onClick={save}
            disabled={state.busy || locked}
          >
            {locked ? "Cierre guardado" : "Guardar cierre"}
          </button>
        </div>
      </section>
      {state.message && <div className="inline-message">{state.message}</div>}
      {missing.length > 0 && (
        <div className="quote-warning">
          <strong>No se encontraron {missing.length} cotizaciones.</strong>{" "}
          Revisa el ISIN o ticker en “Activos”, o introduce el precio
          manualmente.
        </div>
      )}
      {incomplete && <p className="inline-message">Faltan cotizaciones para este mes. Las unidades y los flujos se conservan. La gráfica solo incluye meses con valoración completa.</p>}
      <section className="stock-kpis" aria-label="Resumen de Bolsa">
        <article className="stock-summary-card green">
          <p className="eyebrow">Patrimonio en Bolsa</p>
          <dl>
            <div><dt>Posiciones</dt><dd>{incomplete ? "—" : cents(Math.round(positionsTotal * 100))}</dd></div>
            <div><dt>Efectivo</dt><dd className={cashBalanceCents >= 0 ? "" : "negative"}>{cents(cashBalanceCents)}</dd></div>
          </dl>
        </article>
        <article className="stock-summary-card blue">
          <p className="eyebrow">Flujos externos</p>
          <dl>
            <div><dt>Aportado</dt><dd>{cents(contributedTotal)}</dd></div>
            <div><dt>Retirado</dt><dd>{cents(withdrawnTotal)}</dd></div>
          </dl>
        </article>
        <article className={`stock-summary-card ${resultTotal >= 0 ? "green" : "coral"}`}>
          <p className="eyebrow">Rendimiento</p>
          <dl>
            <div><dt>Antes de comisiones</dt><dd>{incomplete ? "—" : cents(resultTotal + feesTotal)}</dd></div>
            <div><dt>Comisiones</dt><dd>{cents(feesTotal)}</dd></div>
            <div><dt>Resultado neto</dt><dd className={resultTotal >= 0 ? "positive" : "negative"}>{incomplete ? "—" : cents(resultTotal)}</dd></div>
            <div><dt>Rentabilidad</dt><dd className={resultTotal >= 0 ? "positive" : "negative"}>{totalReturn == null ? "—" : percent.format(totalReturn)}</dd></div>
          </dl>
        </article>
        <article className="stock-summary-card violet">
          <p className="eyebrow">Dividendos</p>
          <dl>
            <div><dt>Acumulado</dt><dd>{cents(dividendTotal)}</dd></div>
            <div><dt>En efectivo</dt><dd>{cents(dividendTotal - reinvestedTotal)}</dd></div>
            <div><dt>Reinvertido</dt><dd>{cents(reinvestedTotal)}</dd></div>
            {unlinkedCount > 0 && <div><dt>Reinversiones sin importe vinculado</dt><dd>{unlinkedCount}</dd></div>}
            <div><dt>Rentabilidad</dt><dd>{dividendReturn == null ? "—" : percent.format(dividendReturn)}</dd></div>
          </dl>
        </article>
      </section>
      {!incomplete && <StockBreakdown items={state.items} overview={overview} />}
      {showForm && (
        <EntryDialog title={editingMovementId ? "Editar movimiento" : "Nuevo movimiento"} subtitle="Libro de operaciones"
          onSave={addMovement} onClose={() => setShowForm(false)}
          onDelete={editingMovementId ? () => deleteMovement(editingMovementId) : undefined}
          warning="Se recalcularán los cierres afectados. Si hay un dividendo vinculado, quedará en efectivo.">
          <label>
            Fecha
            <input
              type="date"
              required
              value={movement.tradeDate}
              onChange={(event) =>
                setMovement({
                  ...movement,
                  tradeDate: event.target.value,
                  dividendId: dividends.some(d => String(d.id) === movement.dividendId && d.payment_date <= event.target.value)
                    ? movement.dividendId : "",
                })
              }
            />
          </label>
          <label>
            Activo
            <select
              required
              value={movement.instrumentId}
              onChange={(event) =>
                setMovement({ ...movement, instrumentId: event.target.value, dividendId: "" })
              }
            >
              <option value="">Seleccionar</option>
              {state.items.map((item) => (
                <option value={item.id} key={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Operación
            <select
              value={movement.reinvestment ? "dividend" : movement.saveback ? "saveback" : movement.side}
              onChange={(event) => {
                const reinvestment = event.target.value === "dividend";
                const saveback = event.target.value === "saveback";
                setMovement({
                  ...movement,
                  reinvestment, saveback, execution: "",
                  dividendId: "",
                  side: event.target.value === "sell" ? "sell" : "buy",
                  cashScope: reinvestment || saveback ? "external" : movement.cashScope,
                  price: reinvestment ? "0" : movement.reinvestment ? "" : movement.price,
                });
              }}
            >
              <option value="buy">Compra</option>
              <option value="sell">Venta</option>
              <option value="dividend">Reinversión de dividendo</option>
              <option value="saveback">Compra con Saveback</option>
            </select>
          </label>
          <label>
            {movement.side === "buy" ? "Origen del dinero" : "Destino del dinero"}
            <select
              disabled={movement.reinvestment || movement.saveback}
              value={movement.cashScope}
              onChange={(event) =>
                setMovement({
                  ...movement,
                  cashScope: event.target.value as "external" | "internal",
                })
              }
            >
              {movement.side === "buy" ? (
                <>
                  <option value="external">{movement.saveback ? "Saveback" : "Dinero nuevo"}</option>
                  <option value="internal">Saldo de la cartera</option>
                </>
              ) : (
                <>
                  <option value="internal">Mantener en la cartera</option>
                  <option value="external">Retirar de Bolsa</option>
                </>
              )}
            </select>
          </label>
          <label>
            Unidades
            <input
              required
              inputMode="decimal"
              value={movement.units}
              onChange={(event) =>
                setMovement({ ...movement, units: event.target.value })
              }
            />
          </label>
          <label>
            Precio
            <input
              required
              inputMode="decimal"
              readOnly={movement.reinvestment}
              value={movement.price}
              onChange={(event) =>
                setMovement({ ...movement, price: event.target.value })
              }
            />
          </label>
          <label>
            Comisión (€)
            <input inputMode="decimal" pattern="[0-9]+([.,][0-9]{1,2})?" placeholder="0,00"
              value={movement.fee} onChange={event => setMovement({ ...movement, fee: event.target.value })} />
          </label>
          <label>
            Bróker
            <input
              value={movement.broker}
              onChange={(event) =>
                setMovement({ ...movement, broker: event.target.value })
              }
            />
          </label>
          {movement.reinvestment && (
            <div className="reinvestment-link">
              <label>
                Precio de ejecución (€)
                <input inputMode="decimal" placeholder="Opcional" value={movement.execution}
                  onChange={event => setMovement({ ...movement, execution: event.target.value })} />
              </label>
              <label>
                Dividendo reinvertido
                <select value={movement.dividendId} onChange={(event) =>
                  setMovement({ ...movement, dividendId: event.target.value })
                }>
                  <option value="">Sin cobro registrado</option>
                  {dividends.filter(d => d.instrument_id === Number(movement.instrumentId)
                    && d.payment_date <= movement.tradeDate
                    && (!d.reinvestment_id || d.reinvestment_id === editingMovementId))
                    .map(d => (
                      <option key={d.id} value={d.id}>
                        {d.payment_date} · {cents(d.amount_eur_cents)}
                      </option>
                    ))}
                </select>
              </label>
              <span>Las unidades se añaden a precio cero. Si ya anotaste el cobro, vincúlalo para reinvertir su importe completo sin duplicar el rendimiento. Sin vínculo solo se registran las unidades.</span>
            </div>
          )}
          {(movement.saveback || !!movement.tax && movement.tax !== "0") && <label>
            Impuesto de la operación (€)
            <input inputMode="decimal" pattern="[0-9]+([.,][0-9]{1,2})?" placeholder="0,00"
              value={movement.tax} onChange={event => setMovement({ ...movement, tax: event.target.value })} />
          </label>}
          <div className="operation-preview">
            <span>Bruto <strong>{Number.isFinite(gross) ? cents(gross) : "—"}</strong></span>
            <span>Comisión <strong>{Number.isFinite(fee) ? cents(fee) : "—"}</strong></span>
            {tradeTax > 0 && <span>Impuesto <strong>{cents(tradeTax)}</strong></span>}
            <span>{movement.side === "sell" ? "Cobro neto" : "Desembolso"} <strong>{Number.isFinite(net) ? cents(net) : "—"}</strong></span>
          </div>
        </EntryDialog>
      )}
      {showDividend && (
        <EntryDialog title={editingDividendId ? "Editar dividendo" : "Nuevo dividendo"} subtitle="Rendimientos"
          onSave={saveDividend} onClose={() => setShowDividend(false)}
          onDelete={editingDividendId ? () => deleteDividend(editingDividendId) : undefined}
          warning="Se eliminará el cobro. Si hay una reinversión, sus unidades se conservarán sin vínculo.">
          <label>
            Fecha
            <input
              type="date"
              required
              value={dividend.paymentDate}
              onChange={(event) =>
                setDividend({ ...dividend, paymentDate: event.target.value })
              }
            />
          </label>
          <label>
            Activo
            <select
              required
              value={dividend.instrumentId}
              onChange={(event) =>
                setDividend({ ...dividend, instrumentId: event.target.value })
              }
            >
              <option value="">Seleccionar</option>
              {state.items.map((item) => (
                <option value={item.id} key={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Dividendo por acción
            <input
              required={!dividend.amount}
              inputMode="decimal"
              placeholder="Se calcula si indicas el importe bruto"
              value={dividend.perShare}
              onChange={(event) =>
                setDividend({ ...dividend, perShare: event.target.value, amount: "" })
              }
            />
          </label>
          <label>
            Importe bruto
            <input
              required={!dividend.perShare}
              inputMode="decimal"
              placeholder="Se calcula si indicas el importe por acción"
              value={dividend.amount}
              onChange={(event) =>
                setDividend({ ...dividend, amount: event.target.value, perShare: "" })
              }
            />
          </label>
          <label>
            Divisa
            <input
              maxLength={3}
              value={dividend.currency}
              onChange={(event) =>
                setDividend({
                  ...dividend,
                  currency: event.target.value.toUpperCase(),
                })
              }
            />
          </label>
          <label>
            Cambio a EUR
            <input
              inputMode="decimal"
              placeholder="Automático"
              value={dividend.fxToEur}
              onChange={(event) =>
                setDividend({ ...dividend, fxToEur: event.target.value })
              }
            />
          </label>
          <label>
            Retención en euros
            <input inputMode="decimal" pattern="[0-9]+([.,][0-9]{1,2})?" placeholder="0,00"
              value={dividend.withholding} onChange={event => setDividend({ ...dividend, withholding: event.target.value })} />
          </label>
        </EntryDialog>
      )}
      <section className="panel table-panel stocks-summary">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">Resultados</p>
            <h3>Posiciones de la cartera</h3>
          </div>
          <div className="stock-order">
            <select aria-label="Ordenar cartera por" value={stockSort.key}
              onChange={event => changeStockSort(event.target.value as StockSortKey)}>
              {Object.entries(stockLabels).map(([key, label]) => <option key={key} value={key}>{label}</option>)}
            </select>
            <button type="button" className="edit-row-button" aria-label="Invertir orden" onClick={() => changeStockSort(stockSort.key)}>
              {stockSort.direction === "asc" ? "↑" : "↓"}
            </button>
          </div>
        </div>
        <div className="table-scroll">
          <table className="portfolio-list">
            <thead>
              <tr>
                {sortableHeader("Activo", "name")}
                {sortableHeader("Precio", "price", true)}
                {sortableHeader("Unidades", "units", true)}
                {sortableHeader("Valor", "value", true)}
                {sortableHeader("Peso", "weight", true)}
                {sortableHeader("Resultado", "result", true)}
                {sortableHeader("Variación", "variation", true)}
              </tr>
            </thead>
            <tbody>
              {stockRows.map(({ item, info, price, value, result }) => (
                <tr key={item.id} className={!item.units && !info?.total_bought_cents ? "muted-row" : ""}
                  onClick={() => setPositionId(item.id)}>
                  <td><button className="detail-link" type="button" aria-label={`Ver posición de ${item.name}`}>{item.name}</button></td>
                  <td className="number" data-label="Precio">
                    {price ? euro.format(price) : (
                      <input className="number-field" placeholder="Precio" aria-label={`Precio de ${item.name}`}
                        onClick={event => event.stopPropagation()}
                        value={state.manual[item.id] || ""}
                        onChange={event => state.setManual({ ...state.manual, [item.id]: event.target.value })} />
                    )}
                  </td>
                  <td className="number" data-label="Unidades">{decimal.format(Number(item.units || 0))}</td>
                  <td className="number" data-label="Valor"><strong>{!price && item.units ? "—" : euro.format(value)}</strong></td>
                  <td className="number" data-label="Peso">{!incomplete && total ? percent.format(value / total) : "—"}</td>
                  <td data-label="Resultado" className={`number ${result >= 0 ? "positive" : "negative"}`}>{!price && item.units ? "—" : cents(result)}</td>
                  <td data-label="Variación" className={`number ${result >= 0 ? "positive" : "negative"}`}>
                    {(price || !item.units) && info?.total_bought_cents ? percent.format(result / Math.abs(info.total_bought_cents)) : "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {position && (
          <DetailDialog title={position.item.name} subtitle={"Posición · " + labelMonth(period.month)}
            onClose={() => setPositionId(null)}
            fields={[
              ["Valor de la posición", !position.price && position.item.units ? null : euro.format(position.value)],
              ["Resultado", !position.price && position.item.units ? null : cents(position.result)],
              ["Unidades", decimal.format(Number(position.item.units || 0))],
              ["Peso en cartera", !incomplete && total ? percent.format(position.value / total) : null],
              ["Precio unitario", position.price ? euro.format(position.price) : null],
              ["Estado", <QuoteStatus preview={state.previews[position.item.id]} saved={Boolean(position.item.quoted_at)} manual={Boolean(state.manual[position.item.id])} />],
              ["Compras", cents(position.info?.total_bought_cents)],
              ["Ventas", cents(position.info?.total_sold_cents)],
              ["Invertido neto", cents(position.net)],
              ["Comisiones totales", cents((position.info?.buy_fees_cents ?? 0) + (position.info?.sell_fees_cents ?? 0))],
              ["Comisiones de compra", cents(position.info?.buy_fees_cents)],
              ["Comisiones de venta", cents(position.info?.sell_fees_cents)],
              ["Precio medio de compras", position.info?.bought_units ? euro.format(position.info.execution_cents / position.info.bought_units / 100) : null],
              ["Media con comisiones", position.info?.bought_units ? euro.format((position.info.execution_cents + position.info.buy_fees_cents) / position.info.bought_units / 100) : null],
              ["Variación", (position.price || !position.item.units) && position.info?.total_bought_cents ? percent.format(position.result / position.info.total_bought_cents) : null],
              ["Dividendos cobrados", cents(position.info?.total_dividends_cents)],
              ["De ellos, reinvertidos", cents(position.info?.reinvested_cents)],
              ["Símbolo", position.item.reference_symbol || position.item.ticker],
              ["ISIN", position.item.isin],
            ]}>
            {position.livePrice != null && locked && <p className="modal-copy">
              Cotización actual de {euro.format(position.livePrice)}. {position.usesCurrentPrice ? "Se muestra sin modificar el cierre." : "El valor mostrado corresponde al cierre histórico."}
            </p>}
          </DetailDialog>
        )}
        {!incomplete && <div className="table-total">
          <span>Posiciones {euro.format(positionsTotal)} + efectivo {cents(cashBalanceCents)}</span>
          <strong>{euro.format(total)}</strong>
        </div>}
      </section>
      <ReturnHistory category="stocks" periodId={period.id} refreshKey={returnRefresh} />
      <section className="panel table-panel ledger-panel">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">Histórico</p>
            <h3>Movimientos</h3>
            <p className="row-hint">Selecciona un movimiento para ver el detalle, editarlo o eliminarlo.</p>
          </div>
          <span>
            {transactions.length} {transactions.length === 1 ? "operación" : "operaciones"} hasta {labelMonth(period.month)}
          </span>
        </div>
        <div className="table-scroll ledger-scroll">
          <table className="movement-list">
            <thead>
              <tr>
                <th>Fecha</th>
                <th>Activo</th>
                <th>Operación</th>
                <th className="number">Unidades</th>
                <th className="number">Precio</th>
                <th className="number">Neto</th>
                <th className="number">Resultado est.</th>
              </tr>
            </thead>
            <tbody>
              {transactions.map(item => {
                const { price, gain, rate } = movementResult(item,
                  closingSalePrices.has(item.id) ? closingSalePrices.get(item.id) : currentStockPrices.get(item.instrument_id));
                return (
                  <tr key={item.id} onClick={() => setTransactionId(item.id)}>
                    <td>{labelSavedDate(item.trade_date)}</td>
                    <td><button type="button" className="detail-link"
                      aria-label={`Ver ${movementName(item)} de ${item.instrument_name} del ${item.trade_date}`}>
                      {item.instrument_name}
                    </button></td>
                    <td>
                      <span className={`movement-kind kind-${item.reinvestment ? "dividend" : item.kind.toLowerCase()}`}>
                        {item.reinvestment ? "Reinversión" : movementName(item)}
                      </span>
                    </td>
                    <td className="number" data-label="Unidades">{decimal.format(item.units)}</td>
                    <td className="number" data-label="Precio">{euro.format(price)}</td>
                    <td className="number" data-label="Neto"><strong>{cents(item.net_cents)}</strong></td>
                    <td data-label="Resultado est." className={`number ${gain == null ? "" : gain >= 0 ? "positive" : "negative"}`}>
                      {gain == null ? "—" : euro.format(gain)}
                      {rate != null && <small>{percent.format(rate)}</small>}
                    </td>
                  </tr>
                );
              })}
              {!transactions.length && <tr><td className="empty-table" colSpan={7}>No hay movimientos hasta este mes.</td></tr>}
            </tbody>
          </table>
        </div>
        {transaction && <MovementDialog item={transaction}
          linked={dividends.find(d => d.id === transaction.dividend_id)}
          salePrice={closingSalePrices.get(transaction.id)}
          currentPrice={currentStockPrices.get(transaction.instrument_id)}
          onClose={() => setTransactionId(null)}
          onEdit={() => { setTransactionId(null); editMovement(transaction); }}
          onDelete={() => deleteMovement(transaction.id)}
        />}
      </section>
      <section className="panel table-panel dividend-panel">
        <div className="panel-heading">
          <div>
            <p className="eyebrow">Rendimientos</p>
            <h3>Dividendos</h3>
          </div>
          <span>{cents(dividendTotal)} acumulados</span>
        </div>
        <div className="table-scroll">
          <table>
            <thead>
              <tr>
                <th>Fecha</th>
                <th>Activo</th>
                <th>Destino</th>
                <th className="number">Por acción</th>
                <th className="number">Neto EUR</th>
                <th className="number">Invertido al pago</th>
                <th className="number">Rentabilidad</th>
                <th>Divisa / cambio</th>
                <th aria-label="Acciones" />
              </tr>
            </thead>
            <tbody>
              {periodDividends.length ? (
                periodDividends.map((item) => (
                  <tr key={item.id}>
                    <td data-label="Fecha">
                      {new Intl.DateTimeFormat("es-ES").format(
                        new Date(`${item.payment_date}T12:00:00`),
                      )}
                    </td>
                    <td data-label="Activo">
                      <strong>{item.instrument_name}</strong>
                    </td>
                    <td data-label="Destino">
                      {linkedDividends.has(item.id)
                        ? <span className="movement-kind kind-dividend">Reinvertido</span>
                        : <span className="movement-kind kind-a">En efectivo</span>}
                    </td>
                    <td data-label="Por acción" className="number">
                      {item.per_share_minor != null && item.per_share_scale
                        ? `${decimal.format(item.per_share_minor / item.per_share_scale)} ${item.currency}`
                        : "—"}
                    </td>
                    <td data-label="Neto EUR" className="number positive">
                      {cents(item.amount_eur_cents)}
                    </td>
                    <td data-label="Invertido al pago" className="number">
                      {item.invested_at_payment_cents
                        ? cents(item.invested_at_payment_cents)
                        : "—"}
                    </td>
                    <td data-label="Rentabilidad" className="number positive">
                      {item.invested_at_payment_cents
                        ? percent.format(
                            item.amount_eur_cents /
                              Math.abs(item.invested_at_payment_cents),
                          )
                        : "—"}
                    </td>
                    <td data-label="Divisa / cambio">
                      {item.currency}
                      {item.currency !== "EUR"
                        ? ` · ${decimal.format(item.fx_to_eur)}`
                        : ""}
                    </td>
                    <td>
                      <div className="row-actions">
                        <button
                          type="button"
                          className="edit-row-button"
                          aria-label={`Editar dividendo de ${item.instrument_name}`}
                          title="Editar dividendo"
                          onClick={() => editDividend(item)}
                        >
                          ✎
                        </button>
                      </div>
                    </td>
                  </tr>
                ))
              ) : (
                <tr>
                  <td colSpan={9} className="empty-table">
                    No hay dividendos hasta este mes.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </section>
      {editing && (
        <InstrumentEditor
          items={state.items}
          category="stocks"
          onClose={() => setEditing(false)}
          onSaved={state.load}
        />
      )}
    </>
  );
}

function Markets() {
  const [items, setItems] = useState<MarketReference[]>([]);
  const [editing, setEditing] = useState(false);
  const [drafts, setDrafts] = useState<MarketReference[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [newItem, setNewItem] = useState({
    name: "",
    ticker: "",
    referenceSymbol: "",
    isin: "",
    currency: "EUR",
  });
  const load = useCallback(async () => {
    const data = await api<{ references: MarketReference[] }>("/api/markets");
    setItems(data.references);
    setDrafts(data.references.map((item) => ({ ...item })));
  }, []);
  useEffect(() => {
    void load();
  }, [load]);
  const refresh = async () => {
    setBusy(true);
    setMessage("");
    try {
      const data = await api<{
        quotes: Array<{ referenceId: number; error?: string }>;
      }>("/api/markets/refresh", { method: "POST", body: "{}" });
      const failed = data.quotes.filter((quote) => quote.error);
      setMessage(
        failed.length
          ? `No se encontraron ${failed.length} cotizaciones. Revisa sus símbolos o ISIN en Editar referencias.`
          : "Cotizaciones de mercado actualizadas.",
      );
      await load();
    } catch (cause) {
      setMessage(
        cause instanceof Error ? cause.message : "No se pudo actualizar",
      );
    } finally {
      setBusy(false);
    }
  };
  const updateDraft = (
    id: number,
    field: keyof MarketReference,
    value: string,
  ) =>
    setDrafts(
      drafts.map((item) =>
        item.id === id ? { ...item, [field]: value } : item,
      ),
    );
  const saveDrafts = async () => {
    setBusy(true);
    try {
      await Promise.all(
        drafts.map((item) =>
          api(`/api/markets/${item.id}`, {
            method: "PATCH",
            body: JSON.stringify({
              name: item.name,
              ticker: item.ticker || null,
              referenceSymbol: item.reference_symbol || null,
              isin: item.isin || null,
              currency: item.currency,
            }),
          }),
        ),
      );
      setEditing(false);
      await load();
    } finally {
      setBusy(false);
    }
  };
  const add = async (event: FormEvent) => {
    event.preventDefault();
    await api("/api/markets", {
      method: "POST",
      body: JSON.stringify(newItem),
    });
    setNewItem({
      name: "",
      ticker: "",
      referenceSymbol: "",
      isin: "",
      currency: "EUR",
    });
    await load();
  };
  return (
    <>
      <section className="detail-hero">
        <div>
          <p className="eyebrow">Referencias y valores vigilados</p>
          <h2>{items.length}</h2>
          <p>Índices, fondos y activos para tomar el pulso al mercado</p>
        </div>
        <div className="action-row">
          <button className="button secondary" onClick={() => setEditing(true)}>
            ✎ Editar referencias
          </button>
          <button className="button primary" onClick={refresh} disabled={busy}>
            ↻ Actualizar mercados
          </button>
        </div>
      </section>
      {message && (
        <div
          className={
            message.startsWith("No se") ? "quote-warning" : "inline-message"
          }
        >
          {message}
        </div>
      )}
      <section className="market-grid">
        {items.map((item) => {
          const price = (item.price_eur_minor ?? 0) / 10000;
          return (
            <article className="panel market-card" key={item.id}>
              <div>
                <p className="eyebrow">
                  {item.reference_symbol || item.ticker || "Referencia"}
                </p>
                <h3>{item.name}</h3>
                <small>
                  {item.isin || item.ticker || "Identificador pendiente"}
                </small>
              </div>
              <strong>
                {item.quoted_at
                  ? `${decimal.format(price)} €`
                  : "Sin cotización"}
              </strong>
              <span>
                {item.quoted_at
                  ? `Actualizado ${new Intl.DateTimeFormat("es-ES", { dateStyle: "short", timeStyle: "short" }).format(new Date(item.quoted_at))}`
                  : "Edita el símbolo si no se encuentra"}
              </span>
            </article>
          );
        })}
      </section>
      <form className="panel market-add" onSubmit={add}>
        <div>
          <p className="eyebrow">Lista personal</p>
          <h3>Añadir valor de referencia</h3>
        </div>
        <input
          required
          placeholder="Nombre"
          value={newItem.name}
          onChange={(event) =>
            setNewItem({ ...newItem, name: event.target.value })
          }
        />
        <input
          placeholder="Ticker API"
          value={newItem.ticker}
          onChange={(event) =>
            setNewItem({ ...newItem, ticker: event.target.value })
          }
        />
        <input
          placeholder="Símbolo"
          value={newItem.referenceSymbol}
          onChange={(event) =>
            setNewItem({ ...newItem, referenceSymbol: event.target.value })
          }
        />
        <input
          placeholder="ISIN"
          value={newItem.isin}
          onChange={(event) =>
            setNewItem({ ...newItem, isin: event.target.value.toUpperCase() })
          }
        />
        <input
          className="currency-field"
          value={newItem.currency}
          onChange={(event) =>
            setNewItem({
              ...newItem,
              currency: event.target.value.toUpperCase(),
            })
          }
        />
        <button className="button primary">Añadir</button>
      </form>
      {editing && (
        <div className="modal-backdrop" onMouseDown={() => setEditing(false)}>
          <section
            className="modal-card instrument-modal"
            onMouseDown={(event) => event.stopPropagation()}
          >
            <div className="modal-heading">
              <h2>Editar referencias</h2>
              <button className="icon-button" onClick={() => setEditing(false)}>
                ×
              </button>
            </div>
            <div className="table-scroll">
              <table>
                <thead>
                  <tr>
                    <th>Nombre</th>
                    <th>ISIN</th>
                    <th>Ticker API</th>
                    <th>Símbolo</th>
                    <th>Divisa</th>
                  </tr>
                </thead>
                <tbody>
                  {drafts.map((item) => (
                    <tr key={item.id}>
                      <td data-label="Nombre">
                        <input
                          value={item.name}
                          onChange={(event) =>
                            updateDraft(item.id, "name", event.target.value)
                          }
                        />
                      </td>
                      <td data-label="ISIN">
                        <input
                          value={item.isin || ""}
                          onChange={(event) =>
                            updateDraft(
                              item.id,
                              "isin",
                              event.target.value.toUpperCase(),
                            )
                          }
                        />
                      </td>
                      <td data-label="Ticker API">
                        <input
                          value={item.ticker || ""}
                          onChange={(event) =>
                            updateDraft(item.id, "ticker", event.target.value)
                          }
                        />
                      </td>
                      <td data-label="Símbolo">
                        <input
                          value={item.reference_symbol || ""}
                          onChange={(event) =>
                            updateDraft(
                              item.id,
                              "reference_symbol",
                              event.target.value,
                            )
                          }
                        />
                      </td>
                      <td data-label="Divisa">
                        <input
                          className="currency-field"
                          value={item.currency}
                          onChange={(event) =>
                            updateDraft(
                              item.id,
                              "currency",
                              event.target.value.toUpperCase(),
                            )
                          }
                        />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
            <div className="modal-actions">
              <button
                className="button secondary"
                onClick={() => setEditing(false)}
              >
                Cancelar
              </button>
              <button
                className="button primary"
                onClick={saveDrafts}
                disabled={busy}
              >
                Guardar cambios
              </button>
            </div>
          </section>
        </div>
      )}
    </>
  );
}

export default App;
