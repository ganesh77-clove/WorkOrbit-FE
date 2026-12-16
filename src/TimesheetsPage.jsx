import { useState, useMemo, useCallback, useEffect } from "react";

// ─────────────────────────────────────────────────────────────────────────────
// DATE / WEEK HELPERS
// ─────────────────────────────────────────────────────────────────────────────

function localDateStr(d) {
  return (
    d.getFullYear() +
    "-" +
    String(d.getMonth() + 1).padStart(2, "0") +
    "-" +
    String(d.getDate()).padStart(2, "0")
  );
}

// The backend stores dates as real DB columns (log_date / week_start) and
// commonly returns them as full ISO timestamps, e.g. "2026-07-20T00:00:00.000Z",
// instead of a plain "2026-07-20" string. Everywhere in this file that compares
// dates by exact string equality needs them normalized to YYYY-MM-DD first, or
// matching silently fails even though the underlying day is correct.
export function toDateOnly(value) {
  if (!value) return "";
  const str = String(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
  if (str.length >= 10) return str.slice(0, 10);
  const d = new Date(str);
  return Number.isNaN(d.getTime()) ? "" : localDateStr(d);
}

function weekSunday(date) {
  const d = new Date(date);
  const d2 = new Date(d.getFullYear(), d.getMonth(), d.getDate());
  d2.setDate(d2.getDate() - d2.getDay()); // back to Sunday
  d2.setHours(0, 0, 0, 0);
  return d2;
}

function weekLabel(sundayDateStr) {
  const base = new Date(sundayDateStr + "T00:00:00");
  const sun = new Date(base.getFullYear(), base.getMonth(), base.getDate());
  const sat = new Date(base.getFullYear(), base.getMonth(), base.getDate() + 6);
  const fmt = (d) =>
    d.toLocaleDateString("en-GB", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    });
  return fmt(sun) + " – " + fmt(sat);
}

function weekDays(sundayDateStr) {
  const base = new Date(sundayDateStr + "T00:00:00");
  return Array.from({ length: 7 }, (_, i) => {
    const d = new Date(base);
    d.setDate(d.getDate() + i);
    return localDateStr(d);
  });
}

function buildWeekOpts() {
  const opts = [];
  const thisSun = weekSunday(new Date());
  for (let i = 0; i < 12; i++) {
    const sun = new Date(thisSun);
    sun.setDate(sun.getDate() - i * 7);
    const key = localDateStr(sun);
    opts.push({ key, label: weekLabel(key) });
  }
  return opts;
}

function fmtDate(iso) {
  if (!iso) return "—";
  return new Date(iso).toLocaleDateString("en-GB", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

// Per-day project/task breakdown for a given timesheet — used by the
// manager-facing "Details" popup so a submitted week can be inspected
// entry-by-entry before approving or rejecting it.
function tsDayBreakdown(ts, allTimelogs, tasks, projects) {
  const days = weekDays(toDateOnly(ts.weekStart));
  const map = {};
  days.forEach((d) => {
    map[d] = [];
  });
  allTimelogs
    .filter((l) => l.userId === ts.userId && days.includes(toDateOnly(l.date)))
    .forEach((l) => {
      const day = toDateOnly(l.date);
      const task = tasks?.find((t) => t.id === l.taskId);
      const project = projects?.find((p) => p.id === (l.projectId || task?.projectId));
      if (!map[day]) map[day] = [];
      map[day].push({
        id: l.id,
        hours: parseFloat(l.hours || 0),
        taskName: task?.name || "Unknown Task",
        projectName: project?.name || "—",
        notes: l.notes || "",
      });
    });
  Object.keys(map).forEach((d) => map[d].sort((a, b) => b.hours - a.hours));
  return { days, map };
}

const WEEK_OPTS = buildWeekOpts();
const DAY_NAMES = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const STATUS_MAP = {
  Draft: "gray",
  Submitted: "amber",
  Approved: "green",
  Rejected: "red",
};

// ─────────────────────────────────────────────────────────────────────────────
// SHARED UI PRIMITIVES
// ─────────────────────────────────────────────────────────────────────────────

function Badge({ label }) {
  const color = STATUS_MAP[label] || "gray";
  return <span className={`badge badge-${color}`}>{label}</span>;
}

export function ConfirmModal({
  title,
  message,
  confirmLabel = "Confirm",
  danger = false,
  extra,
  confirmDisabled = false,
  onConfirm,
  onCancel,
}) {
  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <div className="modal-box" onClick={(e) => e.stopPropagation()}>
        <h3 className="modal-title">{title}</h3>
        <p className="modal-msg">{message}</p>
        {extra}
        <div className="modal-actions">
          <button type="button" className="btn btn-secondary" onClick={onCancel}>
            Cancel
          </button>
          <button
            type="button"
            className={`btn ${danger ? "btn-danger" : "btn-primary"}`}
            onClick={onConfirm}
            disabled={confirmDisabled}
          >
            {confirmLabel}
          </button>
        </div>
      </div>
    </div>
  );
}

// Full week details popup for a manager reviewing a team member's
// timesheet — shows the day-by-day totals plus every logged entry
// (project/task/hours) that makes up the week, with Approve/Reject
// actions at the bottom for sheets still awaiting review.
function TimesheetDetailsModal({
  ts,
  member,
  days,
  dayMap,
  total,
  onApprove,
  onReject,
  onClose,
}) {
  const allEntries = days.flatMap((d) => (dayMap[d] || []).map((e) => ({ ...e, day: d })));

  return (
    <div className="modal-backdrop" onClick={onClose}>
      <div className="modal-box modal-box-wide" onClick={(e) => e.stopPropagation()}>
        <div className="details-modal-head">
          <div>
            <h3 className="modal-title" style={{ marginBottom: 2 }}>
              {member?.name || "—"}
            </h3>
            <p className="modal-msg" style={{ margin: 0 }}>
              Week: {weekLabel(toDateOnly(ts.weekStart))}
              {ts.submittedAt ? ` · Submitted ${fmtDate(ts.submittedAt)}` : ""}
            </p>
          </div>
          <Badge label={ts.status} />
        </div>

        {ts.status === "Rejected" && ts.rejectedReason && (
          <div className="details-reject-note">
            <strong style={{ color: "var(--red)" }}>Rejection reason:</strong>{" "}
            {ts.rejectedReason}
          </div>
        )}

        <div className="table-wrap" style={{ margin: "16px 0 14px" }}>
          <table>
            <thead>
              <tr>
                {DAY_NAMES.map((d, i) => (
                  <th key={d} style={{ textAlign: "center", width: 90 }}>
                    {d}
                    <br />
                    <span className="th-sub">{days[i]?.slice(5)}</span>
                  </th>
                ))}
                <th style={{ textAlign: "center" }}>Total</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                {days.map((d) => {
                  const hrs = (dayMap[d] || []).reduce((s, e) => s + e.hours, 0);
                  return (
                    <td key={d} className="cell-total">
                      {hrs ? hrs.toFixed(2) : "—"}
                    </td>
                  );
                })}
                <td className="cell-total">{total.toFixed(2)}h</td>
              </tr>
            </tbody>
          </table>
        </div>

        <div className="details-entries">
          <table className="day-breakdown-table">
            <thead>
              <tr>
                <th>Day</th>
                <th>Project</th>
                <th>Task</th>
                <th>Notes</th>
                <th style={{ textAlign: "right" }}>Hours</th>
              </tr>
            </thead>
            <tbody>
              {allEntries.length === 0 ? (
                <tr>
                  <td colSpan={5}>
                    <div className="empty-state" style={{ padding: 20 }}>
                      No hours logged this week
                    </div>
                  </td>
                </tr>
              ) : (
                allEntries.map((e) => (
                  <tr key={e.id}>
                    <td>
                      {DAY_NAMES[days.indexOf(e.day)]} {e.day.slice(5)}
                    </td>
                    <td>{e.projectName}</td>
                    <td>{e.taskName}</td>
                    <td className="details-notes-cell" title={e.notes || ""}>
                      {e.notes ? e.notes : <span style={{ color: "var(--muted)" }}>—</span>}
                    </td>
                    <td style={{ textAlign: "right", fontFamily: "var(--font-mono)" }}>
                      {e.hours.toFixed(2)}h
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        <div className="modal-actions" style={{ marginTop: 18 }}>
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Close
          </button>
          {ts.status === "Submitted" && (
            <>
              <button type="button" className="btn btn-danger" onClick={onReject}>
                Reject
              </button>
              <button type="button" className="btn btn-approve" onClick={onApprove}>
                Approve
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// EMPLOYEE TIMESHEET — one row, one hours input per day, single Submit
// ─────────────────────────────────────────────────────────────────────────────

function EmployeeTimesheet({
  user,
  allTimesheets,
  allTimelogs,
  users,
  projects,
  tasks,
  assignments,
  onUpdate,
  showToast,
  onSubmitted,
  onNavigate,
}) {
  const [weekStart, setWeekStart] = useState(WEEK_OPTS[0].key);
  const [dayHours, setDayHours] = useState({}); // { date: hours }
  const [modal, setModal] = useState(null);
  const [expandedDay, setExpandedDay] = useState(null); // date string or null

  const days = useMemo(() => weekDays(weekStart), [weekStart]);

  // Derive timesheet record for current user+week
  const ts = useMemo(() => {
    const match = allTimesheets.find(
      (t) => t.userId === user.id && toDateOnly(t.weekStart) === weekStart
    );
    return (
      match || {
        id: "new_" + weekStart,
        userId: user.id,
        weekStart,
        status: "Draft",
        submittedAt: null,
        reviewedAt: null,
        reviewedBy: null,
      }
    );
  }, [allTimesheets, user.id, weekStart]);

  // Load hours already logged (via Time Log) into the read-only week row
  const loadWeek = useCallback(() => {
    const logs = allTimelogs.filter(
      (l) => l.userId === user.id && days.includes(toDateOnly(l.date))
    );
    const byDay = {};
    logs.forEach((l) => {
      const day = toDateOnly(l.date);
      byDay[day] = (byDay[day] || 0) + parseFloat(l.hours || 0);
    });
    setDayHours(byDay);
  }, [allTimelogs, user.id, days]);

  // Auto-load whenever the selected week (or the underlying saved data)
  // changes, so switching weeks always shows the right numbers without
  // requiring a manual click.
  useEffect(() => {
    loadWeek();
  }, [weekStart, allTimelogs]); // eslint-disable-line react-hooks/exhaustive-deps

  // Collapse any expanded day breakdown when the week changes, so a stale
  // expansion from the previous week doesn't linger.
  useEffect(() => {
    setExpandedDay(null);
  }, [weekStart]);

  // Per-day breakdown: which project/task the logged hours came from, so a
  // single-number day total can be inspected before submitting.
  const dayBreakdown = useMemo(() => {
    const map = {};
    days.forEach((d) => { map[d] = []; });
    allTimelogs
      .filter((l) => l.userId === user.id && days.includes(toDateOnly(l.date)))
      .forEach((l) => {
        const day = toDateOnly(l.date);
        const task = tasks?.find((t) => t.id === l.taskId);
        const project = projects?.find((p) => p.id === (l.projectId || task?.projectId));
        if (!map[day]) map[day] = [];
        map[day].push({
          id: l.id,
          hours: parseFloat(l.hours || 0),
          taskName: task?.name || "Unknown Task",
          projectName: project?.name || "—",
          notes: l.notes || "",
        });
      });
    // Largest entries first within a day, so the biggest contributor is easy to spot
    Object.keys(map).forEach((d) => map[d].sort((a, b) => b.hours - a.hours));
    return map;
  }, [allTimelogs, user.id, days, tasks, projects]);

  const toggleDay = (d) => {
    if (!dayBreakdown[d] || dayBreakdown[d].length === 0) return;
    setExpandedDay((prev) => (prev === d ? null : d));
  };

  // Weekly submission-status strip: last 8 weeks (oldest → newest, ending
  // at the current week), so a submission streak is visible at a glance
  // without clicking through each week individually.
  const recentWeeks = useMemo(() => {
    return WEEK_OPTS.slice(0, 8)
      .slice()
      .reverse()
      .map((w) => {
        const match = allTimesheets.find(
          (t) => t.userId === user.id && toDateOnly(t.weekStart) === w.key
        );
        return { key: w.key, label: w.label, status: match ? match.status : "Draft" };
      });
  }, [allTimesheets, user.id]);

  // A Rejected sheet is editable too, not just Draft — otherwise an
  // employee whose timesheet gets rejected would have no way to fix it
  // and resubmit. The backend already allows Rejected -> Submitted
  // directly for the sheet's owner (see timesheetsRouter.patch).
  const editable = ts.status === "Draft" || ts.status === "Rejected";

  const weekTotal = useMemo(
    () => days.reduce((s, d) => s + (parseFloat(dayHours[d]) || 0), 0),
    [dayHours, days]
  );

  // Determine reviewer: User → Project Leader → Manager (via managerId chain)
  const reviewer = useMemo(() => {
    const me = users.find((u) => u.id === user.id);
    const mgr = me?.managerId ? users.find((u) => u.id === me.managerId) : null;
    return mgr || users.find((u) => u.isActive && u.role === "Admin");
  }, [users, user.id]);

  // ── Handlers ────────────────────────────────────────────────────────────────

  const handleSubmit = () => {
    if (weekTotal === 0) {
      showToast("Cannot submit — no hours logged this week. Log hours via Time Log first.");
      return;
    }

    setModal({
      type: "submit",
      totalHours: weekTotal.toFixed(2),
      reviewerName: reviewer?.name || "Admin",
      onConfirm: async () => {
        setModal(null);

        // Submitting only flips the timesheet's status — it never creates,
        // edits, or deletes time_logs rows. Hours logged against different
        // tasks for the same week are left exactly as they are; this page
        // is a read-only summary of what's already in Time Log, not a
        // second place to enter hours.
        const result = ts.id.startsWith("new_")
          ? await onUpdate("createTs", {
              userId: user.id,
              weekStart,
              status: "Submitted",
            })
          : await onUpdate("submitTs", { userId: user.id, weekStart });

        if (result?.ok === false) {
          showToast(`Couldn't submit timesheet: ${result.error}`);
          return;
        }

        showToast(`Timesheet submitted to ${reviewer?.name || "Manager"} for approval`);
        onSubmitted?.();
      },
    });
  };

  const goToWeek = (offsetWeeks) => {
    const base = new Date(weekStart + "T00:00:00");
    base.setDate(base.getDate() + offsetWeeks * 7);
    const key = localDateStr(base);
    // Stay within the range covered by WEEK_OPTS (current week back to 11 weeks ago)
    const minKey = WEEK_OPTS[WEEK_OPTS.length - 1].key;
    const maxKey = WEEK_OPTS[0].key;
    if (key < minKey || key > maxKey) return;
    setWeekStart(key);
  };

  // ── Render ───────────────────────────────────────────────────────────────────

  return (
    <>
      {/* Week selector panel */}
      <div className="panel" style={{ marginBottom: 16 }}>
        <div className="panel-body row-wrap">
          <div className="row-wrap" style={{ gap: 8 }}>
            <label className="label-mono">Week</label>
            <button
              className="btn btn-secondary btn-sm"
              onClick={() => goToWeek(-1)}
              title="Previous week"
            >
              ‹ Prev
            </button>
            <select
              className="form-control"
              style={{ width: 260 }}
              value={weekStart}
              onChange={(e) => setWeekStart(e.target.value)}
            >
              {WEEK_OPTS.map((w) => (
                <option key={w.key} value={w.key}>
                  {w.label}
                </option>
              ))}
            </select>
            <button
              className="btn btn-secondary btn-sm"
              onClick={() => goToWeek(1)}
              title="Next week"
            >
              Next ›
            </button>
          </div>
          <span style={{ marginLeft: "auto", display: "flex", alignItems: "center", gap: 8 }}>
            {weekTotal === 0 && (ts.status === "Approved" || ts.status === "Submitted") && (
              <span
                className="zero-hours-flag"
                title="This week has no logged hours despite its status — worth double-checking."
              >
                ⚠ No hours logged
              </span>
            )}
            <Badge label={ts.status} />
          </span>
        </div>
        <div className="week-strip">
          <span className="label-mono" style={{ marginRight: 2 }}>
            Last {recentWeeks.length} weeks
          </span>
          {recentWeeks.map((w) => (
            <button
              key={w.key}
              type="button"
              className={`week-dot week-dot-${STATUS_MAP[w.status] || "gray"} ${
                w.key === weekStart ? "week-dot-active" : ""
              }`}
              title={`${w.label}: ${w.status}`}
              onClick={() => setWeekStart(w.key)}
            />
          ))}
          <span className="week-dot-legend">
            <span className="week-dot-legend-item">
              <span className="week-dot week-dot-gray" /> Draft
            </span>
            <span className="week-dot-legend-item">
              <span className="week-dot week-dot-amber" /> Submitted
            </span>
            <span className="week-dot-legend-item">
              <span className="week-dot week-dot-green" /> Approved
            </span>
            <span className="week-dot-legend-item">
              <span className="week-dot week-dot-red" /> Rejected
            </span>
          </span>
        </div>
      </div>

      {/* Grid panel — read-only summary of hours already logged this week */}
      <div className="panel">
        <div className="panel-header">
          <h3>Week: {weekLabel(weekStart)}</h3>
          <span className="mono-accent">Total: {weekTotal.toFixed(2)}h</span>
        </div>
        {weekTotal === 0 && (
          <div className="panel-body" style={{ paddingTop: 0, paddingBottom: 0 }}>
            <p style={{ color: "var(--muted)", fontSize: 12, margin: "0 0 10px", display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
              <span>
                No hours logged for this week yet — log time against a task via{" "}
                <strong>Time Log</strong>, then come back here to submit it for approval.
              </span>
              {onNavigate && (
                <button
                  type="button"
                  className="btn btn-secondary btn-sm"
                  onClick={() => onNavigate("timelog")}
                >
                  Log Time →
                </button>
              )}
            </p>
          </div>
        )}

        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                {DAY_NAMES.map((d, i) => (
                  <th key={d} style={{ textAlign: "center", width: 110 }}>
                    {d}
                    <br />
                    <span className="th-sub">{days[i]?.slice(5)}</span>
                  </th>
                ))}
                <th style={{ textAlign: "center" }}>Total</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                {days.map((d) => {
                  const entries = dayBreakdown[d] || [];
                  const hasEntries = entries.length > 0;
                  return (
                    <td key={d} style={{ padding: 6 }}>
                      <button
                        type="button"
                        className={`cell-readonly-btn ${expandedDay === d ? "cell-readonly-active" : ""}`}
                        onClick={() => toggleDay(d)}
                        disabled={!hasEntries}
                        title={
                          hasEntries
                            ? entries
                                .map((e) => `${e.projectName} / ${e.taskName}: ${e.hours.toFixed(2)}h`)
                                .join("\n")
                            : "No hours logged"
                        }
                      >
                        {dayHours[d] ? Number(dayHours[d]).toFixed(2) : "—"}
                        {hasEntries && entries.length > 1 && (
                          <span className="cell-entry-count">{entries.length}</span>
                        )}
                      </button>
                    </td>
                  );
                })}
                <td className="cell-total">{weekTotal.toFixed(2)}h</td>
              </tr>
            </tbody>
          </table>
        </div>

        {/* Expanded per-day breakdown — which project/task made up that
            day's total, so a miskeyed entry is easy to spot before submitting. */}
        {expandedDay && dayBreakdown[expandedDay]?.length > 0 && (
          <div className="day-breakdown">
            <div className="day-breakdown-header">
              <strong>
                {DAY_NAMES[days.indexOf(expandedDay)]} {expandedDay.slice(5)} breakdown
              </strong>
              <button
                type="button"
                className="day-breakdown-close"
                onClick={() => setExpandedDay(null)}
                aria-label="Close breakdown"
              >
                ✕
              </button>
            </div>
            <table className="day-breakdown-table">
              <thead>
                <tr>
                  <th>Project</th>
                  <th>Task</th>
                  <th style={{ textAlign: "right" }}>Hours</th>
                </tr>
              </thead>
              <tbody>
                {dayBreakdown[expandedDay].map((e) => (
                  <tr key={e.id}>
                    <td>{e.projectName}</td>
                    <td>{e.taskName}</td>
                    <td style={{ textAlign: "right", fontFamily: "var(--font-mono)" }}>
                      {e.hours.toFixed(2)}h
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Rejection notice — shown above the grid so the reason is visible
          while the employee is editing/fixing their hours, not just once */}
      {ts.status === "Rejected" && (
        <div
          className="panel"
          style={{
            marginTop: 16,
            marginBottom: 0,
            borderColor: "rgba(248,81,73,.4)",
            background: "rgba(248,81,73,.08)",
          }}
        >
          <div className="panel-body" style={{ padding: "12px 18px" }}>
            <div style={{ color: "var(--red)", fontWeight: 700, fontSize: 13, marginBottom: 4 }}>
              ✗ Rejected{ts.reviewedAt ? ` on ${fmtDate(ts.reviewedAt)}` : ""}
            </div>
            <div style={{ fontSize: 13, whiteSpace: "pre-line" }}>
              {ts.rejectedReason || "No reason was given."}
            </div>
          </div>
        </div>
      )}

      {/* Actions bar */}
      <div className="ts-actions">
        {ts.status === "Approved" && (
          <span style={{ color: "var(--green)", fontWeight: 600 }}>
            ✓ Approved on {fmtDate(ts.reviewedAt)}
          </span>
        )}
        {ts.status === "Submitted" && (
          <span style={{ color: "var(--muted)", fontSize: 13 }}>
            Awaiting approval from {reviewer?.name || "your manager"}.
          </span>
        )}
        {editable && (
          <>
            <button
              className="btn btn-primary"
              onClick={handleSubmit}
              disabled={!reviewer}
              title={!reviewer ? "No reviewer assigned" : undefined}
            >
              {ts.status === "Rejected" ? "Resubmit Timesheet" : "Submit Timesheet"}
            </button>
            {!reviewer && (
              <span className="warn-text">
                ⚠ No manager or project leader found — contact admin before submitting
              </span>
            )}
          </>
        )}
      </div>

      {/* Submit confirmation modal */}
      {modal?.type === "submit" && (
        <ConfirmModal
          title="Submit Timesheet"
          message={`Submit timesheet for ${weekLabel(weekStart)}?\n\nTotal hours: ${modal.totalHours}h\nReviewer: ${modal.reviewerName}`}
          confirmLabel="Submit"
          onConfirm={modal.onConfirm}
          onCancel={() => setModal(null)}
        />
      )}
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// TEAM APPROVALS — simple list with single Approve action
// ─────────────────────────────────────────────────────────────────────────────

function TeamApprovals({
  currentUser,
  users,
  allTimesheets,
  allTimelogs,
  projects,
  tasks,
  onUpdate,
  showToast,
}) {
  const [filterStatus, setFilterStatus] = useState("Submitted");
  const [modal, setModal] = useState(null);
  const [rejectReason, setRejectReason] = useState("");
  const [detailsTs, setDetailsTs] = useState(null); // timesheet currently shown in the Details popup

  const isAdmin = currentUser.role === "Admin";

  // Team = direct reports (User → Project Leader, Project Leader → Manager).
  // Admin sees everyone.
  const teamUsers = users.filter(
    (u) => u.isActive && (isAdmin || u.managerId === currentUser.id)
  );
  const teamIds = [...teamUsers.map((u) => u.id), currentUser.id];

  const sheets = useMemo(() => {
    const pri = { Submitted: 0, Rejected: 1, Approved: 2, Draft: 3 };
    const dedup = {};
    allTimesheets
      .filter((ts) => teamIds.includes(ts.userId))
      .forEach((ts) => {
        const key = ts.userId + "|" + toDateOnly(ts.weekStart);
        const ex = dedup[key];
        if (!ex || (pri[ts.status] ?? 99) < (pri[ex.status] ?? 99)) {
          dedup[key] = ts;
        }
      });

    let list = Object.values(dedup).filter((s) => s.status !== "Draft");

    if (filterStatus) list = list.filter((s) => s.status === filterStatus);

    list.sort((a, b) => {
      const ord = { Submitted: 0, Rejected: 1, Approved: 2 };
      const ao = ord[a.status] ?? 99;
      const bo = ord[b.status] ?? 99;
      if (ao !== bo) return ao - bo;
      return toDateOnly(b.weekStart).localeCompare(toDateOnly(a.weekStart));
    });
    return list;
  }, [allTimesheets, teamIds, filterStatus]);

  const tsHours = (ts) => {
    const days = weekDays(toDateOnly(ts.weekStart));
    return allTimelogs
      .filter((l) => l.userId === ts.userId && days.includes(toDateOnly(l.date)))
      .reduce((s, l) => s + parseFloat(l.hours || 0), 0);
  };

  const handleApprove = (ts) => {
    setDetailsTs(null); // close the details popup, if open, in favor of the confirm dialog
    setModal({
      type: "confirm",
      title: "Approve Timesheet",
      message: "Are you sure you want to approve this timesheet?",
      confirmLabel: "Approve",
      onConfirm: async () => {
        const result = await onUpdate("approveTs", {
          tsId: ts.id,
          userId: ts.userId,
          weekStart: ts.weekStart,
        });
        setModal(null);
        if (result?.ok === false) {
          showToast(`Couldn't approve timesheet: ${result.error}`);
          return;
        }
        showToast("Timesheet approved");
      },
    });
  };

  const openReject = (ts) => {
    setDetailsTs(null); // close the details popup, if open, in favor of the reject dialog
    setRejectReason("");
    setModal({ type: "reject", ts });
  };

  // Breakdown data for whichever timesheet is currently open in the Details popup
  const detailsBreakdown = useMemo(() => {
    if (!detailsTs) return null;
    return tsDayBreakdown(detailsTs, allTimelogs, tasks, projects);
  }, [detailsTs, allTimelogs, tasks, projects]);

  const handleRejectConfirm = async () => {
    const reason = rejectReason.trim();
    if (!reason || !modal?.ts) return; // guarded by disabled confirm button too
    const ts = modal.ts;
    const result = await onUpdate("rejectTs", {
      tsId: ts.id,
      userId: ts.userId,
      weekStart: ts.weekStart,
      reason,
    });
    setModal(null);
    if (result?.ok === false) {
      showToast(`Couldn't reject timesheet: ${result.error}`);
      return;
    }
    showToast("Timesheet rejected");
  };

  return (
    <>
      {/* Filter panel */}
      <div className="panel" style={{ marginBottom: 16 }}>
        <div className="panel-body row-wrap" style={{ gap: 12 }}>
          <select
            className="form-control"
            style={{ width: 160 }}
            value={filterStatus}
            onChange={(e) => setFilterStatus(e.target.value)}
          >
            <option value="">All Status</option>
            <option value="Submitted">Submitted</option>
            <option value="Approved">Approved</option>
            <option value="Rejected">Rejected</option>
          </select>
        </div>
      </div>

      {/* Approvals table */}
      <div className="panel">
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Employee</th>
                <th>Week</th>
                <th>Total Hours</th>
                <th>Status</th>
                <th>Submitted</th>
                <th>Actions</th>
              </tr>
            </thead>
            <tbody>
              {sheets.length === 0 ? (
                <tr>
                  <td colSpan={6}>
                    <div className="empty-state">
                      <p>No timesheets found</p>
                    </div>
                  </td>
                </tr>
              ) : (
                sheets.map((ts) => {
                  const member = users.find((u) => u.id === ts.userId);
                  const total = tsHours(ts);
                  return (
                    <tr key={ts.id}>
                      <td>
                        <strong>{member?.name || "—"}</strong>
                      </td>
                      <td className="mono-sm">{weekLabel(toDateOnly(ts.weekStart))}</td>
                      <td style={{ fontFamily: "var(--font-mono)" }}>
                        {total.toFixed(2)}h
                      </td>
                      <td>
                        <Badge label={ts.status} />
                        {ts.status === "Rejected" && ts.rejectedReason && (
                          <div
                            style={{
                              fontSize: 11,
                              color: "var(--muted)",
                              marginTop: 4,
                              maxWidth: 200,
                              whiteSpace: "nowrap",
                              overflow: "hidden",
                              textOverflow: "ellipsis",
                            }}
                            title={ts.rejectedReason}
                          >
                            {ts.rejectedReason}
                          </div>
                        )}
                      </td>
                      <td className="mono-sm">{fmtDate(ts.submittedAt)}</td>
                      <td>
                        <button
                          type="button"
                          className="btn btn-secondary btn-sm"
                          onClick={() => setDetailsTs(ts)}
                        >
                          Details
                        </button>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Details popup — full week breakdown with Approve/Reject at the bottom */}
      {detailsTs && detailsBreakdown && (
        <TimesheetDetailsModal
          ts={detailsTs}
          member={users.find((u) => u.id === detailsTs.userId)}
          days={detailsBreakdown.days}
          dayMap={detailsBreakdown.map}
          total={tsHours(detailsTs)}
          onApprove={() => handleApprove(detailsTs)}
          onReject={() => openReject(detailsTs)}
          onClose={() => setDetailsTs(null)}
        />
      )}

      {/* Confirm modal (approve) */}
      {modal?.type === "confirm" && (
        <ConfirmModal
          title={modal.title}
          message={modal.message}
          confirmLabel={modal.confirmLabel}
          onConfirm={modal.onConfirm}
          onCancel={() => setModal(null)}
        />
      )}

      {/* Reject modal — requires a reason, matches the backend's validation */}
      {modal?.type === "reject" && (
        <ConfirmModal
          title="Reject Timesheet"
          message={`Reject ${weekLabel(toDateOnly(modal.ts.weekStart))} for ${
            users.find((u) => u.id === modal.ts.userId)?.name || "this employee"
          }? They'll see this reason and can resubmit.`}
          confirmLabel="Reject"
          danger
          confirmDisabled={!rejectReason.trim()}
          extra={
            <div style={{ marginBottom: 4 }}>
              <label className="label-mono" style={{ display: "block", marginBottom: 6 }}>
                Reason (required)
              </label>
              <textarea
                className="form-control"
                style={{ width: "100%", minHeight: 72, resize: "vertical" }}
                value={rejectReason}
                onChange={(e) => setRejectReason(e.target.value)}
                placeholder="Let them know what needs to change…"
                autoFocus
              />
            </div>
          }
          onConfirm={handleRejectConfirm}
          onCancel={() => setModal(null)}
        />
      )}
    </>
  );
}

// ─────────────────────────────────────────────────────────────────────────────
// MAIN TimesheetsPage — drop-in replacement for your existing component
// ─────────────────────────────────────────────────────────────────────────────

export default function TimesheetsPage({
  user,
  users,
  assignments,
  timesheets,
  timelogs,
  projects,
  tasks,
  onUpdate,
  showToast,
  onNavigate,
}) {
  const [tab, setTab] = useState("mine");

  const isManager = user.role === "Manager" || user.role === "ProjectLeader" || user.role === "Admin";

  // Pending count for badge on Team Approvals tab
  const pendingCount = useMemo(() => {
    if (!isManager) return 0;
    const teamIds = users
      .filter((u) => u.isActive && (user.role === "Admin" || u.managerId === user.id))
      .map((u) => u.id);
    return timesheets.filter(
      (ts) => teamIds.includes(ts.userId) && ts.status === "Submitted"
    ).length;
  }, [timesheets, isManager, user, users]);

  const subtitle = isManager
    ? "Review your logged hours and your team's timesheets"
    : "Review your logged hours for the week and submit for approval";

  return (
    <>
      {/* ── Styles ── */}
      <style>{`
        .panel { background:var(--surface); border:1px solid var(--border); border-radius:8px; overflow:hidden; margin-bottom:16px; }
        .panel-header { padding:14px 18px; border-bottom:1px solid var(--border); display:flex; align-items:center; justify-content:space-between; }
        .panel-header h3 { font-size:13px; font-weight:700; margin:0; }
        .panel-body { padding:16px 18px; }
        .page-header { margin-bottom:20px; }
        .page-header h2 { font-size:22px; font-weight:800; margin:0 0 4px; }
        .page-header p  { color:var(--muted); font-size:13px; margin:0; }
        .row-wrap { display:flex; align-items:center; flex-wrap:wrap; gap:10px; }
        .empty-state { padding:40px; text-align:center; color:var(--muted); }

        .table-wrap { overflow-x:auto; }
        table { width:100%; border-collapse:collapse; font-size:13px; }
        th { padding:10px 12px; text-align:left; font-size:11px; font-weight:700; color:var(--muted); text-transform:uppercase; letter-spacing:.5px; border-bottom:1px solid var(--border); white-space:nowrap; }
        td { padding:10px 12px; border-bottom:1px solid var(--border); vertical-align:middle; }
        tbody tr:last-child td { border-bottom:none; }
        .th-sub  { font-size:10px; color:var(--muted); font-weight:400; }
        .cell-readonly { display:block; text-align:center; font-family:var(--font-mono); font-size:13px; }
        .cell-readonly-btn {
          display:block; width:100%; text-align:center; font-family:var(--font-mono); font-size:13px;
          background:none; border:1px solid transparent; border-radius:6px; color:var(--text);
          padding:6px 4px; cursor:pointer; position:relative; transition:background .15s, border-color .15s;
        }
        .cell-readonly-btn:hover:not(:disabled) { background:var(--surface2); border-color:var(--border); }
        .cell-readonly-btn:disabled { cursor:default; color:var(--muted); }
        .cell-readonly-active { background:var(--surface2); border-color:var(--accent) !important; }
        .cell-entry-count {
          position:absolute; top:-4px; right:2px; background:var(--accent); color:#fff;
          font-size:9px; font-weight:700; line-height:1; padding:2px 4px; border-radius:8px;
        }
        .day-breakdown { border-top:1px solid var(--border); padding:14px 18px; background:var(--surface2); }
        .day-breakdown-header { display:flex; align-items:center; justify-content:space-between; margin-bottom:10px; font-size:13px; }
        .day-breakdown-close { background:none; border:none; color:var(--muted); cursor:pointer; font-size:13px; padding:2px 6px; }
        .day-breakdown-close:hover { color:var(--text); }
        .day-breakdown-table { width:100%; border-collapse:collapse; font-size:12px; }
        .day-breakdown-table th { padding:6px 10px; text-align:left; font-size:10px; font-weight:700; color:var(--muted); text-transform:uppercase; letter-spacing:.5px; border-bottom:1px solid var(--border); }
        .day-breakdown-table td { padding:6px 10px; border-bottom:1px solid var(--border); }
        .day-breakdown-table tr:last-child td { border-bottom:none; }

        .week-strip { display:flex; align-items:center; gap:6px; padding:10px 18px 14px; flex-wrap:wrap; }
        .week-dot {
          width:12px; height:12px; border-radius:50%; border:2px solid transparent; cursor:pointer;
          padding:0; transition:transform .1s;
        }
        .week-dot:hover { transform:scale(1.25); }
        .week-dot-active { border-color:var(--text); }
        .week-dot-gray  { background:var(--muted); }
        .week-dot-amber { background:var(--amber); }
        .week-dot-green { background:var(--green); }
        .week-dot-red   { background:var(--red); }
        .week-dot-legend { display:flex; align-items:center; gap:12px; margin-left:auto; flex-wrap:wrap; }
        .week-dot-legend-item { display:flex; align-items:center; gap:5px; font-size:11px; color:var(--muted); cursor:default; }
        .week-dot-legend-item .week-dot { cursor:default; pointer-events:none; }
        .zero-hours-flag { display:inline-flex; align-items:center; gap:4px; font-size:11px; font-weight:600; color:var(--amber); background:rgba(245,158,11,.12); border:1px solid rgba(245,158,11,.35); border-radius:12px; padding:2px 8px; cursor:default; }

        .badge-amber { background:rgba(245,158,11,.15); color:var(--amber); }
        .badge-red   { background:rgba(248,81,73,.15);  color:var(--red); }
        .cell-total { text-align:center; font-family:var(--font-mono); font-weight:700; color:var(--accent2); }
        .mono-sm { font-family:var(--font-mono); font-size:12px; }
        .mono-accent { font-family:var(--font-mono); color:var(--accent2); font-size:13px; }

        .btn { padding:7px 14px; border-radius:6px; font-size:13px; font-weight:600; cursor:pointer; border:1px solid transparent; transition:opacity .15s; line-height:1; }
        .btn:hover { opacity:.85; }
        .btn:disabled { opacity:.4; cursor:not-allowed; }
        .btn-primary   { background:var(--accent);  color:#fff; border-color:var(--accent); }
        .btn-secondary { background:var(--surface2); color:var(--text); border-color:var(--border); }
        .btn-danger    { background:rgba(248,81,73,.15); color:var(--red); border-color:rgba(248,81,73,.4); }
        .btn-approve   { background:#0f2a1a; color:#34d399; border:1px solid #1a4a2a; }
        .btn-sm { padding:4px 10px; font-size:12px; }

        .badge       { display:inline-block; padding:2px 8px; border-radius:12px; font-size:11px; font-weight:700; }
        .badge-gray  { background:rgba(125,133,144,.15); color:var(--muted); }
        .badge-blue  { background:rgba(56,139,253,.15); color:var(--accent); }
        .badge-green { background:rgba(63,185,80,.15);  color:var(--green); }

        .form-control { background:var(--surface2); border:1px solid var(--border); border-radius:6px; color:var(--text); padding:7px 10px; font-size:13px; }
        .form-control:focus { outline:none; border-color:var(--accent); }
        select.form-control { cursor:pointer; }
        input[type=number].form-control { -moz-appearance:textfield; }
        input[type=number].form-control::-webkit-inner-spin-button,
        input[type=number].form-control::-webkit-outer-spin-button { -webkit-appearance:none; }
        .ts-cell { width:90%; padding:8px 4px !important; text-align:center !important; font-size:14px; }

        .tab-bar { display:flex; border-bottom:1px solid var(--border); margin-bottom:16px; }
        .tab-btn { padding:11px 22px; background:none; border:none; border-bottom:2px solid transparent; font-size:13px; font-weight:600; color:var(--muted); cursor:pointer; transition:color .15s; }
        .tab-btn.active { color:var(--accent2); border-bottom-color:var(--accent); }
        .pending-dot { background:var(--red); color:#fff; font-size:10px; font-weight:700; padding:1px 6px; border-radius:10px; margin-left:6px; }

        .ts-actions { margin-top:12px; display:flex; gap:10px; align-items:center; flex-wrap:wrap; }
        .warn-text { color:var(--amber); font-size:12px; font-weight:600; }
        .label-mono { font-size:11px; font-weight:700; color:var(--muted); font-family:var(--font-mono); text-transform:uppercase; white-space:nowrap; }

        .modal-backdrop { position:fixed; inset:0; background:rgba(0,0,0,.6); z-index:100; display:flex; align-items:center; justify-content:center; }
        .modal-box { background:var(--surface); border:1px solid var(--border); border-radius:10px; padding:24px; min-width:360px; max-width:480px; }
        .modal-title { font-size:16px; font-weight:700; margin:0 0 10px; }
        .modal-msg  { color:var(--muted); font-size:13px; margin:0 0 16px; line-height:1.6; white-space:pre-line; }
        .modal-actions { display:flex; gap:8px; justify-content:flex-end; }

        .modal-box-wide { min-width:600px; max-width:760px; width:90vw; max-height:85vh; overflow-y:auto; }
        .details-modal-head { display:flex; align-items:flex-start; justify-content:space-between; gap:12px; }
        .details-reject-note { margin-top:12px; padding:10px 12px; border-radius:6px; background:rgba(248,81,73,.08); border:1px solid rgba(248,81,73,.4); font-size:12px; line-height:1.5; }
        .details-entries { max-height:280px; overflow-y:auto; border:1px solid var(--border); border-radius:8px; }
        .details-entries .day-breakdown-table { font-size:12px; }
        .details-entries th { position:sticky; top:0; background:var(--surface); }
        .details-notes-cell { max-width:200px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--muted); cursor:default; }
      `}</style>

      {/* ── Page header ── */}
      <div className="page-header">
        <h2>Timesheets</h2>
        <p>{subtitle}</p>
      </div>

      {/* ── Manager/Leader tabs ── */}
      {isManager && (
        <div className="tab-bar">
          <button
            className={`tab-btn ${tab === "mine" ? "active" : ""}`}
            onClick={() => setTab("mine")}
          >
            My Timesheet
          </button>
          <button
            className={`tab-btn ${tab === "team" ? "active" : ""}`}
            onClick={() => setTab("team")}
          >
            Team Approvals
            {pendingCount > 0 && <span className="pending-dot">{pendingCount}</span>}
          </button>
        </div>
      )}

      {/* ── My Timesheet panel ── */}
      {(!isManager || tab === "mine") && (
        <EmployeeTimesheet
          user={user}
          allTimesheets={timesheets}
          allTimelogs={timelogs}
          users={users}
          projects={projects}
          tasks={tasks}
          assignments={assignments}
          onUpdate={onUpdate}
          showToast={showToast}
          onSubmitted={() => setTab("team")}
          onNavigate={onNavigate}
        />
      )}

      {/* ── Team Approvals panel ── */}
      {isManager && tab === "team" && (
        <TeamApprovals
          currentUser={user}
          users={users}
          allTimesheets={timesheets}
          allTimelogs={timelogs}
          projects={projects}
          tasks={tasks}
          onUpdate={onUpdate}
          showToast={showToast}
        />
      )}
    </>
  );
}