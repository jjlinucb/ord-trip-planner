// Chicago 2027 Trip Planner — fully client-side static build.
// Pricing engine ported 1:1 from app/pricing/heuristic.py (keep the two in sync).
(function () {
  "use strict";

  // ============================================================ data layer ==
  const BY_IATA = Object.fromEntries(AIRPORTS.map((a) => [a.i, a]));
  const CURATED = AIRPORTS.filter((a) => a.cl);
  const ORD = BY_IATA.ORD;
  const CHICAGO = new Set(["ORD", "MDW"]);

  const CARRIERS = { UA: "United", AA: "American", DL: "Delta", WN: "Southwest",
                     AS: "Alaska", B6: "JetBlue", NK: "Spirit", F9: "Frontier" };
  const BUDGET_CARRIERS = new Set(["NK", "F9"]);

  function haversineMiles(lat1, lon1, lat2, lon2) {
    const r = 3958.8, rad = (x) => (x * Math.PI) / 180;
    const dp = rad(lat2 - lat1), dl = rad(lon2 - lon1);
    const a = Math.sin(dp / 2) ** 2 +
      Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dl / 2) ** 2;
    return r * 2 * Math.asin(Math.sqrt(a));
  }
  const milesToOrd = (a) => haversineMiles(a.la, a.lo, ORD.la, ORD.lo);
  const label = (a) => (a.s ? `${a.c}, ${a.s}` : a.c || a.n);

  function searchAirports(q) {
    q = q.trim().toLowerCase();
    if (!q) return [];
    const match = (a) =>
      a.i.toLowerCase().startsWith(q) ||
      (a.c || "").toLowerCase().includes(q) ||
      (a.n || "").toLowerCase().includes(q);
    const out = [];
    for (const a of CURATED) if (match(a)) out.push({ iata: a.i, label: label(a), nonstop: true });
    const seen = new Set(out.map((r) => r.iata));
    for (const a of AIRPORTS) {
      if (out.length >= 12) break;
      if (seen.has(a.i) || CHICAGO.has(a.i)) continue;
      if (match(a)) { out.push({ iata: a.i, label: label(a), nonstop: false }); seen.add(a.i); }
    }
    const score = (r) => {
      if (r.iata.toLowerCase() === q) return 0;                       // exact code
      if ((BY_IATA[r.iata].c || "").toLowerCase().startsWith(q)) return 1;  // city prefix
      return 2;
    };
    out.sort((x, y) => score(x) - score(y) ||
      (x.nonstop ? 0 : 1) - (y.nonstop ? 0 : 1));
    return out.slice(0, 12);
  }

  function nearestNonstop(a, n = 3, maxMiles = 200) {
    return CURATED
      .filter((b) => b.i !== a.i)
      .map((b) => ({ iata: b.i, label: label(b),
                     miles: Math.round(haversineMiles(a.la, a.lo, b.la, b.lo)) }))
      .filter((x) => x.miles <= maxMiles)
      .sort((x, y) => x.miles - y.miles)
      .slice(0, n);
  }

  // ========================================================== date helpers ==
  const DAY = 864e5;
  const utcDate = (y, m, d) => new Date(Date.UTC(y, m - 1, d, 12));
  const fromISO = (s) => { const [y, m, d] = s.split("-").map(Number); return utcDate(y, m, d); };
  const today = () => { const n = new Date(); return utcDate(n.getFullYear(), n.getMonth() + 1, n.getDate()); };
  const addDays = (d, n) => new Date(d.getTime() + n * DAY);
  const daysBetween = (a, b) => Math.round((a - b) / DAY);
  const fmtShort = (d) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  const fmtLong = (d) => d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  const usd = (v) => "$" + Math.round(v).toLocaleString("en-US");

  const DEFAULT_DEPART = utcDate(2027, 6, 29);
  const RETURN_OPTIONS = { jul7_eve: utcDate(2027, 7, 7), jul8: utcDate(2027, 7, 8) };

  // ======================================================== pricing engine ==
  const RT_BASE = 108, RT_PER_MILE = 0.152, NONSTOP_MIN = 189, CONNECTING_MIN = 209;
  const CLASS_MULT = { hub: 0.86, large: 0.93, medium: 1.04, small: 1.42, unknown: 1.15 };
  const SOUTHWEST_FACTOR = 0.93, BUDGET_FACTOR = 0.62;
  const SCHEDULE_OPEN_DAYS = 331;
  const BUY_WINDOWS = [
    [SCHEDULE_OPEN_DAYS, null, 1.04, "not_open", "Seats not on sale yet"],
    [181, 330, 1.03, "early", "Early — fine, but no rush"],
    [91, 180, 0.97, "good", "Good time to buy"],
    [45, 90, 0.93, "sweet", "Sweet spot — book here"],
    [21, 44, 1.02, "rising", "Prices rising"],
    [7, 20, 1.27, "late", "Late — expensive"],
    [0, 6, 1.58, "last_minute", "Last-minute — ouch"],
  ];

  function seasonalFactor(depart) {
    const m = depart.getUTCMonth() + 1, d = depart.getUTCDate();
    if ((m === 6 && d >= 20) || (m === 7 && d <= 10)) return [1.13, true];
    if (m >= 6 && m <= 8) return [1.08, false];
    return [1.0, false];
  }
  function leadtimeWindow(daysOut) {
    for (const [mn, mx, mult, key] of BUY_WINDOWS)
      if (daysOut >= mn && (mx === null || daysOut <= mx)) return [mult, key];
    return [1.58, "last_minute"];
  }
  const fare = (miles, season, comp, lead, floor) =>
    Math.round(Math.max((RT_BASE + RT_PER_MILE * miles) * season * comp * lead, floor));

  function buyWindowsTable(miles, season, comp, depart, purchase, floor) {
    const daysOut = daysBetween(depart, purchase);
    return BUY_WINDOWS.map(([mn, mx, mult, key, lbl]) => ({
      key, label: lbl,
      start: mx !== null ? addDays(depart, -mx) : null,
      end: addDays(depart, -mn),
      pp: key === "not_open" ? null : fare(miles, season, comp, mult, floor),
      current: daysOut >= mn && (mx === null || daysOut <= mx),
      sweet: key === "sweet",
    }));
  }

  function flightQuote(iata, depart) {
    const info = BY_IATA[iata];
    if (!info) throw new Error("Unknown airport: " + iata);
    const miles = milesToOrd(info);
    const origin = { iata, label: label(info), cls: info.cl || "unknown",
                     miles: Math.round(miles), seasonal: !!info.se };
    if (CHICAGO.has(iata) || miles < 40)
      return { origin, no_flight_needed: true, primary: null, alternatives: [],
               drive: null, nearest_nonstop: [], buy: null, season_july4: false };

    const [season, july4] = seasonalFactor(depart);
    const purchase = today();
    const daysOut = daysBetween(depart, purchase);
    const [leadMult, leadKey] = leadtimeWindow(daysOut);
    let comp = CLASS_MULT[origin.cls] ?? CLASS_MULT.unknown;

    const options = [];
    if (info.ord && info.ord.length)
      options.push({ kind: "ord_nonstop", title: "Nonstop to O'Hare (ORD)",
        carriers: info.ord.map((c) => CARRIERS[c]),
        pp: fare(miles, season, comp, leadMult, NONSTOP_MIN), notes: [] });
    if (info.mdw && info.mdw.length)
      options.push({ kind: "mdw_nonstop", title: "Southwest nonstop to Midway (MDW)",
        carriers: info.mdw.map((c) => CARRIERS[c]),
        pp: fare(miles, season, comp * SOUTHWEST_FACTOR, leadMult, NONSTOP_MIN),
        notes: ["2 checked bags included"] });
    const budget = (info.ord || []).filter((c) => BUDGET_CARRIERS.has(c));
    if (budget.length)
      options.push({ kind: "budget", title: "Budget-carrier option (ORD)",
        carriers: budget.map((c) => CARRIERS[c]),
        pp: fare(miles, season, comp * BUDGET_FACTOR, leadMult, 79),
        notes: ["base fare — bags & seats add roughly $60–120 round trip"] });

    let nearest = [];
    if (!options.length) {
      comp = Math.max(comp, CLASS_MULT.unknown);
      options.push({ kind: "connecting", title: "Connecting flight to O'Hare (ORD)",
        carriers: ["typically 1 stop via a United or American hub"],
        pp: fare(miles, season, comp, leadMult, CONNECTING_MIN),
        notes: ["no regular nonstop found from this airport"] });
      nearest = nearestNonstop(info);
    }

    const drive = miles <= 210
      ? { miles: Math.round(miles), hours: Math.round((miles / 58) * 2) / 2 } : null;
    const primary = options[0];
    return {
      origin, no_flight_needed: false, primary, alternatives: options.slice(1),
      drive, nearest_nonstop: nearest, season_july4: july4,
      buy: {
        days_out: daysOut, current_key: leadKey,
        schedule_open_date: addDays(depart, -SCHEDULE_OPEN_DAYS),
        windows: buyWindowsTable(miles, season, comp, depart, purchase,
          primary.kind !== "connecting" ? NONSTOP_MIN : CONNECTING_MIN),
      },
    };
  }

  // ----- cars -----
  const BRAND_DAILY = {
    sedan: [["Budget", 52], ["Alamo", 54], ["Avis", 56], ["Enterprise", 58], ["Hertz", 63]],
    minivan: [["Budget", 84], ["Alamo", 86], ["Avis", 89], ["Enterprise", 93], ["Hertz", 99]],
  };
  const TURO_DAILY = { sedan: 46, minivan: 78 };
  const CAR_SEASON = 1.12, WEEKLY_DISCOUNT = 0.9, ORD_TAX = 0.36, FACILITY_FEE = 14.75;
  const TURO_FEES = 0.24, TURO_AIRPORT_FLAT = 40;

  function carQuotes(days) {
    const disc = days >= 7 ? WEEKLY_DISCOUNT : 1.0;
    const tables = {}, turo = {}, costco = {};
    for (const cls of ["sedan", "minivan"]) {
      const rows = BRAND_DAILY[cls].map(([brand, daily]) => {
        const subtotal = daily * days * disc * CAR_SEASON;
        const taxes = subtotal * ORD_TAX + FACILITY_FEE;
        return { brand, daily: Math.round(daily * disc * CAR_SEASON),
                 taxes: Math.round(taxes), total: Math.round(subtotal + taxes) };
      }).sort((a, b) => a.total - b.total);
      tables[cls] = rows;
      costco[cls] = Math.round(rows[0].total * 0.85);
      const tSub = TURO_DAILY[cls] * days * (days >= 7 ? 0.95 : 1.0) * CAR_SEASON;
      const tTotal = tSub * (1 + TURO_FEES) + TURO_AIRPORT_FLAT;
      turo[cls] = { brand: "Turo (peer-to-peer)", daily: Math.round(tSub / days),
                    taxes: Math.round(tTotal - tSub), total: Math.round(tTotal) };
    }
    return { days, location: "ORD (Midway typically ~5% less)", tables, turo,
      costco: { estimates: costco, url: "https://www.costcotravel.com/Rental-Cars",
        note: "Costco Travel usually beats the counter rates by 10–25%, includes a free additional driver, and cancels free — worth checking before you book." },
      advice: "Reserve a car as soon as flights are booked — the big counters are pay-at-pickup with free cancellation, so lock a rate early and re-shop it (including Costco Travel) a couple of weeks before the trip." };
  }

  // ----- composition -----
  const PARTY_PRESETS = {
    single: { adults: 1, children: 0, infants: 0, label: "Single" },
    couple: { adults: 2, children: 0, infants: 0, label: "Couple" },
    family2: { adults: 2, children: 2, infants: 0, label: "Family — 2 kids" },
    family3: { adults: 2, children: 3, infants: 0, label: "Family — 3 kids" },
  };
  const CAR_CLASS_LABELS = { sedan: "5-seater", minivan: "Minivan" };

  function partyFrom(preset, adults, children, infants) {
    let p;
    if (PARTY_PRESETS[preset]) p = { ...PARTY_PRESETS[preset] };
    else {
      const bits = [`${adults} adult${adults !== 1 ? "s" : ""}`];
      if (children) bits.push(`${children} kid${children !== 1 ? "s" : ""}`);
      if (infants) bits.push(`${infants} infant${infants !== 1 ? "s" : ""}`);
      p = { adults, children, infants, label: bits.join(", ") };
    }
    p.seats = p.adults + p.children;
    p.people = p.adults + p.children + p.infants;
    return p;
  }
  const recommendedClass = (party) => (party.people >= 5 ? "minivan" : "sedan");

  function computeEstimate({ iata, depart, ret, party, needCar, carClass }) {
    if (ret <= depart) throw new Error("Return date must be after the departure date.");
    const flights = flightQuote(iata, depart);
    const flightsTotal = flights.no_flight_needed ? 0 : flights.primary.pp * party.seats;
    let car = null, carTotal = 0;
    if (needCar) {
      car = carQuotes(Math.max(1, daysBetween(ret, depart)));
      const chosen = carClass === "sedan" || carClass === "minivan" ? carClass : recommendedClass(party);
      const cheapest = car.tables[chosen][0];
      Object.assign(car, { chosen_class: chosen, chosen_class_label: CAR_CLASS_LABELS[chosen],
        recommended_class: recommendedClass(party), chosen_brand: cheapest.brand,
        chosen_total: cheapest.total });
      carTotal = cheapest.total;
    }
    const grand = flightsTotal + carTotal;
    return { origin: flights.origin, dates: { depart, ret }, party, flights, car,
      totals: { flights: flightsTotal, car: carTotal, grand,
                per_person: party.people ? Math.round(grand / party.people) : 0 } };
  }

  // ============================================================= rendering ==
  const esc = (s) => String(s).replace(/[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  const chips = (arr) => arr.map((c) => `<span class="chip chip-sm">${esc(c)}</span>`).join("");

  function optionRow(o, primary, seats, total) {
    return `<div class="option ${primary ? "option-primary" : ""}">
      <div class="option-main">
        <div class="option-title">${esc(o.title)}</div>
        <div class="carrier-chips">${chips(o.carriers)}</div>
        ${o.notes.map((n) => `<div class="fine">${esc(n)}</div>`).join("")}
      </div>
      <div class="option-price">
        <div class="pp ${primary ? "" : "pp-sm"}">${usd(o.pp)}<small>/person RT</small></div>
        ${primary ? `<div class="fine">× ${seats} seat${seats !== 1 ? "s" : ""} = <strong>${usd(total)}</strong></div>` : ""}
      </div>
    </div>`;
  }

  function carTable(cls, car) {
    const rows = car.tables[cls].map((r) => `<tr>
        <td>${esc(r.brand)}</td><td class="num">$${r.daily}</td>
        <td class="num">$${r.taxes}</td><td class="num"><strong>$${r.total}</strong></td>
      </tr>`).join("");
    const t = car.turo[cls];
    return `<div class="car-col ${cls === car.chosen_class ? "car-col-chosen" : ""}">
      <h3>${cls === "sedan" ? "5-seater" : "Minivan"}
        ${cls === car.recommended_class ? '<span class="chip chip-sm chip-ok">recommended for your party</span>' : ""}</h3>
      <table class="table">
        <thead><tr><th>Company</th><th class="num">/day</th><th class="num">Taxes &amp; fees</th><th class="num">Total</th></tr></thead>
        <tbody>${rows}
          <tr class="row-turo"><td>${esc(t.brand)}</td><td class="num">$${t.daily}</td>
          <td class="num">$${t.taxes}</td><td class="num"><strong>$${t.total}</strong></td></tr>
        </tbody>
      </table>
    </div>`;
  }

  function render(p) {
    const f = p.flights, seats = p.party.seats;
    let html = `
    <section class="result-head">
      <div>
        <h1>${esc(p.origin.label)} <span class="arrow">⇄</span> Chicago</h1>
        <p class="sub">${fmtLong(p.dates.depart)} → ${fmtLong(p.dates.ret)}
          · ${esc(p.party.label)} (${p.party.people} ${p.party.people === 1 ? "person" : "people"})
          ${f.season_july4 ? '<span class="chip chip-amber">July 4th week</span>' : ""}</p>
      </div>
      <div class="grand"><div class="grand-num">${usd(p.totals.grand)}</div>
        <div class="grand-sub">estimated total for your party</div></div>
    </section>
    <div class="actions no-print">
      <button class="btn btn-ghost" onclick="window.print()">Print / save PDF</button>
      <button class="btn btn-ghost" id="new-estimate">New estimate</button>
    </div>`;

    // flights
    html += `<section class="card"><h2>✈️ Flights</h2>`;
    if (f.no_flight_needed) {
      html += `<p>You're already in the Chicago area — no flight needed. 🎉</p>`;
    } else {
      html += optionRow(f.primary, true, seats, p.totals.flights);
      html += f.alternatives.map((a) => optionRow(a, false)).join("");
      if (f.drive)
        html += `<div class="callout">🚗 You're only ~${f.drive.miles} miles from Chicago (≈${f.drive.hours}h drive) — driving may beat flying, especially for families.</div>`;
      if (f.nearest_nonstop.length)
        html += `<div class="callout">No regular nonstop from ${esc(p.origin.iata)} — nearby airports with nonstop Chicago service: ` +
          f.nearest_nonstop.map((a) => `<strong>${esc(a.iata)}</strong> (${esc(a.label)}, ${a.miles} mi)`).join(", ") + `</div>`;
      if (p.origin.seasonal)
        html += `<p class="fine">Note: Chicago service from ${esc(p.origin.iata)} is summer-seasonal — your late-June dates are in season, but double-check schedules.</p>`;
      if (p.party.infants)
        html += `<p class="fine">Lap infants (under 2) fly free domestically — included as $0 above.</p>`;
      html += `<p class="fine">Party total uses the primary option; alternatives shown for comparison.</p>`;
    }
    html += `</section>`;

    // when to buy
    if (!f.no_flight_needed && f.buy) {
      const rows = f.buy.windows.map((w) => `
        <tr class="${w.sweet ? "row-sweet" : ""} ${w.current ? "row-current" : ""}">
          <td>${w.start ? `${fmtShort(w.start)} – ${fmtShort(w.end)}` : `Before ${fmtShort(w.end)}`}
            ${w.current ? '<span class="you-are-here">← you are here</span>' : ""}</td>
          <td>${w.sweet ? "★ " : ""}${esc(w.label)}</td>
          <td class="num">${w.pp ? usd(w.pp) : "—"}</td>
        </tr>`).join("");
      html += `<section class="card"><h2>📅 When to buy your tickets</h2>
        ${f.buy.current_key === "not_open" ? `<div class="callout callout-amber">Airlines open seats ~11 months out — flights for your dates go on sale around <strong>${fmtShort(f.buy.schedule_open_date)}</strong>. Set a reminder; you can't buy yet, but you can plan.</div>` : ""}
        <table class="table buy-table">
          <thead><tr><th>Purchase window</th><th>Outlook</th><th class="num">Est. fare/person</th></tr></thead>
          <tbody>${rows}</tbody></table>
        <p class="advice"><strong>Bottom line:</strong> aim for the starred window. This trip covers July 4th week — fares won't go on sale, so don't gamble past Memorial Day (May 31, 2027).</p>
      </section>`;
    }

    // car
    if (p.car) {
      const c = p.car;
      html += `<section class="card"><h2>🚙 Rental car — ${c.days} days, ${esc(c.location)}</h2>
        <div class="car-grid">${carTable("sedan", c)}${carTable("minivan", c)}</div>
        <p class="fine">Turo is peer-to-peer: often cheaper, but insurance is separate and cars/hosts vary — read the listing carefully. Chicago airport taxes (~36%) are included in totals above.</p>
        <div class="callout callout-costco">
          <div><strong>Costco Travel</strong> — ${esc(c.costco.note)}<br>
            <span class="fine">Typical Costco deal for your dates: 5-seater ≈ <strong>$${c.costco.estimates.sedan}</strong> · minivan ≈ <strong>$${c.costco.estimates.minivan}</strong></span></div>
          <a class="btn btn-primary" href="${c.costco.url}" target="_blank" rel="noopener">Check Costco Travel →</a>
        </div>
        <p class="advice">${esc(c.advice)}</p>
      </section>`;
    }

    // totals
    html += `<section class="card totals-card"><h2>Σ Trip total (estimated)</h2>
      <table class="table totals-table"><tbody>
        <tr><td>Flights${f.no_flight_needed ? "" : ` — ${usd(f.primary.pp)} × ${seats} seat${seats !== 1 ? "s" : ""}`}</td>
          <td class="num">${usd(p.totals.flights)}</td></tr>
        ${p.car ? `<tr><td>Rental car — cheapest ${p.car.chosen_class_label.toLowerCase()} counter rate (${esc(p.car.chosen_brand)}, ${p.car.days} days)</td>
          <td class="num">${usd(p.totals.car)}</td></tr>` : ""}
        <tr class="row-grand"><td><strong>Estimated total</strong> <span class="fine">≈ ${usd(p.totals.per_person)}/person</span></td>
          <td class="num"><strong>${usd(p.totals.grand)}</strong></td></tr>
      </tbody></table>
      ${p.car ? `<p class="fine">Booking through Costco Travel or Turo could bring the car portion down to roughly $${p.car.costco.estimates[p.car.chosen_class]}–${p.totals.car}.</p>` : ""}
      <div class="alert alert-dev">These are <strong>planning estimates</strong>, not live quotes — verify prices before you buy. Hotels/meals not included.</div>
    </section>`;

    const el = document.getElementById("result");
    el.innerHTML = html;
    document.getElementById("planner").hidden = true;
    el.hidden = false;
    window.scrollTo(0, 0);
    document.getElementById("new-estimate").addEventListener("click", () => {
      el.hidden = true;
      document.getElementById("planner").hidden = false;
      renderPast();
      window.scrollTo(0, 0);
    });
  }

  // ======================================================= local history ==
  const HISTORY_KEY = "chicago2027.estimates";
  const loadHistory = () => { try { return JSON.parse(localStorage.getItem(HISTORY_KEY)) || []; } catch { return []; } };

  function saveHistory(inputs, p) {
    const h = loadHistory();
    h.unshift({ when: Date.now(), inputs, iata: p.origin.iata, label: p.origin.label,
                party: p.party.label, total: p.totals.grand });
    localStorage.setItem(HISTORY_KEY, JSON.stringify(h.slice(0, 8)));
  }

  function renderPast() {
    const h = loadHistory(), card = document.getElementById("past-card");
    card.hidden = h.length === 0;
    if (!h.length) return;
    document.getElementById("past-rows").innerHTML = h.map((e, idx) => `<tr>
      <td>${new Date(e.when).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</td>
      <td>${esc(e.iata)} — ${esc(e.label)}</td>
      <td>${esc(e.party)}</td>
      <td class="num">${usd(e.total)}</td>
      <td><button class="past-link" data-idx="${idx}">view →</button></td>
    </tr>`).join("");
    card.querySelectorAll(".past-link").forEach((b) =>
      b.addEventListener("click", () => runEstimate(loadHistory()[Number(b.dataset.idx)].inputs, false)));
  }

  // ============================================================ form logic ==
  const input = document.getElementById("airport-input");
  const hidden = document.getElementById("airport-iata");
  const list = document.getElementById("airport-results");
  let items = [], sel = -1, timer = null;

  const hideList = () => { list.hidden = true; list.innerHTML = ""; items = []; sel = -1; };
  const renderList = () => {
    list.innerHTML = items.map((a, i) =>
      `<li data-i="${i}" class="${i === sel ? "sel" : ""}"><span class="code">${esc(a.iata)}</span><span>${esc(a.label)}</span>` +
      `<span class="badge ${a.nonstop ? "" : "alt"}">${a.nonstop ? "nonstop" : "likely 1-stop"}</span></li>`).join("");
    list.hidden = items.length === 0;
  };
  const choose = (i) => { const a = items[i]; if (!a) return;
    input.value = `${a.iata} — ${a.label}`; hidden.value = a.iata; hideList(); };

  input.addEventListener("input", () => {
    hidden.value = ""; clearTimeout(timer);
    const q = input.value.trim();
    if (q.length < 2) { hideList(); return; }
    timer = setTimeout(() => { items = searchAirports(q); sel = -1; renderList(); }, 120);
  });
  input.addEventListener("keydown", (e) => {
    if (list.hidden) return;
    if (e.key === "ArrowDown") { e.preventDefault(); sel = Math.min(sel + 1, items.length - 1); renderList(); }
    else if (e.key === "ArrowUp") { e.preventDefault(); sel = Math.max(sel - 1, 0); renderList(); }
    else if (e.key === "Enter") { if (sel >= 0) { e.preventDefault(); choose(sel); } }
    else if (e.key === "Escape") hideList();
  });
  list.addEventListener("mousedown", (e) => {
    const li = e.target.closest("li[data-i]");
    if (li) { e.preventDefault(); choose(Number(li.dataset.i)); }
  });
  document.addEventListener("click", (e) => { if (!e.target.closest(".autocomplete")) hideList(); });

  const customDates = document.getElementById("custom-dates");
  const syncDates = () => {
    document.getElementById("custom-dates-panel").hidden = !customDates.checked;
    document.getElementById("standard-dates").style.display = customDates.checked ? "none" : "";
  };
  customDates.addEventListener("change", syncDates); syncDates();

  const partyRadios = document.querySelectorAll('input[name="party"]');
  const syncParty = () => {
    const v = document.querySelector('input[name="party"]:checked');
    document.getElementById("custom-party").hidden = !(v && v.value === "custom");
  };
  partyRadios.forEach((r) => r.addEventListener("change", syncParty)); syncParty();

  const needCar = document.getElementById("need-car");
  const syncCar = () => { document.getElementById("car-options").style.opacity = needCar.checked ? "" : "0.35"; };
  needCar.addEventListener("change", syncCar); syncCar();

  function showError(msg) {
    const el = document.getElementById("form-error");
    el.textContent = msg; el.hidden = false;
    window.scrollTo(0, 0);
  }

  function runEstimate(inputs, save = true) {
    try {
      const party = partyFrom(inputs.party, inputs.adults, inputs.children, inputs.infants);
      if (party.people > 12) return showError("That's a big group — cap is 12 people per estimate.");
      const p = computeEstimate({ iata: inputs.iata, depart: fromISO(inputs.depart),
        ret: fromISO(inputs.ret), party, needCar: inputs.needCar, carClass: inputs.carClass });
      if (save) saveHistory(inputs, p);
      document.getElementById("form-error").hidden = true;
      render(p);
    } catch (err) { showError(err.message); }
  }

  document.getElementById("trip-form").addEventListener("submit", (e) => {
    e.preventDefault();
    if (!hidden.value) {
      input.focus();
      input.setCustomValidity("Pick your airport from the suggestions");
      input.reportValidity();
      setTimeout(() => input.setCustomValidity(""), 1600);
      return;
    }
    const custom = customDates.checked;
    const choice = document.querySelector('input[name="return_choice"]:checked').value;
    const inputs = {
      iata: hidden.value,
      depart: custom ? document.getElementById("depart-date").value : "2027-06-29",
      ret: custom ? document.getElementById("return-date").value
                  : (choice === "jul7_eve" ? "2027-07-07" : "2027-07-08"),
      party: document.querySelector('input[name="party"]:checked').value,
      adults: Math.max(1, Number(document.getElementById("adults").value) || 1),
      children: Math.max(0, Number(document.getElementById("children").value) || 0),
      infants: Math.max(0, Number(document.getElementById("infants").value) || 0),
      needCar: needCar.checked,
      carClass: document.querySelector('input[name="car_class"]:checked').value,
    };
    if (!inputs.depart || !inputs.ret) return showError("Pick both travel dates.");
    runEstimate(inputs);
  });

  renderPast();
})();
