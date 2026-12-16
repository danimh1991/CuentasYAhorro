import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync, readdirSync } from "node:fs";
import worker from "../src/worker.ts";

test("Crear enero cierra diciembre una sola vez y conserva sus datos", async () => {
  const db = new DatabaseSync(":memory:");
  for (const file of readdirSync("migrations").sort()) {
    db.exec(readFileSync("migrations/" + file, "utf8"));
  }
  const DB = {
    prepare(sql) {
      const statement = db.prepare(sql);
      return {
        bind: (...params) => ({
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
