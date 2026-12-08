import sharp from "sharp";

/** Keep highlights below pure white and give faint marks more separation. */
export async function adjustPdfTone(bytes: Uint8Array) {
  return sharp(bytes, { limitInputPixels: 24_000_000 }).toColourspace("srgb").removeAlpha()
    .gamma(1.65, 1).linear(0.96, 0).jpeg({ quality: 96, chromaSubsampling: "4:4:4" }).toBuffer();
}
