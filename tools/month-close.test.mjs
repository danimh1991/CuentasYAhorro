import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import worker from "../src/worker.ts";

function setup() {
  const db = new DatabaseSync(":memory:");
  for (const file of readdirSync("migrations").sort()) {
    db.exec(readFileSync("migrations/" + file, "utf8"));
  }
  const DB = {
    prepare(sql) {
      const statement = db.prepare(sql);
      return {
        all: () => ({ results: statement.all() }),
        run: () => statement.run(),
        bind: (...params) => ({
          all: () => ({ results: statement.all(...params) }),
          first: () => statement.get(...params),
          run: () => statement.run(...params),
        }),
      };
    },
    batch(statements) {
      db.exec("BEGIN");
      try {
        statements.forEach(s => s.run());
        db.exec("COMMIT");
      } catch (error) {
        db.exec("ROLLBACK");
        throw error;
      }
    },
  };
  return { db, DB };
}

test("Crear enero cierra diciembre una sola vez y conserva sus datos", async () => {
  const { db, DB } = setup();
  const create = async month => {
    const response = await worker.fetch(new Request("https://local.test/api/periods", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ month, copyPrevious: true }),
    }), { DB }, {});
    assert.ok(response.ok);
    return response.json();
  };
  const dec = await create("2026-12-01");
  db.prepare("UPDATE periods SET closed_at = '2026-12-16' WHERE id = ?").run(dec.id);
  db.prepare("UPDATE summary_snapshots SET current_account_cents = 1200, savings_account_cents = 3400, total_cents = 4600 WHERE period_id = ?").run(dec.id);
  const jan = await create("2027-01-01");
  assert.equal(jan.copiedFrom, dec.id);
  assert.equal((await create("2027-01-01")).created, false);
  const rows = db.prepare(`SELECT status, closed_at, current_account_cents, savings_account_cents, total_cents
    FROM periods JOIN summary_snapshots ON id = period_id ORDER BY month`).all();
  assert.deepEqual(rows.map(row => Object.values(row)), [
    ["closed", "2026-12-16", 1200, 3400, 4600],
    ["draft", null, 1200, 3400, 4600],
  ]);
  db.close();
});

test("Reinvertir suma unidades sin duplicar el dividendo ni cambiar el cierre anterior", async () => {
  const { db, DB } = setup();
  const { id } = db.prepare("SELECT id FROM instruments WHERE category='stocks' LIMIT 1").get();
  db.exec(`
    INSERT INTO periods (id,month) VALUES (1,'2026-11-01'),(2,'2026-12-01');
    INSERT INTO summary_snapshots(period_id) VALUES (1),(2);
    INSERT INTO holdings(period_id,instrument_id,price_eur_minor) VALUES (1,${id},1000000),(2,${id},1000000);
    INSERT INTO stock_dividends(id,payment_date,instrument_id,gross_minor,amount_eur_cents)
      VALUES (1,'2026-11-30',${id},1000,1000);
  `);
  const request = (path, body, method = body ? "POST" : "GET") =>
    worker.fetch(new Request("https://local.test/api/stocks/" + path, {
      method, headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }), { DB }, {});
  const buy = { instrumentId: id, tradeDate: "2026-11-01", units: 1, price: 100, side: "buy", cashScope: "external" };
  assert.equal((await request("transactions", buy)).status, 201);
  const reinvest = { ...buy, tradeDate: "2026-12-02", reinvestment: true, dividendId: 1, units: 0.1, price: 0 };
  for (const invalid of [{ price: 10 }, { side: "sell" }, { cashScope: "internal" }]) {
    assert.equal((await request("transactions", { ...reinvest, ...invalid })).status, 400);
  }
  const before = await (await request("dividends")).json();
  assert.equal(before.dividends[0].reinvestment_id, null);
  const created = await request("transactions", reinvest);
  assert.equal(created.status, 201);
  const movementId = (await created.json()).id;
  const path = "transactions/" + movementId;
  assert.equal((await (await request("dividends")).json()).dividends[0].reinvestment_id, movementId);
  assert.equal((await request("transactions", reinvest)).status, 409);
  const overview = await (await request("overview?periodId=2")).json();
  const stock = overview.items.find(row => row.id === id);
  assert.equal(stock.units, 1.1);
  assert.equal(stock.external_contributed_cents, 10000);
  assert.equal(stock.reinvested_cents, 1000);
  assert.equal(stock.result_cents, 1000);
  assert.equal(overview.cashBalanceCents, 0);
  const history = await (await request("returns-history?periodId=2")).json();
  assert.deepEqual(history.points.map(row => row.result_cents), [1000, 1000]);
  assert.equal((await request(path, { ...reinvest, dividendId: null }, "PUT")).status, 200);
  const { transactions } = await (await request("transactions")).json();
  assert.equal(transactions[0].reinvestment, 1);
  assert.equal(transactions[0].dividend_id, null);
  const cash = await (await request("returns-history?periodId=2")).json();
  assert.deepEqual(cash.points.map(row => row.reinvested_cents), [0, 0]);
  assert.deepEqual(cash.points.map(row => row.result_cents), [1000, 2000]);
  assert.equal((await request(path, { ...reinvest, reinvestment: false, dividendId: null }, "PUT")).status, 200);
  assert.equal((await (await request("transactions")).json()).transactions[0].reinvestment, 0);
  assert.equal((await request(path, reinvest, "PUT")).status, 200);
  assert.equal((await request(path, undefined, "DELETE")).status, 200);
  assert.equal((await request(path, undefined, "DELETE")).status, 404);
  const restored = await (await request("dividends")).json();
  assert.equal(restored.dividends[0].reinvestment_id, null);
  const remaining = await (await request("overview?periodId=2")).json();
  assert.equal(remaining.items.find(row => row.id === id).units, 1);
  const after = await (await request("returns-history?periodId=2")).json();
  assert.deepEqual(after.points.map(row => row.market_value_cents), [10000, 10000]);
  assert.deepEqual(after.points.map(row => row.result_cents), [1000, 1000]);
  db.close();
});

test("Los gastos se descuentan una vez en operaciones externas, internas y dividendos", async () => {
  const { db, DB } = setup();
  const { id } = db.prepare("SELECT id FROM instruments WHERE category='stocks' LIMIT 1").get();
  db.exec(`
    INSERT INTO periods (id,month) VALUES (1,'2026-11-01'),(2,'2026-12-01');
    INSERT INTO summary_snapshots(period_id) VALUES (1),(2);
    INSERT INTO holdings(period_id,instrument_id,price_eur_minor) VALUES (2,${id},1000000);
  `);
  async function call(path, body, method = body ? "POST" : "GET", expected = 200) {
    const response = await worker.fetch(new Request("https://local.test/api/stocks/" + path, {
      method, headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }), { DB }, {});
    const result = await response.json();
    assert.equal(response.status, expected, JSON.stringify(result));
    return result;
  }
  const base = { instrumentId:id, tradeDate:"2026-11-02", units:4, price:100, feeCents:100, side:"buy", cashScope:"external" };
  const buy = await call("transactions", base, "POST", 201);
  await call("transactions", { ...base, feeCents:-1 }, "POST", 400);
  await call("transactions", { ...base, feeCents:0.1 }, "POST", 400);
  await call("transactions", { ...base, side:"sell", feeCents:40001 }, "POST", 400);
  const dec = { ...base, tradeDate:"2026-12-02", units:1 };
  await call("transactions", { ...dec, side:"sell" }, "POST", 201);
  await call("transactions", { ...dec, side:"sell", cashScope:"internal" }, "POST", 201);
  await call("transactions", { ...dec, cashScope:"internal" }, "POST", 201);
  const dividend = { instrumentId:id, paymentDate:"2026-12-04", amount:10, currency:"EUR", withholdingCents:200 };
  const d = await call("dividends", dividend, "POST", 201);
  assert.equal(d.amountEurCents, 800);
  await call("dividends/"+d.id, { ...dividend, withholdingCents:300 }, "PUT");
  const overview = await call("overview?periodId=2");
  const stock = overview.items.find(row => row.id === id);
  assert.equal(stock.buy_fees_cents, 200);
  assert.equal(stock.sell_fees_cents, 200);
  assert.equal(stock.external_contributed_cents, 40100);
  assert.equal(stock.external_withdrawn_cents, 9900);
  assert.equal(stock.result_cents, 300);
  assert.equal(overview.cashBalanceCents, -200);
  const history = await call("returns-history?periodId=2");
  assert.deepEqual(history.points.map(row => row.result_cents), [300]);
  await call("transactions/"+buy.id, { ...base, feeCents:150 }, "PUT");
  await call("transactions", { ...dec, saveback:true, units:0.1, feeCents:0 }, "POST", 201);
  const updated = (await call("overview?periodId=2")).items.find(row => row.id===id);
  assert.equal(updated.external_contributed_cents,40150);
  assert.equal(updated.execution_cents,51000);
  assert.equal(updated.result_cents,1250);
  db.close();
});
