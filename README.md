# Scan Exam — Sınav Tarayıcı

Taranmış PDF sayfalarındaki veya kamera ve galeri görüntülerindeki sınav üst formunu okur. Öğrenci bilgilerini, soru puanlarını ve yazılı toplamı ortak, düzenlenebilir tabloda gösterir. Sonuçlar Excel'e aktarılır. Okuma bilgisayarda yerel çalışır.

Sınav kâğıtları yerel **GLM-OCR** okuyucusuyla işlenir. Soru sayısı **1–30**, her sorunun PÇ eşleşmesi **PÇ1–PÇ99** arasında dinamiktir. Aynı PÇ birden fazla soruya atanabilir; bir soru birden fazla PÇ ile de ilişkilendirilebilir (ör. `PÇ1+PÇ3`).

## Gereksinimler

- Otomatik model kurulumu için **Windows x64**.
- **Node.js 24 önerilir**; desteklenen en düşük sürüm `22.18.0`. Node.js ile gelen npm ve Git.
- İlk bağımlılık, motor ve model indirmeleri için internet bağlantısı.
- Kamera için güncel Chrome, Edge veya Safari; telefonda güvenilir HTTPS gerekir.
- PDF sayfaları Windows'ta yerleşik PDF desteğiyle hazırlanır. Diğer sistemlerde PDF okumak için Poppler (`pdfinfo` ve `pdftoppm`) PATH üzerinde bulunmalıdır.
- Yerel motor, sıkıştırılmış model ve kurulum dosyaları için disk alanı.

## Yeni bilgisayarda GLM-OCR kurulumu

PowerShell'de:

```powershell
git clone https://github.com/canaslann/ScanExam.git
cd ScanExam
npm ci
npm run reader:setup
npm run dev
```

Bilgisayarda **http://localhost:5173** adresini açın.

`reader:setup` şunları hazırlar:

| Bileşen | Görevi | Yaklaşık indirme |
|---|---|---:|
| Ollama `v0.35.0` | Proje içindeki yerel motor | 1,46 GB arşiv |
| `glm-ocr-eot:q8_0` | Varsayılan GLM-OCR okuyucu | 1,59 GB kaynak paket; ek yerel EOT kopyası |

Motor ve modeller `work/reader/` altında tutulur. Global Ollama kurulması veya ekran kartı/CPU paylaşımının elle ayarlanması gerekmez. Motor arşivi SHA-256 ile doğrulanır. GLM kurulumu sabit SHA-256 kaynak sürümünü kullanır; EOT kopyasında yalnız bitiş işareti metadata'sı eklenir, tensor verileri doğrulanır. Kurulu GLM modeli doğrulanır. Model kurulumu sınav fotoğraflarını göndermez.

İlk model yüklemesi okuma öncesinde ek bekleme oluşturabilir. Uygulamanın açılması tek başına modelin kurulu olduğu anlamına gelmez; okuyucunun durumunu **Okuyucuyu kontrol et** ile görün.

## Üretim sürümünü çalıştırma

```powershell
npm run build
npm start
```

Üretim uygulaması varsayılan olarak **http://localhost:3000** adresindedir. Bilgisayar, yerel okuyucu ve Node.js uygulaması açık kalmalıdır. Statik dosya barındırma tek başına yeterli değildir.

Geliştirme sunucusunda kullanıcı girişi yoktur; doğrudan geliştirme portunu internete açmayın. Telefon paylaşımı için aşağıdaki parolalı HTTPS akışını kullanın.

## Telefonda kamera kullanma

Telefon kamerası güvenilir HTTPS ister. `http://BILGISAYAR_IP:5173` adresi bunun için yeterli değildir.

Fotoğraf, öğrenci bilgileri ve sonuç trafiğinin Cloudflare üzerinden geçmesine izin verilen geçici kullanımda:

```powershell
npm run phone
```

Bu komut uygulamayı derler; proje içindeki doğrulanmış `cloudflared` paketini ilk seferde indirir ve geçici HTTPS adresini terminalde gösterir. Telefonu bu adrese bağlayın. Model indirmez; modelleri önce yukarıdaki kurulum komutlarıyla hazırlayın.

Varsayılan geçici kullanıcı adı ve parola **scanexam**. Gerçek kullanımda başlatmadan önce daha güçlü bir parola belirleyin:

```powershell
$env:SCANEXAM_PHONE_PASSWORD = 'buraya-en-az-8-karakterli-guclu-bir-parola-yazin'
npm run phone
```

Kullanıcı adı `scanexam` kalır. Bağlantı bilgileri yerel `work/phone/telefon-baglantisi.txt` dosyasına yazılır. Adres/parola geçidi tüm uygulama/API isteklerine uygulanır; model portu internete açılmaz.

Kapatmak için:

```powershell
npm run phone:stop
```

Bu komut telefon uygulaması ve tüneli kapatır. Tekrar açıldığında HTTPS adresi değişebilir. Bilgisayara aktarılmış tablo ve fotoğraflar korunur; eski adreste cihazda kalan aktarılmamış görüntüler yeni origin'e otomatik taşınmaz. Quick Tunnel kalıcı kurumsal dağıtım değildir. Kurumun kendi HTTPS vekili de kullanılabilir.

## Tarama ve sonuçlar

1. Ders, soru sayısı ve her sorunun PÇ eşleşmesini ayarlayın. Birden fazla PÇ ile ilişkili soru için PÇ numaralarını virgülle yazın (ör. `1, 3` → `PÇ1+PÇ3`; soru başına en fazla 10 PÇ). Kâğıttan okunan eşleşme aktif eşleşmeden farklıysa inceleme panelindeki **Kâğıttaki eşleşmeyi kullan** düğmesiyle uygulayabilirsiniz. İlk kayıttan sonra soru sayısı korunur; farklı sayıda soru için yeni sınav açın.
2. Tek veya çift okuma modunu seçin. Bu seçim her yeni kâğıtla birlikte kaydedilir.
3. Görüntü ekleme yöntemini seçin:
   - **PDF’den oku** (varsayılan): Her kâğıdı ayrı bir sayfa olarak tarayın, PDF’yi seçin ve **PDF’yi okut** düğmesine basın. Tek bir PDF, 50 MB ve 200 sayfa sınırları içinde tek veya çok sayfalı olabilir. PDF sayfaları dosyadaki sırayla kuyruğa alınır.
   - **Mevcut otomatik tarama:** en az üç uygun kare ve 500 ms sabitlik.
   - **Seri fotoğraf çekimi:** üst formu merkez 5:3 kadraja alıp düğmeyle kaydedin.
   - **Hızlı otomatik yakalama:** ilk uygun geometri/netlik karesinde yakalar; aynı kâğıt çıkarılana kadar tekrar çekmez.
   - **Galeriden toplu yükle:** üst form veya tam sayfa fotoğraflarını sırayla aktarır.
4. Kamera modlarında isim/numara ve Puan/Not satırlarının tamamını kadraja alın. Galeri tam sayfa kabul eder. Kamera görüntüsü en fazla 1600 piksel; galeri uzun kenarı en fazla 2400 piksel olarak hazırlanır.
5. Yeşil çekim onayı görüntünün **o cihazda kalıcı aktarım kuyruğuna kaydedildiğini** belirtir. Bilgisayara aktarım ve okuma ayrı aşamalardır; sonraki kâğıda geçebilirsiniz.
6. Sonuç tablosunda her satır ad-soyad ve numarayı, soru puanlarını ve toplamları gösterir. Soru sayısı arttığında puanlar yatay kaydırma yerine alt satırlara sarar; başlıktaki `S#`/PÇ etiketleri aynı ızgarada sütunların üstünde kalır. Hesaplanan toplam yazılı toplamdan farklıysa kırmızı görünür. Telefonda her öğrenci bir kart olarak listelenir. Sarı hücreleri kaynak görüntüyle karşılaştırın. PDF’den gelen satırda **Kontrol** düğmesi, büyütülebilen tam sayfayı dosya adı ve sayfa numarasıyla açar. Kaynak görüntüler sonuçlarla birlikte bilgisayarda saklanır.
7. **Excel'i indir** o andaki tabloyu alır. Eksik, hatalı veya onaylanmamış kayıtlar indirmeyi engellemez. Eksik puanlar boş, geçersiz metinler metin olarak korunur; numaraların baştaki sıfırları kaybolmaz. Soru başlıkları eşleşmeyi gösterir (ör. `S3 (PÇ1+PÇ3)`). Birden fazla PÇ ile ilişkili sorunun puanı, ilişkili her PÇ toplamına tam olarak eklenir.

Aynı bilgisayara bağlı cihazlar ortak tabloyu görür. Sunucu fotoğrafları FIFO sırasıyla okur; bilgisayara aktarılmış işler telefon kapansa da sürer. Model sonucu, okuma sırasında elle yapılan dolu hücre düzeltmelerini ezmez. Tamamlanmış kayıtlarda **Yeniden oku** aynı fotoğrafı yeniden sıraya alır.

İsteğe bağlı Excel öğrenci listesi için `.xlsx` veya `.xls` yükleyebilirsiniz. Öğrenci numarası ve ad-soyad ya da ayrı ad/soyad sütunları seçilir; en fazla 5000 öğrenci desteklenir. Liste ortak sınava aittir. Başında sıfır olan numaraları Excel'de metin olarak saklayın. Liste karşılaştırması ek model isteği göndermez; belirsiz eşleşmeler kontrol ister.

## GLM-OCR okuma modları

Form alanları bulunduğunda GLM-OCR, ad-soyad ve öğrenci numarasını renkli yakın kırpım ve kontrastı artırılmış etiketli kırpımdan kontrol eder. Numara satırı, çizginin altına taşan rakamlar kesilmesin diye alt çizginin biraz altına kadar kırpılır. Okuma sonunda hücrelerin bütün görünümleri birlikte değerlendirilir:

- **Numara:** en sık okunan uzunluktaki okumalar arasında her hane için çoğunluk alınır. Eşitlikte önceki karar korunur.
- **Ad-soyad:** kelime kelime oylanır. Rakam içeren bir okuma (ör. Z'nin `7` okunması: `BA7NA`) o harf için joker sayılır; tek başına ismi sildirmez. Windows Türkçe yazım denetleyicisi, görünümlerin çoğunun bir harf uzağında kalan bilinen kelimeyi önerebilir (`Beyram`/`Bgyram` → `Bayram`, `Metrn` → `Metin`, `TBRAHIM` → `İBRAHİM`). Sözlükte olmayan ama her görünümde aynı okunan soyadı (ör. `Teski`) korunur. El yazısında sık karışan harfler neredeyse tam destek sayılır: kuyruğu açık ğ'nin `p`/`q` okunması (`Daplı` → `Dağlı`), kancalı Ç'nin `G` okunması ve modelin a yerine yazdığı `ə`. İşaretsiz okunan kelime (`Dagli`) sözlükteki işaretli hâliyle (`Dağlı`) bilinen kelime sayılır. Bütün görünümler ğ'yi aynı yanlış okuduğunda (`Kağan` → `Kaplan`) iki ad da gerçek olabileceği için ad değiştirilmez; ğ'li hâli alternatif olarak eklenir ve alan kontrole işaretlenir.

Seçilen değer önceki okumadan farklıysa önceki okuma alternatiflerde kalır ve alan kontrol için sarı işaretlenir. Görünümler tam uyuşmadığında da alan sarı kalır.

**Tek · hızlı**, puan tablosunu ve kimlik satırlarını GLM-OCR ile okur. **Çift · karşılaştırmalı**, ayrı hücre görünümlerini kontrol eder ve ilk okuma 9 saniyenin altında tamamlanırsa ikinci okuma başlatır. Model hazırlığı en fazla 180 saniye, görüntü hazırlığı ve okuma birlikte en fazla 120 saniye sürer. Hızlı modda isteğe bağlı kontroller 20 saniyelik hedef süreye göre sınırlandırılır. PDF sayfalarında bu süre sayfa hazırlığından değil okumanın başından sayılır; uzun süren bir hazırlık, açık renkli kalemle boş okunan hücrelerin ve rakam kontrollerinin yapılmasını engellemez. Gerçekten boş hücreler boş bırakılır.

### Şablon ve puan tablosu algılama

Formun ve puan tablosunun sayfadaki yeri kâğıttan kâğıda ve şablondan şablona değişebilir. Okuyucu sabit koordinat kullanmaz; yatay ve dikey çizgileri her kâğıtta ölçer. Puan tablosu, form çerçevesinin altındaki düzenli aralıklı dört çizgiden aranır ve ancak yapılandırılmış soru sayısı kadar gerçek sütun çizgisiyle doğrulanırsa kabul edilir. Kurallar kutusuna yapışık, dar veya tam genişlikte tablolar desteklenir. Tablo üst bantta bulunamazsa daha uzun bir bant ölçülür. Satır etiketi `Puan:` veya `Öğrencinin Puan:` olabilir. `S1-PÇ1-20` gibi başlıklardaki son sayı sorunun en yüksek puanıdır, PÇ'ye katılmaz. `S3-PÇ1,PÇ3-10` başlığı `PÇ1+PÇ3` olarak okunur.

PDF sayfalarında puan tablosu büyük boyutta, tablo olarak okunur. Önce renkli görüntü kullanılır. Açık kırmızı/pembe kalemle yazılmış ve bu görüntüde görünmeyen hücreler, mürekkebi koyulaştırılmış ikinci görüntüden doldurulur; renkli görüntüde okunan değerler değiştirilmez. Çizgiyi biraz taşan rakamlar da okunur: puan tablosu alt çizginin altından pay bırakılarak, yazılı not ise Not satırının altına uzanan bir bantta okunur. Aynı notun iki kez yazılması (`98 98`) tek değer sayılır. Boş bir soru hücresi puan satırını kısaltsa da (`5 18 25`) ayrıntılı görüntüdeki Not satırı okunur.

Her puan hücresi tablo okumasından sonra kendi başına, iki ayrı kırpımla (normal ve beyaz kenarlı 2x) yeniden okunur. Benzer el yazısı rakamlar (4/6, 2/7, 1/7, 3/8, 1/4, 8/5) böyle yakalanır. Toplam tutsa bile kontrol yapılır, çünkü yanlış okunan bir puanla yanlış okunan Not birbirini tutabilir (13→18 ile 73→78). Değer yalnızca iki kırpım aynı başka tam sayıyı gösterirse değişir; tek kırpım farklı okursa ilk değer kalır, alan sarı işaretlenir ve okumalar alternatiflerde görünür. Hücre okuması rakam yerine rakama benzeyen harfler gösterirse (L gibi yazılmış 4 için `IL`) puan değişmez; başka bir kırpım tablodaki sayıyı doğrulamıyorsa alan sarı işaretlenir. Model el yazısı 4'ü sık sık 6 okur (tersi nadirdir). Bu yüzden kırpımlarla doğrulanmamış bir hücredeki 6, onu 4 yapmak puanları kâğıttaki Not ile tam tutturuyorsa ve bunu sağlayan tek hücre oysa 4 seçilir; okunan değer alternatiflerde kalır, alan sarı kalır. Başka rakam çiftleri için Not'tan tahmin yapılmaz. Tüm satırın yeniden okunması tablonun hatasını tekrarladığı için kanıt sayılmaz.

Numara sabit 11 haneye zorlanmaz. Puanlar toplamdan türetilmez, yazılı toplam hesaplanan toplamla değiştirilmez; sabit rakam değiştirme veya eşit soru puanı varsayımı yoktur. Toplam uyuşmazlığı kontrolü tetikler; görsel kanıtın yerini tutmaz. Çözülemeyen 100 puan aşımı ve mükerrer numaralar satır onayını engeller.

Süreler modelin bellekte olmasına, GPU/CPU dağılımına, soru sayısına, fotoğrafa ve ek kontrollere bağlıdır. Model hazırlığı, aktarım ve FIFO beklemesi tanıma süresinden ayrıdır. Modeller son kullanımdan sonra 30 dakika bellekte tutulabilir.

## Güncelleme

Bekleyen cihaz aktarımlarını tamamlayın. Çalışan uygulamayı kapattıktan sonra:

```powershell
git pull --ff-only
npm ci
npm run reader:setup
```

Modeller zaten kuruluysa tekrar indirilmez. Geliştirme için `npm run dev`; üretim için `npm run build` ve `npm start` kullanın. Açık telefon üretim süreci kaynak kodu kendiliğinden yenilemez: aktarımlar tamamlandıktan sonra `npm run phone:stop`, ardından `npm run phone` çalıştırıp yeni HTTPS adresini açın.

## Veri ve sınırlar

- Ortak tablo, fotoğraflar ve kalıcı kuyruk: `work/shared/scanexam.sqlite` ve SQLite WAL/SHM dosyaları.
- Cihazda 20 aktarılmamış görüntü / 120 MB; bilgisayarda 20 bekleyen-okunan iş / 120 MB fotoğraf ve 2000 satır sınırı.
- **Yeni sınav**, onaydan sonra bütün bağlı cihazların ortak tablo ve fotoğraflarını kaldırır.
- Yedek için uygulamaları kapatın; SQLite ve varsa WAL/SHM dosyalarını birlikte saklayın. Excel'i düzenli dışa aktarın.
- Tarayıcı verisini temizlemek aktarılmamış görüntüleri kaybettirebilir. Aktarım bitene kadar telefon sekmesini açık tutun.
- Tek aktif sınav ortaktır; kullanıcı bazlı veya çoklu eşzamanlı sınav yönetimi yoktur.
- `work/`, model dosyaları, fotoğraflar, test etiketleri, veritabanı ve telefon parolaları depoya dahil değildir.

## Sorun giderme

| Durum | Kontrol |
|---|---|
| `node` / `npm` bulunamıyor | Node.js 24 kurun, PowerShell'i yeniden açın; `node --version` ve `npm --version` çalıştırın. |
| Okuma modeli kurulu değil | `npm run reader:setup` çalıştırın. |
| İsim veya numara eksik ya da yanlış | Kaynak fotoğrafı kontrol edin; okunan diğer değerler hücrenin alternatiflerindedir. Belirsiz el yazısında (ör. `7`/`2`, `9`/`3`) model hata yapabilir. Kesin numara/isim için Excel öğrenci listesini yükleyin; okumalar listedeki öğrencilerle eşleştirilir. |
| Motor bulunamadı / bağlantı kurulamadı | Kurulumu tamamlayıp uygulamayı yeniden açın; `work/reader/service.log` dosyasını inceleyin. Varsayılan motor adresi `http://127.0.0.1:11435`. |
| İlk okuma yavaş | İlk model yüklemesini ve CPU/RAM paylaşımını hesaba katın. |
| "Şablon bulunamadı" (sarı uyarı) | Satır hata vermez: sayfa şablonsuz, bütünüyle okunur ve bütün alanlar sarı gelir. Uyarı nedeni söyler: kâğıttaki soru sütunu sayısı ayardan farklıysa (ör. "kâğıtta 5 soru sütunu var, ayarlarda 6 soru seçili") doğru soru sayısıyla yeni sınav açın; puan tablosu ölçülemediyse tablonun tamamını yeniden tarayın; üst form tanınmıyorsa farklı bir şablondur, alanları kâğıttan kontrol edin. Puan satırı sütunlara oturmazsa okunan satır uyarıda gösterilir, puanlar kaydırılarak yazılmaz. Boş görüntüler eskisi gibi reddedilir. |
| Telefonda kamera açılmıyor | Güvenilir HTTPS, güncel normal tarayıcı ve kamera izni kullanın. |
| Telefon eski sürümü gösteriyor | Aktarımı tamamlayıp `phone:stop` ve `phone` ile yeniden başlatın; yeni adresi açın. |
| Sarı hücre / toplam farkı | Kaynak fotoğrafı kontrol edin. İki model okumasının uyuşması tek başına doğruluk kanıtı değildir. |

## İleri ayarlar

Standart kurulumda ortam değişkeni gerekmez. Gerekirse PowerShell'de uygulamayı başlatmadan önce ayarlayın:

| Değişken | Varsayılan / açıklama |
|---|---|
| `SCANEXAM_READER_URL` | `http://127.0.0.1:11435`; yalnız HTTP loopback adresleri kabul edilir. |
| `SCANEXAM_READER_THREADS` | GLM tarafında varsayılan 4 iş parçacığı; isteğe bağlı 1–64. |
| `SCANEXAM_DATA_DIR` | `work/shared`; dev ve telefon aynı veri dizinini kullanmalıdır. |
| `SCANEXAM_PHONE_PASSWORD` | Geçici varsayılan `scanexam`; gerçek kullanımda değiştirin. |
| `SCANEXAM_HTTPS_CERT`, `SCANEXAM_HTTPS_KEY` | Doğrudan geliştirme HTTPS'i için birlikte verilir; telefon sertifikaya güvenmelidir. |
| `SCANEXAM_PUBLIC_ORIGIN` | Kendi üretim HTTPS vekilinizin tam origin'i; özgün Host korunmalıdır. |

## Geliştirme ve doğrulama

```powershell
npm test
npx tsc --noEmit
npm run lint
npm run build
```

Testler dinamik soru/PÇ şeması ve geometrisi, GLM-OCR karşılaştırmaları, literal sıfırlar/boşlar/toplamlar, Excel, kalıcı ortak kuyruk, öğretmen düzenlemeleri, iptal ve telefon parola/kaynak denetimlerini kapsar. 1, 3, 7, 12 ve 30 soru geometrisi, farklı konumlardaki puan tabloları, çoklu PÇ eşleşmeleri, PÇ toplamları ve ad-soyad/numara okumalarının oylanması test edilir; farklı soru sayılı gerçek fotoğraflar ayrıca sahada denenmelidir.

Yerel benchmark araçları: [reader/benchmark/README.md](reader/benchmark/README.md). Gerçek fotoğrafları, öğrenci numaralarını veya beklenen cevapları kaynak koda eklemeyin. Yerel etiket/raporları `work/benchmark/` altında tutun.

Model ve motor belgeleri [GLM-OCR](https://github.com/zai-org/GLM-OCR), [Ollama](https://github.com/ollama/ollama).
