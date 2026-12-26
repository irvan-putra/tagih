/* tagih core: invoice math, status, serialization.
   No DOM in this file: it runs in the browser (window.TagihCore) and in
   node (module.exports) so the same logic is unit-tested in CI. */
(function (root, factory) {
  if (typeof module === "object" && module.exports) module.exports = factory();
  else root.TagihCore = factory();
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var APP = "tagih";
  /* 2: the store carries bills beside invoices. A 1 store has no bills key and
     reads as one with none; STORAGE_KEY stays as it is, so a store already on a
     phone is found where it was written. */
  var STORE_VERSION = 2;
  var STORAGE_KEY = "tagih.v1";

  var CURRENCIES = [
    { code: "IDR", decimals: 0, locale: "id-ID" },
    { code: "USD", decimals: 2, locale: "en-US" },
    { code: "SGD", decimals: 2, locale: "en-SG" },
    { code: "EUR", decimals: 2, locale: "de-DE" },
    { code: "JPY", decimals: 0, locale: "ja-JP" }
  ];

  function currencyInfo(code) {
    for (var i = 0; i < CURRENCIES.length; i++) {
      if (CURRENCIES[i].code === code) return CURRENCIES[i];
    }
    return CURRENCIES[0];
  }

  function pad2(n) { return (n < 10 ? "0" : "") + n; }

  function todayStr(d) {
    d = d || new Date();
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1) + "-" + pad2(d.getDate());
  }

  function isDateStr(s) {
    if (typeof s !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(s)) return false;
    var t = new Date(s + "T00:00:00Z");
    return !isNaN(t.getTime()) && s === t.toISOString().slice(0, 10);
  }

  function daysBetween(a, b) {
    // whole days from date string a to date string b (b - a)
    return Math.round((Date.parse(b + "T00:00:00Z") - Date.parse(a + "T00:00:00Z")) / 86400000);
  }

  /* Amounts are integer minor units (cents); IDR and JPY have 0 decimals.
     qty may be fractional (hours); line totals round to the nearest minor unit. */
  function toMinor(amount, code) {
    var d = currencyInfo(code).decimals;
    var n = Number(amount);
    if (!isFinite(n)) return 0;
    return Math.round(n * Math.pow(10, d));
  }

  function lineTotalMinor(item, code) {
    var qty = Number(item.qty);
    var price = Number(item.price_minor);
    if (!isFinite(qty) || !isFinite(price)) return 0;
    return Math.round(qty * price);
  }

  function totals(invoice) {
    var total = 0;
    (invoice.items || []).forEach(function (it) {
      total += lineTotalMinor(it, invoice.currency);
    });
    var paid = 0;
    (invoice.payments || []).forEach(function (p) {
      var a = Number(p.amount_minor);
      if (isFinite(a) && a > 0) paid += a;
    });
    return { total: total, paid: paid, outstanding: Math.max(0, total - paid) };
  }

  /* status: draft | sent | partial | paid; overdue is a separate flag so a
     partially paid invoice is both "partial" and overdue. */
  function statusOf(invoice, today) {
    today = today || todayStr();
    var t = totals(invoice);
    var status;
    if (!invoice.sent) status = "draft";
    else if (t.total > 0 && t.paid >= t.total) status = "paid";
    else if (t.paid > 0) status = "partial";
    else status = "sent";
    var overdue = status !== "paid" && status !== "draft" &&
      isDateStr(invoice.due) && invoice.due < today;
    return {
      status: status,
      overdue: overdue,
      daysLate: overdue ? daysBetween(invoice.due, today) : 0
    };
  }

  function formatMoney(minor, code) {
    var info = currencyInfo(code);
    var major = minor / Math.pow(10, info.decimals);
    try {
      return new Intl.NumberFormat(info.locale, {
        style: "currency", currency: info.code,
        minimumFractionDigits: info.decimals,
        maximumFractionDigits: info.decimals
      }).format(major);
    } catch (e) {
      return info.code + " " + major.toFixed(info.decimals);
    }
  }

  var uidCounter = 0;
  function uid(prefix) {
    uidCounter = (uidCounter + 1) % 1000;
    return (prefix || "inv") + "-" + Date.now().toString(36) + "-" + uidCounter.toString(36);
  }

  function nextInvoiceNumber(invoices, year) {
    var best = 0;
    var re = new RegExp("^" + year + "-(\\d+)$");
    (invoices || []).forEach(function (inv) {
      var m = re.exec(inv.number || "");
      if (m) best = Math.max(best, parseInt(m[1], 10));
    });
    return year + "-" + ("00" + (best + 1)).slice(-3);
  }

  function emptyStore() {
    return { app: APP, version: STORE_VERSION, updated_at: null, invoices: [], bills: [] };
  }

  /* Normalization + validation. Throws Error with a human message on bad input. */
  function normItem(raw) {
    if (!raw || typeof raw !== "object") throw new Error("invoice item is not an object");
    var desc = String(raw.desc == null ? "" : raw.desc).trim();
    if (!desc) throw new Error("invoice item needs a description");
    var qty = Number(raw.qty);
    if (!isFinite(qty) || qty <= 0) throw new Error("item '" + desc + "' needs a quantity above 0");
    var price = Number(raw.price_minor);
    if (!isFinite(price) || price < 0) throw new Error("item '" + desc + "' needs a price of 0 or more");
    return { desc: desc, qty: qty, price_minor: Math.round(price) };
  }

  function normPayment(raw, code) {
    if (!raw || typeof raw !== "object") throw new Error("payment is not an object");
    var amount = Number(raw.amount_minor);
    if (!isFinite(amount) || amount <= 0) throw new Error("a payment needs an amount above 0");
    var date = isDateStr(raw.date) ? raw.date : todayStr();
    return {
      id: typeof raw.id === "string" && raw.id ? raw.id : uid("pay"),
      date: date,
      amount_minor: Math.round(amount),
      note: String(raw.note == null ? "" : raw.note)
    };
  }

  function normInvoice(raw) {
    if (!raw || typeof raw !== "object") throw new Error("invoice is not an object");
    var client = String(raw.client == null ? "" : raw.client).trim();
    if (!client) throw new Error("an invoice needs a client name");
    var items = (raw.items || []).map(normItem);
    if (items.length === 0) throw new Error("an invoice needs at least one item");
    var code = currencyInfo(raw.currency).code;
    var inv = {
      id: typeof raw.id === "string" && raw.id ? raw.id : uid("inv"),
      number: String(raw.number == null ? "" : raw.number).trim(),
      client: client,
      currency: code,
      issued: isDateStr(raw.issued) ? raw.issued : todayStr(),
      due: isDateStr(raw.due) ? raw.due : todayStr(),
      notes: String(raw.notes == null ? "" : raw.notes),
      sent: raw.sent === true,
      archived: raw.archived === true,
      items: items,
      payments: (raw.payments || []).map(function (p) { return normPayment(p, code); })
    };
    return inv;
  }

  /* Sorting for the list view: unpaid by due date first, paid at the bottom,
     newest invoice number first inside the paid group. */
  function sortForList(invoices, today) {
    today = today || todayStr();
    return invoices.slice().sort(function (a, b) {
      var sa = statusOf(a, today), sb = statusOf(b, today);
      var ap = sa.status === "paid" ? 1 : 0;
      var bp = sb.status === "paid" ? 1 : 0;
      if (ap !== bp) return ap - bp;
      if (ap === 0 && a.due !== b.due) return a.due < b.due ? -1 : 1;
      return (b.number || "").localeCompare(a.number || "");
    });
  }

  /* ---------- bills ----------
     A bill is a charge he pays elsewhere every month: the app keeps its name,
     the day of the month it falls due, and which months he has marked paid.
     The amount is optional, because he reads the figure in the other app. */

  var MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

  function isMonthStr(s) {
    return typeof s === "string" && MONTH_RE.test(s);
  }

  function monthOf(d) {
    d = d || new Date();
    return d.getFullYear() + "-" + pad2(d.getMonth() + 1);
  }

  /* How many days a YYYY-MM month has; a due day past its end falls on the last. */
  function monthDays(month) {
    var y = parseInt(month.slice(0, 4), 10);
    var m = parseInt(month.slice(5, 7), 10);
    return new Date(Date.UTC(y, m, 0)).getUTCDate();
  }

  function shiftMonth(month, delta) {
    var y = parseInt(month.slice(0, 4), 10);
    var m = parseInt(month.slice(5, 7), 10) - 1 + (delta || 0);
    y += Math.floor(m / 12);
    m = ((m % 12) + 12) % 12;
    return y + "-" + pad2(m + 1);
  }

  /* The date a bill falls due in a month, or "" when it has no due day. A bill
     set to 31 means the last day of the month, so it lands on 30 April and on
     28 February rather than on a date that does not exist. */
  function billDueDate(bill, month) {
    if (bill.due_day == null) return "";
    return month + "-" + pad2(Math.min(bill.due_day, monthDays(month)));
  }

  function normBill(raw) {
    if (!raw || typeof raw !== "object") throw new Error("bill is not an object");
    var name = String(raw.name == null ? "" : raw.name).trim();
    if (!name) throw new Error("a bill needs a name");
    var dueDay = null;
    if (raw.due_day != null && raw.due_day !== "") {
      var d = Number(raw.due_day);
      if (!isFinite(d) || Math.round(d) !== d || d < 1 || d > 31) {
        throw new Error("bill '" + name + "' needs a due day from 1 to 31, or none");
      }
      dueDay = d;
    }
    var amount = null;
    if (raw.amount_minor != null && raw.amount_minor !== "") {
      var a = Number(raw.amount_minor);
      if (!isFinite(a) || a < 0) {
        throw new Error("bill '" + name + "' needs an amount of 0 or more, or none");
      }
      amount = Math.round(a);
    }
    var paid = [];
    (raw.paid_months || []).forEach(function (m) {
      if (isMonthStr(m) && paid.indexOf(m) === -1) paid.push(m);
    });
    paid.sort();
    return {
      id: typeof raw.id === "string" && raw.id ? raw.id : uid("bill"),
      name: name,
      due_day: dueDay,
      since: isMonthStr(raw.since) ? raw.since : monthOf(),
      currency: currencyInfo(raw.currency).code,
      amount_minor: amount,
      paid_months: paid,
      archived: raw.archived === true
    };
  }

  /* What a bill looks like in one month: paid, late, due today, still to come,
     with no due day, or before the month the bill was added. */
  function billStatus(bill, month, today) {
    today = today || todayStr();
    if (month < bill.since) {
      return { month: month, due: "", state: "not-tracked", paid: false, daysLate: 0 };
    }
    var due = billDueDate(bill, month);
    if ((bill.paid_months || []).indexOf(month) !== -1) {
      return { month: month, due: due, state: "paid", paid: true, daysLate: 0 };
    }
    if (!due) return { month: month, due: "", state: "no-due-day", paid: false, daysLate: 0 };
    if (due < today) {
      return { month: month, due: due, state: "late", paid: false, daysLate: daysBetween(due, today) };
    }
    if (due === today) return { month: month, due: due, state: "due", paid: false, daysLate: 0 };
    return { month: month, due: due, state: "upcoming", paid: false, daysLate: 0 };
  }

  function markBillPaid(bill, month, paid) {
    if (!isMonthStr(month)) throw new Error("a bill month is YYYY-MM");
    var kept = (bill.paid_months || []).filter(function (m) { return m !== month; });
    if (paid) kept.push(month);
    bill.paid_months = kept.sort();
    return bill;
  }

  /* The month's bills: still to pay first, soonest due first; then the ones
     with no due day, by name; paid ones last. */
  function sortBillsForMonth(bills, month, today) {
    var rank = { late: 0, due: 0, upcoming: 0, "no-due-day": 1, paid: 2 };
    return bills.slice().sort(function (a, b) {
      var sa = billStatus(a, month, today), sb = billStatus(b, month, today);
      var ra = rank[sa.state] == null ? 3 : rank[sa.state];
      var rb = rank[sb.state] == null ? 3 : rank[sb.state];
      if (ra !== rb) return ra - rb;
      if (sa.due !== sb.due) {
        if (!sa.due) return 1;
        if (!sb.due) return -1;
        return sa.due < sb.due ? -1 : 1;
      }
      return a.name.localeCompare(b.name);
    });
  }

  /* ---------- serialization ---------- */

  function exportJSON(store) {
    return JSON.stringify({
      app: APP,
      version: STORE_VERSION,
      exported_at: new Date().toISOString(),
      invoices: store.invoices,
      bills: store.bills || []
    }, null, 2) + "\n";
  }

  function csvCell(v) {
    v = String(v == null ? "" : v);
    return /[",\n]/.test(v) ? '"' + v.replace(/"/g, '""') + '"' : v;
  }

  function invoicesCSV(store, today) {
    var rows = [["number", "client", "currency", "issued", "due", "status",
                 "total", "paid", "outstanding"]];
    sortForList(store.invoices.filter(function (i) { return !i.archived; }), today)
      .forEach(function (inv) {
        var t = totals(inv);
        var s = statusOf(inv, today);
        var st = s.status + (s.overdue ? " (overdue)" : "");
        rows.push([inv.number, inv.client, inv.currency, inv.issued, inv.due, st,
                   (t.total / Math.pow(10, currencyInfo(inv.currency).decimals)),
                   (t.paid / Math.pow(10, currencyInfo(inv.currency).decimals)),
                   (t.outstanding / Math.pow(10, currencyInfo(inv.currency).decimals))]);
      });
    return rows.map(function (r) { return r.map(csvCell).join(","); }).join("\n") + "\n";
  }

  function paymentsCSV(store) {
    var rows = [["invoice_number", "client", "date", "amount", "currency", "note"]];
    store.invoices.forEach(function (inv) {
      (inv.payments || []).forEach(function (p) {
        rows.push([inv.number, inv.client, p.date,
                   (p.amount_minor / Math.pow(10, currencyInfo(inv.currency).decimals)),
                   inv.currency, p.note]);
      });
    });
    return rows.map(function (r) { return r.map(csvCell).join(","); }).join("\n") + "\n";
  }

  /* Import: parse a tagih JSON backup, return its normalized invoices and
     bills. A backup written before bills existed has no bills array, and
     imports with none. Never mutates; the caller merges. */
  function parseImport(text) {
    var data;
    try { data = JSON.parse(text); }
    catch (e) { throw new Error("that file is not valid JSON"); }
    var list = data && Array.isArray(data.invoices) ? data.invoices
             : Array.isArray(data) ? data : null;
    if (!list) throw new Error("that JSON is not a tagih backup (no invoices array)");
    var billList = data && Array.isArray(data.bills) ? data.bills : [];
    return { invoices: list.map(normInvoice), bills: billList.map(normBill) };
  }

  /* Merge imported invoices into the store; an id that already exists gets a
     fresh one so imports never overwrite existing records. Returns count. */
  function mergeImport(store, imported) {
    var seen = {};
    store.invoices.forEach(function (i) { seen[i.id] = true; });
    imported.forEach(function (inv) {
      while (seen[inv.id]) inv.id = uid("inv");
      seen[inv.id] = true;
      store.invoices.push(inv);
    });
    return imported.length;
  }

  /* Merge imported bills the way invoices merge: an id that is already here
     gets a fresh one, so an import never overwrites a bill. Returns count. */
  function mergeBills(store, imported) {
    if (!Array.isArray(store.bills)) store.bills = [];
    var seen = {};
    store.bills.forEach(function (b) { seen[b.id] = true; });
    imported.forEach(function (bill) {
      while (seen[bill.id]) bill.id = uid("bill");
      seen[bill.id] = true;
      store.bills.push(bill);
    });
    return imported.length;
  }

  return {
    APP: APP,
    STORE_VERSION: STORE_VERSION,
    STORAGE_KEY: STORAGE_KEY,
    CURRENCIES: CURRENCIES,
    currencyInfo: currencyInfo,
    todayStr: todayStr,
    isDateStr: isDateStr,
    daysBetween: daysBetween,
    toMinor: toMinor,
    lineTotalMinor: lineTotalMinor,
    totals: totals,
    statusOf: statusOf,
    formatMoney: formatMoney,
    uid: uid,
    nextInvoiceNumber: nextInvoiceNumber,
    emptyStore: emptyStore,
    normInvoice: normInvoice,
    normPayment: normPayment,
    sortForList: sortForList,
    isMonthStr: isMonthStr,
    monthOf: monthOf,
    monthDays: monthDays,
    shiftMonth: shiftMonth,
    billDueDate: billDueDate,
    normBill: normBill,
    billStatus: billStatus,
    markBillPaid: markBillPaid,
    sortBillsForMonth: sortBillsForMonth,
    mergeBills: mergeBills,
    exportJSON: exportJSON,
    invoicesCSV: invoicesCSV,
    paymentsCSV: paymentsCSV,
    parseImport: parseImport,
    mergeImport: mergeImport
  };
});
