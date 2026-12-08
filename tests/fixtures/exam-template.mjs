export function fixture({
  scores = true,
  lastRow = true,
  questionCount = 5,
  scoreRight = 416,
  scoreRows = [226, 250, 274, 298],
} = {}) {
  const width = 640,
    height = 384,
    data = new Uint8Array(width * height).fill(225);
  const h = (y, right) => {
    for (let x = 20; x <= right; x++)
      for (let dy = 0; dy < 2; dy++) data[(y + dy) * width + x] = 40;
  };
  const v = (x, top, bottom) => {
    for (let y = top; y <= bottom; y++)
      for (let dx = 0; dx < 2; dx++) data[y * width + x + dx] = 40;
  };
  [15, 70, 100, 125, 145, 160, 220].forEach((y, i) =>
    h(y, i === 3 ? 533 : 620),
  );
  [20, 113, 305, 371, 533, 620].forEach((x) => v(x, 100, 145));
  if (scores) {
    [...scoreRows.slice(0, 3), ...(lastRow ? [scoreRows[3]] : [])].forEach((y) => h(y, scoreRight));
    [
      20,
      ...Array.from({ length: questionCount + 1 }, (_, i) =>
        Math.round(96 + ((scoreRight - 96) * i) / questionCount),
      ),
    ].forEach((x) => v(x, scoreRows[0], scoreRows[2]));
    v(20, scoreRows[2], scoreRows[3]);
    v(96, scoreRows[2], scoreRows[3]);
    v(scoreRight, scoreRows[2], scoreRows[3]);
  }
  return { data, width, height };
}
