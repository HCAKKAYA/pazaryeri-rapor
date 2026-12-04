from datetime import date, timedelta
from pathlib import Path

import pandas as pd
import pytest

from rapor import alerts, clean, metrics, sample, storage
from rapor.fmt import pct, tl

ROOT = Path(__file__).parent.parent
CFG = clean.load_mapping(ROOT / "config" / "mapping.yaml")


@pytest.mark.parametrize("raw, expected", [
    ("1.234,56", 1234.56), ("₺1.234,56", 1234.56), ("149,90", 149.9), ("1.234", 1234.0),
    ("12.5", 12.5), (99, 99.0), ("", None), (None, None), ("abc", None), ("1.234.567", 1234567.0),
])
def test_parse_tr_number(raw, expected):
    assert clean.parse_tr_number(raw) == expected


@pytest.mark.parametrize("raw, expected", [("%18", 0.18), ("18", 0.18), (0.18, 0.18), ("%12,5", 0.125)])
def test_parse_rate(raw, expected):
    assert clean.parse_rate(raw) == pytest.approx(expected)


def test_excel_engines_read_the_same(tmp_path):
    """calamine ile openpyxl aynı temiz tabloyu vermeli; sayı olarak kaydedilmiş sipariş no ve
    barkod ile gerçek tarih hücreleri dahil (gerçek dışa aktarımlarda bunlar metin olmayabilir)."""
    pytest.importorskip("python_calamine")
    from datetime import datetime
    orders, _ = sample.generate(tmp_path / "a")
    df = pd.read_excel(orders, dtype=object, engine="openpyxl")
    num = df.head(50).copy()
    num["Sipariş No"] = num["Sipariş No"].astype(int)
    num["Barkod"] = num["Barkod"].astype("int64")
    num["Sipariş Tarihi"] = [datetime(2026, 11, 1, 10, i) for i in range(len(num))]
    num["Adet"] = num["Adet"].astype(float)
    num.to_excel(tmp_path / "sayisal.xlsx", index=False)
    cfg = clean.load_mapping(Path(__file__).parent.parent / "config" / "mapping.yaml")
    for path in (orders, tmp_path / "sayisal.xlsx"):
        got = {}
        for eng in ("openpyxl", "calamine"):
            real = clean._read_any
            clean._read_any = lambda p, eng=eng: real(p, engine=eng)
            try:
                got[eng] = clean.load_orders(path, cfg, clean.Quality())
            finally:
                clean._read_any = real
        pd.testing.assert_frame_equal(got["openpyxl"], got["calamine"])
    assert got["calamine"]["order_id"].iloc[0] == str(num["Sipariş No"].iloc[0])     # "100001", "100001.0" değil
    assert got["calamine"]["barcode"].iloc[0] == str(num["Barkod"].iloc[0])


def test_parse_dates_matches_old_guessing():
    """Hızlı yol, eski "her satırda tahmin et" davranışıyla aynı sonucu vermeli; tek bilinçli fark:
    eski yol ISO tarihi ("2026-05-06") de gün önce sayıp 5 Haziran okuyordu, yenisi 6 Mayıs okur."""
    from datetime import datetime
    raw = pd.Series(["15.11.2026 14:05", "01.02.2026 09:30:15", "03.04.2026", "2026-11-15 10:00:00",
                     "2026-05-06", datetime(2026, 7, 8, 12, 0), "5/6/2026 08:00", "çöp", None, "",
                     "31.02.2026 10:00"], dtype=object)
    new = clean.parse_dates(raw)
    old = pd.Series([pd.to_datetime(pd.Series([v], dtype=object), dayfirst=True, errors="coerce", format="mixed")[0]
                     for v in raw])
    iso = 4
    assert old[iso] == pd.Timestamp(2026, 6, 5) and new[iso] == pd.Timestamp(2026, 5, 6)
    assert new.drop(iso).tolist() == old.drop(iso).tolist()
    assert new[0] == pd.Timestamp(2026, 11, 15, 14, 5) and new[2] == pd.Timestamp(2026, 4, 3)   # gün önce
    assert new[5] == pd.Timestamp(2026, 7, 8, 12) and new[6] == pd.Timestamp(2026, 6, 5, 8)
    assert pd.isna(new[7]) and pd.isna(new[8]) and pd.isna(new[10])


def test_formats():
    assert tl(1234.6) == "1.235 ₺"
    assert tl(-296) == "−296 ₺"
    assert pct(-0.142, sign=True) == "−%14,2"
    assert pct(-0.031) == "−%3,1"          # negatif marj işaretini kaybetmemeli
    assert pct(0.2) == "%20,0" and pct(-0.00001) == "%0,0" and pct(0, sign=True) == "+%0,0"


def _write(tmp_path, rows, products):
    o = tmp_path / "o.csv"
    p = tmp_path / "p.csv"
    pd.DataFrame(rows).to_csv(o, sep=";", index=False)
    pd.DataFrame(products).to_csv(p, sep=";", index=False)
    return o, p


def _row(no, day, barcode, qty, price, status, comm="%10", ship="10,00"):
    return {"Sipariş No": no, "Sipariş Tarihi": day, "Barkod": barcode, "Ürün Adı": barcode,
            "Adet": qty, "Birim Fiyat": price, "Komisyon Oranı": comm, "Kargo Ücreti": ship, "Durum": status}


def test_net_profit_by_hand(tmp_path):
    # 09.11.2026 haftası (2026-W46). Elle hesap:
    # A: 2 x 100 = 200 brüt, komisyon 20, maliyet 2 x 50 = 100, kargo 10
    # B: iade -> brüt yok, kargo 10 satıcıda kalır
    # C: iptal -> hiçbir şey
    rows = [
        _row("1", "10.11.2026 10:00", "A", 2, "100,00", "Teslim Edildi"),
        _row("1", "10.11.2026 10:00", "A", 2, "100,00", "Teslim Edildi"),  # çift satır
        _row("2", "11.11.2026 12:00", "A", 1, "100,00", "İade Edildi"),
        _row("3", "12.11.2026 12:00", "A", 1, "100,00", "İptal Edildi"),
        _row("4", "12.11.2026 12:00", "A", 1, "100,00", "Kayıp"),          # tanınmayan durum
        _row("", "", "", None, None, None),                                 # boş satır
    ]
    o, p = _write(tmp_path, rows, [{"Barkod": "A", "Ürün Adı": "A", "Birim Maliyet": "50,00", "Stok": 5}])
    q = clean.Quality()
    orders = clean.load_orders(o, CFG, q)
    con = storage.build(":memory:", orders, clean.load_products(p, CFG))

    cur = metrics.period(con, date(2026, 11, 9), date(2026, 11, 15))
    assert cur.gross == 200
    assert cur.commission == pytest.approx(20)
    assert cur.cogs == 100
    assert cur.shipping == 20
    assert cur.net_profit == pytest.approx(60)
    assert cur.return_rate == pytest.approx(1 / 3)
    assert q.duplicates == 1 and q.missing_required == 1 and q.unknown_status == {"Kayıp": 1}

    prod = metrics.products(con, date(2026, 11, 9), date(2026, 11, 15))
    r = prod.iloc[0]
    # Ürün kırılımı elle: brüt 200, komisyon 20, kargo 20 (teslim + iade), maliyet 100 -> net 60
    assert (r.gross, r.commission, r.shipping, r.cogs) == pytest.approx((200, 20, 20, 100))
    assert r.net_profit == pytest.approx(60)
    assert r.margin == pytest.approx(0.30) and r.profit_per_unit == pytest.approx(30)


def test_product_breakdown_sums_to_period(tmp_path):
    """Ürünlerin kırılım toplamları, dönemin KPI'larıyla kuruşu kuruşuna aynı olmalı."""
    o, p = sample.generate(tmp_path)
    con = storage.build(":memory:", clean.load_orders(o, CFG, clean.Quality()), clean.load_products(p, CFG))
    for s, e in [(date(2026, 11, 9), date(2026, 11, 15)), (date(2026, 9, 21), date(2026, 11, 15))]:
        per = metrics.period(con, s, e)
        prod = metrics.products(con, s, e)
        for col, val in [("gross", per.gross), ("commission", per.commission), ("shipping", per.shipping),
                         ("cogs", per.cogs), ("net_profit", per.net_profit), ("units", per.units)]:
            assert prod[col].sum() == pytest.approx(val, abs=0.01), col
        assert list(prod["net_profit"]) == sorted(prod["net_profit"], reverse=True)


def test_cancelled_line_gets_no_shipping(tmp_path):
    # Aynı siparişte bir satır teslim, bir satır iptal: kargonun tamamı teslim edilen ürüne yazılır.
    rows = [
        _row("9", "10.11.2026 10:00", "A", 1, "100,00", "Teslim Edildi", ship="30,00"),
        _row("9", "10.11.2026 10:00", "B", 1, "100,00", "İptal Edildi", ship="30,00"),
    ]
    o, p = _write(tmp_path, rows, [{"Barkod": "A", "Ürün Adı": "A", "Birim Maliyet": "10,00", "Stok": 5},
                                   {"Barkod": "B", "Ürün Adı": "B", "Birim Maliyet": "10,00", "Stok": 5}])
    con = storage.build(":memory:", clean.load_orders(o, CFG, clean.Quality()), clean.load_products(p, CFG))
    prod = metrics.products(con, date(2026, 11, 9), date(2026, 11, 15)).set_index("barcode")
    assert prod.loc["A", "shipping"] == pytest.approx(30) and prod.loc["B", "shipping"] == pytest.approx(0)
    assert prod["shipping"].sum() == pytest.approx(metrics.period(con, date(2026, 11, 9), date(2026, 11, 15)).shipping)


def test_missing_column_message(tmp_path):
    o, _ = _write(tmp_path, [{"Yanlış": 1}], [{"Barkod": "A"}])
    with pytest.raises(ValueError, match="beklenen sütun"):
        clean.load_orders(o, CFG, clean.Quality())


def test_week_helpers():
    assert metrics.week_bounds("2026-W46") == (date(2026, 11, 9), date(2026, 11, 15))


def test_sample_patterns_are_caught(tmp_path):
    """Sentetik veriye gömülen dört desenin dördü de uyarı olarak çıkmalı."""
    o, p = sample.generate(tmp_path)
    q = clean.Quality()
    con = storage.build(":memory:", clean.load_orders(o, CFG, q), clean.load_products(p, CFG))
    week = metrics.latest_full_week(con)
    assert week == "2026-W46"
    s, e = metrics.week_bounds(week)
    found = alerts.build(metrics.period(con, s, e), metrics.period(con, s - timedelta(days=7), e - timedelta(days=7)),
                         metrics.products(con, s, e))
    titles = " | ".join(a.title for a in found)
    for expected in ("Kablosuz Kulaklık: stokta yok", "Laptop Standı: zararına", "Termos 500 ml: stok azalıyor",
                     "Telefon Kılıfı Şeffaf: iade oranı yüksek"):
        assert expected in titles
    assert found[0].level == "kritik"
