import { useEffect, useRef, useState, useCallback } from 'react';
import { pdfjsLib } from '../lib/pdfjs';
import Spinner from './Spinner.jsx';
import CommentBox from './CommentBox.jsx';
import {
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

const clamp = (v, min, max) => Math.min(Math.max(v, min), Math.max(max, min));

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
// rather than always in a fixed corner. `avoid` lists other boxes to keep clear of.
function findEmptySpot(canvas, boxW, boxH, marginPx, avoid = []) {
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
  const clear = candidates.filter((c) => !avoid.some((other) => overlaps({ ...c, w: boxW, h: boxH }, other)));
  if (clear.length > 0) candidates = clear;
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
  allPages = false,
  comments,
  onCommentsChange,
  preview,
}) {
  const canvasRef = useRef(null);
  const outerRef = useRef(null);
  const dragState = useRef(null);
  const resizeState = useRef(null);
  const pdfRef = useRef(null);
  const { page: pageIndex, setPage, pageCount, setPageCount, activeCommentId, setActiveCommentId } = preview;
  // { file, pageIndex, scale, pageWidthPt, pageHeightPt, canvasW, canvasH } of what's on the canvas
  const [pageInfo, setPageInfo] = useState(null);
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

  // False while the canvas still shows a different page or document.
  const ready = Boolean(pageInfo && !loading && pageInfo.file === file && pageInfo.pageIndex === pageIndex);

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
    setPage(0);
    setPageCount(null);
  }, [file]);

  // Render the current page to canvas whenever the file or selected page changes
  useEffect(() => {
    if (!file) return;
    let cancelled = false;
    let renderTask = null;
    setLoading(true);
    setError(null);

    (async () => {
      try {
        let pdf = pdfRef.current?.file === file ? pdfRef.current.pdf : null;
        if (!pdf) {
          const arrayBuffer = await file.arrayBuffer();
          pdf = await pdfjsLib.getDocument({
            data: arrayBuffer,
            cMapUrl: '/pdfjs/cmaps/',
            cMapPacked: true,
            standardFontDataUrl: '/pdfjs/standard_fonts/',
          }).promise;
          pdfRef.current = { file, pdf };
        }
        if (cancelled) return;
        setPageCount(pdf.numPages);
        if (pageIndex >= pdf.numPages) {
          setPage(pdf.numPages - 1);
          return;
        }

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
        renderTask = page.render({ canvasContext: ctx, viewport });
        await renderTask.promise;

        if (cancelled) return;
        setPageInfo({ file, pageIndex, scale, pageWidthPt, pageHeightPt, canvasW: viewport.width, canvasH: viewport.height });
      } catch (err) {
        if (!cancelled) setError('Could not preview this PDF for positioning. It will still upload normally.');
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();

    return () => {
      cancelled = true;
      // pdf.js refuses to start a new render on a canvas that's still busy.
      renderTask?.cancel();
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

  const toPosition = (px, py) => ({
    xPt: px / pageInfo.scale,
    yPt: pageInfo.pageHeightPt - py / pageInfo.scale,
    page: pageIndex,
  });

  const toPixels = (position) => ({
    px: position.xPt * pageInfo.scale,
    py: (pageInfo.pageHeightPt - position.yPt) * pageInfo.scale,
  });

  // A position can point past the end of a shorter document (shared across a
  // batch); the server stamps it on the last page, so preview it there too.
  const pageOf = (position) => (pageCount ? Math.min(position.page, pageCount - 1) : position.page);
  const stampPage = value ? pageOf(value) : null;
  const stampElsewhere = Boolean(value) && !allPages && stampPage !== pageIndex;

  function stampRect() {
    if (!ready || !value || stampElsewhere) return null;
    return { ...toPixels(value), w: boxSizePt.width * pageInfo.scale, h: boxSizePt.height * pageInfo.scale };
  }

  const commentWidthPx = (comment) => Math.min(comment.width, pageInfo.pageWidthPt) * pageInfo.scale;
  const commentHeightPx = (lineCount) => (lineCount * COMMENT_LINE_PT + COMMENT_PADDING_PT * 2) * pageInfo.scale;

  // A comment box in canvas pixels, clamped the same way the server clamps it.
  function commentRect(comment) {
    if (!ready || !comment.position || pageOf(comment.position) !== pageIndex) return null;
    const widthPt = Math.min(comment.width, pageInfo.pageWidthPt);
    const wrapped = comment.text.trim() ? wrapComment(comment.text, widthPt) : ['Type your comment'];
    const w = commentWidthPx(comment);
    const h = commentHeightPx(wrapped.length);
    const { px, py } = toPixels(comment.position);
    return { px: clamp(px, 0, pageInfo.canvasW - w), py: clamp(py, 0, pageInfo.canvasH - h), w, h, lines: wrapped };
  }

  // Puts the stamp in the emptiest spot of the page in view.
  async function placeStamp() {
    const size = await measureBox();
    setBoxSizePt(size);

    const best = findEmptySpot(
      canvasRef.current,
      size.width * pageInfo.scale,
      size.height * pageInfo.scale,
      MARGIN_PT * pageInfo.scale,
      comments.map(commentRect).filter(Boolean)
    );
    onChange(toPosition(best.px, best.py));
  }

  // The stamp is placed once; after that it stays put while you browse pages.
  useEffect(() => {
    if (ready && !value) placeStamp();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, !value]);

  // New comments land on the page in view, clear of the stamp and each other.
  const hasUnplaced = comments.some((c) => !c.position);
  useEffect(() => {
    if (!ready || !hasUnplaced) return;
    const reserved = commentHeightPx(COMMENT_PLACEMENT_LINES);
    const taken = [stampRect(), ...comments.map(commentRect)].filter(Boolean).map((r) => ({ ...r, h: Math.max(r.h, reserved) }));
    onCommentsChange(
      comments.map((comment) => {
        if (comment.position) return comment;
        const w = commentWidthPx(comment);
        const best = findEmptySpot(canvasRef.current, w, reserved, MARGIN_PT * pageInfo.scale, taken);
        taken.push({ px: best.px, py: best.py, w, h: reserved });
        return { ...comment, position: toPosition(best.px, best.py) };
      })
    );
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, hasUnplaced]);

  const updateComment = (id, patch) => onCommentsChange(comments.map((c) => (c.id === id ? { ...c, ...patch } : c)));

  function handlePointerDown(e) {
    const rect = stampRect();
    if (!rect) return;
    dragState.current = {
      startClientX: e.clientX,
      startClientY: e.clientY,
      startPx: rect.px,
      startPy: rect.py,
    };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function handlePointerMove(e) {
    const rect = stampRect();
    if (!dragState.current || !rect) return;
    // Pointer coordinates are in real (post-scale) screen pixels; our stored
    // positions are in native (pre-scale) canvas pixels — convert.
    const dx = (e.clientX - dragState.current.startClientX) / displayScale;
    const dy = (e.clientY - dragState.current.startClientY) / displayScale;
    const px = clamp(dragState.current.startPx + dx, 0, pageInfo.canvasW - rect.w);
    const py = clamp(dragState.current.startPy + dy, 0, pageInfo.canvasH - rect.h);
    onChange(toPosition(px, py));
  }

  function handlePointerUp() {
    dragState.current = null;
  }

  function handleResizeDown(e) {
    e.stopPropagation();
    resizeState.current = { startClientX: e.clientX, startWidth: sigWidthPt };
    e.currentTarget.setPointerCapture(e.pointerId);
  }

  function handleResizeMove(e) {
    if (!resizeState.current || !pageInfo || !onResizeSignature) return;
    e.stopPropagation();
    const dx = (e.clientX - resizeState.current.startClientX) / displayScale / pageInfo.scale;
    onResizeSignature(clamp(Math.round(resizeState.current.startWidth + dx), 40, 220));
  }

  function handleResizeUp() {
    resizeState.current = null;
  }

  const stamp = stampRect();

  return (
    <div className="field">
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', flexWrap: 'wrap', gap: 8 }}>
        <label style={{ margin: 0 }}>Position the approval stamp</label>
        {pageCount > 1 && (
          <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
            <button type="button" className="btn-icon" onClick={() => setPage(pageIndex - 1)} disabled={pageIndex === 0} aria-label="Previous page">
              ‹
            </button>
            <span className="helper-text" style={{ margin: 0 }}>
              Page {pageIndex + 1} of {pageCount}
            </span>
            <button
              type="button"
              className="btn-icon"
              onClick={() => setPage(pageIndex + 1)}
              disabled={pageIndex >= pageCount - 1}
              aria-label="Next page"
            >
              ›
            </button>
          </div>
        )}
      </div>
      {stampElsewhere ? (
        <p className="helper-text">
          The stamp is on page {stampPage + 1}.{' '}
          <button type="button" className="link-button" onClick={placeStamp} disabled={!ready}>
            Move it here
          </button>
          {' · '}
          <button type="button" className="link-button" onClick={() => setPage(stampPage)}>
            Go to it
          </button>
        </p>
      ) : (
        <p className="helper-text">Drag the stamp or a comment to move it. Resize from the corner dot.</p>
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
          <div style={{ position: 'absolute', top: 0, left: 0, transform: `scale(${displayScale})`, transformOrigin: 'top left' }}>
            <canvas ref={canvasRef} style={{ display: 'block' }} />
            {loading && (
              <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 8, color: 'var(--text-muted)', fontSize: 13 }}>
                <Spinner size={16} />
                Rendering preview…
              </div>
            )}
            {stamp && (
              <div
                data-testid="stamp-box"
                onPointerDown={handlePointerDown}
                onPointerMove={handlePointerMove}
                onPointerUp={handlePointerUp}
                onPointerCancel={handlePointerUp}
                style={{
                  position: 'absolute',
                  left: stamp.px,
                  top: stamp.py,
                  width: stamp.w,
                  height: stamp.h,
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
            {comments.map((comment) => {
              const rect = commentRect(comment);
              if (!rect) return null;
              return (
                <CommentBox
                  key={comment.id}
                  rect={rect}
                  empty={!comment.text.trim()}
                  width={comment.width}
                  scale={pageInfo.scale}
                  displayScale={displayScale}
                  active={activeCommentId === comment.id}
                  onActiveChange={(on) => setActiveCommentId(on ? comment.id : null)}
                  onMove={(px, py) =>
                    updateComment(comment.id, {
                      position: toPosition(clamp(px, 0, pageInfo.canvasW - rect.w), clamp(py, 0, pageInfo.canvasH - rect.h)),
                    })
                  }
                  onResize={(width) => updateComment(comment.id, { width: clamp(width, COMMENT_MIN_WIDTH_PT, COMMENT_MAX_WIDTH_PT) })}
                />
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}
