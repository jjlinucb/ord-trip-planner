// Flight Cost Estimator — general US any-route static build.
// Shares the fare calibration with app/pricing/heuristic.py (the Chicago engine):
// same base/per-mile/floors/class multipliers/lead-time windows. Generalized here
// to any origin↔destination pair, any dates, and one-way or round trip.
// Modeled planning estimates, NOT live fares — the UI says so.
(function () {
  "use strict";

  // ============================================================ data layer ==
  const BY_IATA = Object.fromEntries(AIRPORTS.map((a) => [a.i, a]));
  const CURATED = AIRPORTS.filter((a) => a.cl); // sizeable airports w/ a class hint

  function haversineMiles(lat1, lon1, lat2, lon2) {
    const r = 3958.8, rad = (x) => (x * Math.PI) / 180;
    const dp = rad(lat2 - lat1), dl = rad(lon2 - lon1);
    const a = Math.sin(dp / 2) ** 2 +
      Math.cos(rad(lat1)) * Math.cos(rad(lat2)) * Math.sin(dl / 2) ** 2;
    return r * 2 * Math.asin(Math.sqrt(a));
  }
  const milesBetween = (a, b) => haversineMiles(a.la, a.lo, b.la, b.lo);
  const label = (a) => (a.s ? `${a.c}, ${a.s}` : a.c || a.n);
  // ORD/MDW are the busiest US hubs but carry no `cl` in the shared data (the
  // Chicago build only classed *origin* airports and treated Chicago as the
  // fixed destination). Treat them as hubs so general routes to/from Chicago
  // price and label consistently with the Chicago page.
  const HUB_NO_CLASS = new Set(["ORD", "MDW"]);
  const clsOf = (a) => a.cl || (HUB_NO_CLASS.has(a.i) ? "hub" : "unknown");
  const CLASS_BADGE = { hub: "hub", large: "major" };
  const big = (c) => c === "hub" || c === "large";

  function searchAirports(q) {
    q = q.trim().toLowerCase();
    if (!q) return [];
    const match = (a) =>
      a.i.toLowerCase().startsWith(q) ||
      (a.c || "").toLowerCase().includes(q) ||
      (a.n || "").toLowerCase().includes(q);
    const out = [];
    for (const a of CURATED) if (match(a)) out.push({ iata: a.i, label: label(a), cls: clsOf(a) });
    const seen = new Set(out.map((r) => r.iata));
    for (const a of AIRPORTS) {
      if (out.length >= 12) break;
      if (seen.has(a.i)) continue;
      if (match(a)) { out.push({ iata: a.i, label: label(a), cls: clsOf(a) }); seen.add(a.i); }
    }
    const score = (r) => {
      if (r.iata.toLowerCase() === q) return 0;                            // exact code
      if ((BY_IATA[r.iata].c || "").toLowerCase().startsWith(q)) return 1; // city prefix
      return 2;
    };
    const size = (c) => (c === "hub" ? 0 : c === "large" ? 1 : c === "unknown" ? 3 : 2);
    out.sort((x, y) => score(x) - score(y) || size(x.cls) - size(y.cls));
    return out.slice(0, 12);
  }

  // ========================================================== date helpers ==
  const DAY = 864e5;
  const utcDate = (y, m, d) => new Date(Date.UTC(y, m - 1, d, 12));
  const fromISO = (s) => { const [y, m, d] = s.split("-").map(Number); return utcDate(y, m, d); };
  const today = () => { const n = new Date(); return utcDate(n.getFullYear(), n.getMonth() + 1, n.getDate()); };
  const addDays = (d, n) => new Date(d.getTime() + n * DAY);
  const daysBetween = (a, b) => Math.round((a - b) / DAY);
  const isoOf = (d) => d.toISOString().slice(0, 10);
  const fmtShort = (d) => d.toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  const fmtLong = (d) => d.toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
  const usd = (v) => "$" + Math.round(v).toLocaleString("en-US");

  // ======================================================== pricing engine ==
  // Base constants identical to app/pricing/heuristic.py — one shared calibration.
  const RT_BASE = 108, RT_PER_MILE = 0.152, NONSTOP_MIN = 189, CONNECTING_MIN = 209;
  const CLASS_MULT = { hub: 0.86, large: 0.93, medium: 1.04, small: 1.42, unknown: 1.15 };
  const ONEWAY_FACTOR = 0.6;   // one-way ≈ 60% of round trip (rough domestic rule of thumb)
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

  // General-season handling (the Chicago engine only needed summer/July-4).
  function seasonalFactor(depart) {
    const m = depart.getUTCMonth() + 1, d = depart.getUTCDate();
    if ((m === 6 && d >= 20) || (m === 7 && d <= 10)) return [1.13, "Independence Day week — peak"];
    if (m === 12 && d >= 18) return [1.13, "Christmas / New Year — peak"];
    if (m === 11 && d >= 18 && d <= 30) return [1.12, "Thanksgiving travel — peak"];
    if (m >= 6 && m <= 8) return [1.08, "Summer travel — busy"];
    if (m === 3 || (m === 4 && d <= 12)) return [1.05, "Spring-break season"];
    return [1.0, null];
  }
  function leadtimeWindow(daysOut) {
    for (const [mn, mx, mult, key] of BUY_WINDOWS)
      if (daysOut >= mn && (mx === null || daysOut <= mx)) return [mult, key];
    return [1.58, "last_minute"];
  }
  const clamp = (v, lo, hi) => Math.min(Math.max(v, lo), hi);

  // Route-competition proxy from BOTH endpoints' size class. Calibrated so an
  // X→hub route reproduces the Chicago engine's origin-only competition factor:
  //   comp(x, hub) = mult[x]*mult[hub]/mult[hub] = mult[x].
  function routeComp(oc, dc) {
    const c = (CLASS_MULT[oc] ?? CLASS_MULT.unknown) *
              (CLASS_MULT[dc] ?? CLASS_MULT.unknown) / CLASS_MULT.hub;
    return clamp(c, 0.8, 2.0);
  }
  // floor scales with trip type so a one-way floor ≈ round-trip floor × factor.
  const fare = (miles, season, comp, lead, floor, tripMult) =>
    Math.round(Math.max((RT_BASE + RT_PER_MILE * miles) * season * comp * lead, floor) * tripMult);

  function buyWindowsTable(miles, season, comp, depart, purchase, floor, tripMult) {
    const daysOut = daysBetween(depart, purchase);
    return BUY_WINDOWS.map(([mn, mx, mult, key, lbl]) => ({
      key, label: lbl,
      start: mx !== null ? addDays(depart, -mx) : null,
      end: addDays(depart, -mn),
      pp: key === "not_open" ? null : fare(miles, season, comp, mult, floor, tripMult),
      current: daysOut >= mn && (mx === null || daysOut <= mx),
      sweet: key === "sweet",
    }));
  }

  function flightQuote(fromIata, toIata, depart, roundTrip, purchase) {
    purchase = purchase || today(); // "as-of" booking date; saved so replays reproduce
    const o = BY_IATA[fromIata], d = BY_IATA[toIata];
    if (!o) throw new Error("Unknown origin airport: " + fromIata);
    if (!d) throw new Error("Unknown destination airport: " + toIata);
    if (fromIata === toIata) throw new Error("Pick two different airports for your trip.");

    const miles = milesBetween(o, d);
    const route = {
      from: { iata: fromIata, label: label(o), cls: clsOf(o) },
      to: { iata: toIata, label: label(d), cls: clsOf(d) },
      miles: Math.round(miles),
    };
    const tripMult = roundTrip ? 1 : ONEWAY_FACTOR;

    if (miles < 40)
      return { route, no_flight_needed: true, kind: null, likely_nonstop: false,
               pp: 0, roundTrip, drive: null, season_label: null, buy: null };

    const [season, seasonLabel] = seasonalFactor(depart);
    const daysOut = daysBetween(depart, purchase);
    const [leadMult, leadKey] = leadtimeWindow(daysOut);

    const likelyNonstop = big(route.from.cls) && big(route.to.cls);
    let comp = routeComp(route.from.cls, route.to.cls);
    let floor = NONSTOP_MIN, kind = "nonstop";
    if (!likelyNonstop) { comp = Math.max(comp, CLASS_MULT.unknown); floor = CONNECTING_MIN; kind = "connecting"; }

    const pp = fare(miles, season, comp, leadMult, floor, tripMult);
    const drive = miles <= 210 ? { miles: Math.round(miles), hours: Math.round((miles / 58) * 2) / 2 } : null;

    return {
      route, no_flight_needed: false, kind, likely_nonstop: likelyNonstop,
      pp, roundTrip, drive, season_label: seasonLabel,
      buy: {
        days_out: daysOut, current_key: leadKey,
        schedule_open_date: addDays(depart, -SCHEDULE_OPEN_DAYS),
        windows: buyWindowsTable(miles, season, comp, depart, purchase, floor, tripMult),
      },
    };
  }

  // ----- party composition (shared with the Chicago engine) -----
  const PARTY_PRESETS = {
    single: { adults: 1, children: 0, infants: 0, label: "Single" },
    couple: { adults: 2, children: 0, infants: 0, label: "Couple" },
    family2: { adults: 2, children: 2, infants: 0, label: "Family — 2 kids" },
    family3: { adults: 2, children: 3, infants: 0, label: "Family — 3 kids" },
  };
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

  function computeEstimate({ from, to, depart, ret, roundTrip, party, purchase }) {
    if (roundTrip && ret <= depart) throw new Error("Return date must be after the departure date.");
    const flights = flightQuote(from, to, depart, roundTrip, purchase);
    const flightsTotal = flights.no_flight_needed ? 0 : flights.pp * party.seats;
    return {
      route: flights.route, dates: { depart, ret: roundTrip ? ret : null }, roundTrip, party, flights,
      totals: { flights: flightsTotal, grand: flightsTotal,
                per_person: party.people ? Math.round(flightsTotal / party.people) : 0 },
    };
  }

  // ============================================================= rendering ==
  const esc = (s) => String(s).replace(/[&<>"']/g,
    (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  function render(p) {
    const f = p.flights, seats = p.party.seats, rt = p.roundTrip;
    const arrow = rt ? "⇄" : "→";
    const tripWord = rt ? "round-trip" : "one-way";
    const ppWord = rt ? "RT" : "OW";

    let html = `
    <section class="result-head">
      <div>
        <h1>${esc(p.route.from.iata)} <span class="arrow">${arrow}</span> ${esc(p.route.to.iata)}</h1>
        <p class="sub">${esc(p.route.from.label)} → ${esc(p.route.to.label)}
          · ${p.route.miles.toLocaleString("en-US")} mi · ${esc(tripWord)}<br>
          ${fmtLong(p.dates.depart)}${rt ? ` → ${fmtLong(p.dates.ret)}` : ""}
          · ${esc(p.party.label)} (${p.party.people} ${p.party.people === 1 ? "person" : "people"})
          ${f.season_label ? `<span class="chip chip-amber">${esc(f.season_label)}</span>` : ""}</p>
      </div>
      <div class="grand"><div class="grand-num">${usd(p.totals.grand)}</div>
        <div class="grand-sub">estimated flights for your party</div></div>
    </section>
    <div class="actions no-print">
      <button class="btn btn-ghost" onclick="window.print()">Print / save PDF</button>
      <button class="btn btn-ghost" id="new-estimate">New estimate</button>
    </div>`;

    // flights
    html += `<section class="card"><h2>✈️ Flights</h2>`;
    if (f.no_flight_needed) {
      html += `<p>Those two airports are essentially in the same area (${p.route.miles} mi apart) —
        this isn't really a flight. 🚗</p>`;
    } else {
      html += `<div class="option option-primary">
        <div class="option-main">
          <div class="option-title">Estimated ${esc(tripWord)} fare</div>
          <div class="carrier-chips">
            <span class="chip chip-sm">${f.likely_nonstop ? "likely nonstop" : "likely 1 stop (connection)"}</span>
            <span class="chip chip-sm">${p.route.miles.toLocaleString("en-US")} mi</span>
          </div>
          ${f.likely_nonstop ? "" : `<div class="fine">One or both airports are smaller, so a nonstop is unlikely — this assumes a connection.</div>`}
        </div>
        <div class="option-price">
          <div class="pp">${usd(f.pp)}<small>/person ${ppWord}</small></div>
          <div class="fine">× ${seats} seat${seats !== 1 ? "s" : ""} = <strong>${usd(p.totals.flights)}</strong></div>
        </div>
      </div>`;
      if (f.drive)
        html += `<div class="callout">🚗 These airports are only ~${f.drive.miles} mi apart
          (≈${f.drive.hours}h drive) — driving may well beat flying, especially for a group.</div>`;
      if (f.season_label)
        html += `<p class="fine">Your dates fall in a busier travel window (${esc(f.season_label)}), which nudges fares up — book earlier.</p>`;
      if (p.party.infants)
        html += `<p class="fine">Lap infants (under 2) fly free domestically — counted as $0 seats above.</p>`;
      html += `<p class="fine">Modeled from trip distance, airport size, season, and how far ahead you're booking — not a live quote.</p>`;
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
        ${f.buy.current_key === "not_open" ? `<div class="callout callout-amber">Airlines open seats ~11 months out — flights for your dates go on sale around <strong>${fmtShort(f.buy.schedule_open_date)}</strong>. You can't buy yet, but you can plan.</div>` : ""}
        <table class="table buy-table">
          <thead><tr><th>Purchase window</th><th>Outlook</th><th class="num">Est. fare/person</th></tr></thead>
          <tbody>${rows}</tbody></table>
        <p class="advice"><strong>Bottom line:</strong> aim for the starred window — cheapest is usually ~6–13 weeks out. Holiday and summer routes sell out of cheap seats sooner.</p>
      </section>`;
    }

    // totals
    html += `<section class="card totals-card"><h2>Σ Estimated total</h2>
      <table class="table totals-table"><tbody>
        <tr><td>Flights${f.no_flight_needed ? "" : ` — ${usd(f.pp)} × ${seats} seat${seats !== 1 ? "s" : ""} (${esc(tripWord)})`}</td>
          <td class="num">${usd(p.totals.flights)}</td></tr>
        <tr class="row-grand"><td><strong>Estimated total</strong> <span class="fine">≈ ${usd(p.totals.per_person)}/person</span></td>
          <td class="num"><strong>${usd(p.totals.grand)}</strong></td></tr>
      </tbody></table>
      <div class="alert alert-dev">These are <strong>planning estimates</strong> from a pricing model — not live quotes. Verify real fares before you buy. Hotels, bags, seat fees, and rental cars aren't included.</div>
    </section>`;

    const el = document.getElementById("result");
    el.innerHTML = html;
    document.getElementById("planner").hidden = true;
    el.hidden = false;
    window.scrollTo(0, 0);
    const heading = el.querySelector("h1"); // move focus so AT announces the new view
    if (heading) { heading.setAttribute("tabindex", "-1"); heading.focus(); }
    document.getElementById("new-estimate").addEventListener("click", () => {
      el.hidden = true;
      document.getElementById("planner").hidden = false;
      renderPast();
      window.scrollTo(0, 0);
      document.getElementById("from-input").focus();
    });
  }

  // ======================================================= local history ==
  const HISTORY_KEY = "trip.general.estimates";
  const loadHistory = () => { try { return JSON.parse(localStorage.getItem(HISTORY_KEY)) || []; } catch { return []; } };
  function saveHistory(inputs, p) {
    const h = loadHistory();
    h.unshift({ when: Date.now(), inputs, from: p.route.from.iata, to: p.route.to.iata,
                label: `${p.route.from.iata} ${p.roundTrip ? "⇄" : "→"} ${p.route.to.iata}`,
                party: p.party.label, total: p.totals.grand });
    localStorage.setItem(HISTORY_KEY, JSON.stringify(h.slice(0, 8)));
  }
  function renderPast() {
    const h = loadHistory(), card = document.getElementById("past-card");
    card.hidden = h.length === 0;
    if (!h.length) return;
    document.getElementById("past-rows").innerHTML = h.map((e, idx) => `<tr>
      <td>${new Date(e.when).toLocaleDateString("en-US", { month: "short", day: "numeric" })}</td>
      <td>${esc(e.label)}</td>
      <td>${esc(e.party)}</td>
      <td class="num">${usd(e.total)}</td>
      <td><button class="past-link" data-idx="${idx}">view →</button></td>
    </tr>`).join("");
    card.querySelectorAll(".past-link").forEach((b) =>
      b.addEventListener("click", () => runEstimate(loadHistory()[Number(b.dataset.idx)].inputs, false)));
  }

  // ============================================================ form logic ==
  // Reusable airport-autocomplete widget (two on this page: From / To).
  function makeAutocomplete(inputId, hiddenId, listId) {
    const input = document.getElementById(inputId);
    const hidden = document.getElementById(hiddenId);
    const list = document.getElementById(listId);
    const status = document.getElementById(listId + "-status");
    let items = [], sel = -1, timer = null;

    // ARIA combobox wiring (WAI-ARIA 1.2 combobox + listbox popup)
    input.setAttribute("role", "combobox");
    input.setAttribute("aria-autocomplete", "list");
    input.setAttribute("aria-controls", listId);
    input.setAttribute("aria-expanded", "false");
    list.setAttribute("role", "listbox");
    const optId = (i) => `${listId}-opt-${i}`;
    const announce = (msg) => { if (status) status.textContent = msg; };

    const hideList = () => {
      list.hidden = true; list.innerHTML = ""; items = []; sel = -1;
      input.setAttribute("aria-expanded", "false");
      input.removeAttribute("aria-activedescendant");
    };
    const paintSel = () => {
      [...list.children].forEach((li, i) => {
        const on = i === sel;
        li.classList.toggle("sel", on);
        li.setAttribute("aria-selected", on ? "true" : "false");
      });
      if (sel >= 0) input.setAttribute("aria-activedescendant", optId(sel));
      else input.removeAttribute("aria-activedescendant");
    };
    const renderList = () => {
      list.innerHTML = items.map((a, i) => {
        const badge = CLASS_BADGE[a.cls];
        return `<li id="${optId(i)}" role="option" data-i="${i}" aria-selected="false">` +
          `<span class="code">${esc(a.iata)}</span><span>${esc(a.label)}</span>` +
          (badge ? `<span class="badge alt">${badge}</span>` : "") + `</li>`;
      }).join("");
      const has = items.length > 0;
      list.hidden = !has;
      input.setAttribute("aria-expanded", has ? "true" : "false");
      announce(has ? `${items.length} airport${items.length !== 1 ? "s" : ""} found — use up and down arrows to choose.`
                   : "No matching airports.");
      paintSel();
    };
    const choose = (i) => { const a = items[i]; if (!a) return;
      input.value = `${a.iata} — ${a.label}`; hidden.value = a.iata; hideList(); announce(""); };

    input.addEventListener("input", () => {
      hidden.value = ""; clearTimeout(timer);
      input.setCustomValidity("");
      const q = input.value.trim();
      if (q.length < 2) { hideList(); return; }
      timer = setTimeout(() => { items = searchAirports(q); sel = -1; renderList(); }, 120);
    });
    input.addEventListener("keydown", (e) => {
      if (list.hidden) return;
      if (e.key === "ArrowDown") { e.preventDefault(); sel = Math.min(sel + 1, items.length - 1); paintSel(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); sel = Math.max(sel - 1, 0); paintSel(); }
      else if (e.key === "Enter") { if (sel >= 0) { e.preventDefault(); choose(sel); } }
      else if (e.key === "Escape") hideList();
    });
    list.addEventListener("mousedown", (e) => {
      const li = e.target.closest("li[data-i]");
      if (li) { e.preventDefault(); choose(Number(li.dataset.i)); }
    });
    document.addEventListener("click", (e) => { if (!e.target.closest("#" + inputId + "-wrap")) hideList(); });

    const api = {
      get iata() { return hidden.value; },
      set(iata) {
        const a = BY_IATA[iata];
        if (!a) { hidden.value = ""; input.value = ""; return; }
        hidden.value = iata; input.value = `${iata} — ${label(a)}`;
      },
      // Resolve a typed value to an IATA code without needing the dropdown, so
      // keyboard / screen-reader / mobile users aren't forced to open the popup.
      // Accepts "SJC" or "SJC — San Jose, CA"; matches a standalone 3-letter code.
      resolve() {
        if (hidden.value) return hidden.value;
        const m = input.value.trim().toUpperCase().match(/\b([A-Z]{3})\b/);
        if (m && BY_IATA[m[1]]) api.set(m[1]);
        return hidden.value;
      },
      input,
    };
    return api;
  }

  const fromAC = makeAutocomplete("from-input", "from-iata", "from-results");
  const toAC = makeAutocomplete("to-input", "to-iata", "to-results");

  document.getElementById("swap-btn").addEventListener("click", () => {
    // swap the raw display + hidden values so typed-but-unconfirmed text survives
    const fi = document.getElementById("from-input"), fh = document.getElementById("from-iata");
    const ti = document.getElementById("to-input"), th = document.getElementById("to-iata");
    [fi.value, ti.value] = [ti.value, fi.value];
    [fh.value, th.value] = [th.value, fh.value];
  });

  // trip type (round trip / one way) toggles the return-date field
  const tripRadios = document.querySelectorAll('input[name="trip_type"]');
  const returnWrap = document.getElementById("return-wrap");
  const syncTrip = () => {
    const oneWay = document.querySelector('input[name="trip_type"]:checked').value === "oneway";
    returnWrap.style.visibility = oneWay ? "hidden" : "";
    returnWrap.setAttribute("aria-hidden", oneWay ? "true" : "false");
  };
  tripRadios.forEach((r) => r.addEventListener("change", syncTrip));

  const partyRadios = document.querySelectorAll('input[name="party"]');
  const syncParty = () => {
    const v = document.querySelector('input[name="party"]:checked');
    document.getElementById("custom-party").hidden = !(v && v.value === "custom");
  };
  partyRadios.forEach((r) => r.addEventListener("change", syncParty));

  // sensible default dates: ~2 months out, one-week trip
  const dDefault = addDays(today(), 60), rDefault = addDays(today(), 67);
  const departEl = document.getElementById("depart-date");
  const returnEl = document.getElementById("return-date");
  const minISO = isoOf(today());
  departEl.min = minISO; returnEl.min = minISO;
  departEl.value = isoOf(dDefault); returnEl.value = isoOf(rDefault);
  syncTrip(); syncParty();

  function showError(msg) {
    const el = document.getElementById("form-error");
    el.hidden = false; el.textContent = msg; // unhide first so role="alert" announces
    window.scrollTo(0, 0);
  }

  function runEstimate(inputs, save = true) {
    try {
      const party = partyFrom(inputs.party, inputs.adults, inputs.children, inputs.infants);
      if (party.people > 12) return showError("That's a big group — cap is 12 people per estimate.");
      const p = computeEstimate({
        from: inputs.from, to: inputs.to, depart: fromISO(inputs.depart),
        ret: inputs.ret ? fromISO(inputs.ret) : null,
        roundTrip: inputs.roundTrip, party,
        purchase: inputs.asOf ? fromISO(inputs.asOf) : today(),
      });
      if (save) saveHistory(inputs, p);
      document.getElementById("form-error").hidden = true;
      render(p);
    } catch (err) { showError(err.message); }
  }

  document.getElementById("trip-form").addEventListener("submit", (e) => {
    e.preventDefault();
    const flag = (ac, msg) => {
      ac.input.focus();
      ac.input.setCustomValidity(msg); ac.input.reportValidity();
      setTimeout(() => ac.input.setCustomValidity(""), 1800);
    };
    if (!fromAC.resolve()) return flag(fromAC, "Pick your departure airport from the suggestions");
    if (!toAC.resolve()) return flag(toAC, "Pick your destination airport from the suggestions");

    const roundTrip = document.querySelector('input[name="trip_type"]:checked').value === "roundtrip";
    const inputs = {
      from: fromAC.iata, to: toAC.iata,
      roundTrip,
      depart: departEl.value,
      ret: roundTrip ? returnEl.value : null,
      asOf: isoOf(today()),
      party: document.querySelector('input[name="party"]:checked').value,
      adults: Math.max(1, Number(document.getElementById("adults").value) || 1),
      children: Math.max(0, Number(document.getElementById("children").value) || 0),
      infants: Math.max(0, Number(document.getElementById("infants").value) || 0),
    };
    if (!inputs.depart) return showError("Pick a departure date.");
    if (roundTrip && !inputs.ret) return showError("Pick a return date (or switch to one-way).");
    runEstimate(inputs);
  });

  renderPast();
})();
