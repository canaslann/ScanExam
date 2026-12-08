import { startOllama, pull, downloadPaddle } from "./runtime.mjs";

const models = process.argv.slice(2);
const selected = (models.length ? models : ["glm-ocr:q8_0"]).filter((model) => model !== "paddle");
if (selected.some(model => !model.startsWith("glm-ocr:"))) throw new Error("Use a GLM-OCR model or paddle.");
if (selected.length) {
  const service = await startOllama();
  try { for (const model of selected) await pull(model); }
  finally { await service.stop(); }
}
if (!models.length || models.includes("paddle")) await downloadPaddle();
