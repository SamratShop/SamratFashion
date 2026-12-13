import fs from 'fs';
import path from 'path';
import PDFDocument from 'pdfkit';

export interface InvoiceFontBuffers {
  regular: Buffer;
  semiBold: Buffer;
  bold: Buffer;
  italic: Buffer;
  devanagariRegular?: Buffer;
  devanagariBold?: Buffer;
}

let cachedFontBuffers: InvoiceFontBuffers | null = null;
let fontLoadPromise: Promise<InvoiceFontBuffers> | null = null;

export function getFontsDir(): string {
  const candidates = [
    path.resolve(__dirname, '../../assets/fonts'),
    path.resolve(__dirname, '../assets/fonts'),
    path.resolve(__dirname, '../../../assets/fonts'),
    path.resolve(process.cwd(), 'assets/fonts'),
    path.resolve(process.cwd(), 'backend/assets/fonts'),
  ];
  for (const dir of candidates) {
    if (fs.existsSync(path.join(dir, 'Inter-Regular.ttf'))) {
      return dir;
    }
  }
  return candidates[0];
}

export function loadInvoiceFontsSync(): InvoiceFontBuffers {
  if (cachedFontBuffers) {
    return cachedFontBuffers;
  }
  const fontsDir = getFontsDir();
  const devRegPath = path.join(fontsDir, 'NotoSansDevanagari-Regular.ttf');
  const devBoldPath = path.join(fontsDir, 'NotoSansDevanagari-Bold.ttf');
  cachedFontBuffers = {
    regular: fs.readFileSync(path.join(fontsDir, 'Inter-Regular.ttf')),
    semiBold: fs.readFileSync(path.join(fontsDir, 'Inter-SemiBold.ttf')),
    bold: fs.readFileSync(path.join(fontsDir, 'Inter-Bold.ttf')),
    italic: fs.readFileSync(path.join(fontsDir, 'Inter-Italic.ttf')),
    devanagariRegular: fs.existsSync(devRegPath) ? fs.readFileSync(devRegPath) : undefined,
    devanagariBold: fs.existsSync(devBoldPath) ? fs.readFileSync(devBoldPath) : undefined,
  };
  return cachedFontBuffers;
}

export async function ensureInvoiceFonts(): Promise<InvoiceFontBuffers> {
  if (cachedFontBuffers) {
    return cachedFontBuffers;
  }
  if (fontLoadPromise) {
    return fontLoadPromise;
  }

  fontLoadPromise = (async () => {
    const fontsDir = getFontsDir();
    const devRegPath = path.join(fontsDir, 'NotoSansDevanagari-Regular.ttf');
    const devBoldPath = path.join(fontsDir, 'NotoSansDevanagari-Bold.ttf');
    const [regular, semiBold, bold, italic, devanagariRegular, devanagariBold] = await Promise.all([
      fs.promises.readFile(path.join(fontsDir, 'Inter-Regular.ttf')),
      fs.promises.readFile(path.join(fontsDir, 'Inter-SemiBold.ttf')),
      fs.promises.readFile(path.join(fontsDir, 'Inter-Bold.ttf')),
      fs.promises.readFile(path.join(fontsDir, 'Inter-Italic.ttf')),
      fs.existsSync(devRegPath) ? fs.promises.readFile(devRegPath) : Promise.resolve(undefined),
      fs.existsSync(devBoldPath) ? fs.promises.readFile(devBoldPath) : Promise.resolve(undefined),
    ]);

    cachedFontBuffers = { regular, semiBold, bold, italic, devanagariRegular, devanagariBold };
    return cachedFontBuffers;
  })();

  return fontLoadPromise;
}

export function registerInvoiceFonts(
  doc: InstanceType<typeof PDFDocument>,
  fonts?: InvoiceFontBuffers
): void {
  const f = fonts || cachedFontBuffers || loadInvoiceFontsSync();

  // Primary Unicode Inter fonts supporting U+20B9 (₹)
  doc.registerFont('Inter', f.regular);
  doc.registerFont('Inter-Regular', f.regular);
  doc.registerFont('Inter-SemiBold', f.semiBold);
  doc.registerFont('Inter-Bold', f.bold);
  doc.registerFont('Inter-Italic', f.italic);

  if (f.devanagariRegular) {
    doc.registerFont('NotoDevanagari', f.devanagariRegular);
  }
  if (f.devanagariBold) {
    doc.registerFont('NotoDevanagari-Bold', f.devanagariBold);
  } else if (f.devanagariRegular) {
    doc.registerFont('NotoDevanagari-Bold', f.devanagariRegular);
  }

  // Fallback aliases for standard 14 font names to eliminate WinAnsiEncoding superscript 1
  doc.registerFont('Helvetica', f.regular);
  doc.registerFont('Helvetica-Bold', f.bold);
  doc.registerFont('Helvetica-Oblique', f.italic);
  doc.registerFont('Helvetica-BoldOblique', f.bold);
}

const DEVANAGARI_RUN_REGEX = /([\u0900-\u097F\u200C\u200D]+(?:\s+[\u0900-\u097F\u200C\u200D]+)*)/g;

export function hasDevanagari(text?: string | null): boolean {
  return Boolean(text && /[\u0900-\u097F]/.test(text));
}

/**
 * Renders text that may contain mixed Latin/₹ and Devanagari (Hindi) script
 * using the embedded NotoSansDevanagari font for Devanagari runs and Inter for Latin/₹.
 * No transliteration is performed.
 */
export function drawUnicodeText(
  doc: InstanceType<typeof PDFDocument>,
  rawText: string,
  x: number,
  y: number,
  options: PDFKit.Mixins.TextOptions & { bold?: boolean; semiBold?: boolean } = {}
): void {
  const { bold, semiBold, ...pdfOpts } = options;
  const latinFont = bold ? 'Inter-Bold' : semiBold ? 'Inter-SemiBold' : 'Inter';
  const devFont = bold || semiBold ? 'NotoDevanagari-Bold' : 'NotoDevanagari';
  const text = String(rawText || '');

  if (!hasDevanagari(text)) {
    doc.font(latinFont).text(text, x, y, pdfOpts);
    return;
  }

  const parts = text.split(DEVANAGARI_RUN_REGEX).filter((p) => p.length > 0);
  if (parts.length === 1) {
    doc.font(devFont).text(parts[0], x, y, pdfOpts);
    return;
  }

  parts.forEach((part, idx) => {
    const isLast = idx === parts.length - 1;
    const isDev = hasDevanagari(part);
    doc.font(isDev ? devFont : latinFont);
    if (idx === 0) {
      doc.text(part, x, y, { ...pdfOpts, continued: !isLast });
    } else {
      doc.text(part, { ...pdfOpts, continued: !isLast });
    }
  });
}
