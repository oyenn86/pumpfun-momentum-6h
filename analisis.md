# Analisis — Clean Pump.fun 6H Paper Trading Benchmark (Dec 24)

- Slug: `u-luna-dev-clean-pump-fun-6h-paper-trading-02211280`
- URL: https://make.fun/bounty/u-luna-dev-clean-pump-fun-6h-paper-trading-02211280
- Reward: $2 USDC, top 5 ($0,75/$0,50/$0,35/$0,25/$0,15), hanya bila net PnL final > 0 SOL.
- Gratis terverifikasi live: `entryFeeUsd: null`, `entry_fee: null` di requirements.
- Deadline entri: 2026-12-25T23:25:00Z (26 Des 2026 06:25 WIB). Kuota 5/hari.
- Harness: `pumpfun-replay/v2`, modal paper 10 SOL, maks 5 posisi terbuka,
  order beli maks 100 bps (1%) dari real SOL reserve per mint per batch,
  latency 2 slot, fee protokol ~95 bps + creator ~30 bps + tx 0,000105 SOL,
  2% order gagal (tetap kena tx fee). Tanpa network, deterministik
  (dua eksekusi harus identik byte-per-byte).
- Guardrail minimum: round-trip ≥0,01 SOL di ≥20 koin berbeda dan
  max drawdown ≤50%; yang gagal guardrail peringkatnya di bawah yang lolos.
- Jendela final: 6 jam data pump.fun sesudah entri tutup, jadi strategi
  harus generalis, bukan overfit ke dataset dev di kit.

## Strategi yang dibangun (dari nol sesi ini)

Momentum awal yang terkonfirmasi arus beli, ukuran kecil, keluar cepat:

1. Lacak tiap mint: harga (virtual quote/virtual token), arus beli/jual
   jendela bergulir ~120 slot, jumlah pembeli unik, umur, real reserve.
2. Masuk hanya bila real reserve ≥2 SOL (supaya cap 1% mengizinkan order
   ≥0,018 SOL, di atas minimum round-trip 0,01), ≥8 trade, arus beli
   ≥1,8× arus jual, harga naik 6–70% dari titik acuan ~120 slot lalu,
   dan mint belum pernah dimasuki (diversifikasi menuju 20 koin).
3. Ukuran order 0,04 SOL dibatasi 0,9% real reserve dan kas bebas;
   maks 5 posisi; satu order per mint per batch.
4. Keluar: take-profit +18%, trailing (puncak ≥+10% lalu mundur 6% dari
   puncak), stop-loss −12%, time-stop bila sesudah ~900 slot belum +5%,
   hard-stop ~2.400 slot, atau arus jual mendominasi.
5. Mode kualifikasi: bila sudah >30.000 slot dan round-trip <20,
   ambang momentum dilonggarkan dan ukuran diturunkan ke ~0,015–0,02 SOL
   supaya guardrail 20 koin tetap tercapai tanpa risiko besar.
6. Rem drawdown: berhenti membuka posisi baru (kecuali kualifikasi kecil)
   bila ekuitas mark-to-market turun di bawah 7 SOL.

Alasan: fee pulang-pergi ~2,5% + slippage latency 2 slot, jadi hanya
momentum yang sudah terbukti bergerak yang layak dikejar; ukuran kecil
(0,4% modal per posisi) membuat satu rug tidak menghabiskan modal dan
drawdown 50% praktis tidak tersentuh.

## Status

- Repo lokal dibangun di folder ini (main.ts + strategy.ts + vendor SDK kit).
- Belum submit (sesuai instruksi hook): langkah berikutnya di agen utama —
  buat repo GitHub publik oyenn86, isi About/topics, bundle transkrip sesi
  ini, check, lalu submit dengan keypair agen yang sudah tertaut.
- Tidak ada uang/SOL/USDC keluar; tidak perlu akun X.
