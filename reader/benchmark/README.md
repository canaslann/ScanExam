# Yerel OCR karşılaştırması

Bu araçlar deney içindir; uygulamanın modelini, GPU ayarını veya 120 saniyelik zaman aşımını değiştirmez. İstekler yalnızca localhost'a gider. Model dosyaları resmî Ollama/PaddlePaddle kaynaklarından indirilir, SHA-256 kontrolünden sonra kurulurlar.

## Hazırlık

Node 22.18+ ve projenin bağımlılıkları gerekir. `npm run reader:setup` mevcut okuyucu motorunu kurar. Benchmark, `work/reader/v0.35.0` motorunu ve mevcut model önbelleğini kullanır. Bağımsız portları 11436 (Ollama) ve 11437 (Paddle) boş olmalıdır; başka bir servis varsa durdurulmaz.

Referans dosyası `work/benchmark/cases.json` yerel tutulur. Fotoğraf yollarını, doğrulanmış alanları ve gerektiğinde elle işaretlenmiş bölge koordinatlarını içerir. Örnek biçim `cases.example.json` dosyasındadır. Gerçek öğrenci bilgilerini Git'e eklemeyin. Beklenen cevaplar modele gönderilmez.

```powershell
node reader/benchmark/prepare.mjs
node reader/benchmark/prepare.mjs --width 1024
node reader/benchmark/prepare.mjs --region-scale 2
node reader/benchmark/setup.mjs glm-ocr:q8_0
node reader/benchmark/setup.mjs paddle
```

Normal Ollama indirmesi bağlantı nedeniyle başarısızsa aynı resmî registry/manifest/digest/önbellek düzenini kullanan alternatif:

```powershell
node reader/benchmark/download-ollama.mjs glm-ocr:q8_0
```

İndirmeler kısmi dosyalardan devam eder. Büyük bağlantılar kopuyorsa küçük aralıklar denenebilir; her aralığın HTTP 206, Content-Range ve boyut bilgisi, kurulumdan önce de bütün dosyanın SHA-256 değeri doğrulanır:

```powershell
$env:BENCHMARK_RANGE_DOWNLOAD = '1'
node reader/benchmark/setup.mjs paddle
node reader/benchmark/download-ollama.mjs glm-ocr:q8_0
```

Aynı modeli/dosyayı iki ayrı indirme sürecinde eşzamanlı çalıştırmayın. İndirme sırasında yalnızca model dosyaları alınır; sınav fotoğrafları yüklenmez.

## Ölçüm

GPU kullanılabiliyorsa kullanan profil varsayılandır. CPU profili yalnızca benchmark'ın alt süreçlerini etkiler; sistem GPU'sunu kapatmaz. Modeller sıralı denenir; eşzamanlı iki benchmark başlatmayın.

```powershell
node reader/benchmark/run.mjs --device auto --output work/benchmark/all-auto.json
node reader/benchmark/run.mjs --device cpu --threads 4 --output work/benchmark/all-cpu.json

# Tek model / görüntü boyutu deneyi

node reader/benchmark/report.mjs work/benchmark/all-auto.json work/benchmark/all-cpu.json
npm test
```

Önceden aynı adlı sonuç dosyası varsa `--output` için yeni bir ad seçin; sonuçlar her okumadan sonra bu dosyaya yazılır. Ham cevaplar kişisel veri içerebilir ve Git tarafından dışlanan `work/benchmark` altında tutulmalıdır.

GLM-OCR varsayılan olarak yerel `/api/generate` ve üreticinin önerdiği boş JSON nesnesi biçimindeki çıkarım istemini kullanır (`top-native-json`). Eski uygulama istemiyle kontrol için `--glm-mode contract`, yerel OCR görevleriyle aynı üç bölgeyi okumak için `--glm-mode regions` kullanılabilir. Paddle kendi `OCR:` / `Table Recognition:` görevleriyle üç bölgeyi okur. Bu bölgeler elle işaretlidir; süre otomatik hizalama/bölge bulmayı içermez. Paddle'ın auto profili paketlenmiş NVIDIA CUDA backend'ini kullanır; diğer GPU türleri için hazır destek iddiası yoktur. Gerçek offload sunucu günlüğünden kontrol edilmelidir.

Paddle'ın OTSL tablo çıktısı hücre konumları korunarak ayrıştırılır. Boş hücreler kaydırılmaz; yazılı toplam puanların toplamından hesaplanmaz. `--region-scale 2` yalnız bölge resimlerini iki kat büyütür; bu yeni görüntü ayrıntısı üretmez ve her modelde iyileşme garantisi değildir. Bu profil için `--cases work/benchmark/prepared-cases-regions-x2.json` kullanılır.

## GLM'nin ayrı bitiş işareti deneyi

Bu oturumda resmî GLM Q8 GGUF dosyasındaki eksik `tokenizer.ggml.eot_token_id` yüzünden yerel OCR cevabı bitmeyip çıktı sınırına kadar tekrarlandı. [Ollama düzeltmesi](https://github.com/ollama/ollama/pull/17195) esas alınarak yalnız bir test kopyasına `<|user|>` token kimliği eklendi. Özgün dosya korunur; tüm 527 tensörün türü, boyutu ve veri SHA-256 değerlerinin aynı olduğu doğrulanır. Bu bir model eğitimi veya ağırlık değişimi değildir. Test alias'ı `glm-ocr-eot:q8_0`, provenance kaydı `work/benchmark/models/glm-eot/provenance.json` dosyasıdır.

Python ve `gguf==0.19.0` (NumPy/tqdm/PyYAML bağımlılıklarıyla) gerekir. İsteğe bağlı yerel kurulum ve deney:

```powershell
python -m pip install --target work/benchmark/python-deps gguf==0.19.0
node reader/benchmark/setup-glm-eot.mjs
node reader/benchmark/run.mjs --device auto --models glm-ocr-eot:q8_0 --glm-mode regions --output work/benchmark/glm-ocr-eot-regions-auto.json
node reader/benchmark/run.mjs --device cpu --models glm-ocr-eot:q8_0 --glm-mode regions --output work/benchmark/glm-ocr-eot-regions-cpu.json
```

Gerekirse Python yolunu `BENCHMARK_PYTHON` ile verin. Kopya ve Ollama alias'ı ek disk alanı kullanır; özgün model yeniden indirilmez. Bu işaret düzeltmesini taşımayan GLM'nin başarısız bölgesel testi aday doğruluğu olarak sıralanmamalıdır; tanı kaydı olarak korunur.

## Sonuçların anlamı

- Her kâğıtta 5 soru puanı, yazılı toplam, ad ve öğrenci numarası ayrı değerlendirilir: 8 el yazısı alanı. Ders kodu/adı ve 5 PÇ eşleşmesi ayrıca 7 basılı alandır.
- Türkçe harfler ve numaranın başındaki sıfırlar korunur. Puanlar toplanarak yazılı toplam veya belirsiz puan düzeltilmez. Başarısız istekler doğruluk paydasında kalır.
- İlk istek ve sonraki sıcak okumalar ayrıdır. Ollama ilk isteğinde model yüklemeyi içerir; Paddle modeli sunucu başlangıcında yükler, bu süre `setupMs` alanındadır ve istek sürelerine dahil değildir. Toplam kullanıcı beklemesini karşılaştırırken bu farkı hesaba katın.
- İsteklere 600 saniye tanınması bir uygulama değişikliği değil, 120 saniyeyi aşan çalışmaları ölçebilmek içindir. Raporun 120 saniye sütunu istek sürelerini gösterir.
- Windows bellek örnekleyicisi süreç ağacının çalışma kümesini ve özel bellek miktarını ölçer. Bunlar minimum RAM gereksinimi değildir. Paylaşılan sayfalar birden fazla sayılabilir. Örnekleyici erişemiyorsa sıfır örnek, ölçümün eksik olduğu anlamına gelir.
- 4 kâğıt bir başlangıç testidir; genel doğruluk, tüm ofis bilgisayarları veya 8 GB RAM için yeterlilik kanıtı değildir. Dört iş parçacığı daha eski bir CPU'yu taklit etmez. Son seçim için farklı el yazıları ve gerçek düşük donanım üzerinde ayrıca test gerekir.
- Videoda aynı kâğıdın keskin ve farklı karelerini seçip alan bazında karşılaştırmak denenebilir. Aynı fotoğrafı deterministik modelle tekrarlamak yeni kanıt sağlamaz. Birkaç okumanın anlaşması da doğruluk garantisi değildir. Bu veri setinde video bulunmadığından video kazancı ölçülmüş değildir.

## Bu oturumdaki durum

GLM-OCR ve PaddleOCR-VL-1.5 CPU/GPU deneyleri ve bölge büyütme denemeleri `work/benchmark/comparison.md` dosyasındadır.

## Uygulamanın GLM-OCR ölçümü

Uygulamadaki otomatik görüntü hazırlama ve GLM-OCR okuma akışı için etiketli bir vaka dosyası kullanın.

```powershell
node reader/benchmark/glm-production.mjs --cases work/benchmark/cases.json
```

Hazır kırpılmış görüntüler için `--prepared` ekleyin. Sonuçlar ad-soyad, öğrenci numarası, soru puanları ve yazılı Not için ayrı doğruluk ölçümü içerir. Ölçüm model hazırlığını ayrı kaydeder ve her kâğıdın işlenme süresini raporlar.
