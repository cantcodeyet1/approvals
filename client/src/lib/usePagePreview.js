import { useState } from 'react';

// Preview state shared by the stamp positioner and the comment list: which page
// is in view, and which comment is being worked on.
export default function usePagePreview() {
  const [page, setPage] = useState(0); // 0-based
  const [pageCount, setPageCount] = useState(null);
  const [activeCommentId, setActiveCommentId] = useState(null);
  return { page, setPage, pageCount, setPageCount, activeCommentId, setActiveCommentId };
}
