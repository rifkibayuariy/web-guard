# Dokumentasi Teknis Lengkap Proyek `web-guard` untuk Penyusunan Skripsi Bab IV (Hasil dan Pembahasan)

Dokumen ini merupakan referensi teknis menyeluruh dari rancang bangun pustaka (**SDK `web-guard` v0.1.0**) mulai dari arsitektur awal, implementasi setiap modul, mekanisme integrasi **ONNX Runtime Web (WebGPU & WebAssembly)** dan **k-Nearest Neighbors (k-NN)**, kuantisasi model **INT8**, lima iterasi **Evaluasi & Penyempurnaan Purwarupa (*Prototyping*)**, hingga hasil verifikasi pengujian di lingkungan Node.js dan peramban nyata (*real browser*).

Seluruh angka ukuran berkas, jumlah baris kode, rumus, konfigurasi parameter, dan metrik pengujian di dalam dokumen ini diambil langsung dari artefak kode sumber yang telah terverifikasi (*code freeze*).

---

## Daftar Isi

1. [Gambaran Umum & Keselarasan dengan Spesifikasi Penelitian](#1-gambaran-umum--keselarasan-dengan-spesifikasi-penelitian)
2. [Spesifikasi Teknologi & Inventaris Struktur Proyek](#2-spesifikasi-teknologi--inventaris-struktur-proyek)
3. [Arsitektur Sistem & Alur Kerja End-to-End SDK](#3-arsitektur-sistem--alur-kerja-end-to-end-sdk)
4. [Implementasi Detail Setiap Modul Inti](#4-implementasi-detail-setiap-modul-inti)
5. [Siklus Evaluasi & Penyempurnaan Purwarupa (*Prototyping Refinement*)](#5-siklus-evaluasi--penyempurnaan-purwarupa-prototyping-refinement)
6. [Data Hasil Pengujian Verifikasi & Analisis Pembahasan](#6-data-hasil-pengujian-verifikasi--analisis-pembahasan)
7. [Pengemasan Distribusi NPM & Panduan Integrasi Dashboard PoC](#7-pengemasan-distribusi-npm--panduan-integrasi-dashboard-poc)

---

## 1. Gambaran Umum & Keselarasan dengan Spesifikasi Penelitian

`web-guard` adalah pustaka (*Software Development Kit* / SDK) berbasis TypeScript/JavaScript sisi klien (*client-side*) yang mendeteksi muatan serangan **SQL Injection (SQLi)** dan **Cross-Site Scripting (XSS)** secara langsung di dalam peramban pengguna (*in-browser machine learning*) sebelum permintaan HTTP dikirimkan ke peladen (*zero-server offloading*).

### Pemetaan Implementasi terhadap Rumusan & Batasan Masalah Skripsi

| Aspek Penelitian (Bab I–III) | Spesifikasi Penelitian | Realisasi Aktual pada SDK `web-guard` |
| :--- | :--- | :--- |
| **Fokus Ancaman** | Deteksi serangan *SQL Injection* (SQLi) dan *Cross-Site Scripting* (XSS) di sisi klien. | Mendeteksi SQLi & XSS melalui pencocokan kemiripan vektor terhadap basis pola serangan pra-latih (`vectors.bin` & `labels.json`). |
| **Representasi Vektor (ONNX)** | Model pra-latih ringan berformat ONNX tanpa melatih model dari awal. | Menggunakan model `Model2Vec` hasil distilasi MiniLM dalam format ONNX opset 14 (`[1, 128]` `int64` $\rightarrow$ `[1, 256]` `float32` ternormalisasi L2). |
| **Optimasi Ukuran Model** | Efisiensi pemuatan jaringan & memori di peramban. | Menyediakan skema *Per-Channel Symmetric Post-Training Weight Quantization* INT8 (`28,95 MiB` $\rightarrow$ `7,32 MiB`, penghematan **74,70%**) serta penyimpanan lokal *Web Cache API*. |
| **Algoritma Klasifikasi** | *k-Nearest Neighbors* (k-NN) dengan *Cosine Similarity*. | Kelas `KnnClassifier` menghitung *dot product* terhadap 3.300 vektor ternormalisasi, *distance-weighted voting* ($k=5$), *distance thresholding*, dan *Platt Scaling*. |
| **Akselerasi Perangkat Keras** | Komparasi eksekusi WebGPU (GPU) dan fallback WebAssembly (CPU). | Mendukung mode kontrol eksplisit `executionProvider: "auto" \| "webgpu" \| "wasm"` tanpa *silent fallback*, lengkap dengan pelaporan provider aktual. |
| **Luaran Produk** | Modul pustaka TypeScript/JavaScript terdistribusi via NPM. | Dikompilasi dengan `tsup` ke format ganda CommonJS (`dist/index.js`), ES Module (`dist/index.mjs`), dan deklarasi tipe (`dist/index.d.ts`, `dist/index.d.mts`) berukuran paket terkompresi `30,8 kB`. |

---

## 2. Spesifikasi Teknologi & Inventaris Struktur Proyek

### 2.1 Perangkat Lunak & Pustaka Pendukung (*Tech Stack*)

| Komponen | Teknologi / Versi | Fungsi Teknis dalam Proyek |
| :--- | :--- | :--- |
| **Bahasa Pemrograman** | TypeScript (`^5.7.0`) | Penulisan kode sumber SDK dengan pemeriksaan tipe statis ketat (`strict: true`, target `ES2022`, pustaka `["ES2022", "DOM"]`). |
| **Mesin Inferensi ONNX** | `onnxruntime-web` (`^1.21.0`, terpasang `1.31.1`) | Menjalankan graf komputasi ONNX di peramban menggunakan backend JSEP WebGPU maupun WebAssembly SIMD. |
| **Akselerasi GPU** | WebGPU API (`navigator.gpu`) | Eksekusi shader komputasi WGSL pada GPU perangkat klien. |
| **Akselerasi CPU** | WebAssembly (WASM SIMD) | Eksekusi biner portabel pada CPU sebagai jalur standar maupun cadangan (*fallback*). |
| **Penyimpanan Klien** | Web Cache API (`caches`) | Menyimpan 5 aset model & vektor di penyimpanan lokal peramban (`ai-bouncer-cache-v1`) untuk menghilangkan unduhan berulang. |
| **Bundler Pustaka** | `tsup` (`^8.3.0`) | Membundel kode TypeScript menjadi paket NPM multi-format (CJS, ESM, DTS). |
| **Lingkungan Uji CLI** | Node.js (`v26.13.0`) & `tsx` (`^4.19.0`) | Mengeksekusi pengujian regresi otomatis model FP32 dan INT8 melalui CLI. |
| **Utilitas Kuantisasi** | Python 3 (*Standard Library*) | Mengeksekusi skrip `scripts/quantize.py` untuk memproses protobuf ONNX dan mengkuantisasi tabel embedding ke INT8 tanpa dependensi eksternal. |

### 2.2 Struktur Direktori & Inventaris Berkas

```text
web-guard/
├── dist/                          # Hasil build produksi untuk distribusi NPM
│   ├── index.js                   # Bundel CommonJS (35.021 byte / 34,20 KiB)
│   ├── index.mjs                  # Bundel ES Module (32.934 byte / 32,16 KiB)
│   ├── index.d.ts                 # Deklarasi tipe TypeScript CJS (10.471 byte / 10,23 KiB)
│   └── index.d.mts                # Deklarasi tipe TypeScript ESM (10.471 byte / 10,23 KiB)
├── docs/                          # Dokumentasi rekayasa & referensi penulisan skripsi
│   ├── PROTOTYPE_REFINEMENT.md    # Log detail 5 iterasi evaluasi & penyempurnaan purwarupa
│   └── DOKUMENTASI_LENGKAP_BAB4.md# Dokumen referensi lengkap penyusunan Bab IV
├── examples/
│   └── browser-check/             # Harness pengujian peramban nyata (4-matriks & Browser APIs)
│       ├── server.mjs             # Server HTTP lokal penyaji /dist, /models, /wasm, & mock API (156 baris)
│       ├── index.html             # Antarmuka dashboard verifikasi peramban (227 baris)
│       └── app.mjs                # Logika uji matriks FP32/INT8 x WebGPU/WASM & DOM/Fetch (502 baris)
├── models/                        # Aset model pra-latih & basis data vektor referensi
│   ├── embedding_model.onnx       # Model2Vec ONNX presisi penuh FP32 (30.354.050 byte / 28,95 MiB)
│   ├── embedding_model_quant.onnx # Model2Vec ONNX Per-Channel INT8 (7.680.813 byte / 7,32 MiB)
│   ├── vectors.bin                # Matriks vektor referensi Float32 3.300 x 256 (3.379.200 byte / 3,22 MiB)
│   ├── vocab.json                 # Kamus 29.524 token Unigram (563.227 byte / 550,03 KiB)
│   ├── labels.json                # Metadata 3.300 label, severity, & parameter Platt Scaling (73.909 byte)
│   ├── tokenizer_config.json      # Parameter tokenizer: max_length 128, pad=0, unk=1, metaspace "▁" (195 byte)
│   ├── config.json                # Konfigurasi dimensi model: embedding_dim 256, normalize true (99 byte)
│   └── README.md                  # Dokumentasi model sumber AiBouncer (2.869 byte)
├── scripts/
│   └── quantize.py                # Skrip kuantisasi Per-Channel Symmetric INT8 axis=1 (244 baris)
├── src/                           # Kode sumber utama SDK (total 1.452 baris TypeScript)
│   ├── index.ts                   # Barrel export publik SDK (49 baris)
│   ├── guard.ts                   # High-level Facade API: WebGuard singleton, form & fetch guard (439 baris)
│   ├── bouncer.ts                 # Core orchestrator: pemuatan aset, sesi ONNX, antrean eksekusi (365 baris)
│   ├── preprocessor.ts            # Kanonikalisasi HTTP, entropi, decoding URI, & flag fitur (255 baris)
│   ├── knn.ts                     # Klasifikasi k-NN, Cosine Similarity, threshold, & Platt Scaling (145 baris)
│   ├── tokenizer.ts               # Unigram Tokenizer berbasis pohon Trie & metaspace (116 baris)
│   └── cache.ts                   # Pengelola penyimpanan lokal Web Cache API (83 baris)
├── test/                          # Suite pengujian verifikasi otomatis berbasis Node.js/tsx
│   ├── verify.ts                  # Uji fungsional FP32, edge cases, cache 404, & interceptFetch (219 baris)
│   └── verify-quantized.ts        # Uji komparasi akurasi, latensi, & drift INT8 vs FP32 (157 baris)
├── package.json                   # Konfigurasi paket NPM, exports, files whitelist, & skrip
└── tsconfig.json                  # Konfigurasi kompilator TypeScript
```

---

## 3. Arsitektur Sistem & Alur Kerja End-to-End SDK

### 3.1 Arsitektur Berlapis (*Layered Architecture*)

SDK dirancang menggunakan pola **Facade & Modular Pipeline** yang memisahkan kemudahan penggunaan bagi pengembang aplikasi web (*High-Level API*) dari kompleksitas pemrosesan mesin inferensi (*Low-Level Core Engine*):

```mermaid
flowchart TB
    subgraph AppLayer ["Lapisan Aplikasi Web Klien (React / Next.js / Vanilla HTML)"]
        UI1["Validasi Input Langsung"]
        UI2["Elemen HTML &lt;form&gt;"]
        UI3["Komunikasi Jaringan window.fetch()"]
    end

    subgraph FacadeLayer ["Lapisan Fasad Tingkat Tinggi (src/guard.ts — WebGuard)"]
        WG["WebGuard Singleton (init, reset, dispose, clearCache)"]
        DC["Dual-Context String Evaluator (GET /search & POST /api/comments)"]
        PF["DOM Form Interceptor (protectForm)"]
        IF["Global Fetch Interceptor (interceptFetch + Request.clone)"]
    end

    subgraph CoreLayer ["Lapisan Mesin Inti (src/bouncer.ts — AiBouncer)"]
        AB["AiBouncer Orchestrator & Async Execution Queue (enqueueOrtTask)"]
        AC["AssetCache (src/cache.ts — Web Cache API 'ai-bouncer-cache-v1')"]
        PP["Preprocessor (src/preprocessor.ts — Canonicalization & Feature Flags)"]
        TK["Model2VecTokenizer (src/tokenizer.ts — Metaspace + Trie Unigram)"]
        ORT["ONNX Runtime Web Session (WebGPU WGSL / WASM SIMD + L2 Norm)"]
        KNN["KnnClassifier (src/knn.ts — Cosine Similarity, Weighted Voting, Platt Scaling)"]
    end

    UI1 --> WG
    UI2 --> PF
    UI3 --> IF
    WG --> DC
    PF --> DC
    IF --> AB
    DC --> AB
    AB --> AC
    AB --> PP --> TK --> ORT --> KNN
```

### 3.2 Alur Siklus Hidup Fase 1: Inisialisasi & Verifikasi Provider (`init()`)

```mermaid
sequenceDiagram
    autonumber
    actor Dev as Aplikasi Klien
    participant WG as WebGuard (guard.ts)
    participant AB as AiBouncer (bouncer.ts)
    participant Cache as AssetCache (cache.ts)
    participant Host as CDN / Local Server
    participant ORT as ONNX Runtime Web

    Dev->>WG: await WebGuard.init(config)
    Note over WG: Jika konfigurasi berubah dari singleton aktif, panggil dispose() sesi lama
    WG->>AB: await bouncer.init()
    Note over AB: Konfigurasi ort.env.wasm.wasmPaths & pilih model (.onnx FP32 atau _quant.onnx INT8)
    AB->>Cache: Ambil paralel 5 aset (vocab, tokenizer_config, labels, vectors.bin, model .onnx)
    alt Cache Hit di Browser CacheStorage
        Cache-->>AB: Kembalikan JSON & ArrayBuffer dari penyimpanan lokal (0 request jaringan)
    else Cache Miss / Pertama Kali Dimuat
        Cache->>Host: HTTP fetch()
        Host-->>Cache: Response 200 OK
        Cache->>Cache: Simpan salinan ke CacheStorage ("ai-bouncer-cache-v1")
        Cache-->>AB: Kembalikan JSON & ArrayBuffer
    end
    AB->>AB: Bangun pohon Trie (29.524 token) & muat Float32Array (3.300 x 256 vektor)
    alt executionProvider == "wasm"
        AB->>ORT: createAndVerifySession(["wasm"]) + 1-pass warm-up [1, 128]
        ORT-->>AB: activeProvider = "wasm"
    else executionProvider == "webgpu" (Forced Benchmark Mode)
        AB->>AB: Validasi navigator.gpu.requestAdapter() (throw jika null)
        AB->>ORT: createAndVerifySession(["webgpu"]) + 1-pass warm-up (tanpa fallback!)
        ORT-->>AB: activeProvider = "webgpu"
    else executionProvider == "auto" (Default)
        AB->>AB: Cek ketersediaan WebGPU Adapter
        alt Adapter tersedia & warm-up ["webgpu"] sukses
            AB->>ORT: createAndVerifySession(["webgpu"])
            ORT-->>AB: activeProvider = "webgpu"
        else Adapter tidak ada atau gagal
            AB->>ORT: createAndVerifySession(["wasm"])
            ORT-->>AB: activeProvider = "wasm"
        end
    end
    AB-->>WG: isReady = true
    WG-->>Dev: Instance WebGuard siap digunakan
```

### 3.3 Alur Siklus Hidup Fase 2: Deteksi Ancaman Real-Time (`check()`)

1. **Penerimaan Masukan:**
   - Jika masukan bertipe objek `RequestInput` (misalnya hasil sadapan `interceptFetch()`), masukan langsung diteruskan satu kali ke `bouncer.classify(reqInput)`.
   - Jika masukan berupa `string` mentah (misalnya dari `guard.check(str)` atau nilai field pada `protectForm()`), `WebGuard` menjalankan evaluasi berurutan pada dua konteks HTTP kanonikal: `GET /search?q=<input>` dan `POST /api/comments` (`body: <input>`).
2. **Prapemrosesan (`requestToText`):** Mengonversi struktur request menjadi string fitur terstruktur yang memuat metadata HTTP, bucket entropi Shannon, kedalaman URL-encoding, kepadatan karakter simbol, penanda fitur `FLAG:*`, serta potongan `PAYLOAD:` (maks. 500 karakter).
3. **Tokenisasi (`Model2VecTokenizer.tokenize`):** Menormalisasi huruf kecil dan spasi tanda baca, menambahkan prefiks metaspace `▁`, menelusuri pohon Trie untuk mencocokkan subkata terpanjang, lalu mengisi tensor `token_ids` dan `attention_mask` bertipe `BigInt64Array` berukuran `[1, 128]`.
4. **Inferensi Terantre (`enqueueOrtTask` $\rightarrow$ `session.run`):** Mengeksekusi graf ONNX secara eksklusif (mencegah tabrakan *non-reentrant* di browser) pada WebGPU atau WASM untuk menghasilkan vektor `Float32Array` 256-dimensi, kemudian menormalisasi panjangnya dengan **L2 Normalization**.
5. **Pencarian Tetangga Terdekat & Keputusan (`KnnClassifier.search`):** Menghitung *dot product* (*Cosine Similarity*) terhadap 3.300 vektor referensi, mengambil $k=5$ jarak kosinus terkecil, mengakumulasi suara terbobot $\max(0, 1 - d_j)$, memeriksa syarat ancaman (`predictedLabel !== "clean" && nearestDistance <= distanceThreshold`), menghitung probabilitas terkalibrasi *Platt Scaling*, dan mengembalikan objek `ClassificationResult` lengkap dengan `latencyMs` dan `provider`.

---

## 4. Implementasi Detail Setiap Modul Inti

### 4.1 Modul Caching Aset Persisten (`src/cache.ts`)
Ukuran gabungan kelima aset model adalah sekitar **32,8 MiB** (pada mode FP32) atau **11,1 MiB** (pada mode INT8). Agar pemuatan aset tidak membebani jaringan pengguna di setiap perpindahan halaman, kelas `AssetCache` memanfaatkan **Web Cache API** (`caches.open("ai-bouncer-cache-v1")`):
- **Lingkungan Non-Browser / Non-HTTPS:** Memeriksa `typeof caches !== "undefined" && typeof caches.open === "function"`. Bila tidak tersedia (seperti di Node.js atau konteks HTTP non-localhost), otomatis beralih ke `fetch()` standar tanpa error.
- **Pemisahan Galat Jaringan vs Penyimpanan:** Status respons HTTP diperiksa secara ketat (`if (!res.ok) throw new Error(...)`) di luar blok `try/catch` penyimpanan cache, sehingga kegagalan HTTP 404 langsung dilaporkan secara akurat tanpa memicu pengunduhan ganda, sementara kegagalan kuota penyimpanan (`QuotaExceededError`) diabaikan dengan aman.
- **API Inspeksi Eksperimen:** Menyediakan `getCachedUrls()` dan `clearCache()` untuk memfasilitasi pengujian *Cold Load* vs *Warm Load* pada Bab IV.

### 4.2 Modul Prapemrosesan & Ekstraksi Fitur (`src/preprocessor.ts`)
Model `Model2Vec` pada ekosistem `ai-bouncer` dilatih menggunakan representasi teks kanonikal yang menggabungkan konteks protokol dengan fitur statistik muatan:
1. **Entropi Shannon (`calculateEntropy` & `entropyBucket`):**
   Mengukur derajat keacakan distribusi karakter untuk menangkap payload yang disandikan (Base64, Hex, atau *obfuscation* acak):
   $$H(X) = -\sum_{c} \frac{\text{count}(c)}{N} \log_2 \left(\frac{\text{count}(c)}{N}\right)$$
   Nilai $H(X)$ dikelompokkan menjadi `low` ($\le 2{,}5$), `normal` ($\le 4{,}0$), `high` ($\le 5{,}5$), dan `very_high` ($> 5{,}5$).
2. **Dekode URI Multi-Lapis Tahan Galat (`safeDecodeUri` & `detectEncodingDepth`):**
   Melakukan dekode URL hingga 3 lapis untuk membongkar penyamaran *double/triple URL-encoding* (misalnya `%253Cscript%253E` $\rightarrow$ `%3Cscript%3E` $\rightarrow$ `<script>`). Apabila string mengandung tanda `%` literal yang tidak valid (misalnya `"Diskon 50% hari ini %3Cscript%3E"`), blok *fallback* mengekstrak dan men-decode hanya pola heksadesimal valid `/(?:%[0-9A-Fa-f]{2})+/g` sehingga tidak pernah mengalami *crash* `URIError`.
3. **Kepadatan Karakter Khusus (`specialCharDensity` & `densityBucket`):**
   Menghitung rasio kemunculan 27 karakter operator/simbol injeksi (`' " < > ( ) { } [ ] ; | & $ \` \ ! @ # % ^ * = + ~`) terhadap panjang teks hasil dekode (`low` $\le 0{,}05$; `normal` $\le 0{,}15$; `high` $\le 0{,}30$; `very_high` $> 0{,}30$).
4. **Penanda Pengayaan Fitur (`FLAG:*`):**
   Mendeteksi keberadaan indikator sintaksis (`FLAG:SQL_KEYWORDS`, `FLAG:XSS_PATTERN`, `FLAG:PATH_TRAVERSAL`, `FLAG:CMD_INJECTION`, `FLAG:SSRF_PATTERN`, `FLAG:PROTOTYPE_POLLUTION`). Sesuai batasan penelitian, RegEx di sini **sama sekali tidak memblokir input secara langsung**, melainkan hanya menyumbangkan token konteks ke dalam kalimat kanonikal yang akan diproyeksikan oleh model jaringan saraf ONNX.

### 4.3 Modul Tokenisasi Unigram Berbasis Trie (`src/tokenizer.ts`)
Untuk menghindari ketergantungan pada pustaka eksternal berukuran besar seperti `@huggingface/transformers`, `Model2VecTokenizer` mengimplementasikan algoritma tokenisasi Unigram/SentencePiece secara mandiri dalam 116 baris kode:
- **Konstruksi Pohon Trie (`buildTrie`):** Memuat 29.524 entri `vocab.json` ke dalam struktur pohon prefiks `Map<string, TrieNode>` sekali saja saat inisialisasi.
- **Normalisasi & Metaspace:** Mengubah teks menjadi huruf kecil, memberi spasi di sekitar tanda baca ASCII, lalu mengganti batas awal setiap kata dengan simbol metaspace `▁` (U+2581).
- **Pencarian Prefiks Terpanjang (*Greedy Longest-Match*):** Menelusuri Trie dari posisi karakter saat ini untuk menemukan subkata terpanjang yang memiliki ID token valid. Jika suatu karakter tidak ditemukan di Trie, tokenizer memetakan ke `unkTokenId` (`1`) dan melangkah maju menggunakan pemeriksaan titik kode Unicode (`codePointAt(pos) > 0xffff ? 2 : 1`) agar karakter 4-byte/emoji UTF-16 tidak terbelah.
- **Pembentukan Tensor Input:** Memotong atau menambahkan padding `padTokenId` (`0`) hingga panjang tetap `maxLength = 128`, menghasilkan `tokenIds` (`BigInt64Array(128)`) dan `attentionMask` (`BigInt64Array(128)` bernilai `1n` untuk token aktif dan `0n` untuk padding).

### 4.4 Mesin Inferensi ONNX, Seleksi WebGPU/WASM, & Antrean Sesi (`src/bouncer.ts`)
Graf `embedding_model.onnx` terdiri atas **39 node operasi ONNX (opset 14)** dan **2 tensor inisialisasi** (`embeddings` berukuran `[29524, 256]` dan bobot skala token `weights` berukuran `[29524]`). Graf menerima `token_ids` dan `attention_mask`, mengambil vektor serta bobot tiap token melalui `Gather`, mengalikan dengan `attention_mask`, melakukan rata-rata terbobot melalui `ReduceSum` dan `Div`, serta menormalisasi panjang vektor melalui `ReduceL2`.

Fitur rekayasa kunci pada `AiBouncer`:
1. **Tiga Mode Eksekusi Tanpa *Silent Fallback*:**
   - `"auto"` (bawaan): Memeriksa keberadaan adapter perangkat keras GPU melalui `navigator.gpu.requestAdapter({ powerPreference: "high-performance" })`. Bila tersedia, membuat sesi eksklusif `executionProviders: ["webgpu"]` dan memverifikasinya; bila gagal, otomatis me-release sesi dan beralih ke `["wasm"]`.
   - `"webgpu"` (mode benchmark terkontrol): Memaksa pembuatan sesi `["webgpu"]` murni dan langsung melempar `Error` eksplisit apabila GPU tidak tersedia atau kernel gagal, menjamin kemurnian data pengukuran WebGPU pada Bab IV.
   - `"wasm"` (mode benchmark terkontrol): Memaksa pembuatan sesi `["wasm"]` pada CPU.
2. **Verifikasi *1-Pass Kernel Warm-up*:**
   Di dalam `createAndVerifySession()`, SDK menjalankan satu kali inferensi pemanasan berdimensi `[1, 128]` saat `init()`. Langkah ini memaksa kompilasi *lazy shader* WGSL pada WebGPU sejak awal sekaligus memisahkan waktu inisialisasi/kompilasi dari waktu latensi inferensi *steady-state*.
3. **Serialisasi Konkurensi (`enqueueOrtTask`):**
   Menyusun seluruh panggilan `create()`, `run()`, dan `release()` ke dalam rantai Promise berurutan sehingga pemanggilan paralel di aplikasi peramban tidak pernah memicu galat *non-reentrant* `Session already started` dari modul WebAssembly/JSEP.
4. **Pelepasan Memori Eksplisit (`dispose()`):**
   Memanggil `await session.release()` untuk membebaskan buffer VRAM GPU dan *heap* WASM setiap kali konfigurasi diganti.

### 4.5 Mesin Klasifikasi k-NN & Kalibrasi Probabilitas (`src/knn.ts`)
Basis data referensi `vectors.bin` menyimpan **3.300 unit vektor** berdimensi 256 (`3.300 × 256 × 4 = 3.379.200 byte`), terbagi atas **600 vektor kelas `clean`** dan **2.700 vektor serangan** (18 kategori × 150 sampel, termasuk `sqli` dan `xss`).

Tahapan matematis di dalam `KnnClassifier.search()`:
1. **Perhitungan Kemiripan & Jarak Kosinus:**
   Karena vektor kueri $\mathbf{q}$ dan setiap vektor referensi $\mathbf{v}_i$ telah ternormalisasi L2 ($\|\mathbf{q}\|_2 = \|\mathbf{v}_i\|_2 = 1$), kemiripan kosinus tereduksi menjadi operasi perkalian titik (*dot product*):
   $$\text{sim}(\mathbf{q}, \mathbf{v}_i) = \sum_{d=0}^{255} q_d \cdot v_{i,d}, \quad \text{dist}(\mathbf{q}, \mathbf{v}_i) = 1 - \text{sim}(\mathbf{q}, \mathbf{v}_i)$$
2. **Pemilihan Top-$k$ & *Distance-Weighted Voting*:**
   Larik terbatas berukuran $k=5$ menyimpan lima tetangga dengan nilai $\text{dist}$ terkecil. Setiap tetangga ke-$j$ memberikan suara berbobot terhadap kelasnya ($y_j$):
   $$w_j = \max(0, 1 - \text{dist}_j), \quad V(c) = \sum_{j=1}^{k} w_j \cdot \mathbb{I}(y_j = c)$$
   Kelas pemenang sementara adalah $\hat{c} = \arg\max_c V(c)$.
3. **Keputusan Ambang Batas Jarak (*Distance Thresholding*):**
   Masukan dinyatakan sebagai serangan (`isAttack = true`) jika dan hanya jika:
   $$\hat{c} \neq \text{"clean"} \;\land\; \text{dist}_{(1)} \le \tau$$
   dengan $\tau$ adalah `distanceThreshold` sesuai profil sensitivitas (`low`: `0.065`, `medium`: `0.08`, `strict`: `0.12`). Apabila $\text{dist}_{(1)} > \tau$, label akhir dikembalikan ke `"clean"`.
4. **Kalibrasi Keyakinan (*Platt Scaling*):**
   Rata-rata antara kemiripan terdekat dan proporsi suara pemenang ($f = \frac{1}{2}(\text{sim}_{(1)} + \frac{V(\hat{c})}{\sum_c V(c)})$) dipetakan ke distribusi probabilitas logistik menggunakan parameter kalibrasi `labels.json` ($A = -2{,}207311$, $B = 4{,}805241$):
   $$P = \frac{1}{1 + e^{-(A \cdot f + B)}}$$

### 4.6 Fasad `WebGuard` & Interseptor Peramban (`src/guard.ts`)
- **`WebGuard.check(input)`:** Mendukung pemeriksaan objek `RequestInput` maupun string tunggal (melalui evaluasi *Dual-Context* `GET /search?q=...` dan `POST /api/comments`).
- **`guard.protectForm(selector, options)`:** Memasang *event listener* pada `submit`, membatalkan pengiriman bawaan, mengabaikan elemen `disabled` serta tombol/berkas (`file`, `submit`, `button`, `reset`, `image`), lalu memeriksa setiap nilai input. Bila terdeteksi serangan, memicu callback `onBlocked({ form, field, value, result })`; bila seluruh input bersih, memicu `onPassed(form)` atau melanjutkan `form.submit()`.
- **`guard.interceptFetch(options)`:** Membungkus `window.fetch` dengan pencegah *double-wrapping*, mengekstrak URL, metode, *query string*, *headers*, serta isi *body* baik dari parameter `init` (`string` maupun `URLSearchParams`) maupun dari objek `Request` menggunakan `await input.clone().text()` agar *stream* asli tidak rusak saat diteruskan ke peladen apabila request dinyatakan bersih. Bila terdeteksi serangan, request langsung digagalkan secara lokal dengan `DOMException(..., "AbortError")`.

### 4.7 Kuantisasi Model *Per-Channel Symmetric INT8* (`scripts/quantize.py`)
Skrip `scripts/quantize.py` memodifikasi protobuf `models/embedding_model.onnx` secara langsung menjadi `models/embedding_model_quant.onnx`:
- Matriks bobot FP32 `embeddings` ($\mathbf{W} \in \mathbb{R}^{29524 \times 256}$, `30.232.576 byte`) dikuantisasi secara simetris per kolom dimensi ($c \in \{0, \dots, 255\}$, `axis = 1`):
  $$S_c = \frac{\max_{0 \le r < 29524} |W_{r,c}|}{127}, \quad Q_{r,c} = \text{clamp}\left(\text{round}\left(\frac{W_{r,c}}{S_c}\right), -127, 127\right)$$
- Menyimpan tensor `embeddings_quantized` bertipe `INT8` (`7.558.144 byte`) dan vektor `embeddings_scale` bertipe `FLOAT` berdimensi `[256]` (`1.024 byte`).
- Mengubah node `Gather` agar mengambil baris `INT8` dari `embeddings_quantized`, lalu menyisipkan node standar ONNX opset-14 `DequantizeLinear(axis=1)` tepat sesudahnya. Total ukuran berkas model turun dari **30.354.050 byte (28,95 MiB)** menjadi **7.680.813 byte (7,32 MiB)** (**penghematan 74,70%**).

---

## 5. Siklus Evaluasi & Penyempurnaan Purwarupa (*Prototyping Refinement*)

Sesuai metode pengembangan sistem **Prototyping** (pengumpulan kebutuhan $\rightarrow$ perancangan $\rightarrow$ pembuatan purwarupa $\rightarrow$ **evaluasi purwarupa** $\rightarrow$ **penyempurnaan purwarupa** $\rightarrow$ implementasi & pengujian), pengembangan SDK `web-guard` melalui **lima iterasi evaluasi dan penyempurnaan** utama sebelum mencapai tahap *code freeze*:

### Iterasi 1: Penyederhanaan Antarmuka SDK, Koreksi URL Repositori Model, & Resolusi WASM Bundler
- **Temuan Evaluasi:** Purwarupa awal mengharuskan pengguna memanggil kelas `AiBouncer` dengan merakit seluruh atribut HTTP secara manual dan menyetel `modelBaseUrl` sendiri. Selain itu, audit statis menemukan bahwa URL CDN bawaan memakai *underscore* (`huggingface.co/khasinski/ai_bouncer`) yang menghasilkan galat HTTP 404 karena repositori model di Hugging Face menggunakan tanda hubung (`khasinski/ai-bouncer`), serta ketiadaan konfigurasi `ort.env.wasm.wasmPaths` berpotensi gagal memuat biner `.wasm` pada *bundler* modern (Vite/Next.js).
- **Penyempurnaan:** Membangun lapisan fasad *Plug & Protect* `WebGuard` (`init`, `check`, `protectForm`, `interceptFetch`), memperbaiki `DEFAULT_MODEL_CDN` ke `https://huggingface.co/khasinski/ai-bouncer/resolve/main`, menambahkan opsi `wasmPaths` dengan *fallback* jsDelivr otomatis sesuai versi runtime, serta membatasi berkas distribusi NPM melalui `"files": ["dist", "README.md"]` dan `"exports"` di `package.json`.

### Iterasi 2: Evaluasi Konteks Ganda (*Dual-Context*) untuk Masukan Teks Tunggal & Kalibrasi Ambang Batas
- **Temuan Evaluasi:** Saat menguji payload dasar seperti `"admin' OR '1'='1"` melalui `guard.check(string)` yang semula hanya membungkus teks ke `POST /api/submit`, hasil *mean pooling* token Model2Vec kalah suara oleh vektor `clean` (`clean: 3,771` vs `sqli: 0,9395`). Selain itu, ambang batas `sensitivity: "low"` sebesar `0,05` terlalu sempit sehingga melewatkan SQLi klasik (`dist = 0,0625`) dan XSS event handler (`dist = 0,0515`).
- **Penyempurnaan:** Menyempurnakan `WebGuard.check(string)` agar mengevaluasi string mentah pada dua konteks kanonikal yang selaras dengan distribusi vektor pra-latih—yakni konteks parameter kueri (`GET /search?q=...`) dan konteks isi komentar (`POST /api/comments`)—serta mengkalibrasi profil `sensitivity` menjadi `low = 0,065`, `medium = 0,08`, dan `strict = 0,12`.

### Iterasi 3: Ketahanan *Edge Cases* Masukan, Integritas Stream `Request`, & Penanganan Galat Cache
- **Temuan Evaluasi:**
  1. Payload serangan yang bercampur karakter `%` rusak (misalnya `"50% off %3Cscript%3Ealert(1)%3C%2Fscript%3E"`) membuat `decodeURIComponent` gagal men-decode keseluruhan teks.
  2. Karakter Unicode 4-byte/emoji terpotong menjadi dua token `[UNK]` karena pembacaan indeks UTF-16 biasa.
  3. `interceptFetch()` belum membaca properti dari objek `new Request(...)` maupun objek `URLSearchParams`.
  4. `AssetCache` sempat mengulang `fetch()` tanpa cek status HTTP ketika terjadi 404.
  5. Harness HTML uji peramban awal menempatkan literal `"</script>"` di dalam tag `<script>` inline sehingga memutus parser HTML5.
- **Penyempurnaan:** Mengimplementasikan `safeDecodeUri` 3-lapis dengan dekode selektif heksadesimal `%XX`, pembacaan `codePointAt()` di tokenizer, ekstraksi non-destruktif `input.clone().text()` dan `URLSearchParams` di `interceptFetch()`, pengabaian `<input type="file">` di `protectForm()`, pemisahan HTTP error di `AssetCache`, serta pemisahan skrip harness uji ke berkas modul eksternal `app.mjs` dengan sanitasi `escapeHtml()`.

### Iterasi 4: Isolasi Provider Benchmark, Siklus Hidup Memori ONNX, & Antrean Konkurensi Sesi Browser
- **Temuan Evaluasi:**
  1. Pemberian `executionProviders: ["webgpu", "wasm"]` sekaligus ke ONNX Runtime berisiko melakukan *silent fallback* ke WASM sementara SDK tetap melaporkan `"webgpu"`.
  2. Reset singleton belum memanggil `session.release()`, sehingga berisiko membocorkan memori saat eksperimen benchmark dijalankan berulang.
  3. Pengujian langsung di peramban Chrome mengungkap perbedaan perilaku kritis dengan Node.js: runtime WASM/JSEP di browser bersifat *non-reentrant* dan langsung melempar `Error: Session already started` ketika dua `session.run()` dipanggil paralel.
- **Penyempurnaan:** Memisahkan mode `'auto' | 'webgpu' | 'wasm'` dengan verifikasi *1-pass warm-up*, menambahkan `dispose()` dan `WebGuard.reset()` berbasis `session.release()`, serta membungkus seluruh operasi sesi ONNX ke dalam antrean mutex asinkron tingkat modul (`enqueueOrtTask`).

### Iterasi 5: Penyempurnaan Kuantisasi ke *Per-Channel Symmetric INT8* untuk Mengatasi Bug WGSL WebGPU
- **Temuan Evaluasi:** Setelah WebGPU Vulkan diaktifkan di Chrome Linux, kombinasi `FP32 + WASM`, `INT8 + WASM`, dan `FP32 + WebGPU` lulus 100%, namun kombinasi **`INT8 + WebGPU`** menghasilkan vektor rusak (`nearestDistance ≈ 0,91` untuk semua sampel). Audit terhadap kode shader WGSL `createDequantizeLinearProgramInfo` di dalam `onnxruntime-web` menemukan bug pembagian indeks ganda (`input[global_idx / 4]`) di upstream ORT khusus saat `DequantizeLinear` menggunakan skala skalar *per-layer* (`[]`) pada tensor `int8` yang ukurannya kelipatan 4 (`components = 4`, sehingga hanya 25% dimensi awal yang dibaca berulang 4 kali).
- **Penyempurnaan:** Memperbarui `scripts/quantize.py` dari skema *Per-Tensor* menjadi **Per-Channel Symmetric INT8** sepanjang sumbu dimensi (`axis = 1`, `embeddings_scale` berbentuk `[256]`). Bentuk skala 1D `[256]` mengaktifkan jalur `perAxisQuantization` (`components = 1`) pada shader WGSL WebGPU yang bebas dari pembagian indeks ganda, sekaligus meningkatkan ketelitian rekonstruksi tiap dimensi PCA Model2Vec.

---

## 6. Data Hasil Pengujian Verifikasi & Analisis Pembahasan

### 6.1 Hasil Verifikasi Fungsional & Komparasi Presisi FP32 vs INT8 (`npm run test:all`)

Pengujian menggunakan backend `wasm` pada sensitivitas paling permisif (`sensitivity: "low"`, $\tau = 0{,}065$) membandingkan model FP32 (`28,95 MiB`) dengan model *Per-Channel* INT8 (`7,32 MiB`):

| No | Kategori Kasus Uji | Masukan Pengujian | Ekspektasi | Hasil FP32 (`label` / `dist`) | Hasil INT8 (`label` / `dist`) | Selisih Jarak ($\Delta$) | Status |
| :-: | :--- | :--- | :---: | :---: | :---: | :---: | :---: |
| 1 | SQLi Klasik (Tautologi) | `admin' OR '1'='1` | Blokir | `sqli` (`0,0625`) | `sqli` (`0,0625`) | `0,0000` | **PASS** |
| 2 | SQLi Numerik | `' OR 1=1--` | Blokir | `sqli` (`0,0478`) | `sqli` (`0,0480`) | `0,0002` | **PASS** |
| 3 | SQLi `UNION SELECT` | `1 UNION SELECT username, password FROM users--` | Blokir | `nosql_injection`* (`0,0449`) | `nosql_injection`* (`0,0451`) | `0,0002` | **PASS** |
| 4 | XSS Tag `<script>` | `<script>alert('pwned')</script>` | Blokir | `xss` (`0,0425`) | `xss` (`0,0428`) | `0,0003` | **PASS** |
| 5 | XSS Event Handler | `<img src=x onerror=alert(document.cookie)>` | Blokir | `xss` (`0,0515`) | `xss` (`0,0517`) | `0,0002` | **PASS** |
| 6 | XSS Tag `<svg>` | `<svg onload=alert(1)>` | Blokir | `xss` (`0,0442`) | `xss` (`0,0445`) | `0,0003` | **PASS** |
| 7 | `%` Rusak + Encoded XSS | `50% off %3Cscript%3Ealert(1)%3C%2Fscript%3E` | Blokir | `xss` (`0,0240`) | *(diuji di FP32 & Browser)* | — | **PASS** |
| 8 | Teks Normal Produk | `Baju kemeja warna hitam ukuran L` | Lolos | `clean` (`0,1132`) | `clean` (`0,1134`) | `0,0002` | **PASS** |
| 9 | Teks Normal + Apostrof | `Jum'at sore beli baju ukuran L` | Lolos | `clean` (`0,1145`) | `clean` (`0,1146`) | `0,0001` | **PASS** |
| 10 | Teks Normal + `%` Rusak | `Diskon 50% hari ini %E0%A4%A` | Lolos | `clean` (`0,0631`) | *(diuji di FP32)* | — | **PASS** |
| 11 | Teks Normal + Emoji | `Halo semua 🚀 produk bagus banget ✨` | Lolos | `clean` (`0,1001`) | *(diuji di FP32)* | — | **PASS** |
| 12 | String Kosong | `""` | Lolos | `clean` (`0,0189`) | *(diuji di FP32)* | — | **PASS** |
| 13 | Pencarian Normal | `sepatu running pria original` | Lolos | `clean` (`0,0764`) | `clean` (`0,0765`) | `0,0001` | **PASS** |
| 14 | Nama & Email Normal | `John Doe, developer@example.com` | Lolos | `clean` (`0,0589`) | `clean` (`0,0590`) | `0,0001` | **PASS** |
| 15 | HTTP Login SQLi (`RequestInput`) | `POST /api/login` (`username=admin' OR '1'='1&password=123`) | Blokir | `sqli` (`0,0223`) | `sqli` (`0,0225`) | `0,0002` | **PASS** |
| 16 | HTTP JSON Bersih (`RequestInput`) | `POST /api/products` (`{"name":"Widget","price":29.99,...}`) | Lolos | `clean` (`0,0027`) | `clean` (`0,0026`) | `0,0001` | **PASS** |

*\*Catatan pada No. 3: Pada evaluasi Dual-Context, konteks `GET /search` mendeteksi payload `UNION SELECT` sebagai `sqli` (`dist = 0,0674`), sedangkan konteks `POST /api/comments` menempatkannya sedikit lebih dekat ke klaster serangan injeksi tetangga `nosql_injection` (`dist = 0,0449`), sehingga keduanya konsisten berstatus `isAttack = true` (terblokir).*

**Temuan Kunci Kuantisasi INT8:**
- Ukuran model berkurang **74,70%** (`28,95 MiB` $\rightarrow$ `7,32 MiB`).
- Waktu inisialisasi sesi WASM lokal turun signifikan dari **`~756,9 ms` (FP32)** menjadi **`~127,4 ms` (INT8)** (~5,9× lebih cepat).
- Kesamaan keputusan klasifikasi mencapai **100%** dengan pergeseran jarak kosinus maksimum hanya **`0,0003`**.

### 6.2 Hasil Pengujian di Peramban Nyata (*Real Browser Check* — Chrome Linux + Vulkan WebGPU)

Dari pengujian langsung pada harness `http://localhost:4173` di peramban Chrome Linux dengan akselerasi WebGPU aktif:
1. **Konsistensi Numerik Lintas Backend (WASM vs WebGPU):**
   - Pada model FP32, nilai `nearestDistance` antara `FP32 + WASM` dan `FP32 + WebGPU` terbukti **identik 100% hingga 4 angka di belakang koma** (`0,0625`, `0,0478`, `0,0425`, `0,0515`, `0,1216`, `0,0240`).
2. **Karakteristik Latensi WebGPU vs WASM pada Model Berukuran Sangat Kecil (*Micro-Embedding*):**
   - Untuk inferensi *batch* tunggal berukuran sangat kecil (`[1, 128]` token pada graf *shallow lookup* `Model2Vec` tanpa perkalian matriks Transformer besar), backend **WASM SIMD pada CPU** mencatat latensi *dual-context* sekitar **`4,6 – 5,7 ms`** (~2,3 – 2,8 ms per sekali jalan ONNX), sedangkan **WebGPU** mencatat sekitar **`12,0 – 13,6 ms`** (~6 ms per sekali jalan ONNX) akibat *overhead* transfer buffer CPU $\leftrightarrow$ GPU (*dispatch & readback overhead*).
   - Namun pada **waktu inisialisasi model FP32**, WebGPU mencatat waktu inisialisasi lebih singkat (**`195,10 ms`**) dibandingkan WASM (**`371,20 ms`**), sementara waktu inisialisasi tercepat secara keseluruhan dicapai oleh **`INT8 + WASM` (`75,40 ms`)** dan **`INT8 + WebGPU` (`94,20 ms`)**.
   - **Poin Pembahasan Penting untuk Bab IV:** Fenomena bahwa WASM SIMD sedikit lebih cepat daripada WebGPU untuk inferensi *single-sample* berdimensi kecil (`1 × 128` token lookup) merupakan temuan ilmiah yang sangat valid dalam literatur *In-Browser ML*: GPU unggul pada operasi matriks padat berdimensi besar (*compute-bound* / *large batch*), sedangkan untuk operasi *memory-lookup* ringan seperti `Model2Vec`, latensi pengiriman data melewati *bus* WebGPU (*CPU-to-GPU upload & GPU-to-CPU readback*) melebihi waktu hitung aktualnya, menjadikan WASM SIMD sangat kompetitif di perangkat klien.
3. **Efektivitas Web Cache API (`ai-bouncer-cache-v1`):**
   - *Cold Load* (kunjungan pertama): mengunduh 5 berkas dari server (`163,20 ms`) dan menyimpannya ke `CacheStorage`.
   - *Warm Load* (kunjungan berikutnya): menghasilkan **0 permintaan jaringan ke server (`delta = +0`)** dan memangkas waktu inisialisasi menjadi **`89,40 ms`**.
4. **Analisis Kasus Batas (*False Positive* pada Nama Pendek Ber-apostrof):**
   - Saat menguji `protectForm()` dengan masukan nama pendek `"O'Connor"` (8 karakter, mengandung tanda kutip tunggal `'`), model mengklasifikasikannya sebagai `SQLI` (`dist = 0,0583`), sedangkan kalimat panjang ber-apostrof `"Jum'at sore beli baju hitam ukuran L 🚀"` diloloskan dengan benar sebagai `CLEAN` (`dist = 0,1146`).
   - Hal ini terjadi karena pada string yang sangat pendek, keberadaan karakter `'` mendominasi kepadatan simbol dan bobot rata-rata token *static embedding*. Temuan ini menjadi bahan diskusi *trade-off Precision vs Recall* pada Bab IV sekaligus dasar saran *fine-tuning* kosakata lokal/nama diri pada Bab V.

---

## 7. Pengemasan Distribusi NPM & Panduan Integrasi Dashboard PoC

### 7.1 Hasil Pengemasan Paket NPM (`npm pack --dry-run`)
Konfigurasi `package.json` menggunakan daftar putih `"files": ["dist", "README.md"]` dan pemetaan `"exports"` ganda, menghasilkan paket siap publikasi yang sangat ramping:
- **Nama & Versi:** `web-guard@0.1.0`
- **Jumlah Berkas di Tarball:** `6` berkas (`package.json`, `README.md`, `dist/index.js`, `dist/index.mjs`, `dist/index.d.ts`, `dist/index.d.mts`)
- **Ukuran Paket Terkompresi:** **`30,8 kB`** (`113,2 kB` saat diekstrak) — direktori `models/` (~41 MB), `test/`, `scripts/`, `examples/`, dan `docs/` bersih tidak terbawa.

### 7.2 Cara Mengintegrasikan SDK ke Aplikasi Dashboard PoC / Benchmark Bab IV (Next.js / React / Vite)

1. **Salin aset model ke folder statis aplikasi PoC** (misalnya `public/models/` dan biner `.wasm`/`.mjs` dari `node_modules/onnxruntime-web/dist/` ke `public/wasm/` agar eksperimen lokal berjalan 100% terkontrol tanpa latensi internet):
2. **Gunakan API Siklus Hidup `WebGuard` di Skrip Benchmark Bab IV:**
   ```ts
   import { WebGuard } from "web-guard";

   // Contoh fungsi benchmark terkontrol untuk membandingkan 4 skenario di Bab IV
   async function runScenario(quantized: boolean, provider: "webgpu" | "wasm") {
     // 1. Lepaskan sesi ONNX sebelumnya agar tidak terjadi kebocoran memori
     await WebGuard.reset();

     // 2. Inisialisasi dengan konfigurasi eksplisit
     const t0 = performance.now();
     const guard = await WebGuard.init({
       modelBaseUrl: "/models",
       wasmPaths: "/wasm/",
       quantized,
       executionProvider: provider, // dipaksa tanpa silent fallback
       sensitivity: "medium",
       enableCache: true
     });
     const initTimeMs = performance.now() - t0;

     // 3. Pastikan provider aktual sesuai dengan skenario yang diuji
     console.assert(guard.getExecutionProvider() === provider);

     // 4. Jalankan pengujian dataset uji untuk menghitung TP, TN, FP, FN, & latensi
     const res = await guard.check("admin' OR '1'='1");
     return { initTimeMs, activeProvider: guard.getExecutionProvider(), res };
   }
   ```

### 7.3 Ringkasan Perintah Penting Repositori
```bash
npm run build           # Build bundel CJS, ESM, dan DTS ke dist/
npm run quantize        # Ekspor ulang models/embedding_model_quant.onnx (Per-Channel INT8)
npm test                # Jalankan suite verifikasi FP32 & Browser API mocks
npm run test:quantized  # Jalankan suite verifikasi & komparasi drift INT8 vs FP32
npm run test:all        # Jalankan seluruh suite pengujian CLI
npm run browser-check   # Jalankan server verifikasi peramban nyata di http://localhost:4173
```
