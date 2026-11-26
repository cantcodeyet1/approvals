import { PDFDocument, rgb, StandardFonts } from 'pdf-lib';

// Overlays "Approved By / Date / Project" text plus a signature image onto
// the first page of the invoice, in the same style as the sample stamped
// invoices (magenta text block with the signature beneath it).
//
// x/y are PDF point coordinates (origin bottom-left, same as pdf-lib) for the
// top-left of the stamp block — i.e. where the caller (the drag-and-drop
// positioner in the client) decided to place it. Falls back to the old
// fixed top-left corner if not given. When includeText is false, only the
// signature image is stamped (no "Approved By / Date / Project" lines).
// When allPages is true, the same stamp is drawn at the same (x, y) on every
// page instead of just pageIndex — each page is clamped to its own size, so
// this is safe even if pages in the document vary in dimensions.
//
// Each comment ({ text, x, y, pageIndex, width }) is drawn as its own bordered
// box, with the same top-left coordinate convention, on its own page only. The
// layout constants and wrapping must match client/src/lib/comment.js so the
// preview shows what actually gets stamped.
const COMMENT_PADDING = 6;
const COMMENT_BASELINE = 10;
const COMMENT_DEFAULT_WIDTH = 200;

export class UnsupportedTextError extends Error {}

// `comments` arrives as an array in a JSON body, or as a JSON string in a
// multipart upload.
export function commentsFromBody({ comments }) {
  const list = typeof comments === 'string' ? JSON.parse(comments) : comments;
  if (!Array.isArray(list)) return [];
  const finite = (v) => (Number.isFinite(v) ? v : undefined);
  return list
    .filter((c) => typeof c?.text === 'string' && c.text.trim())
    .map((c) => ({
      text: c.text,
      x: finite(c.x),
      y: finite(c.y),
      pageIndex: finite(c.page) ?? 0,
      width: finite(c.width) || COMMENT_DEFAULT_WIDTH,
    }));
}

function wrapText(text, maxWidth, measure) {
  const lines = [];
  for (const paragraph of text.split(/\r?\n/)) {
    let line = '';
    for (const word of paragraph.split(' ')) {
      const candidate = line ? `${line} ${word}` : word;
      if (measure(candidate) <= maxWidth) {
        line = candidate;
        continue;
      }
      if (line) lines.push(line);
      line = '';
      // A single word wider than the box gets broken mid-word.
      for (const char of word) {
        if (line && measure(line + char) > maxWidth) {
          lines.push(line);
          line = '';
        }
        line += char;
      }
    }
    lines.push(line);
  }
  return lines;
}

export async function stampInvoicePdf({
  pdfBytes,
  approvedBy,
  date,
  project,
  signaturePngBytes,
  sigWidth,
  x,
  y,
  pageIndex = 0,
  includeText = true,
  allPages = false,
  comments = [],
}) {
  const pdfDoc = await PDFDocument.load(pdfBytes);
  const pages = pdfDoc.getPages();

  const font = await pdfDoc.embedFont(StandardFonts.Helvetica);
  const magenta = rgb(0.72, 0.11, 0.55);
  const signatureImage = signaturePngBytes ? await pdfDoc.embedPng(signaturePngBytes) : null;

  const lineHeight = 14;
  const fontSize = 11;
  const sigW = sigWidth || 90;
  const sigHeight = signatureImage ? (signatureImage.height / signatureImage.width) * sigW : 0;

  function stampOnePage(page) {
    const { width, height } = page.getSize();
    const stampX = Math.min(Math.max(x ?? 40, 0), Math.max(width - 10, 0));
    let cursorY = Math.min(Math.max(y ?? height - 40, 0), height);

    if (includeText) {
      const lines = [`Approved By: ${approvedBy}`, `Date: ${date}`, `Project: ${project}`];
      for (const line of lines) {
        page.drawText(line, { x: stampX, y: cursorY, size: fontSize, font, color: magenta });
        cursorY -= lineHeight;
      }
    }

    if (signatureImage) {
      page.drawImage(signatureImage, {
        x: stampX,
        y: cursorY - sigHeight,
        width: sigW,
        height: sigHeight,
      });
    }
  }

  const pageAt = (index) => pages[Math.min(Math.max(index, 0), pages.length - 1)];

  // Boxes with no position (the preview couldn't render) stack up from the
  // bottom of their page instead of landing on top of each other.
  const stackTop = new Map();

  function stampComment({ text, x: commentX, y: commentY, pageIndex: commentPage, width: commentWidth }) {
    const cleaned = text.trim().replace(/\t/g, ' ');
    const supported = new Set(font.getCharacterSet());
    const unsupported = [...new Set([...cleaned].filter((c) => c !== '\r' && c !== '\n' && !supported.has(c.codePointAt(0))))];
    if (unsupported.length > 0) {
      throw new UnsupportedTextError(`The comment contains characters that cannot be stamped: ${unsupported.join(' ')}`);
    }

    const page = pageAt(commentPage);
    const { width, height } = page.getSize();
    const boxW = Math.min(commentWidth, width);
    const lines = wrapText(cleaned, boxW - COMMENT_PADDING * 2, (s) => font.widthOfTextAtSize(s, fontSize));
    const boxH = lines.length * lineHeight + COMMENT_PADDING * 2;
    const left = Math.min(Math.max(commentX ?? 40, 0), width - boxW);
    let wantedTop = commentY;
    if (wantedTop === undefined) {
      wantedTop = (stackTop.get(page) ?? 16) + boxH + 8;
      stackTop.set(page, wantedTop);
    }
    // Anchored at the top, but pushed up if it would run off the bottom.
    const top = Math.min(Math.max(wantedTop, boxH), height);

    page.drawRectangle({ x: left + 0.5, y: top - boxH + 0.5, width: boxW - 1, height: boxH - 1, borderColor: magenta, borderWidth: 1 });
    lines.forEach((line, i) => {
      page.drawText(line, {
        x: left + COMMENT_PADDING,
        y: top - COMMENT_PADDING - COMMENT_BASELINE - i * lineHeight,
        size: fontSize,
        font,
        color: magenta,
      });
    });
  }

  if (allPages) {
    pages.forEach(stampOnePage);
  } else {
    stampOnePage(pageAt(pageIndex));
  }
  comments.forEach(stampComment);

  return pdfDoc.save();
}
