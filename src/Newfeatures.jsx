/**
 * NewFeatures.jsx
 * Drop-in additions for the work-management app.
 *
 * CONTAINS:
 *  1.  LeavePage              – Leave / Absence Management (request, approve, calendar)
 *  2.  TaskCommentsPanel      – Task Comments & Activity Feed (thread per task)
 *  3.  TeamDashboardPage      – My Team Dashboard (manager view: hours, tasks, timesheets)
 *  4.  NotificationCenter     – Notification / Reminder System (bell icon + tray)
 *  5.  GanttPage              – Project Gantt / Timeline View (SVG, zoom, today-line)
 */

import { useState, useEffect, useRef, useMemo, useCallback } from 'react';

// ─────────────────────────────────────────────────────────────
// SHARED HELPERS  (mirrors what's already in App.jsx)
// ─────────────────────────────────────────────────────────────
function fmtDate(value) {
  if (!value) return '—';
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}
function localDateStr(date = new Date()) {
  const d = new Date(date);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}
function initials(name) {
  return (name || '?').split(' ').map((w) => w[0]).join('').toUpperCase().slice(0, 2);
}
const roleColors = { Admin: '#3b82f6', Manager: '#a855f7', User: '#22c55e' };
function Avatar({ name, role, size = 32 }) {
  return (
    <div style={{
      width: size, height: size, borderRadius: '50%', display: 'flex', alignItems: 'center',
      justifyContent: 'center', fontSize: size * 0.35, fontWeight: 700, color: '#fff', flexShrink: 0,
      background: `linear-gradient(135deg, ${roleColors[role] || '#3b82f6'}, ${roleColors[role] || '#3b82f6'}bb)`
    }}>{initials(name)}</div>
  );
}
function Badge({ label, type }) {
  return <span className={`badge badge-${type}`}>{label}</span>;
}
const statusMap = {
  Active: 'blue', OnHold: 'amber', Completed: 'green', Cancelled: 'red',
  Todo: 'gray', InProgress: 'blue', Done: 'green', Blocked: 'red',
  Admin: 'purple', Manager: 'cyan', User: 'gray',
  Pending: 'amber', Approved: 'green', Rejected: 'red',
  Annual: 'blue', Sick: 'red', Casual: 'gray', 'Public Holiday': 'purple', Other: 'gray',
};
// Count Mon–Fri only
function businessDays(start, end) {
  let count = 0;
  const cur = new Date(start); cur.setHours(0,0,0,0);
  const fin = new Date(end);   fin.setHours(0,0,0,0);
  while (cur <= fin) {
    const day = cur.getDay();
    if (day !== 0 && day !== 6) count++;
    cur.setDate(cur.getDate() + 1);
  }
  return count;
}

// ─────────────────────────────────────────────────────────────
// 4. NOTIFICATION SYSTEM  (hook + UI component)
// ─────────────────────────────────────────────────────────────
export function useNotifications(user, timesheets = [], leaves = [], tasks = []) {
  const [notifications, setNotifications] = useState([]);
  const seenRef = useRef(new Set());

  const push = useCallback((note) => {
    const key = note.key || note.message;
    if (seenRef.current.has(key)) return;
    seenRef.current.add(key);
    setNotifications((prev) =>
      [{ id: Date.now() + Math.random(), read: false, at: new Date(), ...note }, ...prev].slice(0, 50)
    );
  }, []);

  useEffect(() => {
    if (!user) return;
    const isManager = user.role === 'Admin' || user.role === 'Manager';

    // Manager: pending timesheets
    if (isManager) {
      const pending = timesheets.filter((ts) => ts.status === 'Submitted');
      if (pending.length > 0)
        push({ key: `ts-pending-${pending.length}`, type: 'info',
          message: `${pending.length} timesheet${pending.length > 1 ? 's' : ''} waiting for your review`, link: 'timesheets' });
    }

    // Employee: own timesheet rejected / approved
    timesheets.filter((ts) => ts.userId === user.id && ts.status === 'Rejected').forEach((ts) => {
      push({ key: `ts-rejected-${ts.id}`, type: 'error',
        message: `Your timesheet for ${ts.weekStart} was rejected${ts.rejectedReason ? ': ' + ts.rejectedReason : ''}`, link: 'timesheets' });
    });
    timesheets.filter((ts) => ts.userId === user.id && ts.status === 'Approved').forEach((ts) => {
      push({ key: `ts-approved-${ts.id}`, type: 'success',
        message: `Your timesheet for ${ts.weekStart} was approved`, link: 'timesheets' });
    });

    // Leave status updates (only if leave data is provided)
    if (leaves.length > 0) {
      leaves.filter((l) => l.userId === user.id && ['Approved','Rejected'].includes(l.status)).forEach((l) => {
        push({ key: `leave-${l.id}-${l.status}`, type: l.status === 'Approved' ? 'success' : 'error',
          message: `Your ${l.leaveType} leave (${fmtDate(l.startDate)}) was ${l.status.toLowerCase()}`, link: 'leaves' });
      });
      if (isManager) {
        const pendingLeaves = leaves.filter((l) => l.status === 'Pending');
        if (pendingLeaves.length > 0)
          push({ key: `leave-pending-${pendingLeaves.length}`, type: 'warning',
            message: `${pendingLeaves.length} leave request${pendingLeaves.length > 1 ? 's' : ''} awaiting approval`, link: 'leaves' });
      }
    }

    // Overdue tasks
    const today = localDateStr();
    tasks.filter((t) => t.endDate && t.endDate < today && t.status !== 'Done' && t.status !== 'Cancelled').slice(0, 3).forEach((t) => {
      push({ key: `task-overdue-${t.id}`, type: 'warning',
        message: `Task "${t.name}" is overdue (due ${fmtDate(t.endDate)})`, link: 'tasks' });
    });

    // Friday timesheet reminder
    if (new Date().getDay() === 5) {
      const submitted = timesheets.some((ts) => {
        const diff = Math.abs((new Date() - new Date(ts.weekStart)) / (1000 * 60 * 60 * 24));
        return ts.userId === user.id && ts.status !== 'Draft' && diff < 7;
      });
      if (!submitted)
        push({ key: 'ts-reminder-friday', type: 'info',
          message: 'Reminder: Submit your timesheet before end of day today', link: 'timesheets' });
    }
  }, [user, timesheets, leaves, tasks, push]);

  const markRead  = useCallback((id) => setNotifications((p) => p.map((n) => n.id === id ? { ...n, read: true } : n)), []);
  const clearAll  = useCallback(() => { setNotifications([]); seenRef.current.clear(); }, []);

  return { notifications, addNotification: push, markRead, clearAll };
}

export function NotificationCenter({ notifications = [], markRead, clearAll, onNavigate }) {
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const unread = notifications.filter((n) => !n.read).length;

  useEffect(() => {
    const h = (e) => { if (ref.current && !ref.current.contains(e.target)) setOpen(false); };
    document.addEventListener('mousedown', h);
    return () => document.removeEventListener('mousedown', h);
  }, []);

  const typeIcon = (type) => {
    const icons = { success: '✓', error: '✕', warning: '⚠', info: 'ℹ' };
    const clr   = { success: 'var(--green)', error: 'var(--red)', warning: 'var(--amber)', info: 'var(--accent)' };
    return <span style={{ color: clr[type] || 'var(--accent)', fontWeight: 700, fontSize: 13 }}>{icons[type] || 'ℹ'}</span>;
  };

  return (
    <div ref={ref} style={{ position: 'relative' }}>
      {/* Bell */}
      <button onClick={() => setOpen((v) => !v)} title="Notifications" style={{
        position: 'relative', background: open ? 'var(--surface2)' : 'transparent',
        border: '1px solid var(--border)', borderRadius: 8, padding: '6px 10px',
        cursor: 'pointer', color: 'var(--text)', display: 'flex', alignItems: 'center',
        fontSize: 18, lineHeight: 1,
      }}>
        <span className="icon-shake">🔔</span>
        {unread > 0 && (
          <span style={{
            position: 'absolute', top: -4, right: -4, background: 'var(--red)', color: '#fff',
            fontSize: 10, fontWeight: 700, padding: '1px 5px', borderRadius: 10, minWidth: 16, textAlign: 'center',
          }}>{unread > 9 ? '9+' : unread}</span>
        )}
      </button>

      {/* Tray */}
      {open && (
        <div className="notif-tray" style={{
          position: 'absolute', top: 'calc(100% + 8px)', right: 0, zIndex: 200, width: 360,
          background: 'var(--surface)', border: '1px solid var(--border)',
          borderRadius: 12, boxShadow: '0 8px 32px rgba(0,0,0,0.35)', overflow: 'hidden',
        }}>
          <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span style={{ fontWeight: 700, fontSize: 14 }}>
              Notifications {unread > 0 && <span style={{ color: 'var(--accent)', fontSize: 12 }}>({unread} new)</span>}
            </span>
            {notifications.length > 0 && (
              <button onClick={clearAll} style={{ background: 'none', border: 'none', color: 'var(--muted)', fontSize: 12, cursor: 'pointer' }}>Clear all</button>
            )}
          </div>
          <div style={{ maxHeight: 380, overflowY: 'auto' }}>
            {notifications.length === 0 ? (
              <div style={{ padding: 32, textAlign: 'center', color: 'var(--muted)', fontSize: 13 }}>
                <div style={{ fontSize: 28, marginBottom: 8 }}>🎉</div>
                You're all caught up!
              </div>
            ) : notifications.map((n) => (
              <div key={n.id} onClick={() => { markRead(n.id); if (n.link && onNavigate) { onNavigate(n.link); setOpen(false); } }}
                style={{
                  padding: '10px 16px', borderBottom: '1px solid var(--border)',
                  background: n.read ? 'transparent' : 'rgba(59,130,246,0.06)',
                  cursor: n.link ? 'pointer' : 'default',
                  display: 'flex', gap: 10, alignItems: 'flex-start',
                }}>
                <div style={{ marginTop: 2 }}>{typeIcon(n.type)}</div>
                <div style={{ flex: 1 }}>
                  <div style={{ fontSize: 13, lineHeight: 1.4, color: n.read ? 'var(--muted)' : 'var(--text)' }}>{n.message}</div>
                  <div style={{ fontSize: 11, color: 'var(--muted)', marginTop: 3 }}>
                    {new Date(n.at).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' })}
                    {n.link && <span style={{ color: 'var(--accent)', marginLeft: 6 }}>→ {n.link}</span>}
                  </div>
                </div>
                {!n.read && <div style={{ width: 7, height: 7, borderRadius: '50%', background: 'var(--accent)', marginTop: 5, flexShrink: 0 }} />}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

// ─────────────────────────────────────────────────────────────
// 4b. NOTIFICATION ALERTS  (sound + bottom-right toast + native OS popup)
// ─────────────────────────────────────────────────────────────

// Short, pleasant two-tone "ding" generated on the fly via WebAudio —
// no audio file/asset needed, works the instant the page loads.
function playNotificationSound() {
  try {
    const Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx) return;
    const ctx = new Ctx();
    const now = ctx.currentTime;

    const tone = (freq, start, dur, peak = 0.22) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(freq, now + start);
      gain.gain.setValueAtTime(0, now + start);
      gain.gain.linearRampToValueAtTime(peak, now + start + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, now + start + dur);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + start);
      osc.stop(now + start + dur + 0.02);
    };

    // Two-note chime: higher note first, then a lower confirming note.
    tone(880, 0, 0.16);
    tone(660, 0.13, 0.22);

    // Close the context shortly after to free resources.
    setTimeout(() => ctx.close().catch(() => {}), 600);
  } catch {
    // Audio can fail silently (autoplay restrictions, etc.) — never block on it.
  }
}

// Ask the browser for permission to show native OS notifications.
// Safe to call repeatedly; browsers no-op if already granted/denied.
export function requestDesktopNotificationPermission() {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission === 'default') {
    Notification.requestPermission().catch(() => {});
  }
}

function fireDesktopNotification(note) {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;
  try {
    const n = new Notification('Clove', {
      body: note.message,
      icon: '/logo.svg',
      tag: String(note.id),
      silent: true, // we already play our own chime — avoid double sound
    });
    n.onclick = () => {
      window.focus();
      n.close();
      if (note.onActivate) note.onActivate();
    };
    // Auto-dismiss after 8s so they don't pile up in the OS tray.
    setTimeout(() => n.close(), 8000);
  } catch {
    // Some platforms throw if permission/state is inconsistent — ignore.
  }
}

const TOAST_TYPE_STYLES = {
  success: { accent: 'var(--green, #22c55e)', icon: '✓' },
  error:   { accent: 'var(--red, #ef4444)',   icon: '✕' },
  warning: { accent: 'var(--amber, #f59e0b)', icon: '⚠' },
  info:    { accent: 'var(--accent, #3b82f6)', icon: 'ℹ' },
};

/**
 * Watches the notifications array for new (unseen) entries and, for each one:
 *  - plays a short chime
 *  - shows a Windows-style toast popup in the bottom-right corner
 *  - fires a native OS notification (if permission granted) for background tabs
 *
 * Mount this once near the top of the authenticated app, alongside
 * useNotifications(...). Pass it the same merged notifications list that
 * feeds the NotificationCenter bell tray.
 */
export function useNotificationAlerts(notifications = [], { onNavigate, enabled = true } = {}) {
  const [toasts, setToasts] = useState([]);
  const seenIds = useRef(new Set());
  const firstRun = useRef(true);

  useEffect(() => {
    requestDesktopNotificationPermission();
  }, []);

  useEffect(() => {
    if (!enabled) return;

    // On first mount, mark everything already present as "seen" so we don't
    // blast sounds/popups for the user's entire notification backlog.
    if (firstRun.current) {
      notifications.forEach((n) => seenIds.current.add(n.id));
      firstRun.current = false;
      return;
    }

    const fresh = notifications.filter((n) => !seenIds.current.has(n.id));
    if (fresh.length === 0) return;
    fresh.forEach((n) => seenIds.current.add(n.id));

    // Cap how many trigger sound/popup/native at once (e.g. right after a
    // bulk refresh) so the user isn't bombarded.
    fresh.slice(0, 4).forEach((n) => {
      playNotificationSound();
      fireDesktopNotification({ ...n, onActivate: () => onNavigate && n.link && onNavigate(n.link) });
    });

    setToasts((prev) => [
      ...fresh.map((n) => ({ ...n, toastId: `${n.id}-${Date.now()}-${Math.random()}` })),
      ...prev,
    ].slice(0, 5));
  }, [notifications, enabled, onNavigate]);

  const dismissToast = useCallback((toastId) => {
    setToasts((prev) => prev.filter((t) => t.toastId !== toastId));
  }, []);

  return { toasts, dismissToast };
}

/**
 * Bottom-right stack of Windows-style toast popups. Each toast auto-dismisses
 * after a few seconds and slides/fades out; clicking it navigates (like the
 * bell tray) and clicking the × dismisses immediately.
 */
export function ToastPopupStack({ toasts = [], onDismiss, onNavigate, markRead, durationMs = 6000 }) {
  useEffect(() => {
    if (toasts.length === 0) return;
    const timers = toasts.map((t) =>
      setTimeout(() => onDismiss(t.toastId), durationMs)
    );
    return () => timers.forEach(clearTimeout);
  }, [toasts, onDismiss, durationMs]);

  if (toasts.length === 0) return null;

  return (
    <div
      className="toast-stack"
      style={{
        position: 'fixed', bottom: 20, right: 20, zIndex: 9999,
        display: 'flex', flexDirection: 'column', gap: 10,
        width: 340, pointerEvents: 'none',
      }}
    >
      {toasts.map((t) => {
        const style = TOAST_TYPE_STYLES[t.type] || TOAST_TYPE_STYLES.info;
        return (
          <div
            key={t.toastId}
            onClick={() => {
              if (markRead) markRead(t.id);
              if (t.link && onNavigate) onNavigate(t.link);
              onDismiss(t.toastId);
            }}
            style={{
              pointerEvents: 'auto',
              background: 'var(--surface, #1c1f2b)',
              border: '1px solid var(--border, rgba(255,255,255,0.1))',
              borderLeft: `4px solid ${style.accent}`,
              borderRadius: 10,
              boxShadow: '0 10px 30px rgba(0,0,0,0.45)',
              padding: '12px 14px',
              display: 'flex',
              gap: 10,
              alignItems: 'flex-start',
              cursor: t.link ? 'pointer' : 'default',
              animation: 'clove-toast-in 0.25s ease-out',
            }}
          >
            <div style={{ fontSize: 15, fontWeight: 700, color: style.accent, marginTop: 1 }}>{style.icon}</div>
            <div style={{ flex: 1, minWidth: 0 }}>
              <div style={{ fontSize: 12.5, fontWeight: 700, color: 'var(--text, #fff)', marginBottom: 2 }}>
                Notification
              </div>
              <div style={{ fontSize: 12.5, lineHeight: 1.4, color: 'var(--text, #e5e7eb)' }}>{t.message}</div>
            </div>
            <button
              onClick={(e) => { e.stopPropagation(); onDismiss(t.toastId); }}
              title="Dismiss"
              style={{
                background: 'none', border: 'none', cursor: 'pointer',
                color: 'var(--muted, #9ca3af)', fontSize: 13, lineHeight: 1,
                padding: 2, flexShrink: 0,
              }}
            >✕</button>
          </div>
        );
      })}
      <style>{`
        @keyframes clove-toast-in {
          from { opacity: 0; transform: translateX(24px); }
          to   { opacity: 1; transform: translateX(0); }
        }
      `}</style>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────
// 1. LEAVE / ABSENCE MANAGEMENT
// ─────────────────────────────────────────────────────────────
const LEAVE_TYPES = ['Annual', 'Sick', 'Casual', 'Public Holiday', 'Other'];

export function LeavePage({ user, users, leaves, refresh, showToast, isManager }) {
  const [tab, setTab] = useState('my');
  const [showModal, setShowModal] = useState(false);
  const [reviewModal, setReviewModal] = useState(null);

  const myLeaves   = useMemo(() => leaves.filter((l) => l.userId === user.id).sort((a, b) => new Date(b.startDate) - new Date(a.startDate)), [leaves, user.id]);
  const teamLeaves = useMemo(() => leaves.filter((l) => l.userId !== user.id).sort((a, b) => new Date(b.startDate) - new Date(a.startDate)), [leaves, user.id]);
  const pendingCount = teamLeaves.filter((l) => l.status === 'Pending').length;

  const cancelLeave = async (id) => {
    if (!window.confirm('Cancel this leave request?')) return;
    try { await window._DB?.table('pp_leaves').update(id, { status: 'Cancelled' }); showToast('Leave cancelled'); refresh(); }
    catch { showToast('Failed to cancel', 'error'); }
  };

  const statusColor = (s) => ({ Pending: 'amber', Approved: 'green', Rejected: 'red', Cancelled: 'gray' })[s] || 'gray';

  return (
    <>
      <div className="page-header flex justify-between items-center">
        <div><h2>Leave & Absence</h2><p>Request time off and manage approvals</p></div>
        <button className="btn btn-primary" onClick={() => setShowModal(true)}>+ Request Leave</button>
      </div>

      {/* Tabs */}
      <div style={{ display: 'flex', gap: 4, marginBottom: 16, borderBottom: '1px solid var(--border)' }}>
        {[
          ['my', 'My Requests'],
          ...(isManager ? [['team', `Team Requests${pendingCount > 0 ? ` (${pendingCount})` : ''}`]] : []),
          ['calendar', 'Calendar'],
        ].map(([id, label]) => (
          <button key={id} onClick={() => setTab(id)} style={{
            padding: '10px 18px', background: 'none', border: 'none', cursor: 'pointer',
            fontWeight: 600, fontSize: 13, fontFamily: 'var(--font-display)',
            color: tab === id ? 'var(--accent2)' : 'var(--muted)',
            borderBottom: tab === id ? '2px solid var(--accent)' : '2px solid transparent',
          }}>{label}</button>
        ))}
      </div>

      {/* My Requests */}
      {tab === 'my' && (
        <div className="panel">
          <div className="table-wrap">
            <table>
              <thead><tr><th>Type</th><th>From</th><th>To</th><th>Days</th><th>Reason</th><th>Status</th><th>Actions</th></tr></thead>
              <tbody>
                {myLeaves.length ? myLeaves.map((l) => (
                  <tr key={l.id}>
                    <td><Badge label={l.leaveType} type={statusMap[l.leaveType] || 'gray'} /></td>
                    <td style={{ fontFamily: 'var(--font-mono)' }}>{fmtDate(l.startDate)}</td>
                    <td style={{ fontFamily: 'var(--font-mono)' }}>{fmtDate(l.endDate)}</td>
                    <td style={{ fontFamily: 'var(--font-mono)' }}>{l.totalDays}d</td>
                    <td className="text-muted">{(l.reason || '—').slice(0, 50)}</td>
                    <td><Badge label={l.status} type={statusColor(l.status)} /></td>
                    <td>
                      {l.status === 'Pending' && <button className="btn btn-danger btn-sm" onClick={() => cancelLeave(l.id)}>Cancel</button>}
                      {l.status === 'Rejected' && l.rejectedReason && (
                        <span style={{ fontSize: 11, color: 'var(--red)', cursor: 'help' }} title={l.rejectedReason}>Reason ℹ</span>
                      )}
                    </td>
                  </tr>
                )) : <tr><td colSpan={7}><div className="empty-state"><p>No leave requests yet. Click "+ Request Leave" to get started.</p></div></td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Team Requests */}
      {tab === 'team' && isManager && (
        <div className="panel">
          <div className="table-wrap">
            <table>
              <thead><tr><th>Employee</th><th>Type</th><th>From</th><th>To</th><th>Days</th><th>Reason</th><th>Status</th><th>Actions</th></tr></thead>
              <tbody>
                {teamLeaves.length ? teamLeaves.map((l) => {
                  const emp = users.find((u) => u.id === l.userId);
                  return (
                    <tr key={l.id}>
                      <td><div className="flex items-center gap-8"><Avatar name={emp?.name} role={emp?.role} size={28} /><span>{emp?.name || '—'}</span></div></td>
                      <td><Badge label={l.leaveType} type={statusMap[l.leaveType] || 'gray'} /></td>
                      <td style={{ fontFamily: 'var(--font-mono)' }}>{fmtDate(l.startDate)}</td>
                      <td style={{ fontFamily: 'var(--font-mono)' }}>{fmtDate(l.endDate)}</td>
                      <td style={{ fontFamily: 'var(--font-mono)' }}>{l.totalDays}d</td>
                      <td className="text-muted">{(l.reason || '—').slice(0, 40)}</td>
                      <td><Badge label={l.status} type={statusColor(l.status)} /></td>
                      <td>
                        {l.status === 'Pending' && (
                          <div className="flex gap-8">
                            <button className="btn btn-primary btn-sm" onClick={() => setReviewModal({ leave: l, action: 'approve' })}>Approve</button>
                            <button className="btn btn-danger btn-sm" onClick={() => setReviewModal({ leave: l, action: 'reject' })}>Reject</button>
                          </div>
                        )}
                      </td>
                    </tr>
                  );
                }) : <tr><td colSpan={8}><div className="empty-state"><p>No team leave requests</p></div></td></tr>}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* Calendar */}
      {tab === 'calendar' && <LeaveCalendar leaves={leaves} users={users} />}

      {showModal && (
        <LeaveRequestModal user={user} onClose={() => setShowModal(false)}
          onSaved={() => { setShowModal(false); refresh(); showToast('Leave request submitted'); }} />
      )}
      {reviewModal && (
        <LeaveReviewModal leave={reviewModal.leave} action={reviewModal.action} reviewerId={user.id}
          onClose={() => setReviewModal(null)}
          onSaved={() => { setReviewModal(null); refresh(); showToast(`Leave ${reviewModal.action === 'approve' ? 'approved' : 'rejected'}`); }} />
      )}
    </>
  );
}

function LeaveCalendar({ leaves, users }) {
  const [month, setMonth] = useState(() => { const d = new Date(); return { year: d.getFullYear(), month: d.getMonth() }; });
  const { year, month: mo } = month;
  const MONTH_NAMES = ['January','February','March','April','May','June','July','August','September','October','November','December'];

  const first = new Date(year, mo, 1);
  const last  = new Date(year, mo + 1, 0);
  const startPad = (first.getDay() + 6) % 7; // Monday-based
  const days = Array.from({ length: startPad }, () => null)
    .concat(Array.from({ length: last.getDate() }, (_, i) => new Date(year, mo, i + 1)));

  const today = localDateStr();
  const visible = leaves.filter((l) => l.status === 'Approved' || l.status === 'Pending');

  const leavesOnDay = (date) => {
    const ds = localDateStr(date);
    return visible.filter((l) => l.startDate <= ds && l.endDate >= ds);
  };

  return (
    <div className="panel">
      <div style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '14px 18px', borderBottom: '1px solid var(--border)' }}>
        <button className="btn btn-secondary btn-sm" onClick={() => setMonth(({ year: y, month: m }) => m === 0 ? { year: y-1, month: 11 } : { year: y, month: m-1 })}>‹ Prev</button>
        <span style={{ fontWeight: 700, fontSize: 16, flex: 1, textAlign: 'center' }}>{MONTH_NAMES[mo]} {year}</span>
        <button className="btn btn-secondary btn-sm" onClick={() => setMonth(({ year: y, month: m }) => m === 11 ? { year: y+1, month: 0 } : { year: y, month: m+1 })}>Next ›</button>
      </div>
      <div style={{ padding: 18 }}>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 4, marginBottom: 6 }}>
          {['Mon','Tue','Wed','Thu','Fri','Sat','Sun'].map((d) => (
            <div key={d} style={{ textAlign: 'center', fontSize: 11, fontWeight: 700, color: 'var(--muted)', padding: '4px 0' }}>{d}</div>
          ))}
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(7, 1fr)', gap: 4 }}>
          {days.map((date, i) => {
            const onLeave = date ? leavesOnDay(date) : [];
            const isToday = date && localDateStr(date) === today;
            return (
              <div key={i} style={{
                minHeight: 64, borderRadius: 6, padding: '4px 6px',
                background: date ? (isToday ? 'rgba(59,130,246,0.15)' : 'var(--surface2)') : 'transparent',
                border: isToday ? '1px solid var(--accent)' : '1px solid transparent',
              }}>
                {date && (
                  <>
                    <div style={{ fontSize: 11, fontWeight: isToday ? 700 : 400, color: isToday ? 'var(--accent)' : 'var(--muted)', marginBottom: 2 }}>{date.getDate()}</div>
                    {onLeave.slice(0, 2).map((l) => {
                      const emp = users.find((u) => u.id === l.userId);
                      return (
                        <div key={l.id} title={`${emp?.name} — ${l.leaveType} (${l.status})`} style={{
                          fontSize: 10, background: l.status === 'Pending' ? 'var(--amber)' : 'var(--accent)',
                          color: '#fff', borderRadius: 3, padding: '1px 4px', marginBottom: 2,
                          overflow: 'hidden', whiteSpace: 'nowrap', textOverflow: 'ellipsis',
                        }}>{emp?.name?.split(' ')[0] || '?'}</div>
                      );
                    })}
                    {onLeave.length > 2 && <div style={{ fontSize: 9, color: 'var(--muted)' }}>+{onLeave.length - 2} more</div>}
                  </>
                )}
              </div>
            );
          })}
        </div>
        <div style={{ display: 'flex', gap: 16, marginTop: 12, fontSize: 11, color: 'var(--muted)' }}>
          <span><span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: 'var(--accent)', marginRight: 4 }} />Approved</span>
          <span><span style={{ display: 'inline-block', width: 10, height: 10, borderRadius: 2, background: 'var(--amber)', marginRight: 4 }} />Pending</span>
        </div>
      </div>
    </div>
  );
}

function LeaveRequestModal({ user, onClose, onSaved }) {
  const [leaveType, setLeaveType] = useState('Annual');
  const [startDate, setStartDate] = useState(localDateStr());
  const [endDate, setEndDate] = useState(localDateStr());
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');

  const days = startDate && endDate ? businessDays(startDate, endDate) : 0;

  const save = async () => {
    if (!startDate || !endDate) { setError('Both dates are required.'); return; }
    if (endDate < startDate) { setError('End date cannot be before start date.'); return; }
    if (days === 0) { setError('No working days in selected range.'); return; }
    try {
      await window._DB?.table('pp_leaves').create({ userId: user.id, leaveType, startDate, endDate, totalDays: days, reason, status: 'Pending' });
      onSaved();
    } catch (err) { setError(err.message || 'Failed to submit.'); }
  };

  return (
    <div className="modal-overlay">
      <div className="modal" style={{ maxWidth: 480 }}>
        <div className="modal-header"><h3>Request Leave</h3><button className="btn btn-ghost" onClick={onClose}>✕</button></div>
        <div className="modal-body">
          {error && <div className="alert alert-error">{error}</div>}
          <div className="form-group">
            <label>Leave Type *</label>
            <select className="form-control" value={leaveType} onChange={(e) => setLeaveType(e.target.value)}>
              {LEAVE_TYPES.map((t) => <option key={t} value={t}>{t}</option>)}
            </select>
          </div>
          <div className="grid2">
            <div className="form-group"><label>Start Date *</label><input type="date" className="form-control" value={startDate} onChange={(e) => setStartDate(e.target.value)} /></div>
            <div className="form-group"><label>End Date *</label><input type="date" className="form-control" value={endDate} onChange={(e) => setEndDate(e.target.value)} /></div>
          </div>
          {days > 0 && (
            <div style={{ padding: '8px 12px', background: 'rgba(59,130,246,0.1)', borderRadius: 6, fontSize: 13, marginBottom: 12, color: 'var(--accent)' }}>
              📅 {days} working day{days !== 1 ? 's' : ''}
            </div>
          )}
          <div className="form-group">
            <label>Reason (optional)</label>
            <textarea className="form-control" rows="3" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Reason for leave..." />
          </div>
        </div>
        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" onClick={save}>Submit Request</button>
        </div>
      </div>
    </div>
  );
}

function LeaveReviewModal({ leave, action, reviewerId, onClose, onSaved }) {
  const [reason, setReason] = useState('');
  const [error, setError] = useState('');

  const submit = async () => {
    if (action === 'reject' && !reason.trim()) { setError('A reason is required for rejection.'); return; }
    try {
      const update = action === 'approve'
        ? { status: 'Approved', reviewedBy: reviewerId, reviewedAt: new Date().toISOString() }
        : { status: 'Rejected', reviewedBy: reviewerId, reviewedAt: new Date().toISOString(), rejectedReason: reason };
      await window._DB?.table('pp_leaves').update(leave.id, update);
      onSaved();
    } catch (err) { setError(err.message || 'Action failed.'); }
  };

  return (
    <div className="modal-overlay">
      <div className="modal" style={{ maxWidth: 420 }}>
        <div className="modal-header"><h3>{action === 'approve' ? 'Approve' : 'Reject'} Leave</h3><button className="btn btn-ghost" onClick={onClose}>✕</button></div>
        <div className="modal-body">
          {error && <div className="alert alert-error">{error}</div>}
          <p style={{ fontSize: 13, marginBottom: 16 }}>
            <strong>{leave.leaveType}</strong> — {fmtDate(leave.startDate)} to {fmtDate(leave.endDate)} ({leave.totalDays}d)
            {leave.reason && <><br /><span style={{ color: 'var(--muted)' }}>"{leave.reason}"</span></>}
          </p>
          {action === 'reject' && (
            <div className="form-group">
              <label>Rejection Reason *</label>
              <textarea className="form-control" rows="3" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Explain why this leave is declined..." />
            </div>
          )}
        </div>
        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className={`btn ${action === 'approve' ? 'btn-primary' : 'btn-danger'}`} onClick={submit}>
            {action === 'approve' ? 'Approve Leave' : 'Reject Leave'}
          </button>
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────
// 2. TASK COMMENTS & ACTIVITY FEED
// ─────────────────────────────────────────────────────────────
export function TaskCommentsPanel({ taskId, user, users, comments, onCommentAdded }) {
  const [body, setBody] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const bottomRef = useRef(null);

  const taskComments = useMemo(
    () => (comments || []).filter((c) => c.taskId === taskId).sort((a, b) => new Date(a.createdAt) - new Date(b.createdAt)),
    [comments, taskId]
  );

  useEffect(() => { bottomRef.current?.scrollIntoView({ behavior: 'smooth' }); }, [taskComments.length]);

  const submit = async () => {
    if (!body.trim()) return;
    setSaving(true); setError('');
    try {
      const token = sessionStorage.getItem('pp_token');
      const API_BASE = (typeof window !== 'undefined' && window.location.hostname !== 'localhost')
        ? `http://${window.location.hostname}:3000/api`
        : 'http://localhost:3000/api';
      const res = await fetch(`${API_BASE}/comments`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify({ task_id: taskId, body: body.trim() }),
      });
      if (!res.ok) { const e = await res.json().catch(() => ({})); throw new Error(e.error || 'Failed to post comment'); }
      setBody('');
      if (onCommentAdded) onCommentAdded();
    } catch (err) { setError(err.message || 'Failed to post comment.'); }
    finally { setSaving(false); }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%' }}>
      <div style={{ padding: '12px 16px', borderBottom: '1px solid var(--border)', fontWeight: 700, fontSize: 14 }}>
        💬 Comments{taskComments.length > 0 && <span style={{ color: 'var(--muted)', fontWeight: 400, fontSize: 12, marginLeft: 6 }}>({taskComments.length})</span>}
      </div>
      <div style={{ flex: 1, overflowY: 'auto', padding: '12px 16px', display: 'flex', flexDirection: 'column', gap: 12 }}>
        {taskComments.length === 0 && (
          <div style={{ textAlign: 'center', color: 'var(--muted)', fontSize: 13, padding: '32px 0' }}>No comments yet. Start the conversation!</div>
        )}
        {taskComments.map((c) => {
          const author = users.find((u) => u.id === c.userId);
          const isOwn = c.userId === user.id;
          return (
            <div key={c.id} style={{ display: 'flex', gap: 10, flexDirection: isOwn ? 'row-reverse' : 'row' }}>
              <Avatar name={author?.name} role={author?.role} size={30} />
              <div style={{ maxWidth: '75%' }}>
                <div style={{ fontSize: 11, color: 'var(--muted)', marginBottom: 3, textAlign: isOwn ? 'right' : 'left' }}>
                  {isOwn ? 'You' : (author?.name || 'Unknown')} · {new Date(c.createdAt).toLocaleString('en-GB', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}
                </div>
                <div style={{
                  background: isOwn ? 'var(--accent)' : 'var(--surface2)',
                  color: isOwn ? '#fff' : 'var(--text)',
                  padding: '8px 12px', fontSize: 13, lineHeight: 1.5,
                  borderRadius: isOwn ? '12px 12px 3px 12px' : '12px 12px 12px 3px',
                  whiteSpace: 'pre-wrap', wordBreak: 'break-word',
                }}>{c.body}</div>
              </div>
            </div>
          );
        })}
        <div ref={bottomRef} />
      </div>
      <div style={{ padding: '12px 16px', borderTop: '1px solid var(--border)' }}>
        {error && <div className="alert alert-error" style={{ marginBottom: 8, fontSize: 12 }}>{error}</div>}
        <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
          <Avatar name={user.name} role={user.role} size={28} />
          <textarea className="form-control" style={{ flex: 1, resize: 'none', fontSize: 13, minHeight: 60 }}
            placeholder="Write a comment… (Ctrl+Enter to send)"
            value={body} onChange={(e) => setBody(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit(); }} />
          <button className="btn btn-primary btn-sm" onClick={submit} disabled={saving || !body.trim()} style={{ height: 36, alignSelf: 'flex-end' }}>
            {saving ? '…' : 'Send'}
          </button>
        </div>
      </div>
    </div>
  );
}

/** Slide-in drawer wrapping TaskCommentsPanel. */
export function TaskCommentDrawer({ task, user, users, comments, onClose, onCommentAdded }) {
  if (!task) return null;
  return (
    <>
      <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 300 }} />
      <div className="comment-drawer" style={{
        position: 'fixed', right: 0, top: 0, bottom: 0, width: 420, zIndex: 301,
        background: 'var(--surface)', borderLeft: '1px solid var(--border)',
        display: 'flex', flexDirection: 'column', boxShadow: '-8px 0 32px rgba(0,0,0,0.3)',
      }}>
        <div style={{ padding: '14px 16px', borderBottom: '1px solid var(--border)', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <div>
            <div style={{ fontWeight: 700, fontSize: 15 }}>{task.name}</div>
            {task.description ? (
              <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 2, maxWidth: 320 }}>{task.description}</div>
            ) : (
              <div style={{ fontSize: 12, color: 'var(--muted)' }}>Activity & Comments</div>
            )}
          </div>
          <button className="btn btn-ghost btn-sm" onClick={onClose}>✕</button>
        </div>
        <div style={{ flex: 1, overflow: 'hidden', display: 'flex', flexDirection: 'column' }}>
          <TaskCommentsPanel taskId={task.id} user={user} users={users} comments={comments} onCommentAdded={onCommentAdded} />
        </div>
      </div>
    </>
  );
}

// ─────────────────────────────────────────────────────────────
// 3. MY TEAM DASHBOARD  (manager / admin view)
// ─────────────────────────────────────────────────────────────
export function TeamDashboardPage({ user, users, tasks, timelogs, timesheets, leaves }) {
  const isAdmin = user.role === 'Admin';
  const teamMembers = useMemo(() => {
    if (isAdmin) return users.filter((u) => u.isActive && u.id !== user.id);
    return users.filter((u) => u.managerId === user.id && u.isActive);
  }, [isAdmin, users, user.id]);

  const weekBounds = useMemo(() => {
    const now = new Date();
    const day = now.getDay() === 0 ? 7 : now.getDay();
    const mon = new Date(now); mon.setDate(now.getDate() - day + 1); mon.setHours(0,0,0,0);
    const sun = new Date(mon); sun.setDate(mon.getDate() + 6); sun.setHours(23,59,59,999);
    return { monStr: localDateStr(mon), sunStr: localDateStr(sun) };
  }, []);

  const memberStats = useMemo(() => teamMembers.map((member) => {
    const weekLogs  = timelogs.filter((l) => l.userId === member.id && l.date >= weekBounds.monStr && l.date <= weekBounds.sunStr);
    const totalHours = weekLogs.reduce((s, l) => s + parseFloat(l.hours || 0), 0);
    const workedTaskIds = [...new Set(timelogs.filter((l) => l.userId === member.id).map((l) => l.taskId))];
    const myTasks = tasks.filter((t) => workedTaskIds.includes(t.id));
    const openTasks = myTasks.filter((t) => t.status !== 'Done' && t.status !== 'Cancelled').length;
    const doneTasks = myTasks.filter((t) => t.status === 'Done').length;
    const latestTs  = timesheets.filter((ts) => ts.userId === member.id).sort((a, b) => b.weekStart > a.weekStart ? 1 : -1)[0];
    const onLeave   = leaves.filter((l) => l.userId === member.id && l.status === 'Approved' && l.startDate <= weekBounds.sunStr && l.endDate >= weekBounds.monStr).length > 0;
    return { ...member, totalHours, openTasks, doneTasks, tsStatus: latestTs?.status || 'None', onLeave };
  }), [teamMembers, timelogs, tasks, timesheets, leaves, weekBounds]);

  const totalWeekHrs   = memberStats.reduce((s, m) => s + m.totalHours, 0);
  const pendingTs      = memberStats.filter((m) => m.tsStatus === 'Submitted').length;
  const onLeaveCount   = memberStats.filter((m) => m.onLeave).length;
  const overloadedCount = memberStats.filter((m) => m.totalHours > 40).length;

  return (
    <>
      <div className="page-header">
        <h2>My Team</h2>
        <p>This week's overview for your {teamMembers.length} direct report{teamMembers.length !== 1 ? 's' : ''}</p>
      </div>
      <div className="stats-grid" style={{ marginBottom: 20 }}>
        <div className="stat-card"><div className="label">Team Hours (this week)</div><div className="value">{totalWeekHrs.toFixed(1)}</div><div className="sub">{teamMembers.length} members</div></div>
        <div className="stat-card"><div className="label">Pending Timesheets</div><div className="value" style={{ color: pendingTs > 0 ? 'var(--amber)' : 'inherit' }}>{pendingTs}</div><div className="sub">awaiting review</div></div>
        <div className="stat-card"><div className="label">On Leave</div><div className="value">{onLeaveCount}</div><div className="sub">this week</div></div>
        <div className="stat-card"><div className="label">Overloaded</div><div className="value" style={{ color: overloadedCount > 0 ? 'var(--red)' : 'inherit' }}>{overloadedCount}</div><div className="sub">&gt;40h logged this week</div></div>
      </div>
      {teamMembers.length === 0 ? (
        <div className="panel"><div className="empty-state"><p>No team members assigned to you yet.</p></div></div>
      ) : (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: 14 }}>
          {memberStats.map((m) => <MemberCard key={m.id} member={m} />)}
        </div>
      )}
    </>
  );
}

function MemberCard({ member }) {
  const hourPct  = Math.min(100, (member.totalHours / 40) * 100);
  const hrColor  = member.totalHours > 40 ? 'var(--red)' : member.totalHours > 32 ? 'var(--amber)' : 'var(--green)';
  const tsColor  = { Submitted: 'var(--amber)', Approved: 'var(--green)', Rejected: 'var(--red)', Draft: 'var(--muted)', None: 'var(--muted)' }[member.tsStatus] || 'var(--muted)';

  return (
    <div className="panel" style={{ padding: 18 }}>
      <div style={{ display: 'flex', gap: 12, alignItems: 'flex-start', marginBottom: 14 }}>
        <Avatar name={member.name} role={member.role} size={40} />
        <div style={{ flex: 1, minWidth: 0 }}>
          <div style={{ fontWeight: 700, fontSize: 15, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{member.name}</div>
          <div style={{ fontSize: 12, color: 'var(--muted)' }}>{member.department || member.role}</div>
        </div>
        {member.onLeave && <span style={{ background: 'rgba(168,85,247,0.15)', color: '#a855f7', fontSize: 10, fontWeight: 700, padding: '2px 7px', borderRadius: 10, flexShrink: 0 }}>ON LEAVE</span>}
      </div>
      <div style={{ marginBottom: 12 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: 12, marginBottom: 4 }}>
          <span style={{ color: 'var(--muted)' }}>Hours this week</span>
          <span style={{ fontWeight: 700, color: hrColor, fontFamily: 'var(--font-mono)' }}>{member.totalHours.toFixed(1)}h / 40h</span>
        </div>
        <div style={{ height: 6, background: 'var(--surface2)', borderRadius: 3, overflow: 'hidden' }}>
          <div style={{ height: '100%', width: `${hourPct}%`, background: hrColor, borderRadius: 3, transition: 'width 0.4s' }} />
        </div>
      </div>
      <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr', gap: 8 }}>
        <div style={{ textAlign: 'center', background: 'var(--surface2)', borderRadius: 6, padding: '8px 4px' }}>
          <div style={{ fontSize: 18, fontWeight: 700, color: 'var(--accent)' }}>{member.openTasks}</div>
          <div style={{ fontSize: 10, color: 'var(--muted)' }}>Open Tasks</div>
        </div>
        <div style={{ textAlign: 'center', background: 'var(--surface2)', borderRadius: 6, padding: '8px 4px' }}>
          <div style={{ fontSize: 18, fontWeight: 700, color: 'var(--green)' }}>{member.doneTasks}</div>
          <div style={{ fontSize: 10, color: 'var(--muted)' }}>Done</div>
        </div>
        <div style={{ textAlign: 'center', background: 'var(--surface2)', borderRadius: 6, padding: '8px 4px' }}>
          <div style={{ fontSize: 12, fontWeight: 700, color: tsColor }}>{member.tsStatus}</div>
          <div style={{ fontSize: 10, color: 'var(--muted)' }}>Timesheet</div>
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────
// 5. PROJECT GANTT / TIMELINE VIEW
// ─────────────────────────────────────────────────────────────
const GANTT_ROW_H   = 36;
const GANTT_LABEL_W = 220;
const GANTT_HDR_H   = 52;

export function GanttPage({ projects, tasks }) {
  const [selectedProject, setSelectedProject] = useState('all');
  const [zoom, setZoom] = useState('month');  // 'week' | 'month' | 'quarter'

  const activeProjects = useMemo(() => projects.filter((p) => p.status !== 'Cancelled'), [projects]);

  const filteredTasks = useMemo(() => {
    const base = selectedProject === 'all' ? tasks : tasks.filter((t) => t.projectId === selectedProject);
    return base.filter((t) => t.startDate && t.endDate).sort((a, b) => new Date(a.startDate) - new Date(b.startDate));
  }, [tasks, selectedProject]);

  const bounds = useMemo(() => {
    const dates = [...filteredTasks.map((t) => new Date(t.startDate)), ...filteredTasks.map((t) => new Date(t.endDate))];
    if (!dates.length) {
      const now = new Date();
      return { start: new Date(now.getFullYear(), now.getMonth(), 1), end: new Date(now.getFullYear(), now.getMonth() + 3, 0) };
    }
    const start = new Date(Math.min(...dates)); start.setDate(1);
    const end   = new Date(Math.max(...dates)); end.setDate(new Date(end.getFullYear(), end.getMonth() + 2, 0).getDate());
    return { start, end };
  }, [filteredTasks]);

  const dayPx = zoom === 'week' ? 28 : zoom === 'month' ? 14 : 7;
  const totalDays  = Math.ceil((bounds.end - bounds.start) / 86400000);
  const totalWidth = totalDays * dayPx;

  const dayOff = (ds) => Math.max(0, Math.ceil((new Date(ds) - bounds.start) / 86400000)) * dayPx;
  const barW   = (s, e) => Math.max(1, Math.ceil((new Date(e) - new Date(s)) / 86400000) + 1) * dayPx;

  const headers = useMemo(() => {
    const months = []; const cur = new Date(bounds.start); cur.setDate(1);
    while (cur <= bounds.end) {
      months.push({ label: cur.toLocaleString('en-GB', { month: 'short', year: '2-digit' }), offset: dayOff(localDateStr(cur)) });
      cur.setMonth(cur.getMonth() + 1);
    }
    return months;
  }, [bounds, dayPx]);

  const todayOff = dayOff(localDateStr());
  const scrollRef = useRef(null);

  useEffect(() => {
    if (scrollRef.current && todayOff > 0) scrollRef.current.scrollLeft = Math.max(0, todayOff - 200);
  }, [todayOff, filteredTasks.length]);

  const statusFill = (s) => ({ Todo: '#5a6a8a', InProgress: '#3b82f6', Done: '#22c55e', Blocked: '#ef4444' })[s] || '#5a6a8a';
  const priBorder  = (p) => ({ Critical: '#ef4444', High: '#f59e0b', Medium: '#3b82f6', Low: '#5a6a8a' })[p] || '#5a6a8a';
  const svgH = GANTT_HDR_H + filteredTasks.length * GANTT_ROW_H;

  return (
    <>
      <div className="page-header flex justify-between items-center">
        <div><h2>Gantt Timeline</h2><p>Project and task schedule at a glance</p></div>
        <div style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <select className="form-control" value={selectedProject} onChange={(e) => setSelectedProject(e.target.value)} style={{ maxWidth: 200 }}>
            <option value="all">All Projects</option>
            {activeProjects.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <div style={{ display: 'flex', background: 'var(--surface2)', borderRadius: 8, padding: 3, gap: 2 }}>
            {['week','month','quarter'].map((z) => (
              <button key={z} onClick={() => setZoom(z)} style={{
                padding: '4px 12px', borderRadius: 6, border: 'none', cursor: 'pointer',
                fontSize: 12, fontWeight: 600,
                background: zoom === z ? 'var(--accent)' : 'transparent',
                color: zoom === z ? '#fff' : 'var(--muted)',
              }}>{z.charAt(0).toUpperCase() + z.slice(1)}</button>
            ))}
          </div>
        </div>
      </div>

      {filteredTasks.length === 0 ? (
        <div className="panel"><div className="empty-state"><p>No tasks with start and end dates found. Add dates to tasks to see them here.</p></div></div>
      ) : (
        <div className="panel" style={{ overflow: 'hidden', padding: 0 }}>
          <div style={{ display: 'flex' }}>
            {/* Label column */}
            <div style={{ width: GANTT_LABEL_W, flexShrink: 0, borderRight: '1px solid var(--border)' }}>
              <div style={{ height: GANTT_HDR_H, borderBottom: '1px solid var(--border)', padding: '0 14px', display: 'flex', alignItems: 'center', fontWeight: 700, fontSize: 12, color: 'var(--muted)' }}>TASK</div>
              {filteredTasks.map((task, i) => {
                const project = projects.find((p) => p.id === task.projectId);
                return (
                  <div key={task.id} style={{
                    height: GANTT_ROW_H, display: 'flex', alignItems: 'center', padding: '0 14px',
                    borderBottom: '1px solid var(--border)', gap: 8,
                    background: i % 2 === 0 ? 'transparent' : 'rgba(255,255,255,0.02)',
                  }}>
                    <div style={{ width: 4, height: 20, borderRadius: 2, background: priBorder(task.priority), flexShrink: 0 }} />
                    <div style={{ overflow: 'hidden' }}>
                      <div style={{ fontSize: 12, fontWeight: 600, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{task.name}</div>
                      {selectedProject === 'all' && project && (
                        <div style={{ fontSize: 10, color: 'var(--muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{project.name}</div>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>

            {/* Scrollable SVG */}
            <div ref={scrollRef} style={{ flex: 1, overflowX: 'auto', overflowY: 'hidden' }}>
              <svg width={totalWidth} height={svgH} style={{ display: 'block' }}>
                {/* Month headers */}
                {headers.map((h, i) => (
                  <g key={i}>
                    <line x1={h.offset} y1={0} x2={h.offset} y2={svgH} stroke="var(--border)" strokeWidth={1} />
                    <text x={h.offset + 6} y={18} fontSize={11} fill="var(--muted)" fontWeight={600}>{h.label}</text>
                  </g>
                ))}
                {/* Weekend shading */}
                {Array.from({ length: totalDays }, (_, i) => {
                  const d = new Date(bounds.start); d.setDate(d.getDate() + i);
                  if (d.getDay() === 0 || d.getDay() === 6)
                    return <rect key={i} x={i*dayPx} y={GANTT_HDR_H} width={dayPx} height={svgH-GANTT_HDR_H} fill="rgba(255,255,255,0.02)" />;
                  return null;
                })}
                {/* Today line */}
                {todayOff >= 0 && todayOff <= totalWidth && (
                  <g>
                    <line x1={todayOff} y1={GANTT_HDR_H} x2={todayOff} y2={svgH} stroke="#ef4444" strokeWidth={1.5} strokeDasharray="4 2" />
                    <rect x={todayOff-16} y={34} width={32} height={16} rx={4} fill="#ef4444" />
                    <text x={todayOff} y={46} fontSize={9} fill="#fff" textAnchor="middle" fontWeight={700}>TODAY</text>
                  </g>
                )}
                {/* Task bars */}
                {filteredTasks.map((task, i) => {
                  const y = GANTT_HDR_H + i * GANTT_ROW_H;
                  const barY = y + 8; const barH = GANTT_ROW_H - 16;
                  const x = dayOff(task.startDate);
                  const w = barW(task.startDate, task.endDate);
                  const fill = statusFill(task.status);
                  return (
                    <g key={task.id}>
                      <rect x={0} y={y} width={totalWidth} height={GANTT_ROW_H} fill={i%2===0 ? 'transparent' : 'rgba(255,255,255,0.015)'} />
                      <line x1={0} y1={y+GANTT_ROW_H} x2={totalWidth} y2={y+GANTT_ROW_H} stroke="var(--border)" strokeWidth={0.5} />
                      <rect x={x} y={barY} width={w} height={barH} rx={4} fill={fill} opacity={0.2} />
                      {task.status === 'Done' && <rect x={x} y={barY} width={w} height={barH} rx={4} fill={fill} opacity={0.75} />}
                      <rect x={x} y={barY} width={w} height={barH} rx={4} fill="none" stroke={fill} strokeWidth={1.5} />
                      {w > 60 && (
                        <text x={x+6} y={barY+barH/2+4} fontSize={10} fill={task.status==='Done'?'#fff':'var(--text)'} fontWeight={600} style={{ pointerEvents: 'none' }}>
                          {task.name.length > Math.floor(w/7) ? task.name.slice(0, Math.floor(w/7))+'…' : task.name}
                        </text>
                      )}
                      <title>{task.name} | {task.status} | {fmtDate(task.startDate)} → {fmtDate(task.endDate)}</title>
                    </g>
                  );
                })}
              </svg>
            </div>
          </div>

          {/* Legend */}
          <div style={{ padding: '10px 18px', borderTop: '1px solid var(--border)', display: 'flex', gap: 20, fontSize: 11, color: 'var(--muted)', flexWrap: 'wrap' }}>
            {[['Todo','#5a6a8a'],['InProgress','#3b82f6'],['Done','#22c55e'],['Blocked','#ef4444']].map(([label, color]) => (
              <span key={label} style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                <span style={{ display: 'inline-block', width: 12, height: 10, background: color, borderRadius: 2, opacity: 0.8 }} />{label}
              </span>
            ))}
            <span style={{ marginLeft: 'auto' }}>Side bar colour = priority · Hover bar for details</span>
          </div>
        </div>
      )}
    </>
  );
}