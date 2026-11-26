import { useState } from 'react';
import { COMMENT_MAX_LENGTH, newComment } from '../lib/comment';

export default function CommentList({ comments, onChange, preview, linkToggle }) {
  const [addedId, setAddedId] = useState(null);
  const { page, pageCount, setPage, setActiveCommentId } = preview;
  // A comment shared across a batch can point past the end of a shorter document.
  const pageOf = (c) => (pageCount ? Math.min(c.position.page, pageCount - 1) : c.position.page);

  const update = (id, patch) => onChange(comments.map((c) => (c.id === id ? { ...c, ...patch } : c)));

  function add() {
    const comment = newComment();
    setAddedId(comment.id);
    onChange([...comments, comment]);
  }

  return (
    <div className="card">
      <div className="field-label-row" style={{ marginBottom: 12 }}>
        <span className="comment-heading">Comments</span>
        {linkToggle}
      </div>

      {comments.map((comment, i) => (
        <div key={comment.id} className="comment-item">
          <div className="comment-item-head">
            <span>
              Comment {i + 1}
              {comment.position && ` · Page ${pageOf(comment) + 1}`}
            </span>
            <span className="comment-item-actions">
              {comment.position && pageOf(comment) !== page && (
                <button type="button" className="link-button muted" onClick={() => update(comment.id, { position: null })}>
                  Move to page {page + 1}
                </button>
              )}
              <button
                type="button"
                className="link-button muted danger"
                aria-label={`Remove comment ${i + 1}`}
                onClick={() => onChange(comments.filter((c) => c.id !== comment.id))}
              >
                Remove
              </button>
            </span>
          </div>
          <textarea
            rows={2}
            maxLength={COMMENT_MAX_LENGTH}
            value={comment.text}
            placeholder="Type your comment"
            aria-label={`Comment ${i + 1} text`}
            autoFocus={comment.id === addedId}
            onChange={(e) => update(comment.id, { text: e.target.value })}
            onFocus={() => {
              setActiveCommentId(comment.id);
              if (comment.position) setPage(pageOf(comment));
            }}
            onBlur={() => setActiveCommentId(null)}
          />
        </div>
      ))}

      <button type="button" className="btn btn-secondary" onClick={add} style={{ width: '100%' }}>
        + Add comment to page {page + 1}
      </button>
    </div>
  );
}
