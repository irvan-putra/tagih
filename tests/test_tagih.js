/* Unit tests for web/tagih.js core logic. Plain node, no dependencies:
   node tests/test_tagih.js */
"use strict";
const assert = require("assert");
const C = require("../web/tagih.js");

let passed = 0;
function t(name, fn) {
  fn();
  passed++;
  console.log("ok - " + name);
}

function inv(over) {
  return C.normInvoice(Object.assign({
    id: "inv-test-1",
    number: "2026-001",
    client: "PT Uji",
    currency: "IDR",
    issued: "2026-11-01",
    due: "2026-11-15",
    items: [
      { desc: "Kerja desain", qty: 2, price_minor: 1000000 },
      { desc: "Revisi", qty: 1, price_minor: 500000 }
    ],
    payments: []
  }, over || {}));
}

t("totals: line items sum, zero payments", () => {
  const r = C.totals(inv());
  assert.strictEqual(r.total, 2500000);
  assert.strictEqual(r.paid, 0);
  assert.strictEqual(r.outstanding, 2500000);
});

t("totals: fractional qty rounds to minor units", () => {
  const i = inv({ currency: "USD", items: [{ desc: "Jam kerja", qty: 1.5, price_minor: 9999 }] });
  assert.strictEqual(C.totals(i).total, Math.round(1.5 * 9999));
});

t("status: draft when not sent", () => {
  const s = C.statusOf(inv({ sent: false }), "2026-11-10");
  assert.strictEqual(s.status, "draft");
  assert.strictEqual(s.overdue, false);
});

t("status: sent, then partial, then paid", () => {
  const i = inv({ sent: true });
  assert.strictEqual(C.statusOf(i, "2026-11-10").status, "sent");
  i.payments.push(C.normPayment({ date: "2026-11-05", amount_minor: 1000000, note: "DP" }));
  assert.strictEqual(C.statusOf(i, "2026-11-10").status, "partial");
  assert.strictEqual(C.totals(i).outstanding, 1500000);
  i.payments.push(C.normPayment({ date: "2026-11-12", amount_minor: 1500000, note: "" }));
  const s = C.statusOf(i, "2026-11-20");
  assert.strictEqual(s.status, "paid");
  assert.strictEqual(s.overdue, false); // paid invoices are never overdue
});

t("status: overdue counts whole days late", () => {
  const i = inv({ sent: true });
  const s = C.statusOf(i, "2026-11-20");
  assert.strictEqual(s.overdue, true);
  assert.strictEqual(s.daysLate, 5);
});

t("status: partial and overdue at once", () => {
  const i = inv({ sent: true });
  i.payments.push(C.normPayment({ date: "2026-11-05", amount_minor: 100 }));
  const s = C.statusOf(i, "2026-11-20");
  assert.strictEqual(s.status, "partial");
  assert.strictEqual(s.overdue, true);
});

t("money: IDR formats with Indonesian grouping, no decimals", () => {
  // Intl renders the IDR symbol with a non-breaking space (U+00A0).
  assert.strictEqual(C.formatMoney(2500000, "IDR"), "Rp\u00a02.500.000");
});

t("money: USD keeps two decimals", () => {
  assert.strictEqual(C.formatMoney(123456, "USD"), "$1,234.56");
});

t("toMinor respects currency decimals", () => {
  assert.strictEqual(C.toMinor("12.34", "USD"), 1234);
  assert.strictEqual(C.toMinor("1500000", "IDR"), 1500000);
  assert.strictEqual(C.toMinor("abc", "IDR"), 0);
});

t("nextInvoiceNumber: per-year counter, zero padded", () => {
  const list = [inv({ number: "2026-007" }), inv({ number: "2026-042" }), inv({ number: "2025-099" })];
  assert.strictEqual(C.nextInvoiceNumber(list, 2026), "2026-043");
  assert.strictEqual(C.nextInvoiceNumber([], 2027), "2027-001");
});

t("sort: unpaid by due date first, paid at the bottom", () => {
  const late = inv({ id: "a", number: "2026-001", due: "2026-11-10", sent: true });
  const soon = inv({ id: "b", number: "2026-002", due: "2026-11-30", sent: true });
  const paid = inv({ id: "c", number: "2026-003", due: "2026-11-01", sent: true });
  paid.payments.push(C.normPayment({ date: "2026-11-02", amount_minor: 2500000 }));
  const sorted = C.sortForList([paid, soon, late], "2026-11-20");
  assert.deepStrictEqual(sorted.map(i => i.id), ["a", "b", "c"]);
});

t("exportJSON round-trips through parseImport", () => {
  const store = C.emptyStore();
  store.invoices.push(inv());
  const back = C.parseImport(C.exportJSON(store));
  assert.strictEqual(back.invoices.length, 1);
  assert.strictEqual(back.invoices[0].client, "PT Uji");
  assert.strictEqual(C.totals(back.invoices[0]).total, 2500000);
});

t("parseImport rejects non-JSON and non-backup JSON", () => {
  assert.throws(() => C.parseImport("not json {"), /not valid JSON/);
  assert.throws(() => C.parseImport('{"hello": 1}'), /not a tagih backup/);
});

t("mergeImport never overwrites: colliding ids get fresh ones", () => {
  const store = C.emptyStore();
  store.invoices.push(inv());
  const dup = inv(); // same id "inv-test-1"
  const n = C.mergeImport(store, [dup]);
  assert.strictEqual(n, 1);
  assert.strictEqual(store.invoices.length, 2);
  assert.notStrictEqual(store.invoices[0].id, store.invoices[1].id);
});

t("validation: client and at least one item required", () => {
  assert.throws(() => C.normInvoice({ client: " ", items: [{ desc: "x", qty: 1, price_minor: 1 }] }), /client/);
  assert.throws(() => C.normInvoice({ client: "PT X", items: [] }), /at least one item/);
  assert.throws(() => C.normInvoice({ client: "PT X", items: [{ desc: " ", qty: 1, price_minor: 1 }] }), /description/);
  assert.throws(() => C.normInvoice({ client: "PT X", items: [{ desc: "x", qty: 0, price_minor: 1 }] }), /quantity/);
});

t("validation: payments must be positive, bad dates fall back to today", () => {
  assert.throws(() => C.normPayment({ amount_minor: 0 }), /above 0/);
  const p = C.normPayment({ date: "yesterday", amount_minor: 500 });
  assert.ok(C.isDateStr(p.date));
});

t("invoicesCSV: header plus one row, overdue marked, commas escaped", () => {
  const store = C.emptyStore();
  store.invoices.push(inv({ client: 'PT "Koma, Jaya"', sent: true }));
  const csv = C.invoicesCSV(store, "2026-11-20");
  const lines = csv.trim().split("\n");
  assert.strictEqual(lines.length, 2);
  assert.strictEqual(lines[0], "number,client,currency,issued,due,status,total,paid,outstanding");
  assert.ok(lines[1].includes('"PT ""Koma, Jaya"""'));
  assert.ok(lines[1].includes("sent (overdue)"));
  assert.ok(lines[1].endsWith(",2500000,0,2500000"));
});

t("paymentsCSV: one row per payment with invoice context", () => {
  const store = C.emptyStore();
  const i = inv({ sent: true });
  i.payments.push(C.normPayment({ date: "2026-11-05", amount_minor: 1000000, note: "DP" }));
  i.payments.push(C.normPayment({ date: "2026-11-12", amount_minor: 1500000, note: "" }));
  store.invoices.push(i);
  const lines = C.paymentsCSV(store).trim().split("\n");
  assert.strictEqual(lines.length, 3);
  assert.strictEqual(lines[1], "2026-001,PT Uji,2026-11-05,1000000,IDR,DP");
  assert.strictEqual(lines[2], "2026-001,PT Uji,2026-11-12,1500000,IDR,");
});

t("archive flag survives normalization; status still computed underneath", () => {
  const i = inv({ archived: true, sent: true });
  assert.strictEqual(i.archived, true);
  assert.strictEqual(C.statusOf(i, "2026-11-10").status, "sent");
});

/* ---------- bills: a due date, a repeat rule, and the periods marked paid ---------- */

function bill(over) {
  return C.normBill(Object.assign({
    id: "bill-test-1",
    name: "Apartment maintenance",
    due: "2026-12-15",
    repeat: { every: "month", day: 15 },
    paid: []
  }, over || {}));
}

t("bill: a due date and a monthly rule, with no amount unless one is given", () => {
  const b = bill();
  assert.strictEqual(b.name, "Apartment maintenance");
  assert.strictEqual(b.due, "2026-12-15");
  assert.deepStrictEqual(b.repeat, { every: "month", day: 15 });
  assert.strictEqual(b.amount_minor, null);
  assert.deepStrictEqual(b.paid, []);
  assert.strictEqual(b.archived, false);
});

t("bill: a monthly rule with no day takes it from the due date", () => {
  assert.deepStrictEqual(bill({ repeat: { every: "month" } }).repeat, { every: "month", day: 15 });
});

t("bill: a bill can have no due date at all, and then no day either", () => {
  const b = bill({ due: "", repeat: { every: "month" } });
  assert.strictEqual(b.due, null);
  assert.deepStrictEqual(b.repeat, { every: "month", day: null });
  assert.strictEqual(C.billStatus(b, "2026-12-26").state, "no-due-date");
});

t("bill: name required, a day of 1 to 31 or none, days of 1 to 365, no negative amount", () => {
  assert.throws(() => C.normBill({ name: "  ", due: "2026-12-15" }), /needs a name/);
  assert.throws(() => C.normBill({ name: "x", repeat: { every: "month", day: 0 } }), /1 to 31/);
  assert.throws(() => C.normBill({ name: "x", repeat: { every: "month", day: 32 } }), /1 to 31/);
  assert.throws(() => C.normBill({ name: "x", repeat: { every: "month", day: 2.5 } }), /1 to 31/);
  assert.throws(() => C.normBill({ name: "x", repeat: { every: "days", days: 0 } }), /1 to 365/);
  assert.throws(() => C.normBill({ name: "x", repeat: { every: "week" } }), /every month or every N days/);
  assert.throws(() => C.normBill({ name: "x", amount_minor: -1 }), /amount of 0 or more/);
});

t("bill: an every-N-days bill needs a due date to count from", () => {
  assert.throws(
    () => C.normBill({ name: "x", repeat: { every: "days", days: 28 } }),
    /needs a due date/
  );
});

t("monthly: a day past the month's end lands on the last day, and does not drift", () => {
  const b = bill({ due: "2026-01-31", repeat: { every: "month", day: 31 } });
  b.due = C.nextDue(b);
  assert.strictEqual(b.due, "2026-02-28");
  b.due = C.nextDue(b);
  assert.strictEqual(b.due, "2026-03-31");
  b.due = C.nextDue(b);
  assert.strictEqual(b.due, "2026-04-30");
  assert.strictEqual(C.dueInMonth("2028-02", 31), "2028-02-29");
});

t("every 28 days: the rhythm holds across a month boundary and a year boundary", () => {
  const b = bill({ due: "2026-02-20", repeat: { every: "days", days: 28 } });
  b.due = C.nextDue(b);
  assert.strictEqual(b.due, "2026-03-20");
  b.due = C.nextDue(b);
  assert.strictEqual(b.due, "2026-04-17");
  const y = bill({ due: "2026-12-20", repeat: { every: "days", days: 30 } });
  assert.strictEqual(C.nextDue(y), "2027-01-19");
});

t("bill: late, due today, upcoming, and the days it is late", () => {
  const b = bill();
  assert.strictEqual(C.billStatus(b, "2026-12-10").state, "upcoming");
  assert.strictEqual(C.billStatus(b, "2026-12-15").state, "due");
  const late = C.billStatus(b, "2026-12-26");
  assert.strictEqual(late.state, "late");
  assert.strictEqual(late.daysLate, 11);
  assert.strictEqual(late.key, "2026-12-15");
});

t("marking a period paid records it and moves the bill on by its own rule", () => {
  const b = bill();
  C.markBillPaid(b, true, "2026-12-20");
  assert.deepStrictEqual(b.paid, ["2026-12-15"]);
  assert.strictEqual(b.due, "2027-01-15");
  assert.strictEqual(C.billStatus(b, "2026-12-20").state, "upcoming");
  assert.strictEqual(C.lastPaid(b), "2026-12-15");
  C.markBillPaid(b, true, "2027-01-15");
  assert.deepStrictEqual(b.paid, ["2026-12-15", "2027-01-15"]);
  assert.strictEqual(b.due, "2027-02-15");
});

t("unmarking the last paid period puts the bill back on it", () => {
  const b = bill();
  C.markBillPaid(b, true, "2026-12-20");
  assert.strictEqual(C.unmarkLastPaid(b), "2026-12-15");
  assert.strictEqual(b.due, "2026-12-15");
  assert.deepStrictEqual(b.paid, []);
  assert.strictEqual(C.unmarkLastPaid(b), null);
});

t("a hand-set due date is the new anchor, and the rule keeps its own day", () => {
  const b = bill();
  b.due = "2026-12-28";
  const saved = C.normBill(JSON.parse(JSON.stringify(b)));
  assert.strictEqual(saved.due, "2026-12-28");
  assert.deepStrictEqual(saved.repeat, { every: "month", day: 15 });
  assert.strictEqual(C.nextDue(saved), "2027-01-15");
});

t("a bill with no due date is marked paid for the month it is in", () => {
  const b = bill({ due: "", repeat: { every: "month" } });
  C.markBillPaid(b, true, "2026-12-26");
  assert.deepStrictEqual(b.paid, ["2026-12"]);
  assert.strictEqual(b.due, null);
  assert.strictEqual(C.billStatus(b, "2026-12-26").state, "paid");
  assert.strictEqual(C.billStatus(b, "2027-01-02").state, "no-due-date");
});

t("bills sort: still to pay by date, then no due date, then paid", () => {
  const late = bill({ id: "b1", name: "A late", due: "2026-12-05", repeat: { every: "month", day: 5 } });
  const soon = bill({ id: "b2", name: "B soon", due: "2026-12-25", repeat: { every: "month", day: 25 } });
  const none = bill({ id: "b3", name: "C none", due: "", repeat: { every: "month" } });
  const paid = bill({ id: "b4", name: "D paid", due: "", repeat: { every: "month" } });
  C.markBillPaid(paid, true, "2026-12-10");
  const sorted = C.sortBills([paid, none, soon, late], "2026-12-10");
  assert.deepStrictEqual(sorted.map((b) => b.id), ["b1", "b2", "b3", "b4"]);
});

t("bills sort: the soonest due date comes first whatever order they are in", () => {
  const first = bill({ id: "c10", name: "Halo", due: "2026-12-10", repeat: { every: "month", day: 10 } });
  const mid = bill({ id: "c15", name: "Apartment maintenance", due: "2026-12-15" });
  const last = bill({ id: "c31", name: "Credit cards", due: "2026-12-31", repeat: { every: "month", day: 31 } });
  // Already in due order, and not in name order: a comparator that answers "a first" for any
  // two different dates leaves this as it is and then scrambles the other order.
  assert.deepStrictEqual(
    C.sortBills([first, mid, last], "2026-12-01").map((b) => b.id),
    ["c10", "c15", "c31"]
  );
  assert.deepStrictEqual(
    C.sortBills([last, mid, first], "2026-12-01").map((b) => b.id),
    ["c10", "c15", "c31"]
  );
});

t("bills travel in the JSON backup with their rule and anchor, and come back", () => {
  const store = C.emptyStore();
  store.invoices.push(inv());
  const monthly = bill({ amount_minor: 410700, currency: "IDR" });
  C.markBillPaid(monthly, true, "2026-12-20");
  const cycle = bill({ id: "bill-test-2", name: "Internet", due: "2026-12-08",
                       repeat: { every: "days", days: 28 } });
  store.bills.push(monthly, cycle);
  const text = C.exportJSON(store);
  const data = JSON.parse(text);
  assert.strictEqual(data.version, 3);
  assert.strictEqual(data.bills.length, 2);
  const back = C.parseImport(text);
  assert.strictEqual(back.invoices.length, 1);
  assert.strictEqual(back.bills.length, 2);
  assert.strictEqual(back.bills[0].due, "2027-01-15");
  assert.deepStrictEqual(back.bills[0].repeat, { every: "month", day: 15 });
  assert.deepStrictEqual(back.bills[0].paid, ["2026-12-15"]);
  assert.deepStrictEqual(back.bills[1].repeat, { every: "days", days: 28 });
  assert.strictEqual(C.nextDue(back.bills[1]), "2027-01-05");
});

t("a backup in the first bills shape still reads as a monthly bill", () => {
  const old = C.normBill({ name: "GPC internet", due_day: 20, since: "2026-11", paid_months: ["2026-11"] });
  assert.strictEqual(old.due, "2026-11-20");
  assert.deepStrictEqual(old.repeat, { every: "month", day: 20 });
  assert.deepStrictEqual(old.paid, ["2026-11"]);
  assert.strictEqual(C.nextDue(old), "2026-12-20");
});

t("a backup written before bills existed imports with none", () => {
  const old = JSON.stringify({
    app: "tagih", version: 1,
    invoices: [{ client: "PT Uji", items: [{ desc: "x", qty: 1, price_minor: 1 }] }]
  });
  const back = C.parseImport(old);
  assert.strictEqual(back.invoices.length, 1);
  assert.deepStrictEqual(back.bills, []);
});

t("mergeBills: a colliding id gets a fresh one, and a store without bills gains them", () => {
  const store = { invoices: [] };
  const n = C.mergeBills(store, [bill(), bill()]);
  assert.strictEqual(n, 2);
  assert.strictEqual(store.bills.length, 2);
  assert.notStrictEqual(store.bills[0].id, store.bills[1].id);
});

console.log("\n" + passed + " tests passed");
