import { COMMENT_MAX_LENGTH } from '../lib/comment';

export default function CommentField({ comment, onChange, extra }) {
  return (
    <div className="field">
      <div className="field-label-row">
        <label style={{ margin: 0 }}>Comment (optional)</label>
        {extra}
      </div>
      <textarea
        rows={3}
        maxLength={COMMENT_MAX_LENGTH}
        value={comment.text}
        placeholder="Stamped in its own box on the page"
        onChange={(e) => {
          const text = e.target.value;
          // Clearing the text forgets the spot, so a new comment starts on the page in view.
          onChange({ ...comment, text, position: text.trim() ? comment.position : null });
        }}
      />
    </div>
  );
}
