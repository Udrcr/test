const MEALS = ["breakfast", "lunch", "dinner", "snack"];
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const r0 = (n) => Math.round(n || 0);
const r1 = (n) => Math.round((n || 0) * 10) / 10;

const state = { day: todayISO(), entries: [], goals: null, food: null };

function todayISO(d = new Date()) {
  const z = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
  return z.toISOString().slice(0, 10);
}
function shiftDay(iso, n) {
  const d = new Date(iso + "T12:00:00"); d.setDate(d.getDate() + n); return todayISO(d);
}
function defaultMeal() {
  const h = new Date().getHours();
  return h < 11 ? "breakfast" : h < 15 ? "lunch" : h < 21 ? "dinner" : "snack";
}
async function api(path, opts = {}) {
  const res = await fetch(path, { headers: { "Content-Type": "application/json" }, ...opts });
  if (!res.ok) {
    let msg = res.statusText;
    try { msg = (await res.json()).detail || msg; } catch {}
    throw new Error(msg);
  }
  return res.json();
}
function toast(msg) {
  const t = $("#toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => (t.hidden = true), 2200);
}
function esc(s) { return String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c])); }

// ------------------------------------------------------------------ rendering
function renderDate() {
  const t = todayISO();
  const label = state.day === t ? "Today" : state.day === shiftDay(t, -1) ? "Yesterday" :
    new Date(state.day + "T12:00:00").toLocaleDateString(undefined, { weekday: "short", month: "short", day: "numeric" });
  $("#dateLabel").textContent = label;
  $("#datePicker").value = state.day;
}

function totals() {
  return state.entries.reduce((a, e) => {
    a.calories += e.calories; a.protein += e.protein; a.carbs += e.carbs; a.fat += e.fat; return a;
  }, { calories: 0, protein: 0, carbs: 0, fat: 0 });
}

function renderSummary() {
  const g = state.goals, t = totals();
  const C = 2 * Math.PI * 52, ring = $("#calRing");
  const pct = Math.min(t.calories / (g.calories || 1), 1);
  ring.style.strokeDasharray = C;
  ring.style.strokeDashoffset = C * (1 - pct);
  const left = g.calories - t.calories;
  ring.classList.toggle("over", left < 0);
  $("#calLeft").textContent = r0(Math.abs(left));
  $("#calLeftLabel").textContent = left < 0 ? "kcal over" : "kcal left";
  $("#calEaten").textContent = r0(t.calories);
  $("#calGoal").textContent = r0(g.calories);
  for (const el of $$(".macro")) {
    const k = el.dataset.k;
    el.querySelector(".val").textContent = `${r0(t[k])} / ${r0(g[k])} g`;
    el.querySelector("i").style.width = Math.min(100, (t[k] / (g[k] || 1)) * 100) + "%";
    el.classList.toggle("over", t[k] > g[k] * 1.05);
  }
}

function renderMeals() {
  $("#meals").innerHTML = MEALS.map((m) => {
    const items = state.entries.filter((e) => e.meal === m);
    const kcal = items.reduce((s, e) => s + e.calories, 0);
    return `<div class="card meal">
      <h3>${m[0].toUpperCase() + m.slice(1)} <span>${r0(kcal)} kcal</span></h3>
      ${items.length ? `<ul class="entries">${items.map((e) => `
        <li>
          <div class="info">
            <div class="name">${esc(e.name)}</div>
            <div class="meta">${e.amount ? esc(e.amount) + " · " : ""}<span class="p">P ${r0(e.protein)}</span> · <span class="c">C ${r0(e.carbs)}</span> · <span class="f">F ${r0(e.fat)}</span></div>
          </div>
          <div class="kcal">${r0(e.calories)}</div>
          <button class="del" data-id="${e.id}" aria-label="Delete">✕</button>
        </li>`).join("")}</ul>` : `<div class="empty">Nothing logged</div>`}
    </div>`;
  }).join("");
}

async function renderHistory() {
  const data = await api(`/api/history?days=14&end=${state.day}`);
  const svg = $("#histChart"), W = 320, H = 110, pad = 14;
  const goal = state.goals.calories;
  const max = Math.max(goal * 1.2, ...data.map((d) => d.calories));
  const bw = W / data.length;
  const y = (v) => H - pad - (v / max) * (H - pad - 6);
  let html = `<line x1="0" x2="${W}" y1="${y(goal)}" y2="${y(goal)}"/>`;
  data.forEach((d, i) => {
    const h = H - pad - y(d.calories);
    const cls = ["d", d.calories > goal * 1.05 ? "over" : "", d.day === state.day ? "today" : ""].join(" ");
    html += `<rect class="${cls}" x="${i * bw + 3}" y="${y(d.calories)}" width="${bw - 6}" height="${Math.max(h, 0)}" rx="2"><title>${d.day}: ${d.calories} kcal · P${d.protein} C${d.carbs} F${d.fat}</title></rect>`;
    if (i % 2 === 1 || data.length <= 7) html += `<text x="${i * bw + bw / 2}" y="${H - 2}" text-anchor="middle">${+d.day.slice(8)}</text>`;
  });
  svg.innerHTML = html;
  const logged = data.filter((d) => d.calories > 0);
  $("#avgLabel").textContent = logged.length
    ? `avg ${r0(logged.reduce((s, d) => s + d.calories, 0) / logged.length)} kcal · ${r0(logged.reduce((s, d) => s + d.protein, 0) / logged.length)} g protein`
    : "";
}

async function load() {
  renderDate();
  state.entries = await api(`/api/entries?day=${state.day}`);
  renderSummary(); renderMeals(); renderHistory();
}

// ------------------------------------------------------------------ sheets
function openSheet(id) { $(id).hidden = false; }
function closeSheet(id) { $(id).hidden = true; if (id === "#addSheet") stopScan(); }
$$(".sheet").forEach((s) => {
  s.addEventListener("click", (e) => { if (e.target === s || e.target.closest("[data-close]")) closeSheet("#" + s.id); });
});
document.addEventListener("keydown", (e) => {
  if (e.key === "Escape") $$(".sheet").filter((s) => !s.hidden).forEach((s) => closeSheet("#" + s.id));
});

$$(".mealSel").forEach((sel) => (sel.innerHTML = MEALS.map((m) => `<option value="${m}">${m[0].toUpperCase() + m.slice(1)}</option>`).join("")));

function switchTab(name) {
  $$(".tabs button").forEach((b) => b.classList.toggle("on", b.dataset.tab === name));
  $$(".tab").forEach((p) => (p.hidden = p.dataset.pane !== name));
  if (name === "recent") loadRecent();
  if (name !== "barcode") stopScan();
  if (name === "search") $("#q").focus();
}
$$(".tabs button").forEach((b) => b.addEventListener("click", () => switchTab(b.dataset.tab)));

$("#openAdd").addEventListener("click", () => {
  $$(".mealSel").forEach((s) => (s.value = defaultMeal()));
  openSheet("#addSheet"); switchTab("search");
});

// ------------------------------------------------------------------ search
function foodRow(f) {
  const per = f.serving_g ? `${r0(f.kcal_100g * f.serving_g / 100)} kcal / ${esc(f.serving_label || f.serving_g + " g")}` : `${r0(f.kcal_100g)} kcal / 100 g`;
  return `<div class="name">${esc(f.name)}<span class="tag">${f.source === "USDA" ? "USDA" : "OFF"}</span></div>
    <div class="meta">${f.brand ? esc(f.brand) + " · " : ""}${per} · P${r0(f.protein_100g)} C${r0(f.carbs_100g)} F${r0(f.fat_100g)} per 100 g</div>`;
}
function renderResults(list, el) {
  el.innerHTML = list.map((f, i) => `<li data-i="${i}">${foodRow(f)}</li>`).join("");
  el._foods = list;
}
let searchSeq = 0;
async function runSearch() {
  const q = $("#q").value.trim();
  if (q.length < 2) return;
  const seq = ++searchSeq;
  $("#searchStatus").textContent = "Searching…";
  try {
    const data = await api(`/api/search?q=${encodeURIComponent(q)}&source=${$("#src").value}`);
    if (seq !== searchSeq) return;
    renderResults(data.results, $("#results"));
    $("#searchStatus").textContent = (data.results.length ? `${data.results.length} results` : "No results") +
      (data.errors.length ? ` · couldn't reach ${data.errors.join(", ")}` : "");
  } catch (e) { $("#searchStatus").textContent = "Search failed: " + e.message; }
}
$("#searchForm").addEventListener("submit", (e) => { e.preventDefault(); runSearch(); });
let debounce;
$("#q").addEventListener("input", () => { clearTimeout(debounce); debounce = setTimeout(runSearch, 450); });
$("#src").addEventListener("change", runSearch);

for (const id of ["#results", "#recentList"]) {
  $(id).addEventListener("click", (e) => {
    const li = e.target.closest("li[data-i]"); if (!li) return;
    openPortion($(id)._foods[+li.dataset.i]);
  });
}

async function loadRecent() {
  const list = await api("/api/recent");
  if (!list.length) { $("#recentList").innerHTML = `<li class="empty">Foods you log will show up here.</li>`; return; }
  renderResults(list, $("#recentList"));
}

// ------------------------------------------------------------------ portion picker
function openPortion(f) {
  state.food = f;
  $("#pName").textContent = f.name;
  $("#pBrand").textContent = [f.brand, f.source].filter(Boolean).join(" · ");
  const units = [];
  if (f.serving_g) units.push({ v: "serving", t: `serving (${f.serving_label || f.serving_g + " g"})` });
  units.push({ v: "g", t: "grams" }, { v: "oz", t: "ounces" });
  $("#pUnit").innerHTML = units.map((u) => `<option value="${u.v}">${esc(u.t)}</option>`).join("");
  $("#pQty").value = f.serving_g ? 1 : 100;
  $("#pMeal").value = $("#manualForm .mealSel").value || defaultMeal();
  $("#pPer100").textContent = `Per 100 g: ${r0(f.kcal_100g)} kcal · P ${r1(f.protein_100g)} · C ${r1(f.carbs_100g)} · F ${r1(f.fat_100g)}`;
  updatePreview();
  openSheet("#portionSheet");
}
function portionGrams() {
  const q = parseFloat($("#pQty").value) || 0, u = $("#pUnit").value;
  return u === "serving" ? q * state.food.serving_g : u === "oz" ? q * 28.3495 : q;
}
function portionMacros() {
  const f = state.food, k = portionGrams() / 100;
  return { calories: r1(f.kcal_100g * k), protein: r1(f.protein_100g * k), carbs: r1(f.carbs_100g * k), fat: r1(f.fat_100g * k) };
}
function updatePreview() {
  const m = portionMacros();
  $("#pPreview").innerHTML = `<div><b>${r0(m.calories)}</b><span>kcal</span></div><div><b class="p">${r0(m.protein)}</b><span>protein</span></div><div><b class="c">${r0(m.carbs)}</b><span>carbs</span></div><div><b class="f">${r0(m.fat)}</b><span>fat</span></div>`;
}
$("#pQty").addEventListener("input", updatePreview);
$("#pUnit").addEventListener("change", () => {
  $("#pQty").value = $("#pUnit").value === "serving" ? 1 : $("#pUnit").value === "oz" ? 4 : 100;
  updatePreview();
});
$("#pAdd").addEventListener("click", async () => {
  const f = state.food, q = parseFloat($("#pQty").value) || 0, u = $("#pUnit").value;
  const amount = u === "serving" ? `${q} serving${q === 1 ? "" : "s"}` : `${q} ${u}`;
  await api("/api/entries", { method: "POST", body: JSON.stringify({
    day: state.day, meal: $("#pMeal").value, name: f.name, brand: f.brand || "", source: f.source,
    amount, ...portionMacros(), food: f,
  }) });
  closeSheet("#portionSheet"); closeSheet("#addSheet");
  toast(`Added ${f.name}`); load();
});

// ------------------------------------------------------------------ manual
$("#manualForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const d = Object.fromEntries(new FormData(e.target));
  await api("/api/entries", { method: "POST", body: JSON.stringify({
    day: state.day, meal: d.meal, name: d.name, source: "manual", amount: "",
    calories: +d.calories || 0, protein: +d.protein || 0, carbs: +d.carbs || 0, fat: +d.fat || 0,
  }) });
  e.target.reset(); closeSheet("#addSheet"); toast("Added"); load();
});

// ------------------------------------------------------------------ barcode
async function lookupBarcode(code) {
  $("#barcodeStatus").textContent = `Looking up ${code}…`;
  try {
    const f = await api(`/api/barcode/${encodeURIComponent(code)}`);
    $("#barcodeStatus").textContent = "";
    openPortion(f);
  } catch (e) { $("#barcodeStatus").textContent = e.message; }
}
$("#barcodeForm").addEventListener("submit", (e) => {
  e.preventDefault(); const c = $("#barcodeInput").value.trim(); if (c) lookupBarcode(c);
});

let stream = null, scanning = false;
$("#startScan").addEventListener("click", async () => {
  if (!("BarcodeDetector" in window)) {
    $("#barcodeStatus").textContent = "Camera scanning isn't supported in this browser (works in Chrome on Android). Type the number instead.";
    return;
  }
  try {
    const detector = new BarcodeDetector({ formats: ["ean_13", "ean_8", "upc_a", "upc_e"] });
    stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
    const video = $("#video"); video.srcObject = stream; await video.play();
    $("#scanner").hidden = false; scanning = true;
    $("#barcodeStatus").textContent = "Point the camera at a barcode…";
    const tick = async () => {
      if (!scanning) return;
      try {
        const codes = await detector.detect(video);
        if (codes.length) { const c = codes[0].rawValue; stopScan(); $("#barcodeInput").value = c; lookupBarcode(c); return; }
      } catch {}
      requestAnimationFrame(tick);
    };
    tick();
  } catch (e) { $("#barcodeStatus").textContent = "Camera error: " + e.message; }
});
function stopScan() {
  scanning = false;
  if (stream) { stream.getTracks().forEach((t) => t.stop()); stream = null; }
  $("#scanner").hidden = true;
}

// ------------------------------------------------------------------ goals
$("#openGoals").addEventListener("click", () => {
  const f = $("#goalsForm");
  for (const k of ["calories", "protein", "carbs", "fat"]) f.elements[k].value = r0(state.goals[k]);
  goalsMath(); openSheet("#goalsSheet");
});
function goalsMath() {
  const f = $("#goalsForm").elements;
  const kcal = (+f.protein.value || 0) * 4 + (+f.carbs.value || 0) * 4 + (+f.fat.value || 0) * 9;
  $("#goalsMath").textContent = `Macros add up to ${r0(kcal)} kcal (protein & carbs 4 kcal/g, fat 9 kcal/g).`;
}
$("#goalsForm").addEventListener("input", goalsMath);
$("#goalsForm").addEventListener("submit", async (e) => {
  e.preventDefault();
  const d = Object.fromEntries([...new FormData(e.target)].map(([k, v]) => [k, +v || 0]));
  state.goals = await api("/api/goals", { method: "PUT", body: JSON.stringify(d) });
  closeSheet("#goalsSheet"); toast("Goals saved"); load();
});

// ------------------------------------------------------------------ day nav + delete
$("#prevDay").addEventListener("click", () => { state.day = shiftDay(state.day, -1); load(); });
$("#nextDay").addEventListener("click", () => { state.day = shiftDay(state.day, 1); load(); });
$("#datePicker").addEventListener("change", (e) => { if (e.target.value) { state.day = e.target.value; load(); } });
$("#meals").addEventListener("click", async (e) => {
  const b = e.target.closest(".del"); if (!b) return;
  await api(`/api/entries/${b.dataset.id}`, { method: "DELETE" });
  load();
});

(async () => { state.goals = await api("/api/goals"); load(); })();
