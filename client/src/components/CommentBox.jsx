import { useRef } from 'react';
import { COMMENT_FONT_PT, COMMENT_LINE_PT, COMMENT_PADDING_PT } from '../lib/comment';

// One comment on the page preview. `rect` is in canvas pixels; displayScale is
// the extra CSS shrink applied to the whole preview on narrow screens.
export default function CommentBox({ rect, empty, width, scale, displayScale, active, onActiveChange, onMove, onResize }) {
  const drag = useRef(null);
  const resize = useRef(null);

  function endDrag() {
    if (!drag.current) return;
    drag.current = null;
    onActiveChange(false);
  }

  return (
    <div
      data-testid="comment-box"
      onPointerDown={(e) => {
        drag.current = { x: e.clientX, y: e.clientY, px: rect.px, py: rect.py };
        e.currentTarget.setPointerCapture(e.pointerId);
        onActiveChange(true);
      }}
      onPointerMove={(e) => {
        const start = drag.current;
        if (!start) return;
        onMove(start.px + (e.clientX - start.x) / displayScale, start.py + (e.clientY - start.y) / displayScale);
      }}
      onPointerUp={endDrag}
      onPointerCancel={endDrag}
      style={{
        position: 'absolute',
        left: rect.px,
        top: rect.py,
        width: rect.w,
        height: rect.h,
        padding: COMMENT_PADDING_PT * scale,
        background: 'rgba(255, 255, 255, 0.75)',
        boxShadow: `inset 0 0 0 ${scale}px #b81c8c${active ? ', 0 0 0 4px rgba(185, 28, 140, 0.28)' : ''}`,
        zIndex: active ? 1 : 'auto',
        cursor: 'grab',
        touchAction: 'none',
        userSelect: 'none',
      }}
    >
      {rect.lines.map((line, i) => (
        <div
          key={i}
          style={{
            height: COMMENT_LINE_PT * scale,
            lineHeight: `${COMMENT_LINE_PT * scale}px`,
            fontSize: COMMENT_FONT_PT * scale,
            color: '#b81c8c',
            fontFamily: 'Helvetica, Arial, sans-serif',
            whiteSpace: 'pre',
            overflow: 'hidden',
            ...(empty && { opacity: 0.55, fontStyle: 'italic' }),
          }}
        >
          {line}
        </div>
      ))}
      <div
        data-testid="comment-resize"
        title="Drag to change the comment width"
        onPointerDown={(e) => {
          e.stopPropagation();
          resize.current = { x: e.clientX, width };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          e.stopPropagation();
          const start = resize.current;
          if (start) onResize(Math.round(start.width + (e.clientX - start.x) / displayScale / scale));
        }}
        onPointerUp={(e) => {
          e.stopPropagation();
          resize.current = null;
        }}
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
  );
}
