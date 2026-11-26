import { useEffect, useRef, useState, useCallback } from 'react';
import { pdfjsLib } from '../lib/pdfjs';
import Spinner from './Spinner.jsx';
import {
  COMMENT_FONT_PT,
  COMMENT_LINE_PT,
  COMMENT_PADDING_PT,
  COMMENT_MIN_WIDTH_PT,
  COMMENT_MAX_WIDTH_PT,
  wrapComment,
} from '../lib/comment';

const CANVAS_TARGET_WIDTH = 640;
const FONT_SIZE_PT = 11;
const LINE_HEIGHT_PT = 14;
const MARGIN_PT = 24;
// Room reserved when first placing a comment box, so it can grow as you type.
const COMMENT_PLACEMENT_LINES = 4;

function loadImage(url) {
  // Only used to read natural dimensions, never pixel data — no CORS mode needed.
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = reject;
    img.src = url;
  });
}

// Scores how "empty" a region of the rendered page is (lower = emptier) by
// sampling how many non-near-white pixels fall inside it.
function inkRatio(imageData, canvasW, canvasH, boxX, boxY, boxW, boxH) {
  const { data } = imageData;
  const stride = 2;
  let inked = 0;
  let sampled = 0;
  const x0 = Math.max(0, Math.floor(boxX));
  const y0 = Math.max(0, Math.floor(boxY));
  const x1 = Math.min(canvasW, Math.ceil(boxX + boxW));
  const y1 = Math.min(canvasH, Math.ceil(boxY + boxH));

  for (let y = y0; y < y1; y += stride) {
    for (let x = x0; x < x1; x += stride) {
      const i = (y * canvasW + x) * 4;
      const luminance = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
      if (luminance < 245) inked++;
      sampled++;
    }
  }
  return sampled === 0 ? 1 : inked / sampled;
}

const overlaps = (a, b) => a.px < b.px + b.w && a.px + a.w > b.px && a.py < b.py + b.h && a.py + a.h > b.py;

// Scans a grid of candidate spots across the whole page (not just the four
// corners) so a box lands wherever is actually empty, e.g. below a short table
// rather than always in a fixed corner. `avoid` is another box to keep clear of.
function findEmptySpot(canvas, boxW, boxH, marginPx, avoid) {
  const maxX = canvas.width - boxW - marginPx;
  const maxY = canvas.height - boxH - marginPx;
  const stepPx = Math.max(20, Math.min(boxW, boxH) / 2);
  let candidates = [];
  if (maxX >= marginPx && maxY >= marginPx) {
    for (let py = marginPx; py <= maxY + 0.001; py += stepPx) {
      for (let px = marginPx; px <= maxX + 0.001; px += stepPx) {
        candidates.push({ px: Math.min(px, maxX), py: Math.min(py, maxY) });
      }
    }
  }
  if (avoid) {
    const clear = candidates.filter((c) => !overlaps({ ...c, w: boxW, h: boxH }, avoid));
    if (clear.length > 0) candidates = clear;
  }
  if (candidates.length === 0) candidates.push({ px: marginPx, py: marginPx });

  const imageData = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height);
  const scored = candidates.map((c) => ({
    ...c,
    score: inkRatio(imageData, canvas.width, canvas.height, c.px, c.py, boxW, boxH),
  }));
  const minScore = Math.min(...scored.map((c) => c.score));
  // Among the emptiest spots, prefer the one closest to the bottom-right —
  // the conventional place to sign — instead of an arbitrary empty gap.
  const emptiest = scored.filter((c) => c.score <= minScore + 0.01);
  return emptiest.sort((a, b) => b.py + b.px - (a.py + a.px))[0];
}

export default function StampPositioner({
  file,
  approvedBy,
  date,
  project,
  signatureUrl,
  sigWidthPt = 90,
  onResizeSignature,
  includeText = true,
  value,
  onChange,
  comment,
  onCommentChange,
}) {
  const canvasRef = useRef(null);
  const containerRef = useRef(null);
  const outerRef = useRef(null);
  const dragState = useRef(null);
  const resizeState = useRef(null);
  const commentDragState = useRef(null);
  const commentResizeState = useRef(null);
  const pdfRef = useRef(null);
  const [pageIndex, setPageIndex] = useState(0); // 0-based
  const [pageInfo, setPageInfo] = useState(null); // { scale, pageWidthPt, pageHeightPt, canvasW, canvasH }
  const [numPages, setNumPages] = useState(null);
  const [boxSizePt, setBoxSizePt] = useState({ width: 180, height: LINE_HEIGHT_PT * 3 + 40 });
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(true);
  // The canvas always renders at native (CANVAS_TARGET_WIDTH-based) resolution
  // — on a narrow phone screen it's then visually shrunk by this one uniform
  // CSS scale, applied to the canvas and the drag overlay together, so their
  // coordinate spaces never diverge. Without this, a container narrower than
  // the native render width (any phone) clips or mispositions the overlay —
  // it's computed in native pixels, the container isn't.
  const [availableWidth, setAvailableWidth] = useState(CANVAS_TARGET_WIDTH);

  useEffect(() => {
    const el = outerRef.current;
    if (!el) return;
    const update = () => setAvailableWidth(el.clientWidth);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const displayScale = pageInfo ? Math.min(1, availableWidth / pageInfo.canvasW) : 1;

  const lines = includeText ? [`Approved By: ${approvedBy}`, `Date: ${date}`, `Project: ${project || 'Unassigned'}`] : [];

  // Reset to page 1 whenever a new file comes in
  useEffect(() => {
    setPageIndex(0);
    pdfRef.current = null;
  }, [file]);

  // Render the current page to canvas whenever the file or selected page changes
  useEffect(() => {
    if (!file) return;
    let cancelled = false;
    setLoading(true);
    setError(null);

    (async () => {
      try {
        let pdf = pdfRef.current;
        if (!pdf) {
          const arrayBuffer = await file.arrayBuffer();
          pdf = await pdfjsLib.getDocument({
            data: arrayBuffer,
            cMapUrl: '/pdfjs/cmaps/',
            cMapPacked: true,
            standardFontDataUrl: '/pdfjs/standard_fonts/',
          }).promise;
          pdfRef.current = pdf;
        }
        if (!cancelled) setNumPages(pdf.numPages);

        const page = await pdf.getPage(pageIndex + 1);
        const [x0, y0, x1, y1] = page.view;
        const pageWidthPt = x1 - x0;
        const pageHeightPt = y1 - y0;
        const scale = CANVAS_TARGET_WIDTH / pageWidthPt;
        const viewport = page.getViewport({ scale });

        const canvas = canvasRef.current;
        if (!canvas || cancelled) return;
        canvas.width = viewport.width;
        canvas.height = viewport.height;
        const ctx = canvas.getContext('2d');
        await page.render({ canvasContext: ctx, viewport }).promise;

        if (cancelled) return;
        setPageInfo({ scale, pageWidthPt, pageHeightPt, canvasW: viewport.width, canvasH: viewport.height });
      } catch (err) {
        if (!cancelled) setError('Could not preview this PDF for positioning. It will still upload normally.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
    };
  }, [file, pageIndex]);

  const measureBox = useCallback(async () => {
    if (!pageInfo) return null;
    const ctx = canvasRef.current.getContext('2d');

    const pxFontSize = FONT_SIZE_PT * pageInfo.scale;
    ctx.font = `${pxFontSize}px Helvetica, Arial, sans-serif`;
    const textWidthPt = lines.length > 0 ? Math.max(...lines.map((l) => ctx.measureText(l).width)) / pageInfo.scale + 8 : 0;

    let sigHeightPt = 0;
    if (signatureUrl) {
      try {
        const img = await loadImage(signatureUrl);
        sigHeightPt = (img.naturalHeight / img.naturalWidth) * sigWidthPt;
      } catch {
        sigHeightPt = sigWidthPt * 0.35;
      }
    }

    return {
      width: Math.max(textWidthPt, sigWidthPt),
      height: (lines.length > 0 ? LINE_HEIGHT_PT * 3 : 0) + sigHeightPt + 6,
    };
  }, [pageInfo, signatureUrl, sigWidthPt, approvedBy, date, project, includeText]);

  // Keep the box size in step with the signature size / text toggle. It used
  // to be measured only on first placement, so shrinking the signature or
  // turning the text off left a stale, oversized box whose bounds stopped the
  // stamp from reaching the page edge.
  useEffect(() => {
    let cancelled = false;
    measureBox().then((size) => {
      if (size && !cancelled) setBoxSizePt(size);
    });
    return () => {
      cancelled = true;
    };
  }, [measureBox]);

  // Size the stamp box, then place it in the emptiest spot
  async function computeBestSpot() {
    if (!pageInfo) return;
    const size = await measureBox();
    setBoxSizePt(size);

    const best = findEmptySpot(
      canvasRef.current,
      size.width * pageInfo.scale,
      size.height * pageInfo.scale,
      MARGIN_PT * pageInfo.scale,
      commentRect()
    );
    applyPixelPosition(best.px, best.py, pageInfo);
  }

  useEffect(() => {
    if (pageInfo && (!value || value.page !== pageIndex)) {
      computeBestSpot();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageInfo]);

  function applyPixelPosition(px, py, info = pageInfo) {
    if (!info) return;
    const xPt = px / info.scale;
    const yPt = info.pageHeightPt - py / info.scale;
    onChange({ xPt, yPt, page: pageIndex });
  }

  function goToPage(nextIndex) {
    if (nextIndex < 0 || nextIndex >= numPages) return;
    setPageIndex(nextIndex);
  }

  // Convert the stored PDF-point position back to canvas pixels for rendering the overlay
  function currentPixelPosition() {
    if (!pageInfo || !value || value.page !== pageIndex) return null;
    return {
      px: value.xPt * pageInfo.scale,
      py: (pageInfo.pageHeightPt - value.yPt) * pageInfo.scale,
    };
  }

  function handlePointerDown(e) {
    const pos = currentPixelPosition();
    if (!pos) return;
    dragState.current = {
      startClientX: e.clientX,
      startClientY: e.clientY,
      startPx: pos.px,
      startPy: pos.py,
    };
    e.target.setPointerCapture(e.pointerId);
  }

  function handlePointerMove(e) {
    if (!dragState.current || !pageInfo) return;
    const boxWpx = boxSizePt.width * pageInfo.scale;
    const boxHpx = boxSizePt.height * pageInfo.scale;
    // Pointer coordinates are in real (post-scale) screen pixels; our stored
    // positions are in native (pre-scale) canvas pixels — convert.
    const dx = (e.clientX - dragState.current.startClientX) / displayScale;
    const dy = (e.clientY - dragState.current.startClientY) / displayScale;
    let px = dragState.current.startPx + dx;
    let py = dragState.current.startPy + dy;
    px = Math.min(Math.max(px, 0), Math.max(pageInfo.canvasW - boxWpx, 0));
    py = Math.min(Math.max(py, 0), Math.max(pageInfo.canvasH - boxHpx, 0));
    applyPixelPosition(px, py);
  }

  function handlePointerUp(e) {
    dragState.current = null;
    try {
      e.target.releasePointerCapture(e.pointerId);
    } catch {
      /* no-op */
    }
  }

  function handleResizeDown(e) {
    e.stopPropagation();
    resizeState.current = { startClientX: e.clientX, startWidth: sigWidthPt };
    e.target.setPointerCapture(e.pointerId);
  }

  function handleResizeMove(e) {
    if (!resizeState.current || !pageInfo || !onResizeSignature) return;
    e.stopPropagation();
    const dx = (e.clientX - resizeState.current.startClientX) / displayScale / pageInfo.scale;
    const nextWidth = Math.min(Math.max(Math.round(resizeState.current.startWidth + dx), 40), 220);
    onResizeSignature(nextWidth);
  }

  function handleResizeUp(e) {
    resizeState.current = null;
    try {
      e.target.releasePointerCapture(e.pointerId);
    } catch {
      /* no-op */
    }
  }

  const hasComment = Boolean(comment?.text.trim());
  // A shared (batch) comment may point past the end of a shorter document; the
  // server stamps it on the last page, so preview it there too.
  const commentPage = comment?.position && numPages ? Math.min(comment.position.page, numPages - 1) : null;

  // The comment box in canvas pixels, clamped the same way the server clamps it.
  function commentRect() {
    if (!pageInfo || !hasComment || commentPage !== pageIndex) return null;
    const widthPt = Math.min(comment.width, pageInfo.pageWidthPt);
    const wrapped = wrapComment(comment.text, widthPt);
    const w = widthPt * pageInfo.scale;
    const h = (wrapped.length * COMMENT_LINE_PT + COMMENT_PADDING_PT * 2) * pageInfo.scale;
    const px = Math.min(Math.max(comment.position.xPt * pageInfo.scale, 0), pageInfo.canvasW - w);
    const topPy = (pageInfo.pageHeightPt - comment.position.yPt) * pageInfo.scale;
    const py = Math.max(Math.min(topPy, pageInfo.canvasH - h), 0);
    return { px, py, w, h, lines: wrapped };
  }

  function moveComment(px, py) {
    onCommentChange({
      ...comment,
      position: { xPt: px / pageInfo.scale, yPt: pageInfo.pageHeightPt - py / pageInfo.scale, page: pageIndex },
    });
  }

  // A new comment lands on the page in view, clear of the signature stamp.
  useEffect(() => {
    if (!pageInfo || loading || !hasComment || comment.position) return;
    const stamp = currentPixelPosition();
    const best = findEmptySpot(
      canvasRef.current,
      Math.min(comment.width, pageInfo.pageWidthPt) * pageInfo.scale,
      (COMMENT_PLACEMENT_LINES * COMMENT_LINE_PT + COMMENT_PADDING_PT * 2) * pageInfo.scale,
      MARGIN_PT * pageInfo.scale,
      stamp && { ...stamp, w: boxSizePt.width * pageInfo.scale, h: boxSizePt.height * pageInfo.scale }
    );
    moveComment(best.px, best.py);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pageInfo, loading, hasComment, comment?.position]);

  function handleCommentDown(e) {
    const rect = commentRect();
    if (!rect) return;
    commentDragState.current = { startClientX: e.clientX, startClientY: e.clientY, startPx: rect.px, startPy: rect.py };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function handleCommentMove(e) {
    const rect = commentRect();
    const drag = commentDragState.current;
    if (!drag || !rect) return;
    const px = drag.startPx + (e.clientX - drag.startClientX) / displayScale;
    const py = drag.startPy + (e.clientY - drag.startClientY) / displayScale;
    moveComment(
      Math.min(Math.max(px, 0), Math.max(pageInfo.canvasW - rect.w, 0)),
      Math.min(Math.max(py, 0), Math.max(pageInfo.canvasH - rect.h, 0))
    );
  }

  function handleCommentResizeDown(e) {
    e.stopPropagation();
    commentResizeState.current = { startClientX: e.clientX, startWidth: comment.width };
    e.target.setPointerCapture(e.pointerId);
  }

  function handleCommentResizeMove(e) {
    if (!commentResizeState.current || !pageInfo) return;
    e.stopPropagation();
    const dx = (e.clientX - commentResizeState.current.startClientX) / displayScale / pageInfo.scale;
    const width = Math.round(commentResizeState.current.startWidth + dx);
    onCommentChange({ ...comment, width: Math.min(Math.max(width, COMMENT_MIN_WIDTH_PT), COMMENT_MAX_WIDTH_PT) });
  }

  const pixelPos = currentPixelPosition();
  const commentBox = commentRect();

  return (
    <div className="field">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <label style={{ margin: 0 }}>Position the approval stamp</label>
        {numPages > 1 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button type="button" className="btn-icon" onClick={() => goToPage(pageIndex - 1)} disabled={pageIndex === 0} aria-label="Previous page">
              ‹
            </button>
            <span className="helper-text" style={{ margin: 0 }}>
              Page {pageIndex + 1} of {numPages}
            </span>
            <button
              type="button"
              className="btn-icon"
              onClick={() => goToPage(pageIndex + 1)}
              disabled={pageIndex === numPages - 1}
              aria-label="Next page"
            >
              ›
            </button>
          </div>
        )}
      </div>
      <p className="helper-text">Drag the stamp or comment box anywhere on the page, or resize it from the corner.</p>
      {hasComment && commentPage !== null && commentPage !== pageIndex && (
        <p className="helper-text">
          The comment is on page {commentPage + 1}.{' '}
          <button type="button" className="btn-ghost" onClick={() => onCommentChange({ ...comment, position: null })}>
            Move it to this page
          </button>
        </p>
      )}

      {error && <div className="error-banner">{error}</div>}

      <div ref={outerRef} style={{ width: '100%' }}>
        <div
          style={{
            position: 'relative',
            width: pageInfo ? pageInfo.canvasW * displayScale : '100%',
            height: pageInfo ? pageInfo.canvasH * displayScale : 400,
            maxWidth: '100%',
            border: '1px solid var(--border)',
            borderRadius: 8,
            overflow: 'hidden',
          }}
        >
          <div
            ref={containerRef}
            style={{ position: 'absolute', top: 0, left: 0, transform: `scale(${displayScale})`, transformOrigin: 'top left' }}
          >
            <canvas ref={canvasRef} style={{ display: 'block' }} />
            {loading && (
              <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, color: 'var(--text-muted)', fontSize: 13 }}>
                <Spinner size={16} />
                Rendering preview…
              </div>
            )}
            {pixelPos && pageInfo && (
              <div
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                style={{
                  position: 'absolute',
                  left: pixelPos.px,
                  top: pixelPos.py,
                  width: boxSizePt.width * pageInfo.scale,
                  height: boxSizePt.height * pageInfo.scale,
                  background: 'rgba(255, 255, 255, 0.75)',
                  border: '1.5px dashed #b91c8c',
                  borderRadius: 4,
                  cursor: 'grab',
                  padding: 2,
                  touchAction: 'none',
                  userSelect: 'none',
                }}
              >
                {lines.map((line, i) => (
                  <div
                    key={i}
                    style={{
                      fontSize: FONT_SIZE_PT * pageInfo.scale * 0.92,
                      lineHeight: `${LINE_HEIGHT_PT * pageInfo.scale}px`,
                      color: '#b81c8c',
                      fontFamily: 'Helvetica, Arial, sans-serif',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {line}
                  </div>
                ))}
                {signatureUrl && (
                  <img
                    src={signatureUrl}
                    alt=""
                    draggable={false}
                    style={{ width: sigWidthPt * pageInfo.scale, marginTop: 2, pointerEvents: 'none' }}
                  />
                )}
                {onResizeSignature && (
                  <div
                    onPointerDown={handleResizeDown}
                    onPointerMove={handleResizeMove}
                    onPointerUp={handleResizeUp}
                    title="Drag to resize the signature"
                    style={{
                      position: 'absolute',
                      right: -6,
                      bottom: -6,
                      width: 14,
                      height: 14,
                      borderRadius: '50%',
                      background: '#b91c8c',
                      border: '2px solid white',
                      cursor: 'nwse-resize',
                      touchAction: 'none',
                    }}
                  />
                )}
              </div>
            )}
            {commentBox && (
              <div
                data-testid="comment-box"
                onPointerDown={handleCommentDown}
                onPointerMove={handleCommentMove}
                onPointerUp={() => (commentDragState.current = null)}
                style={{
                  position: 'absolute',
                  left: commentBox.px,
                  top: commentBox.py,
                  width: commentBox.w,
                  height: commentBox.h,
                  padding: COMMENT_PADDING_PT * pageInfo.scale,
                  background: 'rgba(255, 255, 255, 0.75)',
                  boxShadow: `inset 0 0 0 ${pageInfo.scale}px #b81c8c`,
                  cursor: 'grab',
                  touchAction: 'none',
                  userSelect: 'none',
                }}
              >
                {commentBox.lines.map((line, i) => (
                  <div
                    key={i}
                    style={{
                      height: COMMENT_LINE_PT * pageInfo.scale,
                      lineHeight: `${COMMENT_LINE_PT * pageInfo.scale}px`,
                      fontSize: COMMENT_FONT_PT * pageInfo.scale,
                      color: '#b81c8c',
                      fontFamily: 'Helvetica, Arial, sans-serif',
                      whiteSpace: 'pre',
                    }}
                  >
                    {line}
                  </div>
                ))}
                <div
                  data-testid="comment-resize"
                  onPointerDown={handleCommentResizeDown}
                  onPointerMove={handleCommentResizeMove}
                  onPointerUp={() => (commentResizeState.current = null)}
                  title="Drag to change the comment width"
                  style={{
                    position: 'absolute',
                    right: -6,
                    bottom: -6,
                    width: 14,
                    height: 14,
                    borderRadius: '50%',
                    background: '#b91c8c',
                    border: '2px solid white',
                    cursor: 'ew-resize',
                    touchAction: 'none',
                  }}
                />
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
