import { useState, useMemo, useEffect } from 'react';

// ─────────────────────────────────────────────────────────────────────────────
// SHARED HELPERS (self-contained — mirrors what's already in App.jsx)
// ─────────────────────────────────────────────────────────────────────────────
function localDateStr(date = new Date()) {
  const d = new Date(date);
  const yr = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const dy = String(d.getDate()).padStart(2, '0');
  return `${yr}-${mo}-${dy}`;
}

// The backend stores log dates as real DB columns and commonly returns them
// as full ISO timestamps, e.g. "2026-08-29T00:00:00.000Z", instead of a
// plain "2026-08-29" string. Every comparison against a plain YYYY-MM-DD
// cell date needs this normalization first, or matching silently fails even
// though the underlying day is correct (see TimesheetsPage.jsx's toDateOnly).
function toDateOnly(value) {
  if (!value) return '';
  const str = String(value);
  if (/^\d{4}-\d{2}-\d{2}$/.test(str)) return str;
  if (str.length >= 10) return str.slice(0, 10);
  const d = new Date(str);
  return Number.isNaN(d.getTime()) ? '' : localDateStr(d);
}

const MONTH_NAMES = [
  'January', 'February', 'March', 'April', 'May', 'June',
  'July', 'August', 'September', 'October', 'November', 'December',
];
const DAY_LABELS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

// A standard workday is treated as 9h — anything logged beyond that on a
// given day is broken out separately as "OT" (overtime), both in the grid
// cell marker and the day details popup.
const STANDARD_DAY_HOURS = 9;

// Which occurrence of its weekday this date is within its month (1st, 2nd, 3rd…)
function nthWeekdayOfMonth(date) {
  return Math.ceil(date.getDate() / 7);
}

// Weekly-off rule: every Sunday, plus the 2nd and 4th Saturday of the month.
export function isWeeklyOff(date) {
  const day = date.getDay();
  if (day === 0) return true;
  if (day === 6) {
    const nth = nthWeekdayOfMonth(date);
    return nth === 2 || nth === 4;
  }
  return false;
}

// Builds a 7-wide grid of weeks covering the given month, including the
// leading/trailing days from adjacent months needed to fill each row.
function buildMonthGrid(year, month) {
  const firstOfMonth = new Date(year, month, 1);
  const startOffset = firstOfMonth.getDay(); // 0 = Sunday
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const totalCells = Math.ceil((startOffset + daysInMonth) / 7) * 7;

  const gridStart = new Date(year, month, 1 - startOffset);
  const cells = [];
  for (let i = 0; i < totalCells; i++) {
    const d = new Date(gridStart);
    d.setDate(gridStart.getDate() + i);
    cells.push({
      date: d,
      iso: localDateStr(d),
      inMonth: d.getMonth() === month,
    });
  }

  const weeks = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  return weeks;
}

// Decimal hours -> "HH:MM", used for the summary stat cards (matches the
// classic attendance-tracker look this view is modeled on).
function hoursToHHMM(hours) {
  if (!hours || hours <= 0) return '00:00';
  const totalMinutes = Math.round(hours * 60);
  const hh = Math.floor(totalMinutes / 60);
  const mm = totalMinutes % 60;
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

// Raw totals for one month, capped at `capIso` (today, for the current month;
// the month's last day, for any month fully in the past).
function monthRawStats(year, month, userId, timelogs, capIso) {
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  let totalHours = 0;
  let elapsedWorkingDays = 0;
  let presentDays = 0;

  for (let day = 1; day <= daysInMonth; day++) {
    const d = new Date(year, month, day);
    const iso = localDateStr(d);
    if (iso > capIso) break; // hasn't happened yet
    if (isWeeklyOff(d)) continue;

    elapsedWorkingDays++;
    const hrs = timelogs
      .filter((l) => l.userId === userId && toDateOnly(l.date) === iso)
      .reduce((sum, l) => sum + parseFloat(l.hours || 0), 0);
    totalHours += hrs;
    if (hrs > 0) presentDays++;
  }

  return { totalHours, elapsedWorkingDays, presentDays };
}

// Count of days in the month (capped at `capIso`) where the user logged
// more than STANDARD_DAY_HOURS — regardless of whether that day was a
// scheduled working day or a weekly off. Used by Team Overview mode.
function monthOtDays(year, month, userId, timelogs, capIso) {
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  let otDays = 0;

  for (let day = 1; day <= daysInMonth; day++) {
    const d = new Date(year, month, day);
    const iso = localDateStr(d);
    if (iso > capIso) break;

    const hrs = timelogs
      .filter((l) => l.userId === userId && toDateOnly(l.date) === iso)
      .reduce((sum, l) => sum + parseFloat(l.hours || 0), 0);
    if (hrs > STANDARD_DAY_HOURS) otDays++;
  }

  return otDays;
}

// ─────────────────────────────────────────────────────────────────────────────
// CALENDAR PAGE
// ─────────────────────────────────────────────────────────────────────────────
export default function CalendarPage({ user, users, timelogs, projects, tasks, showToast }) {
  const today = new Date();
  const todayIso = localDateStr(today);

  const TEAM_OVERVIEW = '__team_overview__'; // sentinel value for the user-picker, not a real user id

  const [cursor, setCursor] = useState(() => ({ year: today.getFullYear(), month: today.getMonth() }));
  const [selectedUserId, setSelectedUserId] = useState(user.id);

  const isManager = user.role === 'Admin' || user.role === 'Manager' || user.role === 'ProjectLeader';

  // Team the current user can switch the calendar to view
  const teamOptions = useMemo(() => {
    if (!isManager) return [];
    const pool =
      user.role === 'Admin'
        ? users.filter((u) => u.isActive)
        : users.filter((u) => u.managerId === user.id && u.isActive);
    return pool.slice().sort((a, b) => a.name.localeCompare(b.name));
  }, [isManager, users, user]);

  const selectedUser = users.find((u) => u.id === selectedUserId) || user;
  const isTeamOverview = selectedUserId === TEAM_OVERVIEW;
  const [selectedDayIso, setSelectedDayIso] = useState(null); // day currently open in the details popup

  // Close the day details popup on Escape, in addition to backdrop-click / Close button
  useEffect(() => {
    if (!selectedDayIso) return;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setSelectedDayIso(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [selectedDayIso]);

  const goToMonth = (offset) => {
    setCursor((c) => {
      const d = new Date(c.year, c.month + offset, 1);
      return { year: d.getFullYear(), month: d.getMonth() };
    });
  };

  const goToToday = () => {
    setCursor({ year: today.getFullYear(), month: today.getMonth() });
  };

  const weeks = useMemo(() => buildMonthGrid(cursor.year, cursor.month), [cursor]);

  // Per-day hours lookup for the selected user, scoped to the visible month
  const hoursByDay = useMemo(() => {
    const map = {};
    timelogs
      .filter((l) => l.userId === selectedUserId)
      .forEach((l) => {
        const iso = toDateOnly(l.date);
        map[iso] = (map[iso] || 0) + parseFloat(l.hours || 0);
      });
    return map;
  }, [timelogs, selectedUserId]);

  // Full entry breakdown (project/task/notes) for whichever day is open in the popup
  const selectedDayEntries = useMemo(() => {
    if (!selectedDayIso) return [];
    return timelogs
      .filter((l) => l.userId === selectedUserId && toDateOnly(l.date) === selectedDayIso)
      .map((l) => {
        const task = tasks?.find((t) => t.id === l.taskId);
        const project = projects?.find((p) => p.id === (l.projectId || task?.projectId));
        return {
          id: l.id,
          hours: parseFloat(l.hours || 0),
          taskName: task?.name || 'Unknown Task',
          projectName: project?.name || '—',
          notes: l.notes || '',
        };
      })
      .sort((a, b) => b.hours - a.hours);
  }, [selectedDayIso, selectedUserId, timelogs, tasks, projects]);

  // Stats for the visible month, capped at "today" if it's the current month
  const isCurrentMonthVisible = cursor.year === today.getFullYear() && cursor.month === today.getMonth();
  const daysInVisibleMonth = new Date(cursor.year, cursor.month + 1, 0).getDate();
  const visibleCapIso = isCurrentMonthVisible
    ? todayIso
    : localDateStr(new Date(cursor.year, cursor.month, daysInVisibleMonth));
  const isFutureMonth = new Date(cursor.year, cursor.month, 1) > new Date(today.getFullYear(), today.getMonth(), 1);

  // Team Overview mode: one row per team member for the visible month —
  // avg hours, penalty days, and OT days — so a manager can spot attendance
  // issues without clicking through each person individually.
  const teamOverviewRows = useMemo(() => {
    if (!isTeamOverview) return [];
    return teamOptions
      .map((member) => {
        const memberStats = monthRawStats(cursor.year, cursor.month, member.id, timelogs, visibleCapIso);
        const otDays = monthOtDays(cursor.year, cursor.month, member.id, timelogs, visibleCapIso);
        const avgWorkHrs = memberStats.elapsedWorkingDays ? memberStats.totalHours / memberStats.elapsedWorkingDays : 0;
        const avgActualWorkHrs = memberStats.presentDays ? memberStats.totalHours / memberStats.presentDays : 0;
        const penaltyDays = Math.max(0, memberStats.elapsedWorkingDays - memberStats.presentDays);
        return { member, avgWorkHrs, avgActualWorkHrs, penaltyDays, otDays, elapsedWorkingDays: memberStats.elapsedWorkingDays };
      })
      .sort((a, b) => b.penaltyDays - a.penaltyDays || b.otDays - a.otDays || a.member.name.localeCompare(b.member.name));
  }, [isTeamOverview, teamOptions, cursor, timelogs, visibleCapIso]);

  const stats = useMemo(
    () => monthRawStats(cursor.year, cursor.month, selectedUserId, timelogs, visibleCapIso),
    [cursor, selectedUserId, timelogs, visibleCapIso]
  );

  // Same stats for the previous month, to drive the "+X% from <month>" deltas
  const prevMonthDate = new Date(cursor.year, cursor.month - 1, 1);
  const prevDaysInMonth = new Date(prevMonthDate.getFullYear(), prevMonthDate.getMonth() + 1, 0).getDate();
  const prevCapIso = localDateStr(new Date(prevMonthDate.getFullYear(), prevMonthDate.getMonth(), prevDaysInMonth));
  const prevStats = useMemo(
    () => monthRawStats(prevMonthDate.getFullYear(), prevMonthDate.getMonth(), selectedUserId, timelogs, prevCapIso),
    [prevMonthDate.getFullYear(), prevMonthDate.getMonth(), selectedUserId, timelogs, prevCapIso]
  );

  const avgWorkHrs = stats.elapsedWorkingDays ? stats.totalHours / stats.elapsedWorkingDays : 0;
  const avgActualWorkHrs = stats.presentDays ? stats.totalHours / stats.presentDays : 0;
  const penaltyDays = Math.max(0, stats.elapsedWorkingDays - stats.presentDays);

  const prevAvgWorkHrs = prevStats.elapsedWorkingDays ? prevStats.totalHours / prevStats.elapsedWorkingDays : 0;
  const prevAvgActualWorkHrs = prevStats.presentDays ? prevStats.totalHours / prevStats.presentDays : 0;

  const pctDelta = (current, prev) => {
    if (!prev) return null;
    return ((current - prev) / prev) * 100;
  };
  const workHrsDelta = pctDelta(avgWorkHrs, prevAvgWorkHrs);
  const actualWorkHrsDelta = pctDelta(avgActualWorkHrs, prevAvgActualWorkHrs);

  const renderDelta = (delta) => {
    if (delta === null || !isFinite(delta) || stats.elapsedWorkingDays === 0) {
      return <span className="cal-stat-sub cal-stat-sub-muted cal-no-data">No data yet</span>;
    }
    const rounded = Math.round(delta);
    const sign = rounded > 0 ? '+' : '';
    const cls = rounded > 0 ? 'cal-delta-up' : rounded < 0 ? 'cal-delta-down' : 'cal-delta-flat';
    return (
      <span className={`cal-stat-sub ${cls}`}>
        {sign}
        {rounded}% <span className="cal-long">From {MONTH_NAMES[prevMonthDate.getMonth()]}</span><span className="cal-short">vs {MONTH_NAMES[prevMonthDate.getMonth()].slice(0, 3)}</span>
      </span>
    );
  };

  const userSelect = isManager && (
            <select
              className="form-control cal-user-select"
              aria-label="Whose calendar"
              value={selectedUserId}
              onChange={(e) => setSelectedUserId(e.target.value)}
            >
              <option value={user.id}>My Calendar</option>
              {teamOptions.length > 0 ? (
                <>
                  <option value={TEAM_OVERVIEW}>Team Overview</option>
                  {teamOptions
                    .filter((u) => u.id !== user.id)
                    .map((u) => (
                      <option key={u.id} value={u.id}>
                        {u.name}
                      </option>
                    ))}
                </>
              ) : (
                <option value="" disabled>
                  No team members assigned
                </option>
              )}
            </select>
  );

  return (
    <>
      <div className="page-header cal-header">
        <h2>Calendar</h2>
        <p>Monthly view of logged hours and weekly offs</p>
        {isManager ? <div className="cal-header-picker">{userSelect}</div> : null}
      </div>

      <div className="cal-top">
      {/* ── Summary stat cards (hidden in Team Overview — per-member, not aggregate) ── */}
      {!isTeamOverview && (
        <div className="stats-grid cal-stats" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(200px, 1fr))' }}>
          <div className="stat-card">
            <div className="label"><span className="cal-long">Avg. Work Hrs</span><span className="cal-short">Avg hrs</span></div>
            <div className="value">{hoursToHHMM(avgWorkHrs)}</div>
            {renderDelta(workHrsDelta)}
          </div>
          <div className="stat-card">
            <div className="label"><span className="cal-long">Avg. Actual Work Hrs</span><span className="cal-short">Actual avg</span></div>
            <div className="value">{hoursToHHMM(avgActualWorkHrs)}</div>
            {renderDelta(actualWorkHrsDelta)}
          </div>
          <div className="stat-card">
            <div className="label"><span className="cal-long">Penalty Days</span><span className="cal-short">Penalty</span></div>
            <div className="value">{penaltyDays}</div>
            <span className="cal-stat-sub cal-stat-sub-muted">
              <span className="cal-long">{stats.elapsedWorkingDays} working day{stats.elapsedWorkingDays === 1 ? '' : 's'} so far</span>
              <span className="cal-short">of {stats.elapsedWorkingDays} day{stats.elapsedWorkingDays === 1 ? '' : 's'}</span>
            </span>
          </div>
        </div>
      )}

      {/* ── Month navigator ── */}
      <div className="panel cal-nav-panel" style={{ marginBottom: 16 }}>
        <div className="cal-nav-bar">
          <div className="cal-month-switcher">
            <button
              type="button"
              className="cal-nav-arrow"
              onClick={() => goToMonth(-1)}
              title="Previous month"
              aria-label="Previous month"
            >
              ‹
            </button>
            <span className="cal-month-label">
              <span className="cal-long">{MONTH_NAMES[cursor.month]}</span><span className="cal-short">{MONTH_NAMES[cursor.month].slice(0, 3)}</span> {cursor.year}
            </span>
            {!isCurrentMonthVisible && (
              <button type="button" className="cal-today-btn cal-today-inline" onClick={goToToday}>
                Today
              </button>
            )}
            <button
              type="button"
              className="cal-nav-arrow"
              onClick={() => goToMonth(1)}
              title="Next month"
              aria-label="Next month"
            >
              ›
            </button>
          </div>
          {!isCurrentMonthVisible && (
            <button type="button" className="cal-today-btn" onClick={goToToday}>
              Today
            </button>
          )}
          {userSelect}
        </div>
      </div>

      </div>

      {/* ── Calendar grid ── */}
      {!isTeamOverview ? (
      <div className="panel">
        <div className="cal-grid">
          <div className="cal-week cal-week-head">
            {DAY_LABELS.map((d) => (
              <div key={d} className="cal-head-cell">
                {d}
              </div>
            ))}
          </div>
          {weeks.map((week, wi) => (
            <div className="cal-week" key={wi}>
              {week.map((cell) => {
                const isToday = cell.iso === todayIso;
                const isFuture = cell.iso > todayIso;
                const off = isWeeklyOff(cell.date);
                const hrs = hoursByDay[cell.iso] || 0;
                const workedOnOff = off && hrs > 0; // logged hours on a weekly-off day (overtime)
                const isLongDay = !off && hrs > STANDARD_DAY_HOURS; // more than a standard day, on a regular working day only
                const excessHours = isLongDay ? hrs - STANDARD_DAY_HOURS : 0;

                let cellClass = 'cal-cell';
                if (!cell.inMonth) cellClass += ' cal-cell-outside';
                else if (isLongDay) cellClass += ' cal-cell-long';
                else if (workedOnOff) cellClass += ' cal-cell-ot';
                else if (off) cellClass += ' cal-cell-off';
                else if (isFuture) cellClass += ' cal-cell-future';
                else if (hrs > 0) cellClass += ' cal-cell-present';
                else cellClass += ' cal-cell-absent';

                const clickable = cell.inMonth && !isFuture;

                return (
                  <div
                    key={cell.iso}
                    className={cellClass + (clickable ? ' cal-cell-clickable' : '')}
                    onClick={clickable ? () => setSelectedDayIso(cell.iso) : undefined}
                    role={clickable ? 'button' : undefined}
                    tabIndex={clickable ? 0 : undefined}
                    onKeyDown={
                      clickable
                        ? (e) => {
                            if (e.key === 'Enter' || e.key === ' ') {
                              e.preventDefault();
                              setSelectedDayIso(cell.iso);
                            }
                          }
                        : undefined
                    }
                  >
                    <div className="cal-cell-top">
                      <span className={`cal-date-num ${isToday ? 'cal-date-today' : ''}`}>
                        {cell.date.getDate()}
                      </span>
                    </div>
                    {cell.inMonth && (
                      <div className="cal-cell-marker">
                        {isLongDay ? (
                          <span className="cal-marker-long">
                            {hrs.toFixed(2)}h
                            <span className="cal-marker-ot-tag cal-marker-ot-tag-long">OT - {excessHours.toFixed(2)}h</span>
                          </span>
                        ) : workedOnOff ? (
                          <span className="cal-marker-ot">
                            {hrs.toFixed(2)}h <span className="cal-marker-ot-tag">OT</span>
                          </span>
                        ) : off ? (
                          <span className="cal-marker-off">WO</span>
                        ) : isFuture ? null : hrs > 0 ? (
                          <span className="cal-marker-hours">{hrs.toFixed(2)}h</span>
                        ) : (
                          <span className="cal-marker-absent">A</span>
                        )}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          ))}
        </div>
        <div className="cal-legend">
          <span className="cal-legend-item">
            <span className="cal-swatch cal-swatch-present" /> Hours logged
          </span>
          <span className="cal-legend-item">
            <span className="cal-swatch cal-swatch-absent" /> Absent (0h)
          </span>
          <span className="cal-legend-item">
            <span className="cal-swatch cal-swatch-off" /> Weekly off
          </span>
          <span className="cal-legend-item">
            <span className="cal-swatch cal-swatch-ot" /> Worked on off day
          </span>
          <span className="cal-legend-item">
            <span className="cal-swatch cal-swatch-long" /> More than 9h logged
          </span>
          <span className="cal-legend-item">
            <span className="cal-swatch cal-swatch-future" /> Upcoming
          </span>
        </div>
      </div>
      ) : (
        <div className="panel">
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Avg Work Hrs</th>
                  <th>Avg Actual Work Hrs</th>
                  <th>Penalty Days</th>
                  <th>OT Days</th>
                </tr>
              </thead>
              <tbody>
                {teamOverviewRows.length === 0 ? (
                  <tr>
                    <td colSpan={5}>
                      <div className="empty-state" style={{ padding: 24 }}>No team members found</div>
                    </td>
                  </tr>
                ) : (
                  teamOverviewRows.map((row) => (
                    <tr
                      key={row.member.id}
                      className="cal-overview-row"
                      onClick={() => setSelectedUserId(row.member.id)}
                    >
                      <td><strong>{row.member.name}</strong></td>
                      <td style={{ fontFamily: 'var(--font-mono)' }}>{hoursToHHMM(row.avgWorkHrs)}</td>
                      <td style={{ fontFamily: 'var(--font-mono)' }}>{hoursToHHMM(row.avgActualWorkHrs)}</td>
                      <td>
                        {row.penaltyDays > 0 ? (
                          <span className="cal-overview-penalty">{row.penaltyDays}</span>
                        ) : (
                          <span className="cal-stat-sub-muted">0</span>
                        )}
                      </td>
                      <td>
                        {row.otDays > 0 ? (
                          <span className="cal-overview-ot">{row.otDays}</span>
                        ) : (
                          <span className="cal-stat-sub-muted">0</span>
                        )}
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
          <div className="cal-legend">
            <span className="cal-legend-item cal-stat-sub-muted">
              Click a row to open that person's calendar · sorted by Penalty Days, then OT Days
            </span>
          </div>
        </div>
      )}

      {/* ── Day details popup ── */}
      {selectedDayIso && (
        <div className="cal-modal-backdrop" onClick={() => setSelectedDayIso(null)}>
          <div className="cal-modal-box" onClick={(e) => e.stopPropagation()}>
            {(() => {
              const dayTotal = selectedDayEntries.reduce((s, e) => s + e.hours, 0);
              const dayIsOff = isWeeklyOff(new Date(selectedDayIso + 'T00:00:00'));
              const dayIsLong = !dayIsOff && dayTotal > STANDARD_DAY_HOURS;
              const dayExcess = dayIsLong ? dayTotal - STANDARD_DAY_HOURS : 0;
              return (
                <>
                  <div className="cal-modal-head">
                    <div>
                      <h3 className="cal-modal-title">{selectedUser.name}</h3>
                      <p className="cal-modal-sub">
                        {new Date(selectedDayIso + 'T00:00:00').toLocaleDateString('en-GB', {
                          weekday: 'long',
                          day: '2-digit',
                          month: 'long',
                          year: 'numeric',
                        })}
                      </p>
                    </div>
                    <div style={{ textAlign: 'right' }}>
                      <span className="cal-modal-total">{dayTotal.toFixed(2)}h</span>
                      {dayIsLong && (
                        <div className="cal-modal-ot-inline">OT - {dayExcess.toFixed(2)}h</div>
                      )}
                    </div>
                  </div>

                  {dayIsOff && selectedDayEntries.length > 0 && (
                    <div className="cal-modal-ot-note">⚠ Hours logged on a weekly-off day</div>
                  )}
                  {dayIsLong && (
                    <div className="cal-modal-ot-note cal-modal-ot-note-long">
                      ⚠ {dayTotal.toFixed(2)}h logged — {STANDARD_DAY_HOURS}h shift + {dayExcess.toFixed(2)}h overtime
                    </div>
                  )}
                </>
              );
            })()}

            <div className="cal-modal-entries">
              {selectedDayEntries.length === 0 ? (
                <div className="cal-modal-empty">No hours logged on this day</div>
              ) : (
                <table className="cal-modal-table">
                  <thead>
                    <tr>
                      <th>Project</th>
                      <th>Task</th>
                      <th>Notes</th>
                      <th style={{ textAlign: 'right' }}>Hours</th>
                    </tr>
                  </thead>
                  <tbody>
                    {selectedDayEntries.map((e) => (
                      <tr key={e.id}>
                        <td>{e.projectName}</td>
                        <td>{e.taskName}</td>
                        <td className="cal-modal-notes" title={e.notes || ''}>
                          {e.notes ? e.notes : <span className="cal-stat-sub-muted">—</span>}
                        </td>
                        <td style={{ textAlign: 'right', fontFamily: 'var(--font-mono)' }}>
                          {e.hours.toFixed(2)}h
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </div>

            <div className="cal-modal-actions">
              <button type="button" className="btn btn-secondary" onClick={() => setSelectedDayIso(null)}>
                Close
              </button>
            </div>
          </div>
        </div>
      )}

      <style>{`
        /* Month navigator bar */
        .cal-nav-panel { padding:0; }
        .cal-nav-bar {
          display:flex; align-items:center; gap:14px; flex-wrap:wrap;
          padding:14px 18px;
        }
        .cal-month-switcher {
          display:flex; align-items:center; gap:2px;
          background:var(--surface2); border:1px solid var(--border);
          border-radius:10px; padding:4px;
        }
        .cal-nav-arrow {
          width:30px; height:30px; display:flex; align-items:center; justify-content:center;
          border:none; background:transparent; border-radius:7px; cursor:pointer;
          font-size:18px; line-height:1; color:var(--text); transition:background .12s, color .12s;
        }
        .cal-nav-arrow:hover { background:var(--surface); color:var(--accent); }
        .cal-nav-arrow:active { transform:scale(.94); }
        .cal-month-label {
          font-family:var(--font-display); font-size:15px; font-weight:800;
          min-width:150px; text-align:center; padding:0 4px; letter-spacing:-.2px;
        }
        .cal-today-btn {
          border:1px solid var(--accent2); background:rgba(59,130,246,.08); color:var(--accent2);
          font-size:12px; font-weight:700; border-radius:8px; padding:7px 14px; cursor:pointer;
          transition:background .12s, transform .12s;
        }
        .cal-today-btn:hover { background:rgba(59,130,246,.16); }
        .cal-today-btn:active { transform:scale(.96); }
        .cal-user-select { margin-left:auto; max-width:220px; }

        .cal-stat-sub { font-size:11px; margin-top:4px; display:inline-block; }
        .cal-stat-sub-muted { color:var(--muted); }
        .cal-delta-up   { color:var(--green); }
        .cal-delta-down { color:var(--red); }
        .cal-delta-flat { color:var(--muted); }

        /* Full-width container, standard cell sizing */
        .cal-grid { padding: 4px 12px 0; }
        .cal-week { display:grid; grid-template-columns:repeat(7, 1fr); gap:8px; margin-bottom:8px; }
        .cal-week-head { margin-bottom:4px; }
        .cal-head-cell {
          text-align:center; font-size:11px; font-weight:700; letter-spacing:.6px;
          text-transform:uppercase; color:var(--muted); font-family:var(--font-mono); padding-bottom:4px;
        }

        .cal-cell {
          min-height:78px; border-radius:8px; border:1px solid var(--border);
          background:var(--surface); padding:8px; display:flex; flex-direction:column;
          justify-content:space-between; transition:box-shadow .12s, border-color .12s;
        }
        .cal-cell:hover { border-color:var(--border2); }
        .cal-cell-outside { background:transparent; border-color:transparent; opacity:.35; }
        .cal-cell-off { background:var(--surface2); }
        .cal-cell-future { background:var(--surface); }
        .cal-cell-present { background:rgba(34,197,94,.08); border-color:rgba(34,197,94,.3); }
        .cal-cell-absent { background:rgba(239,68,68,.07); border-color:rgba(239,68,68,.28); }
        .cal-cell-ot { background:rgba(245,158,11,.1); border-color:rgba(245,158,11,.4); }
        .cal-cell-long { background:rgba(59,130,246,.1); border-color:rgba(59,130,246,.4); }
        .cal-cell-clickable { cursor:pointer; }
        .cal-cell-clickable:hover { box-shadow:0 2px 10px rgba(0,0,0,.12); border-color:var(--accent2); }
        .cal-cell-clickable:focus-visible { outline:2px solid var(--accent); outline-offset:1px; }

        .cal-cell-top { display:flex; justify-content:flex-start; }
        .cal-date-num { font-size:12px; font-weight:700; color:var(--text); font-family:var(--font-mono); }
        .cal-date-today {
          display:inline-flex; align-items:center; justify-content:center;
          width:20px; height:20px; border-radius:50%; background:var(--accent); color:#fff;
        }

        .cal-cell-marker { text-align:right; font-family:var(--font-mono); font-size:12px; }
        .cal-marker-hours { color:var(--green); font-weight:700; }
        .cal-marker-absent { color:var(--red); font-weight:800; }
        .cal-marker-ot { color:var(--amber); font-weight:700; }
        .cal-marker-ot-tag { font-size:9px; font-weight:700; background:rgba(245,158,11,.18); border-radius:4px; padding:1px 3px; margin-left:2px; }
        .cal-marker-long { color:var(--accent); font-weight:700; }
        .cal-marker-ot-tag-long { background:rgba(59,130,246,.18); color:var(--accent); }
        .cal-marker-off { color:var(--muted); font-weight:700; letter-spacing:.5px; }

        .cal-legend { display:flex; gap:16px; flex-wrap:wrap; padding:14px 12px 16px; border-top:1px solid var(--border); margin-top:8px; }
        .cal-legend-item { display:flex; align-items:center; gap:6px; font-size:12px; color:var(--muted); }
        .cal-swatch { width:10px; height:10px; border-radius:3px; display:inline-block; }
        .cal-swatch-present { background:rgba(34,197,94,.5); border:1px solid rgba(34,197,94,.7); }
        .cal-swatch-absent  { background:rgba(239,68,68,.4); border:1px solid rgba(239,68,68,.7); }
        .cal-swatch-off     { background:var(--surface2); border:1px solid var(--border2); }
        .cal-swatch-future  { background:var(--surface); border:1px solid var(--border); }

        /* Team Overview table */
        .cal-overview-row { cursor:pointer; }
        .cal-overview-row:hover { background:var(--surface2); }
        .cal-overview-penalty {
          display:inline-block; font-family:var(--font-mono); font-weight:700; color:var(--red);
          background:rgba(239,68,68,.1); border-radius:5px; padding:2px 8px;
        }
        .cal-overview-ot {
          display:inline-block; font-family:var(--font-mono); font-weight:700; color:var(--accent);
          background:rgba(59,130,246,.1); border-radius:5px; padding:2px 8px;
        }
        .cal-swatch-ot      { background:rgba(245,158,11,.35); border:1px solid rgba(245,158,11,.7); }
        .cal-swatch-long    { background:rgba(59,130,246,.35); border:1px solid rgba(59,130,246,.7); }

        /* Day details popup */
        .cal-modal-backdrop {
          position:fixed; inset:0; background:rgba(15,18,28,.5); display:flex;
          align-items:center; justify-content:center; z-index:1000; padding:16px;
        }
        .cal-modal-box {
          background:var(--surface); border:1px solid var(--border); border-radius:10px;
          padding:22px; width:520px; max-width:100%; max-height:80vh; overflow-y:auto;
        }
        .cal-modal-head { display:flex; align-items:flex-start; justify-content:space-between; gap:12px; }
        .cal-modal-title { font-size:16px; font-weight:700; margin:0 0 2px; }
        .cal-modal-sub { font-size:12px; color:var(--muted); margin:0; }
        .cal-modal-total { font-family:var(--font-mono); font-weight:700; font-size:14px; color:var(--green); white-space:nowrap; }
        .cal-modal-ot-inline { font-family:var(--font-mono); font-size:11px; font-weight:700; color:var(--accent); margin-top:2px; }
        .cal-modal-ot-note {
          margin-top:10px; font-size:12px; font-weight:600; color:var(--amber);
          background:rgba(245,158,11,.1); border:1px solid rgba(245,158,11,.35);
          border-radius:6px; padding:6px 10px;
        }
        .cal-modal-ot-note-long {
          color:var(--accent);
          background:rgba(59,130,246,.1); border-color:rgba(59,130,246,.35);
        }
        .cal-modal-entries { margin-top:16px; border:1px solid var(--border); border-radius:8px; max-height:280px; overflow-y:auto; }
        .cal-modal-empty { padding:24px; text-align:center; color:var(--muted); font-size:13px; }
        .cal-modal-table { width:100%; border-collapse:collapse; font-size:12px; }
        .cal-modal-table th {
          position:sticky; top:0; background:var(--surface); text-align:left; font-weight:700;
          font-size:11px; text-transform:uppercase; letter-spacing:.4px; color:var(--muted);
          padding:8px 10px; border-bottom:1px solid var(--border);
        }
        .cal-modal-table td { padding:8px 10px; border-bottom:1px solid var(--border); vertical-align:top; }
        .cal-modal-table tr:last-child td { border-bottom:none; }
        .cal-modal-notes { max-width:160px; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; color:var(--muted); }
        .cal-modal-actions { display:flex; justify-content:flex-end; margin-top:16px; }

        @media (max-width: 720px) {
          .cal-cell { min-height:58px; padding:6px; }
          .cal-head-cell { font-size:9px; }
          .cal-user-select { margin-left:0; max-width:100%; width:100%; }
        }
      `}</style>
    </>
  );
}