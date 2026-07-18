// Chicago 2027 Trip Planner — planner form behavior (vanilla JS, no deps)
(function () {
  "use strict";

  // ---------- airport autocomplete ----------
  const input = document.getElementById("airport-input");
  const hidden = document.getElementById("airport-iata");
  const list = document.getElementById("airport-results");
  if (input) {
    let items = [];
    let sel = -1;
    let timer = null;

    const hide = () => { list.hidden = true; list.innerHTML = ""; items = []; sel = -1; };

    const renderList = () => {
      list.innerHTML = items.map((a, i) =>
        `<li data-i="${i}" class="${i === sel ? "sel" : ""}">` +
        `<span class="code">${a.iata}</span><span>${a.label}</span>` +
        `<span class="badge ${a.nonstop ? "" : "alt"}">${a.nonstop ? "nonstop" : "likely 1-stop"}</span>` +
        `</li>`).join("");
      list.hidden = items.length === 0;
    };

    const choose = (i) => {
      const a = items[i];
      if (!a) return;
      input.value = `${a.iata} — ${a.label}`;
      hidden.value = a.iata;
      hide();
    };

    input.addEventListener("input", () => {
      hidden.value = "";
      clearTimeout(timer);
      const q = input.value.trim();
      if (q.length < 2) { hide(); return; }
      timer = setTimeout(() => {
        fetch(`/api/airports?q=${encodeURIComponent(q)}`)
          .then((r) => (r.ok ? r.json() : []))
          .then((data) => { items = data; sel = -1; renderList(); })
          .catch(hide);
      }, 160);
    });

    input.addEventListener("keydown", (e) => {
      if (list.hidden) return;
      if (e.key === "ArrowDown") { e.preventDefault(); sel = Math.min(sel + 1, items.length - 1); renderList(); }
      else if (e.key === "ArrowUp") { e.preventDefault(); sel = Math.max(sel - 1, 0); renderList(); }
      else if (e.key === "Enter") { if (sel >= 0) { e.preventDefault(); choose(sel); } }
      else if (e.key === "Escape") { hide(); }
    });

    list.addEventListener("mousedown", (e) => {
      const li = e.target.closest("li[data-i]");
      if (li) { e.preventDefault(); choose(Number(li.dataset.i)); }
    });

    document.addEventListener("click", (e) => {
      if (!e.target.closest(".autocomplete")) hide();
    });
  }

  // ---------- custom dates toggle ----------
  const customDates = document.getElementById("custom-dates");
  const standardPanel = document.getElementById("standard-dates");
  const customPanel = document.getElementById("custom-dates-panel");
  if (customDates) {
    const sync = () => {
      customPanel.hidden = !customDates.checked;
      standardPanel.style.display = customDates.checked ? "none" : "";
    };
    customDates.addEventListener("change", sync);
    sync();
  }

  // ---------- custom party toggle ----------
  const partyRadios = document.querySelectorAll('input[name="party"]');
  const customParty = document.getElementById("custom-party");
  if (partyRadios.length) {
    const sync = () => {
      const v = document.querySelector('input[name="party"]:checked');
      customParty.hidden = !(v && v.value === "custom");
    };
    partyRadios.forEach((r) => r.addEventListener("change", sync));
    sync();
  }

  // ---------- car toggle ----------
  const needCar = document.getElementById("need-car");
  const carOptions = document.getElementById("car-options");
  if (needCar) {
    const sync = () => { carOptions.style.opacity = needCar.checked ? "" : "0.35"; };
    needCar.addEventListener("change", sync);
    sync();
  }

  // ---------- submit guard: airport must be chosen from the list ----------
  const form = document.getElementById("trip-form");
  if (form) {
    form.addEventListener("submit", (e) => {
      if (!hidden.value) {
        e.preventDefault();
        input.focus();
        input.setCustomValidity("Pick your airport from the suggestions");
        input.reportValidity();
        setTimeout(() => input.setCustomValidity(""), 1600);
      }
    });
  }
})();
