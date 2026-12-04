(() => {
  const api = (p, q = {}) => `/api/${p}?` + new URLSearchParams(q);
  const toLogin = () => { location.href = "/giris?hata=3"; };
  const tl = new Intl.NumberFormat("tr-TR", { maximumFractionDigits: 0 });
  const fmtTL = v => (v < 0 ? "−" : "") + tl.format(Math.abs(v)) + " ₺";
  const fmtDay = iso => { const [y, m, d] = iso.split("-"); return `${d}.${m}.${y}`; };
  const css = n => getComputedStyle(document.documentElement).getPropertyValue(n).trim();
  const $ = id => document.getElementById(id);
  const esc = s => String(s ?? "").replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

  const STATIK = document.body.dataset.statik === "1";
  let state = { bas: null, bit: null, days: 28, data: null };
  let chart;

  function showError(msg) { const b = $("errbox"); b.textContent = msg; b.style.display = msg ? "block" : "none"; }

  async function load() {
    const q = {};
    if (state.bas) q.bas = state.bas;
    if (state.bit) q.bit = state.bit;
    try {
      // Statik demo (GitHub Pages): sunucu yok, dönemler önceden hesaplanıp JSON olarak yayınlanır.
      const r = await fetch(STATIK ? `veri/ozet-${state.days}.json` : api("ozet", q));
      if (r.status === 401) return toLogin();
      const j = await r.json();
      if (!r.ok) throw new Error(j.detail || "Veri alınamadı");
      showError("");
      state.data = j;
      render(j);
    } catch (e) { showError(e.message); }
  }

  function render(d) {
    $("demobar").hidden = !d.demo;
    if (!STATIK) $("askcard").hidden = !d.soru_acik;
    if (STATIK) { $("bas").disabled = $("bit").disabled = true; $("bas").title = $("bit").title = "Statik demoda hazır dönemler kullanılır"; }
    document.querySelector(".upload-card").hidden = !!d.demo;
    const v = d.veri, a = d.aralik;
    const ageDays = Math.round((Date.now() - new Date(v.son_gun + "T23:59:59")) / 864e5);
    $("fresh").innerHTML = `Veri <b>${esc(v.son_siparis)}</b> tarihli son siparişe kadar · dosya ${esc(v.dosya_zamani)}` +
      (ageDays > 7 && !d.demo ? ` · <span class="stale">${ageDays} gündür yeni veri yok</span>` : "");
    $("bas").value = a.bas; $("bit").value = a.bit;
    $("bas").min = $("bit").min = v.ilk_gun; $("bas").max = $("bit").max = v.son_gun;
    $("rangenote").textContent = a.onceki_tam
      ? `${a.gun} gün; önceki dönem ${fmtDay(a.onceki_bas)} – ${fmtDay(a.onceki_bit)} ile karşılaştırılıyor`
      : `${a.gun} gün; önceki eşit dönem için yeterli veri yok, karşılaştırma gösterilmiyor`;

    $("kpis").innerHTML = d.kpi.map((k, i) => `
      <div class="card kpi${i === 0 ? " hero" : ""}">
        <div class="lbl">${esc(k.ad)}</div>
        <div class="val">${esc(k.deger)}</div>
        <div class="d">${k.degisim ? `<span class="${k.yon}">${esc(k.degisim)}</span> · ` : ""}önceki ${esc(k.onceki)}</div>
      </div>`).join("");

    $("alerts").innerHTML = d.uyarilar.length ? d.uyarilar.map(u => `
      <div class="alert ${esc(u.seviye)}"><span class="tag">${esc(u.etiket)}</span><b>${esc(u.baslik)}</b><p>${esc(u.ayrinti)}</p></div>`).join("")
      : `<div class="empty">Bu dönem için uyarı yok.</div>`;

    drawChart(d.gunluk);
    drawExtra(d);
    drawStatus(d);
    drawTable();

    const q = v.kalite.length ? `<ul>${v.kalite.map(n => `<li>${esc(n)}</li>`).join("")}</ul>` : "";
    $("foot").innerHTML = `Net kâr = brüt satış − komisyon − kargo − ürün maliyeti; KDV ve reklam gideri dahil değil. ` +
      `İade oranı ve stok süresi seçilen dönemin son 28 gününe göre. Dosya: ${esc(v.siparis_dosyasi)}.${q}`;
  }

  function drawChart(rows) {
    const labels = rows.map(r => r.gun.slice(8, 10) + "." + r.gun.slice(5, 7));
    const data = rows.map(r => r.net);
    const ink2 = css("--ink2"), line = css("--line"), bar = css("--bar");
    const cfg = {
      type: "bar",
      data: { labels, datasets: [{ label: "Net kâr", data, backgroundColor: bar, borderRadius: 3,
        borderSkipped: "start", maxBarThickness: 28, categoryPercentage: 0.85, barPercentage: 0.9 }] },
      options: {
        responsive: true, maintainAspectRatio: false, animation: { duration: 200 },
        interaction: { mode: "index", intersect: false },
        plugins: {
          legend: { display: false },
          tooltip: { callbacks: {
            title: items => fmtDay(rows[items[0].dataIndex].gun),
            label: it => {
              const r = rows[it.dataIndex];
              return [`Net kâr: ${fmtTL(r.net)}`, `Brüt satış: ${fmtTL(r.brut)}`, `Sipariş: ${r.siparis}`];
            } } },
        },
        scales: {
          x: { grid: { display: false }, ticks: { color: ink2, maxRotation: 0, autoSkipPadding: 10 } },
          y: { grid: { color: line }, border: { display: false }, ticks: { color: ink2, callback: fmtTL, maxTicksLimit: 6 } },
        },
      },
    };
    if (chart) chart.destroy();
    chart = new Chart($("chart"), cfg);
  }

  // Sıralanabilir tablolar: her tablonun kendi sütunları ve sıralama durumu var.
  const n = v => v == null ? "—" : tl.format(v);
  const p = v => v == null ? "—" : (v < 0 ? "−" : "") + "%" + Math.abs(v * 100).toLocaleString("tr-TR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  const cost = v => v ? "−" + tl.format(v) + " ₺" : "0 ₺";
  const TABLES = {
    "tbl-kar": {
      sort: { k: "net", dir: -1 },
      row: r => `<td>${esc(r.urun)}</td><td>${n(r.adet)}</td><td>${fmtTL(r.brut)}</td>
        <td class="muted">${cost(r.komisyon)}</td><td class="muted">${cost(r.kargo)}</td><td class="muted">${cost(r.maliyet)}</td>
        <td class="${r.net < 0 ? "neg" : ""}">${fmtTL(r.net)}</td><td class="${r.marj < 0 ? "neg" : ""}">${p(r.marj)}</td>
        <td class="${r.adet_basi < 0 ? "neg" : ""}">${r.adet_basi == null ? "—" : fmtTL(r.adet_basi)}</td>`,
      foot: t => `<tr><td>Toplam</td><td>${n(t.adet)}</td><td>${fmtTL(t.brut)}</td><td>${cost(t.komisyon)}</td>
        <td>${cost(t.kargo)}</td><td>${cost(t.maliyet)}</td><td class="${t.net < 0 ? "neg" : ""}">${fmtTL(t.net)}</td>
        <td>${p(t.marj)}</td><td></td></tr>`,
    },
    "tbl-stok": {
      sort: { k: "gun_yeter", dir: 1 },
      row: r => `<td>${esc(r.urun)}</td><td>${n(r.adet)}</td><td>${p(r.iade)}</td><td>${n(r.stok)}</td>
        <td class="${r.gun_yeter != null && r.gun_yeter < 7 ? "low" : ""}">${n(r.gun_yeter)}</td>`,
    },
  };

  function drawTable() {
    for (const [id, t] of Object.entries(TABLES)) {
      const { k, dir } = t.sort;
      const rows = [...state.data.urunler].sort((a, b) => {
        const x = a[k], y = b[k];
        if (x == null) return 1; if (y == null) return -1;
        return (typeof x === "string" ? x.localeCompare(y, "tr") : x - y) * dir;
      });
      document.querySelector(`#${id} tbody`).innerHTML = rows.map(r => `<tr>${t.row(r)}</tr>`).join("");
      if (t.foot && state.data.urun_toplam) document.querySelector(`#${id} tfoot`).innerHTML = t.foot(state.data.urun_toplam);
      document.querySelectorAll(`#${id} th`).forEach(th => th.setAttribute("aria-sort",
        th.dataset.k === k ? (dir > 0 ? "ascending" : "descending") : "none"));
    }
  }

  for (const [id, t] of Object.entries(TABLES)) {
    document.querySelectorAll(`#${id} th`).forEach(th => th.addEventListener("click", () => {
      const k = th.dataset.k;
      t.sort = { k, dir: t.sort.k === k ? -t.sort.dir : (k === "urun" ? 1 : -1) };
      drawTable();
    }));
  }

  document.querySelectorAll("#presets button").forEach(b => b.addEventListener("click", () => {
    document.querySelectorAll("#presets button").forEach(x => x.setAttribute("aria-pressed", x === b));
    const end = state.data ? state.data.veri.son_gun : null;
    state.days = +b.dataset.days;
    if (end) {
      const s = new Date(end + "T00:00:00Z"); s.setUTCDate(s.getUTCDate() - state.days + 1);
      state.bas = s.toISOString().slice(0, 10); state.bit = end;
    }
    load();
  }));

  ["bas", "bit"].forEach(id => $(id).addEventListener("change", () => {
    state.bas = $("bas").value; state.bit = $("bit").value;
    document.querySelectorAll("#presets button").forEach(x => x.setAttribute("aria-pressed", "false"));
    load();
  }));

  document.querySelectorAll(".upload form").forEach(f => f.addEventListener("submit", async ev => {
    ev.preventDefault();
    const msg = f.querySelector(".msg"), btn = f.querySelector("button");
    const fd = new FormData(f); fd.append("tur", f.dataset.tur);
    btn.disabled = true; msg.className = "msg"; msg.textContent = "Yükleniyor…";
    try {
      const r = await fetch(api("yukle"), { method: "POST", body: fd });
      if (r.status === 401) return toLogin();
      const j = await r.json();
      if (!r.ok) throw new Error(j.detail || "Yüklenemedi");
      msg.className = "msg ok"; msg.textContent = j.mesaj; f.reset();
      state.bas = state.bit = null; load();
    } catch (e) { msg.className = "msg err"; msg.textContent = e.message; }
    finally { btn.disabled = false; }
  }));

  matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => redrawAll());

  // ---------------------------------------------------------------- ek grafikler
  const charts = {};
  const pct1 = v => (v < 0 ? "−" : "") + "%" + Math.abs(v).toLocaleString("tr-TR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  function baseScales(horizontal, fmt) {
    const ink2 = css("--ink2"), line = css("--line");
    const val = { grid: { color: line }, border: { display: false }, ticks: { color: ink2, callback: fmt, maxTicksLimit: 6 } };
    const cat = { grid: { display: false }, ticks: { color: ink2, autoSkip: false } };
    return horizontal ? { x: val, y: cat } : { x: cat, y: val };
  }
  function draw(id, cfg) {
    if (charts[id]) charts[id].destroy();
    charts[id] = new Chart($(id), cfg);
  }

  function drawExtra(d) {
    const t = d.urun_toplam;
    if (!t) return;
    // 1) Şelale: brüt → − komisyon → − kargo → − maliyet → net
    const B = t.brut, k = t.komisyon, s = t.kargo, m = t.maliyet, N = t.net;
    const steps = [["Brüt satış", [0, B], B], ["Komisyon", [B - k, B], -k], ["Kargo", [B - k - s, B - k], -s],
                   ["Ürün maliyeti", [N, B - k - s], -m], ["Net kâr", [0, N], N]];
    const total = css("--c1"), muted = css("--muted-bar");
    draw("ch-selale", {
      type: "bar",
      data: { labels: steps.map(x => [x[0], fmtTL(x[2])]),
              datasets: [{ data: steps.map(x => x[1]), backgroundColor: steps.map((x, i) => i === 0 || i === 4 ? total : muted),
                           borderRadius: 3, borderSkipped: false, maxBarThickness: 70 }] },
      options: { responsive: true, maintainAspectRatio: false, animation: { duration: 200 },
        plugins: { legend: { display: false }, tooltip: { callbacks: {
          title: it => steps[it[0].dataIndex][0],
          label: it => { const v = steps[it.dataIndex][2]; return `${fmtTL(v)} · brüt satışın ${pct1(v / B * 100)}`; } } } },
        scales: baseScales(false, fmtTL) },
    });

    // 2) Ürünlere göre net kâr (büyükten küçüğe)
    const byNet = [...d.urunler].sort((a, b) => b.net - a.net);
    draw("ch-urun", {
      type: "bar",
      data: { labels: byNet.map(u => u.urun),
              datasets: [{ label: "Net kâr", data: byNet.map(u => u.net), backgroundColor: css("--c1"),
                           borderRadius: 3, maxBarThickness: 18 }] },
      options: { indexAxis: "y", responsive: true, maintainAspectRatio: false, animation: { duration: 200 },
        plugins: { legend: { display: false }, tooltip: { callbacks: {
          label: it => { const u = byNet[it.dataIndex]; return [`Net kâr: ${fmtTL(u.net)}`, `Marj: ${u.marj == null ? "—" : pct1(u.marj * 100)}`]; } } } },
        scales: baseScales(true, fmtTL) },
    });

    // 3) Satış her üründe nereye gidiyor (brüt satışın yüzdesi, brüte göre sıralı)
    const byGross = [...d.urunler].filter(u => u.brut > 0).sort((a, b) => b.brut - a.brut);
    const share = key => byGross.map(u => u[key] / u.brut * 100);
    const series = [["Net kâr", "net", "--c1"], ["Ürün maliyeti", "maliyet", "--c2"], ["Kargo", "kargo", "--c3"], ["Komisyon", "komisyon", "--c4"]];
    // Eksen: zarar eden ürün varsa sıfırın solu, giderler brütü aşıyorsa %100'ün sağı; yoksa 0-100.
    const lo = Math.min(0, ...byGross.map(u => u.net / u.brut * 100));
    const hi = Math.max(100, ...byGross.map(u => series.reduce((s, [, k]) => s + Math.max(0, u[k]), 0) / u.brut * 100));
    draw("ch-kirilim", {
      type: "bar",
      data: { labels: byGross.map(u => u.urun),
              datasets: series.map(([label, key, color]) => ({ label, data: share(key), backgroundColor: css(color),
                                                               borderColor: css("--surface"), borderWidth: 1, maxBarThickness: 18 })) },
      options: { indexAxis: "y", responsive: true, maintainAspectRatio: false, animation: { duration: 200 },
        interaction: { mode: "index", intersect: false },
        plugins: { legend: { position: "top", align: "start", labels: { color: css("--ink2"), boxWidth: 12, boxHeight: 12 } },
          tooltip: { callbacks: {
            title: it => `${byGross[it[0].dataIndex].urun} · brüt ${fmtTL(byGross[it[0].dataIndex].brut)}`,
            label: it => { const u = byGross[it.dataIndex], key = series[it.datasetIndex][1];
                           return `${series[it.datasetIndex][0]}: ${pct1(it.raw)} (${fmtTL(u[key])})`; } } } },
        scales: { x: { stacked: true, grid: { color: css("--line") }, border: { display: false },
                       min: Math.floor(lo / 10) * 10, max: Math.ceil(hi / 10) * 10,
                       ticks: { color: css("--ink2"), stepSize: 10,
                                callback: v => v % 20 ? "" : (v < 0 ? "−" : "") + "%" + Math.abs(v) } },
                  y: { stacked: true, grid: { display: false }, ticks: { color: css("--ink2"), autoSkip: false } } } },
    });
  }

  // ---------------------------------------------------------------- tema seçici
  function currentTheme() { return document.documentElement.getAttribute("data-theme") || "auto"; }
  function markTheme() {
    document.querySelectorAll(".theme button").forEach(b => b.setAttribute("aria-pressed", b.dataset.tema === currentTheme()));
  }
  function redrawAll() { if (state.data) { drawChart(state.data.gunluk); drawExtra(state.data); drawStatus(state.data); } }

  // ---------------------------------------------------------------- sipariş durumları
  const STATUS_COLOR = { teslim: "--c1", iade: "--c2", iptal: "--c4" };
  function drawStatus(d) {
    const rows = d.durumlar || [];
    const ptxt = v => v == null ? "—" : pct1(v * 100);
    draw("ch-durum", {
      type: "bar",
      data: { labels: [""], datasets: rows.map(r => ({ label: r.ad, data: [(r.pay || 0) * 100], backgroundColor: css(STATUS_COLOR[r.kod]),
                                                        borderColor: css("--surface"), borderWidth: 1, barThickness: 26 })) },
      options: { indexAxis: "y", responsive: true, maintainAspectRatio: false, animation: { duration: 200 },
        plugins: { legend: { display: false }, tooltip: { callbacks: {
          title: () => "", label: it => { const r = rows[it.datasetIndex]; return `${r.ad}: ${ptxt(r.pay)} · ${tl.format(r.adet)} adet`; } } } },
        scales: { x: { stacked: true, min: 0, max: 100, display: false }, y: { stacked: true, display: false } } },
    });
    document.querySelector("#tbl-durum tbody").innerHTML = rows.map(r => `<tr>
      <td><span class="dot" style="background:${css(STATUS_COLOR[r.kod])}"></span>${esc(r.ad)}</td>
      <td>${tl.format(r.adet)}</td><td>${ptxt(r.pay)}</td><td class="muted">${ptxt(r.onceki_pay)}</td><td>${fmtTL(r.tutar)}</td></tr>`).join("");
    const lost = rows.filter(r => r.kod !== "teslim").reduce((s, r) => s + r.tutar, 0);
    const gross = (rows.find(r => r.kod === "teslim") || {}).tutar || 0;
    $("durum-not").textContent = lost > 0
      ? `İade ve iptal edilen satışların tutarı ${fmtTL(lost)} (teslim edilen satışa oranı ${pct1(gross ? lost / gross * 100 : 0)}). ` +
        `Paylara iptaller de dahil; üstteki İade oranı yalnız teslim ve iadeyi karşılaştırır.`
      : "";
  }

  // ---------------------------------------------------------------- CSV dışa aktarım
  // Excel (Türkçe) doğrudan açsın diye: ayraç noktalı virgül, ondalık virgül, başta UTF-8 BOM.
  // Değerler tablodaki gibi biçimlenmez; ham sayı yazılır ki Excel'de hesaplanabilsin.
  const csvNum = (v, d = 2) => v == null ? "" : String(Math.round(v * 10 ** d) / 10 ** d).replace(".", ",");
  const csvPct = v => v == null ? "" : csvNum(v * 100, 1);
  const csvText = s => {
    let t = String(s ?? "");
    if (/^[=+\-@\t\r]/.test(t)) t = "'" + t;   // Excel formül enjeksiyonuna karşı
    return '"' + t.replace(/"/g, '""') + '"';
  };
  const CSV = {
    "tbl-kar": {
      dosya: "urun-net-kar",
      basliklar: ["Ürün", "Adet", "Brüt satış (TL)", "Komisyon (TL)", "Kargo (TL)", "Ürün maliyeti (TL)", "Net kâr (TL)", "Marj (%)", "Adet başına net kâr (TL)"],
      satir: r => [csvText(r.urun), csvNum(r.adet, 0), csvNum(r.brut), csvNum(r.komisyon), csvNum(r.kargo), csvNum(r.maliyet), csvNum(r.net), csvPct(r.marj), csvNum(r.adet_basi)],
      toplam: t => [csvText("Toplam"), csvNum(t.adet, 0), csvNum(t.brut), csvNum(t.komisyon), csvNum(t.kargo), csvNum(t.maliyet), csvNum(t.net), csvPct(t.marj), ""],
    },
    "tbl-stok": {
      dosya: "stok-ve-iade",
      basliklar: ["Ürün", "Adet", "İade oranı, son 28 gün (%)", "Stok", "Stok kaç gün yeter"],
      satir: r => [csvText(r.urun), csvNum(r.adet, 0), csvPct(r.iade), csvNum(r.stok, 0), csvNum(r.gun_yeter, 1)],
    },
  };
  const slug = s => s.toLocaleLowerCase("tr").replace(/ı/g, "i").normalize("NFD").replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "magaza";
  function downloadCsv(id) {
    const d = state.data, c = CSV[id];
    if (!d || !c) return;
    const { k, dir } = TABLES[id].sort;
    const rows = [...d.urunler].sort((a, b) => {
      const x = a[k], y = b[k];
      if (x == null) return 1; if (y == null) return -1;
      return (typeof x === "string" ? x.localeCompare(y, "tr") : x - y) * dir;
    });
    const lines = [c.basliklar.map(csvText).join(";"), ...rows.map(r => c.satir(r).join(";"))];
    if (c.toplam && d.urun_toplam) lines.push(c.toplam(d.urun_toplam).join(";"));
    const blob = new Blob(["\ufeff" + lines.join("\r\n") + "\r\n"], { type: "text/csv;charset=utf-8" });
    const a = document.createElement("a");
    a.href = URL.createObjectURL(blob);
    a.download = `${slug(d.magaza)}-${c.dosya}-${d.aralik.bas}_${d.aralik.bit}.csv`;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  }
  document.querySelectorAll("[data-csv]").forEach(b => b.addEventListener("click", () => downloadCsv(b.dataset.csv)));
  document.querySelectorAll(".theme button").forEach(b => b.addEventListener("click", () => {
    const t = b.dataset.tema;
    if (t === "auto") document.documentElement.removeAttribute("data-theme");
    else document.documentElement.setAttribute("data-theme", t);
    try { t === "auto" ? localStorage.removeItem("panel-tema") : localStorage.setItem("panel-tema", t); } catch (e) { /* yok say */ }
    markTheme();
    redrawAll();
  }));
  markTheme();


  // ---------------------------------------------------------------- Verine sor
  // Sunuculu panelde ziyaretçi soru yazar (/api/sor). Statik demoda (GitHub Pages) sunucu ve anahtar
  // yoktur: hazır sorular demo verisiyle birlikte (haftada bir) gerçek modelle cevaplanıp veri/sorular.json olarak yayınlanır.
  const EXAMPLES = ["Bu hafta en çok kâr eden 3 ürün hangisi?", "Kargo cironun yüzde kaçını yiyor?",
                    "Zarar eden ürünlerim var mı?", "Ekim ayında net kârım ne kadardı?"];
  let prepared = null;   // statik demoda {soru: cevap}

  function renderAnswer(j, note = "") {
    const out = $("askout");
    if (j.durum === "cevaplanamaz") {
      out.innerHTML = `<div class="answer"><p class="text">Bu soru elimdeki veriyle cevaplanamıyor.</p>
        <p class="muted">${esc(j.aciklama)}</p>${note}</div>`;
      return;
    }
    if (j.durum !== "ok") throw new Error(j.hata || "Soru cevaplanamadı");
    const head = j.sutunlar.map(c => `<th>${esc(c)}</th>`).join("");
    const body = j.satirlar.slice(0, 50).map(r => `<tr>${r.map(v => `<td>${esc(v)}</td>`).join("")}</tr>`).join("");
    out.innerHTML = `<div class="answer">
      ${j.cevap ? `<p class="text">${esc(j.cevap)}</p>` : ""}
      <div class="tablewrap"><table><thead><tr>${head}</tr></thead><tbody>${body}</tbody></table></div>
      <details><summary>Nasıl hesaplandı? (SQL)</summary><p>${esc(j.aciklama)}</p><pre>${esc(j.sql)}</pre></details>
      ${note}</div>`;
  }

  function showExamples(list) {
    $("askex").innerHTML = list.map(q => `<button type="button">${esc(q)}</button>`).join("");
  }

  $("askex").addEventListener("click", ev => {
    if (ev.target.tagName !== "BUTTON") return;
    const q = ev.target.textContent;
    if (prepared) {
      $("askex").querySelectorAll("button").forEach(b => b.setAttribute("aria-pressed", b === ev.target));
      renderAnswer(prepared.items[q], prepared.note);
    } else {
      $("askq").value = q; $("askform").requestSubmit();
    }
  });

  $("askform").addEventListener("submit", async ev => {
    ev.preventDefault();
    const q = $("askq").value.trim();
    if (!q || prepared) return;
    const out = $("askout"), btn = ev.target.querySelector("button");
    btn.disabled = true;
    out.innerHTML = `<div class="answer muted">Düşünüyor… (birkaç saniye sürebilir)</div>`;
    try {
      const fd = new FormData(); fd.append("soru", q);
      const r = await fetch(api("sor"), { method: "POST", body: fd });
      if (r.status === 401) return toLogin();
      const j = await r.json();
      if (!r.ok) throw new Error(j.detail || "Soru cevaplanamadı");
      renderAnswer(j);
    } catch (e) {
      out.innerHTML = `<div class="answer"><p class="muted">${esc(e.message)}</p></div>`;
    } finally { btn.disabled = false; }
  });

  async function loadPrepared() {
    try {
      const r = await fetch("veri/sorular.json");
      if (!r.ok) return;                     // anahtar yoksa dosya üretilmez, kutu gizli kalır
      const j = await r.json();
      if (!j.sorular || !j.sorular.length) return;
      prepared = {
        items: Object.fromEntries(j.sorular.map(x => [x.soru, x])),
        note: `<p class="muted prepared-note">Bu cevap ${esc(j.uretildi)} tarihinde gerçek modelle (${esc(j.model)}) üretildi.
          Canlı demo sunucusuz olduğu için hazır sorular gösteriliyor; kendi sorunuzu yazmak için projeyi yerelde çalıştırın.</p>`,
      };
      $("askform").hidden = true;
      $("askintro").hidden = false;
      showExamples(j.sorular.map(x => x.soru));
      $("askcard").hidden = false;
    } catch (e) { /* hazır sorular yoksa kutu gizli kalır */ }
  }

  if (STATIK) loadPrepared(); else showExamples(EXAMPLES);

  load();
})();
