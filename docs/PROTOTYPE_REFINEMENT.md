# Catatan Evaluasi & Penyempurnaan Purwarupa (*Prototype Refinement Log*)

Dokumen ini mencatat secara sistematis seluruh temuan pada tahap **Evaluasi Purwarupa (*Prototype Evaluation*)** beserta solusi rekayasa perangkat lunak pada tahap **Penyempurnaan Purwarupa (*Prototype Refinement*)** sesuai metodologi *Prototyping* (Bab II Subbab 2.2.8 & Bab III–IV Skripsi).

---

## Ringkasan Iterasi Penyempurnaan

| Iterasi | Fokus Evaluasi | Temuan Masalah pada Purwarupa Awal | Penyempurnaan yang Diterapkan | Hasil Verifikasi |
| :---: | :--- | :--- | :--- | :--- |
| **1** | Kemudahan Integrasi (*Developer Experience*) & Distribusi Aset | API awal (`AiBouncer`) terlalu teknis (wajib menyusun metadata HTTP manual); URL default Hugging Face memakai `ai_bouncer` (*underscore*) yang menghasilkan HTTP 404; konfigurasi `wasmPaths` belum tersedia untuk bundler modern. | Merancang *High-Level Plug & Protect API* (`WebGuard`: `check`, `protectForm`, `interceptFetch`), memperbaiki URL CDN ke `khasinski/ai-bouncer`, serta menambahkan konfigurasi `wasmPaths` & whitelist `"files"` pada `package.json`. | Inisialisasi *zero-config* 1 baris berjalan valid; ukuran paket NPM terkontrol (`30.6 kB`, 6 berkas tanpa folder `models/`). |
| **2** | Akurasi Deteksi String Tunggal & Ambang Batas (*Threshold*) | Pemeriksaan string bebas (misal `"admin' OR '1'='1"`) yang dibungkus ke path generik `/api/submit` kalah suara (*voting*) oleh klaster `clean`; preset `low` (`0.05`) terlalu ketat sehingga melewatkan SQLi klasik (`dist = 0.0625`). | Menerapkan *Dual-Context Canonical Evaluation* (`GET /search?q=...` untuk pola kueri/SQLi dan `POST /api/comments` untuk pola form/XSS) serta mengkalibrasi preset sensitivitas (`low: 0.065`, `medium: 0.08`, `strict: 0.12`). | Seluruh variasi uji SQLi klasik, numerik, `UNION`, dan XSS berhasil diblokir bahkan pada mode `low`, sementara teks normal lolos. |
| **3** | Ketahanan *Edge Cases* & Integrasi Browser API | Karakter `%` rusak membatalkan `decodeURIComponent` seluruh payload; emoji UTF-16 terpecah menjadi 2 token `[UNK]`; `interceptFetch()` melewatkan objek `Request` & `URLSearchParams`; error HTTP 404 di `AssetCache` memicu *double-fetch*. | Menambahkan *3-layer selective URL decoding* (`safeDecodeUri`), *Unicode code-point stepping* di tokenizer, inspeksi non-destruktif `Request.clone().text()` + `URLSearchParams`, pengabaian `<input type="file">`, dan pemisahan error jaringan vs `CacheStorage`. | Input dengan `%` rusak + XSS encoded tetap terdeteksi (`dist = 0.024`); stream `Request` tetap utuh ke server; *Warm Cache Hit* mencapai 0 request jaringan. |
| **4** | Kontrol Backend Benchmark, Siklus Hidup Memori, & Konkurensi WASM | Array `["webgpu", "wasm"]` berpotensi *silent fallback* ke WASM; `resetInstance()` belum memanggil `session.release()`; eksekusi `session.run()` paralel di browser melempar `Error: Session already started` karena runtime WASM/JSEP bersifat *non-reentrant*. | Memisahkan opsi `'auto' \| 'webgpu' \| 'wasm'` dengan *1-pass warm-up* verifikasi kernel, menambahkan `dispose()`/`reset()` berbasis `session.release()`, serta membangun antrean serialisasi asinkron (`enqueueOrtTask`). | Tidak ada *silent fallback*; pergantian sesi bebas *memory leak*; pemanggilan `Promise.all([check(), ...])` paralel di browser berjalan 100% bebas error. |
| **5** | Kompatibilitas & Presisi Kuantisasi `INT8 + WebGPU` | Pada peramban dengan WebGPU aktif, model INT8 *per-tensor* (`scale` skalar `[]`) menghasilkan vektor rusak (`nearestDistance ≈ 0.91`) akibat bug pembagian indeks ganda (`global_idx / 4` pada mode vektorisasi `vec4<f32>`) di shader WGSL `DequantizeLinear` upstream `onnxruntime-web`. | Menyempurnakan `scripts/quantize.py` dari *Per-Tensor* menjadi *Per-Channel Symmetric INT8 Post-Training Weight Quantization* (`embeddings_scale` berdimensi `[256]` pada `axis = 1`), sehingga memaksa jalur skalar `components = 1` yang bebas bug di shader WGSL. | Kompatibel penuh pada WebGPU maupun WASM, ukuran model tetap **7.32 MB (-74.7%)**, dan *max cosine distance drift* terhadap FP32 membaik 4× lipat dari `0.0012` menjadi **`0.0003`**. |

---

## Penjabaran Teknis Mendalam per Iterasi (Bahan Naskah Bab III / Bab IV)

### 1. Penyempurnaan Arsitektur API & Distribusi Paket (`src/guard.ts`, `src/bouncer.ts`, `package.json`)
- **Masalah:** Purwarupa awal mengharuskan pengembang aplikasi merakit objek `RequestInput` (`method`, `path`, `headers`, `params`, `body`) secara manual, sehingga menyulitkan integrasi pada aplikasi *frontend* modern. Selain itu, URL repositori bawaan mengarah ke nama repositori GitHub (`khasinski/ai_bouncer`) alih-alih repositori Hugging Face yang sebenarnya (`khasinski/ai-bouncer`), serta belum menyediakan pengaturan jalur berkas `.wasm` untuk *bundler* seperti Vite atau Next.js.
- **Penyempurnaan:**
  - Dibangun kelas fasad `WebGuard` di atas `AiBouncer` yang menyediakan tiga antarmuka utama: `guard.check()` untuk inspeksi string/objek satu baris, `guard.protectForm()` untuk proteksi formulir DOM otomatis, dan `guard.interceptFetch()` sebagai lapisan interseptor `window.fetch` di sisi klien.
  - Dikoreksi konstanta `DEFAULT_MODEL_CDN` ke `https://huggingface.co/khasinski/ai-bouncer/resolve/main` dan ditambahkan opsi `wasmPaths` dengan *fallback* CDN otomatis sesuai versi runtime `ort.env.versions.web`.
  - Ditambahkan konfigurasi `"exports"` (ESM/CJS + deklarasi tipe `.d.mts`/`.d.ts`) dan pembatasan `"files": ["dist", "README.md"]` di `package.json` agar aset lokal `models/` (~41 MB) tidak membebani paket distribusi NPM.

### 2. Penyelarasan Konteks Kanonikal (*Dual-Context Evaluation*) & Kalibrasi Sensitivitas (`src/guard.ts`)
- **Masalah:** Vektor referensi pra-latih di `vectors.bin` (3.300 vektor) diekstraksi dari representasi HTTP utuh. Ketika string masukan tunggal (misal `"admin' OR '1'='1"`) dibungkus ke satu endpoint statis `POST /api/submit`, hasil *mean pooling* `Model2Vec` terdistraksi oleh token metadata HTTP sehingga tetangga `clean` mendominasi *weighted voting* $k$-NN.
- **Penyempurnaan:**
  - Metode `WebGuard.check(string)` disempurnakan untuk mengevaluasi masukan mentah pada dua konteks kanonikal yang merepresentasikan titik masuk utama aplikasi web: konteks parameter kueri (`GET /search` dengan `params: { q: input }`) dan konteks isi formulir (`POST /api/comments` dengan `body: input`).
  - Ambang batas jarak kosinus (*distance threshold*) dikalibrasi secara empiris ke dalam tiga profil sensitivitas: `low` (`0.065`), `medium` (`0.08`), dan `strict` (`0.12`).

### 3. Penguatan *Edge Cases* Prapemrosesan, Tokenisasi, & Browser API (`src/preprocessor.ts`, `src/tokenizer.ts`, `src/cache.ts`, `src/guard.ts`)
- **Masalah:**
  1. Masukan yang mencampurkan karakter persen tidak valid dengan muatan serangan tersandi (misalnya `"50% off %3Cscript%3Ealert(1)%3C%2Fscript%3E"`) menyebabkan `decodeURIComponent()` melempar `URIError` dan membatalkan proses dekode secara keseluruhan.
  2. Iterasi indeks berbasis UTF-16 pada tokenizer memotong pasangan *surrogate* (seperti karakter emoji 4-byte) menjadi dua token `[UNK]` terpisah.
  3. Pada `interceptFetch()`, pemanggilan `fetch(new Request(url, init))` atau `body: new URLSearchParams(...)` belum terinspeksi sehingga berisiko meloloskan muatan pada objek `Request`.
  4. Pada `AssetCache`, kegagalan HTTP 404 tertangkap oleh blok *fallback* `CacheStorage` yang memicu pengunduhan ulang tanpa validasi status HTTP.
- **Penyempurnaan:**
  1. Diimplementasikan fungsi `safeDecodeUri()` hingga 3 lapis yang secara otomatis beralih ke pencocokan selektif pola heksadesimal `/(?:%[0-9A-Fa-f]{2})+/g` ketika string mengandung karakter `%` rusak.
  2. Diperbaiki langkah pembacaan karakter tak dikenal menggunakan `String.prototype.codePointAt()` agar karakter Unicode di luar *Basic Multilingual Plane* (`> 0xFFFF`) tetap dihitung satu unit token.
  3. Ditambahkan ekstraksi metode, *header*, serta pembacaan *stream* non-destruktif melalui `input.clone().text()` untuk objek `Request` dan serialisasi `URLSearchParams` pada `interceptFetch()`, serta pengecualian `<input type="file">` pada `protectForm()`.
  4. Dipisahkan penanganan galat jaringan HTTP (`!res.ok`) dari galat kuota/akses `CacheStorage` pada `AssetCache`.

### 4. Isolasi Backend Eksekusi, Pencegahan *Memory Leak*, & Antrean Konkurensi Sesi (`src/bouncer.ts`, `src/guard.ts`)
- **Masalah:**
  1. Pemberian daftar `executionProviders: ["webgpu", "wasm"]` dalam satu panggilan `InferenceSession.create()` memungkinkan runtime beralih diam-diam ke WASM saat inisialisasi GPU gagal, sementara SDK tetap melaporkan `"webgpu"` (*silent fallback*), yang dapat merusak validitas eksperimen komparasi WebGPU vs WASM.
  2. Penggantian konfigurasi *singleton* belum memanggil `session.release()`, berisiko menimbulkan kebocoran memori GPU/WASM pada pengujian berulang.
  3. Pengujian langsung di peramban mengungkap bahwa runtime WASM/JSEP `onnxruntime-web` mengunci *state* sesi selama inferensi berlangsung (*non-reentrant*) dan melempar `Error: Session already started` apabila dua panggilan `session.run()` berjalan bersamaan.
- **Penyempurnaan:**
  1. Disediakan opsi eksplisit `executionProvider: "auto" | "webgpu" | "wasm"`. Mode `"webgpu"` memaksa eksekusi eksklusif `["webgpu"]` beserta verifikasi `navigator.gpu.requestAdapter()` dan *1-pass warm-up* (`[1, 128]`) tanpa *fallback*, sedangkan mode `"auto"` melakukan *graceful fallback* ke `"wasm"` bila WebGPU gagal.
  2. Ditambahkan metode `dispose()` dan `WebGuard.reset()` yang memanggil `await session.release()` serta `clearCache()` untuk pengelolaan siklus hidup eksperimen.
  3. Dibangun mekanisme antrean mutex asinkron (`enqueueOrtTask`) di tingkat modul yang menserialisasi seluruh operasi `create`, `run`, dan `release`, sehingga pemanggilan `check()` maupun `fetch()` paralel sepenuhnya aman di peramban.

### 5. Penyempurnaan Kuantisasi *Per-Channel Symmetric INT8* untuk Kompatibilitas WebGPU (`scripts/quantize.py`)
- **Masalah:** Saat menguji kombinasi **`INT8 + WebGPU`** secara nyata di peramban Chrome, sesi berhasil dibuat pada provider `"webgpu"`, namun seluruh vektor keluaran mengalami kerusakan numerik (`nearestDistance ≈ 0.91` terhadap seluruh kelas). Audit kode sumber shader WGSL `createDequantizeLinearProgramInfo` pada `onnxruntime-web` menemukan bug pada jalur kuantisasi *per-layer* (skala skalar `[]`) ketika ukuran tensor (`128 × 256 = 32.768`) habis dibagi 4: runtime mem-pack 4 byte `int8` ke `uint32` (`8.192` elemen) sekaligus memvektorisasi output ke `vec4<f32>` (`components = 4`, `global_idx = 0..8191`), tetapi shader tetap membagi indeks dengan 4 (`input[global_idx / 4]`). Akibat pembagian ganda tersebut, hanya 25% elemen pertama embedding yang dibaca berulang 4 kali sementara 75% dimensi sisanya terbuang.
- **Penyempurnaan:**
  - Skrip `scripts/quantize.py` disempurnakan dari *Per-Tensor* menjadi **Per-Channel Symmetric Post-Training Weight Quantization INT8** sepanjang sumbu dimensi embedding (`axis = 1`, menghasilkan tensor `embeddings_scale` berdimensi 1D `[256]` dengan titik nol implisit $Z = 0$ pada operator `DequantizeLinear` opset 14).
  - Secara matematis, setiap kolom dimensi $c \in \{0, \dots, 255\}$ pada matriks bobot $\mathbf{W} \in \mathbb{R}^{29524 \times 256}$ memiliki faktor skala independen:
    $$S_c = \frac{\max_{r} |W_{r, c}|}{127}, \quad Q_{r, c} = \text{clamp}\left(\text{round}\left(\frac{W_{r, c}}{S_c}\right), -127, 127\right)$$
  - Pada shader WGSL `onnxruntime-web`, bentuk `embeddings_scale` `[256]` mengaktifkan jalur `perAxisQuantization = true` (`components = 1`), yang mengeksekusi penjabaran byte `unpack4xI8(input[global_idx / 4])[global_idx % 4]` secara eksak tanpa pembagian indeks ganda.
- **Dampak Empiris:**
  - Ukuran berkas `embedding_model_quant.onnx` tetap **7.32 MB** (**-74.7%** dari 28.95 MB FP32, hanya bertambah 1 KB untuk 256 nilai *float32* skala).
  - Galat jarak kosinus maksimum (*max cosine distance drift*) terhadap model FP32 turun 4× lipat dari `0.0012` menjadi **`0.0003`**, dengan kesamaan label klasifikasi **100%**.
