import { useEffect, useMemo, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { api, downloadUrl, downloadHref } from '../lib/api';
import StatusPill from '../components/StatusPill.jsx';
import { DownloadIcon, TrashIcon, FileIcon } from '../components/icons.jsx';
import SkeletonRows from '../components/SkeletonRows.jsx';
import ConfirmDialog from '../components/ConfirmDialog.jsx';
import SendEmailDialog from '../components/SendEmailDialog.jsx';
import Select from '../components/Select.jsx';
import { formatDate, formatDateTime, greeting } from '../lib/format';

const FILTERS = [
  { value: 'all', label: 'All' },
  { value: 'pending', label: 'Waiting for approval' },
  { value: 'approved', label: 'Approved' },
];

// The last list is kept in memory and in localStorage, so coming back to the
// dashboard — or refreshing the page — shows it straight away while a fresh
// copy loads, instead of a loading skeleton.
const CACHE_KEY = 'approvals.invoices';
let cachedInvoices = readStoredInvoices();

function readStoredInvoices() {
  try {
    const stored = JSON.parse(localStorage.getItem(CACHE_KEY));
    return Array.isArray(stored) ? stored : null;
  } catch {
    return null;
  }
}

function storeInvoices(invoices) {
  cachedInvoices = invoices;
  try {
    localStorage.setItem(CACHE_KEY, JSON.stringify(invoices));
  } catch {
    // Storage full or blocked: the in-memory copy still works for this visit.
  }
}

export default function Dashboard() {
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();
  const [invoices, setInvoices] = useState(() => cachedInvoices || []);
  // The URL is the source of truth for which tab is selected — not a
  // separate piece of state — so a tab click and a link like
  // /?filter=approved (from the History nav item) can never drift apart.
  const rawFilter = searchParams.get('filter');
  const filter = rawFilter === 'approved' || rawFilter === 'pending' ? rawFilter : 'all';
  function setFilter(value) {
    setSearchParams(value === 'all' ? {} : { filter: value }, { replace: true });
  }
  const [projectFilter, setProjectFilter] = useState('all');
  const [signedDateFilter, setSignedDateFilter] = useState('');
  const [selected, setSelected] = useState(() => new Set());
  const [uploading, setUploading] = useState(false);
  const [error, setError] = useState(null);
  const [loading, setLoading] = useState(!cachedInvoices);

  function refresh() {
    return api
      .listInvoices()
      .then(setInvoices)
      .catch((err) => setError(err.message))
      .finally(() => setLoading(false));
  }

  useEffect(() => {
    refresh();
  }, []);

  useEffect(() => {
    if (!loading && !error) storeInvoices(invoices);
  }, [invoices, loading, error]);

  async function handleLoadDocuments(fileList) {
    setError(null);
    setUploading(true);
    try {
      const newIds = [];
      for (const file of Array.from(fileList)) {
        const invoice = await api.uploadPending(file);
        newIds.push(invoice.id);
      }
      navigate(`/sign?ids=${newIds.join(',')}`);
    } catch (err) {
      setError(err.message);
      setUploading(false);
    }
  }

  const [confirmDelete, setConfirmDelete] = useState(null);

  function requestDiscard(e, invoice) {
    e.stopPropagation();
    setConfirmDelete({
      ids: [invoice.id],
      label: `"${(invoice.original_filename || 'Untitled document').replace(/\.pdf$/i, '')}"`,
    });
  }

  function requestBulkDelete(ids) {
    if (ids.length === 0) return;
    setConfirmDelete({ ids, label: `${ids.length} document${ids.length === 1 ? '' : 's'}` });
  }

  async function confirmDiscard() {
    const ids = confirmDelete.ids;
    setConfirmDelete(null);
    setInvoices((prev) => prev.filter((inv) => !ids.includes(inv.id)));
    setSelected((prev) => {
      const next = new Set(prev);
      ids.forEach((id) => next.delete(id));
      return next;
    });
    try {
      await Promise.all(ids.map((id) => api.deleteInvoice(id)));
    } catch (err) {
      setError(err.message);
      refresh();
    }
  }

  const [emailDialogIds, setEmailDialogIds] = useState(null);

  function toggleSelected(e, id) {
    e.stopPropagation();
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const projects = useMemo(
    () => [...new Set(invoices.filter((inv) => inv.project).map((inv) => inv.project))].sort(),
    [invoices]
  );

  const visibleInvoices = invoices
    .filter((inv) => filter === 'all' || inv.status === filter)
    .filter((inv) => projectFilter === 'all' || inv.project === projectFilter)
    .filter((inv) => !signedDateFilter || inv.signed_at?.slice(0, 10) === signedDateFilter);

  const allVisibleSelected = visibleInvoices.length > 0 && visibleInvoices.every((inv) => selected.has(inv.id));

  function toggleSelectAll() {
    setSelected((prev) => {
      if (allVisibleSelected) {
        const next = new Set(prev);
        visibleInvoices.forEach((inv) => next.delete(inv.id));
        return next;
      }
      const next = new Set(prev);
      visibleInvoices.forEach((inv) => next.add(inv.id));
      return next;
    });
  }

  const selectedApproved = [...selected].filter((id) => invoices.find((inv) => inv.id === id)?.status === 'approved');
  const selectedPending = [...selected].filter((id) => invoices.find((inv) => inv.id === id)?.status === 'pending');
  const pendingCount = invoices.filter((inv) => inv.status === 'pending').length;
  const approvedCount = invoices.filter((inv) => inv.status === 'approved').length;

  return (
    <div>
      <div className="page-header">
        <div>
          <h1>{greeting()}, Kuhle</h1>
          <p className="subtitle">
            {pendingCount === 0 ? 'Nothing is waiting for you right now.' : `${pendingCount} document${pendingCount === 1 ? ' is' : 's are'} waiting for you.`}
          </p>
        </div>
        {invoices.length > 0 && (
          <div className="stat-strip">
            <div className="stat-chip">
              <span className="stat-v">{pendingCount}</span>
              <span className="stat-l">Waiting</span>
            </div>
            <div className="stat-chip">
              <span className="stat-v">{approvedCount}</span>
              <span className="stat-l">Approved</span>
            </div>
          </div>
        )}
      </div>

      {error && <div className="error-banner">{error}</div>}

      <div style={{ marginBottom: 24 }}>
        <label className="btn btn-primary" style={{ width: 'fit-content', cursor: uploading ? 'not-allowed' : 'pointer' }}>
          {uploading ? 'Uploading…' : 'Upload documents'}
          <input
            type="file"
            accept="application/pdf"
            multiple
            disabled={uploading}
            onChange={(e) => e.target.files.length && handleLoadDocuments(e.target.files)}
            style={{ display: 'none' }}
          />
        </label>
        <p className="helper-text" style={{ marginTop: 10, marginBottom: 0 }}>
          They'll wait for approval until you sign them.
        </p>
      </div>

      <div style={{ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', flexWrap: 'wrap', gap: 12, marginBottom: 16 }}>
        <div className="tabs-underline">
          {FILTERS.map((f) => (
            <button key={f.value} className={filter === f.value ? 'active' : ''} onClick={() => setFilter(f.value)} type="button">
              {f.label}
            </button>
          ))}
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <div style={{ width: 180, flexShrink: 0 }}>
            <Select
              value={projectFilter}
              onChange={setProjectFilter}
              options={[{ value: 'all', label: 'All projects' }, ...projects.map((p) => ({ value: p, label: p }))]}
            />
          </div>
          <input
            type="date"
            value={signedDateFilter}
            onChange={(e) => setSignedDateFilter(e.target.value)}
            title="Filter by signed date"
            style={{ width: 'auto' }}
          />
          {signedDateFilter && (
            <button className="btn-ghost" type="button" onClick={() => setSignedDateFilter('')}>
              Clear date
            </button>
          )}
        </div>
      </div>

      {(selectedPending.length > 0 || selectedApproved.length > 0) && (
        <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', marginBottom: 16 }}>
          {selectedPending.length > 0 && (
            <div className="selection-pill">
              <span>{selectedPending.length} selected</span>
              <button onClick={() => navigate(`/sign?ids=${selectedPending.join(',')}`)}>Sign →</button>
              <span className="pill-divider" />
              <button className="danger-link" onClick={() => requestBulkDelete(selectedPending)}>
                Delete →
              </button>
            </div>
          )}
          {selectedApproved.length > 0 && (
            <div className="selection-pill">
              <span>{selectedApproved.length} selected</span>
              <a href={downloadHref(selectedApproved)}>Download →</a>
              <button onClick={() => setEmailDialogIds(selectedApproved)}>Send via email →</button>
              <span className="pill-divider" />
              <button className="danger-link" onClick={() => requestBulkDelete(selectedApproved)}>
                Delete →
              </button>
            </div>
          )}
        </div>
      )}

      {loading ? (
        <SkeletonRows />
      ) : visibleInvoices.length === 0 ? (
        <div className="card empty-state">Nothing here yet.</div>
      ) : (
        <>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: 'var(--text-muted)', marginBottom: 10, cursor: 'pointer', width: 'fit-content' }}>
            <input type="checkbox" checked={allVisibleSelected} onChange={toggleSelectAll} style={{ width: 'auto' }} />
            Select all
          </label>
          <div className="doc-table">
            <div className="doc-table-head">
              <div></div>
              <div>Document</div>
              <div>Project</div>
              <div>Date</div>
              <div style={{ textAlign: 'right' }}>Status</div>
            </div>
            {visibleInvoices.map((inv) => {
              const pending = inv.status === 'pending';
              const title = (inv.original_filename || 'Untitled document').replace(/\.pdf$/i, '');
              return (
                <div
                  className="doc-row"
                  key={inv.id}
                  onClick={() => navigate(pending ? `/sign?ids=${inv.id}` : `/invoice/${inv.id}`)}
                >
                  <input
                    type="checkbox"
                    checked={selected.has(inv.id)}
                    onChange={(e) => toggleSelected(e, inv.id)}
                    onClick={(e) => e.stopPropagation()}
                    style={{ width: 'auto', flexShrink: 0 }}
                  />
                  <div className="doc-cell-main">
                    <div className="doc-icon">
                      <FileIcon size={15} />
                    </div>
                    <div className="doc-text">
                      <div className="doc-title">{title}</div>
                      <div className="doc-sub">{pending ? `Loaded ${formatDateTime(inv.created_at)}` : `Signed ${formatDateTime(inv.signed_at)}`}</div>
                      {!pending && (
                        <div className="doc-meta-mobile">
                          {inv.project}
                          {inv.item_description ? ` · ${inv.item_description}` : ''}
                        </div>
                      )}
                    </div>
                  </div>
                  <div className="doc-col-project">
                    {pending ? '—' : inv.project}
                    {!pending && inv.item_description ? ` · ${inv.item_description}` : ''}
                  </div>
                  <div className="doc-col-date">{formatDate(pending ? inv.created_at : inv.signed_at)}</div>
                  <div className="doc-col-status">
                    <button className="btn-icon danger" onClick={(e) => requestDiscard(e, inv)} title="Discard" aria-label="Discard">
                      <TrashIcon />
                    </button>
                    {!pending && (
                      <a
                        className="btn-icon"
                        href={downloadUrl(inv.id, 'stamped')}
                        title="Download"
                        aria-label="Download"
                        onClick={(e) => e.stopPropagation()}
                      >
                        <DownloadIcon />
                      </a>
                    )}
                    <StatusPill status={pending ? 'pending' : 'approved'} />
                  </div>
                </div>
              );
            })}
          </div>
        </>
      )}

      <ConfirmDialog
        open={!!confirmDelete}
        title={confirmDelete && confirmDelete.ids.length > 1 ? 'Discard these documents?' : 'Discard this document?'}
        message={`${confirmDelete ? confirmDelete.label : ''} will be permanently removed. This can't be undone.`}
        confirmLabel="Discard"
        danger
        onConfirm={confirmDiscard}
        onCancel={() => setConfirmDelete(null)}
      />

      <SendEmailDialog
        open={!!emailDialogIds}
        invoiceIds={emailDialogIds || []}
        invoices={invoices}
        onClose={() => setEmailDialogIds(null)}
      />
    </div>
  );
}
