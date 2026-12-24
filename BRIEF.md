# BRIEF — api-anything

> Website apa pun → SDK bertipe (`index.mjs` + `.d.ts`), MCP server, SKILL.md, OpenAPI 3.1, contract test.
> Direkam dari sesi browser user sendiri, lalu **diverifikasi live**. Deterministik, tanpa LLM.
> Paket npm: `api-anything-cli` (nama `api-anything` sudah dipakai) · bin: `api-anything` · Node ≥ 18.17

## Status

| Hal | Status |
|---|---|
| Tes otomatis | ✅ 11/11 lulus di Linux & Windows lokal (2026-12-24; termasuk rekaman Chromium headless sungguhan & `tsc --strict`) |
| Uji nyata CLI (`record` → `build` → `verify`) | ✅ Live `http://localhost:4321/`: 12 request → 10 API call → 7 endpoint (REST + GraphQL), **6/6 (100%)** endpoint baca terverifikasi live dengan `--token demo-token-123` pada 2026-12-24 |
| SDK, MCP stdio, contract test, `tsc --strict` | ✅ jalan di Windows & Linux (`file://` dynamic ESM import & standalone `shop-server.mjs` diperbaiki 2026-12-24) |
| Kebocoran secret ke output | ✅ dites: token dan `api_key` tidak muncul di file hasil mana pun |
| Situs nyata (Tokopedia, dll.) | ⚠️ Alur penuh browser nyata di server lokal terverifikasi 6/6 (2026-12-24); uji di 3 situs produksi dengan sesi login kamu perlu dilakukan manual sebelum launch |

## Arsitektur

| File | Isi |
|---|---|
| `src/record.js` | Rekam HAR via Playwright (profil persisten = login sekali). Cari Playwright di paket, proyek, atau global |
| `src/har.js` | Filter: hanya JSON API; buang static, HTML, tracker, 5xx, preflight. Deteksi jenis auth (nama saja) |
| `src/infer.js` | Template path (`{productId}`), GraphQL per `operationName`, query, body, nama operasi (`listProducts`…), pagination |
| `src/schema.js` | Infer + merge JSON Schema, validasi longgar, konversi ke TypeScript |
| `src/gen/` | Generator semua file output + runtime request kecil (zero-dep) |
| `src/verify.js` | Replay endpoint baca lewat SDK hasil generate, validasi skema, `verify-report.json` |
| `fixtures/shop-server.mjs` | Toko demo untuk tes |
| `examples/demo-shop/` | HAR + hasil generate (contoh untuk README) |

## Cara pakai & tes

```bash
npm i --no-save playwright && npx playwright install chromium
npm test
node fixtures/shop-server.mjs 4321 &    # lalu:
node bin/api-anything.js http://localhost:4321/
```

## Keamanan & hukum — yang perlu kamu tahu

- **File HAR berisi sesi login user** (cookie/token). Sudah di-`.gitignore` (`*.har`), dan README + SKILL.md memperingatkan. Contoh HAR di `examples/` hanya berisi token demo.
- Output tidak pernah menyimpan nilai auth; dibaca dari env (`<SLUG>_TOKEN/_COOKIE/_HEADERS`).
- MCP server **read-only default**; endpoint tulis perlu `<SLUG>_ALLOW_WRITES=1`.
- Risiko ToS: README punya bagian "Responsible use". Saat promosi, framing-nya "otomasi akun kamu sendiri", bukan "scraping".

## Backlog

**P0**
1. Coba di 3 situs nyata yang kamu pakai (mis. marketplace, dashboard Vercel, situs berita). Catat: endpoint terdeteksi, nama operasi masuk akal, verify %. Perbaiki heuristik yang meleset.
2. Uji situs dengan banyak host (api.x.com + x.com) dan GraphQL persisted queries.

**P1**
3. Auto-pagination (`for await (const p of api.listProductsAll())`).
4. Gabungkan endpoint yang mirip (mis. `/v1/` vs `/v2/`), deteksi enum dari nilai berulang.
5. Registry komunitas adapter terverifikasi (fokus Asia Tenggara: Tokopedia, Shopee, TikTok Shop) — pembeda utama.
6. Output Python SDK.

**P2**
7. Tangkap WebSocket/SSE. 8. `api-anything refresh` merekam ulang & diff skema. 9. Rate limiter bawaan di runtime.

## Prompt lanjutan untuk Claude Code

```
Baca BRIEF.md. Saya sudah merekam situs.har dari situs yang saya pakai. Jalankan
`node bin/api-anything.js inspect situs.har`, nilai kualitas nama & template endpoint,
perbaiki heuristik di src/infer.js + tambah tes unit untuk kasus yang meleset.
```
