"use client";
import { CheckCircle2, Hand, LoaderCircle, MoveRight, ScanSearch } from "lucide-react";

/**
 * Visual guide drawn over the camera preview. It is presentation only: the
 * preview box is 5:3 with object-cover, which is exactly the centered crop
 * `upperFormFrame` (lib/camera-frame.ts) saves, so everything inside the
 * preview is captured. The target window only asks for a small margin.
 */
export type GuidePhase =
  | "preparing"
  | "searching"
  | "found"
  | "steady"
  | "manual"
  | "saving"
  | "captured"
  | "remove"
  | "waiting";

type Tone = "neutral" | "hold" | "done" | "next";

const PHASES: Record<GuidePhase, { label: string; tone: Tone }> = {
  preparing: { label: "Kamera hazırlanıyor…", tone: "neutral" },
  searching: { label: "Üst formu çerçeveye alın", tone: "neutral" },
  found: { label: "Tablo bulundu · netleşiyor", tone: "hold" },
  steady: { label: "Sabit tutun…", tone: "hold" },
  manual: { label: "Hizalayıp “Fotoğraf çek”e basın", tone: "neutral" },
  saving: { label: "Kaydediliyor…", tone: "done" },
  captured: { label: "Çekildi", tone: "done" },
  remove: { label: "Kâğıdı çıkarın · sıradakini koyun", tone: "next" },
  waiting: { label: "Kuyruk boşalınca devam eder", tone: "neutral" },
};

/** Phases where the paper is not yet framed, so the zone hints still help. */
const AIMING: ReadonlySet<GuidePhase> = new Set(["preparing", "searching", "manual", "waiting"]);

function PhaseIcon({ phase }: { phase: GuidePhase }) {
  const tone = PHASES[phase].tone;
  if (phase === "preparing" || phase === "saving") return <LoaderCircle className="size-3.5 animate-spin" />;
  if (tone === "done") return <CheckCircle2 className="size-3.5" />;
  if (tone === "hold") return <Hand className="size-3.5" />;
  if (tone === "next") return <MoveRight className="size-3.5" />;
  return <ScanSearch className="size-3.5" />;
}

export function CameraFrameGuide({ active, phase }: { active: boolean; phase: GuidePhase }) {
  if (!active) {
    return (
      <div className="scan-guide-idle pointer-events-none absolute inset-0">
        <FormSchematic labelled />
      </div>
    );
  }
  const { label, tone } = PHASES[phase];
  return (
    <div className="scan-guide pointer-events-none absolute inset-0" data-tone={tone}>
      <div className="scan-guide-window">
        <i className="scan-corner scan-corner-tl" />
        <i className="scan-corner scan-corner-tr" />
        <i className="scan-corner scan-corner-bl" />
        <i className="scan-corner scan-corner-br" />
        {AIMING.has(phase) && (
          <>
            <div className="scan-zone scan-zone-identity"><span>Adı Soyadı · Numarası</span></div>
            <div className="scan-zone scan-zone-scores"><span>Puan / Not tablosu</span></div>
          </>
        )}
        <div className="scan-guide-status" role="presentation">
          <PhaseIcon phase={phase} />
          <span>{label}</span>
        </div>
      </div>
    </div>
  );
}

/** Short always-visible reminder under the preview; the thumbnail is for live video. */
export function CameraGuideLegend({ showMap }: { showMap: boolean }) {
  return (
    <div className="scan-guide-legend">
      {showMap && <div className="scan-guide-legend-map" aria-hidden="true"><FormSchematic /></div>}
      <p>
        <b>Kâğıdın üst formunu çerçeveye alın.</b>{" "}
        <span className="scan-key scan-key-identity" /> Adı Soyadı ve Numarası üstte,{" "}
        <span className="scan-key scan-key-scores" /> Puan / Not tablosu altta tamamen görünsün.
        Sınav soruları gerekmez.
      </p>
    </div>
  );
}

/**
 * Simplified drawing of the upper exam form, proportioned like a real 5:3
 * capture: header, course/student rows, rules, then the score table.
 */
function FormSchematic({ labelled = false }: { labelled?: boolean }) {
  const rules = [148, 160, 172, 184];
  const columns = [115, 158, 201, 244, 287, 330];
  return (
    <svg className="scan-schematic" viewBox="0 0 500 300" role="img"
      aria-label="Üst form: üstte Adı Soyadı ve Numarası satırları, altta Puan ve Not tablosu">
      {labelled && <path className="schem-frame" d="M10 34V10h24M466 10h24v24M490 266v24h-24M34 290H10v-24" />}
      <rect className="schem-paper" x="22" y="36" width="456" height="214" rx="3" />
      {/* Header: logo block and exam title */}
      <rect className="schem-cell" x="22" y="36" width="226" height="46" />
      <circle className="schem-ink" cx="52" cy="59" r="13" />
      <rect className="schem-ink" x="74" y="51" width="70" height="6" rx="2" />
      <rect className="schem-ink" x="74" y="62" width="110" height="8" rx="2" />
      <rect className="schem-cell" x="248" y="36" width="230" height="46" />
      <rect className="schem-ink" x="290" y="48" width="160" height="6" rx="2" />
      {/* Course rows on the left */}
      {[82, 99, 116].map((y) => <rect key={y} className="schem-cell" x="22" y={y} width="226" height="17" />)}
      {/* Student rows on the right */}
      <rect className="schem-cell" x="248" y="82" width="230" height="17" />
      <rect className="schem-zone-identity" x="248" y="99" width="180" height="34" />
      <line className="schem-cell-line" x1="248" y1="116" x2="428" y2="116" />
      <line className="schem-cell-line" x1="298" y1="99" x2="298" y2="133" />
      <rect className="schem-cell" x="428" y="99" width="50" height="34" />
      {labelled ? <>
        <text className="schem-label" x="254" y="111.5">Adı Soyadı</text>
        <text className="schem-label" x="254" y="128.5">Numarası</text>
        <path className="schem-hand" d="M306 111c6-6 9 2 14-3s8 4 13-1 9 3 15-2 8 3 14 0" />
        <path className="schem-hand" d="M306 128c5-5 8 1 12-2s7 3 12-1 8 2 13-1 8 2 13-1" />
      </> : null}
      {/* Rules (not needed for reading) */}
      <rect className="schem-cell" x="22" y="133" width="456" height="60" />
      {rules.map((y) => <rect key={y} className="schem-faint" x="34" y={y} width={y % 24 ? 190 : 170} height="4" rx="2" />)}
      {rules.map((y) => <rect key={-y} className="schem-faint" x="262" y={y} width={y % 24 ? 180 : 150} height="4" rx="2" />)}
      {/* Score table */}
      <rect className="schem-zone-scores" x="22" y="200" width="308" height="48" />
      {[216, 232].map((y) => <line key={y} className="schem-cell-line" x1="22" y1={y} x2="330" y2={y} />)}
      {columns.map((x) => <line key={x} className="schem-cell-line" x1={x} y1="200" x2={x} y2={x === 115 ? 248 : 232} />)}
      {labelled && <>
        <text className="schem-label" x="28" y="212.5">Soru</text>
        <text className="schem-label" x="28" y="228.5">Puan</text>
        <text className="schem-label" x="28" y="244.5">Not</text>
        {columns.slice(0, -1).map((x, i) => (
          <text key={x} className="schem-label schem-label-center" x={x + 21.5} y="212.5">S{i + 1}</text>
        ))}
        {[136, 179, 222, 265, 308].map((x) => (
          <path key={x} className="schem-hand" d={`M${x - 6} 229c3-6 6-6 7 0s4 5 6-1`} />
        ))}
        <path className="schem-hand" d="M150 245c3-6 6-6 8 0s4 5 7-1" />
        {/* Callouts */}
        <g className="schem-callout schem-callout-identity">
          <rect x="288" y="145" width="190" height="24" rx="12" />
          <text x="383" y="161.5">① Adı Soyadı · Numarası</text>
        </g>
        <g className="schem-callout schem-callout-scores">
          <rect x="336" y="213" width="156" height="24" rx="12" />
          <text x="414" y="229.5">② Puan / Not tablosu</text>
        </g>
      </>}
    </svg>
  );
}
