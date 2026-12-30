import { Hono } from "hono";
import { cors } from "hono/cors";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import { z } from "zod";
import { zValidator } from "@hono/zod-validator";

type Env = {
  DB: D1Database;
  ASSETS: Fetcher;
  APP_PASSWORD?: string;
  AUTH_SECRET?: string;
};

type Variables = { authenticated: boolean };
type Quote = {
  lookupKey: string;
  symbol: string;
  name: string;
  price: number;
  currency: string;
  priceEur: number;
  fxToEur: number;
  source: string;
  quotedAt: string;
};

type StockSide = "buy" | "sell";
type StockCashScope = "external" | "internal";

function stockKind(side: StockSide, cashScope: StockCashScope) {
  if (side === "buy") return cashScope === "external" ? "A" : "R";
  return cashScope === "external" ? "D" : "E";
}

async function refreshStockSnapshots(db: D1Database, changes: D1PreparedStatement[] = []) {
  await db.batch([
    ...changes,
    db.prepare(
    `UPDATE holdings
     SET units = COALESCE((
           SELECT SUM(t.units) FROM stock_ledger t
           JOIN periods selected ON selected.id = holdings.period_id
           WHERE t.instrument_id = holdings.instrument_id
             AND substr(t.trade_date, 1, 7) <= substr(selected.month, 1, 7)
         ), 0),
         market_value_cents = ROUND(
           COALESCE((
             SELECT SUM(t.units) FROM stock_ledger t
             JOIN periods selected ON selected.id = holdings.period_id
             WHERE t.instrument_id = holdings.instrument_id
               AND substr(t.trade_date, 1, 7) <= substr(selected.month, 1, 7)
           ), 0) * COALESCE(price_eur_minor, 0) / 100.0
         ),
         updated_at = CURRENT_TIMESTAMP
     WHERE instrument_id IN (SELECT id FROM instruments WHERE category = 'stocks')`,
    ),
    db.prepare(
    `UPDATE summary_snapshots
     SET stocks_cash_cents = COALESCE((
       SELECT SUM(CASE
         WHEN t.kind = 'E' THEN ABS(t.net_cents)
         WHEN t.kind = 'R' THEN -ABS(t.net_cents)
         ELSE 0
       END)
       FROM stock_ledger t
       JOIN periods selected ON selected.id = summary_snapshots.period_id
       WHERE substr(t.trade_date, 1, 7) <= substr(selected.month, 1, 7)
     ), 0)`,
    ),
    db.prepare(
    `UPDATE summary_snapshots
     SET stocks_cents = stocks_cash_cents + COALESCE((
       SELECT SUM(h.market_value_cents)
       FROM holdings h JOIN instruments i ON i.id = h.instrument_id
       WHERE h.period_id = summary_snapshots.period_id AND i.category = 'stocks'
     ), 0)`,
    ),
    db.prepare(
    `UPDATE summary_snapshots SET total_cents =
       COALESCE(current_account_cents, 0) + COALESCE(savings_account_cents, 0) + COALESCE(pias_cents, 0) +
       COALESCE(liberty_cents, 0) + COALESCE(pension_cents, 0) + COALESCE(stocks_cents, 0),
       updated_at = CURRENT_TIMESTAMP`,
    ),
  ]);
}

const app = new Hono<{ Bindings: Env; Variables: Variables }>();
const encoder = new TextEncoder();

app.use("/api/*", cors({ origin: (origin) => origin, credentials: true }));

const jsonError = (message: string, status = 400) =>
  new Response(JSON.stringify({ error: message }), {
    status,
    headers: { "content-type": "application/json; charset=utf-8" },
  });

function libertyContributions(month: string) {
  const [year, monthNumber] = month.slice(0, 7).split("-").map(Number);
  const targetIndex = (year - 2015) * 12 + (monthNumber - 5);
  if (!Number.isFinite(targetIndex) || targetIndex < 0) {
    return { monthlyCents: 0, cumulativeCents: 0 };
  }
  let cumulativeEuros = 0;
  for (let index = 0; index <= targetIndex; index += 1) {
    cumulativeEuros += 50 * 1.03 ** Math.floor(index / 12);
  }
  const monthlyEuros = 50 * 1.03 ** Math.floor(targetIndex / 12);
  return {
    monthlyCents: Math.round(monthlyEuros * 100),
    cumulativeCents: Math.round(cumulativeEuros * 100),
  };
}

async function hmac(value: string, secret: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const signature = await crypto.subtle.sign("HMAC", key, encoder.encode(value));
  return btoa(String.fromCharCode(...new Uint8Array(signature)))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

async function makeSession(secret: string) {
  const payload = `${Date.now() + 1000 * 60 * 60 * 24 * 30}`;
  return `${payload}.${await hmac(payload, secret)}`;
}

async function validSession(value: string | undefined, secret: string | undefined) {
  if (!value || !secret) return false;
  const [expires, signature] = value.split(".");
  if (!expires || !signature || Number(expires) < Date.now()) return false;
  return signature === (await hmac(expires, secret));
}

app.use("/api/*", async (c, next) => {
  if (c.req.path === "/api/health" || c.req.path.startsWith("/api/auth/")) {
    await next();
    return;
  }
  if (!c.env.APP_PASSWORD) {
    c.set("authenticated", true);
    await next();
    return;
  }
  if (!(await validSession(getCookie(c, "cya_session"), c.env.AUTH_SECRET))) {
    return c.json({ error: "No autorizado" }, 401);
  }
  c.set("authenticated", true);
  await next();
});

app.get("/api/health", (c) => c.json({ ok: true, service: "cuentas-y-ahorro" }));

app.get("/api/auth/status", async (c) => {
  const protectedApp = Boolean(c.env.APP_PASSWORD);
  const authenticated = !protectedApp || (await validSession(getCookie(c, "cya_session"), c.env.AUTH_SECRET));
  return c.json({ protected: protectedApp, authenticated });
});

app.post(
  "/api/auth/login",
  zValidator("json", z.object({ password: z.string().min(1).max(256) })),
  async (c) => {
    if (!c.env.APP_PASSWORD) return c.json({ ok: true });
    const { password } = c.req.valid("json");
    if (password !== c.env.APP_PASSWORD) return c.json({ error: "Contraseña incorrecta" }, 401);
    if (!c.env.AUTH_SECRET) return c.json({ error: "Falta configurar AUTH_SECRET" }, 503);
    setCookie(c, "cya_session", await makeSession(c.env.AUTH_SECRET), {
      httpOnly: true,
      secure: true,
      sameSite: "Strict",
      path: "/",
      maxAge: 60 * 60 * 24 * 30,
    });
    return c.json({ ok: true });
  },
);

app.post("/api/auth/logout", (c) => {
  deleteCookie(c, "cya_session", { path: "/" });
  return c.json({ ok: true });
});

app.get("/api/summary", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT p.id, p.month, p.status, p.notes, p.closed_at,
      s.current_account_cents, s.savings_account_cents, s.pias_cents,
      s.liberty_cents, s.pension_cents, s.stocks_cents, s.total_cents,
      COALESCE((SELECT MAX(se.updated_at) FROM savings_entries se WHERE se.period_id = p.id), s.updated_at) savings_saved_at,
      COALESCE((SELECT MAX(h.quoted_at) FROM holdings h JOIN instruments i ON i.id = h.instrument_id
        WHERE h.period_id = p.id AND i.category = 'liberty'), p.closed_at, s.updated_at) liberty_saved_at,
      COALESCE(p.closed_at, s.updated_at) pension_saved_at,
      COALESCE((SELECT MAX(h.quoted_at) FROM holdings h JOIN instruments i ON i.id = h.instrument_id
        WHERE h.period_id = p.id AND i.category = 'stocks'), p.closed_at, s.updated_at) stocks_saved_at
     FROM periods p
     LEFT JOIN summary_snapshots s ON s.period_id = p.id
     ORDER BY p.month ASC`,
  ).all();
  return c.json({ periods: results });
});

app.get("/api/history/:category", async (c) => {
  const category = c.req.param("category");
  if (category === "pension") {
    const { results } = await c.env.DB.prepare(
      `SELECT p.month, pe.current_value_cents value_cents,
        pe.cumulative_contributions_cents contributions_cents
       FROM periods p JOIN pension_entries pe ON pe.period_id = p.id
       ORDER BY p.month`,
    ).all();
    return c.json({ points: results });
  }
  if (!['liberty', 'stocks'].includes(category)) return c.json({ error: "Categoría no válida" }, 400);
  const column = category === "liberty" ? "liberty_cents" : "stocks_cents";
  const { results } = await c.env.DB.prepare(
    `SELECT p.month, s.${column} value_cents
     FROM periods p JOIN summary_snapshots s ON s.period_id = p.id
     WHERE s.${column} IS NOT NULL ORDER BY p.month`,
  ).all();
  return c.json({ points: results });
});

app.get("/api/stocks/returns-history", async (c) => {
  const requestedPeriodId = Number(c.req.query("periodId"));
  const selected = Number.isInteger(requestedPeriodId)
    ? await c.env.DB.prepare("SELECT month FROM periods WHERE id = ?")
      .bind(requestedPeriodId)
      .first<{ month: string }>()
    : null;
  if (Number.isInteger(requestedPeriodId) && !selected) {
    return c.json({ error: "Mes no encontrado" }, 404);
  }
  const { results } = await c.env.DB.prepare(
    `SELECT p.month, COALESCE(s.stocks_cents, 0) market_value_cents,
      (SELECT COALESCE(SUM(ABS(t.net_cents)), 0) FROM stock_ledger t
       WHERE t.kind = 'A' AND substr(t.trade_date,1,7) <= substr(p.month,1,7)) contributed_cents,
      (SELECT COALESCE(SUM(ABS(t.net_cents)), 0) FROM stock_ledger t
       WHERE t.kind = 'D' AND substr(t.trade_date,1,7) <= substr(p.month,1,7)) withdrawn_cents,
      (SELECT COALESCE(SUM(d.amount_eur_cents), 0) FROM stock_dividends d
       WHERE substr(d.payment_date,1,7) <= substr(p.month,1,7)) dividends_cents,
      (SELECT COALESCE(SUM(d.amount_eur_cents), 0) FROM stock_ledger t
       JOIN stock_dividends d ON d.id=t.dividend_id
       WHERE substr(t.trade_date,1,7) <= substr(p.month,1,7)) reinvested_cents
     FROM periods p
     JOIN summary_snapshots s ON s.period_id = p.id
     WHERE s.stocks_cents IS NOT NULL AND (? IS NULL OR p.month <= ?)
       AND NOT EXISTS (
         SELECT t.instrument_id FROM stock_ledger t
         LEFT JOIN holdings h ON h.period_id=p.id AND h.instrument_id=t.instrument_id
         WHERE substr(t.trade_date,1,7) <= substr(p.month,1,7)
         GROUP BY t.instrument_id
         HAVING ABS(SUM(t.units)) > 0.00000001 AND COALESCE(MAX(h.price_eur_minor),0) <= 0
       )
     ORDER BY p.month`,
  ).bind(selected?.month ?? null, selected?.month ?? null).all<Record<string, unknown>>();
  return c.json({
    points: results.map((item) => {
      const marketValue = Number(item.market_value_cents || 0);
      const contributed = Number(item.contributed_cents || 0);
      const withdrawn = Number(item.withdrawn_cents || 0);
      const dividends = Number(item.dividends_cents || 0);
      const result = marketValue + withdrawn + dividends - contributed - Number(item.reinvested_cents);
      return {
        ...item,
        result_cents: result,
        return_rate: contributed ? result / contributed : null,
      };
    }),
  });
});

app.get("/api/liberty/returns-history", async (c) => {
  const requestedPeriodId = Number(c.req.query("periodId"));
  const selected = Number.isInteger(requestedPeriodId)
    ? await c.env.DB.prepare("SELECT month FROM periods WHERE id = ?")
      .bind(requestedPeriodId)
      .first<{ month: string }>()
    : null;
  if (Number.isInteger(requestedPeriodId) && !selected) {
    return c.json({ error: "Mes no encontrado" }, 404);
  }
  const { results } = await c.env.DB.prepare(
    `SELECT p.month, COALESCE(s.liberty_cents, 0) market_value_cents
     FROM periods p JOIN summary_snapshots s ON s.period_id = p.id
     WHERE s.liberty_cents IS NOT NULL AND (? IS NULL OR p.month <= ?)
     ORDER BY p.month`,
  ).bind(selected?.month ?? null, selected?.month ?? null).all<Record<string, unknown>>();
  return c.json({
    points: results.map((item) => {
      const contribution = libertyContributions(String(item.month));
      const marketValue = Number(item.market_value_cents || 0);
      const result = marketValue - contribution.cumulativeCents;
      return {
        ...item,
        contributed_cents: contribution.cumulativeCents,
        withdrawn_cents: 0,
        dividends_cents: 0,
        result_cents: result,
        return_rate: contribution.cumulativeCents
          ? result / contribution.cumulativeCents
          : null,
      };
    }),
  });
});

app.get("/api/pension/details", async (c) => {
  const periodId = Number(c.req.query("periodId"));
  const selected = await c.env.DB.prepare("SELECT month FROM periods WHERE id=?").bind(periodId).first<{ month: string }>();
  if (!selected) return c.json({ error: "Mes no encontrado" }, 404);
  const { results } = await c.env.DB.prepare(
    `SELECT p.id period_id, p.month, pe.employer_cents, pe.personal_cents, pe.current_value_cents,
      pe.cumulative_contributions_cents,
      SUM(pe.employer_cents) OVER (ORDER BY p.month) cumulative_employer_cents,
      SUM(pe.personal_cents) OVER (ORDER BY p.month) cumulative_personal_cents,
      pe.current_value_cents - pe.cumulative_contributions_cents gain_cents,
      pe.current_value_cents - LAG(pe.current_value_cents,1,pe.current_value_cents) OVER (ORDER BY p.month) month_change_cents
     FROM periods p JOIN pension_entries pe ON pe.period_id=p.id
     WHERE substr(p.month,1,7) <= substr(?,1,7) ORDER BY p.month`,
  ).bind(selected.month).all();
  return c.json({ history: results });
});

app.get("/api/liberty/snapshot", async (c) => {
  const periodId = Number(c.req.query("periodId"));
  const period = await c.env.DB.prepare(
    `SELECT p.month, COALESCE(s.liberty_cents, 0) liberty_cents
     FROM periods p LEFT JOIN summary_snapshots s ON s.period_id = p.id WHERE p.id = ?`,
  ).bind(periodId).first<{ month: string; liberty_cents: number }>();
  if (!period) return c.json({ error: "Mes no encontrado" }, 404);
  const previous = await c.env.DB.prepare(
    `SELECT p.month, COALESCE(s.liberty_cents, 0) liberty_cents
     FROM periods p LEFT JOIN summary_snapshots s ON s.period_id = p.id
     WHERE p.month < ? ORDER BY p.month DESC LIMIT 1`,
  ).bind(period.month).first<{ month: string; liberty_cents: number }>();
  const contribution = libertyContributions(period.month);
  const gain = Number(period.liberty_cents || 0) - contribution.cumulativeCents;
  const previousContribution = previous
    ? libertyContributions(previous.month).cumulativeCents
    : 0;
  const previousGain = previous
    ? Number(previous.liberty_cents || 0) - previousContribution
    : 0;
  const snapshot = {
    contributed_cents: contribution.cumulativeCents,
    monthly_contribution_cents: contribution.monthlyCents,
    gain_cents: gain,
    monthly_gain_cents: gain - previousGain,
    return_rate: contribution.cumulativeCents
      ? gain / contribution.cumulativeCents
      : null,
  };
  return c.json({ snapshot });
});

app.get("/api/savings", async (c) => {
  const periodId = Number(c.req.query("periodId"));
  const period = await c.env.DB.prepare("SELECT month FROM periods WHERE id = ?").bind(periodId).first<{ month: string }>();
  if (!period) return c.json({ error: "Mes no encontrado" }, 404);
  const { results } = await c.env.DB.prepare(
    `SELECT p.id period_id, p.month, se.bucket, se.contribution_cents, se.current_value_cents, se.interest_cents,
      SUM(se.contribution_cents) OVER (PARTITION BY se.bucket ORDER BY p.month) cumulative_contribution_cents,
      se.current_value_cents - LAG(se.current_value_cents, 1, 0) OVER (PARTITION BY se.bucket ORDER BY p.month) month_difference_cents,
      SUM(se.interest_cents) OVER (PARTITION BY se.bucket ORDER BY p.month) cumulative_interest_cents
     FROM savings_entries se JOIN periods p ON p.id = se.period_id
     WHERE substr(p.month, 1, 7) <= substr(?, 1, 7)
     ORDER BY p.month, se.bucket`,
  ).bind(period.month).all();
  const funds = await c.env.DB.prepare(
    `SELECT t.id, COALESCE(f.name, t.fund_name) fund_name, t.fund_id, t.trade_date, t.units,
      t.amount_cents, t.price_minor, t.price_scale, t.source
     FROM savings_fund_transactions t LEFT JOIN savings_funds f ON f.id=t.fund_id
     WHERE substr(t.trade_date,1,7) <= substr(?,1,7)
     ORDER BY t.trade_date DESC, t.id DESC`,
  ).bind(period.month).all();
  const [settings, savingsFunds] = await Promise.all([
    c.env.DB.prepare("SELECT bucket, label FROM savings_settings ORDER BY CASE bucket WHEN 'cash' THEN 1 WHEN 'deposit' THEN 2 WHEN 'funds' THEN 3 ELSE 4 END").all(),
    c.env.DB.prepare("SELECT id, name, isin, ticker, currency, active FROM savings_funds WHERE active=1 ORDER BY name").all(),
  ]);
  return c.json({ entries: results, fundTransactions: funds.results, settings: settings.results, savingsFunds: savingsFunds.results });
});

app.put("/api/savings/settings", zValidator("json", z.object({
  settings: z.array(z.object({
    bucket: z.enum(["cash", "deposit", "funds", "indexed"]),
    label: z.string().trim().min(1).max(120),
  })).length(4),
})), async (c) => {
  const { settings } = c.req.valid("json");
  await c.env.DB.batch(settings.map((item) => c.env.DB.prepare(
    "INSERT INTO savings_settings (bucket,label) VALUES (?,?) ON CONFLICT(bucket) DO UPDATE SET label=excluded.label",
  ).bind(item.bucket, item.label)));
  return c.json({ ok: true });
});

const savingsFundSchema = z.object({
  name: z.string().trim().min(1).max(160),
  isin: z.string().trim().toUpperCase().max(12).nullable().optional(),
  ticker: z.string().trim().max(32).nullable().optional(),
  currency: z.string().trim().toUpperCase().length(3).default("EUR"),
});

app.post("/api/savings/funds", zValidator("json", savingsFundSchema), async (c) => {
  const item = c.req.valid("json");
  const inserted = await c.env.DB.prepare(
    "INSERT INTO savings_funds (name,isin,ticker,currency) VALUES (?,?,?,?) RETURNING id",
  ).bind(item.name, item.isin || null, item.ticker || null, item.currency).first();
  return c.json(inserted, 201);
});

app.patch("/api/savings/funds/:id", zValidator("json", savingsFundSchema.partial()), async (c) => {
  const id = Number(c.req.param("id"));
  const item = c.req.valid("json");
  const current = await c.env.DB.prepare("SELECT * FROM savings_funds WHERE id=?").bind(id).first<Record<string, unknown>>();
  if (!current) return c.json({ error: "Fondo no encontrado" }, 404);
  await c.env.DB.prepare("UPDATE savings_funds SET name=?,isin=?,ticker=?,currency=? WHERE id=?")
    .bind(item.name ?? current.name, item.isin ?? current.isin, item.ticker ?? current.ticker,
      item.currency ?? current.currency, id).run();
  return c.json({ ok: true });
});

app.post("/api/savings/fund-transactions", zValidator("json", z.object({
  fundId: z.number().int(), tradeDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  units: z.number().refine((value) => value !== 0), amount: z.number().refine((value) => value !== 0),
})), async (c) => {
  const item = c.req.valid("json");
  const fund = await c.env.DB.prepare("SELECT name FROM savings_funds WHERE id=? AND active=1")
    .bind(item.fundId).first<{ name: string }>();
  if (!fund) return c.json({ error: "Fondo no encontrado" }, 404);
  const price = Math.abs(item.amount / item.units);
  const inserted = await c.env.DB.prepare(
    `INSERT INTO savings_fund_transactions (fund_id,fund_name,trade_date,units,amount_cents,price_minor,price_scale,source)
     VALUES (?,?,?,?,?,?,10000,'manual') RETURNING id`,
  ).bind(item.fundId, fund.name, item.tradeDate, item.units, Math.round(item.amount * 100), Math.round(price * 10000)).first();
  return c.json(inserted, 201);
});

const savingsEntrySchema = z.object({
  bucket: z.enum(["cash", "deposit", "funds", "indexed"]),
  contributionCents: z.number().int(),
  currentValueCents: z.number().int(),
  interestCents: z.number().int().default(0),
});

app.put("/api/periods/:id/savings", zValidator("json", z.object({ entries: z.array(savingsEntrySchema).length(4) })), async (c) => {
  const periodId = Number(c.req.param("id"));
  const { entries } = c.req.valid("json");
  await c.env.DB.batch(entries.map((entry) => c.env.DB.prepare(
    `INSERT INTO savings_entries (period_id, bucket, contribution_cents, current_value_cents, interest_cents)
     VALUES (?, ?, ?, ?, ?) ON CONFLICT(period_id, bucket) DO UPDATE SET
       contribution_cents=excluded.contribution_cents, current_value_cents=excluded.current_value_cents,
       interest_cents=excluded.interest_cents, source='manual', updated_at=CURRENT_TIMESTAMP`,
  ).bind(periodId, entry.bucket, entry.contributionCents, entry.currentValueCents, entry.interestCents)));
  const total = entries.reduce((sum, entry) => sum + entry.currentValueCents, 0);
  await c.env.DB.prepare("UPDATE summary_snapshots SET pias_cents = ?, updated_at=CURRENT_TIMESTAMP WHERE period_id = ?")
    .bind(total, periodId).run();
  await recomputeSummary(c.env.DB, periodId);
  return c.json({ ok: true, totalCents: total });
});

const periodSchema = z.object({
  month: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  copyPrevious: z.boolean().default(true),
});

app.post("/api/periods", zValidator("json", periodSchema), async (c) => {
  const input = c.req.valid("json");
  const month = `${input.month.slice(0, 7)}-01`;
  const { copyPrevious } = input;
  const existing = await c.env.DB.prepare("SELECT id FROM periods WHERE month = ?").bind(month).first<{ id: number }>();
  if (existing) return c.json({ id: existing.id, created: false });

  const previous = copyPrevious
    ? await c.env.DB.prepare("SELECT id FROM periods WHERE month < ? ORDER BY month DESC LIMIT 1").bind(month).first<{ id: number }>()
    : null;
  // D1 ejecuta el alta, las copias y el cierre en una única transacción.
  const statements = [c.env.DB.prepare("INSERT INTO periods (month) VALUES (?)").bind(month)];
  if (previous) {
    statements.push(
      c.env.DB.prepare(
        `INSERT INTO summary_snapshots
          (period_id, current_account_cents, savings_account_cents, pias_cents, liberty_cents, pension_cents, stocks_cents, stocks_cash_cents, total_cents)
         SELECT (SELECT id FROM periods WHERE month = ?), current_account_cents, savings_account_cents, pias_cents, liberty_cents, pension_cents, stocks_cents, stocks_cash_cents, total_cents
         FROM summary_snapshots WHERE period_id = ?`,
      ).bind(month, previous.id),
      c.env.DB.prepare(
        `INSERT INTO holdings
          (period_id, instrument_id, units, average_cost_cents, invested_cents, withdrawn_cents, price_minor, price_scale,
           price_currency, fx_to_eur, price_eur_minor, market_value_cents, quote_source, quoted_at, is_locked)
         SELECT (SELECT id FROM periods WHERE month = ?), instrument_id, units, average_cost_cents, invested_cents, withdrawn_cents, price_minor, price_scale,
           price_currency, fx_to_eur, price_eur_minor, market_value_cents, 'Copiado del mes anterior', quoted_at, 0
         FROM holdings WHERE period_id = ?`,
      ).bind(month, previous.id),
      c.env.DB.prepare(
        `INSERT INTO pension_entries (period_id, employer_cents, personal_cents, current_value_cents, cumulative_contributions_cents)
         SELECT (SELECT id FROM periods WHERE month = ?), 0, 0, current_value_cents, cumulative_contributions_cents
         FROM pension_entries WHERE period_id = ?`,
      ).bind(month, previous.id),
    );
  } else {
    statements.push(c.env.DB.prepare("INSERT INTO summary_snapshots (period_id) SELECT id FROM periods WHERE month = ?").bind(month));
  }
  statements.push(c.env.DB.prepare(
    `UPDATE periods SET status = 'closed', closed_at = COALESCE(closed_at, CURRENT_TIMESTAMP)
     WHERE month >= date(?, '-1 month') AND month < ? AND status = 'draft'`,
  ).bind(month, month));
  await c.env.DB.batch(statements);
  const inserted = await c.env.DB.prepare("SELECT id FROM periods WHERE month = ?").bind(month).first<{ id: number }>();
  if (!inserted) return c.json({ error: "No se pudo crear el mes" }, 500);
  return c.json({ id: inserted.id, created: true, copiedFrom: previous?.id ?? null }, 201);
});

const nullableMoney = z.number().int().nullable().optional();
app.patch(
  "/api/periods/:id/summary",
  zValidator(
    "json",
    z.object({
      currentAccountCents: nullableMoney,
      savingsAccountCents: nullableMoney,
      piasCents: nullableMoney,
      notes: z.string().max(1000).nullable().optional(),
    }),
  ),
  async (c) => {
    const id = Number(c.req.param("id"));
    const data = c.req.valid("json");
    const previousSave = await c.env.DB.prepare(
      "SELECT updated_at FROM summary_snapshots WHERE period_id = ?",
    ).bind(id).first<{ updated_at: string }>();
    await c.env.DB.prepare(
      `UPDATE summary_snapshots SET
        current_account_cents = COALESCE(?, current_account_cents),
        savings_account_cents = COALESCE(?, savings_account_cents),
        pias_cents = COALESCE(?, pias_cents), updated_at = CURRENT_TIMESTAMP
       WHERE period_id = ?`,
    ).bind(data.currentAccountCents ?? null, data.savingsAccountCents ?? null, data.piasCents ?? null, id).run();
    if (data.notes !== undefined) await c.env.DB.prepare("UPDATE periods SET notes = ? WHERE id = ?").bind(data.notes, id).run();
    await c.env.DB.prepare(
      "UPDATE periods SET closed_at = COALESCE(closed_at, ?) WHERE id = ?",
    ).bind(previousSave?.updated_at ?? new Date().toISOString(), id).run();
    await recomputeSummary(c.env.DB, id);
    return c.json({ ok: true });
  },
);

app.get("/api/portfolio/:category", async (c) => {
  const category = c.req.param("category");
  if (!['liberty', 'stocks', 'pension'].includes(category)) return c.json({ error: "Categoría no válida" }, 400);
  const requested = c.req.query("periodId");
  const period = requested
    ? await c.env.DB.prepare("SELECT * FROM periods WHERE id = ?").bind(Number(requested)).first()
    : await c.env.DB.prepare("SELECT * FROM periods ORDER BY month DESC LIMIT 1").first();
  if (!period) return c.json({ period: null, instruments: [] });
  const periodId = Number(period.id);
  const { results } = await c.env.DB.prepare(
    `SELECT i.*,
      CASE WHEN i.category = 'stocks' THEN COALESCE((
        SELECT SUM(t.units) FROM stock_ledger t
        WHERE t.instrument_id = i.id
          AND substr(t.trade_date, 1, 7) <= substr(selected.month, 1, 7)
      ), 0) ELSE h.units END units,
      h.average_cost_cents, h.invested_cents, h.withdrawn_cents,
      h.price_minor, h.price_scale, h.price_currency, h.fx_to_eur, h.price_eur_minor,
      h.market_value_cents, h.quote_source, h.quoted_at, h.is_locked
     FROM instruments i
     JOIN periods selected ON selected.id = ?
     LEFT JOIN holdings h ON h.instrument_id = i.id AND h.period_id = ?
     WHERE i.category = ? AND i.active = 1
     ORDER BY i.sort_order, i.name`,
  ).bind(periodId, periodId, category).all();
  const pension = category === "pension"
    ? await c.env.DB.prepare("SELECT * FROM pension_entries WHERE period_id = ?").bind(periodId).first()
    : null;
  return c.json({ period, instruments: results, pension });
});

app.get("/api/stocks/overview", async (c) => {
  const periodId = Number(c.req.query("periodId"));
  if (!Number.isInteger(periodId)) return c.json({ error: "Periodo no válido" }, 400);
  const { results } = await c.env.DB.prepare(
    `SELECT i.id, i.name, i.isin, i.ticker, i.reference_symbol, i.currency,
      COALESCE(SUM(t.units), 0) units, COALESCE(h.market_value_cents, 0) market_value_cents,
      h.price_eur_minor, h.quoted_at, h.is_locked,
      COALESCE(SUM(CASE WHEN t.kind IN ('A','R') THEN ABS(t.net_cents) ELSE 0 END), 0) total_bought_cents,
      COALESCE(SUM(CASE WHEN t.kind IN ('D','E') THEN ABS(t.net_cents) ELSE 0 END), 0) total_sold_cents,
      COALESCE(SUM(CASE WHEN t.kind = 'A' THEN ABS(t.net_cents) ELSE 0 END), 0) external_contributed_cents,
      COALESCE(SUM(CASE WHEN t.kind = 'D' THEN ABS(t.net_cents) ELSE 0 END), 0) external_withdrawn_cents,
      COALESCE(SUM(CASE WHEN t.kind IN ('A','R') THEN ABS(t.net_cents) ELSE -ABS(t.net_cents) END), 0) net_invested_cents,
      (SELECT COALESCE(SUM(d.amount_eur_cents), 0) FROM stock_dividends d
       WHERE d.instrument_id=i.id AND substr(d.payment_date,1,7) <= substr(selected.month,1,7)) total_dividends_cents,
      COALESCE(SUM(CASE WHEN t.units>0 THEN t.fee_cents ELSE 0 END), 0) buy_fees_cents,
      COALESCE(SUM(CASE WHEN t.units<0 THEN t.fee_cents ELSE 0 END), 0) sell_fees_cents,
      COALESCE(SUM(CASE WHEN t.units>0 THEN t.units ELSE 0 END), 0) bought_units,
      COALESCE(SUM(CASE WHEN t.units>0 THEN t.total_cents + COALESCE(ROUND(t.units*t.reinvestment_price*100),linked.amount_eur_cents,0) ELSE 0 END), 0) execution_cents,
      COALESCE(SUM(linked.amount_eur_cents), 0) reinvested_cents
     FROM instruments i
     LEFT JOIN holdings h ON h.instrument_id = i.id AND h.period_id = ?
     LEFT JOIN periods selected ON selected.id = ?
     LEFT JOIN stock_ledger t ON t.instrument_id = i.id
       AND substr(t.trade_date, 1, 7) <= substr(selected.month, 1, 7)
     LEFT JOIN stock_dividends linked ON linked.id=t.dividend_id
     WHERE i.category = 'stocks'
     GROUP BY i.id, h.units, h.market_value_cents, h.price_eur_minor, h.quoted_at, h.is_locked
     ORDER BY i.sort_order, i.name`,
  ).bind(periodId, periodId).all<Record<string, unknown>>();
  const selected = await c.env.DB.prepare(
    `SELECT COALESCE(s.stocks_cash_cents, 0) cash_balance_cents
     FROM summary_snapshots s WHERE s.period_id = ?`,
  ).bind(periodId).first<{ cash_balance_cents: number }>();
  return c.json({
    cashBalanceCents: Number(selected?.cash_balance_cents || 0),
    items: results.map((item) => {
      const marketValue = Number(item.market_value_cents || 0);
      const bought = Number(item.total_bought_cents || 0);
      const sold = Number(item.total_sold_cents || 0);
      const net = Number(item.net_invested_cents || 0);
      const dividends = Number(item.total_dividends_cents || 0);
      const rawUnits = Number(item.units || 0);
      const units = Math.abs(rawUnits) < 0.00000001 ? 0 : rawUnits;
      const result = marketValue - bought + sold + dividends - Number(item.reinvested_cents);
      return {
        ...item,
        result_cents: result,
        variation: bought ? result / bought : null,
        dividend_return: bought ? dividends / bought : null,
        units,
        equilibrium_price: units ? (net / 100) / units : null,
      };
    }),
  });
});

app.get("/api/stocks/transactions", async (c) => {
  const requested = c.req.query("periodId");
  const period = requested
    ? await c.env.DB.prepare("SELECT month FROM periods WHERE id = ?").bind(Number(requested)).first<{ month: string }>()
    : null;
  const { results } = await c.env.DB.prepare(
    `SELECT t.id, t.trade_date, t.kind, t.reinvestment, t.dividend_id,
      COALESCE(t.side, CASE WHEN t.kind IN ('A','R') THEN 'buy' ELSE 'sell' END) side,
      COALESCE(t.cash_scope, CASE WHEN t.kind IN ('A','D') THEN 'external' ELSE 'internal' END) cash_scope,
      t.units, t.price_minor, t.price_scale, t.total_cents, t.net_cents, t.fee_cents, t.saveback, t.reinvestment_price,
      t.reward_date, t.reward_cents, t.reward_tax_cents, t.trade_tax_cents,
      t.currency, t.fx_to_eur, t.broker, t.source, i.id instrument_id, i.name instrument_name
     FROM stock_ledger t JOIN instruments i ON i.id = t.instrument_id
     WHERE (? IS NULL OR substr(t.trade_date, 1, 7) <= substr(?, 1, 7))
     ORDER BY t.trade_date DESC, t.id DESC`,
  ).bind(period?.month ?? null, period?.month ?? null).all();
  return c.json({ transactions: results });
});

const transactionSchema = z.object({
  tradeDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  instrumentId: z.number().int(),
  side: z.enum(["buy", "sell"]),
  cashScope: z.enum(["external", "internal"]),
  tradeTaxCents: z.number().int().nonnegative().default(0),
  feeCents: z.number().int().nonnegative().default(0),
  saveback: z.boolean().default(false),
  reinvestmentPrice: z.number().nonnegative().nullable().default(null),
  reinvestment: z.boolean().default(false),
  dividendId: z.number().int().positive().nullable().default(null),
  units: z.number().positive(),
  price: z.number().nonnegative(),
  broker: z.string().trim().max(80).nullable().optional(),
  currency: z.string().trim().toUpperCase().length(3).default("EUR"),
}).refine(item => !item.saveback || (!item.reinvestment && item.side === "buy" && item.cashScope === "external"))
  .refine(item => item.reinvestment || item.reinvestmentPrice === null)
  .refine(item => item.side !== "sell" || item.feeCents + item.tradeTaxCents <= Math.round(item.units * item.price * 100))
  .refine(item => item.reinvestment
  ? item.side === "buy" && item.cashScope === "external" && item.price === 0
  : item.dividendId === null);

async function validDividendLink(db: D1Database, item: z.infer<typeof transactionSchema>, id = 0) {
  if (item.dividendId === null) return true;
  return !!await db.prepare(
    `SELECT d.id FROM stock_dividends d WHERE d.id=? AND d.instrument_id=? AND d.payment_date<=?
     AND NOT EXISTS (SELECT 1 FROM stock_transactions WHERE dividend_id=d.id AND id<>?)`,
  ).bind(item.dividendId, item.instrumentId, item.tradeDate, id).first();
}

app.post("/api/stocks/transactions", zValidator("json", transactionSchema), async (c) => {
  const item = c.req.valid("json");
  const instrument = await c.env.DB.prepare("SELECT id FROM instruments WHERE id = ? AND category = 'stocks'")
    .bind(item.instrumentId).first();
  if (!instrument) return c.json({ error: "Activo no encontrado" }, 404);
  if (!await validDividendLink(c.env.DB, item)) return c.json({ error: "Dividendo no disponible para esta reinversión" }, 409);
  const kind = stockKind(item.side, item.cashScope);
  const sign = item.side === "sell" ? -1 : 1;
  const units = Math.abs(item.units) * sign;
  const totalCents = sign * Math.round(item.units * item.price * 100);
  const inserted = await c.env.DB.prepare(
    `INSERT INTO stock_transactions
      (trade_date, instrument_id, kind, side, cash_scope, units, price_minor, price_scale, total_cents, currency, broker, source, reinvestment, dividend_id, fee_cents, saveback, reinvestment_price, trade_tax_cents)
     VALUES (?, ?, ?, ?, ?, ?, ?, 1000000, ?, ?, ?, 'manual', ?, ?, ?, ?, ?, ?) RETURNING id`,
  ).bind(
    item.tradeDate, item.instrumentId, kind, item.side, item.cashScope, units, Math.round(item.price * 1000000),
    totalCents, item.currency, item.broker || null, Number(item.reinvestment), item.dividendId,
    item.feeCents, Number(item.saveback), item.reinvestmentPrice, item.tradeTaxCents,
  ).first<{ id: number }>();
  await refreshStockSnapshots(c.env.DB);
  return c.json(inserted, 201);
});

app.put("/api/stocks/transactions/:id", zValidator("json", transactionSchema), async (c) => {
  const id = Number(c.req.param("id"));
  const item = c.req.valid("json");
  const instrument = await c.env.DB.prepare("SELECT id FROM instruments WHERE id = ? AND category = 'stocks'")
    .bind(item.instrumentId).first();
  if (!instrument) return c.json({ error: "Activo no encontrado" }, 404);
  const existing = await c.env.DB.prepare("SELECT id FROM stock_transactions WHERE id = ?")
    .bind(id).first();
  if (!existing) return c.json({ error: "Movimiento no encontrado" }, 404);
  if (!await validDividendLink(c.env.DB, item, id)) return c.json({ error: "Dividendo no disponible para esta reinversión" }, 409);
  const kind = stockKind(item.side, item.cashScope);
  const sign = item.side === "sell" ? -1 : 1;
  const units = Math.abs(item.units) * sign;
  const totalCents = sign * Math.round(item.units * item.price * 100);
  await c.env.DB.prepare(
    `UPDATE stock_transactions SET trade_date=?, instrument_id=?, kind=?, side=?, cash_scope=?, units=?, price_minor=?,
      price_scale=1000000, total_cents=?, currency=?, broker=?, source='manual', reinvestment=?, dividend_id=?,
      fee_cents=?, saveback=?, reinvestment_price=?, trade_tax_cents=? WHERE id=?`,
  ).bind(
    item.tradeDate, item.instrumentId, kind, item.side, item.cashScope, units, Math.round(item.price * 1000000),
    totalCents, item.currency, item.broker || null, Number(item.reinvestment), item.dividendId,
    item.feeCents, Number(item.saveback), item.reinvestmentPrice, item.tradeTaxCents, id,
  ).run();
  await refreshStockSnapshots(c.env.DB);
  return c.json({ ok: true });
});

app.delete("/api/stocks/transactions/:id", async (c) => {
  const id = Number(c.req.param("id"));
  if (!Number.isSafeInteger(id) || id < 1) return c.json({ error: "Movimiento no válido" }, 400);
  const db = c.env.DB;
  const existing = await db.prepare("SELECT id FROM stock_transactions WHERE id=?").bind(id).first();
  if (!existing) return c.json({ error: "Movimiento no encontrado" }, 404);
  await refreshStockSnapshots(db, [
    db.prepare("DELETE FROM stock_transactions WHERE id=?").bind(id),
  ]);
  return c.json({ ok: true });
});

app.get("/api/stocks/dividends", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT d.*, i.name instrument_name,
      (SELECT id FROM stock_transactions WHERE dividend_id=d.id) reinvestment_id,
      (SELECT COALESCE(SUM(t.net_cents),0) FROM stock_ledger t
       WHERE t.instrument_id=d.instrument_id AND t.trade_date <= d.payment_date) invested_at_payment_cents
     FROM stock_dividends d JOIN instruments i ON i.id=d.instrument_id
     ORDER BY d.payment_date DESC, d.id DESC`,
  ).all();
  return c.json({ dividends: results });
});

const dividendSchema = z.object({
  withholdingCents: z.number().int().nonnegative().default(0),
  paymentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), instrumentId: z.number().int(),
  amount: z.number().positive().optional(), currency: z.string().trim().toUpperCase().length(3),
  perShare: z.number().positive().optional(), fxToEur: z.number().positive().optional(),
  note: z.string().trim().max(200).nullable().optional(),
}).refine((item) => item.amount !== undefined || item.perShare !== undefined, {
  message: "Introduce el importe por acción o el importe bruto",
});

async function dividendAmounts(db: D1Database, item: z.infer<typeof dividendSchema>) {
  const position = await db.prepare(
    `SELECT COALESCE(SUM(units), 0) units
     FROM stock_transactions
     WHERE instrument_id = ? AND (trade_date < ? OR (trade_date = ? AND reinvestment = 0))`,
  ).bind(item.instrumentId, item.paymentDate, item.paymentDate).first<{ units: number }>();
  const units = Number(position?.units || 0);
  if (units <= 0.00000001) {
    throw new Error("No había acciones de este activo en la fecha de pago");
  }
  const amount = item.amount ?? item.perShare! * units;
  const perShare = item.perShare ?? amount / units;
  let fxToEur = item.fxToEur ?? 1;
  if (item.currency !== "EUR" && item.fxToEur === undefined) {
    const response = await fetch(`https://api.frankfurter.app/${item.paymentDate}?from=${item.currency}&to=EUR`);
    if (!response.ok) throw new Error(`No se pudo obtener el cambio ${item.currency}/EUR; introdúcelo manualmente`);
    const payload = await response.json() as { rates?: { EUR?: number } };
    if (!payload.rates?.EUR) throw new Error(`Cambio ${item.currency}/EUR no disponible`);
    fxToEur = payload.rates.EUR;
  }
  const amountEurCents = Math.round(amount * fxToEur * 100) - item.withholdingCents;
  if (amountEurCents < 0) throw new Error("La retención supera el dividendo bruto");
  return { amount, perShare, units, fxToEur, amountEurCents };
}

app.post("/api/stocks/dividends", zValidator("json", dividendSchema), async (c) => {
  const item = c.req.valid("json");
  const instrument = await c.env.DB.prepare("SELECT id FROM instruments WHERE id = ? AND category = 'stocks'")
    .bind(item.instrumentId).first();
  if (!instrument) return c.json({ error: "Activo no encontrado" }, 404);
  let calculated: Awaited<ReturnType<typeof dividendAmounts>>;
  try {
    calculated = await dividendAmounts(c.env.DB, item);
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : "No se pudo calcular el cambio" }, 422);
  }
  const inserted = await c.env.DB.prepare(
    `INSERT INTO stock_dividends
      (payment_date,instrument_id,gross_minor,amount_scale,currency,fx_to_eur,amount_eur_cents,note,source,per_share_minor,per_share_scale,withholding_cents)
     VALUES (?,?,?,10000,?,?,?,?,'manual',?,1000000,?) RETURNING id`,
  ).bind(item.paymentDate, item.instrumentId, Math.round(calculated.amount * 10000), item.currency, calculated.fxToEur,
    calculated.amountEurCents, item.note || null, Math.round(calculated.perShare * 1000000), item.withholdingCents)
    .first<{ id: number }>();
  return c.json({ ...inserted, ...calculated }, 201);
});

app.put("/api/stocks/dividends/:id", zValidator("json", dividendSchema), async (c) => {
  const id = Number(c.req.param("id"));
  const item = c.req.valid("json");
  const [instrument, existing] = await Promise.all([
    c.env.DB.prepare("SELECT id FROM instruments WHERE id = ? AND category = 'stocks'").bind(item.instrumentId).first(),
    c.env.DB.prepare("SELECT id FROM stock_dividends WHERE id = ?").bind(id).first(),
  ]);
  if (!instrument) return c.json({ error: "Activo no encontrado" }, 404);
  if (!existing) return c.json({ error: "Dividendo no encontrado" }, 404);
  const incompatible = await c.env.DB.prepare(
    "SELECT id FROM stock_transactions WHERE dividend_id=? AND (instrument_id<>? OR trade_date<?)",
  ).bind(id, item.instrumentId, item.paymentDate).first();
  if (incompatible) return c.json({ error: "Desvincula primero la reinversión del dividendo" }, 409);
  let calculated: Awaited<ReturnType<typeof dividendAmounts>>;
  try {
    calculated = await dividendAmounts(c.env.DB, item);
  } catch (error) {
    return c.json({ error: error instanceof Error ? error.message : "No se pudo calcular el cambio" }, 422);
  }
  await c.env.DB.prepare(
    `UPDATE stock_dividends SET payment_date=?, instrument_id=?, gross_minor=?, amount_scale=10000,
      currency=?, fx_to_eur=?, amount_eur_cents=?, note=?, source='manual', per_share_minor=?, per_share_scale=1000000, withholding_cents=?
     WHERE id=?`,
  ).bind(
    item.paymentDate, item.instrumentId, Math.round(calculated.amount * 10000), item.currency,
    calculated.fxToEur, calculated.amountEurCents, item.note || null,
    Math.round(calculated.perShare * 1000000), item.withholdingCents, id,
  ).run();
  return c.json({ ok: true, ...calculated });
});

app.delete("/api/stocks/dividends/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const existing = await c.env.DB.prepare("SELECT id FROM stock_dividends WHERE id = ?").bind(id).first();
  if (!existing) return c.json({ error: "Dividendo no encontrado" }, 404);
  await c.env.DB.prepare("DELETE FROM stock_dividends WHERE id = ?").bind(id).run();
  return c.json({ ok: true });
});

const instrumentSchema = z.object({
  category: z.enum(["liberty", "stocks", "pension"]),
  name: z.string().min(1).max(160),
  isin: z.string().trim().toUpperCase().max(12).nullable().optional(),
  ticker: z.string().trim().max(32).nullable().optional(),
  referenceSymbol: z.string().trim().max(32).nullable().optional(),
  currency: z.string().trim().toUpperCase().length(3).default("EUR"),
  active: z.boolean().optional(),
});

app.post("/api/instruments", zValidator("json", instrumentSchema), async (c) => {
  const data = c.req.valid("json");
  const inserted = await c.env.DB.prepare(
    `INSERT INTO instruments (category, name, isin, ticker, reference_symbol, currency, sort_order)
     VALUES (?, ?, ?, ?, ?, ?, COALESCE((SELECT MAX(sort_order) + 10 FROM instruments WHERE category = ?), 10))
     RETURNING id, category, name, isin, ticker, reference_symbol, currency`,
  ).bind(data.category, data.name, data.isin || null, data.ticker || null,
    data.referenceSymbol || null, data.currency, data.category).first();
  return c.json(inserted, 201);
});

app.patch("/api/instruments/:id", zValidator("json", instrumentSchema.partial()), async (c) => {
  const id = Number(c.req.param("id"));
  const data = c.req.valid("json");
  const current = await c.env.DB.prepare("SELECT * FROM instruments WHERE id = ?").bind(id).first<Record<string, unknown>>();
  if (!current) return c.json({ error: "Instrumento no encontrado" }, 404);
  await c.env.DB.prepare(
    "UPDATE instruments SET name = ?, isin = ?, ticker = ?, reference_symbol = ?, currency = ?, active = ? WHERE id = ?",
  ).bind(data.name ?? current.name, data.isin ?? current.isin, data.ticker ?? current.ticker,
    data.referenceSymbol ?? current.reference_symbol, data.currency ?? current.currency,
    data.active === undefined ? current.active : Number(data.active), id).run();
  return c.json({ ok: true });
});

app.get("/api/markets", async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT r.*, q.quoted_at, q.price_minor, q.price_scale, q.price_currency, q.fx_to_eur, q.price_eur_minor, q.source
     FROM market_references r LEFT JOIN market_reference_quotes q ON q.id =
       (SELECT id FROM market_reference_quotes WHERE reference_id=r.id ORDER BY quoted_at DESC LIMIT 1)
     WHERE r.active=1 ORDER BY r.sort_order, r.name`,
  ).all();
  return c.json({ references: results });
});

const marketSchema = z.object({ name: z.string().trim().min(1).max(160), ticker: z.string().trim().max(32).nullable().optional(), referenceSymbol: z.string().trim().max(32).nullable().optional(), isin: z.string().trim().toUpperCase().max(12).nullable().optional(), currency: z.string().trim().toUpperCase().length(3).default("EUR") });
app.post("/api/markets", zValidator("json", marketSchema), async (c) => {
  const item = c.req.valid("json");
  const inserted = await c.env.DB.prepare(
    `INSERT INTO market_references (name,ticker,reference_symbol,isin,currency,sort_order)
     VALUES (?,?,?,?,?,COALESCE((SELECT MAX(sort_order)+10 FROM market_references),10)) RETURNING id`,
  ).bind(item.name, item.ticker || null, item.referenceSymbol || null, item.isin || null, item.currency).first();
  return c.json(inserted, 201);
});

app.patch("/api/markets/:id", zValidator("json", marketSchema.partial()), async (c) => {
  const id = Number(c.req.param("id")); const item = c.req.valid("json");
  const current = await c.env.DB.prepare("SELECT * FROM market_references WHERE id=?").bind(id).first<Record<string, unknown>>();
  if (!current) return c.json({ error: "Referencia no encontrada" }, 404);
  await c.env.DB.prepare("UPDATE market_references SET name=?,ticker=?,reference_symbol=?,isin=?,currency=? WHERE id=?")
    .bind(item.name ?? current.name, item.ticker ?? current.ticker, item.referenceSymbol ?? current.reference_symbol,
      item.isin ?? current.isin, item.currency ?? current.currency, id).run();
  return c.json({ ok: true });
});

app.post("/api/markets/refresh", async (c) => {
  const { results } = await c.env.DB.prepare("SELECT * FROM market_references WHERE active=1 ORDER BY sort_order").all<Record<string, unknown>>();
  const quotes = await Promise.all(results.map(async (item) => {
    try {
      const quote = await fetchQuote(item);
      await c.env.DB.prepare(
        `INSERT OR IGNORE INTO market_reference_quotes
          (reference_id,quoted_at,price_minor,price_scale,price_currency,fx_to_eur,price_eur_minor,source)
         VALUES (?,?,?,10000,?,?,?,?)`,
      ).bind(item.id, quote.quotedAt, Math.round(quote.price * 10000), quote.currency, quote.fxToEur,
        Math.round(quote.priceEur * 10000), quote.source).run();
      return { referenceId: item.id, quote };
    } catch (error) {
      return { referenceId: item.id, error: error instanceof Error ? error.message : "Cotización no disponible" };
    }
  }));
  return c.json({ quotes });
});

app.post(
  "/api/quotes/preview",
  zValidator("json", z.object({ periodId: z.number().int(), category: z.enum(["liberty", "stocks"]) })),
  async (c) => {
    const { periodId, category } = c.req.valid("json");
    const { results } = await c.env.DB.prepare(
      `SELECT i.id, i.name, i.isin, i.ticker, i.reference_symbol, i.currency, COALESCE(h.units, 0) units
       FROM instruments i LEFT JOIN holdings h ON h.instrument_id = i.id AND h.period_id = ?
       WHERE i.category = ? AND i.active = 1 ORDER BY i.sort_order`,
    ).bind(periodId, category).all<Record<string, unknown>>();
    const quotes = await Promise.all(results.map(async (row) => {
      try {
        return { instrumentId: row.id, units: row.units, quote: await fetchQuote(row) };
      } catch (error) {
        return { instrumentId: row.id, units: row.units, error: error instanceof Error ? error.message : "Cotización no disponible" };
      }
    }));
    return c.json({ quotes });
  },
);

const holdingSchema = z.object({
  instrumentId: z.number().int(),
  units: z.number(),
  averageCostCents: z.number().int().nullable().optional(),
  investedCents: z.number().int().nullable().optional(),
  withdrawnCents: z.number().int().default(0),
  price: z.number().nonnegative(),
  priceCurrency: z.string().length(3),
  fxToEur: z.number().positive(),
  priceEur: z.number().nonnegative(),
  quoteSource: z.string().max(80),
  quotedAt: z.string(),
});

app.put(
  "/api/periods/:id/holdings",
  zValidator("json", z.object({ category: z.enum(["liberty", "stocks"]), items: z.array(holdingSchema) })),
  async (c) => {
    const periodId = Number(c.req.param("id"));
    const { category, items } = c.req.valid("json");
    if (category === "stocks") {
      const period = await c.env.DB.prepare("SELECT status FROM periods WHERE id = ?").bind(periodId).first<{ status: string }>();
      if (!period) return c.json({ error: "Mes no encontrado" }, 404);
      if (period.status === "closed") {
        return c.json({ error: "Este cierre histórico de Bolsa ya está guardado y no puede sobrescribirse" }, 409);
      }
      const locked = await c.env.DB.prepare(
        `SELECT 1 locked FROM holdings h JOIN instruments i ON i.id = h.instrument_id
         WHERE h.period_id = ? AND i.category = 'stocks' AND h.is_locked = 1 LIMIT 1`,
      ).bind(periodId).first();
      if (locked) return c.json({ error: "Este cierre de Bolsa ya está guardado y no puede sobrescribirse" }, 409);
    }
    const allowed = await c.env.DB.prepare("SELECT id FROM instruments WHERE category = ?").bind(category).all<{ id: number }>();
    const ids = new Set(allowed.results.map((item) => item.id));
    if (items.some((item) => !ids.has(item.instrumentId))) return c.json({ error: "Instrumento fuera de categoría" }, 400);
    const stockBalances = category === "stocks"
      ? await c.env.DB.prepare(
          `SELECT t.instrument_id, COALESCE(SUM(t.units), 0) units
           FROM stock_ledger t JOIN periods selected ON selected.id = ?
           WHERE substr(t.trade_date, 1, 7) <= substr(selected.month, 1, 7)
           GROUP BY t.instrument_id`,
        ).bind(periodId).all<{ instrument_id: number; units: number }>()
      : null;
    const unitsByInstrument = new Map(
      (stockBalances?.results ?? []).map((row) => [row.instrument_id, Number(row.units || 0)]),
    );
    if (category === "stocks") {
      await c.env.DB.prepare(
        `UPDATE holdings SET units = 0, market_value_cents = 0, updated_at = CURRENT_TIMESTAMP
         WHERE period_id = ? AND instrument_id IN (SELECT id FROM instruments WHERE category = 'stocks')`,
      ).bind(periodId).run();
    }
    const statements = items.map((item) => {
      const units = category === "stocks"
        ? Number(unitsByInstrument.get(item.instrumentId) || 0)
        : item.units;
      const marketValueCents = Math.round(units * item.priceEur * 100);
      return c.env.DB.prepare(
        `INSERT INTO holdings
          (period_id, instrument_id, units, average_cost_cents, invested_cents, withdrawn_cents,
           price_minor, price_scale, price_currency, fx_to_eur, price_eur_minor, market_value_cents, quote_source, quoted_at, is_locked)
         VALUES (?, ?, ?, ?, ?, ?, ?, 10000, ?, ?, ?, ?, ?, ?, ?)
         ON CONFLICT(period_id, instrument_id) DO UPDATE SET
           units=excluded.units, average_cost_cents=excluded.average_cost_cents, invested_cents=excluded.invested_cents,
           withdrawn_cents=excluded.withdrawn_cents, price_minor=excluded.price_minor, price_scale=excluded.price_scale,
           price_currency=excluded.price_currency, fx_to_eur=excluded.fx_to_eur, price_eur_minor=excluded.price_eur_minor,
           market_value_cents=excluded.market_value_cents, quote_source=excluded.quote_source, quoted_at=excluded.quoted_at,
           is_locked=excluded.is_locked,
           updated_at=CURRENT_TIMESTAMP`,
      ).bind(
        periodId, item.instrumentId, units, item.averageCostCents ?? null, item.investedCents ?? null,
        item.withdrawnCents, Math.round(item.price * 10000), item.priceCurrency, item.fxToEur,
        Math.round(item.priceEur * 10000), marketValueCents, item.quoteSource, item.quotedAt,
        category === "stocks" ? 1 : 0,
      );
    });
    if (statements.length) await c.env.DB.batch(statements);
    const total = await c.env.DB.prepare(
      `SELECT COALESCE(SUM(h.market_value_cents), 0) total FROM holdings h
       JOIN instruments i ON i.id = h.instrument_id WHERE h.period_id = ? AND i.category = ?`,
    ).bind(periodId, category).first<{ total: number }>();
    if (category === "stocks") {
      await refreshStockSnapshots(c.env.DB);
    } else {
      await c.env.DB.prepare("UPDATE summary_snapshots SET liberty_cents = ?, updated_at = CURRENT_TIMESTAMP WHERE period_id = ?")
        .bind(total?.total ?? 0, periodId).run();
      await recomputeSummary(c.env.DB, periodId);
    }
    const savedTotal = category === "stocks"
      ? await c.env.DB.prepare("SELECT stocks_cents total FROM summary_snapshots WHERE period_id = ?").bind(periodId).first<{ total: number }>()
      : total;
    return c.json({ ok: true, totalCents: savedTotal?.total ?? 0 });
  },
);

app.put(
  "/api/periods/:id/pension",
  zValidator("json", z.object({ employerCents: z.number().int(), personalCents: z.number().int(), currentValueCents: z.number().int() })),
  async (c) => {
    const periodId = Number(c.req.param("id"));
    const item = c.req.valid("json");
    const previous = await c.env.DB.prepare(
      `SELECT pe.cumulative_contributions_cents total FROM pension_entries pe JOIN periods p ON p.id = pe.period_id
       WHERE p.month < (SELECT month FROM periods WHERE id = ?) ORDER BY p.month DESC LIMIT 1`,
    ).bind(periodId).first<{ total: number }>();
    const cumulative = (previous?.total ?? 0) + item.employerCents + item.personalCents;
    await c.env.DB.prepare(
      `INSERT INTO pension_entries (period_id, employer_cents, personal_cents, current_value_cents, cumulative_contributions_cents)
       VALUES (?, ?, ?, ?, ?) ON CONFLICT(period_id) DO UPDATE SET employer_cents=excluded.employer_cents,
       personal_cents=excluded.personal_cents, current_value_cents=excluded.current_value_cents,
       cumulative_contributions_cents=excluded.cumulative_contributions_cents`,
    ).bind(periodId, item.employerCents, item.personalCents, item.currentValueCents, cumulative).run();
    await c.env.DB.prepare("UPDATE summary_snapshots SET pension_cents = ? WHERE period_id = ?")
      .bind(item.currentValueCents, periodId).run();
    await recomputeSummary(c.env.DB, periodId);
    return c.json({ ok: true, cumulativeContributionsCents: cumulative });
  },
);

app.post("/api/periods/:id/close", async (c) => {
  const id = Number(c.req.param("id"));
  await recomputeSummary(c.env.DB, id);
  await c.env.DB.prepare("UPDATE periods SET status = 'closed', closed_at = CURRENT_TIMESTAMP WHERE id = ?").bind(id).run();
  return c.json({ ok: true });
});

async function recomputeSummary(db: D1Database, periodId: number) {
  await db.prepare(
    `UPDATE summary_snapshots SET total_cents =
      COALESCE(current_account_cents, 0) + COALESCE(savings_account_cents, 0) + COALESCE(pias_cents, 0) +
      COALESCE(liberty_cents, 0) + COALESCE(pension_cents, 0) + COALESCE(stocks_cents, 0),
      updated_at = CURRENT_TIMESTAMP WHERE period_id = ?`,
  ).bind(periodId).run();
}

async function fetchQuote(instrument: Record<string, unknown>): Promise<Quote> {
  const lookupKey = String(instrument.ticker || instrument.isin || instrument.reference_symbol || instrument.name);
  const headers = { "user-agent": "Mozilla/5.0 CuentasYAhorro/1.0", accept: "application/json" };
  let symbol = String(instrument.ticker || "");
  let resolvedName = String(instrument.name);
  type Meta = { regularMarketPrice?: number; currency?: string };
  const chart = async (candidate: string): Promise<Meta | null> => {
    const response = await fetch(`https://query1.finance.yahoo.com/v8/finance/chart/${encodeURIComponent(candidate)}?interval=1d&range=5d`, { headers });
    if (!response.ok) return null;
    const payload = await response.json() as { chart?: { result?: Array<{ meta?: Meta }> } };
    const meta = payload.chart?.result?.[0]?.meta;
    return meta?.regularMarketPrice && meta.currency ? meta : null;
  };

  let meta = symbol ? await chart(symbol) : null;
  if (!meta) {
    const queries = [...new Set([instrument.isin, instrument.reference_symbol, instrument.name].filter(Boolean).map(String))];
    for (const query of queries) {
      const search = await fetch(`https://query2.finance.yahoo.com/v1/finance/search?q=${encodeURIComponent(query)}&quotesCount=8&newsCount=0`, { headers });
      if (!search.ok) continue;
      const payload = await search.json() as { quotes?: Array<{ symbol?: string; shortname?: string; longname?: string; quoteType?: string }> };
      for (const match of payload.quotes || []) {
        if (!match.symbol || match.quoteType === "OPTION") continue;
        const candidate = await chart(match.symbol);
        if (!candidate) continue;
        symbol = match.symbol;
        meta = candidate;
        resolvedName = match.longname || match.shortname || resolvedName;
        break;
      }
      if (meta) break;
    }
  }
  if (!meta?.regularMarketPrice || !meta.currency || !symbol) throw new Error(`Sin cotización para ${lookupKey}`);
  const currency = meta.currency.toUpperCase();
  let fxToEur = 1;
  if (currency !== "EUR") {
    const fx = await fetch(`https://api.frankfurter.app/latest?from=${currency}&to=EUR`);
    if (!fx.ok) throw new Error(`No se pudo convertir ${currency} a EUR`);
    const fxPayload = await fx.json() as { rates?: { EUR?: number } };
    if (!fxPayload.rates?.EUR) throw new Error(`Cambio ${currency}/EUR no disponible`);
    fxToEur = fxPayload.rates.EUR;
  }
  return {
    lookupKey,
    symbol,
    name: resolvedName,
    price: meta.regularMarketPrice,
    currency,
    fxToEur,
    priceEur: meta.regularMarketPrice * fxToEur,
    source: "Yahoo Finance + Frankfurter/ECB",
    quotedAt: new Date().toISOString(),
  };
}

app.onError((error, c) => {
  console.error(error);
  return c.json({ error: error.message || "Error interno" }, 500);
});

app.notFound(() => jsonError("Ruta no encontrada", 404));

const worker: ExportedHandler<Env> = {
  async fetch(request, env, executionContext) {
    const url = new URL(request.url);
    const prefix = "/cuentasyahorro";
    if (url.pathname === prefix) {
      url.pathname = `${prefix}/`;
      return Response.redirect(url.toString(), 308);
    }
    if (url.pathname.startsWith(`${prefix}/`)) {
      url.pathname = url.pathname.slice(prefix.length) || "/";
      const rewritten = new Request(url.toString(), request);
      if (url.pathname === "/api" || url.pathname.startsWith("/api/")) {
        return app.fetch(rewritten, env, executionContext);
      }
      return env.ASSETS.fetch(rewritten);
    }
    return app.fetch(request, env, executionContext);
  },
};

export default worker;
