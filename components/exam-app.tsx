"use client";
/* eslint-disable @next/next/no-img-element -- Source photos are fetched from the local computer, never an image optimizer. */
import { useEffect, useRef, useState } from "react";
import { AlertTriangle, Camera, CheckCircle2, Eye, FileSpreadsheet, FileText, Images, ListChecks, LoaderCircle, Pause, PencilLine, Play, Plus, RefreshCw, ScanLine, ScanSearch, Trash2, Upload, Users, XCircle, Zap, ZoomIn, ZoomOut } from "lucide-react";
import { useTheme } from "next-themes";
import { ThemeControls } from "@/components/theme-controls";
import { Toaster, toast } from "sonner";
import { Button } from "@/components/ui/button";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from "@/components/ui/alert-dialog";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { prepareCaptureImage } from "@/lib/capture-image";
import { LiveCamera } from "@/components/live-camera";
import { RapidCamera } from "@/components/rapid-camera";
import { exportExamWorkbook, MAX_PCS_PER_QUESTION, MAX_QUESTIONS, parsePcSet, pcCodes, validPcSet, validQuestionCount } from "@/lib/exam";

/** "PÇ1+PÇ3" is entered and shown as "1, 3" beside the PÇ prefix. */
const pcLabel = (set: string) => pcCodes(set).map(code => code.slice(2)).join(", ");
import { parseScore, sumFilledScores, type CheckMode } from "@/lib/reader-contract";
import { approvalIssue, cellKeys, cellState, cellValue, editCell, exportIssues, MAX_PENDING, metadataSignature, metadataWarnings, rowSignature, sessionExam, type CellKey, type ScanRow, type ScanSession } from "@/lib/scan-session";
import { sharedPhoto } from "@/lib/shared-client";
import { useSharedScan } from "@/hooks/use-shared-scan";
import { StudentRosterUpload } from "@/components/student-roster-upload";
import { GLM_LABEL, READER_LABELS } from "@/lib/reader-choice";
import { MAX_PDF_BYTES, MAX_PDF_PAGES } from "@/lib/pdf-scan";

type CaptureMethod = "pdf" | "stable" | "manual" | "rapid" | "gallery";
const CAPTURE_METHODS: { value: CaptureMethod; label: string; hint: string; Icon: typeof FileText }[] = [
  { value: "pdf", label: "PDF", hint: "Taranmış PDF dosyası", Icon: FileText },
  { value: "stable", label: "Otomatik tarama", hint: "Kâğıt netleşince çeker", Icon: ScanSearch },
  { value: "rapid", label: "Hızlı yakalama", hint: "İlk algılamada çeker", Icon: Zap },
  { value: "manual", label: "Seri çekim", hint: "Düğmeyle tek tek çek", Icon: Camera },
  { value: "gallery", label: "Galeri", hint: "Kayıtlı fotoğraflar", Icon: Images },
];
const SECTIONS = [
  { id: "exam-setup", label: "Sınav" },
  { id: "live-scan", label: "Tarama" },
  { id: "results", label: "Sonuçlar" },
] as const;
type ResultFilter = "all" | "review" | "error";

/** Same rule as exportIssues: a finished row whose cells or PÇ still need a look. */
function needsReview(session: ScanSession, row: ScanRow) {
  if (row.status !== "done") return false;
  return cellKeys(session.pcMap.length).some(key => cellState(session, row, key).color !== "green")
    || (metadataWarnings(session, row).length > 0 && row.metadataApproval !== metadataSignature(session, row));
}

type ReaderStatus = { ready: boolean; model: string; message: string };
async function readerStatus(): Promise<ReaderStatus> {
  try {
    const response = await fetch("/api/reader", { signal: AbortSignal.timeout(5000), cache: "no-store" });
    if (!response.ok) throw new Error();
    return await response.json();
  } catch {
    return { ready: false, model: "", message: "Yerel okuyucuya ulaşılamıyor. Bilgisayardaki motoru kontrol edin; görüntüler korunuyor." };
  }
}
export function ExamApp() {
  const { resolvedTheme } = useTheme();
  const sync = useSharedScan();
  const { session, sessionRef, ready, error: storageError, paused, uploads, writing, updateRow, updateMeta } = sync;
  const [captureMethod, setCaptureMethod] = useState<CaptureMethod>("pdf");
  const [pdfSelection, setPdfSelection] = useState<{ file: File; opId: string; examId: string } | null>(null);
  const [importing, setImporting] = useState(false);
  const [importProgress, setImportProgress] = useState("");
  const importLock = useRef(false);
  const [mode, setMode] = useState<CheckMode>("single"), [status, setStatus] = useState<ReaderStatus | null>(null);
  const [selected, setSelected] = useState<string | null>(null), [photo, setPhoto] = useState<{ id: string; url: string; clear: boolean } | null>(null);
  const [zoomedPhoto, setZoomedPhoto] = useState<string | null>(null);
  const [originalPdfPreview, setOriginalPdfPreview] = useState(false);
  const photoZoom = selected !== null && zoomedPhoto === selected;
  const selectedRow = session.rows.find(row => row.id === selected);
  const sourcePage = selectedRow?.pdfPage;
  const clearPreview = Boolean(sourcePage) && !originalPdfPreview;
  const photoUrl = photo?.id === selected && photo.clear === clearPreview ? photo.url : null;
  const selectedHasPhoto = selectedRow?.hasPhoto;
  const pdfInput = useRef<HTMLInputElement>(null);
  const gallery = useRef<HTMLInputElement>(null), replacement = useRef<string | null>(null);
  useEffect(() => {
    let disposed = false;
    const refresh = () => void readerStatus().then(value => { if (!disposed) setStatus(value); });
    refresh(); const timer = setInterval(refresh, 10_000);
    return () => { disposed = true; clearInterval(timer); };
  }, []);
  useEffect(() => {
    let disposed = false, url: string | undefined;
    if (selected && selectedHasPhoto) void sharedPhoto(selected, clearPreview).then(blob => {
      if (disposed) return; url = URL.createObjectURL(blob); setPhoto({ id: selected, url, clear: clearPreview });
    }).catch(() => { if (!disposed) toast.error("Bilgisayardaki kaynak görüntü açılamadı."); });
    return () => { disposed = true; if (url) URL.revokeObjectURL(url); };
  }, [selected, selectedHasPhoto, sourcePage?.page, clearPreview]);
  const serverPending = session.rows.filter(row => row.status === "queued" || row.status === "reading").length;
  const pending = serverPending + uploads;
  const progress = uploads > 0 ? `${uploads} görüntü aktarım bekliyor · bu cihazda kayıtlı`
    : session.rows.some(row => row.status === "reading") ? "Okuma sürüyor · taramaya devam edebilirsiniz."
    : serverPending > 0 ? "Okuma sırası bekleniyor · taramaya devam edebilirsiniz." : "";
  const issues = exportIssues(session);
  const editable = sync.connected, usable = editable;
  const completed = session.rows.filter(row => row.status === "done").length;
  const excessiveRows = session.rows.flatMap((row, i) => (sumFilledScores(row.draft.scores) ?? 0) > 100 ? [i + 1] : []);
  const approvalProblem = selectedRow ? approvalIssue(session, selectedRow) : undefined;
  const metadataReview = selectedRow && selectedRow.metadataApproval !== metadataSignature(session, selectedRow)
    ? metadataWarnings(session, selectedRow) : [];
  // Without a template the cause and the unplaced score line lead the panel.
  const templateHints = selectedRow?.draft.templateIssue
    ? (selectedRow.draft.warnings || []).filter(warning => warning.startsWith("Puan satırı \"")) : [];
  const readingDetails = [...new Set(selectedRow?.draft.warnings || [])]
    .filter(warning => warning !== selectedRow?.draft.templateIssue && !templateHints.includes(warning));
  const rosterMatch = selectedRow?.draft.rosterMatch?.rosterId === session.roster?.id ? selectedRow?.draft.rosterMatch : undefined;
  const scoreSum = selectedRow ? sumFilledScores(selectedRow.draft.scores) : null;
  const totalMismatch = selectedRow && scoreSum !== null && !approvalProblem &&
    cellState(session, selectedRow, "writtenTotal").color === "yellow" &&
    Number(selectedRow.draft.writtenTotal.replace(",", ".")) !== scoreSum;
  function reviewField(key: CellKey) {
    if (!selectedRow) return null;
    const question = /^s\d+$/.test(key);
    return (
      <div key={key} className="min-w-0 space-y-1.5">
        <Label htmlFor={`review-${selectedRow.id}-${key}`} className="text-xs text-muted-foreground">
          {key === "fullName" ? "Ad soyad" : key === "studentNumber" ? "Öğrenci no" : key === "writtenTotal" ? "Kâğıtta yazan toplam" : key.toUpperCase()}
          {question && <span className="ml-1 text-[10px] text-muted-foreground">{session.pcMap[Number(key.slice(1)) - 1]}</span>}
        </Label>
        <EditableCell compact session={session} row={selectedRow} field={key} disabled={!editable}
          onEdit={value => void updateRow(selectedRow.id, row => editCell(row, key, value)).catch(() => undefined)} />
        {!!selectedRow.draft.alternatives?.[key]?.length && (
          <details className="text-xs text-warning-text">
            <summary className="cursor-pointer">Alternatifler</summary>
            <p className="mt-1 break-words">{selectedRow.draft.alternatives[key].join(" / ")}</p>
          </details>
        )}
      </div>
    );
  }
  async function capture(blob: Blob, replacementId?: string, source: "camera" | "gallery" = "camera") {
    if (!usable) throw new Error("Bilgisayar bağlantısı hazır değil; görüntü korunmalı.");
    if (uploads >= MAX_PENDING) throw new Error("Cihazdaki aktarım kuyruğu dolu; aktarımın tamamlanmasını bekleyin.");
    await sync.capture(blob, mode, replacementId, source);
  }
  async function importSelectedPdf() {
    if (!pdfSelection || !usable || importLock.current) return;
    importLock.current = true;
    setImporting(true);
    setImportProgress("PDF yükleniyor ve sayfalar hazırlanıyor…");
    try {
      await sync.importPdf(pdfSelection.file, pdfSelection.opId, pdfSelection.examId, mode);
      setPdfSelection(null);
      setImportProgress("PDF kuyruğa eklendi. Sayfalar dosyadaki sırayla okunacak.");
    } catch (error) {
      setImportProgress("");
      toast.error(error instanceof Error && error.name !== "TimeoutError" && !(error instanceof TypeError)
        ? error.message : "PDF aktarımı doğrulanamadı. Aynı dosya seçiliyken tekrar deneyin.");
    } finally {
      importLock.current = false;
      setImporting(false);
    }
  }
  function approve(row: ScanRow) {
    void sync.command({ action: "approve", id: row.id, signature: rowSignature(row, sessionRef.current) })
      .then(() => {
        setSelected(current => current === row.id ? null : current);
        toast.success("Satır kontrol edildi; puan/toplam değiştirilmedi.");
      })
      .catch(cause => toast.error(cause instanceof Error ? cause.message : "Kontrol tamamlanamadı."));
  }
  async function remove(row: ScanRow) {
    if (row.status === "reading") return;
    await sync.command({ action: "remove", id: row.id, signature: rowSignature(row, sessionRef.current) })
      .then(() => setSelected(current => current === row.id ? null : current))
      .catch(() => undefined);
  }
  function manual() {
    void sync.command({ action: "manual", id: crypto.randomUUID() }).catch(() => undefined);
  }
  const [filter, setFilter] = useState<ResultFilter>("all");
  const [resetOpen, setResetOpen] = useState(false);
  const [activeSection, setActiveSection] = useState<string>(SECTIONS[0].id);
  useEffect(() => {
    const observer = new IntersectionObserver(entries => {
      const visible = entries.filter(entry => entry.isIntersecting)
        .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top)[0];
      if (visible) setActiveSection(visible.target.id);
    }, { rootMargin: "-100px 0px -55% 0px" });
    for (const { id } of SECTIONS) { const element = document.getElementById(id); if (element) observer.observe(element); }
    return () => observer.disconnect();
  }, []);
  const errorCount = session.rows.filter(row => row.status === "error").length;
  const reviewCount = session.rows.filter(row => needsReview(session, row)).length;
  const visibleRows = session.rows.map((row, index) => ({ row, index }))
    .filter(({ row }) => filter === "all" || (filter === "error" ? row.status === "error" : needsReview(session, row)));
  const finishedPercent = session.rows.length ? Math.round((completed / session.rows.length) * 100) : 0;
  const resetDisabled = !usable || pending > 0 || writing > 0 || importing;
  function resetExam() {
    void sync.command({ action: "reset", revision: sync.snapshot()?.revision })
      .then(() => { setSelected(null); setPdfSelection(null); setImportProgress(""); setFilter("all"); })
      .catch(() => undefined);
  }
  function openGallery(replacementId: string | null = null) {
    replacement.current = replacementId;
    gallery.current?.click();
  }
  const stepLinks = (className: string) => (
    <nav className={`step-nav ${className}`} aria-label="Bölümler">
      {SECTIONS.map(({ id, label }, i) => (
        <a key={id} href={`#${id}`} aria-current={activeSection === id || undefined}>
          <b>{i + 1}</b>{label}
          {id === "results" && session.rows.length > 0 && <small>{session.rows.length}</small>}
        </a>
      ))}
    </nav>
  );
  return (
    <main className="exam-app min-h-screen pb-12 text-foreground">
      <Toaster theme={resolvedTheme === "dark" ? "dark" : "light"} richColors position="top-center" />
      <header className="app-header">
        <div className="workspace-width">
          <div className="app-header-row">
            <div className="brand">
              <div className="brand-mark"><ScanLine className="size-5" /></div>
              <div className="min-w-0">
                <h1 className="brand-title">Scan Exam</h1>
                <p className="brand-caption">
                  {[session.courseCode, session.courseName].filter(Boolean).join(" · ") || "Ders bilgisi girilmedi"}
                </p>
              </div>
            </div>
            {stepLinks("step-nav-desktop")}
            <div className="header-actions">
              <span className="live-dot" data-on={sync.connected || undefined} title={sync.connected ? "Bilgisayara bağlı" : "Bilgisayara bağlanılıyor"}>
                {sync.connected ? "Bağlı" : "Bağlanıyor"}
              </span>
              <ThemeControls />
              <Button variant="outline" size="sm" className="new-exam-button h-9" disabled={resetDisabled}
                title={resetDisabled && pending > 0 ? "Kuyruktaki okumalar bitince yeni sınav başlatılabilir." : undefined}
                onClick={() => setResetOpen(true)}>
                <Plus className="size-4" /><span>Yeni sınav</span>
              </Button>
            </div>
          </div>
          {stepLinks("step-nav-mobile")}
        </div>
      </header>
      <div className="workspace-width workspace-body">
        <section className="stat-strip" aria-label="Özet">
          <StatTile icon={<Users className="size-[18px]" />} value={session.rows.length} label="Öğrenci kaydı" />
          <StatTile tone="success" icon={<CheckCircle2 className="size-[18px]" />} value={completed} label="Okunan" />
          <StatTile tone="info" icon={<ListChecks className="size-[18px]" />} value={reviewCount} label="Kontrol bekleyen" />
          <StatTile tone="danger" icon={<XCircle className="size-[18px]" />} value={errorCount} label="Hatalı" />
        </section>
        {storageError && (
          <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-danger-border bg-danger-soft p-4 text-sm text-danger-text">
            <p className="flex items-start gap-2"><AlertTriangle className="mt-0.5 size-4 shrink-0" />{storageError}</p>
            {editable && (
              <Button variant="outline" size="sm"
                onClick={() => void sync.command({ action: "pause", paused })
                  .then(() => toast.success("Bilgisayar bağlantısı hazır."))
                  .catch(() => undefined)}>
                <RefreshCw className="size-4" />Yeniden dene
              </Button>
            )}
          </div>
        )}
        {!ready && !storageError && (
          <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
            <LoaderCircle className="size-4 animate-spin" />Bilgisayardaki ortak tabloya bağlanılıyor…
          </p>
        )}

        <Card id="exam-setup" className="setup-card">
          <CardHeader><PanelTitle index={1} title="Sınav bilgileri" /></CardHeader>
          <CardContent className="space-y-5">
            <div className="grid gap-4 sm:grid-cols-[1fr_2fr_10rem]">
              <div>
                <Label htmlFor="course-code" className="field-label">Ders kodu</Label>
                <Input id="course-code" disabled={!usable} value={session.courseCode}
                  onChange={(e) => updateMeta({ courseCode: e.target.value })} />
              </div>
              <div>
                <Label htmlFor="course-name" className="field-label">Ders adı</Label>
                <Input id="course-name" disabled={!usable} value={session.courseName}
                  onChange={(e) => updateMeta({ courseName: e.target.value })} />
              </div>
              <div>
                <Label htmlFor="question-count" className="field-label">Soru sayısı (1–{MAX_QUESTIONS})</Label>
                <Input
                  key={session.pcMap.length}
                  id="question-count"
                  type="number"
                  min={1}
                  max={MAX_QUESTIONS}
                  disabled={!usable || importing || session.rows.length > 0}
                  title={session.rows.length > 0 ? "Soru sayısı ilk kayıttan sonra korunur. Farklı soru sayısı için yeni sınav başlatın." : undefined}
                  defaultValue={session.pcMap.length}
                  onBlur={(e) => {
                    const count = Number(e.target.value);
                    if (validQuestionCount(count))
                      updateMeta({ pcMap: Array.from({ length: count }, (_, i) => sessionRef.current.pcMap[i] || "PÇ1") });
                    else {
                      e.target.value = String(sessionRef.current.pcMap.length);
                      toast.error("Soru sayısı 1–30 arasında olmalı.");
                    }
                  }}
                  onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                />
              </div>
            </div>
            <div>
              <div className="mb-2 flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <p className="text-sm font-semibold">Soru – PÇ eşleşmesi</p>
                <p className="text-xs text-muted-foreground">PÇ1–PÇ99 · birden fazla PÇ için virgül: 1, 3</p>
              </div>
              <div className="pc-grid">
                {session.pcMap.map((pc, i) => (
                  <div key={i} className="pc-tile">
                    <Label htmlFor={`pc-${i}`}>S{i + 1}</Label>
                    <div>
                      <span>PÇ</span>
                      <Input
                        key={pc}
                        id={`pc-${i}`}
                        aria-label={`S${i + 1} PÇ türleri`}
                        title={pcCodes(pc).join(" + ")}
                        inputMode="numeric"
                        placeholder="1, 3"
                        disabled={!editable}
                        defaultValue={pcLabel(pc)}
                        onBlur={(e) => {
                          const value = parsePcSet(e.target.value);
                          if (value) {
                            e.target.value = pcLabel(value);
                            if (value === sessionRef.current.pcMap[i]) return;
                            const map = [...sessionRef.current.pcMap];
                            map[i] = value;
                            updateMeta({ pcMap: map });
                          } else {
                            e.target.value = pcLabel(sessionRef.current.pcMap[i]);
                            toast.error(`PÇ türleri 1–99 arasında olmalı; en fazla ${MAX_PCS_PER_QUESTION} PÇ virgülle ayrılabilir.`);
                          }
                        }}
                        onKeyDown={(e) => { if (e.key === "Enter") e.currentTarget.blur(); }}
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
            <StudentRosterUpload roster={session.roster} disabled={!usable || writing > 0} command={sync.command} />
          </CardContent>
        </Card>

        <div className="grid items-start gap-5 lg:grid-cols-[minmax(0,1.65fr)_minmax(0,1fr)]">
          <Card id="live-scan" className="scan-card">
            <CardHeader>
              <div className="panel-head">
                <PanelTitle index={2} title="Kâğıt ekle" />
                <span className="text-xs text-muted-foreground">Okuyucu: <b className="font-semibold text-foreground">{GLM_LABEL}</b></span>
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="method-grid" role="group" aria-label="Görüntü ekleme yöntemi">
                {CAPTURE_METHODS.map(({ value, label, hint, Icon }) => (
                  <button key={value} type="button" className="method-option" aria-pressed={captureMethod === value}
                    disabled={importing} onClick={() => { setCaptureMethod(value); setImportProgress(""); }}>
                    <Icon /><span className="grid gap-0.5"><b>{label}</b><small>{hint}</small></span>
                  </button>
                ))}
              </div>
              {captureMethod === "pdf" ? (
                <div className="dropzone">
                  <i><FileText className="size-5" /></i>
                  <div>
                    <p className="text-sm font-semibold">{pdfSelection ? pdfSelection.file.name : "PDF dosyası seçin"}</p>
                    <p className="mt-1 text-xs text-muted-foreground">Her kâğıt ayrı sayfada · en fazla 50 MB ve {MAX_PDF_PAGES} sayfa</p>
                  </div>
                  <input ref={pdfInput} type="file" accept=".pdf,application/pdf" className="hidden"
                    onChange={(event) => {
                      const file = event.target.files?.[0];
                      const examId = sync.snapshot()?.examId;
                      event.target.value = "";
                      if (!file || !examId) return;
                      setImportProgress("");
                      if (!file.size || file.size > MAX_PDF_BYTES) {
                        toast.error("PDF boş veya 50 MB sınırını aşıyor.");
                        return;
                      }
                      setPdfSelection({ file, examId, opId: crypto.randomUUID() });
                    }} />
                  <div className="flex flex-wrap justify-center gap-2">
                    <Button variant="outline" disabled={!usable || importing} onClick={() => pdfInput.current?.click()}>
                      <FileText className="size-4" />{pdfSelection ? "Başka PDF seç" : "PDF seç"}
                    </Button>
                    <Button disabled={!usable || !pdfSelection || importing || writing > 0} onClick={() => void importSelectedPdf()}>
                      {importing ? <LoaderCircle className="size-4 animate-spin" /> : <Upload className="size-4" />}
                      PDF’yi okut
                    </Button>
                  </div>
                </div>
              ) : captureMethod === "rapid" ? (
                <RapidCamera questionCount={session.pcMap.length}
                  enabled={usable && uploads < MAX_PENDING && !importing} onCapture={capture} />
              ) : captureMethod !== "gallery" ? (
                <LiveCamera key={captureMethod} captureMode={captureMethod}
                  questionCount={session.pcMap.length}
                  enabled={usable && uploads < MAX_PENDING && !importing}
                  onCapture={capture} />
              ) : (
                <div className="dropzone">
                  <i><Images className="size-5" /></i>
                  <div>
                    <p className="text-sm font-semibold">Fotoğrafları seçin</p>
                    <p className="mt-1 max-w-md text-xs text-muted-foreground">Tam sayfa veya üst form fotoğrafları; birden fazla seçebilirsiniz. Hizalama gerekmez, fotoğraflar sırayla aktarılıp okunur.</p>
                  </div>
                  <Button disabled={!usable || importing || uploads >= MAX_PENDING} onClick={() => openGallery()}>
                    <Upload className="size-4" />Fotoğrafları seç
                  </Button>
                </div>
              )}
              {captureMethod !== "pdf" && captureMethod !== "gallery" && <p className="text-xs leading-5 text-muted-foreground">{captureMethod === "rapid"
                ? "Uygun form ilk net algılamada yakalanır. Aynı kâğıt yeniden çekilmez; sıradakini koymadan önce kâğıdı çerçeveden çıkarın. Daha net görüntü için Otomatik taramayı seçebilirsiniz."
                : "Fotoğrafı ekledikten sonra okuma sonucunu beklemeden devam edin. Aktarım görüntü başına genelde 3–5 saniye sürer."}</p>}
              {captureMethod !== "pdf" && sync.lastTransferMs !== null && <p className="flex items-center gap-2 text-sm text-success-text" role="status"><CheckCircle2 className="size-4 shrink-0" />Son fotoğraf aktarıldı · {(sync.lastTransferMs / 1000).toFixed(1)} sn</p>}
              {importProgress && <p role="status" aria-live="polite" className="rounded-lg bg-info-soft px-3 py-2 text-sm text-info-text">{importProgress}</p>}
              <div className="flex flex-wrap items-center gap-2 border-t pt-4">
                <div className="mr-auto flex items-center gap-2">
                  <span className="text-xs font-medium text-muted-foreground">Okuma</span>
                  <div className="segmented" role="group" aria-label="Okuma kontrolü">
                    {([["single", "Tek · hızlı"], ["double", "Çift · karşılaştırmalı"]] as const).map(([value, label]) => (
                      <button key={value} type="button" aria-pressed={mode === value} disabled={importing}
                        onClick={() => setMode(value)}>{label}</button>
                    ))}
                  </div>
                </div>
                {captureMethod !== "pdf" && captureMethod !== "gallery" && (
                  <Button variant="outline" size="sm" disabled={!usable || importing || uploads >= MAX_PENDING} onClick={() => openGallery()}>
                    <Images className="size-4" />Galeriden seç
                  </Button>
                )}
                <Button variant="ghost" size="sm" disabled={!usable} onClick={manual}>
                  <PencilLine className="size-4" />Elle satır ekle
                </Button>
              </div>
              <input
                ref={gallery}
                type="file"
                accept="image/*"
                multiple
                className="hidden"
                onChange={async (e) => {
                  const files = Array.from(e.target.files || []);
                  e.target.value = "";
                  const replacementId = replacement.current;
                  replacement.current = null;
                  const selectedFiles = replacementId ? files.slice(0, 1) : files;
                  if (!selectedFiles.length || importLock.current) return;
                  importLock.current = true;
                  setImporting(true);
                  let saved = 0;
                  try {
                    for (const file of selectedFiles) {
                      setImportProgress(`${saved + 1}/${selectedFiles.length} fotoğraf hazırlanıyor…`);
                      await capture(await prepareCaptureImage(file), replacementId || undefined, "gallery");
                      saved++;
                      setImportProgress(`${saved}/${selectedFiles.length} fotoğraf bu cihazda kaydedildi · bilgisayara aktarılıyor.`);
                    }
                    toast.success(`${saved} fotoğraf kaydedildi; aktarım ve okuma arka planda sürüyor.`);
                  } catch (error) {
                    setImportProgress(`${saved}/${selectedFiles.length} fotoğraf kaydedildi. Kalan ${selectedFiles.length - saved} fotoğraf eklenmedi; tekrar seçebilirsiniz.`);
                    toast.error(error instanceof Error ? error.message : "Görüntü eklenemedi.");
                  } finally { importLock.current = false; setImporting(false); }
                }}
              />
            </CardContent>
          </Card>

          <Card className="queue-card lg:sticky lg:top-24">
            <CardHeader>
              <div className="panel-head">
                <div className="panel-title"><span className="panel-icon"><ListChecks className="size-4" /></span><h2>Okuma kuyruğu</h2></div>
                {paused && <span className="status-pill" data-status="review"><Pause className="size-3" />Bekletiliyor</span>}
              </div>
            </CardHeader>
            <CardContent className="space-y-4">
              <div className="reader-state" data-ready={status?.ready || undefined} role="status">
                {status?.ready ? <CheckCircle2 className="size-4" /> : status ? <AlertTriangle className="size-4" /> : <LoaderCircle className="size-4 animate-spin" />}
                <div className="min-w-0 flex-1">
                  <p className="font-semibold">{status ? (status.ready ? "Okuyucu hazır" : "Okuyucu hazır değil") : "Kontrol ediliyor…"}</p>
                  {status?.message && <p className="mt-0.5 text-xs leading-5 opacity-90">{status.message}</p>}
                </div>
                <Button size="icon-sm" variant="ghost" className="-my-1 -mr-1 text-current" aria-label="Okuyucuyu kontrol et" title="Okuyucuyu kontrol et"
                  onClick={() => void readerStatus().then(setStatus)}>
                  <RefreshCw className="size-4" />
                </Button>
              </div>
              <div className="space-y-2">
                <div className="flex items-baseline justify-between text-sm">
                  <span className="text-muted-foreground">İlerleme</span>
                  <span className="font-semibold tabular-nums">{completed} / {session.rows.length}</span>
                </div>
                <div className="progress-track" role="progressbar" aria-label="Okunan kâğıtlar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={finishedPercent}>
                  <div style={{ width: `${finishedPercent}%` }} />
                </div>
              </div>
              <div className="queue-list">
                <div><span><i style={{ background: "var(--info-text)" }} />Bekleyen</span><b>{pending}</b></div>
                <div><span><i style={{ background: "var(--success-text)" }} />Okunan</span><b>{completed}</b></div>
                <div><span><i style={{ background: "var(--danger-text)" }} />Hatalı</span><b>{errorCount}</b></div>
              </div>
              {progress && (
                <p className="flex items-start gap-2 rounded-lg bg-info-soft p-3 text-sm text-info-text" role="status">
                  <LoaderCircle className="mt-0.5 size-4 shrink-0 animate-spin" />{progress}
                </p>
              )}
              <div className="grid grid-cols-2 gap-2">
                <Button variant="outline" className="h-auto min-h-9 whitespace-normal py-2" disabled={!usable}
                  onClick={() => void sync.command({ action: "pause", paused: !paused }).catch(() => undefined)}>
                  {paused ? <Play className="size-4" /> : <Pause className="size-4" />}
                  {paused ? "Sürdür" : "Beklet"}
                </Button>
                <Button variant="outline" className="h-auto min-h-9 whitespace-normal py-2"
                  disabled={!session.rows.some((row) => row.status === "reading")}
                  onClick={() => { const row = session.rows.find(value => value.status === "reading"); if (row) void sync.command({ action: "cancel", id: row.id }).catch(() => undefined); }}>
                  <XCircle className="size-4" />Okumayı iptal et
                </Button>
              </div>
            </CardContent>
          </Card>
        </div>

        <Card id="results" className="results-card gap-0 overflow-hidden pb-0">
          <CardHeader className="gap-3 border-b pb-4">
            <div className="panel-head">
              <PanelTitle index={3} title="Sonuçlar" subtitle={`${session.rows.length} kayıt`} />
              <div className="flex flex-wrap items-center gap-2">
                <div className="segmented" role="group" aria-label="Satır filtresi">
                  {([["all", "Tümü", session.rows.length], ["review", "Kontrol", reviewCount], ["error", "Hatalı", errorCount]] as const).map(([value, label, count]) => (
                    <button key={value} type="button" aria-pressed={filter === value} onClick={() => setFilter(value)}>
                      {label}<small>{count}</small>
                    </button>
                  ))}
                </div>
                <Button onClick={() => {
                  try { exportExamWorkbook(sessionExam(sessionRef.current)); }
                  catch (error) { toast.error(error instanceof Error ? error.message : "Excel oluşturulamadı."); }
                }}>
                  <FileSpreadsheet className="size-4" />Excel’i indir
                </Button>
              </div>
            </div>
            <div className="results-legend" title="Hücreler doğrudan düzenlenebilir. Renkler doğruluk garantisi değildir.">
              <span><i className="is-review" aria-hidden="true" />Kontrol önerilir</span>
              <span><i className="is-ok" aria-hidden="true" />Şüphe yok / kontrol edildi</span>
              <span>Hücreler doğrudan düzenlenebilir.</span>
            </div>
          </CardHeader>
          <CardContent className="p-0">
            {excessiveRows.length > 0 && <div role="alert" className="flex items-start gap-2 border-b border-danger-border bg-danger-soft px-4 py-3 text-sm text-danger-text">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              <span>{excessiveRows.join(", ")}. satırda puan toplamı 100’ü aşıyor. Bu sonuç onaylanamaz; şüpheli puanları kaynak kâğıtla kontrol edin. Puanlar 100’e kırpılmaz veya toplamdan türetilmez.</span>
            </div>}
            <Table className="results-table">
              <TableHeader>
                <TableRow>
                  <TableHead className="w-32 pl-4">Durum</TableHead>
                  <TableHead className="w-56">Öğrenci</TableHead>
                  <TableHead className="score-column">
                    {/* Same grid as the rows, so each label sits above its column even when the scores wrap. */}
                    <div className="score-grid" role="presentation">
                      {session.pcMap.map((pc, i) => (
                        <span key={i} className="score-head" title={`S${i + 1}: ${pc || "PÇ yok"}`}>
                          <b>S{i + 1}</b>
                          <small>{pc ? `PÇ${pcLabel(pc).replaceAll(", ", ",")}` : "—"}</small>
                        </span>
                      ))}
                    </div>
                  </TableHead>
                  <TableHead className="w-28">Toplam</TableHead>
                  <TableHead className="w-28 pr-4 text-right">İşlem</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {!session.rows.length && (
                  <TableRow>
                    <TableCell colSpan={5} className="empty-results text-center text-muted-foreground">
                      <div className="empty-results-icon"><FileSpreadsheet className="size-6" /></div>
                      <p className="font-semibold text-foreground">Henüz kayıt yok</p>
                      <p className="mt-1 text-sm">Okunan kâğıtlar burada listelenir.</p>
                      <Button asChild variant="outline" size="sm" className="mt-4"><a href="#live-scan"><Upload className="size-4" />Kâğıt ekle</a></Button>
                    </TableCell>
                  </TableRow>
                )}
                {session.rows.length > 0 && !visibleRows.length && (
                  <TableRow>
                    <TableCell colSpan={5} className="empty-results text-center text-muted-foreground">
                      <p className="font-semibold text-foreground">Bu filtrede satır yok</p>
                      <Button variant="link" size="sm" onClick={() => setFilter("all")}>Tümünü göster</Button>
                    </TableCell>
                  </TableRow>
                )}
                {visibleRows.map(({ row, index }) => {
                  const review = needsReview(session, row);
                  const pill = row.status === "queued" ? { key: "queued", text: "Sırada" }
                    : row.status === "reading" ? { key: "reading", text: "Okunuyor" }
                    : row.status === "error" ? { key: "error", text: "Hata" }
                    : review ? { key: "review", text: "Kontrol et" } : { key: "done", text: "Okundu" };
                  const field = (key: CellKey, dense = false) => (
                    <EditableCell dense={dense} session={session} row={row} field={key} disabled={!editable}
                      onEdit={(value) => void updateRow(row.id, (current) => editCell(current, key, value)).catch(() => undefined)} />
                  );
                  const computed = sumFilledScores(row.draft.scores);
                  const written = parseScore(row.draft.writtenTotal);
                  const mismatch = computed !== null && written !== null && computed !== written;
                  return (
                    <TableRow key={row.id}>
                      <TableCell className="max-w-32 pl-4 align-top whitespace-normal">
                        <div className="flex items-center gap-2">
                          <span className="row-number">{index + 1}</span>
                          <span className="status-pill" data-status={pill.key}>
                            {pill.key === "reading" && <LoaderCircle className="size-3 animate-spin" />}
                            {pill.text}
                          </span>
                        </div>
                        <div className="row-meta">
                          {row.status === "done" && metadataWarnings(session, row).length > 0 &&
                            row.metadataApproval !== metadataSignature(session, row) && (
                            <p className="text-warning-text">PÇ kontrolü</p>
                          )}
                          {row.status === "done" && row.draft.templateIssue && (
                            <p className="font-medium text-warning-text" title={row.draft.templateIssue}>
                              Şablon bulunamadı · tüm alanları kontrol edin
                            </p>
                          )}
                          {row.error && <p className="text-danger-text">{row.error}</p>}
                          {row.pdfPage && <p title={row.pdfPage.fileName}>PDF · s. {row.pdfPage.page}/{row.pdfPage.pageCount}</p>}
                          <p>
                            {[row.reader ? READER_LABELS[row.reader] : row.hasPhoto ? GLM_LABEL : null,
                              row.draft.elapsedMs ? `${(row.draft.elapsedMs / 1000).toFixed(1)} sn` : null].filter(Boolean).join(" · ")}
                          </p>
                        </div>
                      </TableCell>
                      <TableCell className="align-top p-1.5">
                        <div className="grid gap-1">
                          {field("fullName")}
                          {field("studentNumber")}
                        </div>
                      </TableCell>
                      <TableCell className="score-column align-top p-1.5">
                        <div className="score-grid">
                          {row.draft.scores.map((_, i) => (
                            <div key={i} className="score-chip">
                              <span aria-hidden="true">S{i + 1}{session.pcMap[i] && <small> · PÇ{pcLabel(session.pcMap[i]).replaceAll(", ", ",")}</small>}</span>
                              {field(`s${i + 1}`, true)}
                            </div>
                          ))}
                        </div>
                      </TableCell>
                      <TableCell className="align-top p-1.5">
                        <div className="total-stack">
                          <span>Yazılı</span>
                          {field("writtenTotal", true)}
                          <p data-mismatch={mismatch || undefined}
                            title={mismatch ? "Yazılı toplam ile soru puanlarının toplamı farklı." : undefined}>
                            Hesaplanan <b>{computed ?? "—"}</b>
                          </p>
                        </div>
                      </TableCell>
                      <TableCell className="pr-4 align-top">
                        <div className="flex flex-wrap items-center justify-end gap-1">
                          <Button size="sm" variant={review ? "default" : "outline"}
                            onClick={() => { setPhoto(null); setOriginalPdfPreview(false); setSelected(row.id); }}>
                            <Eye className="size-4" />Kontrol
                          </Button>
                          {row.status === "error" && (
                            <>
                              <Button size="sm" variant="outline"
                                disabled={!usable || importing || uploads >= MAX_PENDING}
                                onClick={() => void updateRow(row.id, (current) => ({ ...current, status: "queued", error: undefined })).catch(() => undefined)}>
                                <RefreshCw className="size-4" />Tekrar
                              </Button>
                              <Button size="sm" variant="outline"
                                aria-label={`${index + 1}. satır görüntüsünü yenile`}
                                disabled={!usable || importing || uploads >= MAX_PENDING}
                                onClick={() => openGallery(row.id)}>
                                Görüntüyü yenile
                              </Button>
                            </>
                          )}
                          <Button size="icon-sm" variant="ghost" className="text-muted-foreground hover:text-danger-text"
                            disabled={!editable || row.status === "reading"}
                            aria-label={`${index + 1}. satırı sil`} title="Satırı sil"
                            onClick={() => void remove(row)}>
                            <Trash2 className="size-4" />
                          </Button>
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          </CardContent>
          {issues.length > 0 && (
            <p className="flex items-start gap-2 border-t border-warning-border bg-warning-soft px-4 py-3 text-sm text-warning-text" role="status">
              <AlertTriangle className="mt-0.5 size-4 shrink-0" />
              <span>{issues.length} satır/ayar için kontrol önerilir. {issues[0]}</span>
            </p>
          )}
        </Card>
        <details className="workspace-footnote">
          <summary>Oturum ve veri saklama</summary>
          <p>
          Ortak tablo, PDF sayfa görüntüleri ve aktarılan fotoğraflar bilgisayarda saklanır.
          Telefon ve bilgisayar değişiklikleri yaklaşık bir saniyede görür.
          Excel’i almadan “Yeni sınav”ı kullanmayın; bu işlem tüm cihazlardaki
          ortak tabloyu temizler. Kamera için telefonda HTTPS gerekir.
          </p>
        </details>
      </div>

      <AlertDialog open={resetOpen} onOpenChange={setResetOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Yeni sınav başlatılsın mı?</AlertDialogTitle>
            <AlertDialogDescription>
              Telefon ve bilgisayardaki ortak tablo ile bilgisayarda saklanan kaynak görüntüler kaldırılır. Bu işlem geri alınamaz; önce Excel’i indirdiğinizden emin olun.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Vazgeç</AlertDialogCancel>
            {session.rows.length > 0 && (
              <Button variant="outline" onClick={() => {
                try { exportExamWorkbook(sessionExam(sessionRef.current)); }
                catch (error) { toast.error(error instanceof Error ? error.message : "Excel oluşturulamadı."); }
              }}>
                <FileSpreadsheet className="size-4" />Excel’i indir
              </Button>
            )}
            <AlertDialogAction variant="destructive" disabled={resetDisabled} onClick={resetExam}>
              <Trash2 className="size-4" />Tabloyu temizle
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <Dialog
        open={Boolean(selectedRow)}
        onOpenChange={(open) => {
          if (!open) setSelected(null);
        }}
      >
        <DialogContent className="flex max-h-[94dvh] max-w-[calc(100%-1rem)] flex-col gap-0 overflow-hidden rounded-2xl p-0 sm:max-w-6xl [&>*]:min-w-0">
          <DialogHeader className="shrink-0 border-b px-5 py-4 pr-12 text-left">
            <DialogTitle>{selectedRow ? `${session.rows.indexOf(selectedRow) + 1}. satır` : "Satır"} · {sourcePage ? "PDF sayfasıyla karşılaştır" : "Kaynak görüntüyle karşılaştır"}</DialogTitle>
            <DialogDescription>
              Okunan değerleri kaynak kâğıtla karşılaştırın, gerekirse düzeltin ve onaylayın.
            </DialogDescription>
          </DialogHeader>
          {selectedRow && (
            <>
              <div className="flex min-h-0 flex-col overflow-hidden lg:grid lg:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)]">
                <section aria-label={sourcePage ? "Kaynak PDF sayfası" : "Kaynak fotoğraf"} className="shrink-0 border-b bg-muted p-3 lg:overflow-y-auto lg:border-b-0 lg:border-r lg:p-4">
                  <div className="mb-2 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <h3 className="text-sm font-semibold">{sourcePage ? `PDF sayfası ${sourcePage.page}/${sourcePage.pageCount}` : "Kaynak fotoğraf"}</h3>
                      {sourcePage && <p className="truncate text-xs text-muted-foreground" title={sourcePage.fileName}>{sourcePage.fileName}</p>}
                    </div>
                    <div className="flex shrink-0 flex-wrap justify-end gap-1">
                      {sourcePage && <Button variant={clearPreview ? "secondary" : "outline"} size="sm" className="h-8" aria-pressed={clearPreview}
                        onClick={() => setOriginalPdfPreview(!originalPdfPreview)}>
                        Belirgin görünüm
                      </Button>}
                      {photoUrl && <Button variant="outline" size="sm" className="h-8 bg-card" aria-pressed={photoZoom}
                        onClick={() => setZoomedPhoto(photoZoom ? null : selected)}>
                        {photoZoom ? <ZoomOut className="size-4" /> : <ZoomIn className="size-4" />}
                        {photoZoom ? "Sığdır" : "Büyüt"}
                      </Button>}
                    </div>
                  </div>
                  {photoUrl ? (
                    <div className="max-h-[30dvh] overflow-auto rounded-xl border bg-card lg:max-h-[65dvh]" tabIndex={0} aria-label="Kaynak görüntü; büyütüldüğünde kaydırabilirsiniz">
                      <img src={photoUrl} alt={sourcePage ? `Sınav kâğıdı, PDF sayfası ${sourcePage.page}` : "Bu satırın kaynak sınav kâğıdı"}
                        className={photoZoom ? "block w-[180%] max-w-none" : "mx-auto block max-h-[30dvh] w-full object-contain lg:max-h-none"} />
                    </div>
                  ) : (
                    <p className="py-6 text-sm text-muted-foreground">
                      {selectedRow.hasPhoto ? "Kaynak görüntü yükleniyor / bulunamadı." : "Elle girilen satır; kaynak fotoğraf yok."}
                    </p>
                  )}
                </section>
                <section aria-label="Okunan veriler" className="min-h-0 space-y-4 overflow-y-auto p-4 lg:p-5">
                  {selectedRow.draft.templateIssue && (
                    <div role="alert" className="rounded-xl border border-warning-border bg-warning-soft p-3 text-xs leading-5 text-warning-text">
                      <p className="text-sm font-semibold">Şablon bulunamadı</p>
                      <p className="mt-1">{selectedRow.draft.templateIssue}</p>
                      {templateHints.map(hint => <p key={hint} className="mt-1">{hint}</p>)}
                    </div>
                  )}
                  <div>
                    <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Öğrenci</h4>
                    <div className="grid grid-cols-1 gap-3 min-[400px]:grid-cols-2">
                      {reviewField("fullName")}
                      {reviewField("studentNumber")}
                    </div>
                  </div>
                  <div className="border-t pt-4">
                    <h4 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">Puanlar · kâğıttaki sırayla</h4>
                    <div className="grid gap-2" style={{ gridTemplateColumns: `repeat(${Math.min(session.pcMap.length, 5)}, minmax(0, 1fr))` }}>
                      {cellKeys(session.pcMap.length).filter(key => /^s\d+$/.test(key)).map(reviewField)}
                    </div>
                  </div>
                  <div className="grid grid-cols-2 gap-3 rounded-xl border bg-muted p-3">
                    {reviewField("writtenTotal")}
                    <div className="space-y-1.5">
                      <p className="text-xs font-medium text-muted-foreground">Hesaplanan toplam</p>
                      <p className="flex h-10 items-center px-3 text-lg font-semibold tabular-nums">{sumFilledScores(selectedRow.draft.scores) ?? "—"}</p>
                    </div>
                  </div>
                  {approvalProblem && <p role="alert" className="rounded-xl bg-warning-soft p-3 text-xs leading-5 text-warning-text">{approvalProblem}</p>}
                  {totalMismatch && <p className="rounded-xl bg-warning-soft p-3 text-xs leading-5 text-warning-text">Yazılı toplam ({selectedRow.draft.writtenTotal}) ve puan toplamı ({scoreSum}) farklı. Puanları ve toplamı fotoğrafla karşılaştırın.</p>}
                  {!!metadataReview.length && (
                    <div className="rounded-xl bg-warning-soft p-3 text-xs leading-5 text-warning-text">
                      <p className="font-medium">PÇ eşleşmelerini fotoğrafla karşılaştırın.</p>
                      <ul className="mt-1 space-y-1">{metadataReview.map(warning => <li key={warning}>{warning}</li>)}</ul>
                      {selectedRow && editable && selectedRow.draft.pcMap?.length === session.pcMap.length
                        && selectedRow.draft.pcMap.every(validPcSet)
                        && JSON.stringify(selectedRow.draft.pcMap) !== JSON.stringify(session.pcMap) && (
                        <Button type="button" size="sm" variant="outline" className="mt-2"
                          onClick={() => updateMeta({ pcMap: [...selectedRow.draft.pcMap!] })}>
                          Kâğıttaki eşleşmeyi kullan
                        </Button>
                      )}
                    </div>
                  )}
                  {rosterMatch && <div className="rounded-xl border p-3 text-sm">
                    <p className="font-medium">{rosterMatch.status === "matched" ? "Excel öğrenci listesiyle eşleşti" : rosterMatch.status === "ambiguous" ? "Excel eşleşmesi için kontrol gerekiyor" : "Excel listesinde uygun eşleşme bulunamadı"}</p>
                    <p className="mt-1 text-xs text-muted-foreground">Kâğıttan okunan: {rosterMatch.original.studentNumber || "Numara okunamadı"} · {rosterMatch.original.fullName || "İsim okunamadı"}</p>
                    {rosterMatch.reason === "number-name-conflict" && <p className="mt-1 text-xs text-warning-text">Okunan numara Excel listesinde farklı bir isme ait. Kâğıttaki isim korundu; listeyi ve numarayı karşılaştırın.</p>}
                    {rosterMatch.reason === "number-not-listed" && <p className="mt-1 text-xs text-warning-text">Okunan numaranın Excel listesinde birebir karşılığı yok. Başka bir öğrenciye atanmadı; kâğıttaki isim ve numarayı kontrol edin.</p>}
                    {rosterMatch.status === "matched" && <p className="mt-1 text-xs">Listeden alınan: {rosterMatch.student?.studentNumber} · {rosterMatch.student?.fullName}</p>}
                    {rosterMatch.status === "ambiguous" && <p className="mt-1 text-xs">Yakın adaylar: {rosterMatch.candidates.map(student => `${student.studentNumber} · ${student.fullName}`).join(" / ")}. Özgün okuma korundu.</p>}
                  </div>}
                  {!!readingDetails.length && (
                    <details className="text-xs leading-5 text-muted-foreground">
                      <summary className="cursor-pointer">Okuma ayrıntıları</summary>
                      <ul className="mt-2 space-y-2">{readingDetails.map(detail => <li key={detail}>{detail}</li>)}</ul>
                    </details>
                  )}
                </section>
              </div>
              <div className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t bg-card px-4 py-3">
              {selectedRow.status === "done" && selectedRow.hasPhoto && (
                <Button variant="ghost" className="mr-auto" disabled={!usable || writing > 0}
                  title="Elle düzenlediğiniz dolu hücreler korunur; boş hücreler yeniden okunur."
                  onClick={() =>
                    void sync.command({ action: "reread", id: selectedRow.id, signature: rowSignature(selectedRow, sessionRef.current) })
                      .then(() => { setSelected(null); toast.success("Kaynak görüntü yeniden okuma sırasına alındı."); }).catch(() => undefined)}>
                  <ScanLine className="size-4" />Yeniden oku
                </Button>
              )}
              {selectedRow.status === "error" && (
                <Button variant="outline" disabled={!usable}
                  onClick={() => void updateRow(selectedRow.id, (row) => ({ ...row, status: "done" })).catch(() => undefined)}>
                  Okuma yerine elle tamamla
                </Button>
              )}
              <Button
                className="h-auto w-full whitespace-normal py-2 sm:w-auto"
                disabled={!editable || writing > 0 || Boolean(approvalProblem)}
                onClick={() => approve(selectedRow)}
              >
                <CheckCircle2 className="size-4" />
                Karşılaştırdım, onayla
              </Button>
              </div>
            </>
          )}
        </DialogContent>
      </Dialog>
    </main>
  );
}
function PanelTitle({ index, title, subtitle }: { index: number; title: string; subtitle?: string }) {
  return (
    <div className="panel-title">
      <span className="panel-index">{index}</span>
      <div className="min-w-0"><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>
    </div>
  );
}
function StatTile({ icon, value, label, tone }: { icon: React.ReactNode; value: number; label: string; tone?: "success" | "info" | "danger" }) {
  return (
    <div className="stat-tile" data-tone={tone}>
      <i aria-hidden="true">{icon}</i>
      <div><strong>{value}</strong><span>{label}</span></div>
    </div>
  );
}
function EditableCell({
  session,
  row,
  field,
  disabled,
  onEdit,
  compact = false,
  dense = false,
}: {
  session: ScanSession;
  row: ScanRow;
  field: CellKey;
  disabled: boolean;
  onEdit: (value: string) => void;
  compact?: boolean;
  /** Results-table score field: narrow and centered; color shows the state. */
  dense?: boolean;
}) {
  const state = cellState(session, row, field);
  const compactNumber = (compact || dense) && field !== "fullName" && field !== "studentNumber";
  return (
    <div className="relative">
      <Input
        data-review-color={state.color}
        id={compact ? `review-${row.id}-${field}` : undefined}
        aria-label={`${row.id} ${field}`}
        title={state.reason}
        disabled={disabled}
        value={cellValue(row, field)}
        inputMode={
          field === "fullName"
            ? "text"
            : field === "studentNumber"
              ? "numeric"
              : "decimal"
        }
        onChange={(e) => onEdit(e.target.value)}
        className={`review-cell ${dense ? "h-8 min-w-0 px-0.5 text-center text-sm font-semibold tabular-nums" : compact ? "min-w-0" : field === "fullName" ? "min-w-48" : field === "studentNumber" ? "min-w-36" : "min-w-20"} ${field === "studentNumber" ? "font-mono" : ""} ${dense ? "" : compactNumber ? "px-1 text-center text-base font-semibold tabular-nums" : "pr-6"} ${state.color === "yellow" ? "border-warning-border bg-warning-soft" : state.color === "green" ? "border-success-border bg-success-soft" : "bg-muted"}`}
      />
      {state.color === "yellow" && !compactNumber ? (
        <AlertTriangle
          aria-label={state.reason}
          className="pointer-events-none absolute right-2 top-3 size-3 text-warning-text"
        />
      ) : state.color === "green" && !compactNumber ? (
        <CheckCircle2
          aria-label={state.reason}
          className="pointer-events-none absolute right-2 top-3 size-3 text-success-text"
        />
      ) : null}
    </div>
  );
}
