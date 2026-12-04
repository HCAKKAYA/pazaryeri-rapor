"""Ölçek testi: aynı kod 10 bin, 100 bin ve 1 milyon sipariş satırında ne kadar sürede çalışıyor?

    .venv\\Scripts\\python tools\\olcek_testi.py                       # 10k, 100k, 1M; xlsx ve csv
    .venv\\Scripts\\python tools\\olcek_testi.py --satir 10000 --bicim csv

Her boyut ayrı bir süreçte ölçülür; böylece en yüksek bellek o boyuta aittir. Veri sentetiktir
(300 ürün, 1 yıl, siparişte 1-3 kalem; iade ve iptal oranları örnek veriyle aynı düzeyde) ve
gerçek dışa aktarımdaki gibi metin biçimindedir ("1.234,50", "%18", "15.11.2026 14:05").
Ölçülen aşamalar, panelin ve haftalık raporun gerçekten çağırdığı fonksiyonlardır.

Not: Excel bir sayfada en çok 1.048.576 satır tutar; 1 milyon satır, tek bir .xlsx dışa
aktarımın üst sınırına yakındır.
"""
from __future__ import annotations

import argparse
import json
import platform
import subprocess
import sys
import tempfile
import time
from datetime import date, timedelta
from pathlib import Path

import numpy as np
import pandas as pd

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT))

from rapor import alerts, clean, dashboard, metrics, soru, storage  # noqa: E402

END = date(2026, 11, 15)
N_PRODUCTS = 300
COLUMNS = ["Sipariş No", "Sipariş Tarihi", "Barkod", "Ürün Adı", "Adet", "Birim Fiyat",
           "Komisyon Oranı", "Kargo Ücreti", "Durum"]

# "Verine sor"un ürettiği türden sorgular (modelsiz; yalnız SQL'in süresi ölçülür).
QUERIES = {
    "son 7 günün en kârlı 10 ürünü": """
        SELECT urun, SUM(net_kar) AS net FROM satis
        WHERE tarih > (SELECT MAX(tarih) FROM satis) - INTERVAL 7 DAY
        GROUP BY urun ORDER BY net DESC LIMIT 10""",
    "aylık net kâr": """
        SELECT date_trunc('month', tarih) AS ay, SUM(net_kar) AS net FROM satis GROUP BY 1 ORDER BY 1""",
    "kargonun ciroya oranı": """
        SELECT SUM(kargo) / NULLIF(SUM(brut_satis), 0) AS oran FROM satis""",
}


def _tr(x: np.ndarray) -> np.ndarray:
    """Sayı dizisi -> '1.234,50' metinleri."""
    return np.array([f"{v:,.2f}".replace(",", "X").replace(".", ",").replace("X", ".") for v in x], dtype=object)


def generate(n_lines: int, seed: int = 7) -> tuple[pd.DataFrame, pd.DataFrame]:
    rng = np.random.default_rng(seed)
    price = np.round(rng.lognormal(5.6, 0.7, N_PRODUCTS), 2) + 9.9
    cost = np.round(price * rng.uniform(0.25, 0.65, N_PRODUCTS), 2)
    comm = rng.choice([12, 15, 18, 20], N_PRODUCTS)
    weight = rng.pareto(1.2, N_PRODUCTS) + 0.2            # birkaç ürün satışın çoğunu yapar
    weight /= weight.sum()

    per_order = rng.choice([1, 2, 3], size=n_lines, p=[0.75, 0.2, 0.05])
    order_of_line = np.repeat(np.arange(n_lines), per_order)[:n_lines]   # her satırın sipariş indeksi
    n_orders = int(order_of_line.max()) + 1
    start = pd.Timestamp(END) - pd.Timedelta(days=364)
    order_ts = start + pd.to_timedelta(rng.integers(0, 365 * 24 * 60, n_orders), unit="min")
    order_ts = np.sort(order_ts.values)

    prod = rng.choice(N_PRODUCTS, size=n_lines, p=weight)
    qty = np.where(rng.random(n_lines) < 0.85, 1, 2)
    r = rng.random(n_lines)
    status = np.where(r < 0.08, "İade Edildi", np.where(r < 0.11, "İptal Edildi", "Teslim Edildi"))

    price_txt, comm_txt = _tr(price), np.array([f"%{c}" for c in comm], dtype=object)
    ts = pd.DatetimeIndex(order_ts[order_of_line]).strftime("%d.%m.%Y %H:%M")
    orders = pd.DataFrame({
        "Sipariş No": (1_000_000 + order_of_line).astype(str),
        "Sipariş Tarihi": ts,
        "Barkod": np.char.add("8690", np.char.zfill(prod.astype(str), 8)),
        "Ürün Adı": np.char.add("Ürün ", prod.astype(str)),
        "Adet": qty,
        "Birim Fiyat": price_txt[prod],
        "Komisyon Oranı": comm_txt[prod],
        "Kargo Ücreti": "64,90",
        "Durum": status,
    })
    products = pd.DataFrame({
        "Barkod": np.char.add("8690", np.char.zfill(np.arange(N_PRODUCTS).astype(str), 8)),
        "Ürün Adı": np.char.add("Ürün ", np.arange(N_PRODUCTS).astype(str)),
        "Birim Maliyet": _tr(cost),
        "Stok": rng.integers(0, 2000, N_PRODUCTS),
    })
    return orders, products


def write_xlsx(df: pd.DataFrame, path: Path) -> None:
    """openpyxl'in akış (write_only) kipi: milyon satırda pandas.to_excel'den çok daha az bellek."""
    from openpyxl import Workbook
    wb = Workbook(write_only=True)
    ws = wb.create_sheet()
    ws.append(list(df.columns))
    for row in df.itertuples(index=False, name=None):
        ws.append(list(row))
    wb.save(path)


def peak_memory_mb() -> float | None:
    if platform.system() == "Windows":
        import ctypes
        from ctypes import wintypes

        class PMC(ctypes.Structure):
            _fields_ = [("cb", wintypes.DWORD), ("PageFaultCount", wintypes.DWORD),
                        ("PeakWorkingSetSize", ctypes.c_size_t), ("WorkingSetSize", ctypes.c_size_t),
                        ("QuotaPeakPagedPoolUsage", ctypes.c_size_t), ("QuotaPagedPoolUsage", ctypes.c_size_t),
                        ("QuotaPeakNonPagedPoolUsage", ctypes.c_size_t), ("QuotaNonPagedPoolUsage", ctypes.c_size_t),
                        ("PagefileUsage", ctypes.c_size_t), ("PeakPagefileUsage", ctypes.c_size_t)]
        k32 = ctypes.WinDLL("kernel32")
        k32.GetCurrentProcess.restype = wintypes.HANDLE
        k32.K32GetProcessMemoryInfo.argtypes = [wintypes.HANDLE, ctypes.POINTER(PMC), wintypes.DWORD]
        c = PMC()
        c.cb = ctypes.sizeof(PMC)
        if not k32.K32GetProcessMemoryInfo(k32.GetCurrentProcess(), ctypes.byref(c), c.cb):
            return None
        return c.PeakWorkingSetSize / 2**20
    try:
        import resource
        return resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1024
    except ImportError:
        return None


def measure_one(n_lines: int, fmt: str) -> dict:
    out: dict = {"satir": n_lines, "bicim": fmt, "adim": {}}
    step = out["adim"]

    def timed(name, fn):
        t = time.perf_counter()
        v = fn()
        step[name] = round(time.perf_counter() - t, 3)
        return v

    with tempfile.TemporaryDirectory(prefix="olcek-") as tmp:
        tmp = Path(tmp)
        t = time.perf_counter()
        orders_df, products_df = generate(n_lines)
        op, pp = tmp / f"siparisler.{fmt}", tmp / "urunler.csv"
        if fmt == "xlsx":
            write_xlsx(orders_df, op)
        else:
            orders_df.to_csv(op, index=False, sep=";", encoding="utf-8-sig")
        products_df.to_csv(pp, index=False, sep=";", encoding="utf-8-sig")
        out["uretim_sn"] = round(time.perf_counter() - t, 1)
        out["dosya_mb"] = round(op.stat().st_size / 2**20, 1)
        del orders_df

        mapping = clean.load_mapping(ROOT / "config" / "mapping.yaml")
        raw = timed("dosya okuma", lambda: clean._read_any(op))
        real_read = clean._read_any
        clean._read_any = lambda p: raw.copy() if p == op else real_read(p)   # temizlemeyi okumadan ayrı ölç
        q = clean.Quality()
        orders = timed("temizleme", lambda: clean.load_orders(op, mapping, q))
        clean._read_any = real_read
        products = clean.load_products(pp, mapping)
        del raw
        out["kullanilan_satir"] = int(q.rows_used)

        con = timed("veritabanı kurma", lambda: storage.build(":memory:", orders, products))
        qcon = timed("soru bağlantısı kurma", lambda: soru.sandbox(orders, products))

        store = dashboard.Store("Ölçek", "olcek", tmp, "siparisler.*", "urunler.*")
        store.con, store.quality, store.files = con, q, (op, pp)
        _, last, _ = metrics.data_bounds(con)
        timed("panel özeti, 28 gün", lambda: dashboard.summary(store, last - timedelta(days=27), last))
        timed("panel özeti, 3 ay", lambda: dashboard.summary(store, last - timedelta(days=90), last))

        def weekly():
            week = metrics.latest_full_week(con)
            s, e = metrics.week_bounds(week)
            cur = metrics.period(con, s, e)
            prev = metrics.period(con, s - timedelta(days=7), e - timedelta(days=7))
            metrics.weekly_series(con, week, 8)
            alerts.build(cur, prev, metrics.products(con, s, e))
        timed("haftalık rapor hesapları", weekly)

        for name, sql in QUERIES.items():
            timed(f"soru: {name}", lambda sql=sql: soru.run_sql(qcon, sql))
        con.close()
        qcon.close()
    out["toplam_sn"] = round(sum(step.values()), 2)
    out["tepe_bellek_mb"] = None if peak_memory_mb() is None else round(peak_memory_mb())
    return out


def markdown(results: list[dict]) -> str:
    steps = list(results[0]["adim"])
    head = "| Aşama | " + " | ".join(f"{r['satir']:,} satır ({r['bicim']})".replace(",", ".") for r in results) + " |"
    sep = "|---|" + "---:|" * len(results)
    body = [f"| {s} | " + " | ".join(f"{r['adim'][s]:.2f} sn" for r in results) + " |" for s in steps]
    body.append("| **Toplam** | " + " | ".join(f"**{r['toplam_sn']:.1f} sn**" for r in results) + " |")
    body.append("| Dosya boyutu | " + " | ".join(f"{r['dosya_mb']} MB" for r in results) + " |")
    body.append("| En yüksek bellek | " + " | ".join(f"{r['tepe_bellek_mb']} MB" for r in results) + " |")
    return "\n".join([head, sep, *body])


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--satir", default="10000,100000,1000000")
    ap.add_argument("--bicim", default="xlsx,csv")
    ap.add_argument("--tek", action="store_true", help=argparse.SUPPRESS)   # alt süreç kipi
    ap.add_argument("--cikti", type=Path, default=None, help="Sonuçları JSON ve Markdown olarak yaz (uzantısız yol)")
    a = ap.parse_args()
    if a.tek:
        sys.stdout.reconfigure(encoding="utf-8")   # Windows'ta varsayılan kod sayfası Türkçe harfleri bozar
        print(json.dumps(measure_one(int(a.satir), a.bicim), ensure_ascii=False))
        return

    results = []
    for fmt in a.bicim.split(","):
        for n in (int(x) for x in a.satir.split(",")):
            p = subprocess.run([sys.executable, __file__, "--tek", "--satir", str(n), "--bicim", fmt],
                               capture_output=True, text=True, encoding="utf-8")
            if p.returncode:
                print(p.stderr, file=sys.stderr)
                raise SystemExit(f"{n} satır ({fmt}) ölçülemedi")
            r = json.loads(p.stdout.strip().splitlines()[-1])
            print(f"{n:>9,} satır {fmt}: toplam {r['toplam_sn']} sn, bellek {r['tepe_bellek_mb']} MB "
                  f"(üretim {r['uretim_sn']} sn)", flush=True)
            results.append(r)
    md = markdown(results)
    print("\n" + md)
    if a.cikti:
        meta = {"tarih": date.today().isoformat(), "python": platform.python_version(),
                "isletim_sistemi": platform.platform(), "islemci": platform.processor(),
                "duckdb": __import__("duckdb").__version__, "pandas": pd.__version__}
        a.cikti.with_suffix(".json").write_text(json.dumps({"ortam": meta, "sonuclar": results}, ensure_ascii=False, indent=1),
                                                encoding="utf-8")
        a.cikti.with_suffix(".md").write_text(md + "\n", encoding="utf-8")


if __name__ == "__main__":
    main()
