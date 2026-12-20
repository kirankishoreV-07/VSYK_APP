import PDFDocument from 'pdfkit';
import path from 'node:path';
import fs from 'node:fs';
import { drawInk, inkMask } from './ink';

type Base = { title: string; period: string; note: string };
type Receipt = Base & {
  kind: 'receipt'; amount: string; words: string;
  payer: string; customerId: string; group: string; ticket: string;
  payerLines: string[]; groupLines: string[]; facts: [string, string][];
  details: string[][];
};
type Statement = Base & {
  kind: 'ledger' | 'cycles' | 'collections';
  scope: string;
  registration?: string;
  facts?: [string, string][];
  metrics: [string, string][];
  columns: [string, number, boolean?][];
  rows: string[][];
  shares?: number[];
  totals?: string[];
};
export type Report = Receipt | Statement;

const root = path.resolve(__dirname, '../..');
const asset = (name: string) => path.join(root, 'report-assets', name + '.png');
const navy = '#211C55', blue = '#01789E', mint = '#10D7CD', ink = '#15243D';
const muted = '#536781', rule = '#D6E1EC', teal = '#00796F';
const fonts = {
  regular: require.resolve('@expo-google-fonts/inter/400Regular/Inter_400Regular.ttf'),
  medium: require.resolve('@expo-google-fonts/inter/600SemiBold/Inter_600SemiBold.ttf'),
  bold: require.resolve('@expo-google-fonts/inter/700Bold/Inter_700Bold.ttf'),
  ta: require.resolve('@expo-google-fonts/hind-madurai/400Regular/HindMadurai_400Regular.ttf'),
};
type Weight = keyof typeof fonts;
const left = 36, width = 523, right = left + width;

// Fine interlocking lines across the summary, drawn at print resolution.
function panel(doc: PDFKit.PDFDocument, y: number, h: number, receipt: boolean) {
  const gradient = doc.linearGradient(left, y, right, y + h)
    .stop(0, '#201953').stop(0.45, '#173168').stop(1, '#016F8D');
  doc.save().roundedRect(left, y, width, h, 12).clip();
  doc.rect(left, y, width, h).fill(gradient);
  doc.lineWidth(0.48).strokeColor('#52E3DC').strokeOpacity(receipt ? 0.53 : 0.29);
  for (let n = 0; n < 41; n++) {
    const t = n / 40;
    doc.moveTo(125 + 195*t, y + h + 12)
      .bezierCurveTo(336, y + h - 8 - t*77, 416, y + h + 75 - t*80, 592, y - 26 + t*85).stroke();
  }
  if (receipt) {
    const x = right - 82, cy = y + h / 2;
    doc.translate(x, cy).strokeOpacity(0.73).lineWidth(0.52);
    doc.save();
    for (let i = 0; i < 36; i++) doc.rotate(5).ellipse(0, 0, 50, 32).stroke();
    doc.restore();
    doc.circle(0, 0, 31).fill('#075878');
    doc.circle(0, 0, 29).lineWidth(1).strokeOpacity(1).stroke('#90F2E6');
    doc.lineCap('round').lineJoin('round').lineWidth(3.2).moveTo(-12, 0).lineTo(-3, 9).lineTo(13, -9).stroke('white');
  }
  doc.restore();
}

// The signature and the seal are secrets: they come from the server's settings,
// never from the repository. A missing or damaged one must not stop customers
// getting their receipt, so the document is then issued without it.
async function loadMark(name: 'signature' | 'seal', paper: number) {
  const file = path.join(root, 'private-reports', name + '.png');
  try {
    const value = (process.env[`REPORT_${name.toUpperCase()}_BASE64`] || '').trim();
    if (value) return await inkMask(Buffer.from(value, 'base64'), paper);
    if (fs.existsSync(file)) return await inkMask(fs.readFileSync(file), paper);
    console.warn(`[Reports] No ${name} is configured; issuing documents without it.`);
  } catch (error: any) {
    console.error(`[Reports] The ${name} could not be read; issuing documents without it:`, error?.message);
  }
  return null;
}

// Decoding the two scans is the heaviest part, so it happens once. Documents
// are drawn one at a time to stay within a small server's memory.
let marks: Promise<Awaited<ReturnType<typeof loadMark>>[]> | null = null;
let queue: Promise<unknown> = Promise.resolve();
export function renderPdf(report: Report, now: Date): Promise<Buffer> {
  const next = queue.then(() => draw(report, now));
  queue = next.catch(() => undefined);
  return next;
}

async function draw(report: Report, now: Date): Promise<Buffer> {
  marks ??= Promise.all([loadMark('signature', 165), loadMark('seal', 210)]);
  const [signature, seal] = await marks;
  return new Promise((resolve, reject) => {
    const doc = new PDFDocument({ size: 'A4', margin: 0, bufferPages: true, info: { Title: report.title, Author: 'VSYK Chits Private Limited' } });
    const chunks: Buffer[] = [];
    doc.on('data', chunk => chunks.push(chunk));
    doc.on('error', reject);
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    for (const [name, file] of Object.entries(fonts)) doc.registerFont(name, file);

    function font(s: string, size: number, weight: Weight) {
      return doc.font(/[\u0B80-\u0BFF]/.test(s) ? 'ta' : weight).fontSize(size);
    }
    function text(s: string, x: number, y: number, w: number, size = 10, color = ink, weight: Weight = 'regular', alignRight = false, spacing = 0) {
      font(s, size, weight).fillColor(color).text(s, x, y, { width: w, align: alignRight ? 'right' : 'left', characterSpacing: spacing, lineGap: 0.5 });
      return doc.y;
    }
    function fit(s: string, w: number, size: number, weight: Weight = 'bold') {
      return Math.min(size, (w - 2) * size / font(s, size, weight).widthOfString(s));
    }
    function cap(s: string, x: number, y: number, w: number, color = muted, alignRight = false) {
      text(s.toUpperCase(), x, y, w, 8.4, color, 'medium', alignRight, 1.05);
    }
    function line(y: number, from = left, to = right, color = rule) {
      doc.moveTo(from,y).lineTo(to,y).lineWidth(0.65).stroke(color);
    }
    const issued = now.toLocaleString('en-GB', { timeZone: 'Asia/Kolkata', day: '2-digit', month: 'short',
      year: 'numeric', hour: '2-digit', minute: '2-digit', hour12: true }).replace(',', '  · ');
    let page = 0;
    function header() {
      if (page++) doc.addPage();
      doc.image(asset('logo'), left - 2, 26, { width: 53 });
      doc.image(asset('wordmark'), 93, 33, { width: 238 });
      text('GSTIN  33AAICV6545J1ZZ', 96, 55, 275, 8.6, muted, 'medium', false, 0.35);
      cap('Date of issue', 355, 33, 204, blue, true);
      text(issued + ' IST', 349, 50, 210, 9.7, ink, 'medium', true);
      line(91);
      line(91, left, left + 75, mint);
      const isReceipt = report.kind === 'receipt';
      const size = isReceipt ? 31 : fit(report.title, 335, 26);
      text(report.title, left - 1, 108, 342, size, navy, 'bold', false, -0.85);
      if (isReceipt) {
        doc.circle(478, 130, 3.4).fill(teal);
        text('Received', 489, 122, 70, 12, teal, 'medium');
        return 166;
      }
      text(report.period, 368, 118, 191, 10.4, blue, 'medium', true);
      let end = text(report.scope, left, 147, width, 10.5, muted, 'medium');
      if (page === 1 && report.registration) end = text(report.registration, left, end + 3, width, 9.2, muted);
      return Math.max(179, end + 17);
    }

    function footer(last: boolean, end: number) {
      if (last) {
        text(report.note, left, end + 12, width, 9.2, muted);
        if (seal) drawInk(doc, seal, 'Seal', left, 691, 163, 44);
        if (signature) {
          drawInk(doc, signature, 'Signature', 412, 695, 147, 34);
          line(737, 409, right);
          text('Managing Director', 409, 743, 150, 10, navy, 'medium', true);
        } else {
          text('This is a computer-generated document.', 309, 723, 250, 9.4, muted, 'regular', true);
        }
      }
      line(771);
      text('No. 7, 1st Floor, 40/41 SNR Towers, Vysial Street', left, 786, 276, 8.8, muted);
      text('Coimbatore, Tamil Nadu 641001', left, 800, 276, 8.8, muted);
      text('www.vsykchits.in', 311, 786, 150, 9.4, blue, 'medium');
      text('vsykchits@gmail.com', 311, 800, 150, 9, muted);
      doc.link(311, 786, 95, 12, 'https://www.vsykchits.in/');
      doc.link(311, 800, 112, 12, 'mailto:vsykchits@gmail.com');
      doc.rect(0, 837, 596, 5).fill(doc.linearGradient(0, 0, 595, 0).stop(0, navy).stop(0.64, blue).stop(1, mint));
    }

    // A quiet row of figures under the coloured panel.
    function factStrip(facts: [string, string][], y: number) {
      if (!facts.length) return y;
      const w = width / facts.length;
      doc.roundedRect(left, y, width, 43, 6).fill('#F3F8FB');
      facts.forEach(([name, value], i) => {
        const x = left + i * w + 13;
        if (i) doc.moveTo(x - 13, y + 10).lineTo(x - 13, y + 33).lineWidth(0.6).stroke(rule);
        text(name, x, y + 8, w - 18, fit(name, w - 18, 8.6, 'regular'), muted);
        text(value, x, y + 21, w - 18, fit(value, w - 18, 11.5), navy, 'bold');
      });
      return y + 43;
    }

    function drawReceipt(r: Receipt) {
      let y = header();
      const wordsHeight = font(r.words, 11, 'regular').heightOfString(r.words, { width: 353, lineGap: 0.5 });
      const h = Math.max(135, 117 + wordsHeight);
      panel(doc, y, h, true);
      cap('Amount received', 60, y + 20, 337, '#87F5EC');
      text(r.amount, 58, y + 37, 345, fit(r.amount, 345, 37), 'white', 'bold', false, -0.75);
      text(r.words, 60, y + 94, 353, 11, '#EBF9FF');
      y += h + 24;
      cap('Received from', left, y, 245, blue);
      cap('Chit group', 312, y, 247, blue);
      const namesEnd = Math.max(
        text(r.payer, left, y + 17, 251, Math.max(11, fit(r.payer, 251, 15, 'medium')), ink, 'medium'),
        text(r.group, 312, y + 17, 247, Math.max(11, fit(r.group, 247, 15, 'medium')), ink, 'medium'));
      const lines = (list: string[], x: number, w: number) =>
        list.reduce((at, s) => text(s, x, at, w, 10, muted) + 2, namesEnd + 5);
      y = Math.max(lines(['Customer ID   ' + r.customerId, ...r.payerLines], left, 251),
        lines(['Ticket no.   ' + r.ticket, ...r.groupLines], 312, 247)) + 13;
      if (r.facts.length) y = factStrip(r.facts, y) + 18;
      text('Payment details', left, y, width, 14, navy, 'bold');
      y += 25;
      line(y, left, right, '#98B3C8');
      const rowHeight = Math.min(35, Math.max(24, (647 - y) / r.details.length));
      for (const [name,value] of r.details) {
        const content = font(value, 10.5, 'medium').heightOfString(value, {width:375, lineGap:0.5});
        const height = Math.max(rowHeight, content + 10);
        if (y + height > 650) {
          footer(false, y);
          y = header();
          text('Payment details continued', left, y, width, 14, navy, 'bold');
          y += 28;
          line(y);
        }
        const top = y + (height - content) / 2;
        text(name, left, top, 147, 10.5, muted);
        text(value, 184, top, 375, 10.5, ink, 'medium', true);
        y += height;
        line(y);
      }
      footer(true, y);
    }

    function summary(r: Statement, y: number) {
      const [[primary, amount], ...rest] = r.metrics;
      panel(doc, y, 90, false);
      cap(primary, 55, y + 17, 200, '#8BF8EA');
      text(amount, 54, y + 33, 210, fit(amount, 210, 27), 'white', 'bold', false, -0.4);
      doc.moveTo(279,y+21).lineTo(279,y+69).lineWidth(0.6).stroke('#819FC1');
      rest.forEach(([label, value], i) => {
        const x = i ? 445 : 300, w = i ? 108 : 136;
        cap(label, x, y + 21, w, '#BEF2F5');
        text(value, x, y + 40, w, fit(value, w, 16), 'white', 'medium');
      });
      return r.facts?.length ? factStrip(r.facts, y + 98) + 14 : y + 111;
    }

    function drawStatement(r: Statement) {
      function tableStart() {
        let y = header();
        if (page === 1) y = summary(r, y);
        doc.roundedRect(left, y, width, 29, 4).fill('#EAF2F7');
        let x = left;
        for (const [title, w, rightAlign] of r.columns) {
          text(title, x + 7, y + 8, w - 14, 8.8, '#34516B', 'medium', rightAlign);
          x += w;
        }
        return y + 29;
      }
      let y = tableStart();
      if (!r.rows.length) {
        text('No matching records for this period.', left + 7, y + 18, 500, 11, muted);
        y += 47;
      }
      // Measure and print with identical fonts, splitting the reference onto
      // a secondary line while keeping each transaction on one page.
      const base = r.kind === 'cycles' ? 9.4 : 10;
      function cell(value: string, i: number, x: number, top: number, draw: boolean, index: number) {
        const [, w, alignRight] = r.columns[i];
        const status = r.kind === 'cycles' && i === r.columns.length - 1;
        const share = r.kind === 'collections' && i === 1;
        const [main, ...extra] = value.split('\n');
        const color = status ? main === 'Paid' ? teal : main === 'Partial' ? '#A15500' : muted : ink;
        const cellWidth = w - (status ? 24 : 14);
        const weight = i === 0 || status || (r.kind === 'ledger' && alignRight) || (r.kind === 'collections' && i === 3) ? 'medium' : 'regular';
        const size = alignRight ? Math.max(7.6, fit(main, cellWidth, base, weight)) : status ? 9 : base;
        const rows: [string, number, Weight, string][] = [[main, size, weight, color]];
        if (extra.length) rows.push([extra.join('\n'), 8.4, 'regular', muted]);
        if (status && draw) doc.circle(x + 9, top + 6.8, 2.35).fill(main === 'Awaiting auction' ? '#A5B7C9' : color);
        let cursor = top;
        for (const [str, pts, wt, shade] of rows) {
          if (draw) text(str, x + (status ? 17 : 7), cursor, cellWidth, pts, shade, wt, alignRight);
          cursor += font(str, pts, wt).heightOfString(str, {width: cellWidth, lineGap: 0.5}) + 1.5;
        }
        if (share) {
          const portion = r.shares?.[index] || 0;
          if (draw) {
            doc.roundedRect(x+7, cursor+1, 54, 3.2, 1.6).fill('#DDE9EF');
            if (portion > 0) doc.roundedRect(x+7, cursor+1, 54 * portion, 3.2, 1.6).fill(blue);
          }
          cursor += 6;
        }
        return cursor - top;
      }
      // Seal and signature sit below 650 on the last page; other pages are free
      // down to the footer.
      const endLimit = r.totals ? 620 : 654, pageLimit = 752;
      const content = r.rows.map((row, index) => Math.max(...row.map((v, i) => cell(v, i, 0, 0, false, index))));
      const roomy = r.kind === 'cycles' ? 5.5 : r.rows.length <= 5 ? 12 : r.rows.length <= 7 ? 9 : 7;
      // Tighten the rows a little when that keeps everything on one page.
      const spare = (endLimit - y - content.reduce((sum, h) => sum + h, 0)) / (2 * Math.max(1, r.rows.length)) - 0.5;
      const smallest = r.kind === 'cycles' ? 3 : 4.5;
      const padding = spare >= smallest ? Math.min(roomy, spare) : Math.min(roomy, 7);
      const heights = content.map(h => Math.ceil(h + 2 * padding));
      let rest = heights.reduce((sum, h) => sum + h, 0);
      for (let index = 0; index < r.rows.length; index++) {
        const row = r.rows[index], h = heights[index];
        // Keep at least two rows together with the total and the signature.
        const closing = index >= r.rows.length - 2 && index > 0 && y + rest > endLimit && index !== r.rows.length - 1;
        if (y + h > pageLimit || closing || (index === r.rows.length - 1 && y + h > endLimit)) {
          footer(false, y);
          y = tableStart();
        }
        rest -= h;
        let x = left;
        row.forEach((value,i) => {
          cell(value, i, x, y + padding, true, index);
          x += r.columns[i][1];
        });
        y += h;
        line(y);
      }
      if (r.totals && r.rows.length) {
        doc.rect(left, y, width, 33).fill('#EAF7F7');
        let x = left;
        r.totals.forEach((value,i) => {
          const [, w, rightAlign] = r.columns[i];
          if (value) text(value, x+7, y+9, w-14, fit(value,w-14,10.5), navy, 'bold', rightAlign);
          x += w;
        });
        y += 33;
      }
      footer(true, y);
    }

    if (report.kind === 'receipt') drawReceipt(report);
    else drawStatement(report);
    for (let i = 0; i < page; i++) {
      doc.switchToPage(i);
      text(`Page ${i + 1} of ${page}`, 465, 792, 94, 9.4, navy, 'medium', true);
    }
    doc.end();
  });
}
