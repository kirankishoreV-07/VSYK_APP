// Convert the original scan into a transparent PDF soft mask. Only the ink's
// coverage is embedded. The input photograph stays on the server.
const PNG: new (file: Buffer) => {
  width: number; height: number; decode(): Promise<Uint8Array>;
} = require('png-js');

export async function inkMask(file: Buffer, paper: number) {
  const png = new PNG(file);
  const pixels = await png.decode();
  const { width, height } = png;
  let left = width, top = height, right = -1, bottom = -1;
  const mask = Buffer.alloc(width * height);
  for (let i = 0; i < mask.length; i++) {
    const j = i * 4;
    const grey = (pixels[j] + 2 * pixels[j + 1] + pixels[j + 2]) / 4;
    const coverage = Math.min(1, Math.max(0, (paper - grey) / (paper - 65)));
    mask[i] = Math.round(pixels[j + 3] * coverage);
    if (!mask[i]) continue;
    const x = i % width, y = Math.floor(i / width);
    left = Math.min(left, x);
    right = Math.max(right, x);
    top = Math.min(top, y);
    bottom = Math.max(bottom, y);
  }
  if (right < left) throw Error('Empty document mark');
  const w = right - left + 1, h = bottom - top + 1;
  const alpha = Buffer.alloc(w * h);
  for (let y = 0; y < h; y++) {
    const start = (top + y) * width + left;
    mask.copy(alpha, y * w, start, start + w);
  }
  return { w, h, alpha };
}

export function drawInk(doc: PDFKit.PDFDocument, mask: Awaited<ReturnType<typeof inkMask>>,
  name: 'Signature' | 'Seal', x: number, y: number, width: number, height: number) {
  const { w, h, alpha } = mask;
  const props = { Type: 'XObject', Subtype: 'Image', Width: w, Height: h, BitsPerComponent: 8 };
  const opacity = doc.ref({ ...props, ColorSpace: 'DeviceGray' });
  opacity.end(alpha);
  const ink = doc.ref({ ...props, ColorSpace: 'DeviceRGB', SMask: opacity });
  ink.end(Buffer.alloc(w * h * 3, Buffer.from(name === 'Signature' ? [24, 28, 63] : [75, 50, 127])));
  doc.page.xobjects[name] = ink;
  const scale = Math.min(width / w, height / h);
  doc.save().translate(x + (width - w * scale) / 2, y + (height + h * scale) / 2)
    .scale(w * scale, -h * scale).addContent('/' + name + ' Do').restore();
}
