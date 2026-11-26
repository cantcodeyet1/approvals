// Layout of the stamped comment box, in PDF points. Must match
// server/src/lib/stampPdf.js so the preview shows what actually gets stamped.
export const COMMENT_FONT_PT = 11;
export const COMMENT_LINE_PT = 14;
export const COMMENT_PADDING_PT = 6;
export const COMMENT_MIN_WIDTH_PT = 80;
export const COMMENT_MAX_WIDTH_PT = 450;
export const COMMENT_MAX_LENGTH = 500;

export const emptyComment = () => ({ text: '', position: null, width: 200 });

let measureCtx = null;

// Arial shares Helvetica's metrics, so canvas widths track the PDF's. Measured
// large and scaled down to avoid small-size rounding.
function measure(text) {
  if (!measureCtx) measureCtx = document.createElement('canvas').getContext('2d');
  measureCtx.font = '100px Helvetica, Arial, sans-serif';
  return (measureCtx.measureText(text).width * COMMENT_FONT_PT) / 100;
}

export function wrapComment(text, widthPt) {
  const maxWidth = widthPt - COMMENT_PADDING_PT * 2;
  const lines = [];
  for (const paragraph of text.trim().replace(/\t/g, ' ').split(/\r?\n/)) {
    let line = '';
    for (const word of paragraph.split(' ')) {
      const candidate = line ? `${line} ${word}` : word;
      if (measure(candidate) <= maxWidth) {
        line = candidate;
        continue;
      }
      if (line) lines.push(line);
      line = '';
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

// The request fields for a document's comment; empty when there is none.
export function commentFields(comment) {
  if (!comment?.text.trim()) return {};
  return {
    comment: comment.text,
    commentX: comment.position?.xPt,
    commentY: comment.position?.yPt,
    commentPage: comment.position?.page,
    commentWidth: comment.width,
  };
}
