"use client";
import { useEffect, useRef, useState } from "react";
import { Camera, CheckCircle2, RotateCcw } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  CAPTURE_INTERVAL_MS,
  CaptureFrameBuffer,
  CaptureGate,
} from "@/lib/capture-gate";
import type { CropBox } from "@/lib/paper-regions";
import PaperDetectorWorker from "@/lib/paper-detector.worker?worker";
import { upperFormFrame } from "@/lib/camera-frame";
import { CameraFrameGuide, CameraGuideLegend, type GuidePhase } from "@/components/camera-guide";

export function LiveCamera({
  questionCount,
  captureMode = "stable",
  enabled,
  onCapture,
}: {
  questionCount: number;
  captureMode?: "stable" | "rapid" | "manual";
  enabled: boolean;
  onCapture: (blob: Blob) => Promise<void>;
}) {
  const videoRef = useRef<HTMLVideoElement>(null),
    gate = useRef(new CaptureGate());
  const manualShot = useRef<(() => Promise<void>) | null>(null);
  const [saving, setSaving] = useState(false);
  const captureRef = useRef(onCapture),
    enabledRef = useRef(enabled);
  const [active, setActive] = useState(false),
    [device, setDevice] = useState("");
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]),
    [message, setMessage] = useState("Kamera kapalı"),
    [flash, setFlash] = useState(false),
    [phase, setPhase] = useState<GuidePhase>("preparing");
  useEffect(() => {
    if (!active || captureMode !== "manual") return;
    // Bilgisayarda Boşluk veya Enter ile de çekilir (bir alan seçili değilken).
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== " " && event.key !== "Enter") return;
      if (event.repeat || event.ctrlKey || event.metaKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      if (target?.closest("input, textarea, select, button, a, summary, [contenteditable='true']")) return;
      event.preventDefault();
      void manualShot.current?.();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [active, captureMode]);
  useEffect(() => {
    captureRef.current = onCapture;
    enabledRef.current = enabled;
  }, [onCapture, enabled]);
  useEffect(() => {
    if (!active) return;
    const videoElement = videoRef.current;
    let disposed = false,
      stream: MediaStream | undefined,
      timer: ReturnType<typeof setTimeout> | undefined,
      flashTimer: ReturnType<typeof setTimeout> | undefined;
    let worker: Worker | undefined;
    const frames = new CaptureFrameBuffer<HTMLCanvasElement>();
    gate.current = captureMode === "rapid" ? new CaptureGate(1, 0) : new CaptureGate();
    const list = () =>
      navigator.mediaDevices
        .enumerateDevices()
        .then((all) => {
          if (!disposed)
            setDevices(all.filter((item) => item.kind === "videoinput"));
        })
        .catch(() => undefined);
    const hidden = () => {
      if (document.hidden) {
        setActive(false);
        setMessage(
          "Sekme gizlendi; taramayı sürdürmek için kamerayı yeniden açın.",
        );
      }
    };
    document.addEventListener("visibilitychange", hidden);
    const start = async () => {
      if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia)
        throw new Error(
          "Canlı kamera için HTTPS gerekir. Bilgisayarda localhost, telefonda güvenilir HTTPS adresi kullanın.",
        );
      stream = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: {
          ...(device
            ? { deviceId: { exact: device } }
            : { facingMode: { ideal: "environment" } }),
          // Portrait streams often expose the shorter side as videoWidth.
          // Ask for more optical detail before the existing 1600px snapshot
          // limit; "ideal" still allows cameras to negotiate a lower size.
          width: { ideal: 2560 },
          height: { ideal: 1440 },
        },
      });
      if (disposed) {
        stream.getTracks().forEach((track) => track.stop());
        return;
      }
      const video = videoRef.current;
      if (!video) return;
      video.srcObject = stream;
      await video.play();
      if (disposed) return;
      void list();
      navigator.mediaDevices.addEventListener("devicechange", list);
      stream.getVideoTracks()[0]?.addEventListener("ended", () => {
        if (!disposed) {
          setActive(false);
          setMessage(
            "Kamera bağlantısı kesildi. Aygıtı kontrol edip yeniden açın.",
          );
        }
      });
      const persist = async (frame: HTMLCanvasElement) => {
        setSaving(true);
        setPhase("saving");
        try {
          const blob = await new Promise<Blob>((resolve, reject) => frame.toBlob(
            value => value ? resolve(value) : reject(new Error("Görüntü hazırlanamadı.")), "image/jpeg", 0.94));
          if (disposed) return;
          await captureRef.current(blob);
          if (!disposed) {
            setFlash(true);
            setPhase("captured");
            setMessage("Bu cihazda kaydedildi · bilgisayara aktarım arka planda · sonraki kâğıda geçin.");
            clearTimeout(flashTimer);
            flashTimer = setTimeout(() => {
              setFlash(false);
              setPhase((current) => current === "captured" ? (captureMode === "manual" ? "manual" : "remove") : current);
            }, 900);
          }
        } finally { if (!disposed) setSaving(false); }
      };
      let taking = false;
      const snapshot = () => {
        const box = upperFormFrame(video.videoWidth, video.videoHeight);
        const frame = document.createElement("canvas");
        frame.width = box.width;
        frame.height = box.height;
        frame.getContext("2d")!.drawImage(video, box.sourceX, box.sourceY,
          box.sourceWidth, box.sourceHeight, 0, 0, box.width, box.height);
        return frame;
      };
      manualShot.current = async () => {
        if (taking || disposed || !enabledRef.current || !video.videoWidth) return;
        taking = true;
        try {
          await persist(snapshot());
        } catch (error) {
          if (!disposed) {
            setPhase("manual");
            setMessage(error instanceof Error ? error.message : "Fotoğraf kaydedilemedi.");
          }
        } finally { taking = false; }
      };
      if (captureMode === "manual") {
        setPhase("manual");
        setMessage("Üst formdaki Adı Soyadı, Numarası ve Puan / Not tablosunu çerçeveye alın, Fotoğraf çek düğmesine basın.");
        return;
      }
      // Let Vite resolve the browser asset; RSC rewrites this component's import.meta.url to file://.
      worker = new PaperDetectorWorker();
      worker.onerror = () => {
        if (!disposed) {
          setActive(false);
          setMessage(
            "Otomatik algılama başlatılamadı. Sayfayı yenileyin veya fotoğraf seçin.",
          );
        }
      };
      const sample = () => {
        if (disposed) return;
        if (!enabledRef.current || !video.videoWidth) {
          gate.current.reset();
          frames.reset();
          setPhase(enabledRef.current ? "preparing" : "waiting");
          setMessage(
            enabledRef.current
              ? "Kamera hazırlanıyor…"
              : "Kuyruk dolu veya yerel kayıt hazır değil; tarama bekliyor.",
          );
          timer = setTimeout(sample, 600);
          return;
        }
        // Keep a fixed color snapshot until analysis finishes; never capture a later camera frame.
        const frame = snapshot();
        const analysis = document.createElement("canvas");
        analysis.width = 800;
        analysis.height = Math.round((frame.height * 800) / frame.width);
        const ctx = analysis.getContext("2d", { willReadFrequently: true })!;
        ctx.drawImage(frame, 0, 0, analysis.width, analysis.height);
        const pixels = ctx.getImageData(
          0,
          0,
          analysis.width,
          analysis.height,
        ).data;
        worker!.onmessage = async (
          event: MessageEvent<{
            box: CropBox | null;
            acceptable: boolean;
            quality: number;
          }>,
        ) => {
          if (disposed) return;
          const state = gate.current.sample(
            event.data.box,
            performance.now(),
            event.data.acceptable,
          );
          const captureFrame =
            state === "steady" || state === "captured"
              ? frames.consider(gate.current.generation, frame, event.data.quality)
              : frame;
          if (state !== "steady" && state !== "captured") frames.reset();
          if (state !== "captured")
            setPhase(state === "remove" ? "remove" : state === "steady" ? "steady" : event.data.box ? "found" : "searching");
          setMessage(
            state === "remove"
              ? "Sıradaki kâğıt için kâğıdı çerçeveden çıkarın."
              : state === "steady"
                ? "Tablo algılandı · sabit tutun…"
                : event.data.box
                  ? "Daha net ışık/odak için kamerayı sabit tutun."
                  : "Üst formu ve tüm Puan / Not tablosunu çerçeveye hizalayın.",
          );
          if (state === "captured" && enabledRef.current) {
            try {
              await persist(captureFrame);
            } catch (error) {
              if (!disposed) {
                gate.current.reset();
                setActive(false);
                setMessage(
                  error instanceof Error
                    ? error.message
                    : "Kuyruğa kayıt başarısız.",
                );
              }
            }
          }
          if (!disposed) timer = setTimeout(sample, captureMode === "rapid" ? 90 : CAPTURE_INTERVAL_MS);
        };
        worker!.postMessage(
          {
            pixels: pixels.buffer,
            width: analysis.width,
            height: analysis.height,
            questionCount,
            rapid: captureMode === "rapid",
          },
          [pixels.buffer],
        );
      };
      sample();
    };
    void start().catch((error: unknown) => {
      if (!disposed) {
        setActive(false);
        setMessage(
          error instanceof Error
            ? `${error.name === "NotAllowedError" ? "Kamera izni verilmedi. " : error.name === "NotReadableError" ? "Kamera başka uygulamada açık olabilir. " : ""}${error.message}`
            : "Kamera açılamadı.",
        );
      }
    });
    return () => {
      disposed = true;
      clearTimeout(timer);
      clearTimeout(flashTimer);
      manualShot.current = null;
      worker?.terminate();
      stream?.getTracks().forEach((track) => track.stop());
      navigator.mediaDevices?.removeEventListener("devicechange", list);
      document.removeEventListener("visibilitychange", hidden);
      if (videoElement) videoElement.srcObject = null;
    };
  }, [active, device, questionCount, captureMode]);
  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          className="camera-toggle"
          disabled={!enabled && !active}
          onClick={() => { setPhase("preparing"); setActive(!active); }}
        >
          <Camera className="size-4" />
          {active ? "Kamerayı kapat" : "Kamerayı aç"}
        </Button>
        {devices.length > 0 && (
          <select
            aria-label="Kamera seçimi"
            value={device}
            onChange={(e) => setDevice(e.target.value)}
            className="min-w-0 max-w-full rounded-lg border border-input bg-muted px-2 py-2 text-sm text-foreground"
          >
            <option value="">Otomatik kamera</option>
            {devices.map((item, i) => (
              <option key={item.deviceId} value={item.deviceId}>
                {item.label || `Kamera ${i + 1}`}
              </option>
            ))}
          </select>
        )}
        {active && captureMode !== "manual" && (
          <Button
            variant="ghost"
            onClick={() => { gate.current.reset(); setPhase("searching"); }}
          >
            <RotateCcw className="size-4" />
            Sonraki kâğıda hazırla
          </Button>
        )}
      </div>
      <div className={`camera-preview relative aspect-[5/3] overflow-hidden rounded-xl ${active ? "is-active" : ""}`}>
        <video
          ref={videoRef}
          autoPlay
          muted
          playsInline
          className={`size-full object-cover ${active ? "" : "invisible"}`}
        />
        <CameraFrameGuide active={active} phase={phase} />
        {flash && active && (
          <div className="capture-flash absolute inset-0 grid place-items-center">
            <div className="capture-confirmation rounded-2xl p-5 text-center">
              <CheckCircle2 className="mx-auto size-12" />
              <p className="mt-2 font-semibold">Görüntü kaydedildi</p>
            </div>
          </div>
        )}
      </div>
      {active && captureMode === "manual" && (
        <button
          type="button"
          className="camera-shutter"
          disabled={!enabled || saving}
          onClick={() => void manualShot.current?.()}
        >
          <span className="camera-shutter-ring" aria-hidden="true"><Camera className="size-5" /></span>
          <span>{saving ? "Kaydediliyor…" : "Fotoğraf çek"}</span>
        </button>
      )}
      <CameraGuideLegend showMap={active} />
      <p
        className="camera-message min-h-10 text-sm"
        role="status"
        aria-live="polite"
      >
        {message}
      </p>
      <details className="camera-hint text-xs leading-5">
        <summary>Tarama ipuçları</summary>
        <p>
        {captureMode === "manual" && <span>Seri çekimde yalnız üst formu yakınlaştırın; isim, numara ve Puan / Not satırlarının tümü görünsün. Fotoğraf çek düğmesine ya da bilgisayarda Boşluk tuşuna bastığınızda çerçevedeki alan kaydedilir; otomatik yakalama beklenmez. </span>}
        Yeşil tik görüntünün bu cihaza kaydedildiğini belirtir, okuma sonucu
        değildir. Aktarım bilgisayara arka planda yapılır. Kâğıdı tamamen
        çıkarıp yenisini tutun; üst üste değiştiriyorsanız “Sonraki kâğıda
        hazırla”yı kullanın. Soru sayısı / şablon eşleşmezse otomatik
        yakalanmaz.
        </p>
      </details>
    </div>
  );
}
