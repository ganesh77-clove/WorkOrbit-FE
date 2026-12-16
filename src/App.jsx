import { useEffect, useMemo, useRef, useState, useCallback, Component, Fragment } from 'react';
import { createPortal } from 'react-dom';
import { io } from 'socket.io-client';
import TimesheetsPage, { ConfirmModal, toDateOnly } from './TimesheetsPage.jsx';
import CalendarPage, { isWeeklyOff } from './CalendarPage.jsx';
import { NotificationCenter, TaskCommentDrawer, useNotificationAlerts, ToastPopupStack } from './Newfeatures.jsx';

// ──────────────────────────────────────────────────────────────
// API CONFIGURATION
// ──────────────────────────────────────────────────────────────
const API_BASE = (typeof window !== 'undefined' && window.location.hostname !== 'localhost')
  ? `https://${window.location.hostname}/api`
  : 'http://localhost:3000/api';

// Socket.IO connects to the server root, not /api — same host/port,
// just without the REST path prefix.
const SOCKET_BASE = API_BASE.replace(/\/api\/?$/, '');

const API = {
  get token() {
    return sessionStorage.getItem('pp_token');
  },
  setToken(token) {
    if (token) sessionStorage.setItem('pp_token', token);
    else sessionStorage.removeItem('pp_token');
  },
  async fetch(path, options = {}) {
    const headers = { 'Content-Type': 'application/json', ...(options.headers || {}) };
    const token = this.token;
    if (token) headers.Authorization = `Bearer ${token}`;
    const url = path.startsWith('http') ? path : `${API_BASE}${path}`;
    const res = await window.fetch(url, { ...options, headers });
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || res.statusText || 'Request failed');
    return body;
  },
  async login(identifier, password) {
    const trimmed = (identifier || '').trim();
    const payload = trimmed.includes('@') ? { email: trimmed, password } : { empId: trimmed, password };
    return this.fetch('/auth/login', { method: 'POST', body: JSON.stringify(payload) });
  },
  async me() {
    const data = await this.fetch('/auth/me');
    return data.user;
  },
  async lookupName(empId) {
    try {
      const data = await this.fetch(`/auth/lookup-name?empId=${encodeURIComponent(empId)}`);
      return data.name || null;
    } catch {
      return null;
    }
  },
};

// ──────────────────────────────────────────────────────────────
// DATABASE LAYER - API-BASED
// ──────────────────────────────────────────────────────────────
const DB = {
  table(key) {
    return {
      async all() {
        try {
          const endpoint = {
            'pp_users': '/users',
            'pp_projects': '/projects',
            'pp_tasks': '/tasks',
            'pp_assignments': '/assignments',
            'pp_timelogs': '/timelogs',
            'pp_timesheets': '/timesheets',
            'pp_departments': '/departments',
          }[key];
          if (!endpoint) throw new Error(`Unknown table: ${key}`);
          const data = await API.fetch(endpoint);
          // Map backend field names to frontend field names
          return Array.isArray(data) ? data.map(item => mapFields(key, item, 'toFrontend')) : [];
        } catch (err) {
          console.error(`DB.table('${key}').all() error:`, err);
          return [];
        }
      },
      async get(id) {
        try {
          const endpoint = {
            'pp_users': `/users/${id}`,
            'pp_projects': `/projects/${id}`,
            'pp_tasks': `/tasks/${id}`,
            'pp_assignments': `/assignments/${id}`,
            'pp_timelogs': `/timelogs/${id}`,
            'pp_timesheets': `/timesheets/${id}`,
            'pp_departments': `/departments/${id}`,
          }[key];
          if (!endpoint) throw new Error(`Unknown table: ${key}`);
          const data = await API.fetch(endpoint);
          return data ? mapFields(key, data, 'toFrontend') : null;
        } catch (err) {
          console.error(`DB.table('${key}').get(${id}) error:`, err);
          return null;
        }
      },
      where(fn) {
        // Note: Filtering on client side for now (could be optimized with query params)
        return this.all().then(items => items.filter(fn));
      },
      async create(data) {
        try {
          const endpoint = {
            'pp_users': '/users',
            'pp_projects': '/projects',
            'pp_tasks': '/tasks',
            'pp_assignments': '/assignments',
            'pp_timelogs': '/timelogs',
            'pp_timesheets': '/timesheets',
            'pp_departments': '/departments',
          }[key];
          if (!endpoint) throw new Error(`Unknown table: ${key}`);
          
          // Map frontend field names to backend field names
          const mappedData = mapFields(key, data, 'toBackend');
          const result = await API.fetch(endpoint, { method: 'POST', body: JSON.stringify(mappedData) });
          return result ? mapFields(key, result, 'toFrontend') : result;
        } catch (err) {
          console.error(`DB.table('${key}').create() error:`, err);
          throw err;
        }
      },
      async update(id, data) {
        try {
          const endpoint = {
            'pp_users': `/users/${id}`,
            'pp_projects': `/projects/${id}`,
            'pp_tasks': `/tasks/${id}`,
            'pp_assignments': `/assignments/${id}`,
            'pp_timelogs': `/timelogs/${id}`,
            'pp_timesheets': `/timesheets/${id}`,
            'pp_departments': `/departments/${id}`,
          }[key];
          if (!endpoint) throw new Error(`Unknown table: ${key}`);
          
          const mappedData = mapFields(key, data, 'toBackend');
          const result = await API.fetch(endpoint, { method: 'PATCH', body: JSON.stringify(mappedData) });
          return result ? mapFields(key, result, 'toFrontend') : result;
        } catch (err) {
          console.error(`DB.table('${key}').update(${id}) error:`, err);
          throw err;
        }
      },
      async remove(id) {
        try {
          const endpoint = {
            'pp_users': `/users/${id}`,
            'pp_projects': `/projects/${id}`,
            'pp_tasks': `/tasks/${id}`,
            'pp_assignments': `/assignments/${id}`,
            'pp_timelogs': `/timelogs/${id}`,
            'pp_timesheets': `/timesheets/${id}`,
            'pp_departments': `/departments/${id}`,
          }[key];
          if (!endpoint) throw new Error(`Unknown table: ${key}`);
          return await API.fetch(endpoint, { method: 'DELETE' });
        } catch (err) {
          console.error(`DB.table('${key}').remove(${id}) error:`, err);
          throw err;
        }
      },
      async count() {
        return (await this.all()).length;
      },
    };
  },
  
  async hashPw(pw) {
    const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(pw));
    return Array.from(new Uint8Array(buf)).map((b) => b.toString(16).padStart(2, '0')).join('');
  },
  
  async seed() {
    // Seed is handled by backend; just skip for now
    console.log('Backend database already initialized');
  },
  
  async login(identifier, pw) {
    try {
      const result = await API.login(identifier, pw);
      if (result.token) API.setToken(result.token);
      return result.user;
    } catch (err) {
      throw new Error(err.message || 'Login failed');
    }
  },
  
  session: {
    get() {
      try {
        return JSON.parse(sessionStorage.getItem('pp_session') || 'null');
      } catch {
        return null;
      }
    },
    set(user) {
      sessionStorage.setItem('pp_session', JSON.stringify(user));
    },
    clear() {
      sessionStorage.removeItem('pp_session');
      sessionStorage.removeItem('pp_token');
    },
  },
};

// ──────────────────────────────────────────────────────────────
// FIELD MAPPING - Convert between frontend and backend field names
// ──────────────────────────────────────────────────────────────
function mapFields(table, data, direction) {
  const mapping = {
    'pp_users': {
      toBackend: { name: 'name', email: 'email', role: 'role', department: 'department', empId: 'emp_id', managerId: 'manager_id', isActive: 'is_active', passwordHash: 'password_hash', password: 'password' },
      toFrontend: { name: 'name', email: 'email', role: 'role', department: 'department', emp_id: 'empId', manager_id: 'managerId', is_active: 'isActive', password_hash: 'passwordHash' },
    },
    'pp_projects': {
      toBackend: { name: 'name', clientCode: 'client_code', description: 'description', status: 'status', startDate: 'start_date', endDate: 'end_date', allotedHours: 'alloted_hours', manualSpentHours: 'manual_spent_hours', createdBy: 'created_by' },
      toFrontend: { name: 'name', client_code: 'clientCode', description: 'description', status: 'status', start_date: 'startDate', end_date: 'endDate', alloted_hours: 'allotedHours', manual_spent_hours: 'manualSpentHours', created_by: 'createdBy', created_at: 'createdAt' },
    },
    'pp_tasks': {
      toBackend: { projectId: 'project_id', name: 'name', description: 'description', status: 'status', priority: 'priority', estimatedHours: 'estimated_hours', startDate: 'start_date', endDate: 'end_date' },
      toFrontend: { project_id: 'projectId', name: 'name', description: 'description', status: 'status', priority: 'priority', estimated_hours: 'estimatedHours', start_date: 'startDate', end_date: 'endDate', created_at: 'createdAt' },
    },
    'pp_assignments': {
      toBackend: { taskId: 'task_id', userId: 'user_id', projectId: 'project_id', assignedBy: 'assigned_by', assignedHours: 'assigned_hours', manualStatus: 'manual_status' },
      toFrontend: { task_id: 'taskId', user_id: 'userId', project_id: 'projectId', assigned_by: 'assignedBy', assigned_hours: 'assignedHours', manual_status: 'manualStatus', created_at: 'createdAt' },
    },
    'pp_timelogs': {
      toBackend: { taskId: 'task_id', userId: 'user_id', projectId: 'project_id', date: 'log_date', hours: 'hours', notes: 'notes' },
      toFrontend: { task_id: 'taskId', user_id: 'userId', project_id: 'projectId', log_date: 'date', hours: 'hours', notes: 'notes', created_at: 'createdAt' },
    },
    'pp_timesheets': {
      toBackend: { userId: 'user_id', weekStart: 'week_start', status: 'status', submittedAt: 'submitted_at', reviewedAt: 'reviewed_at', reviewedBy: 'reviewed_by', rejectedReason: 'rejected_reason' },
      toFrontend: { user_id: 'userId', week_start: 'weekStart', status: 'status', submitted_at: 'submittedAt', reviewed_at: 'reviewedAt', reviewed_by: 'reviewedBy', rejected_reason: 'rejectedReason', created_at: 'createdAt' },
    },
    'pp_departments': {
      toBackend: { name: 'name', description: 'description', isActive: 'is_active' },
      toFrontend: { name: 'name', description: 'description', is_active: 'isActive' },
    },
  };

  const map = mapping[table]?.[direction] || {};
  const result = {};
  Object.entries(data).forEach(([key, value]) => {
    const newKey = map[key] || key;
    result[newKey] = value;
  });
  return result;
}

const NAV = [
  { id: 'dashboard', label: 'Dashboard', icon: 'grid' },
  { id: 'projects', label: 'Projects', icon: 'folder' },
  { id: 'tasks', label: 'Tasks', icon: 'check' },
  { id: 'assignments', label: 'Assignments', icon: 'users' },
  { id: 'timelog', label: 'Time Log', icon: 'clock' },
  { id: 'timesheets', label: 'Timesheets', icon: 'sheet' },
  { id: 'calendar', label: 'Calendar', icon: 'calendar' },
  { id: 'chat', label: 'Chat', icon: 'message' },
  { id: 'reports', label: 'Reports', icon: 'chart' },
];

// Phone bottom bar (Menu is always the last button). Plain users get
// Assignments where everyone else gets Tasks.
const bottomNavFor = (role) => [
  { id: 'dashboard', label: 'Home', icon: 'grid' },
  { id: 'projects', label: 'Projects', icon: 'folder' },
  role === 'User'
    ? { id: 'assignments', label: 'Assignments', icon: 'users' }
    : { id: 'tasks', label: 'Tasks', icon: 'check' },
  role === 'User' ? { id: 'timelog', label: 'Logs', icon: 'clock' } : { id: 'calendar', label: 'Calendar', icon: 'calendar' },
];

const statusMap = {
  Active: 'blue', OnHold: 'amber', Completed: 'green', Cancelled: 'red',
  Todo: 'gray', InProgress: 'blue', Done: 'green', Blocked: 'red',
  Admin: 'purple', Manager: 'cyan', ProjectLeader: 'amber', User: 'gray',
};
const priorityMap = { Low: 'gray', Medium: 'blue', High: 'amber', Critical: 'red' };
const roleColors = { Admin: '#3b82f6', Manager: '#a855f7', ProjectLeader: '#f59e0b', User: '#22c55e' };

// ──────────────────────────────────────────────────────────────
// HOURS / PROGRESS HELPERS
// Single source of truth for "done hours" + computed status, derived
// from Time Log entries. Used by Tasks, Assignments, and Time Log pages
// so all three stay in sync automatically.
// ──────────────────────────────────────────────────────────────

// Total hours logged against a task (all users combined)
function taskLoggedHours(taskId, timelogs) {
  return timelogs
    .filter((log) => log.taskId === taskId)
    .reduce((sum, log) => sum + parseFloat(log.hours || 0), 0);
}

// Total hours logged by a specific user against a specific task
function userTaskLoggedHours(taskId, userId, timelogs) {
  return timelogs
    .filter((log) => log.taskId === taskId && log.userId === userId)
    .reduce((sum, log) => sum + parseFloat(log.hours || 0), 0);
}

// Derive a status (Todo / InProgress / Done) purely from hours logged vs hours expected.
// expectedHours = estimated hours for a task, or assigned-share hours for one person's row.
function computeHoursStatus(loggedHours, expectedHours) {
  const expected = parseFloat(expectedHours || 0);
  if (loggedHours <= 0) return 'Todo';
  if (expected > 0 && loggedHours >= expected) return 'Done';
  return 'InProgress';
}

// Full progress summary for a task: done hours, delay (overage) hours, and computed status.
function taskProgress(task, timelogs) {
  const estimated = parseFloat(task?.estimatedHours || 0);
  const doneHours = taskLoggedHours(task?.id, timelogs);
  const delayHours = estimated > 0 && doneHours > estimated
    ? Math.round((doneHours - estimated) * 100) / 100
    : 0;
  const computedStatus = computeHoursStatus(doneHours, estimated);
  return { estimated, doneHours: Math.round(doneHours * 100) / 100, delayHours, computedStatus, isOver: delayHours > 0 };
}

// Can this person edit this time log right now?
// Admin/Manager/ProjectLeader: always (any log).
// User: only their own log, and only within 12 hours of when it was created.
const TIMELOG_USER_EDIT_WINDOW_MS = 12 * 60 * 60 * 1000;
function canEditTimeLog(log, user) {
  if (!log || !user) return false;
  if (user.role === 'Admin' || user.role === 'Manager' || user.role === 'ProjectLeader') return true;
  if (log.userId !== user.id) return false;
  if (!log.createdAt) return true; // be permissive if we don't have a timestamp to check
  const ageMs = Date.now() - new Date(log.createdAt).getTime();
  return ageMs <= TIMELOG_USER_EDIT_WINDOW_MS;
}


// Can this person edit this assignment right now?
// Admin/Manager: always (any assignment).
// ProjectLeader: only within 12 hours of when the assignment was created.
const ASSIGNMENT_EDIT_WINDOW_MS = 12 * 60 * 60 * 1000;
function canEditAssignment(assignment, user) {
  if (!assignment || !user) return false;
  if (user.role === 'Admin' || user.role === 'Manager') return true;
  if (user.role !== 'ProjectLeader') return false;
  if (!assignment.createdAt) return true; // be permissive if we don't have a timestamp to check
  const ageMs = Date.now() - new Date(assignment.createdAt).getTime();
  return ageMs <= ASSIGNMENT_EDIT_WINDOW_MS;
}


function assignmentProgress(assignment, timelogs) {
  const assignedHours = parseFloat(assignment?.assignedHours || 0);
  const loggedHours = userTaskLoggedHours(assignment?.taskId, assignment?.userId, timelogs);
  const delayHours = assignedHours > 0 && loggedHours > assignedHours
    ? Math.round((loggedHours - assignedHours) * 100) / 100
    : 0;
  // Status is normally derived purely from hours logged vs assigned hours.
  // That breaks down when real work finishes *under* the estimate — the
  // task is genuinely done, but logged hours never reach the assigned
  // figure, so it would sit as "Ongoing" forever. manualStatus is an
  // explicit human override ("Done" or "Reopened") that takes precedence
  // over the hours-derived status when present; Reopened forces it back
  // to the hours-derived value (i.e. behaves as if never overridden).
  const hoursStatus = computeHoursStatus(loggedHours, assignedHours);
  const isManuallyDone = assignment?.manualStatus === 'Done';
  const computedStatus = isManuallyDone ? 'Done' : hoursStatus;
  return {
    assignedHours, loggedHours: Math.round(loggedHours * 100) / 100, delayHours,
    computedStatus, hoursStatus, isOver: delayHours > 0, isManuallyDone,
  };
}

// Spent hours for a whole project: sum of every time log against any task
// that belongs to this project. Fully automatic — nothing for the user to enter.
function projectSpentHours(projectId, tasks, timelogs) {
  const projectTaskIds = new Set(tasks.filter((task) => task.projectId === projectId).map((task) => task.id));
  return timelogs
    .filter((log) => projectTaskIds.has(log.taskId))
    .reduce((sum, log) => sum + parseFloat(log.hours || 0), 0);
}

// Full progress summary for a project. Two separate baselines are tracked:
//   - `ordered`: the manually entered budget on the project itself (shown
//     as the "Ordered Hrs" column).
//   - `alloted`: the sum of Estimated Hours across the project's tasks
//     (shown as the "Alloted Hrs" column) — this is what spent hours are
//     compared against for Delay/health/row-highlighting, per request.
function projectProgress(project, tasks, timelogs) {
  const ordered = parseFloat(project?.allotedHours || 0);
  const alloted = tasks
    .filter((t) => t.projectId === project?.id)
    .reduce((sum, t) => sum + parseFloat(t.estimatedHours || 0), 0);
  const manualSpent = parseFloat(project?.manualSpentHours || 0);
  const spent = Math.round((projectSpentHours(project?.id, tasks, timelogs) + manualSpent) * 100) / 100;
  const delayHours = alloted > 0 && spent > alloted
    ? Math.round((spent - alloted) * 100) / 100
    : 0;
  const pct = alloted > 0 ? Math.round((spent / alloted) * 1000) / 10 : 0;
  const isOver = delayHours > 0;
  const isAtRisk = !isOver && alloted > 0 && pct >= 80;
  let health = 'none';
  if (alloted > 0) health = isOver ? 'over' : isAtRisk ? 'risk' : 'ok';
  return { ordered, alloted, spent, delayHours, pct, isOver, isAtRisk, health };
}

// Should we push the computed status back to the backend?
// Manager edits in the Task modal always win immediately; this only
// auto-advances a task when its current stored status has fallen behind
// what the logged hours say (e.g. still "Todo" after hours were logged,
// or hours now justify "Done"). It never *downgrades* a status the
// manager deliberately set to something further along (e.g. won't
// flip a manually-set "Done" back to "InProgress").
const STATUS_RANK = { Todo: 0, InProgress: 1, Done: 2, Blocked: 1 };
function shouldAutoAdvanceStatus(currentStatus, computedStatus) {
  if (currentStatus === 'Blocked') return false; // manager-controlled, never auto-touched
  const currentRank = STATUS_RANK[currentStatus] ?? 0;
  const computedRank = STATUS_RANK[computedStatus] ?? 0;
  return computedRank > currentRank;
}

// ──────────────────────────────────────────────────────────────
// TASK COMPLETION DATE — estimates *when* a task actually crossed
// into Done, derived entirely from timelogs (already synced through
// the backend API for everyone). Finds the earliest date at which
// cumulative logged hours against the task first reached its
// estimatedHours — the same threshold computeHoursStatus() uses to
// auto-advance a task to Done. Because this is derived from data
// that's already server-side, it's identical no matter which PC or
// browser someone views performance from — unlike a browser-local
// timestamp, which would only exist wherever it was recorded.
// Returns null if the task has no estimatedHours to measure against,
// or hasn't (yet) logged enough hours to cross it — e.g. a task
// manually flipped to Done without matching hours logged. Those cases
// are left un-judged rather than guessed at.
function estimateTaskCompletionDate(task, timelogs) {
  const estimated = parseFloat(task?.estimatedHours || 0);
  if (estimated <= 0) return null;
  const logs = timelogs
    .filter((l) => l.taskId === task.id)
    .map((l) => ({ date: toDateOnly(l.date), hours: parseFloat(l.hours || 0) }))
    .filter((l) => l.date)
    .sort((a, b) => a.date.localeCompare(b.date));
  let cumulative = 0;
  for (const log of logs) {
    cumulative += log.hours;
    if (cumulative >= estimated) return log.date;
  }
  return null;
}

function icon(name) {
  const size = 16;
  switch (name) {
    case 'grid': return <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/></svg>;
    case 'folder': return <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V7Z"/></svg>;
    case 'check': return <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="m5 13 4 4L19 7"/></svg>;
    case 'check-check': return <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m2.5 13 4 4L15 8"/><path d="m9 13 4 4L22 8"/></svg>;
    case 'trash': return <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M3 6h18"/><path d="M8 6V4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v2"/><path d="M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6"/><path d="M10 11v6"/><path d="M14 11v6"/></svg>;
    case 'users': return <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>;
    case 'clock': return <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="8"/><path d="M12 6v6l4 2"/></svg>;
    case 'sheet': return <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M6 2h9l5 5v15a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Z"/><path d="M14 2v5h5"/></svg>;
    case 'calendar': return <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="3" y="4" width="18" height="18" rx="2"/><path d="M16 2v4"/><path d="M8 2v4"/><path d="M3 10h18"/></svg>;
    case 'chart': return <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M4 19h16"/><path d="M7 15v4"/><path d="M12 11v8"/><path d="M17 7v12"/></svg>;
    case 'building': return <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M3 21h18"/><path d="M6 21V5a2 2 0 0 1 2-2h8a2 2 0 0 1 2 2v16"/><path d="M9 7h1"/><path d="M9 11h1"/><path d="M9 15h1"/><path d="M14 7h1"/><path d="M14 11h1"/><path d="M14 15h1"/></svg>;
    case 'database': return <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><ellipse cx="12" cy="6" rx="8" ry="3"/><path d="M4 6v6c0 1.66 3.58 3 8 3s8-1.34 8-3V6"/><path d="M4 12v6c0 1.66 3.58 3 8 3s8-1.34 8-3v-6"/></svg>;
    case 'message': return <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/></svg>;
    case 'logout': return <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4"/><path d="M16 17l5-5-5-5"/><path d="M21 12H9"/></svg>;
    case 'x': return <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M18 6 6 18"/><path d="M6 6l12 12"/></svg>;
    case 'eye': return <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M1 12s4-8 11-8 11 8 11 8-4 8-11 8-11-8-11-8Z"/><circle cx="12" cy="12" r="3"/></svg>;
    case 'eye-off': return <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M9.88 9.88a3 3 0 1 0 4.24 4.24"/><path d="M10.73 5.08A10.43 10.43 0 0 1 12 5c7 0 11 7 11 7a13.16 13.16 0 0 1-1.67 2.68"/><path d="M6.61 6.61A13.526 13.526 0 0 0 1 12s4 7 11 7a9.74 9.74 0 0 0 5.39-1.61"/><path d="M2 2l20 20"/></svg>;
    case 'settings': return <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="3"/><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 0 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 0 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 0 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 0 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z"/></svg>;
    case 'sun': return <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.93 4.93 1.41 1.41"/><path d="m17.66 17.66 1.41 1.41"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.34 17.66-1.41 1.41"/><path d="m19.07 4.93-1.41 1.41"/></svg>;
    case 'moon': return <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><path d="M21 12.79A9 9 0 1 1 11.21 3 7 7 0 0 0 21 12.79Z"/></svg>;
    case 'chevron-down': return <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="m6 9 6 6 6-6"/></svg>;
    case 'info': return <svg viewBox="0 0 24 24" width={size} height={size} fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><circle cx="12" cy="12" r="10"/><path d="M12 16v-5"/><path d="M12 8h.01"/></svg>;
    default: return null;
  }
}

function localDateStr(date = new Date()) {
  const d = new Date(date);
  const yr = d.getFullYear();
  const mo = String(d.getMonth() + 1).padStart(2, '0');
  const dy = String(d.getDate()).padStart(2, '0');
  return `${yr}-${mo}-${dy}`;
}

function fmtDate(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
}

// Like fmtDate, but also shows the time (hr:min) — for timestamps such as
// createdAt that carry a meaningful time-of-day component.
function fmtDateTime(value) {
  if (!value) return '—';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  const datePart = date.toLocaleDateString('en-GB', { day: '2-digit', month: 'short', year: 'numeric' });
  const timePart = date.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true });
  return `${datePart}, ${timePart}`;
}

// ──────────────────────────────────────────────────────────────
// CSV IMPORT / EXPORT (Admin-only bulk backfill of past data)
// ──────────────────────────────────────────────────────────────
function csvEscape(value) {
  const str = value === null || value === undefined ? '' : String(value);
  if (/[",\n\r]/.test(str)) return `"${str.replace(/"/g, '""')}"`;
  return str;
}

// ── Minimal one-file PDF writer (A4, built-in Helvetica) for the Day Report ──
function buildDayReportPdf({ dateLabel, generated, total, sections, note }) {
  const PW = 595, PH = 842, M = 40, BOTTOM = 790;
  const pages = [];
  let ops = null;
  let y = 0;
  const esc = (str) => [...String(str)].map((ch) => {
    if (ch === '(' || ch === ')' || ch === '\\') return `\\${ch}`;
    const n = ch.charCodeAt(0);
    if (n >= 32 && n < 127) return ch;
    return n < 256 ? `\\${n.toString(8).padStart(3, '0')}` : '?';
  }).join('');
  const width = (str, size, bold) => [...String(str)].reduce((sum, ch) => sum + (/[0-9]/.test(ch) ? 0.556 : /[.,:;' ]/.test(ch) ? 0.278 : /[A-Z]/.test(ch) ? 0.67 : 0.53) * (bold ? 1.04 : 1), 0) * size;
  const num = (n) => Number(n).toFixed(2);
  const text = (x, top, str, { size = 10, bold = false, align = 'left', color = [0.1, 0.11, 0.15] } = {}) => {
    const w = width(str, size, bold);
    const px = align === 'right' ? x - w : align === 'center' ? x - w / 2 : x;
    ops.push(`BT ${color.map(num).join(' ')} rg /${bold ? 'F2' : 'F1'} ${size} Tf ${num(px)} ${num(PH - top)} Td (${esc(str)}) Tj ET`);
  };
  const rect = (x, top, w, h, { fill, stroke } = {}) => {
    if (fill) ops.push(`${fill.map(num).join(' ')} rg`);
    if (stroke) ops.push(`${stroke.map(num).join(' ')} RG 0.6 w`);
    ops.push(`${num(x)} ${num(PH - top - h)} ${num(w)} ${num(h)} re ${fill && stroke ? 'B' : fill ? 'f' : 'S'}`);
  };
  const hline = (x1, x2, top, color, lw = 0.6) => ops.push(`${color.map(num).join(' ')} RG ${lw} w ${num(x1)} ${num(PH - top)} m ${num(x2)} ${num(PH - top)} l S`);
  const newPage = () => { ops = []; pages.push(ops); y = M; };
  const GREY = [0.37, 0.39, 0.45], LINE = [0.85, 0.87, 0.9], SOFT = [0.953, 0.961, 0.976], GREEN = [0.08, 0.5, 0.24], RED = [0.72, 0.11, 0.11];

  newPage();
  text(M, y + 8, 'CLOVE TECHNOLOGIES', { size: 8, bold: true, color: GREY });
  text(M, y + 32, 'Day Report', { size: 22, bold: true });
  text(PW - M, y + 20, dateLabel, { size: 12, bold: true, align: 'right' });
  text(PW - M, y + 34, `Generated ${generated}`, { size: 8, align: 'right', color: GREY });
  hline(M, PW - M, y + 44, [0.1, 0.11, 0.15], 1.6);
  y += 62;
  const tiles = [['TOTAL PEOPLE', total.count, null], ['LOGGED', total.logged, GREEN], ['NOT LOGGED', total.notLogged, RED], ['TOTAL HOURS', `${total.hours.toFixed(1)}h`, null]];
  const tw = (PW - 2 * M - 30) / 4;
  tiles.forEach(([label, value, color], i) => {
    const x = M + i * (tw + 10);
    rect(x, y, tw, 52, { stroke: LINE });
    text(x + 10, y + 18, label, { size: 7, bold: true, color: GREY });
    text(x + 10, y + 42, String(value), { size: 20, bold: true, color: color || undefined });
  });
  y += 52 + 26;

  const edges = [0, 272, 337, 412, 482, PW - M - 10];
  const RH = 22;
  const header = (first) => {
    rect(M, y, PW - 2 * M, RH, { fill: SOFT });
    [first, 'MEMBERS', 'LOGGED', 'NOT LOGGED', 'TOTAL HRS', 'AVG HRS'].forEach((label, i) => text(i === 0 ? M + 10 : edges[i], y + 14, label, { size: 7.5, bold: true, color: GREY, align: i === 0 ? 'left' : 'right' }));
    y += RH;
  };
  const row = (cells, bold, fill) => {
    if (fill) rect(M, y, PW - 2 * M, RH, { fill });
    cells.forEach((cell, i) => text(i === 0 ? M + 10 : edges[i], y + 15, String(cell), { size: 10, bold: bold || i === 0, align: i === 0 ? 'left' : 'right' }));
    hline(M, PW - M, y + RH, [0.925, 0.937, 0.957]);
    y += RH;
  };
  sections.forEach((sec) => {
    if (y + 60 > BOTTOM) newPage();
    text(M, y + 10, sec.title, { size: 12, bold: true });
    y += 20;
    header(sec.first);
    sec.rows.forEach((r) => {
      if (y + RH > BOTTOM) { newPage(); header(sec.first); }
      row(r);
    });
    if (y + RH > BOTTOM) { newPage(); header(sec.first); }
    row(sec.total, true, SOFT);
    y += 24;
  });
  pages.forEach((pageOps, i) => {
    ops = pageOps;
    hline(M, PW - M, 812, LINE);
    text(M, 826, note, { size: 7.5, color: GREY });
    text(PW - M, 826, `Page ${i + 1} of ${pages.length}`, { size: 7.5, color: GREY, align: 'right' });
  });

  const objs = [];
  objs[1] = '<< /Type /Catalog /Pages 2 0 R >>';
  objs[2] = `<< /Type /Pages /Kids [${pages.map((_, i) => `${5 + i * 2} 0 R`).join(' ')}] /Count ${pages.length} >>`;
  objs[3] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>';
  objs[4] = '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>';
  pages.forEach((pageOps, i) => {
    const content = pageOps.join('\n');
    objs[5 + i * 2] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${PW} ${PH}] /Resources << /Font << /F1 3 0 R /F2 4 0 R >> >> /Contents ${6 + i * 2} 0 R >>`;
    objs[6 + i * 2] = `<< /Length ${content.length} >>\nstream\n${content}\nendstream`;
  });
  let out = '%PDF-1.4\n';
  const offsets = [];
  for (let i = 1; i < objs.length; i++) { offsets[i] = out.length; out += `${i} 0 obj\n${objs[i]}\nendobj\n`; }
  const xref = out.length;
  out += `xref\n0 ${objs.length}\n0000000000 65535 f \n`;
  for (let i = 1; i < objs.length; i++) out += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  out += `trailer\n<< /Size ${objs.length} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return new Blob([out], { type: 'application/pdf' });
}

function toCSV(headers, rows) {
  const lines = [headers.map(csvEscape).join(',')];
  rows.forEach((row) => lines.push(row.map(csvEscape).join(',')));
  return lines.join('\r\n');
}

// Minimal RFC4180-ish CSV parser: handles quoted fields, escaped quotes,
// commas/newlines inside quotes. Good enough for admin-authored CSVs.
function parseCSV(text) {
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  const pushField = () => { row.push(field); field = ''; };
  const pushRow = () => { pushField(); rows.push(row); row = []; };
  for (let i = 0; i < text.length; i++) {
    const char = text[i];
    if (inQuotes) {
      if (char === '"') {
        if (text[i + 1] === '"') { field += '"'; i++; }
        else inQuotes = false;
      } else field += char;
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      pushField();
    } else if (char === '\n') {
      pushRow();
    } else if (char === '\r') {
      // skip — paired \n (if any) handles the row break
    } else {
      field += char;
    }
  }
  if (field.length || row.length) pushRow();
  return rows.filter((r) => r.some((cell) => cell.trim() !== ''));
}

function downloadCSV(filename, headers, rows) {
  const csv = toCSV(headers, rows);
  const blob = new Blob(['\uFEFF' + csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

// Accepts dd-mm-yyyy, dd/mm/yyyy, yyyy-mm-dd, or anything Date can parse,
// and normalizes to yyyy-mm-dd for the backend.
function parseDateInput(value) {
  if (!value) return '';
  const trimmed = String(value).trim();
  const dm = trimmed.match(/^(\d{1,2})[-\/](\d{1,2})[-\/](\d{4})$/);
  if (dm) return `${dm[3]}-${dm[2].padStart(2, '0')}-${dm[1].padStart(2, '0')}`;
  if (/^\d{4}-\d{2}-\d{2}$/.test(trimmed)) return trimmed;
  const d = new Date(trimmed);
  if (!Number.isNaN(d.getTime())) return localDateStr(d);
  return trimmed;
}

// A single row in the breakdown modal: label, the raw numbers behind it,
// and the points it contributed (or removed).
function BreakdownRow({ label, detail, points, isPenalty }) {
  const sign = points === 0 ? '' : (isPenalty ? '−' : '+');
  const color = points === 0 ? 'var(--muted)' : (isPenalty ? '#ef4444' : '#22c55e');
  return (
    <div className="flex justify-between items-center" style={{ padding: '10px 0', borderBottom: '1px solid var(--border)' }}>
      <div>
        <div style={{ fontWeight: 600, fontSize: 13 }}>{label}</div>
        <div className="text-sm text-muted">{detail}</div>
      </div>
      <div style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, color, whiteSpace: 'nowrap', marginLeft: 12 }}>
        {sign}{Math.abs(points).toFixed(2)} pts
      </div>
    </div>
  );
}

// Explains exactly how a rating was assembled: every component score,
// the raw numbers behind it, the fixed weights, and how they sum to the
// final number — so the rating isn't a black box.
function PerformanceBreakdownModal({ perf, label, onClose }) {
  if (!perf) return null;
  // Defensive: fall back to defaults for anything missing, instead of
  // throwing (e.g. `undefined.hoursWeight`) if this is ever called with
  // partial data — that would otherwise blank the whole page.
  const w = { ...PERFORMANCE_WEIGHTS, ...(perf.weights || {}) };
  const num = (v) => (typeof v === 'number' && !Number.isNaN(v) ? v : 0);
  const rating = num(perf.rating);
  const regularHours = num(perf.regularHours);
  const expectedHours = num(perf.expectedHours);
  const workingDays = num(perf.workingDays);
  const doneTaskUnits = num(perf.doneTaskUnits);
  const totalTaskUnits = num(perf.totalTaskUnits);
  const tasksDone = num(perf.tasksDone);
  const tasksAssigned = num(perf.tasksAssigned);
  const approvedSheets = num(perf.approvedSheets);
  const otHours = num(perf.otHours);
  const tasksOverdue = num(perf.tasksOverdue);
  const lateCompletions = num(perf.lateCompletions);
  const hoursScore = num(perf.hoursScore);
  const tasksScore = num(perf.tasksScore);
  const sheetsScore = num(perf.sheetsScore);
  const otBonus = num(perf.otBonus);
  const overduePenalty = num(perf.overduePenalty);
  const lateCompletionPenalty = num(perf.lateCompletionPenalty);
  return (
    <div className="modal-overlay">
      <div className="modal" style={{ maxWidth: 520 }}>
        <div className="modal-header">
          <h3>How this rating was calculated</h3>
          <button className="btn btn-ghost" onClick={onClose}>{icon('x')}</button>
        </div>
        <div className="modal-body">
          <div className="flex items-center gap-8" style={{ marginBottom: 8 }}>
            <div style={{ fontFamily: 'var(--font-display)', fontSize: 32, fontWeight: 800, color: ratingColor(rating) }}>
              {rating.toFixed(1)}<span style={{ fontSize: 14, color: 'var(--muted)', fontWeight: 600 }}>/10</span>
            </div>
            <div className="text-sm text-muted">{label}</div>
          </div>

          <BreakdownRow
            label={`Hours logged (weight: ${w.hoursWeight} pts)`}
            detail={`${regularHours.toFixed(1)}h of ${expectedHours.toFixed(0)}h expected so far (${workingDays} working day${workingDays === 1 ? '' : 's'} elapsed × ${w.shiftHours}h/day)`}
            points={hoursScore}
          />
          <BreakdownRow
            label={`Tasks completed (weight: ${w.tasksWeight} pts)`}
            detail={`${doneTaskUnits.toFixed(1)} of ${totalTaskUnits.toFixed(1)} assigned hours done (${tasksDone}/${tasksAssigned} assignments) — weighted by assignment size, not count`}
            points={tasksScore}
          />
          <BreakdownRow
            label={`Timesheets approved (weight: ${w.sheetsWeight} pts)`}
            detail={`${approvedSheets} of 4 sheets/month benchmark`}
            points={sheetsScore}
          />
          <BreakdownRow
            label="OT bonus (off-day hours)"
            detail={otHours > 0 ? `${otHours.toFixed(1)}h logged on off-days — extra credit, capped at +0.5` : 'No off-day hours logged'}
            points={otBonus}
          />
          <BreakdownRow
            label={`Overdue tasks (−${w.overduePenaltyPerTask} pt each, capped at ${w.overduePenaltyCap})`}
            detail={tasksOverdue > 0 ? `${tasksOverdue} task(s) currently open and past their end date` : 'No tasks currently overdue'}
            points={overduePenalty}
            isPenalty
          />
          <BreakdownRow
            label={`Late completions (−${w.lateCompletionPenaltyPerTask} pt each, capped at ${w.lateCompletionPenaltyCap})`}
            detail={lateCompletions > 0 ? `${lateCompletions} task(s) finished after their end date this month` : 'No late completions this month'}
            points={lateCompletionPenalty}
            isPenalty
          />

          <div className="flex justify-between items-center" style={{ paddingTop: 12 }}>
            <strong style={{ fontSize: 13 }}>Final rating</strong>
            <span style={{ fontFamily: 'var(--font-mono)', fontWeight: 800, fontSize: 16, color: ratingColor(rating) }}>{rating.toFixed(1)} / 10</span>
          </div>
          <p className="text-muted" style={{ fontSize: 11, marginTop: 10, lineHeight: 1.5 }}>
            Scores are added together, penalties subtracted, then clamped between 0 and 10, using a fixed formula (4 pts hours, 4 pts tasks, 2 pts timesheets, 8 hr/day baseline).
          </p>
        </div>
        <div className="modal-footer">
          <button className="btn btn-primary" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

function ImportResultModal({ result, onClose }) {
  return (
    <div className="modal-overlay">
      <div className="modal" style={{ maxWidth: 560 }}>
        <div className="modal-header">
          <h3>Import Results</h3>
          <button className="btn btn-ghost" onClick={onClose}>{icon('x')}</button>
        </div>
        <div className="modal-body">
          <p>
            <strong>{result.success}</strong> row(s) imported successfully.
            {result.errors.length ? ` ${result.errors.length} row(s) failed.` : ''}
          </p>
          {result.errors.length ? (
            <div className="table-wrap" style={{ maxHeight: 320, overflowY: 'auto' }}>
              <table>
                <thead><tr><th>Row</th><th>Error</th></tr></thead>
                <tbody>
                  {result.errors.map((e, i) => <tr key={i}><td>{e.row}</td><td className="text-muted">{e.message}</td></tr>)}
                </tbody>
              </table>
            </div>
          ) : null}
        </div>
        <div className="modal-footer">
          <button className="btn btn-primary" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

// Generic Export CSV / Import CSV button pair. `onImportRow` receives a
// lower-cased-header record for one CSV row and should create it (throwing
// on validation failure); rows are processed sequentially so a failed row
// doesn't abort the rest of the file.
function ImportExportBar({ exportHeaders, exportRows, filename, onImportRow, refresh, showToast }) {
  const fileInputRef = useRef(null);
  const [importing, setImporting] = useState(false);
  const [result, setResult] = useState(null);

  const handleExport = () => {
    if (!exportRows.length) { showToast('Nothing to export'); return; }
    downloadCSV(filename, exportHeaders, exportRows);
  };

  const handleImportClick = () => fileInputRef.current?.click();

  const handleFile = async (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    setImporting(true);
    try {
      const text = await file.text();
      const rows = parseCSV(text);
      if (rows.length < 2) { showToast('CSV file has no data rows'); setImporting(false); return; }
      const header = rows[0].map((h) => h.trim().toLowerCase());
      const dataRows = rows.slice(1);
      let success = 0;
      const errors = [];
      for (let i = 0; i < dataRows.length; i++) {
        const cells = dataRows[i];
        const record = {};
        header.forEach((h, idx) => { record[h] = (cells[idx] || '').trim(); });
        try {
          await onImportRow(record);
          success++;
        } catch (err) {
          errors.push({ row: i + 2, message: err.message || 'Import failed' });
        }
      }
      setResult({ success, errors });
      refresh();
      if (success) showToast(`${success} row(s) imported`);
    } catch (err) {
      showToast(err.message || 'Failed to read CSV file');
    } finally {
      setImporting(false);
    }
  };

  return (
    <>
      <button className="btn btn-secondary" onClick={handleExport} type="button">Export CSV</button>
      <button className="btn btn-secondary" onClick={handleImportClick} disabled={importing} type="button">{importing ? 'Importing...' : 'Import CSV'}</button>
      <input ref={fileInputRef} type="file" accept=".csv" style={{ display: 'none' }} onChange={handleFile} />
      {result ? <ImportResultModal result={result} onClose={() => setResult(null)} /> : null}
    </>
  );
}

function initials(name) {
  return (name || '?').split(' ').map((w) => w[0]).join('').toUpperCase().slice(0, 2);
}

function Badge({ label, type }) {
  return <span className={`badge badge-${type}`}>{label}</span>;
}

// A small dropdown menu that portals to document.body and positions itself
// against a trigger element's live bounding rect. Portaling avoids being
// clipped by scrollable table containers (overflow: auto) and keeps the
// menu above everything else regardless of row position.
function StatusMenu({ anchorRef, onClose, children }) {
  const menuRef = useRef(null);
  const [coords, setCoords] = useState(null);

  useEffect(() => {
    const anchor = anchorRef.current;
    if (!anchor) return;
    const rect = anchor.getBoundingClientRect();
    const menuWidth = 200;
    // Flip to the right edge of the trigger if opening at its left would
    // overflow the viewport (e.g. narrow screens / far-right columns).
    const left = Math.min(rect.left, window.innerWidth - menuWidth - 12);
    setCoords({ top: rect.bottom + 6, left: Math.max(8, left) });
  }, [anchorRef]);

  useEffect(() => {
    const handlePointer = (e) => {
      if (
        menuRef.current && !menuRef.current.contains(e.target) &&
        !(anchorRef.current && anchorRef.current.contains(e.target))
      ) {
        onClose();
      }
    };
    const handleDismiss = () => onClose();
    document.addEventListener('mousedown', handlePointer);
    window.addEventListener('scroll', handleDismiss, true);
    window.addEventListener('resize', handleDismiss);
    return () => {
      document.removeEventListener('mousedown', handlePointer);
      window.removeEventListener('scroll', handleDismiss, true);
      window.removeEventListener('resize', handleDismiss);
    };
  }, [onClose, anchorRef]);

  if (!coords) return null;
  return createPortal(
    <div ref={menuRef} className="status-menu" style={{ top: coords.top, left: coords.left }}>
      {children}
    </div>,
    document.body
  );
}

function StatusMenuItem({ label, hint, selected, disabled, onSelect }) {
  return (
    <div
      className={`status-menu-item${disabled ? ' is-disabled' : ''}`}
      onMouseDown={(e) => { e.preventDefault(); if (!disabled) onSelect(); }}
      title={hint}
    >
      <span>{label}</span>
      {selected ? <span className="status-menu-check">{icon('check')}</span> : null}
    </div>
  );
}

// Status badge for an Assignments row. For users allowed to change it,
// clicking the badge opens a small dropdown (Done / Auto) anchored to it,
// in place of separate Mark Done / Reopen buttons.
function AssignmentStatusCell({ progress, canToggle, isUpdating, onMarkDone, onReset }) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef(null);

  return (
    <div
      ref={triggerRef}
      className={`status-trigger${canToggle ? ' is-clickable' : ''}${open ? ' is-open' : ''}`}
      onClick={() => canToggle && setOpen((v) => !v)}
      title={canToggle ? 'Click to change status' : undefined}
    >
      <Badge label={progress.computedStatus === 'InProgress' ? 'Ongoing' : progress.computedStatus} type={statusMap[progress.computedStatus] || 'gray'} />
      {progress.isManuallyDone ? <span className="text-muted" style={{ fontSize: 11 }} title="Manually marked done — hours logged may be below the assigned figure">(manual)</span> : null}
      {canToggle ? <span className="status-caret">{icon('chevron-down')}</span> : null}
      {open ? (
        <StatusMenu anchorRef={triggerRef} onClose={() => setOpen(false)}>
          <StatusMenuItem
            label="Done"
            hint="Mark done even though logged hours are below the assigned hours"
            selected={progress.isManuallyDone}
            disabled={isUpdating}
            onSelect={() => { onMarkDone(); setOpen(false); }}
          />
          <div className="status-menu-divider" />
          <StatusMenuItem
            label={`${progress.hoursStatus === 'InProgress' ? 'Ongoing' : progress.hoursStatus} (Auto)`}
            hint="Fall back to the normal hours-based status"
            selected={!progress.isManuallyDone}
            disabled={isUpdating}
            onSelect={() => { onReset(); setOpen(false); }}
          />
        </StatusMenu>
      ) : null}
    </div>
  );
}

// ── Phone cards (Projects, Tasks, Assignments) ────────────────
// The card body opens a detail sheet; badges and quick actions sit in a
// footer outside that button so they can be tapped on their own.
function MobileCard({ title, value, meta, percent, tone, warning, footer, action, onOpen }) {
  return (
    <div className="m-card">
      <button type="button" className="m-card-main" onClick={onOpen}>
        <span className="tl-row"><span className="tl-task">{title}</span>{value ? <span className={`tl-hours ${tone === 'over' ? 'm-over' : ''}`}>{value}</span> : null}</span>
        {meta ? <span className="tl-meta">{meta}</span> : null}
        {percent != null ? <span className="m-bar"><span className={`m-bar-fill m-bar-${tone || 'ok'}`} style={{ width: `${Math.min(percent, 100)}%` }} /></span> : null}
        {warning ? <span className="m-over m-warning">{warning}</span> : null}
      </button>
      {footer || action ? <div className="m-card-foot"><div className="m-badges">{footer}</div>{action}</div> : null}
    </div>
  );
}

function MobileSheet({ title, onClose, rows, children }) {
  return (
    <div className="modal-overlay" onClick={onClose}>
      <div className="modal" role="dialog" aria-modal="true" aria-label={title} onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h3>{title}</h3>
          <button type="button" className="btn btn-ghost" aria-label="Close" onClick={onClose}>{icon('x')}</button>
        </div>
        <div className="modal-body tl-detail">
          <dl className="m-facts">
            {rows.filter(Boolean).map(([label, value]) => <Fragment key={label}><dt>{label}</dt><dd>{value}</dd></Fragment>)}
          </dl>
          {children}
        </div>
      </div>
    </div>
  );
}

const shortDate = (value) => {
  const key = toDateOnly(value);
  if (!key) return '';
  const d = new Date(`${key}T00:00:00`);
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
};
const roundHours = (n) => Number(Number(n || 0).toFixed(2));

function Avatar({ name, role, isGroup }) {
  return (
    <div className="avatar" style={{ background: `linear-gradient(135deg, ${roleColors[role] || '#3b82f6'}, ${roleColors[role] || '#3b82f6'}bb)`, flexShrink: 0 }}>
      {isGroup ? (
        <svg viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="#fff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/>
        </svg>
      ) : initials(name)}
    </div>
  );
}

function UserSearchSelect({ users, value, onChange, placeholder = 'Search by name or emp ID...', allowEmpty = true, emptyLabel = 'Select user' }) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const containerRef = useRef(null);

  useEffect(() => {
    const handleClick = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setOpen(false);
        setQuery('');
      }
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  const selectedUser = users.find((u) => u.id === value);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return users;
    return users.filter((u) =>
      (u.name || '').toLowerCase().includes(q) || (u.empId || '').toLowerCase().includes(q)
    );
  }, [users, query]);

  const displayValue = open ? query : (selectedUser ? `${selectedUser.name}${selectedUser.empId ? ' (' + selectedUser.empId + ')' : ''}` : '');

  return (
    <div ref={containerRef} style={{ position: 'relative' }}>
      <input
        className="form-control"
        placeholder={selectedUser && !open ? '' : placeholder}
        value={displayValue}
        onFocus={() => { setOpen(true); setQuery(''); }}
        onChange={(e) => { setQuery(e.target.value); setOpen(true); }}
      />
      {open ? (
        <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 50, background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: 8, maxHeight: 240, overflowY: 'auto', marginTop: 4 }}>
          {allowEmpty ? (
            <div
              style={{ padding: '8px 12px', cursor: 'pointer', color: 'var(--muted)' }}
              onMouseDown={(e) => { e.preventDefault(); onChange(''); setOpen(false); setQuery(''); }}
            >
              {emptyLabel}
            </div>
          ) : null}
          {filtered.length ? filtered.map((u) => (
            <div
              key={u.id}
              style={{ padding: '8px 12px', cursor: 'pointer' }}
              onMouseDown={(e) => { e.preventDefault(); onChange(u.id); setOpen(false); setQuery(''); }}
            >
              {u.name}{u.empId ? <span style={{ color: 'var(--muted)', marginLeft: 6, fontSize: 12 }}>({u.empId})</span> : null}
            </div>
          )) : <div style={{ padding: '8px 12px', color: 'var(--muted)' }}>No matches</div>}
        </div>
      ) : null}
    </div>
  );
}

function SearchSelect({ items, value, onChange, getLabel = (item) => item.name, getSubLabel = null, placeholder = 'Search...', emptyLabel = 'Select', allowEmpty = true, disabled = false }) {
  const [query, setQuery] = useState('');
  const [open, setOpen] = useState(false);
  const containerRef = useRef(null);

  useEffect(() => {
    const handleClick = (e) => {
      if (containerRef.current && !containerRef.current.contains(e.target)) {
        setOpen(false);
        setQuery('');
      }
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  const selectedItem = items.find((i) => i.id === value);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return items;
    return items.filter((i) => (getLabel(i) || '').toLowerCase().includes(q));
  }, [items, query]);

  const displayValue = open ? query : (selectedItem ? getLabel(selectedItem) : '');

  return (
    <div ref={containerRef} style={{ position: 'relative' }}>
      <input
        className="form-control"
        placeholder={selectedItem && !open ? '' : placeholder}
        value={displayValue}
        disabled={disabled}
        onFocus={() => { setOpen(true); setQuery(''); }}
        onChange={(e) => { setQuery(e.target.value); setOpen(true); }}
      />
      {open ? (
        <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 50, background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: 8, maxHeight: 240, overflowY: 'auto', marginTop: 4 }}>
          {allowEmpty ? (
            <div
              style={{ padding: '8px 12px', cursor: 'pointer', color: 'var(--muted)' }}
              onMouseDown={(e) => { e.preventDefault(); onChange(''); setOpen(false); setQuery(''); }}
            >
              {emptyLabel}
            </div>
          ) : null}
          {filtered.length ? filtered.map((item) => (
            <div
              key={item.id}
              style={{ padding: '8px 12px', cursor: 'pointer' }}
              onMouseDown={(e) => { e.preventDefault(); onChange(item.id); setOpen(false); setQuery(''); }}
            >
              {getLabel(item)}{getSubLabel ? <span style={{ color: 'var(--muted)', marginLeft: 6, fontSize: 12 }}>{getSubLabel(item)}</span> : null}
            </div>
          )) : <div style={{ padding: '8px 12px', color: 'var(--muted)' }}>No matches</div>}
        </div>
      ) : null}
    </div>
  );
}

// ──────────────────────────────────────────────────────────────
// ERROR BOUNDARY — without this, ANY uncaught error while rendering
// anything (a modal, a panel, a single row) unmounts React's entire
// tree and leaves a blank white page with no indication of what
// happened. This catches render errors, logs the real message to the
// console (so it's actually debuggable), and shows a recoverable
// message with a reload button instead of a silent white screen.
// ──────────────────────────────────────────────────────────────
class ErrorBoundary extends Component {
  constructor(props) {
    super(props);
    this.state = { error: null };
  }
  static getDerivedStateFromError(error) {
    return { error };
  }
  componentDidCatch(error, info) {
    console.error('Render error caught by ErrorBoundary:', error, info?.componentStack);
  }
  render() {
    if (this.state.error) {
      return (
        <div style={{ minHeight: '100vh', display: 'flex', alignItems: 'center', justifyContent: 'center', background: 'var(--bg, #0b0e14)', color: 'var(--text, #e5e7eb)', padding: 24 }}>
          <div style={{ maxWidth: 480, textAlign: 'center' }}>
            <h2 style={{ marginBottom: 8 }}>Something went wrong</h2>
            <p style={{ color: 'var(--muted, #9ca3af)', fontSize: 13, marginBottom: 16 }}>
              {this.state.error?.message || 'An unexpected error occurred while rendering this page.'}
            </p>
            <button
              className="btn btn-primary"
              onClick={() => { this.setState({ error: null }); window.location.reload(); }}
            >
              Reload
            </button>
          </div>
        </div>
      );
    }
    return this.props.children;
  }
}

function App() {
  const [theme, setTheme] = useState(() => localStorage.getItem('pp_theme') || 'dark');
  const [navOpen, setNavOpen] = useState(false);
  useEffect(() => {
    document.documentElement.setAttribute('data-theme', theme);
    localStorage.setItem('pp_theme', theme);
  }, [theme]);
  const toggleTheme = () => setTheme((t) => (t === 'dark' ? 'light' : 'dark'));
  const [user, setUser] = useState(null);
  const [page, setPage] = useState(() => sessionStorage.getItem('pp_last_view') || 'dashboard');
  const pageRef = useRef(page);
  useEffect(() => { pageRef.current = page; }, [page]);
  const [modal, setModal] = useState(null);
  const [toast, setToast] = useState(null);
  const [refreshKey, setRefreshKey] = useState(0);
  const [loginError, setLoginError] = useState('');
  const [loading, setLoading] = useState(false);
  const [users, setUsers] = useState([]);
  const [projects, setProjects] = useState([]);
  const [tasks, setTasks] = useState([]);
  const [assignments, setAssignments] = useState([]);
  const [timelogs, setTimelogs] = useState([]);
  const [timesheets, setTimesheets] = useState([]);
  const [departments, setDepartments] = useState([]);
  const [comments, setComments] = useState([]);
  const [activeCommentTask, setActiveCommentTask] = useState(null);
  const activeCommentTaskRef = useRef(null);
  useEffect(() => { activeCommentTaskRef.current = activeCommentTask; }, [activeCommentTask]);

  // ── Notifications (server is the single source of truth) ──
  // The backend derives pending timesheets, rejected/approved timesheets,
  // overdue tasks, the Friday reminder, and new comments — and now also
  // persists which ones each user has read/cleared (notification_state
  // table), so that state survives refreshes and logins. We just fetch,
  // poll, and forward read/clear actions to the server.
  const [serverNotifications, setServerNotifications] = useState([]);
  // Chat — total unread message count across all conversations, for the
  // sidebar badge. The ChatPage itself fetches full conversation/message
  // data on its own; this is just enough to drive the nav badge so it's
  // visible even while the user is on a different page.
  const [chatUnreadTotal, setChatUnreadTotal] = useState(0);
  const chatRefreshRef = useRef(null); // set by ChatPage while mounted, so the socket below can ask it to refetch live
  // Live chat signals — bumped by the socket listeners below, consumed by
  // ChatPage via props. Each is a small object (not a counter) so ChatPage's
  // effects fire exactly once per actual event, even if the value happens to
  // repeat (e.g. two messages with the same shape).
  const [liveChatMessage, setLiveChatMessage] = useState(null);
  const [liveChatConversationNew, setLiveChatConversationNew] = useState(null);
  const [liveChatRead, setLiveChatRead] = useState(null);

  const fetchNotifications = useCallback(async () => {
    if (!user) return;
    try {
      const data = await API.fetch('/notifications');
      if (Array.isArray(data)) {
        setServerNotifications(data.map((n) => ({ ...n, id: n.key, at: new Date() })));
      }
    } catch {
      // Silently ignore — notifications are non-critical
    }
  }, [user]);

  // Poll for new notifications every 60s while logged in.
  // This is now a fallback safety net (covers missed events, server
  // restarts, brief disconnects) — the socket below is what makes the
  // badge update instantly in normal operation.
  useEffect(() => {
    if (!user) return;
    const interval = setInterval(fetchNotifications, 60000);
    return () => clearInterval(interval);
  }, [user, fetchNotifications]);

  // ── Real-time notifications (Socket.IO) ──
  // Opens one persistent connection per session, authenticated with the
  // same JWT used for REST calls. The server pushes a notification the
  // moment something happens (e.g. someone comments on a task you're
  // assigned to) — no waiting for the next poll.
  useEffect(() => {
    if (!user) return;
    const token = API.token;
    if (!token) return;

    const socket = io(SOCKET_BASE, {
      auth: { token },
      transports: ['websocket', 'polling'],
    });

    socket.on('notification:new', (note) => {
      setServerNotifications((prev) => {
        // Avoid duplicating one we already have (e.g. arrives via both
        // socket and a poll that fired around the same time).
        if (prev.some((n) => n.id === note.key)) return prev;
        return [{ ...note, id: note.key, read: false, at: new Date() }, ...prev];
      });
    });

    // Someone else created/edited/deleted a row in one of the main
    // tables (users, projects, tasks, assignments, timelogs, timesheets,
    // departments). We don't know exactly what changed, just that this
    // table did — so we re-run the same fetch this tab already runs on
    // login/manual refresh. Bumping refreshKey re-triggers the existing
    // fetchData() effect, which re-fetches everything; simple and
    // self-healing, at the cost of one extra round of GETs per change.
    socket.on('data:changed', () => {
      setRefreshKey((v) => v + 1);
    });

    // Someone else added/removed a comment. Only refetch if the user
    // currently has *that* task's comment drawer open — no point
    // refetching comments for a task nobody's looking at right now.
    socket.on('comments:changed', ({ taskId }) => {
      if (activeCommentTaskRef.current?.id === taskId) {
        fetchCommentsRef.current?.(taskId);
      }
    });

    // ── Chat ──
    // A new message landed in one of our conversations. ChatPage (if
    // mounted) reacts via the liveChatMessage prop; either way the
    // unread badge stays correct because ChatPage recomputes it from
    // the conversation list it refetches on the same signal.
    socket.on('chat:message', (message) => {
      setLiveChatMessage(message);
      // Not viewing the chat page right now — bump the badge directly so
      // it's visible immediately; ChatPage will reconcile the exact count
      // once it's next opened.
      if (pageRef.current !== 'chat') setChatUnreadTotal((n) => n + 1);
    });

    // A new conversation (direct or group) was started with us.
    socket.on('chat:conversation-new', (payload) => {
      setLiveChatConversationNew(payload);
    });

    // Someone else read up to "now" in a conversation we're also in.
    socket.on('chat:read', (payload) => {
      setLiveChatRead(payload);
    });

    // Self-healing after a dropped connection: if ChatPage is mounted
    // when we reconnect, force it to refetch so any chat events missed
    // while offline aren't silently lost (same idea as data:changed,
    // just triggered by the connection itself rather than a write).
    let hasConnectedOnce = false;
    socket.on('connect', () => {
      if (hasConnectedOnce) chatRefreshRef.current?.();
      hasConnectedOnce = true;
    });

    socket.on('connect_error', (err) => {
      // Non-fatal — the 60s poll above still covers us while disconnected.
      console.warn('Realtime connection error:', err.message);
    });

    return () => socket.disconnect();
  }, [user]);


  // Fetch comments for the currently open task drawer
  const fetchComments = useCallback(async (taskId) => {
    if (!taskId) return;
    try {
      const data = await API.fetch(`/comments?task_id=${taskId}`);
      if (Array.isArray(data)) {
        // Map snake_case backend fields to camelCase for consistency
        setComments(data.map((c) => ({
          id: c.id, taskId: c.task_id, userId: c.user_id,
          body: c.body, createdAt: c.created_at, updatedAt: c.updated_at,
          userName: c.user_name, userRole: c.user_role,
        })));
      }
    } catch {
      setComments([]);
    }
  }, []);
  const fetchCommentsRef = useRef(fetchComments);
  useEffect(() => { fetchCommentsRef.current = fetchComments; }, [fetchComments]);

  const openCommentDrawer = useCallback((task) => {
    setActiveCommentTask(task);
    fetchComments(task.id);
  }, [fetchComments]);

  // Initialize and restore session
  useEffect(() => {
    const initApp = async () => {
      try {
        const token = sessionStorage.getItem('pp_token');
        if (token) {
          API.setToken(token);
          try {
            const userData = await API.me();
            setUser(userData ? mapFields('pp_users', userData, 'toFrontend') : userData);
            setLoginError('');
          } catch (err) {
            API.setToken(null);
            DB.session.clear();
          }
        }
      } catch (err) {
        console.error('Init error:', err);
      }
    };
    initApp();
  }, []);

  // Fetch all data when user logs in or refresh is triggered
  useEffect(() => {
    if (!user) return;
    
    const fetchData = async () => {
      setLoading(true);
      try {
        const [u, p, t, a, tl, ts, d] = await Promise.all([
          DB.table('pp_users').all(),
          DB.table('pp_projects').all(),
          DB.table('pp_tasks').all(),
          DB.table('pp_assignments').all(),
          DB.table('pp_timelogs').all(),
          DB.table('pp_timesheets').all(),
          DB.table('pp_departments').all(),
        ]);
        setUsers(u);
        setProjects(p);
        setTasks(t);
        setAssignments(a);
        setTimelogs(tl);
        setTimesheets(ts);
        setDepartments(d);
        fetchNotifications();
      } catch (err) {
        console.error('Data fetch error:', err);
        showToast('Failed to load data', 'error');
      } finally {
        setLoading(false);
      }
    };

    fetchData();
  }, [user, refreshKey]);

  // Persist last open view so it survives refreshes/relogins
  useEffect(() => {
    sessionStorage.setItem('pp_last_view', page);
  }, [page]);

  const isAdmin = user?.role === 'Admin';
  const isManager = user?.role === 'Admin' || user?.role === 'Manager' || user?.role === 'ProjectLeader';
  // Reports is the one manager-tier page Project Leaders don't get
  const canViewReports = user?.role === 'Admin' || user?.role === 'Manager';
  // Timesheets: every role submits their own hours; Admin/Manager/ProjectLeader
  // additionally get the Team Approvals tab (handled inside TimesheetsPage itself).
  const canViewTimesheets = !!user;

  const showToast = (message, type = 'success') => {
    setToast({ message, type });
    setTimeout(() => setToast(null), 3000);
  };

  // If the restored last-open view isn't valid for this user's role, fall back to dashboard
  useEffect(() => {
    if (!user) return;
    const adminOnly = ['users', 'departments', 'datamanage'];
    if (adminOnly.includes(page) && !isAdmin) setPage('dashboard');
    if (page === 'timesheets' && !canViewTimesheets) setPage('dashboard');
  }, [user, isAdmin, isManager, canViewTimesheets, page]);

  const handleLogin = async (identifier, password) => {
    if (!identifier || !password) {
      setLoginError('Please enter your email/employee ID and password.');
      return;
    }
    try {
      setLoading(true);
      const data = await DB.login(identifier, password);
      setUser(data ? mapFields('pp_users', data, 'toFrontend') : data);
      setLoginError('');
    } catch (err) {
      setLoginError(err.message);
    } finally {
      setLoading(false);
    }
  };

  const handleLogout = () => {
    DB.session.clear();
    API.setToken(null);
    setUser(null);
    setPage('dashboard');
    sessionStorage.setItem('pp_last_view', 'dashboard');
    setModal(null);
    setRefreshKey((v) => v + 1);
  };

  const refresh = () => setRefreshKey((v) => v + 1);

  const activeTeamIds = useMemo(() => {
    if (isAdmin) return users.filter((u) => u.isActive).map((u) => u.id);
    return users.filter((u) => u.managerId === user?.id).map((u) => u.id);
  }, [isAdmin, user, users]);

  const pendingTimesheetsCount = useMemo(() => {
    if (!isManager) return 0;
    return timesheets.filter((ts) => activeTeamIds.includes(ts.userId) && ts.status === 'Submitted').length;
  }, [activeTeamIds, isManager, timesheets]);

  const allNotifications = useMemo(
    () => [...serverNotifications].sort((a, b) => new Date(b.at) - new Date(a.at)),
    [serverNotifications]
  );

  const markRead = useCallback((id) => {
    // Optimistic: flip locally immediately, persist in background.
    setServerNotifications((prev) => prev.map((n) => (n.id === id ? { ...n, read: true } : n)));
    API.fetch(`/notifications/${encodeURIComponent(id)}/read`, { method: 'POST' }).catch(() => {
      // Non-critical — worst case it re-shows as unread next poll.
    });
  }, []);

  const clearAll = useCallback(() => {
    const keys = serverNotifications.map((n) => n.id);
    setServerNotifications([]);
    if (keys.length === 0) return;
    API.fetch('/notifications/clear-all', {
      method: 'POST',
      body: JSON.stringify({ keys }),
    }).catch(() => {
      // Non-critical — worst case cleared items reappear next poll.
    });
  }, [serverNotifications]);

  // ── Sound + bottom-right toast popup + native OS notification ──
  const handleNotificationNavigate = useCallback((link) => { setPage(link); setModal(null); }, []);
  const { toasts, dismissToast } = useNotificationAlerts(allNotifications, {
    onNavigate: handleNotificationNavigate,
    enabled: !!user,
  });

  const pageContent = () => {
    if (!user) return <LoginScreen users={users} onLogin={handleLogin} error={loginError} theme={theme} toggleTheme={toggleTheme} />;
    switch (page) {
      case 'dashboard': return <DashboardPage user={user} users={users} projects={projects} tasks={tasks} timelogs={timelogs} assignments={assignments} timesheets={timesheets} isManager={isManager} isAdmin={isAdmin} activeTeamIds={activeTeamIds} onNavigate={(link) => { setPage(link); setModal(null); }} />;
      case 'projects': return <ProjectsPage user={user} projects={projects} users={users} tasks={tasks} timelogs={timelogs} assignments={assignments} onOpenModal={setModal} refresh={refresh} showToast={showToast} />;
      case 'tasks': return <TasksPage user={user} projects={projects} tasks={tasks} timelogs={timelogs} assignments={assignments} users={users} onOpenModal={setModal} refresh={refresh} showToast={showToast} onOpenComments={openCommentDrawer} />;
      case 'users': return <UsersPage users={users} departments={departments} onOpenModal={setModal} refresh={refresh} showToast={showToast} />;
      case 'assignments': return <AssignmentsPage user={user} projects={projects} tasks={tasks} users={users} assignments={assignments} timelogs={timelogs} onOpenModal={setModal} refresh={refresh} showToast={showToast} />;
      case 'timelog': return <TimeLogPage user={user} projects={projects} tasks={tasks} users={users} timelogs={timelogs} assignments={assignments} refresh={refresh} showToast={showToast} />;
      case 'reports': return canViewReports ? <ReportsPage projects={projects} tasks={tasks} users={users} timelogs={timelogs} /> : <div className="empty-state"><p>You don't have access to this page</p></div>;
      case 'timesheets': return <TimesheetsPage
  user={user}
  users={users}
  projects={projects}
  tasks={tasks}
  assignments={assignments}
  timesheets={timesheets}
  timelogs={timelogs}
  onUpdate={(action, payload) => handleTimesheetUpdate(action, payload, refresh)}
  showToast={showToast}
  onNavigate={(link) => { setPage(link); setModal(null); }}
/>;
      case 'calendar': return <CalendarPage user={user} users={users} timelogs={timelogs} projects={projects} tasks={tasks} showToast={showToast} />;
      case 'departments': return <DepartmentsPage users={users} />;
      case 'team-management': return isAdmin ? <TeamManagementPage users={users} showToast={showToast} refresh={refresh} /> : <div className="empty-state"><p>You don't have access to this page</p></div>;
      case 'chat': return <ChatPage
  user={user}
  users={users}
  canCreateGroup={isManager}
  registerRefresh={(fn) => { chatRefreshRef.current = fn; }}
  liveMessage={liveChatMessage}
  liveConversationNew={liveChatConversationNew}
  liveRead={liveChatRead}
  onUnreadChange={setChatUnreadTotal}
/>;
      case 'datamanage': return <DataManagePage refresh={refresh} showToast={showToast} />;
      default: return <div className="empty-state"><p>Page not found</p></div>;
    }
  };

  return (
    <div id="app">
      {user ? (
        <>
          <header className="mobile-bar">
            <img src={theme === "light" ? "/logo-light.svg" : "/logo.svg"} alt="clove-logo" />
          </header>
          <div className={`nav-backdrop ${navOpen ? 'open' : ''}`} onClick={() => setNavOpen(false)} />
          <div className={`sidebar ${navOpen ? 'open' : ''}`} onClick={(e) => { if (e.target.closest('.nav-item, .theme-toggle-row')) setNavOpen(false); }}>
            <div className="sidebar-logo">
              <img src={theme === "light" ? "/logo-light.svg" : "/logo.svg"} alt="clove-logo" />
            </div>
            <div className="nav-section">
              <div className="nav-label">Menu</div>
              {NAV.map((item) => {
                if (item.id === 'timesheets' && !canViewTimesheets) return null;
                if (item.id === 'reports' && !canViewReports) return null;
                return (
                  <div
                    key={item.id}
                    className={`nav-item ${page === item.id ? 'active' : ''}`}
                    onClick={() => { setPage(item.id); setModal(null); }}
                    title={item.label}
                  >
                    {icon(item.icon)}<span>{item.label}</span>
                    {item.id === 'timesheets' && pendingTimesheetsCount > 0 ? <span style={{ background: 'var(--red)', color: '#fff', fontSize: 10, fontWeight: 700, padding: '1px 6px', borderRadius: 10, marginLeft: 'auto' }}>{pendingTimesheetsCount}</span> : null}
                    {item.id === 'chat' && chatUnreadTotal > 0 ? <span style={{ background: 'var(--accent)', color: '#fff', fontSize: 10, fontWeight: 700, padding: '1px 6px', borderRadius: 10, marginLeft: 'auto' }}>{chatUnreadTotal}</span> : null}
                  </div>
                );
              })}
              {isAdmin ? (
                <>
                  <div className="nav-label" style={{ marginTop: 16 }}>Admin</div>
                  <div className={`nav-item ${page === 'users' ? 'active' : ''}`} onClick={() => { setPage('users'); setModal(null); }}>{icon('users')}<span>Users</span></div>
                  <div className={`nav-item ${page === 'team-management' ? 'active' : ''}`} onClick={() => { setPage('team-management'); setModal(null); }}>{icon('users')}<span>Team Management</span></div>
                  <div className={`nav-item ${page === 'departments' ? 'active' : ''}`} onClick={() => { setPage('departments'); setModal(null); }}>{icon('building')}<span>Departments</span></div>
                  <div className={`nav-item ${page === 'datamanage' ? 'active' : ''}`} onClick={() => { setPage('datamanage'); setModal(null); }}>{icon('database')}<span>Data</span></div>
                </>
              ) : null}
            </div>
            <div className="sidebar-footer">
              <button className="theme-toggle-row" onClick={() => setModal({ type: 'settings' })} title="Settings">
                <span>Settings</span>
                {icon('settings')}
              </button>
              <div className="user-chip">
                <Avatar name={user.name} role={user.role} />
                <div className="user-info">
                  <div className="user-name">{user.name}</div>
                  <div className="user-role">{user.role}</div>
                </div>
                <button className="btn-logout" onClick={handleLogout} title="Sign out">{icon('logout')}</button>
              </div>
            </div>
          </div>
          <nav className="bottom-nav" aria-label="Quick navigation">
            {bottomNavFor(user.role).map((item) => (
              <button key={item.id} type="button" className={page === item.id && !navOpen ? 'active' : ''}
                aria-current={page === item.id ? 'page' : undefined}
                onClick={() => { setPage(item.id); setModal(null); setNavOpen(false); }}>
                <span className="bottom-nav-icon">{icon(item.icon)}</span>
                <span>{item.label}</span>
              </button>
            ))}
            <button type="button" className={`nav-toggle ${navOpen || !bottomNavFor(user.role).some((i) => i.id === page) ? 'active' : ''}`}
              aria-label="Open menu" aria-expanded={navOpen} onClick={() => setNavOpen(true)}>
              <span className="bottom-nav-icon">
                <Avatar name={user.name} role={user.role} />
                {chatUnreadTotal > 0 ? <span className="bottom-nav-badge">{chatUnreadTotal > 9 ? '9+' : chatUnreadTotal}</span> : null}
              </span>
              <span>Menu</span>
            </button>
          </nav>
          <div className="main">
            <div className="main-topbar" style={{ position:'absolute', top:'2px', right:'5px', display: 'flex', justifyContent: 'flex-end', alignItems: 'center', padding: '10px 24px 0', gap: 10 }}>
              <NotificationCenter
                notifications={allNotifications}
                markRead={markRead}
                clearAll={clearAll}
                onNavigate={(link) => { setPage(link); setModal(null); }}
              />
            </div>
            <div className="page">{pageContent()}</div>
          </div>
          {modal ? <ModalRenderer modal={modal} setModal={setModal} refresh={refresh} showToast={showToast} user={user} projects={projects} tasks={tasks} users={users} departments={departments} assignments={assignments} theme={theme} toggleTheme={toggleTheme} /> : null}
          {activeCommentTask ? (
            <TaskCommentDrawer
              task={activeCommentTask}
              user={user}
              users={users}
              comments={comments}
              onClose={() => { setActiveCommentTask(null); setComments([]); }}
              onCommentAdded={() => fetchComments(activeCommentTask.id)}
            />
          ) : null}
        </>
      ) : (
        <LoginScreen users={users} onLogin={handleLogin} error={loginError} theme={theme} toggleTheme={toggleTheme} />
      )}
      {toast ? <div className={`toast ${toast.type === 'error' ? 'toast-error' : 'toast-success'}`}>{toast.message}</div> : null}
      <ToastPopupStack
        toasts={toasts}
        onDismiss={dismissToast}
        onNavigate={handleNotificationNavigate}
        markRead={markRead}
      />
    </div>
  );
}

function LoginScreen({ onLogin, error, theme, toggleTheme }) {
  const [identifier, setIdentifier] = useState('');
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [previewName, setPreviewName] = useState(null);

  useEffect(() => {
    const trimmed = identifier.trim();
    if (!trimmed || trimmed.includes('@')) { setPreviewName(null); return; }

    const timer = setTimeout(async () => {
      const name = await API.lookupName(trimmed);
      setPreviewName(name);
    }, 400);

    return () => clearTimeout(timer);
  }, [identifier]);

  return (
    <div id="login-screen">
      <button className="theme-toggle" onClick={toggleTheme} title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'} style={{ position: 'fixed', top: 20, right: 20, zIndex: 10 }}>{icon(theme === 'dark' ? 'sun' : 'moon')}</button>
      <div className="login-card">
        <img src={theme === "light" ? "/logo-light.svg" : "/logo.svg"} alt="clove-logo" />
        {error ? <div className="alert alert-error">{error}</div> : null}
        <div className="form-group">
          <label>Email or Employee ID</label>
          <input
            className="form-control"
            type="text"
            value={identifier}
            onChange={(e) => setIdentifier(e.target.value)}
            placeholder="name@clovetech.com or Clove-0001"
          />
          {previewName ? (
            <div className="text-sm" style={{ marginTop: 6, color: 'var(--accent)' }}>
              {icon('users')} {previewName}
            </div>
          ) : null}
        </div>
        <div className="form-group">
          <label>Password</label>
          <div className="password-field">
            <input
              className="form-control"
              type={showPassword ? 'text' : 'password'}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder="Enter password"
              onKeyDown={(e) => { if (e.key === 'Enter') onLogin(identifier, password); }}
            />
            <button
              type="button"
              className="password-toggle"
              onClick={() => setShowPassword((s) => !s)}
              title={showPassword ? 'Hide password' : 'Show password'}
              tabIndex={-1}
            >
              {icon(showPassword ? 'eye-off' : 'eye')}
            </button>
          </div>
        </div>
        <button className="btn btn-primary btn-full" onClick={() => onLogin(identifier, password)}>Sign In</button>
        <p className="text-sm text-muted mt-8" style={{ textAlign: 'center' }}>
          Use your company credentials. Example: <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent)' }}>name@clovetech.com</span> or <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--accent)' }}>Clove-0001</span>
        </p>
      </div>
    </div>
  );
}

// Monthly performance score for one user — a single "short and sweet"
// composite built from what's already loaded on the dashboard, no extra
// API calls needed. Weighting is intentionally simple: hours count a
// little, finished work counts more, approved timesheets count most
// (it's the one signal that someone else has actually signed off).
// Monthly performance rating for one user, expressed out of 10 — a single
// "short and sweet" number built from what's already loaded on the
// dashboard, no extra API calls needed. Each input is normalized against
// a rough monthly benchmark (160 working hours, 5 tasks, 4 timesheets)
// and capped at 10 so one stellar month can't blow past the scale.
// Standard shift length used as the "one working day" baseline for the
// hours benchmark. Office runs 3 shifts (Shift-A 6:30–15:00, Shift-B
// 15:00–23:30, General 9:00–18:30) — all land around 8.5–9.5 hrs, and the
// data model doesn't track which shift a user is on, so 8.5 hrs/day is
// used as a single fair average across all three.
// ──────────────────────────────────────────────────────────────
// FIXED PERFORMANCE WEIGHTS
// ──────────────────────────────────────────────────────────────
// These used to be configurable per-department from an Admin → Performance
// Settings page (persisted in localStorage). That page has been removed —
// the whole team now uses one fixed formula, no per-department overrides.
const PERFORMANCE_WEIGHTS = {
  hoursWeight: 4,             // points out of 10 for hours logged vs expected
  tasksWeight: 4,             // points out of 10 for completed task *hours* vs assigned task hours
  sheetsWeight: 2,            // points out of 10 for approved timesheets
  shiftHours: 8,              // "one working day" baseline used for the hours benchmark
  overduePenaltyPerTask: 0.1, // points deducted per currently-overdue open task
  overduePenaltyCap: 1,       // max total points the overdue penalty can remove
  lateCompletionPenaltyPerTask: 0.1, // points deducted per task completed late *this month*
  lateCompletionPenaltyCap: 1,       // max total points the late-completion penalty can remove
};

function getPerformanceWeights() {
  return PERFORMANCE_WEIGHTS;
}

// Off-days for a given month: every Sunday, plus the 2nd and 4th
// Saturday (matches the office's actual weekly-off policy). Returns the
// count of real working days that month (28–31 days, leap years, etc.
// are all handled automatically by walking the calendar) and the set of
// off-day date strings so logged hours can be split into regular vs OT.
// Walks every day from `start` to `end` inclusive (both 'YYYY-MM-DD'),
// classifying Sundays and 2nd/4th Saturdays as off-days. Works for any
// range, not just a single calendar month, so the Performance panel's
// quarter view gets correctly-scaled expected hours instead of only
// counting the first month of the quarter. "Nth Saturday of its month"
// is derived from the day-of-month (Saturdays are always 7 days apart,
// so (dom-1)/7 + 1 gives the right occurrence regardless of where the
// range itself starts).
function getWorkingDaysInRange(start, end) {
  const offDates = new Set();
  let workingDays = 0;
  const cur = new Date(start + 'T00:00:00');
  const endDate = new Date(end + 'T00:00:00');

  while (cur <= endDate) {
    const dow = cur.getDay(); // 0 = Sunday, 6 = Saturday
    const dateStr = localDateStr(cur);
    if (dow === 0) {
      offDates.add(dateStr);
    } else if (dow === 6) {
      const nthSaturday = Math.floor((cur.getDate() - 1) / 7) + 1;
      if (nthSaturday === 2 || nthSaturday === 4) {
        offDates.add(dateStr);
      } else {
        workingDays++;
      }
    } else {
      workingDays++;
    }
    cur.setDate(cur.getDate() + 1);
  }
  return { workingDays, offDates };
}

function computeUserPerformance(userId, { users, tasks, assignments, timelogs, timesheets }, monthStart, monthEnd) {
  const weights = getPerformanceWeights();
  // Hours logged is judged against days that have actually happened, not
  // the whole period. Without this, someone looking at their rating on
  // day 3 of a 24-working-day month sees "12h of 192h expected" and it
  // reads like they're badly behind, when really 21 of those days simply
  // haven't occurred yet. Cap the range used for the expected-hours
  // benchmark at today (for a period that's still in progress); a period
  // that's already fully in the past still uses its full working-day count.
  const todayStr = localDateStr();
  const hoursRangeEnd = todayStr < monthStart ? monthStart : (todayStr > monthEnd ? monthEnd : todayStr);
  const { workingDays, offDates } = todayStr < monthStart
    ? { workingDays: 0, offDates: new Set() } // period hasn't started yet — nothing elapsed to judge yet
    : getWorkingDaysInRange(monthStart, hoursRangeEnd);
  // Number of calendar months the range spans (1 for a month view, 3 for
  // a quarter) — used to scale the ~4-weekly-timesheets-per-month
  // expectation below so quarter view doesn't max out that score after
  // just 4 approved sheets out of ~13 possible weeks.
  const [rangeStartY, rangeStartM] = monthStart.split('-').map(Number);
  const [rangeEndY, rangeEndM] = monthEnd.split('-').map(Number);
  const monthsInRange = (rangeEndY * 12 + rangeEndM) - (rangeStartY * 12 + rangeStartM) + 1;
  const expectedHours = workingDays * weights.shiftHours;

  const myLogs = timelogs.filter((l) => l.userId === userId && l.date >= monthStart && l.date <= monthEnd);
  // Hours logged on a normal working day count as regular hours toward
  // the benchmark. Hours logged on a Sunday / 2nd-4th Saturday — a day
  // nobody was required to work — count as OT and are rewarded as a
  // bonus on top, instead of just being folded in as if it were expected.
  const regularHours = myLogs.filter((l) => !offDates.has(l.date)).reduce((sum, l) => sum + parseFloat(l.hours || 0), 0);
  const otHours = myLogs.filter((l) => offDates.has(l.date)).reduce((sum, l) => sum + parseFloat(l.hours || 0), 0);
  const hours = regularHours + otHours;

  const myTaskIds = new Set(assignments.filter((a) => a.userId === userId).map((a) => a.taskId));
  const myTasks = tasks.filter((t) => myTaskIds.has(t.id)); // still used below for overdue / late-completion tracking
  const myAssignments = assignments.filter((a) => a.userId === userId);

  // "Done" here means THIS person's own assignment is done — driven by
  // the same per-assignment status (their logged hours vs their assigned
  // hours, with the manual Done/Reopen override) shown on the Assignments
  // page — not the task's overall status field. A task can be globally
  // "Done" while this person's own slice of it is still Todo/Ongoing (e.g.
  // a co-assignee finished their part, or an admin closed the task before
  // this person logged anything), and the reverse can happen too. Scoring
  // off task.status credits or blames someone for work that isn't theirs.
  const tasksAssigned = myAssignments.length;
  const assignmentStatuses = myAssignments.map((a) => assignmentProgress(a, timelogs));
  const tasksDone = assignmentStatuses.filter((p) => p.computedStatus === 'Done').length;
  const tasksOpen = tasksAssigned - tasksDone;

  // Size-weighted completion: sum each assignment's own assigned hours
  // (not the task's total estimate — a task can be split across several
  // people with different hour allocations) for completed assignments
  // against everything assigned, instead of a flat count. This stops
  // "2 done out of 3 assigned" scoring the same whether those were two
  // 1-hour tickets or two 40-hour builds. Assignments with no assignedHours
  // set fall back to 1 "unit" each so they still count toward the ratio.
  const assignmentUnits = (a) => {
    const h = parseFloat(a.assignedHours || 0);
    return h > 0 ? h : 1;
  };
  const totalTaskUnits = myAssignments.reduce((s, a) => s + assignmentUnits(a), 0);
  const doneTaskUnits = myAssignments.reduce(
    (s, a, i) => s + (assignmentStatuses[i].computedStatus === 'Done' ? assignmentUnits(a) : 0),
    0
  );

  // Tasks that are currently overdue — not done, and past their end
  // date as of right now (not just "as of month end"). This catches
  // slipping work in real time: a task that's been sitting 3 weeks past
  // due in "InProgress" hurts the score today, not just once the month
  // closes out and it's still incomplete.
  const tasksOverdue = myTasks.filter((t) => t.status !== 'Done' && t.endDate && localDateStr(t.endDate) < todayStr).length;

  // Late completions this month: unlike tasksOverdue above (which is
  // memoryless — a task stops counting the instant it's marked Done,
  // even if that happened three weeks late), this checks tasks actually
  // completed *within this month*, using a completion date derived from
  // timelogs (estimateTaskCompletionDate), so a rushed late finish still
  // leaves a mark on the month it happened in.
  const lateCompletions = myTasks.filter((t) => {
    if (t.status !== 'Done' || !t.endDate) return false;
    const completedDate = estimateTaskCompletionDate(t, timelogs);
    if (!completedDate) return false; // no reliable signal for when it crossed Done — don't guess
    if (completedDate < monthStart || completedDate > monthEnd) return false; // completed in a different month
    return completedDate > localDateStr(t.endDate);
  }).length;

  // A timesheet's week runs weekStart..weekStart+6 (Sun–Sat), so a week
  // that starts in the previous month (e.g. weekStart 08-30) can still
  // contain days that fall inside *this* month (e.g. 09-01). Filtering
  // by weekStart alone drops that sheet's points into the wrong month —
  // it never counts toward the month whose days it actually covers.
  // Instead, count a sheet toward this month if its 7-day span overlaps
  // the month range at all: weekStart <= monthEnd && weekEnd >= monthStart.
  const mySheets = timesheets.filter((ts) => {
    if (ts.userId !== userId) return false;
    const weekStartStr = toDateOnly(ts.weekStart);
    if (!weekStartStr) return false;
    const weekEndDate = new Date(weekStartStr + 'T00:00:00');
    weekEndDate.setDate(weekEndDate.getDate() + 6);
    const weekEndStr = localDateStr(weekEndDate);
    return weekStartStr <= monthEnd && weekEndStr >= monthStart;
  });
  const approvedSheets = mySheets.filter((ts) => ts.status === 'Approved').length;

  const hoursScore  = expectedHours > 0 ? Math.min(regularHours / expectedHours, 1) * weights.hoursWeight : 0;
  // Completion rate against estimated hours of what was actually
  // assigned — see taskUnits/doneTaskUnits above.
  const tasksScore  = totalTaskUnits > 0 ? Math.min(doneTaskUnits / totalTaskUnits, 1) * weights.tasksWeight : 0;
  const sheetsScore = Math.min(approvedSheets / (4 * monthsInRange), 1) * weights.sheetsWeight;
  // OT worked on an off-day is extra credit, not part of the base 10 —
  // capped small so it can nudge a rating up but never dominate it.
  const otBonus = expectedHours > 0 ? Math.min(otHours / (expectedHours * 0.15), 1) * 0.5 : 0;
  // Overdue penalty is subtracted after the base score is assembled, so
  // it can drag a rating down without affecting how the positive signals
  // are weighted against each other.
  const overduePenalty = Math.min(tasksOverdue * weights.overduePenaltyPerTask, weights.overduePenaltyCap);
  // Late-completion penalty is separate from (and additive with) the
  // overdue penalty above: overduePenalty covers "what's slipping right
  // now"; this covers "what pattern of lateness happened this month",
  // including tasks that were finished late and then closed out.
  const lateCompletionPenalty = Math.min(lateCompletions * weights.lateCompletionPenaltyPerTask, weights.lateCompletionPenaltyCap);

  const rating = Math.round(Math.max(0, Math.min(hoursScore + tasksScore + sheetsScore + otBonus - overduePenalty - lateCompletionPenalty, 10)) * 10) / 10;

  return {
    hours, regularHours, otHours, expectedHours, workingDays,
    tasksDone, tasksAssigned, tasksOpen, tasksOverdue, overduePenalty,
    lateCompletions, lateCompletionPenalty, approvedSheets, rating,
    // Raw component scores + weights used, so the UI can render an exact
    // formula breakdown instead of just the final number.
    hoursScore, tasksScore, sheetsScore, otBonus,
    totalTaskUnits, doneTaskUnits, weights,
  };
}

// Calendar-month range, `offset` whole months back from the current one
// (0 = this month, 1 = last month, 2 = two months ago, ...). Powers the
// Performance panel's month picker as well as the trend comparison.
function monthRangeFromOffset(offset) {
  const now = new Date();
  const y = now.getFullYear(), m = now.getMonth() - offset;
  const d = new Date(y, m, 1);
  const Y = d.getFullYear(), M = d.getMonth();
  const pad = (n) => String(n).padStart(2, '0');
  const start = `${Y}-${pad(M + 1)}-01`;
  const lastDay = new Date(Y, M + 1, 0).getDate();
  const end = `${Y}-${pad(M + 1)}-${pad(lastDay)}`;
  const label = d.toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
  return { start, end, label };
}

// Calendar-quarter range (Q1 Jan–Mar ... Q4 Oct–Dec), `offset` whole
// quarters back from the current one. Same offset convention as
// monthRangeFromOffset so the picker can reuse one navigation model.
function quarterRangeFromOffset(offset) {
  const now = new Date();
  const currentQuarterIndex = Math.floor(now.getMonth() / 3); // 0-3
  const totalQuarters = now.getFullYear() * 4 + currentQuarterIndex - offset;
  const y = Math.floor(totalQuarters / 4);
  const q = ((totalQuarters % 4) + 4) % 4; // 0-3, safe for negative totals
  const startMonth = q * 3; // 0-indexed
  const pad = (n) => String(n).padStart(2, '0');
  const start = `${y}-${pad(startMonth + 1)}-01`;
  const endMonth = startMonth + 2;
  const lastDay = new Date(y, endMonth + 1, 0).getDate();
  const end = `${y}-${pad(endMonth + 1)}-${pad(lastDay)}`;
  const label = `Q${q + 1} ${y}`;
  return { start, end, label };
}

function previousMonthRange() {
  return monthRangeFromOffset(1);
}

function currentMonthRange() {
  return monthRangeFromOffset(0);
}

function ratingColor(rating) {
  if (rating >= 8) return '#22c55e';   // green
  if (rating >= 5) return '#3b82f6';   // blue
  if (rating >= 3) return '#f59e0b';   // amber
  return '#ef4444';                    // red
}

function trendArrow(delta) {
  if (delta > 0.05) return { symbol: '▲', color: '#22c55e' };
  if (delta < -0.05) return { symbol: '▼', color: '#ef4444' };
  return { symbol: '▬', color: 'var(--muted)' };
}

function TrendBadge({ current, previous }) {
  const delta = Math.round((current - previous) * 10) / 10;
  const { symbol, color } = trendArrow(delta);
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4, fontSize: 13, fontWeight: 700, color }}>
      {symbol} {delta > 0 ? '+' : ''}{delta.toFixed(1)}
    </span>
  );
}

function PerformancePanel({ user, users, tasks, assignments, timelogs, timesheets }) {
  // Period picker: 'month' or 'quarter', each with its own offset so
  // switching granularity doesn't lose your place in the other one.
  // offset 0 = current period, 1 = one back, 2 = two back, etc. — you
  // can browse into the past but never past the current period.
  const [periodType, setPeriodType] = useState('month');
  const [monthOffset, setMonthOffset] = useState(0);
  const [quarterOffset, setQuarterOffset] = useState(0);
  const offset = periodType === 'month' ? monthOffset : quarterOffset;
  const setOffset = periodType === 'month' ? setMonthOffset : setQuarterOffset;
  const isCurrentPeriod = offset === 0;

  const { start, end, label } = useMemo(
    () => (periodType === 'month' ? monthRangeFromOffset(offset) : quarterRangeFromOffset(offset)),
    [periodType, offset]
  );
  const { start: prevStart, end: prevEnd, label: prevLabel } = useMemo(
    () => (periodType === 'month' ? monthRangeFromOffset(offset + 1) : quarterRangeFromOffset(offset + 1)),
    [periodType, offset]
  );
  const isOverall = user.role === 'Admin' || user.role === 'Manager';
  const [breakdownFor, setBreakdownFor] = useState(null); // { perf, label, name } | null

  const periodPicker = (
    <div className="flex items-center gap-8" style={{ flexWrap: 'wrap' }}>
      <div style={{ display: 'inline-flex', border: '1px solid var(--border)', borderRadius: 'var(--radius)', overflow: 'hidden' }}>
        {['month', 'quarter'].map((type) => (
          <button
            key={type}
            onClick={() => setPeriodType(type)}
            style={{
              padding: '4px 10px',
              fontSize: 12,
              fontWeight: 600,
              border: 'none',
              cursor: 'pointer',
              background: periodType === type ? 'var(--accent)' : 'transparent',
              color: periodType === type ? '#fff' : 'var(--muted)',
            }}
          >
            {type === 'month' ? 'Month' : 'Quarter'}
          </button>
        ))}
      </div>
      <div className="flex items-center gap-4">
        <button
          className="btn btn-ghost btn-sm"
          onClick={() => setOffset((o) => o + 1)}
          title={`Previous ${periodType}`}
          style={{ padding: '2px 8px', lineHeight: 1 }}
        >
          ‹
        </button>
        <span className="text-sm" style={{ minWidth: periodType === 'month' ? 118 : 64, textAlign: 'center', fontWeight: 600 }}>
          {label}
        </span>
        <button
          className="btn btn-ghost btn-sm"
          onClick={() => setOffset((o) => Math.max(0, o - 1))}
          disabled={isCurrentPeriod}
          title={`Next ${periodType}`}
          style={{ padding: '2px 8px', lineHeight: 1, opacity: isCurrentPeriod ? 0.35 : 1, cursor: isCurrentPeriod ? 'default' : 'pointer' }}
        >
          ›
        </button>
      </div>
      {!isCurrentPeriod ? (
        <button className="btn btn-ghost btn-sm" onClick={() => setOffset(0)} style={{ fontSize: 12, color: 'var(--accent)' }}>
          Current
        </button>
      ) : null}
    </div>
  );

  const perf = useMemo(
    () => computeUserPerformance(user.id, { users, tasks, assignments, timelogs, timesheets }, start, end),
    [user.id, users, tasks, assignments, timelogs, timesheets, start, end]
  );
  // Same computation shifted back one calendar month, purely to drive the
  // ▲/▼ trend indicator — a flat 7.0 this month reads very differently
  // depending on whether last month was a 5.0 (improving) or a 9.0
  // (consistently struggling now), and the single number alone can't
  // tell a manager which.
  const prevPerf = useMemo(
    () => computeUserPerformance(user.id, { users, tasks, assignments, timelogs, timesheets }, prevStart, prevEnd),
    [user.id, users, tasks, assignments, timelogs, timesheets, prevStart, prevEnd]
  );

  const team = useMemo(() => {
    if (!isOverall) return [];
    return users
      .filter((u) => u.isActive)
      .map((u) => ({
        user: u,
        ...computeUserPerformance(u.id, { users, tasks, assignments, timelogs, timesheets }, start, end),
        prevRating: computeUserPerformance(u.id, { users, tasks, assignments, timelogs, timesheets }, prevStart, prevEnd).rating,
      }))
      .sort((a, b) => b.rating - a.rating);
  }, [isOverall, users, tasks, assignments, timelogs, timesheets, start, end, prevStart, prevEnd]);

  if (!isOverall) {
    return (
      <div className="panel mt-16">
        <div className="panel-header">
          <div className="flex items-center gap-8">
            <h3>My Performance</h3>
            <button
              className="btn btn-ghost btn-sm"
              onClick={() => setBreakdownFor({ perf, label })}
              title="How is this calculated?"
              style={{ padding: 4, lineHeight: 0, color: 'var(--muted)' }}
            >
              {icon('info')}
            </button>
          </div>
          {periodPicker}
        </div>
        <div className="panel-body flex items-center gap-8" style={{ gap: 24 }}>
          <div style={{ textAlign: 'center', flexShrink: 0 }}>
            <div style={{ fontFamily: 'var(--font-display)', fontSize: 40, fontWeight: 800, color: ratingColor(perf.rating), lineHeight: 1 }}>
              {perf.rating.toFixed(1)}<span style={{ fontSize: 16, color: 'var(--muted)', fontWeight: 600 }}>/10</span>
            </div>
            <div className="text-sm text-muted mt-8">Rating</div>
            <div className="mt-8" title={`vs ${prevLabel}: ${prevPerf.rating.toFixed(1)}/10`}>
              <TrendBadge current={perf.rating} previous={prevPerf.rating} />
            </div>
          </div>
          <div className="divider" style={{ width: 1, height: 48, margin: 0 }} />
          <div className="flex-col" style={{ flex: 1, gap: 6 }}>
            <div className="flex justify-between"><span className="text-sm text-muted">Hours Logged</span><span>{perf.hours.toFixed(1)} <span className="text-muted">/ {perf.expectedHours.toFixed(0)} expected so far</span></span></div>
            {perf.otHours > 0 ? <div className="flex justify-between"><span className="text-sm text-muted">OT (off-days)</span><span style={{ color: 'var(--amber)' }}>+{perf.otHours.toFixed(1)}</span></div> : null}
            <div className="flex justify-between"><span className="text-sm text-muted">Tasks Done</span><span>{perf.tasksDone} / {perf.tasksAssigned} assigned</span></div>
            {perf.tasksOverdue > 0 ? <div className="flex justify-between"><span className="text-sm text-muted">Overdue Tasks</span><span style={{ color: '#ef4444' }}>{perf.tasksOverdue} (-{perf.overduePenalty.toFixed(1)} pts)</span></div> : null}
            {perf.lateCompletions > 0 ? <div className="flex justify-between"><span className="text-sm text-muted">Late Completions</span><span style={{ color: '#ef4444' }}>{perf.lateCompletions} (-{perf.lateCompletionPenalty.toFixed(1)} pts)</span></div> : null}
            <div className="flex justify-between"><span className="text-sm text-muted">Timesheets Approved</span><span>{perf.approvedSheets}</span></div>
          </div>
        </div>
        {breakdownFor ? (
          <PerformanceBreakdownModal perf={breakdownFor.perf} label={breakdownFor.label} onClose={() => setBreakdownFor(null)} />
        ) : null}
      </div>
    );
  }

  const best = team.length > 0 ? team[0] : null;

  return (
    <div className="panel mt-16">
      <div className="panel-header"><h3>Team Performance</h3>{periodPicker}</div>
      {best && best.rating > 0 ? (
        <div className="panel-body" style={{ paddingBottom: 0 }}>
          <div className="flex items-center gap-8" style={{ background: 'rgba(245,158,11,.08)', border: '1px solid rgba(245,158,11,.25)', borderRadius: 'var(--radius)', padding: '12px 16px' }}>
            <span style={{ fontSize: 22 }}>🏆</span>
            <div style={{ flex: 1 }}>
              <div className="text-sm text-muted">{periodType === 'month' ? 'Employee of the Month' : 'Top Performer'}</div>
              <div style={{ fontWeight: 700 }}>{best.user.name}</div>
            </div>
            <div style={{ fontFamily: 'var(--font-display)', fontSize: 22, fontWeight: 800, color: ratingColor(best.rating) }}>
              {best.rating.toFixed(1)}<span style={{ fontSize: 12, color: 'var(--muted)', fontWeight: 600 }}>/10</span>
            </div>
          </div>
        </div>
      ) : null}
      <div className="table-wrap-sticky">
        <table>
          <thead><tr><th>Name</th><th>Hours</th><th>OT</th><th>Tasks (Done/Assigned)</th><th>Overdue</th><th>Late</th><th>Timesheets OK</th><th>Rating</th><th>Trend</th></tr></thead>
          <tbody>
            {team.length > 0 ? team.map((row) => (
              <tr key={row.user.id}>
                <td>{row.user.name}{best && row.user.id === best.user.id ? ' 🏆' : ''}</td>
                <td>{row.hours.toFixed(1)}</td>
                <td>{row.otHours > 0 ? <span style={{ color: 'var(--amber)' }}>+{row.otHours.toFixed(1)}</span> : '—'}</td>
                <td>{row.tasksDone} / {row.tasksAssigned}</td>
                <td>{row.tasksOverdue > 0 ? <span style={{ color: '#ef4444' }}>{row.tasksOverdue}</span> : '—'}</td>
                <td title={`Tasks completed after their end date, this ${periodType}`}>{row.lateCompletions > 0 ? <span style={{ color: '#ef4444' }}>{row.lateCompletions}</span> : '—'}</td>
                <td>{row.approvedSheets}</td>
                <td>
                  <span style={{ fontWeight: 700, color: ratingColor(row.rating) }}>{row.rating.toFixed(1)}/10</span>
                  <button
                    className="btn btn-ghost btn-sm"
                    onClick={() => setBreakdownFor({ perf: row, label, name: row.user.name })}
                    title="How is this calculated?"
                    style={{ padding: '2px 4px', lineHeight: 0, color: 'var(--muted)', marginLeft: 4, verticalAlign: 'middle' }}
                  >
                    {icon('info')}
                  </button>
                </td>
                <td title={`vs ${prevLabel}: ${row.prevRating.toFixed(1)}/10`}><TrendBadge current={row.rating} previous={row.prevRating} /></td>
              </tr>
            )) : <tr><td colSpan={9}><div className="empty-state"><p>No activity in this {periodType}</p></div></td></tr>}
          </tbody>
        </table>
      </div>
      {breakdownFor ? (
        <PerformanceBreakdownModal
          perf={breakdownFor.perf}
          label={breakdownFor.name ? `${breakdownFor.name} — ${breakdownFor.label}` : breakdownFor.label}
          onClose={() => setBreakdownFor(null)}
        />
      ) : null}
    </div>
  );
}

function DashboardPage({ user, users, projects, tasks, timelogs, assignments, timesheets, isManager, isAdmin, activeTeamIds, onNavigate }) {
  const totalHrs = timelogs.reduce((sum, log) => sum + parseFloat(log.hours || 0), 0);
  const pStatus = projects.reduce((agg, item) => { agg[item.status] = (agg[item.status] || 0) + 1; return agg; }, {});
  const tStatus = tasks.reduce((agg, item) => { agg[item.status] = (agg[item.status] || 0) + 1; return agg; }, {});
  const recentProjects = [...projects].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, 5);
  const recentTasks = [...tasks].sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt)).slice(0, 5);

  // Timesheets from this manager's/admin's team still awaiting a decision —
  // same scope as the red badge already shown next to "Timesheets" in the sidebar.
  const pendingTeamTimesheets = useMemo(() => {
    if (!isManager) return [];
    return timesheets
      .filter((ts) => (activeTeamIds || []).includes(ts.userId) && ts.status === 'Submitted')
      .sort((a, b) => new Date(a.submittedAt || 0) - new Date(b.submittedAt || 0));
  }, [isManager, timesheets, activeTeamIds]);

  // How many hours the current user has already logged today, for the
  // "today's status" chip that links through to the Calendar page.
  const todayIso = localDateStr(new Date());
  const hoursLoggedToday = timelogs
    .filter((log) => log.userId === user.id && toDateOnly(log.date) === todayIso)
    .reduce((sum, log) => sum + parseFloat(log.hours || 0), 0);

  return (
    <>
      <div className="page-header flex justify-between items-center">
        <div>
          <h2>Dashboard</h2>
          <p>Welcome back, {user.name}. Here's your overview.</p>
        </div>
        <button
          type="button"
          className="btn btn-secondary"
          onClick={() => onNavigate && onNavigate('calendar')}
          title="Open Calendar"
          style={{ display: 'flex', alignItems: 'center', gap: 8 }}
        >
          {icon('calendar')}
          <span>
            Today: {hoursLoggedToday > 0 ? (
              <strong>{hoursLoggedToday.toFixed(2)}h logged</strong>
            ) : (
              <span style={{ color: 'var(--amber)' }}>Not logged yet</span>
            )}
          </span>
        </button>
      </div>
      <div className="stats-grid">
        <div className="stat-card"><div className="label">Active Projects</div><div className="value">{projects.filter((p) => p.status === 'Active').length}</div><div className="sub">{projects.length} total</div></div>
        <div className="stat-card"><div className="label">Open Tasks</div><div className="value">{tasks.filter((t) => t.status !== 'Done').length}</div><div className="sub">{tStatus.InProgress || 0} in progress{tStatus.Blocked ? ` · ${tStatus.Blocked} blocked` : ''}</div></div>
        <div className="stat-card"><div className="label">Active Users</div><div className="value">{users.filter((u) => u.isActive).length}</div><div className="sub">team members</div></div>
        <div className="stat-card"><div className="label">Total Hours</div><div className="value">{totalHrs.toFixed(1)}</div><div className="sub">logged hours</div></div>
        <div className="stat-card"><div className="label">Completed</div><div className="value">{pStatus.Completed || 0}</div><div className="sub">projects done</div></div>
        <div className="stat-card"><div className="label">Tasks Done</div><div className="value">{tStatus.Done || 0}</div><div className="sub">of {tasks.length}</div></div>
        {isManager ? (
          <div
            className="stat-card"
            style={
              pendingTeamTimesheets.length > 0
                ? { cursor: 'pointer', borderColor: 'rgba(245,158,11,.45)', background: 'rgba(245,158,11,.06)' }
                : { cursor: 'pointer' }
            }
            onClick={() => onNavigate && onNavigate('timesheets')}
          >
            <div className="label">Pending Approvals</div>
            <div className="value" style={{ color: pendingTeamTimesheets.length > 0 ? 'var(--amber)' : undefined }}>
              {pendingTeamTimesheets.length}
            </div>
            <div className="sub">timesheets awaiting review</div>
          </div>
        ) : null}
      </div>
      {isManager && pendingTeamTimesheets.length > 0 ? (
        <div className="panel" style={{ marginBottom: 16, borderColor: 'rgba(245,158,11,.35)' }}>
          <div className="panel-header">
            <h3>Needs Your Approval</h3>
            <button className="btn btn-secondary btn-sm" onClick={() => onNavigate && onNavigate('timesheets')}>
              Review All
            </button>
          </div>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Employee</th><th>Week</th><th>Submitted</th><th></th></tr></thead>
              <tbody>
                {pendingTeamTimesheets.slice(0, 5).map((ts) => {
                  const emp = users.find((u) => u.id === ts.userId);
                  return (
                    <tr key={ts.id}>
                      <td>{emp ? emp.name : '—'}</td>
                      <td className="text-muted">{fmtDate(ts.weekStart)}</td>
                      <td className="text-muted">{ts.submittedAt ? fmtDate(ts.submittedAt) : '—'}</td>
                      <td>
                        <button className="btn btn-secondary btn-sm" onClick={() => onNavigate && onNavigate('timesheets')}>
                          Review
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {pendingTeamTimesheets.length > 5 ? (
            <div className="panel-body" style={{ paddingTop: 0 }}>
              <span className="text-sm text-muted">+{pendingTeamTimesheets.length - 5} more awaiting review</span>
            </div>
          ) : null}
        </div>
      ) : null}
      <div className="two-col">
        <div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 16 }}>
            <div className="panel">
              <div className="panel-header"><h3>Recent Projects</h3></div>
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Name</th><th>Status</th><th>End Date</th></tr></thead>
                  <tbody>
                    {recentProjects.length > 0 ? recentProjects.map((project) => (
                      <tr key={project.id}><td>{project.name}</td><td><Badge label={project.status} type={statusMap[project.status] || 'gray'} /></td><td>{fmtDate(project.endDate)}</td></tr>
                    )) : <tr><td colSpan={3}><div className="empty-state"><p>No projects yet</p></div></td></tr>}
                  </tbody>
                </table>
              </div>
            </div>
            <div className="panel">
              <div className="panel-header"><h3>Recent Tasks</h3></div>
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Task</th><th>Priority</th><th>Status</th></tr></thead>
                  <tbody>
                    {recentTasks.length > 0 ? recentTasks.map((task) => (
                      <tr key={task.id}><td>{task.name}</td><td><Badge label={task.priority} type={priorityMap[task.priority] || 'gray'} /></td><td><Badge label={task.status} type={statusMap[task.status] || 'gray'} /></td></tr>
                    )) : <tr><td colSpan={3}><div className="empty-state"><p>No tasks yet</p></div></td></tr>}
                  </tbody>
                </table>
              </div>
            </div>
          </div>
          <PerformancePanel user={user} users={users} tasks={tasks} assignments={assignments} timelogs={timelogs} timesheets={timesheets} />
        </div>
        <div>
          <div className="panel">
            <div className="panel-header"><h3>Project Status</h3></div>
            <div className="panel-body">
              <div className="chart-placeholder">
                {['Active', 'OnHold', 'Completed', 'Cancelled'].map((status) => {
                  const count = pStatus[status] || 0;
                  const pct = projects.length ? Math.round((count / projects.length) * 100) : 0;
                  const color = { Active: '#3b82f6', OnHold: '#f59e0b', Completed: '#22c55e', Cancelled: '#ef4444' }[status];
                  return (
                    <div className="bar-row" key={status}>
                      <div className="bar-label">{status}</div>
                      <div className="bar-track"><div className="bar-fill" style={{ width: `${pct}%`, background: color }} /></div>
                      <div className="bar-val">{count}</div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
          <div className="panel mt-16">
            <div className="panel-header"><h3>Task Status</h3></div>
            <div className="panel-body">
              <div className="chart-placeholder">
                {['Todo', 'InProgress', 'Done', 'Blocked'].map((status) => {
                  const count = tStatus[status] || 0;
                  const pct = tasks.length ? Math.round((count / tasks.length) * 100) : 0;
                  const color = { Todo: '#5a6a8a', InProgress: '#3b82f6', Done: '#22c55e', Blocked: '#ef4444' }[status];
                  return (
                    <div className="bar-row" key={status}>
                      <div className="bar-label">{status}</div>
                      <div className="bar-track"><div className="bar-fill" style={{ width: `${pct}%`, background: color }} /></div>
                      <div className="bar-val">{count}</div>
                    </div>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </div>
    </>
  );
}

function ProjectsPage({ user, projects, users, tasks, timelogs, assignments = [], onOpenModal, refresh, showToast }) {
  const isManager = user.role === 'Admin' || user.role === 'Manager' || user.role === 'ProjectLeader';
  // Project Leaders see everything Managers see, but can't create/edit projects
  const canManageProjects = user.role === 'Admin' || user.role === 'Manager';
  const isUser = user.role === 'User';
  const isAdmin = user.role === 'Admin';
  const [search, setSearch] = useState('');
  const [status, setStatus] = useState('');
  const [clientCode, setClientCode] = useState('');
  const [createdBy, setCreatedBy] = useState('');
  const [startFrom, setStartFrom] = useState('');
  const [startTo, setStartTo] = useState('');

  // Measures the filter bar's real rendered height (it can wrap to multiple
  // rows depending on role/screen width) so the sticky <thead> below it can
  // sit flush underneath instead of being covered by it.
  const filterBarRef = useRef(null);
  const [filterBarHeight, setFilterBarHeight] = useState(0);
  useEffect(() => {
    const el = filterBarRef.current;
    if (!el) return;
    const update = () => setFilterBarHeight(el.offsetHeight);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const clientCodeOptions = useMemo(() => {
    const codes = new Set(projects.map((p) => p.clientCode).filter(Boolean));
    return Array.from(codes).sort((a, b) => a.localeCompare(b));
  }, [projects]);

  const creatorOptions = useMemo(() => {
    const ids = new Set(projects.map((p) => p.createdBy).filter(Boolean));
    return users.filter((u) => ids.has(u.id)).sort((a, b) => a.name.localeCompare(b.name));
  }, [projects, users]);

  const hasFilters = !!(search || status || clientCode || createdBy || startFrom || startTo);
  const clearFilters = () => { setSearch(''); setStatus(''); setClientCode(''); setCreatedBy(''); setStartFrom(''); setStartTo(''); };

  const filtered = useMemo(() => projects.filter((project) => {
    const query = search.toLowerCase();
    const projStart = project.startDate ? new Date(project.startDate) : null;
    return (!query || project.name.toLowerCase().includes(query) || (project.description || '').toLowerCase().includes(query))
      && (!status || project.status === status)
      && (!clientCode || project.clientCode === clientCode)
      && (!createdBy || project.createdBy === createdBy)
      && (!startFrom || (projStart && projStart >= new Date(startFrom)))
      && (!startTo || (projStart && projStart <= new Date(startTo)));
  }), [projects, search, status, clientCode, createdBy, startFrom, startTo]);

  // Delete confirmation — shows the real blast radius (tasks/assignments/
  // logged hours) before letting the click through, instead of a bare
  // browser confirm() that gives no sense of what's about to disappear.
  const [deleteTarget, setDeleteTarget] = useState(null);
  const deleteImpact = useMemo(() => {
    if (!deleteTarget) return null;
    const relatedTasks = tasks.filter((t) => t.projectId === deleteTarget.id);
    const relatedAssignments = assignments.filter((a) => a.projectId === deleteTarget.id);
    const relatedLogs = timelogs.filter((l) => l.projectId === deleteTarget.id);
    const loggedHours = relatedLogs.reduce((sum, l) => sum + parseFloat(l.hours || 0), 0);
    return {
      taskCount: relatedTasks.length,
      assignmentCount: relatedAssignments.length,
      logCount: relatedLogs.length,
      loggedHours,
    };
  }, [deleteTarget, tasks, assignments, timelogs]);

  const confirmDeleteProject = async () => {
    if (!deleteTarget) return;
    try {
      await DB.table('pp_projects').remove(deleteTarget.id);
      showToast('Project deleted');
      refresh();
    } catch (err) {
      showToast(err.message || 'Unable to delete project', 'error');
    } finally {
      setDeleteTarget(null);
    }
  };

  const colCount = isUser ? 4 : (canManageProjects ? 12 : 11);

  const [showFilters, setShowFilters] = useState(false);
  const [detailId, setDetailId] = useState(null);

  const activeFilterCount = [status, clientCode, createdBy, startFrom, startTo].filter(Boolean).length;
  const detail = filtered.find((p) => p.id === detailId);

  return (
    <>
      <div className="page-header tl-header flex justify-between items-center">
        <div><h2>Projects</h2><p>Manage all projects</p></div>
        <div className="flex gap-8">
          {isAdmin ? (
            <ImportExportBar
              filename="projects_export.csv"
              exportHeaders={['Client Code', 'Name', 'Description', 'Status', 'Start Date', 'End Date', 'Alloted Hours', 'Spent Hours (Manual)']}
              exportRows={filtered.map((p) => [
                p.clientCode || '',
                p.name || '',
                p.description || '',
                p.status || '',
                p.startDate ? localDateStr(p.startDate) : '',
                p.endDate ? localDateStr(p.endDate) : '',
                p.allotedHours ?? '',
                p.manualSpentHours ?? '',
              ])}
              onImportRow={async (record) => {
                const name = record['name'];
                const clientCode = record['client code'] || record['clientcode'];
                if (!name) throw new Error('Name is required');
                if (!clientCode) throw new Error('Client Code is required');
                const startDate = parseDateInput(record['start date'] || record['startdate']);
                const endDate = parseDateInput(record['end date'] || record['enddate']);
                if (!startDate) throw new Error('Start Date is required');
                if (!endDate) throw new Error('End Date is required');
                const allotedRaw = record['alloted hours'] || record['allotedhours'];
                const spentRaw = record['spent hours (manual)'] || record['spenthours (manual)'] || record['manual spent hours'];
                await DB.table('pp_projects').create({
                  name,
                  clientCode,
                  description: record['description'] || '',
                  status: record['status'] || 'Active',
                  startDate,
                  endDate,
                  allotedHours: allotedRaw ? parseFloat(allotedRaw) : null,
                  manualSpentHours: spentRaw ? parseFloat(spentRaw) : null,
                  createdBy: user.id,
                });
              }}
              refresh={refresh}
              showToast={showToast}
            />
          ) : null}
          {canManageProjects ? <button className="btn btn-primary" onClick={() => onOpenModal({ type: 'project', data: null })}>+ New Project</button> : null}
        </div>
      </div>
      <div className="panel tl-panel">
        <div
          className="table-wrap-sticky"
          style={{ '--filter-bar-h': `${filterBarHeight}px` }}
        >
          <div
            ref={filterBarRef}
            className={`filter-bar filter-bar-sticky tl-filters m-page-filters ${showFilters ? 'open' : ''}`}
            style={{ padding: '14px 18px', flexWrap: 'wrap', gap: 10 }}
          >
            <input className="form-control tl-search" placeholder="Search projects..." value={search} onChange={(e) => setSearch(e.target.value)} style={{ maxWidth: 240 }} />
            <select className="form-control" value={status} onChange={(e) => setStatus(e.target.value)} style={{ maxWidth: 160 }}>
              <option value="">All Status</option>
              <option value="Active">Active</option><option value="OnHold">OnHold</option><option value="Completed">Completed</option><option value="Cancelled">Cancelled</option>
            </select>
            {!isUser ? (
              <>
                <select className="form-control" value={clientCode} onChange={(e) => setClientCode(e.target.value)} style={{ maxWidth: 160 }}>
                  <option value="">All Client Codes</option>
                  {clientCodeOptions.map((code) => <option key={code} value={code}>{code}</option>)}
                </select>
                <select className="form-control" value={createdBy} onChange={(e) => setCreatedBy(e.target.value)} style={{ maxWidth: 180 }}>
                  <option value="">All Created By</option>
                  {creatorOptions.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
                </select>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <label className="text-muted" style={{ fontSize: 12 }}>Start</label>
                  <input type="date" className="form-control" value={startFrom} onClick={(e) => e.target.showPicker?.()} onChange={(e) => setStartFrom(e.target.value)} style={{ width: 150 }} />
                  <label className="text-muted" style={{ fontSize: 12 }}>to</label>
                  <input type="date" className="form-control" value={startTo} onClick={(e) => e.target.showPicker?.()} onChange={(e) => setStartTo(e.target.value)} style={{ width: 150 }} />
                </div>
              </>
            ) : null}
            {hasFilters ? <button className="btn btn-secondary btn-sm" onClick={clearFilters}>Clear Filters</button> : null}
            <button type="button" className="btn btn-secondary tl-filter-toggle" aria-expanded={showFilters} onClick={() => setShowFilters((v) => !v)}>
              Filters{activeFilterCount ? ` (${activeFilterCount})` : ''}
            </button>
          </div>
          <table className="tl-table">
            <thead>
              <tr>
                <th>Client Code</th><th>Name</th><th>Description</th>
                {isUser ? null : (
                  <>
                    <th>Status</th><th>Start Date</th><th>End Date</th><th>Ordered Hrs</th><th>Alloted Hrs</th><th>Spent Hrs</th><th>Delay</th>
                  </>
                )}
                <th>Created By</th>
                {canManageProjects ? <th>Actions</th> : null}
              </tr>
            </thead>
            <tbody>
              {filtered.length ? filtered.map((project) => {
                const creator = users.find((u) => u.id === project.createdBy);
                const progress = projectProgress(project, tasks, timelogs);
                const rowStyle = isUser ? undefined : (progress.health === 'over'
                  ? { background: 'rgba(239,68,68,.08)' }
                  : progress.health === 'risk'
                  ? { background: 'rgba(245,158,11,.08)' }
                  : progress.health === 'ok'
                  ? { background: 'rgba(34,197,94,.05)' }
                  : undefined);
                return (
                  <tr key={project.id} style={rowStyle}>
                    <td style={{ fontFamily: 'var(--font-mono)', fontSize: 12, color: 'var(--accent2)' }}>{project.clientCode || '—'}</td>
                    <td><strong>{project.name}</strong></td>
                    <td className="text-muted">{(project.description || '').slice(0, 50)}{(project.description || '').length > 50 ? '...' : ''}</td>
                    {isUser ? null : (
                      <>
                        <td><Badge label={project.status} type={statusMap[project.status] || 'gray'} /></td>
                        <td>{fmtDate(project.startDate)}</td>
                        <td>{fmtDate(project.endDate)}</td>
                        <td style={{ fontFamily: 'var(--font-mono)' }}>{progress.ordered > 0 ? `${progress.ordered}h` : '—'}</td>
                        <td style={{ fontFamily: 'var(--font-mono)' }}>{progress.alloted > 0 ? `${progress.alloted}h` : '—'}</td>
                        <td style={{ fontFamily: 'var(--font-mono)', color: progress.isOver ? 'var(--red)' : progress.isAtRisk ? 'var(--amber)' : 'inherit', fontWeight: progress.isOver ? 700 : 400 }}>{progress.spent}h</td>
                        <td style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, color: progress.isOver ? 'var(--red)' : 'var(--text-muted, #888)' }}>{progress.isOver ? `+${progress.delayHours}h` : '—'}</td>
                      </>
                    )}
                    <td>{creator ? creator.name : '—'}</td>
                    {canManageProjects ? <td><div className="flex gap-8"><button className="btn btn-secondary btn-sm" onClick={() => onOpenModal({ type: 'project', data: project })}>Edit</button>{user.role === 'Admin' ? <button className="btn btn-danger btn-sm" onClick={() => setDeleteTarget(project)}>Delete</button> : null}</div></td> : null}
                  </tr>
                );
              }) : <tr><td colSpan={colCount}><div className="empty-state"><p>No projects found</p></div></td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      <div className="tl-cards">
        {filtered.length ? filtered.map((project) => {
          const creator = users.find((u) => u.id === project.createdBy);
          if (isUser) {
            return (
              <MobileCard key={project.id} title={project.name} onOpen={() => setDetailId(project.id)}
                meta={[project.clientCode, creator?.name].filter(Boolean).join(' · ')} />
            );
          }
          const progress = projectProgress(project, tasks, timelogs);
          const budget = progress.alloted || progress.ordered;
          return (
            <MobileCard key={project.id} title={project.name} onOpen={() => setDetailId(project.id)}
              value={budget ? `${progress.spent} / ${roundHours(budget)}h` : `${progress.spent}h`}
              meta={[project.clientCode, project.endDate ? `Ends ${shortDate(project.endDate)}` : ''].filter(Boolean).join(' · ')}
              percent={progress.alloted > 0 ? progress.pct : null}
              tone={progress.health === 'none' ? 'ok' : progress.health}
              warning={progress.isOver ? `Over by ${progress.delayHours}h` : ''}
              footer={<Badge label={project.status} type={statusMap[project.status] || 'gray'} />} />
          );
        }) : <div className="empty-state"><p>No projects found</p></div>}
      </div>
      {detail ? (() => {
        const creator = users.find((u) => u.id === detail.createdBy);
        const progress = projectProgress(detail, tasks, timelogs);
        const close = () => setDetailId(null);
        return (
          <MobileSheet title={detail.name} onClose={close} rows={[
            ['Client code', detail.clientCode || '—'],
            !isUser && ['Status', <Badge label={detail.status} type={statusMap[detail.status] || 'gray'} />],
            !isUser && ['Start date', fmtDate(detail.startDate)],
            !isUser && ['End date', fmtDate(detail.endDate)],
            !isUser && ['Ordered hrs', progress.ordered > 0 ? `${progress.ordered}h` : '—'],
            !isUser && ['Alloted hrs', progress.alloted > 0 ? `${roundHours(progress.alloted)}h` : '—'],
            !isUser && ['Spent hrs', `${progress.spent}h`],
            !isUser && progress.isOver && ['Delay', <span className="m-over">+{progress.delayHours}h</span>],
            ['Created by', creator ? creator.name : '—'],
            detail.description && ['Description', detail.description],
          ]}>
            {canManageProjects ? <button type="button" className="btn btn-secondary btn-full" onClick={() => { close(); onOpenModal({ type: 'project', data: detail }); }}>Edit</button> : null}
            {canManageProjects && isAdmin ? <button type="button" className="btn btn-danger btn-full" onClick={() => { close(); setDeleteTarget(detail); }}>Delete</button> : null}
          </MobileSheet>
        );
      })() : null}
      {deleteTarget ? (
        <ConfirmModal
          title="Delete Project"
          message={`Delete "${deleteTarget.name}"? This cannot be undone.`}
          extra={
            <div className="alert alert-error" style={{ marginTop: 4 }}>
              {deleteImpact.taskCount === 0 && deleteImpact.assignmentCount === 0 && deleteImpact.logCount === 0 ? (
                'No tasks, assignments, or time entries are linked to this project.'
              ) : (
                <>
                  This project has <strong>{deleteImpact.taskCount}</strong> task{deleteImpact.taskCount === 1 ? '' : 's'},{' '}
                  <strong>{deleteImpact.assignmentCount}</strong> assignment{deleteImpact.assignmentCount === 1 ? '' : 's'}, and{' '}
                  <strong>{deleteImpact.logCount}</strong> time entr{deleteImpact.logCount === 1 ? 'y' : 'ies'} ({deleteImpact.loggedHours}h logged).
                  Deleting the project may leave these orphaned or remove them too, depending on the server.
                </>
              )}
            </div>
          }
          confirmLabel="Delete Project"
          danger
          onConfirm={confirmDeleteProject}
          onCancel={() => setDeleteTarget(null)}
        />
      ) : null}
    </>
  );
}

function TasksPage({ user, projects, tasks, timelogs, assignments = [], users = [], onOpenModal, refresh, showToast, onOpenComments }) {
  const isManager = user.role === 'Admin' || user.role === 'Manager' || user.role === 'ProjectLeader';
  const isAdmin = user.role === 'Admin';
  const isPlainUser = user.role === 'User';
  const isProjectLeader = user.role === 'ProjectLeader';
  const isAdminOrManager = user.role === 'Admin' || user.role === 'Manager';
  const [search, setSearch] = useState('');
  const [projectId, setProjectId] = useState('');
  const [status, setStatus] = useState('');
  const [priority, setPriority] = useState('');
  const [assignedUserId, setAssignedUserId] = useState('');
  const [unassignedOnly, setUnassignedOnly] = useState(false);
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [teamLeadFilter, setTeamLeadFilter] = useState('');

  // taskId -> Set of userIds assigned to that task, derived from assignments.
  const taskAssigneeMap = useMemo(() => {
    const map = new Map();
    assignments.forEach((a) => {
      if (!map.has(a.taskId)) map.set(a.taskId, new Set());
      map.get(a.taskId).add(a.userId);
    });
    return map;
  }, [assignments]);

  // A Project Leader only sees tasks touching their own team (their direct
  // reports, plus themselves) — unassigned tasks stay visible so they can
  // still staff them. Admins/Managers keep the full view unless they opt
  // into a specific team via the "Team" picker below.
  const teamUserIds = useMemo(() => {
    if (!isProjectLeader) return null;
    const ids = new Set(users.filter((u) => u.managerId === user.id).map((u) => u.id));
    ids.add(user.id);
    return ids;
  }, [users, isProjectLeader, user.id]);

  const teamLeadOptions = useMemo(
    () => users.filter((u) => u.role === 'Manager' || u.role === 'ProjectLeader'),
    [users]
  );
  const teamLeadUserIds = useMemo(() => {
    if (!teamLeadFilter) return null;
    const ids = new Set(users.filter((u) => u.managerId === teamLeadFilter).map((u) => u.id));
    ids.add(teamLeadFilter);
    return ids;
  }, [users, teamLeadFilter]);

  // "Assigned to" dropdown options narrow to whichever team is in scope.
  const assignedUserOptions = useMemo(() => {
    if (isProjectLeader) return users.filter((u) => teamUserIds.has(u.id));
    if (teamLeadUserIds) return users.filter((u) => teamLeadUserIds.has(u.id));
    return users;
  }, [users, isProjectLeader, teamUserIds, teamLeadUserIds]);

  const hasActiveFilters = !!(search || projectId || status || priority || assignedUserId || unassignedOnly || dateFrom || dateTo || teamLeadFilter);
  const clearFilters = () => {
    setSearch(''); setProjectId(''); setStatus(''); setPriority('');
    setAssignedUserId(''); setUnassignedOnly(false); setDateFrom(''); setDateTo('');
    setTeamLeadFilter('');
  };

  // Measures the filter bar's real rendered height so the sticky <thead>
  // below it sits flush underneath instead of being covered by it.
  const filterBarRef = useRef(null);
  const [filterBarHeight, setFilterBarHeight] = useState(0);
  useEffect(() => {
    const el = filterBarRef.current;
    if (!el) return;
    const update = () => setFilterBarHeight(el.offsetHeight);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const filtered = useMemo(() => tasks.filter((task) => {
    const query = search.toLowerCase();
    const assignees = taskAssigneeMap.get(task.id);
    // Overlap check: the task's own [startDate, endDate] window overlaps the
    // selected filter range. Open filter bounds (only from, or only to) work
    // as expected, and tasks missing a date are treated as not excluding a match.
    const taskStart = task.startDate ? localDateStr(task.startDate) : null;
    const taskEnd = task.endDate ? localDateStr(task.endDate) : null;
    const matchesDateFrom = !dateFrom || !taskEnd || taskEnd >= dateFrom;
    const matchesDateTo = !dateTo || !taskStart || taskStart <= dateTo;
    // Team scope: unassigned tasks always pass through (so leads/managers can
    // still staff them); assigned tasks must touch the relevant team.
    const inProjectLeaderTeam = !isProjectLeader || !assignees || assignees.size === 0
      || [...assignees].some((id) => teamUserIds.has(id));
    const inSelectedTeam = !teamLeadUserIds || !assignees || assignees.size === 0
      || [...assignees].some((id) => teamLeadUserIds.has(id));
    return (!query || task.name.toLowerCase().includes(query))
      && (!projectId || task.projectId === projectId)
      && (!status || task.status === status)
      && (!priority || task.priority === priority)
      && (!assignedUserId || isPlainUser || (assignees && assignees.has(assignedUserId)))
      && (!unassignedOnly || isPlainUser || !assignees || assignees.size === 0)
      && matchesDateFrom
      && matchesDateTo
      && inProjectLeaderTeam
      && inSelectedTeam;
  }), [tasks, search, projectId, status, priority, assignedUserId, unassignedOnly, dateFrom, dateTo, taskAssigneeMap, isProjectLeader, teamUserIds, teamLeadUserIds]);

  // Auto-advance task status from logged hours (Todo -> InProgress -> Done).
  // Manual overrides (e.g. setting a task back, or to Blocked) are never
  // undone by this — it only ever moves a status forward to match reality.
  const autoAdvanced = useRef(new Set());
  useEffect(() => {
    tasks.forEach((task) => {
      const { computedStatus } = taskProgress(task, timelogs);
      const key = `${task.id}:${task.status}:${computedStatus}`;
      if (shouldAutoAdvanceStatus(task.status, computedStatus) && !autoAdvanced.current.has(key)) {
        autoAdvanced.current.add(key);
        DB.table('pp_tasks').update(task.id, { status: computedStatus }).then(() => refresh()).catch(() => {});
      }
    });
  }, [tasks, timelogs]);

  // Delete confirmation — same real-consequences dialog as Projects, sized
  // to what a task can actually cascade into (assignments + logged hours).
  const [deleteTarget, setDeleteTarget] = useState(null);
  const deleteImpact = useMemo(() => {
    if (!deleteTarget) return null;
    const relatedAssignments = assignments.filter((a) => a.taskId === deleteTarget.id);
    const relatedLogs = timelogs.filter((l) => l.taskId === deleteTarget.id);
    const loggedHours = relatedLogs.reduce((sum, l) => sum + parseFloat(l.hours || 0), 0);
    return { assignmentCount: relatedAssignments.length, logCount: relatedLogs.length, loggedHours };
  }, [deleteTarget, assignments, timelogs]);

  const confirmDeleteTask = async () => {
    if (!deleteTarget) return;
    try {
      await DB.table('pp_tasks').remove(deleteTarget.id);
      showToast('Task deleted');
      refresh();
    } catch (err) {
      showToast(err.message || 'Unable to delete task', 'error');
    } finally {
      setDeleteTarget(null);
    }
  };

  const [showFilters, setShowFilters] = useState(false);
  const [detailId, setDetailId] = useState(null);

  const activeFilterCount = [projectId, status, priority, assignedUserId, unassignedOnly, dateFrom, dateTo, teamLeadFilter].filter(Boolean).length;
  const detail = filtered.find((t) => t.id === detailId);

  return (
    <>
      <div className="page-header tl-header flex justify-between items-center">
        <div><h2>Tasks</h2><p>Manage tasks across all projects</p></div>
        <div className="flex gap-8">
          {isAdmin ? (
            <ImportExportBar
              filename="tasks_export.csv"
              exportHeaders={['Task Name', 'Project', 'Description', 'Status', 'Priority', 'Estimated Hours', 'Start Date', 'End Date']}
              exportRows={filtered.map((t) => {
                const project = projects.find((p) => p.id === t.projectId);
                return [
                  t.name || '',
                  project ? project.name : '',
                  t.description || '',
                  t.status || '',
                  t.priority || '',
                  t.estimatedHours ?? '',
                  t.startDate ? localDateStr(t.startDate) : '',
                  t.endDate ? localDateStr(t.endDate) : '',
                ];
              })}
              onImportRow={async (record) => {
                const name = record['task name'] || record['name'];
                if (!name) throw new Error('Task Name is required');
                const projectName = record['project'] || '';
                if (!projectName) throw new Error('Project is required');
                const project = projects.find((p) =>
                  p.name.toLowerCase() === projectName.toLowerCase() ||
                  (p.clientCode || '').toLowerCase() === projectName.toLowerCase()
                );
                if (!project) throw new Error(`Project "${projectName}" not found`);
                const startDate = parseDateInput(record['start date'] || record['startdate']);
                const endDate = parseDateInput(record['end date'] || record['enddate']);
                if (!startDate) throw new Error('Start Date is required');
                if (!endDate) throw new Error('End Date is required');
                await DB.table('pp_tasks').create({
                  name,
                  projectId: project.id,
                  description: record['description'] || '',
                  status: record['status'] || 'Todo',
                  priority: record['priority'] || 'Medium',
                  estimatedHours: record['estimated hours'] || record['est. hours'] || 0,
                  startDate,
                  endDate,
                });
              }}
              refresh={refresh}
              showToast={showToast}
            />
          ) : null}
          {isManager ? <button className="btn btn-primary" onClick={() => onOpenModal({ type: 'task', data: null })}>+ New Task</button> : null}
        </div>
      </div>
      <div className="panel tl-panel">
        <div
          className="table-wrap-sticky"
          style={{ '--filter-bar-h': `${filterBarHeight}px` }}
        >
          <div ref={filterBarRef} className={`filter-bar filter-bar-sticky tl-filters m-page-filters ${showFilters ? 'open' : ''}`} style={{ padding: '14px 18px' }}>
            <input className="form-control tl-search" placeholder="Search tasks..." value={search} onChange={(e) => setSearch(e.target.value)} style={{ maxWidth: 200 }} />
            <select className="form-control" value={projectId} onChange={(e) => setProjectId(e.target.value)} style={{ maxWidth: 200 }}>
              <option value="">All Projects</option>
              {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
            </select>
            <select className="form-control" value={status} onChange={(e) => setStatus(e.target.value)} style={{ maxWidth: 140 }}>
              <option value="">All Status</option>
              <option value="Todo">Todo</option><option value="InProgress">InProgress</option><option value="Done">Done</option><option value="Blocked">Blocked</option>
            </select>
            <select className="form-control" value={priority} onChange={(e) => setPriority(e.target.value)} style={{ maxWidth: 140 }}>
              <option value="">All Priority</option>
              <option value="Low">Low</option><option value="Medium">Medium</option><option value="High">High</option><option value="Critical">Critical</option>
            </select>
            {isAdminOrManager ? (
              <div style={{ maxWidth: 220 }}>
                <UserSearchSelect
                  users={teamLeadOptions}
                  value={teamLeadFilter}
                  onChange={(id) => { setTeamLeadFilter(id); setAssignedUserId(''); }}
                  placeholder="Team (search Manager/Project Lead)"
                  emptyLabel="All Teams"
                />
              </div>
            ) : null}
            {isPlainUser ? null : (
              <div style={{ maxWidth: 220 }}>
                <UserSearchSelect
                  users={assignedUserOptions}
                  value={assignedUserId}
                  onChange={(id) => { setAssignedUserId(id); if (id) setUnassignedOnly(false); }}
                  placeholder="Assigned to (search by name or emp ID)"
                  emptyLabel="All Assignees"
                />
              </div>
            )}
            {isPlainUser ? null : (
              <label className="flex items-center gap-8" style={{ fontSize: 13, whiteSpace: 'nowrap', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={unassignedOnly}
                  onChange={(e) => { setUnassignedOnly(e.target.checked); if (e.target.checked) setAssignedUserId(''); }}
                />
                Unassigned only
              </label>
            )}
            <span className="m-date-label">From date</span>
            <input
              className="form-control"
              type="date"
              aria-label="From date"
              title="Start date from"
              value={dateFrom}
              onClick={(e) => e.target.showPicker?.()}
              onChange={(e) => setDateFrom(e.target.value)}
              style={{ maxWidth: 150 }}
            />
            <span className="text-muted" style={{ fontSize: 12 }}>to</span>
            <span className="m-date-label">To date</span>
            <input
              className="form-control"
              type="date"
              aria-label="To date"
              title="End date to"
              value={dateTo}
              onClick={(e) => e.target.showPicker?.()}
              onChange={(e) => setDateTo(e.target.value)}
              style={{ maxWidth: 150 }}
            />
            {hasActiveFilters ? (
              <button className="btn btn-secondary btn-sm" onClick={clearFilters}>Clear Filters</button>
            ) : null}
            <button type="button" className="btn btn-secondary tl-filter-toggle" aria-expanded={showFilters} onClick={() => setShowFilters((v) => !v)}>
              Filters{activeFilterCount ? ` (${activeFilterCount})` : ''}
            </button>
          </div>
          <table className="tl-table">
            <thead><tr><th>Task</th><th>Project</th><th>Status</th><th>Priority</th><th>Est. Hrs</th><th>Done Hrs</th><th>Start Date</th><th>End Date</th><th>Comments</th>{isManager ? <th>Actions</th> : null}</tr></thead>
            <tbody>
              {filtered.length ? filtered.map((task) => {
                const project = projects.find((p) => p.id === task.projectId);
                const progress = taskProgress(task, timelogs);
                return (
                  <tr key={task.id}>
                    <td>
                      <strong>{task.name}</strong>
                      {task.description ? (
                        <div
                          className="text-muted"
                          style={{ fontSize: 12, marginTop: 2, maxWidth: 220, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}
                          title={task.description}
                        >
                          {task.description}
                        </div>
                      ) : null}
                    </td>
                    <td><span className="badge badge-blue">{project ? project.name : '—'}</span></td>
                    <td><Badge label={task.status} type={statusMap[task.status] || 'gray'} /></td>
                    <td><Badge label={task.priority} type={priorityMap[task.priority] || 'gray'} /></td>
                    <td style={{ fontFamily: 'var(--font-mono)' }}>{progress.estimated || 0}h</td>
                    <td style={{ fontFamily: 'var(--font-mono)' }}>
                      <span style={{ color: progress.isOver ? 'var(--red)' : undefined, fontWeight: progress.isOver ? 700 : undefined }}>
                        {progress.doneHours}h
                      </span>
                      {progress.isOver ? (
                        <span className="badge badge-red" style={{ marginLeft: 8 }}>Delay {progress.delayHours}h</span>
                      ) : null}
                    </td>
                    <td>{fmtDate(task.startDate)}</td>
                    <td>{fmtDate(task.endDate)}</td>
                    <td>
                      <button className="btn btn-secondary btn-sm" onClick={() => onOpenComments && onOpenComments(task)} style={{ fontSize: 12 }}>
                        💬
                      </button>
                    </td>
                    {isManager ? <td><div className="flex gap-8"><button className="btn btn-secondary btn-sm" onClick={() => onOpenModal({ type: 'task', data: task })}>Edit</button><button className="btn btn-danger btn-sm" onClick={() => setDeleteTarget(task)}>Delete</button></div></td> : null}
                  </tr>
                );
              }) : <tr><td colSpan={isManager ? 10 : 9}><div className="empty-state"><p>No tasks found</p></div></td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      <div className="tl-cards">
        {filtered.length ? filtered.map((task) => {
          const project = projects.find((p) => p.id === task.projectId);
          const progress = taskProgress(task, timelogs);
          return (
            <MobileCard key={task.id} title={task.name} onOpen={() => setDetailId(task.id)}
              value={progress.estimated ? `${progress.doneHours} / ${progress.estimated}h` : `${progress.doneHours}h`}
              meta={[project?.name, task.endDate ? `Due ${shortDate(task.endDate)}` : ''].filter(Boolean).join(' · ')}
              percent={progress.estimated > 0 ? (progress.doneHours / progress.estimated) * 100 : null}
              tone={progress.isOver ? 'over' : 'ok'}
              warning={progress.isOver ? `Delay ${progress.delayHours}h` : ''}
              footer={<>
                <Badge label={task.status} type={statusMap[task.status] || 'gray'} />
                <Badge label={task.priority} type={priorityMap[task.priority] || 'gray'} />
              </>}
              action={<button type="button" className="btn btn-secondary btn-sm" aria-label={`Comments on ${task.name}`} onClick={() => onOpenComments && onOpenComments(task)}>💬</button>} />
          );
        }) : <div className="empty-state"><p>No tasks found</p></div>}
      </div>
      {detail ? (() => {
        const project = projects.find((p) => p.id === detail.projectId);
        const progress = taskProgress(detail, timelogs);
        const close = () => setDetailId(null);
        return (
          <MobileSheet title={detail.name} onClose={close} rows={[
            ['Project', project ? project.name : '—'],
            ['Status', <Badge label={detail.status} type={statusMap[detail.status] || 'gray'} />],
            ['Priority', <Badge label={detail.priority} type={priorityMap[detail.priority] || 'gray'} />],
            ['Est. hrs', `${progress.estimated || 0}h`],
            ['Done hrs', `${progress.doneHours}h`],
            progress.isOver && ['Delay', <span className="m-over">{progress.delayHours}h</span>],
            ['Start date', fmtDate(detail.startDate)],
            ['End date', fmtDate(detail.endDate)],
            detail.description && ['Description', detail.description],
          ]}>
            <button type="button" className="btn btn-secondary btn-full" onClick={() => { close(); onOpenComments && onOpenComments(detail); }}>💬 Comments</button>
            {isManager ? <button type="button" className="btn btn-secondary btn-full" onClick={() => { close(); onOpenModal({ type: 'task', data: detail }); }}>Edit</button> : null}
            {isManager ? <button type="button" className="btn btn-danger btn-full" onClick={() => { close(); setDeleteTarget(detail); }}>Delete</button> : null}
          </MobileSheet>
        );
      })() : null}
      {deleteTarget ? (
        <ConfirmModal
          title="Delete Task"
          message={`Delete "${deleteTarget.name}"? This cannot be undone.`}
          extra={
            <div className="alert alert-error" style={{ marginTop: 4 }}>
              {deleteImpact.assignmentCount === 0 && deleteImpact.logCount === 0 ? (
                'No assignments or time entries are linked to this task.'
              ) : (
                <>
                  This task has <strong>{deleteImpact.assignmentCount}</strong> assignment{deleteImpact.assignmentCount === 1 ? '' : 's'} and{' '}
                  <strong>{deleteImpact.logCount}</strong> time entr{deleteImpact.logCount === 1 ? 'y' : 'ies'} ({deleteImpact.loggedHours}h logged) that will be affected.
                </>
              )}
            </div>
          }
          confirmLabel="Delete Task"
          danger
          onConfirm={confirmDeleteTask}
          onCancel={() => setDeleteTarget(null)}
        />
      ) : null}
    </>
  );
}

function UsersPage({ users, departments, onOpenModal, refresh, showToast }) {
  const [search, setSearch] = useState('');

  const filteredUsers = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return users;
    return users.filter((u) =>
      (u.name || '').toLowerCase().includes(q) ||
      (u.empId || '').toLowerCase().includes(q)
    );
  }, [users, search]);

  const deleteOrDeactivate = async (user) => {
    if (!window.confirm(`${user.isActive ? 'Deactivate' : 'Activate'} user ${user.name}?`)) return;
    await DB.table('pp_users').update(user.id, { isActive: !user.isActive });
    showToast(`User ${user.isActive ? 'deactivated' : 'activated'}`);
    refresh();
  };

  const resetPassword = (user) => {
    onOpenModal({ type: 'resetPassword', userId: user.id, userName: user.name });
  };

  return (
    <>
      <div className="page-header flex justify-between items-center">
        <div><h2>Users</h2><p>Manage team members and roles</p></div>
        <button className="btn btn-primary" onClick={() => onOpenModal({ type: 'user', data: null })}>+ New User</button>
      </div>
      <div className="panel">
        <div className="panel-body" style={{ paddingBottom: 0 }}>
          <input
            className="form-control"
            placeholder="Search by ID or name..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            style={{ maxWidth: 260 }}
          />
        </div>
        <div className="table-wrap table-wrap-sticky">
          <table>
            <thead><tr><th>Emp ID</th><th>User</th><th>Email</th><th>Role</th><th>Department</th><th>Reporting Manager</th><th>Status</th><th>Actions</th></tr></thead>
            <tbody>
              {filteredUsers.length ? filteredUsers.map((user) => {
                const manager = users.find((u) => u.id === user.managerId);
                return (
                  <tr key={user.id}>
                    <td style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>{user.empId || '—'}</td>
                    <td><div className="flex items-center gap-8"><Avatar name={user.name} role={user.role} /><strong>{user.name}</strong></div></td>
                    <td className="text-muted">{user.email}</td>
                    <td><Badge label={user.role} type={statusMap[user.role] || 'gray'} /></td>
                    <td>{user.department || '—'}</td>
                    <td>{manager ? manager.name : '—'}</td>
                    <td>{user.isActive ? <Badge label="Active" type="green" /> : <Badge label="Inactive" type="red" />}</td>
                    <td><div className="flex gap-8"><button className="btn btn-secondary btn-sm" onClick={() => onOpenModal({ type: 'user', data: user })}>Edit</button><button className="btn btn-secondary btn-sm" onClick={() => resetPassword(user)}>Reset PW</button><button className={`btn btn-${user.isActive ? 'danger' : 'secondary'} btn-sm`} onClick={() => deleteOrDeactivate(user)}>{user.isActive ? 'Deactivate' : 'Activate'}</button></div></td>
                  </tr>
                );
              }) : <tr><td colSpan={8}><div className="empty-state"><p>No users found</p></div></td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}

function AssignmentsPage({ user, projects, tasks, users, assignments, timelogs, onOpenModal, refresh, showToast }) {
  const [projectFilter, setProjectFilter] = useState('');
  const [userFilter, setUserFilter] = useState('');
  const [assignedByFilter, setAssignedByFilter] = useState('');
  const [logAssignment, setLogAssignment] = useState(null);
  const isPlainUser = user.role === 'User';
  const isAdmin = user.role === 'Admin';
  const isProjectLeader = user.role === 'ProjectLeader';

  // Measures the filter bar's real rendered height so the sticky <thead>
  // below it sits flush underneath instead of being covered by it.
  const filterBarRef = useRef(null);
  const [filterBarHeight, setFilterBarHeight] = useState(0);
  useEffect(() => {
    const el = filterBarRef.current;
    if (!el) return;
    const update = () => setFilterBarHeight(el.offsetHeight);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Plain Users only see their own assignments; Project Leaders only see
  // (and manage) the assignments they personally created — Admins and
  // Managers keep the full, unscoped view.
  const scopedAssignments = useMemo(() => {
    if (isPlainUser) return assignments.filter((a) => a.userId === user.id);
    if (isProjectLeader) {
      // own assignments, ones they created, and their team's
      const teamIds = new Set(users.filter((u) => u.managerId === user.id).map((u) => u.id));
      return assignments.filter((a) => a.userId === user.id || a.assignedBy === user.id || teamIds.has(a.userId));
    }
    return assignments;
  }, [assignments, users, isPlainUser, isProjectLeader, user.id]);
  // Only Admin/Manager/ProjectLeader can create assignments, so that's the
  // only pool worth offering in the "Assigned By" filter.
  const assignerUsers = useMemo(
    () => users.filter((u) => u.role === 'Admin' || u.role === 'Manager' || u.role === 'ProjectLeader'),
    [users]
  );
  const filtered = useMemo(() => scopedAssignments.filter((assignment) =>
    (!projectFilter || assignment.projectId === projectFilter)
    && (!userFilter || assignment.userId === userFilter)
    && (!assignedByFilter || isPlainUser || isProjectLeader || assignment.assignedBy === assignedByFilter)
  ), [scopedAssignments, projectFilter, userFilter, assignedByFilter, isPlainUser, isProjectLeader]);
  // Delete confirmation — for an assignment, the meaningful consequence is
  // hours the user already logged against it, which would become orphaned.
  const [deleteTarget, setDeleteTarget] = useState(null);
  const deleteImpact = useMemo(() => {
    if (!deleteTarget) return null;
    const loggedHours = userTaskLoggedHours(deleteTarget.taskId, deleteTarget.userId, timelogs);
    return { loggedHours };
  }, [deleteTarget, timelogs]);

  const confirmDeleteAssignment = async () => {
    if (!deleteTarget) return;
    try {
      await DB.table('pp_assignments').remove(deleteTarget.id);
      showToast('Assignment removed');
      refresh();
    } catch (err) {
      showToast(err.message || 'Unable to remove assignment', 'error');
    } finally {
      setDeleteTarget(null);
    }
  };

  // Manual completion override: lets the status be forced to "Done" even
  // when logged hours fall short of the assigned hours (e.g. the work
  // genuinely finished in less time than estimated), and lets that be
  // undone ("Reopen") to fall back to the normal hours-derived status.
  const [statusUpdating, setStatusUpdating] = useState(null);
  const setManualStatus = async (assignment, value) => {
    setStatusUpdating(assignment.id);
    try {
      await DB.table('pp_assignments').update(assignment.id, { manualStatus: value });
      showToast(value === 'Done' ? 'Marked as Done' : 'Assignment reopened');
      refresh();
    } catch (err) {
      showToast(err.message || 'Unable to update status', 'error');
    } finally {
      setStatusUpdating(null);
    }
  };
  // Who can toggle manual completion: Admin/Manager/ProjectLeader always
  // (status changes aren't subject to the 12h assignment-edit window).
  // Plain Users can log time against their assignment but cannot change
  // its status themselves.
  const canMarkDone = (assignment) => user.role === 'Admin' || user.role === 'Manager' || user.role === 'ProjectLeader';


  const [showFilters, setShowFilters] = useState(false);
  const [detailId, setDetailId] = useState(null);

  // Project Leaders can only filter by themselves and their own team
  const filterUsers = useMemo(
    () => (isProjectLeader ? users.filter((u) => u.id === user.id || u.managerId === user.id) : users),
    [users, isProjectLeader, user.id]
  );
  const canManage = user.role === 'Admin' || user.role === 'Manager' || user.role === 'ProjectLeader';
  const activeFilterCount = [userFilter, assignedByFilter].filter(Boolean).length;
  const detail = filtered.find((a) => a.id === detailId);
  const statusCell = (assignment, progress) => (
    <AssignmentStatusCell
      progress={progress}
      canToggle={canMarkDone(assignment) && (progress.isManuallyDone || progress.computedStatus !== 'Done')}
      isUpdating={statusUpdating === assignment.id}
      onMarkDone={() => setManualStatus(assignment, 'Done')}
      onReset={() => setManualStatus(assignment, null)}
    />
  );

  return (
    <>
      <div className="page-header tl-header flex justify-between items-center">
        <div><h2>Assignments</h2><p>Assign team members to tasks</p></div>
        <div className="flex gap-8">
          {isAdmin ? (
            <ImportExportBar
              filename="assignments_export.csv"
              exportHeaders={['Emp ID', 'User Name', 'Project', 'Task', 'Assigned Hours']}
              exportRows={filtered.map((a) => {
                const userObj = users.find((u) => u.id === a.userId);
                const project = projects.find((p) => p.id === a.projectId);
                const task = tasks.find((t) => t.id === a.taskId);
                return [
                  userObj?.empId || '',
                  userObj?.name || '',
                  project?.name || '',
                  task?.name || '',
                  a.assignedHours ?? '',
                ];
              })}
              onImportRow={async (record) => {
                const empId = record['emp id'] || record['empid'] || '';
                const userName = record['user name'] || record['user'] || '';
                const projectName = record['project'] || '';
                const taskName = record['task'] || '';
                if (!projectName) throw new Error('Project is required');
                if (!taskName) throw new Error('Task is required');
                if (!empId && !userName) throw new Error('Emp ID or User Name is required');
                const userObj = users.find((u) =>
                  (empId && (u.empId || '').toLowerCase() === empId.toLowerCase()) ||
                  (userName && u.name.toLowerCase() === userName.toLowerCase())
                );
                if (!userObj) throw new Error(`User "${empId || userName}" not found`);
                const project = projects.find((p) =>
                  p.name.toLowerCase() === projectName.toLowerCase() ||
                  (p.clientCode || '').toLowerCase() === projectName.toLowerCase()
                );
                if (!project) throw new Error(`Project "${projectName}" not found`);
                const task = tasks.find((t) => t.projectId === project.id && t.name.toLowerCase() === taskName.toLowerCase());
                if (!task) throw new Error(`Task "${taskName}" not found in project "${projectName}"`);
                const assignedHoursRaw = record['assigned hours'] || record['assignedhours'];
                await DB.table('pp_assignments').create({
                  userId: userObj.id,
                  taskId: task.id,
                  projectId: project.id,
                  assignedBy: user.id,
                  assignedHours: assignedHoursRaw ? parseFloat(assignedHoursRaw) : 0,
                });
              }}
              refresh={refresh}
              showToast={showToast}
            />
          ) : null}
          {(user.role === 'Admin' || user.role === 'Manager' || user.role === 'ProjectLeader') ? <button className="btn btn-primary" onClick={() => onOpenModal({ type: 'assignment', data: null })}>+ New Assignment</button> : null}
        </div>
      </div>
      <div className="panel tl-panel">
        <div
          className="table-wrap-sticky"
          style={{ '--filter-bar-h': `${filterBarHeight}px` }}
        >
          <div ref={filterBarRef} className={`filter-bar filter-bar-sticky tl-filters m-page-filters ${showFilters ? 'open' : ''}`} style={{ padding: '14px 18px' }}>
            <select className="form-control tl-search" value={projectFilter} onChange={(e) => setProjectFilter(e.target.value)} style={{ maxWidth: 220 }}>
              <option value="">All Projects</option>
              {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
            </select>
            {isPlainUser ? null : (
              <div style={{ maxWidth: 240 }}>
                <UserSearchSelect
                  users={filterUsers}
                  value={userFilter}
                  onChange={setUserFilter}
                  placeholder="All Users (search by name or emp ID)"
                  emptyLabel="All Users"
                />
              </div>
            )}
            {isPlainUser || isProjectLeader ? null : (
              <div style={{ maxWidth: 240 }}>
                <UserSearchSelect
                  users={assignerUsers}
                  value={assignedByFilter}
                  onChange={setAssignedByFilter}
                  placeholder="Assigned By (search by name or emp ID)"
                  emptyLabel="All Assigned By"
                />
              </div>
            )}
            {isPlainUser ? null : (
              <button type="button" className="btn btn-secondary tl-filter-toggle" aria-expanded={showFilters} onClick={() => setShowFilters((v) => !v)}>
              Filters{activeFilterCount ? ` (${activeFilterCount})` : ''}
            </button>
            )}
          </div>
          <table className="tl-table">
            <thead><tr><th>User</th><th>Task</th><th>Project</th><th>Assigned Hrs</th><th>Done Hrs</th><th>Status</th><th>Assigned By</th><th>Assigned At</th><th>Log Time</th>{(user.role === 'Admin' || user.role === 'Manager' || user.role === 'ProjectLeader') ? <th>Actions</th> : null}</tr></thead>
            <tbody>
              {filtered.length ? filtered.map((assignment) => {
                const userObj = users.find((u) => u.id === assignment.userId);
                const task = tasks.find((t) => t.id === assignment.taskId);
                const project = projects.find((p) => p.id === assignment.projectId);
                const assignedBy = users.find((u) => u.id === assignment.assignedBy);
                const progress = assignmentProgress(assignment, timelogs);
                const editable = canEditAssignment(assignment, user);
                return (
                  <tr key={assignment.id}>
                    <td><div className="flex items-center gap-8">{userObj ? <Avatar name={userObj.name} role={userObj.role} /> : null}{userObj ? userObj.name : '—'}</div></td>
                    <td>{task ? task.name : '—'}</td>
                    <td>{project ? <span className="badge badge-blue">{project.name}</span> : '—'}</td>
                    <td style={{ fontFamily: 'var(--font-mono)' }}>{progress.assignedHours || 0}h</td>
                    <td style={{ fontFamily: 'var(--font-mono)' }}>
                      <span style={{ color: progress.isOver ? 'var(--red)' : undefined, fontWeight: progress.isOver ? 700 : undefined }}>
                        {progress.loggedHours}h
                      </span>
                      {progress.isOver ? (
                        <span className="badge badge-red" style={{ marginLeft: 8 }}>Delay {progress.delayHours}h</span>
                      ) : null}
                    </td>
                    <td>
                      <AssignmentStatusCell
                        progress={progress}
                        canToggle={canMarkDone(assignment) && (progress.isManuallyDone || progress.computedStatus !== 'Done')}
                        isUpdating={statusUpdating === assignment.id}
                        onMarkDone={() => setManualStatus(assignment, 'Done')}
                        onReset={() => setManualStatus(assignment, null)}
                      />
                    </td>
                    <td>{assignedBy ? assignedBy.name : '—'}</td>
                    <td className="text-muted">{fmtDateTime(assignment.createdAt)}</td>
                    <td>{assignment.userId === user.id ? <button className="btn btn-secondary btn-sm" onClick={() => setLogAssignment(assignment)}>+ Log Time</button> : <span className="text-muted">—</span>}</td>
                    {(user.role === 'Admin' || user.role === 'Manager' || user.role === 'ProjectLeader') ? (
                      <td>
                        <div className="flex gap-8">
                          {editable ? (
                            <button className="btn btn-secondary btn-sm" onClick={() => onOpenModal({ type: 'assignment', data: assignment })}>Edit</button>
                          ) : (
                            <span className="text-muted" style={{ fontSize: 12 }} title="Assignments can only be edited within 12 hours of creation">Locked</span>
                          )}
                          <button className="btn btn-danger btn-sm" onClick={() => setDeleteTarget(assignment)}>Remove</button>
                        </div>
                      </td>
                    ) : null}
                  </tr>
                );
              }) : <tr><td colSpan={(user.role === 'Admin' || user.role === 'Manager' || user.role === 'ProjectLeader') ? 10 : 9}><div className="empty-state"><p>No assignments found</p></div></td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      <div className="tl-cards">
        {filtered.length ? filtered.map((assignment) => {
          const userObj = users.find((u) => u.id === assignment.userId);
          const task = tasks.find((t) => t.id === assignment.taskId);
          const project = projects.find((p) => p.id === assignment.projectId);
          const progress = assignmentProgress(assignment, timelogs);
          return (
            <MobileCard key={assignment.id} title={task ? task.name : '—'} onOpen={() => setDetailId(assignment.id)}
              value={`${progress.loggedHours} / ${progress.assignedHours || 0}h`}
              meta={[project?.name, isPlainUser ? null : userObj?.name].filter(Boolean).join(' · ')}
              percent={progress.assignedHours > 0 ? (progress.loggedHours / progress.assignedHours) * 100 : null}
              tone={progress.isOver ? 'over' : 'ok'}
              warning={progress.isOver ? `Delay ${progress.delayHours}h` : ''}
              footer={statusCell(assignment, progress)}
              action={assignment.userId === user.id ? <button type="button" className="btn btn-primary btn-sm" onClick={() => setLogAssignment(assignment)}>+ Log Time</button> : null} />
          );
        }) : <div className="empty-state"><p>No assignments found</p></div>}
      </div>
      {detail ? (() => {
        const userObj = users.find((u) => u.id === detail.userId);
        const task = tasks.find((t) => t.id === detail.taskId);
        const project = projects.find((p) => p.id === detail.projectId);
        const assignedBy = users.find((u) => u.id === detail.assignedBy);
        const progress = assignmentProgress(detail, timelogs);
        const close = () => setDetailId(null);
        return (
          <MobileSheet title={task ? task.name : 'Assignment'} onClose={close} rows={[
            ['User', userObj ? userObj.name : '—'],
            ['Project', project ? project.name : '—'],
            ['Assigned hrs', `${progress.assignedHours || 0}h`],
            ['Done hrs', `${progress.loggedHours}h`],
            progress.isOver && ['Delay', <span className="m-over">{progress.delayHours}h</span>],
            ['Status', statusCell(detail, progress)],
            ['Assigned by', assignedBy ? assignedBy.name : '—'],
            ['Assigned at', fmtDateTime(detail.createdAt)],
          ]}>
            {detail.userId === user.id ? <button type="button" className="btn btn-primary btn-full" onClick={() => { close(); setLogAssignment(detail); }}>+ Log Time</button> : null}
            {canManage ? (canEditAssignment(detail, user)
              ? <button type="button" className="btn btn-secondary btn-full" onClick={() => { close(); onOpenModal({ type: 'assignment', data: detail }); }}>Edit</button>
              : <p className="text-muted">Locked: assignments can only be edited within 12 hours of creation.</p>) : null}
            {canManage ? <button type="button" className="btn btn-danger btn-full" onClick={() => { close(); setDeleteTarget(detail); }}>Remove</button> : null}
          </MobileSheet>
        );
      })() : null}
      {logAssignment ? (
        <TimeLogModal
          user={user}
          projects={projects}
          tasks={tasks}
          assignments={assignments}
          prefill={{ projectId: logAssignment.projectId, taskId: logAssignment.taskId }}
          contextLabel={(() => {
            const t = tasks.find((task) => task.id === logAssignment.taskId);
            const p = projects.find((proj) => proj.id === logAssignment.projectId);
            return t || p ? `Logging time for: ${t ? t.name : '—'}${p ? ` — ${p.name}` : ''}` : '';
          })()}
          onClose={() => setLogAssignment(null)}
          onSaved={() => { setLogAssignment(null); refresh(); showToast('Time entry created'); }}
        />
      ) : null}
      {deleteTarget ? (() => {
        const targetUser = users.find((u) => u.id === deleteTarget.userId);
        const targetTask = tasks.find((t) => t.id === deleteTarget.taskId);
        return (
          <ConfirmModal
            title="Remove Assignment"
            message={`Remove ${targetUser ? targetUser.name : 'this user'} from "${targetTask ? targetTask.name : 'this task'}"?`}
            extra={
              <div className="alert alert-error" style={{ marginTop: 4 }}>
                {deleteImpact.loggedHours > 0 ? (
                  <>This person has already logged <strong>{deleteImpact.loggedHours}h</strong> against this task — removing the assignment won't delete those hours, but they'll no longer show as assigned work.</>
                ) : (
                  'No hours have been logged against this assignment yet.'
                )}
              </div>
            }
            confirmLabel="Remove"
            danger
            onConfirm={confirmDeleteAssignment}
            onCancel={() => setDeleteTarget(null)}
          />
        );
      })() : null}
    </>
  );
}

function TimeLogPage({ user, projects, tasks, users, timelogs, assignments, refresh, showToast }) {
  const [projectFilter, setProjectFilter] = useState('');
  const [userFilter, setUserFilter] = useState('');
  const [taskFilter, setTaskFilter] = useState('');
  const [showModal, setShowModal] = useState(false);
  const [editingLog, setEditingLog] = useState(null);
  const isManager = user.role === 'Admin' || user.role === 'Manager' || user.role === 'ProjectLeader';
  const isProjectLeader = user.role === 'ProjectLeader';
  const isAdminOrManager = user.role === 'Admin' || user.role === 'Manager';

  // A Project Leader only oversees people who report directly to them, plus
  // themselves — Admins and Managers keep the unrestricted, org-wide view.
  const teamUserIds = useMemo(() => {
    if (!isProjectLeader) return null;
    const ids = new Set(users.filter((u) => u.managerId === user.id).map((u) => u.id));
    ids.add(user.id);
    return ids;
  }, [users, isProjectLeader, user.id]);

  // Admin/Manager can pick a specific Manager or Project Leader and drill
  // into just that person's team (their direct reports, plus themselves).
  const [teamLeadFilter, setTeamLeadFilter] = useState('');
  const teamLeadOptions = useMemo(
    () => users.filter((u) => u.role === 'Manager' || u.role === 'ProjectLeader'),
    [users]
  );
  const teamLeadUserIds = useMemo(() => {
    if (!teamLeadFilter) return null;
    const ids = new Set(users.filter((u) => u.managerId === teamLeadFilter).map((u) => u.id));
    ids.add(teamLeadFilter);
    return ids;
  }, [users, teamLeadFilter]);

  const userFilterOptions = useMemo(() => {
    if (isProjectLeader) return users.filter((u) => teamUserIds.has(u.id));
    if (teamLeadUserIds) return users.filter((u) => teamLeadUserIds.has(u.id));
    return users;
  }, [users, isProjectLeader, teamUserIds, teamLeadUserIds]);

  // Task options narrow to the selected project, same as the Log Time modal.
  const taskFilterOptions = useMemo(
    () => (projectFilter ? tasks.filter((t) => t.projectId === projectFilter) : tasks),
    [tasks, projectFilter]
  );

  // Measures the filter bar's real rendered height so the sticky <thead>
  // below it sits flush underneath instead of being covered by it.
  const filterBarRef = useRef(null);
  const [filterBarHeight, setFilterBarHeight] = useState(0);
  useEffect(() => {
    const el = filterBarRef.current;
    if (!el) return;
    const update = () => setFilterBarHeight(el.offsetHeight);
    update();
    const ro = new ResizeObserver(update);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const filtered = useMemo(() => timelogs.filter((log) => {
    return (!projectFilter || log.projectId === projectFilter)
      && (!taskFilter || log.taskId === taskFilter)
      && (!userFilter || log.userId === userFilter)
      && (isProjectLeader ? teamUserIds.has(log.userId) : true)
      && (teamLeadUserIds ? teamLeadUserIds.has(log.userId) : true)
      && (user.role === 'Admin' || user.role === 'Manager' || user.role === 'ProjectLeader' || log.userId === user.id);
  }).sort((a, b) => new Date(b.date) - new Date(a.date)), [timelogs, projectFilter, taskFilter, userFilter, isProjectLeader, teamUserIds, teamLeadUserIds, user]);

  // Delete confirmation — a time log entry is a leaf record with no
  // cascading children, so this is a plain (but still non-native) confirm.
  const [deleteTarget, setDeleteTarget] = useState(null);
  const confirmDeleteLog = async () => {
    if (!deleteTarget) return;
    try {
      await DB.table('pp_timelogs').remove(deleteTarget.id);
      showToast('Time log deleted');
      refresh();
    } catch (err) {
      showToast(err.message || 'Unable to delete time entry', 'error');
    } finally {
      setDeleteTarget(null);
    }
  };

  // Shared by the desktop table and the phone cards.
  const describeLog = (log) => {
    const userObj = users.find((u) => u.id === log.userId);
    const task = tasks.find((t) => t.id === log.taskId);
    const project = projects.find((p) => p.id === log.projectId);
    // Status reflects this user's cumulative progress on the task at the
    // time of viewing (not just this single entry), matching Assignments.
    const myAssignment = (assignments || []).find((a) => a.taskId === log.taskId && a.userId === log.userId);
    const expectedHours = myAssignment ? myAssignment.assignedHours : task?.estimatedHours;
    const loggedSoFar = userTaskLoggedHours(log.taskId, log.userId, timelogs);
    // Respect the same manual "Mark Done" override used on the
    // Assignments page, so a task finished under its estimated
    // hours doesn't show "Ongoing" here while showing "Done" there.
    const entryStatus = myAssignment?.manualStatus === 'Done' ? 'Done' : computeHoursStatus(loggedSoFar, expectedHours);
    return { userObj, task, project, entryStatus, editable: canEditTimeLog(log, user) };
  };
  const statusBadge = (status) => <Badge label={status === 'InProgress' ? 'Ongoing' : status} type={statusMap[status] || 'gray'} />;

  // Phone view: entries grouped under a date heading with that day's total.
  const days = useMemo(() => {
    const map = new Map();
    filtered.forEach((log) => {
      const key = toDateOnly(log.date);
      if (!map.has(key)) map.set(key, { key, total: 0, logs: [] });
      const day = map.get(key);
      day.logs.push(log);
      day.total += parseFloat(log.hours) || 0;
    });
    return [...map.values()];
  }, [filtered]);
  const dayLabel = (key) => {
    const d = new Date(`${key}T00:00:00`);
    return d.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
  };
  const hoursLabel = (hours) => `${Number(Number(hours).toFixed(2))}h`;
  const [showFilters, setShowFilters] = useState(false);
  const extraFilterCount = [projectFilter, teamLeadFilter, userFilter].filter(Boolean).length;
  const [detailLog, setDetailLog] = useState(null);

  return (
    <>
      <div className="page-header tl-header flex justify-between items-center">
        <div><h2>Time Log</h2><p>Track hours spent on tasks</p></div>
        <button className="btn btn-primary" onClick={() => setShowModal(true)}>+ Log Time</button>
      </div>
      <div className="panel tl-panel">
        <div
          className="table-wrap-sticky"
          style={{ '--filter-bar-h': `${filterBarHeight}px` }}
        >
          <div ref={filterBarRef} className={`filter-bar filter-bar-sticky tl-filters ${showFilters ? 'open' : ''}`} style={{ padding: '14px 18px' }}>
            <select
              className="form-control"
              value={projectFilter}
              onChange={(e) => { setProjectFilter(e.target.value); setTaskFilter(''); }}
              style={{ maxWidth: 220 }}
            >
              <option value="">All Projects</option>
              {projects.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
            </select>
            <div className="tl-search" style={{ maxWidth: 220 }}>
              <SearchSelect
                items={taskFilterOptions}
                value={taskFilter}
                onChange={setTaskFilter}
                getLabel={(task) => task.name}
                placeholder="Search by task name..."
                emptyLabel="All Tasks"
              />
            </div>
            {isAdminOrManager ? (
              <div style={{ maxWidth: 240 }}>
                <UserSearchSelect
                  users={teamLeadOptions}
                  value={teamLeadFilter}
                  onChange={(id) => { setTeamLeadFilter(id); setUserFilter(''); }}
                  placeholder="Team (search Manager/Project Lead)"
                  emptyLabel="All Teams"
                />
              </div>
            ) : null}
            {(user.role === 'Admin' || user.role === 'Manager' || user.role === 'ProjectLeader') ? (
              <div style={{ maxWidth: 240 }}>
                <UserSearchSelect
                  users={userFilterOptions}
                  value={userFilter}
                  onChange={setUserFilter}
                  placeholder={isProjectLeader ? 'My Team (search by name or emp ID)' : 'All Users (search by name or emp ID)'}
                  emptyLabel={isProjectLeader ? 'My Team' : 'All Users'}
                />
              </div>
            ) : null}
            <button type="button" className="btn btn-secondary tl-filter-toggle" aria-expanded={showFilters} onClick={() => setShowFilters((v) => !v)}>
              Filters{extraFilterCount ? ` (${extraFilterCount})` : ''}
            </button>
          </div>
          <table className="tl-table">
            <thead><tr><th>User</th><th>Task</th><th>Project</th><th>Date</th><th>Hours</th><th>Status</th><th>Notes</th><th>Actions</th></tr></thead>
            <tbody>
              {filtered.length ? filtered.map((log) => {
                const { userObj, task, project, entryStatus, editable } = describeLog(log);
                return (
                  <tr key={log.id}>
                    <td>{userObj ? userObj.name : '—'}</td>
                    <td>{task ? task.name : '—'}</td>
                    <td>{project ? <span className="badge badge-blue">{project.name}</span> : '—'}</td>
                    <td style={{ fontFamily: 'var(--font-mono)' }}>{fmtDate(log.date)}</td>
                    <td style={{ fontFamily: 'var(--font-mono)' }}>{log.hours}h</td>
                    <td>{statusBadge(entryStatus)}</td>
                    <td className="text-muted">{(log.notes || '').slice(0, 50)}</td>
                    <td>
                      <div className="flex gap-8">
                        {editable ? (
                          <button className="btn btn-secondary btn-sm" onClick={() => setEditingLog(log)}>Edit</button>
                        ) : !isManager ? (
                          <span className="text-muted" style={{ fontSize: 12 }} title="Entries can only be edited within 12 hours of creation">Locked</span>
                        ) : null}
                        {isManager ? <button className="btn btn-danger btn-sm" onClick={() => setDeleteTarget(log)}>Delete</button> : null}
                      </div>
                    </td>
                  </tr>
                );
              }) : <tr><td colSpan={8}><div className="empty-state"><p>No time logs found</p></div></td></tr>}
            </tbody>
          </table>
        </div>
      </div>
      <div className="tl-cards">
        {days.length ? days.map((day) => (
          <section key={day.key} className="tl-day">
            <div className="tl-day-head"><span>{dayLabel(day.key)}</span><span>{hoursLabel(day.total)}</span></div>
            {day.logs.map((log) => {
              const { userObj, task, project, entryStatus } = describeLog(log);
              return (
                <button type="button" key={log.id} className="tl-card" onClick={() => setDetailLog(log)}>
                  <span className="tl-row">
                    <span className="tl-task">{task ? task.name : '—'}</span>
                    <span className="tl-hours">{hoursLabel(log.hours)}</span>
                  </span>
                  <span className="tl-row">
                    <span className="tl-meta">{[project?.name, isManager ? userObj?.name : null].filter(Boolean).join(' · ') || '—'}</span>
                    {statusBadge(entryStatus)}
                  </span>
                  {log.notes ? <span className="tl-note">{log.notes}</span> : null}
                </button>
              );
            })}
          </section>
        )) : <div className="empty-state"><p>No time logs found</p></div>}
      </div>
      {detailLog ? (() => {
        const { userObj, task, project, entryStatus, editable } = describeLog(detailLog);
        const close = () => setDetailLog(null);
        return (
          <div className="modal-overlay" onClick={close}>
            <div className="modal" role="dialog" aria-modal="true" aria-label="Time entry" onClick={(e) => e.stopPropagation()}>
              <div className="modal-header">
                <h3>{task ? task.name : 'Time entry'} · {hoursLabel(detailLog.hours)}</h3>
                <button type="button" className="btn btn-ghost" aria-label="Close" onClick={close}>{icon('x')}</button>
              </div>
              <div className="modal-body tl-detail">
                <div>{userObj ? userObj.name : '—'}</div>
                <div className="text-muted">{project ? `Project ${project.name} · ` : ''}{fmtDate(detailLog.date)}</div>
                <div>{statusBadge(entryStatus)}</div>
                <p className="text-muted">{detailLog.notes || 'No notes'}</p>
                {editable ? (
                  <button type="button" className="btn btn-secondary btn-full" onClick={() => { close(); setEditingLog(detailLog); }}>Edit</button>
                ) : !isManager ? (
                  <p className="text-muted">Locked: entries can only be edited within 12 hours of creation.</p>
                ) : null}
                {isManager ? <button type="button" className="btn btn-danger btn-full" onClick={() => { close(); setDeleteTarget(detailLog); }}>Delete</button> : null}
              </div>
            </div>
          </div>
        );
      })() : null}
      {showModal ? <TimeLogModal user={user} projects={projects} tasks={tasks} assignments={assignments} onClose={() => setShowModal(false)} onSaved={() => { setShowModal(false); refresh(); showToast('Time entry created'); }} /> : null}
      {editingLog ? <TimeLogModal user={user} projects={projects} tasks={tasks} assignments={assignments} data={editingLog} onClose={() => setEditingLog(null)} onSaved={() => { setEditingLog(null); refresh(); showToast('Time entry updated'); }} /> : null}
      {deleteTarget ? (() => {
        const targetTask = tasks.find((t) => t.id === deleteTarget.taskId);
        return (
          <ConfirmModal
            title="Delete Time Entry"
            message={`Delete this ${deleteTarget.hours}h entry${targetTask ? ` on "${targetTask.name}"` : ''} (${fmtDate(deleteTarget.date)})? This cannot be undone.`}
            confirmLabel="Delete"
            danger
            onConfirm={confirmDeleteLog}
            onCancel={() => setDeleteTarget(null)}
          />
        );
      })() : null}
    </>
  );
}

// ── Health badge helper for Overview tab ──────────────────────
function HealthBadge({ health }) {
  const cfg = {
    'On Track':       { bg: '#dcfce7', color: '#15803d', icon: '●' },
    'Near Completion':{ bg: '#fef9c3', color: '#a16207', icon: '●' },
    'Over Budget':    { bg: '#fee2e2', color: '#b91c1c', icon: '●' },
    'Completed':      { bg: '#dcfce7', color: '#15803d', icon: '✓' },
    'No Budget Set':  { bg: '#f3e8ff', color: '#7e22ce', icon: '○' },
  };
  const s = cfg[health] || { bg: '#f1f5f9', color: '#64748b', icon: '●' };
  return (
    <span style={{ display:'inline-flex', alignItems:'center', gap:4, padding:'2px 8px', borderRadius:10,
                   background: s.bg, color: s.color, fontSize:11, fontWeight:700, whiteSpace:'nowrap' }}>
      <span>{s.icon}</span>{health}
    </span>
  );
}

function ReportsPage({ projects, tasks, users, timelogs }) {
  const [from, setFrom] = useState(localDateStr(new Date(Date.now() - 1000 * 60 * 60 * 24 * 30)));
  const [to, setTo] = useState(localDateStr(new Date()));
  const [activeTab, setActiveTab] = useState('overview');
  const [reportData, setReportData] = useState(null);
  const [ovFilter, setOvFilter] = useState('All');
  const [ovView, setOvView]   = useState('projects');
  const [ovLoading, setOvLoading] = useState(false);
  const [ovProjects, setOvProjects] = useState([]);
  const [ovTasks, setOvTasks]    = useState([]);
  // Hours by User — user search & daily drill-down
  const [uhSearch, setUhSearch]         = useState('');
  const [uhSelectedId, setUhSelectedId] = useState('');
  const [uhShowDrop, setUhShowDrop]     = useState(false);
  // OT Hours — shift-hours threshold (editable), persisted for the session
  const [shiftHours, setShiftHours]     = useState(9);
  const [otSearch, setOtSearch]         = useState('');
  const [otSelectedId, setOtSelectedId] = useState('');
  // Project Progress — project search (all projects are always listed)
  const [ppSearch, setPpSearch]         = useState('');
  const [ppRange, setPpRange]           = useState('all'); // all | thisMonth | lastMonth | thisQuarter | custom
  const [ppSort, setPpSort]             = useState({ key: 'name', dir: 'asc' });
  const [ppExpanded, setPpExpanded]     = useState(null);
  const [ppOpenTask, setPpOpenTask] = useState(null); // `${projectId}|${taskName}` whose users are shown
  const [ppHealth, setPpHealth]         = useState(null); // null | 'Over' | 'At Risk'  (set by clicking the cards)
  // Day Report — one day, grouped by department or by team lead
  const [dayDate, setDayDate]           = useState(localDateStr());
  const [dayView, setDayView]           = useState('dept'); // dept | team
  const [dayOpen, setDayOpen]           = useState(null);
  const shiftDay = (n) => { const d = new Date(`${dayDate}T00:00:00`); d.setDate(d.getDate() + n); setDayDate(localDateStr(d)); };

  const dayReport = useMemo(() => {
    const off = isWeeklyOff(new Date(`${dayDate}T00:00:00`));
    const pool = users.filter((u) => u.isActive && u.role !== 'Admin');
    const perUser = new Map();
    timelogs.forEach((log) => {
      if (toDateOnly(log.date) !== dayDate) return;
      const task = tasks.find((t) => t.id === log.taskId);
      const project = projects.find((pr) => pr.id === (log.projectId || task?.projectId));
      const label = [project?.name, task?.name].filter(Boolean).join(' - ') || '—';
      const entry = perUser.get(log.userId) || { hours: 0, items: new Map() };
      const h = parseFloat(log.hours || 0);
      entry.hours += h;
      entry.items.set(label, (entry.items.get(label) || 0) + h);
      perUser.set(log.userId, entry);
    });
    const leadIds = new Set(pool.map((u) => u.managerId).filter(Boolean));
    const people = pool.map((u) => {
      const e = perUser.get(u.id);
      return { user: u, hours: e ? e.hours : 0, items: e ? [...e.items.entries()] : [] };
    });
    const build = (keyOf, labelOf) => {
      const map = new Map();
      people.forEach((m) => {
        const key = keyOf(m.user);
        if (!map.has(key)) map.set(key, { key, label: labelOf(key), members: [] });
        map.get(key).members.push(m);
      });
      return [...map.values()].map((g) => {
        g.members.sort((a, b) => b.hours - a.hours || a.user.name.localeCompare(b.user.name));
        const logged = g.members.filter((m) => m.hours > 0).length;
        const total = g.members.reduce((sum, m) => sum + m.hours, 0);
        return { ...g, count: g.members.length, logged, notLogged: off ? 0 : g.members.length - logged, total, avg: logged ? total / logged : 0, pct: g.members.length ? Math.round((logged / g.members.length) * 100) : 0 };
      }).sort((a, b) => a.label.localeCompare(b.label));
    };
    const dept = build((u) => u.department || 'No department', (k) => k);
    const team = build(
      (u) => u.managerId || (leadIds.has(u.id) ? u.id : 'none'),
      (k) => { if (k === 'none') return 'No team lead'; const lead = users.find((x) => x.id === k); return lead ? `${lead.name}'s team` : 'No team lead'; },
    );
    const logged = people.filter((m) => m.hours > 0).length;
    const hours = people.reduce((sum, m) => sum + m.hours, 0);
    return { off, dept, team, total: { count: people.length, logged, notLogged: off ? 0 : people.length - logged, hours, avg: logged ? hours / logged : 0 } };
  }, [dayDate, users, timelogs, tasks, projects]);
  const dayGroups = dayView === 'team' ? dayReport.team : dayReport.dept;
  const dayHrsColor = (h) => (h <= 0 ? (dayReport.off ? 'var(--muted)' : 'var(--red)') : h < 8 ? 'var(--amber)' : h > shiftHours ? 'var(--accent)' : 'var(--text)');

  // Filtered user list for the search dropdown
  const uhUserMatches = uhSearch.trim().length > 0
    ? users.filter(u =>
        u.name.toLowerCase().includes(uhSearch.toLowerCase()) ||
        String(u.empId || '').includes(uhSearch.trim())
      )
    : users;

  const uhSelectedUser = users.find(u => u.id === uhSelectedId) || null;

  // Load overview data from API
  const loadOverview = async () => {
    setOvLoading(true);
    try {
      const [proj, taskData] = await Promise.all([
        API.fetch('/reports/overview-projects'),
        API.fetch('/reports/overview-tasks'),
      ]);
      setOvProjects(proj);
      setOvTasks(taskData);
    } catch (err) {
      console.error('Overview load error:', err);
    } finally {
      setOvLoading(false);
    }
  };

  useEffect(() => {
    loadOverview();
    runReport();
  }, []);

  // Auto-run: refresh the report whenever the dates (or the underlying data) change,
  // so there's no need to press "Run Report" after picking a date.
  useEffect(() => {
    if (!from || !to || from > to) return;
    runReport();
  }, [from, to, timelogs, projects, tasks, users]);
  // Project Progress period options (default: Till Now = all data)
  const resolvePpRange = (id) => {
    const now = new Date();
    const y = now.getFullYear(), m = now.getMonth();
    const qStart = Math.floor(m / 3) * 3;
    if (id === 'thisMonth')   return { from: localDateStr(new Date(y, m, 1)),     to: localDateStr(now) };
    if (id === 'lastMonth')   return { from: localDateStr(new Date(y, m - 1, 1)), to: localDateStr(new Date(y, m, 0)) };
    if (id === 'thisQuarter') return { from: localDateStr(new Date(y, qStart, 1)), to: localDateStr(now) };
    // 'all' → from the earliest logged hour until today
    let earliest = null;
    timelogs.forEach((l) => { const d = new Date(l.date); if (!isNaN(d) && (!earliest || d < earliest)) earliest = d; });
    return { from: localDateStr(earliest || now), to: localDateStr(now) };
  };
  const ppRangeOptions = [
    { id: 'all', label: 'Till Now (All Data)' },
    { id: 'thisMonth', label: 'This Month' },
    { id: 'lastMonth', label: 'Last Month' },
    { id: 'thisQuarter', label: 'This Quarter' },
    { id: 'custom', label: 'Custom' },
  ];
  useEffect(() => {
    if (activeTab !== 'projProgress' || ppRange === 'custom') return;
    const r = resolvePpRange(ppRange);
    setFrom(r.from);
    setTo(r.to);
  }, [ppRange, activeTab, timelogs]);
  const dateRangeInvalid = !!(from && to && from > to);

  const runReport = () => {
    const fromDate = new Date(from);
    fromDate.setHours(0, 0, 0, 0);
    const toDate = new Date(to);
    toDate.setHours(23, 59, 59, 999);

    const filteredLogs = timelogs.filter((log) => {
      const d = new Date(log.date);
      return d >= fromDate && d <= toDate;
    });

    const taskSpent = {};
    timelogs.forEach((log) => { taskSpent[log.taskId] = (taskSpent[log.taskId] || 0) + parseFloat(log.hours || 0); });

    // Summary rows (all users)
    const byUser = Object.entries(filteredLogs.reduce((acc, log) => {
      if (!acc[log.userId]) acc[log.userId] = { hours: 0, entries: 0, userId: log.userId };
      acc[log.userId].hours += parseFloat(log.hours || 0);
      acc[log.userId].entries += 1;
      return acc;
    }, {})).map(([uid, data]) => {
      const u = users.find((w) => w.id === uid);
      return {
        userId: uid,
        empId: u?.empId || '—',
        userName: u?.name || 'Unknown',
        department: u?.department || '—',
        role: u?.role || '—',
        totalHours: data.hours,
        entryCount: data.entries,
      };
    }).sort((a, b) => b.totalHours - a.totalHours);

    // Daily logs per user (for drill-down)
    const byUserDaily = {};
    filteredLogs.forEach((log) => {
      if (!byUserDaily[log.userId]) byUserDaily[log.userId] = {};
      const d = log.date ? log.date.slice(0, 10) : '';
      if (!byUserDaily[log.userId][d]) byUserDaily[log.userId][d] = [];
      const task = tasks.find(t => t.id === log.taskId);
      const project = projects.find(p => p.id === log.projectId);
      byUserDaily[log.userId][d].push({
        date: d,
        projectName: project?.name || '—',
        clientCode: project?.clientCode || '—',
        taskName: task?.name || '—',
        hours: parseFloat(log.hours || 0),
        notes: log.notes || '',
      });
    });

    // Hours logged inside the selected From/To period, grouped by project
    const periodByProject = {};
    filteredLogs.forEach((log) => {
      const pid = log.projectId || tasks.find((t) => t.id === log.taskId)?.projectId;
      if (!pid) return;
      periodByProject[pid] = (periodByProject[pid] || 0) + parseFloat(log.hours || 0);
    });

    // Per-project breakdown inside the period: by user and by task
    const periodBreakdown = {};
    filteredLogs.forEach((log) => {
      const task = tasks.find((t) => t.id === log.taskId);
      const pid = log.projectId || task?.projectId;
      if (!pid) return;
      const h = parseFloat(log.hours || 0);
      const b = periodBreakdown[pid] || (periodBreakdown[pid] = { users: {}, tasks: {}, taskUsers: {} });
      const uName = users.find((w) => w.id === log.userId)?.name || 'Unknown';
      b.users[uName] = (b.users[uName] || 0) + h;
      const tName = task?.name || '—';
      b.tasks[tName] = (b.tasks[tName] || 0) + h;
      const byName = b.taskUsers[tName] || (b.taskUsers[tName] = {});
      byName[uName] = (byName[uName] || 0) + h;
    });

    const projRows = projects.map((project) => {
      const projectTasks = tasks.filter((task) => task.projectId === project.id);
      const estimated = projectTasks.reduce((s, task) => s + parseFloat(task.estimatedHours || 0), 0);
      const spent = projectTasks.reduce((s, task) => s + (taskSpent[task.id] || 0), 0);
      const pct = estimated > 0 ? Math.round((spent / estimated) * 1000) / 10 : 0;
      const doneCount = projectTasks.filter((task) => task.status === 'Done').length;
      const flag = pct > 100 ? 'Over' : pct > 80 ? 'At Risk' : 'OK';
      const flagClr = pct > 100 ? 'var(--red)' : pct > 80 ? 'var(--amber)' : 'var(--green)';
      return { ...project, taskCount: projectTasks.length, estimatedHrs: estimated, spentHrs: spent, periodHrs: periodByProject[project.id] || 0,
        breakdown: periodBreakdown[project.id] || { users: {}, tasks: {}, taskUsers: {} }, progressPct: pct, doneCount, flag, flagClr };
    });

    const overRows = tasks.filter((task) => {
      const spent = taskSpent[task.id] || 0;
      return parseFloat(task.estimatedHours || 0) > 0 && spent > parseFloat(task.estimatedHours || 0);
    }).map((task) => {
      const project = projects.find((p) => p.id === task.projectId);
      const spent = taskSpent[task.id] || 0;
      return { taskName: task.name, projectName: project?.name || '—', clientCode: project?.clientCode || '—', estimatedHrs: parseFloat(task.estimatedHours || 0), spentHrs: spent, overBy: Math.round((spent - parseFloat(task.estimatedHours || 0)) * 100) / 100 };
    }).sort((a, b) => b.overBy - a.overBy);

    setReportData({ userRows: byUser, byUserDaily, projRows, overRows, totalHrsAll: byUser.reduce((s, item) => s + item.totalHours, 0) });
  };

  // Project Progress rows after search + period filter
  const ppSearchRows = reportData
    ? reportData.projRows.filter((r) => {
        const q = ppSearch.trim().toLowerCase();
        if (q && !(String(r.name || '').toLowerCase().includes(q) || String(r.clientCode || '').toLowerCase().includes(q))) return false;
        return true;
      })
    : [];
  const visibleProjRows = ppHealth ? ppSearchRows.filter((r) => r.flag === ppHealth) : ppSearchRows;
  const ppSortedRows = [...visibleProjRows].sort((a, b) => {
    const k = ppSort.key;
    const av = a[k], bv = b[k];
    const cmp = typeof av === 'string' ? String(av || '').localeCompare(String(bv || '')) : (av || 0) - (bv || 0);
    return ppSort.dir === 'asc' ? cmp : -cmp;
  });
  const toggleProjSort = (key) => setPpSort((cur) => cur.key === key ? { key, dir: cur.dir === 'asc' ? 'desc' : 'asc' } : { key, dir: key === 'name' ? 'asc' : 'desc' });
  const visibleProjPeriodTotal = visibleProjRows.reduce((s, r) => s + r.periodHrs, 0);
  const ppOverCount   = ppSearchRows.filter((r) => r.flag === 'Over').length;
  const ppRiskCount   = ppSearchRows.filter((r) => r.flag === 'At Risk').length;

  // Filtered summary rows after user search
  const visibleUserRows = reportData
    ? uhSelectedId
      ? reportData.userRows.filter(r => r.userId === uhSelectedId)
      : uhSearch.trim()
        ? reportData.userRows.filter(r =>
            r.userName.toLowerCase().includes(uhSearch.toLowerCase()) ||
            String(r.empId || '').includes(uhSearch.trim())
          )
        : reportData.userRows
    : [];

  // Daily entries for the selected user, sorted by date
  const selectedUserDailyEntries = (uhSelectedId && reportData?.byUserDaily?.[uhSelectedId])
    ? Object.entries(reportData.byUserDaily[uhSelectedId])
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([date, logs]) => ({
          date,
          logs,
          dayTotal: logs.reduce((s, l) => s + l.hours, 0),
        }))
    : [];

  // OT Hours — one row per user per day where hours worked exceed the
  // shift-hours threshold. Built straight off byUserDaily (already grouped
  // by user → date → logs from runReport), so it always reflects the same
  // From/To period as the other tabs with no extra fetch.
  const otDailyRows = reportData
    ? Object.entries(reportData.byUserDaily).flatMap(([userId, byDate]) => {
        const u = users.find((w) => w.id === userId);
        return Object.entries(byDate)
          .map(([date, logs]) => {
            const worked = logs.reduce((s, l) => s + l.hours, 0);
            const ot = Math.round((worked - shiftHours) * 100) / 100;
            return {
              userId, date, worked,
              empId: u?.empId || '—',
              userName: u?.name || 'Unknown',
              department: u?.department || '—',
              role: u?.role || '—',
              otHours: ot,
            };
          })
          .filter((r) => r.otHours > 0);
      }).sort((a, b) => a.date.localeCompare(b.date))
    : [];

  // Per-user summary — one row per user, so 100 users × 30 days collapses
  // to 100 rows instead of up to 3000. Sorted by total OT (worst first);
  // clicking a row drills into that user's day-by-day OT (otDailyRows above).
  const otUserSummary = (() => {
    const byUser = {};
    otDailyRows.forEach((r) => {
      if (!byUser[r.userId]) {
        byUser[r.userId] = {
          userId: r.userId, empId: r.empId, userName: r.userName,
          department: r.department, role: r.role,
          totalOt: 0, otDays: 0, maxOt: 0,
        };
      }
      const u = byUser[r.userId];
      u.totalOt += r.otHours;
      u.otDays  += 1;
      if (r.otHours > u.maxOt) u.maxOt = r.otHours;
    });
    return Object.values(byUser)
      .map((u) => ({ ...u, totalOt: Math.round(u.totalOt * 100) / 100, avgOt: Math.round((u.totalOt / u.otDays) * 100) / 100 }))
      .sort((a, b) => b.totalOt - a.totalOt);
  })();

  const visibleOtUserSummary = otSearch.trim()
    ? otUserSummary.filter(r =>
        r.userName.toLowerCase().includes(otSearch.toLowerCase()) ||
        String(r.empId || '').includes(otSearch.trim())
      )
    : otUserSummary;

  const otSelectedUser = otUserSummary.find(u => u.userId === otSelectedId) || null;
  const selectedUserOtDaily = otSelectedId
    ? otDailyRows.filter(r => r.userId === otSelectedId)
    : [];

  const HEALTH_FILTERS = ['All', 'On Track', 'Near Completion', 'Over Budget', 'Completed', 'No Budget Set'];
  const filteredOvProjects = ovFilter === 'All' ? ovProjects : ovProjects.filter(r => r.health === ovFilter);
  const filteredOvTasks    = ovFilter === 'All' ? ovTasks    : ovTasks.filter(r => r.health === ovFilter);

  const exportCSV = () => {
    let csv = '';
    let filename = '';

    if (activeTab === 'overview') {
      if (ovView === 'projects') {
        filename = `Overview_Projects_${localDateStr()}.csv`;
        csv = 'Project,Client Code,Status,Allotted Hrs,Spent Hrs,Remaining Hrs,Health\n';
        filteredOvProjects.forEach((r) => {
          csv += `"${r.project}","${r.client_code}","${r.status}",${parseFloat(r.allotted).toFixed(1)},${parseFloat(r.spent).toFixed(1)},${parseFloat(r.remaining).toFixed(1)},"${r.health}"\n`;
        });
      } else {
        filename = `Overview_Tasks_${localDateStr()}.csv`;
        csv = 'Project,Client Code,Task,Status,Allotted Hrs,Spent Hrs,Remaining Hrs,Health\n';
        filteredOvTasks.forEach((r) => {
          csv += `"${r.project}","${r.client_code}","${r.task}","${r.task_status}",${parseFloat(r.allotted).toFixed(1)},${parseFloat(r.spent).toFixed(1)},${parseFloat(r.remaining).toFixed(1)},"${r.health}"\n`;
        });
      }
    } else if (activeTab === 'userHours') {
      if (!reportData) return;
      if (uhSelectedId && selectedUserDailyEntries.length) {
        // Daily drill-down CSV
        filename = `DailyLog_${uhSelectedUser?.userName || uhSelectedId}_${from}_to_${to}.csv`;
        csv = `User,${uhSelectedUser?.userName || uhSelectedId}\nEmp ID,${uhSelectedUser?.empId || '—'}\nDepartment,${uhSelectedUser?.department || '—'}\nPeriod,${from} to ${to}\n\n`;
        csv += 'Date,Project,Client Code,Task,Hours,Notes\n';
        selectedUserDailyEntries.forEach(({ date, logs }) => {
          logs.forEach(l => {
            csv += `${date},"${l.projectName}","${l.clientCode}","${l.taskName}",${l.hours.toFixed(2)},"${l.notes}"\n`;
          });
        });
        csv += `\nTotal Hours,${selectedUserDailyEntries.reduce((s, d) => s + d.dayTotal, 0).toFixed(2)}\n`;
      } else {
        filename = `UserHours_${from}_to_${to}.csv`;
        csv = 'Emp ID,User Name,Department,Role,Total Hours,Log Entries\n';
        visibleUserRows.forEach((row) => { csv += `"${row.empId}","${row.userName}","${row.department}","${row.role}",${row.totalHours.toFixed(2)},${row.entryCount}\n`; });
      }
    } else if (activeTab === 'projProgress') {
      if (!reportData) return;
      filename = `ProjectProgress_${from}.csv`;
      filename = `ProjectProgress_${from}_to_${to}.csv`;
      csv = `Period,${from} to ${to}\n\n`;
      csv += 'Project,Client Code,Status,Tasks,Done,Est Hrs,Spent in Period (Hrs),Total Spent (Hrs),Progress %,Health\n';
      ppSortedRows.forEach((row) => { csv += `"${row.name}","${row.clientCode}","${row.status}",${row.taskCount},${row.doneCount},${row.estimatedHrs.toFixed(1)},${row.periodHrs.toFixed(1)},${row.spentHrs.toFixed(1)},${row.progressPct.toFixed(1)},${row.flag}\n`; });
      csv += `\nTotal Hours in Period,${visibleProjPeriodTotal.toFixed(1)}\n`;
    } else if (activeTab === 'otHours') {
      if (otSelectedId && selectedUserOtDaily.length) {
        filename = `OTHours_${otSelectedUser?.userName || otSelectedId}_${from}_to_${to}.csv`;
        csv = `User,${otSelectedUser?.userName || otSelectedId}\nEmp ID,${otSelectedUser?.empId || '—'}\nDepartment,${otSelectedUser?.department || '—'}\nShift Hours,${shiftHours}\nPeriod,${from} to ${to}\n\n`;
        csv += 'Date,Hours Worked,Shift Hours,OT Hours\n';
        selectedUserOtDaily.forEach((row) => { csv += `${row.date},${row.worked.toFixed(2)},${shiftHours},${row.otHours.toFixed(2)}\n`; });
        csv += `\nTotal OT Hours,${selectedUserOtDaily.reduce((s, r) => s + r.otHours, 0).toFixed(2)}\n`;
      } else {
        filename = `OTHours_Summary_${from}_to_${to}.csv`;
        csv = `Shift Hours,${shiftHours}\nPeriod,${from} to ${to}\n\n`;
        csv += 'Emp ID,User Name,Department,Role,OT Days,Total OT Hours,Avg OT/Day,Max OT in a Day\n';
        visibleOtUserSummary.forEach((row) => { csv += `"${row.empId}","${row.userName}","${row.department}","${row.role}",${row.otDays},${row.totalOt.toFixed(2)},${row.avgOt.toFixed(2)},${row.maxOt.toFixed(2)}\n`; });
        csv += `\nTotal OT Hours (all users),${visibleOtUserSummary.reduce((s, r) => s + r.totalOt, 0).toFixed(2)}\n`;
      }
    } else if (activeTab === 'dayReport') {
      filename = `DayReport_${dayView === 'team' ? 'Team' : 'Department'}_${dayDate}.csv`;
      csv = `Day,${dayDate}${dayReport.off ? ' (weekly off)' : ''}\nView,${dayView === 'team' ? 'Team' : 'Department'}\n\n`;
      csv += `${dayView === 'team' ? 'Team' : 'Department'},Emp ID,Name,Hours,Projects / Tasks\n`;
      dayGroups.forEach((g) => g.members.forEach((m) => {
        csv += `${csvEscape(g.label)},${csvEscape(m.user.empId || '')},${csvEscape(m.user.name)},${m.hours.toFixed(2)},${csvEscape(m.items.map(([n, h]) => `${n} (${h.toFixed(1)}h)`).join('; '))}\n`;
      }));
      csv += `\nPeople,${dayReport.total.count}\nLogged,${dayReport.total.logged}\nNot logged,${dayReport.total.notLogged}\nTotal hours,${dayReport.total.hours.toFixed(2)}\n`;
    } else {
      if (!reportData) return;
      filename = `OverBudgetTasks_${from}.csv`;
      csv = 'Task Name,Project,Client Code,Est Hrs,Spent Hrs,Over By\n';
      reportData.overRows.forEach((row) => { csv += `"${row.taskName}","${row.projectName}","${row.clientCode}",${row.estimatedHrs.toFixed(1)},${row.spentHrs.toFixed(1)},${row.overBy.toFixed(2)}\n`; });
    }

    const blob = new Blob([csv], { type: 'text/csv' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = filename;
    a.click();
  };

  const exportDayPdf = () => {
    const stat = (g) => [g.label.replace(/'s team$/, ''), g.count, g.logged, g.notLogged, `${g.total.toFixed(1)}h`, `${g.avg.toFixed(1)}h`];
    const t = dayReport.total;
    const totalRow = ['Total', t.count, t.logged, t.notLogged, `${t.hours.toFixed(1)}h`, `${t.avg.toFixed(1)}h`];
    const dayLabel = new Date(`${dayDate}T00:00:00`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
    const blob = buildDayReportPdf({
      dateLabel: dayReport.off ? `${dayLabel} (weekly off)` : dayLabel,
      generated: new Date().toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' }),
      total: t,
      sections: [
        { title: 'Department wise', first: 'DEPARTMENT', rows: dayReport.dept.map(stat), total: totalRow },
        { title: 'Team wise', first: 'TEAM LEAD', rows: dayReport.team.map(stat), total: totalRow },
      ],
      note: 'Active users only, admins not counted. On weekly offs nobody is counted as not logged.',
    });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = `DayReport_${dayDate}.pdf`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 1000);
  };

  const TABS = [
    { id: 'overview',     label: 'Overview' },
    { id: 'userHours',    label: 'Hours by User' },
    { id: 'projProgress', label: 'Project Progress' },
    { id: 'dayReport',    label: 'Day Report' },
    { id: 'overBudget',   label: 'Over-Budget Tasks' },
    { id: 'otHours',      label: 'OT Hours' },
  ];

  return (
    <>
      <div className="page-header flex justify-between items-center">
        <div><h2>Reports</h2><p>Analyse time utilisation and project health</p></div>
      </div>

      {activeTab !== 'overview' && activeTab !== 'projProgress' && activeTab !== 'dayReport' && (
        <div className="panel" style={{ marginBottom: 16 }}>
          <div className="panel-body" style={{ display: 'flex', alignItems: 'center', gap: 16, flexWrap: 'wrap' }}>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <label>From</label>
              <input type="date" className="form-control" value={from} onClick={(e) => e.target.showPicker?.()} onChange={(e) => setFrom(e.target.value)} style={{ width: 155 }} />
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <label>To</label>
              <input type="date" className="form-control" value={to} onClick={(e) => e.target.showPicker?.()} onChange={(e) => setTo(e.target.value)} style={{ width: 155 }} />
            </div>
            <button className="btn btn-primary" onClick={runReport}>Run Report</button>
          </div>
        </div>
      )}

      <div className="panel">
        <div className="report-tabbar" style={{ display: 'flex', borderBottom: '1px solid var(--border)', padding: '0 8px', justifyContent: 'space-between', alignItems: 'center' }}>
          <div className="report-tabs" style={{ display: 'flex' }}>
            {TABS.map((tab) => (
              <button key={tab.id} onClick={() => setActiveTab(tab.id)}
                style={{ padding: '12px 18px', background: 'none', border: 'none', fontFamily: 'var(--font-display)', fontSize: 13, fontWeight: 600,
                         color: activeTab === tab.id ? 'var(--accent2)' : 'var(--muted)',
                         borderBottom: activeTab === tab.id ? '2px solid var(--accent)' : '2px solid transparent', cursor: 'pointer' }}>
                {tab.label}
              </button>
            ))}
          </div>
          <div style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
            <button className="btn btn-sm" style={{ margin: '4px 4px', background: '#0f2a1a', color: '#34d399', border: '1px solid #1a4a2a', fontSize: 12 }} onClick={exportCSV}>
              ↓ Export CSV
            </button>
            {activeTab === 'dayReport' ? (
              <button className="btn btn-sm" style={{ margin: '4px 8px 4px 0', background: '#2a1414', color: '#f87171', border: '1px solid #4a1a1a', fontSize: 12 }} onClick={exportDayPdf}>
                ↓ Export PDF
              </button>
            ) : null}
          </div>
        </div>

        {/* ── Overview tab ── */}
        {activeTab === 'overview' && (
          <div style={{ padding: 16 }}>
            <div style={{ display: 'flex', gap: 12, marginBottom: 14, flexWrap: 'wrap', alignItems: 'center' }}>
              <div style={{ display: 'flex', background: 'var(--surface2)', borderRadius: 6, padding: 2, gap: 2 }}>
                {[{ id:'projects', label:'Projects' }, { id:'tasks', label:'Tasks' }].map(v => (
                  <button key={v.id} onClick={() => setOvView(v.id)}
                    style={{ padding: '5px 14px', borderRadius: 5, border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 600,
                             background: ovView === v.id ? 'var(--accent)' : 'transparent',
                             color: ovView === v.id ? '#fff' : 'var(--muted)' }}>
                    {v.label}
                  </button>
                ))}
              </div>
              <select className="form-control" value={ovFilter} onChange={(e) => setOvFilter(e.target.value)} style={{ width: 'auto', minWidth: 160 }}>
                {HEALTH_FILTERS.map(f => <option key={f} value={f}>{f}</option>)}
              </select>
              <button className="btn btn-sm btn-secondary" onClick={loadOverview} style={{ fontSize: 12 }}>↻ Refresh</button>
              <span style={{ fontSize: 11, color: 'var(--muted)', marginLeft: 'auto' }}>
                {ovView === 'projects' ? filteredOvProjects.length : filteredOvTasks.length} rows
              </span>
            </div>
            {ovLoading ? (
              <div className="empty-state"><p>Loading overview data…</p></div>
            ) : ovView === 'projects' ? (
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Project</th><th>Client Code</th><th style={{ textAlign:'right' }}>Allotted</th><th style={{ textAlign:'right' }}>Spent</th><th style={{ textAlign:'right' }}>Remaining</th><th>Status</th><th>Health</th></tr></thead>
                  <tbody>
                    {filteredOvProjects.length ? filteredOvProjects.map((r, i) => {
                      const rem = parseFloat(r.remaining);
                      return (
                        <tr key={i}>
                          <td><strong>{r.project}</strong></td>
                          <td style={{ fontFamily:'var(--font-mono)', fontSize:12 }}>{r.client_code}</td>
                          <td style={{ fontFamily:'var(--font-mono)', textAlign:'right' }}>{parseFloat(r.allotted).toFixed(1)}</td>
                          <td style={{ fontFamily:'var(--font-mono)', textAlign:'right' }}>{parseFloat(r.spent).toFixed(1)}</td>
                          <td style={{ fontFamily:'var(--font-mono)', textAlign:'right', color: rem < 0 ? 'var(--red)' : 'inherit', fontWeight: rem < 0 ? 700 : 400 }}>{rem.toFixed(1)}</td>
                          <td><Badge label={r.status} type={statusMap[r.status] || 'gray'} /></td>
                          <td><HealthBadge health={r.health} /></td>
                        </tr>
                      );
                    }) : <tr><td colSpan={7}><div className="empty-state"><p>No projects match the selected filter.</p></div></td></tr>}
                  </tbody>
                </table>
              </div>
            ) : (
              <div className="table-wrap">
                <table>
                  <thead><tr><th>Project</th><th>Client Code</th><th>Task</th><th style={{ textAlign:'right' }}>Allotted</th><th style={{ textAlign:'right' }}>Spent</th><th style={{ textAlign:'right' }}>Remaining</th><th>Status</th><th>Health</th></tr></thead>
                  <tbody>
                    {filteredOvTasks.length ? filteredOvTasks.map((r, i) => {
                      const rem = parseFloat(r.remaining);
                      return (
                        <tr key={i}>
                          <td>{r.project}</td>
                          <td style={{ fontFamily:'var(--font-mono)', fontSize:12 }}>{r.client_code}</td>
                          <td><strong>{r.task}</strong></td>
                          <td style={{ fontFamily:'var(--font-mono)', textAlign:'right' }}>{parseFloat(r.allotted).toFixed(1)}</td>
                          <td style={{ fontFamily:'var(--font-mono)', textAlign:'right' }}>{parseFloat(r.spent).toFixed(1)}</td>
                          <td style={{ fontFamily:'var(--font-mono)', textAlign:'right', color: rem < 0 ? 'var(--red)' : 'inherit', fontWeight: rem < 0 ? 700 : 400 }}>{rem.toFixed(1)}</td>
                          <td><Badge label={r.task_status} type={statusMap[r.task_status] || 'gray'} /></td>
                          <td><HealthBadge health={r.health} /></td>
                        </tr>
                      );
                    }) : <tr><td colSpan={8}><div className="empty-state"><p>No tasks match the selected filter.</p></div></td></tr>}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* ── Hours by User tab ── */}
        {activeTab === 'userHours' && (
          <div style={{ minHeight: 300, padding: 18 }}>
            {/* User search bar */}
            <div style={{ display: 'flex', gap: 12, marginBottom: 16, flexWrap: 'wrap', alignItems: 'flex-start' }}>
              {/* Search input + dropdown */}
              <div style={{ position: 'relative', minWidth: 260 }}>
                <div style={{ display: 'flex', alignItems: 'center', background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: 6, padding: '0 10px', gap: 6 }}>
                  <svg viewBox="0 0 24 24" width={14} height={14} fill="none" stroke="var(--muted)" strokeWidth="2"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.35-4.35"/></svg>
                  <input
                    type="text"
                    placeholder="Search by name or Emp ID…"
                    value={uhSearch}
                    onChange={e => { setUhSearch(e.target.value); setUhShowDrop(true); setUhSelectedId(''); }}
                    onFocus={() => setUhShowDrop(true)}
                    onBlur={() => setTimeout(() => setUhShowDrop(false), 180)}
                    style={{ background: 'none', border: 'none', outline: 'none', padding: '7px 0', fontSize: 13, color: 'var(--text)', width: '100%' }}
                  />
                  {(uhSearch || uhSelectedId) && (
                    <button onClick={() => { setUhSearch(''); setUhSelectedId(''); setUhShowDrop(false); }}
                      style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--muted)', padding: 0, lineHeight:1 }}>✕</button>
                  )}
                </div>
                {uhShowDrop && uhSearch.trim() && (
                  <div style={{ position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 100, background: 'var(--surface)', border: '1px solid var(--border)', borderRadius: 6, boxShadow: '0 4px 16px rgba(0,0,0,.35)', maxHeight: 220, overflowY: 'auto', marginTop: 2 }}>
                    {uhUserMatches.length === 0 ? (
                      <div style={{ padding: '10px 14px', color: 'var(--muted)', fontSize: 13 }}>No users found</div>
                    ) : uhUserMatches.map(u => (
                      <div key={u.id}
                        onMouseDown={() => { setUhSelectedId(u.id); setUhSearch(u.name); setUhShowDrop(false); }}
                        style={{ padding: '9px 14px', cursor: 'pointer', fontSize: 13, display: 'flex', gap: 10, alignItems: 'center',
                                 background: uhSelectedId === u.id ? 'var(--surface2)' : 'transparent' }}
                        onMouseEnter={e => e.currentTarget.style.background = 'var(--surface2)'}
                        onMouseLeave={e => e.currentTarget.style.background = uhSelectedId === u.id ? 'var(--surface2)' : 'transparent'}>
                        <span style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--muted)', minWidth: 40 }}>{u.empId || '—'}</span>
                        <span style={{ fontWeight: 600 }}>{u.name}</span>
                        <span style={{ fontSize: 11, color: 'var(--muted)', marginLeft: 'auto' }}>{u.department || ''}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              {/* Selected user chip */}
              {uhSelectedUser && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '6px 12px', background: 'var(--surface2)', borderRadius: 20, border: '1px solid var(--border)', fontSize: 12 }}>
                  <span style={{ fontFamily: 'var(--font-mono)', color: 'var(--muted)' }}>{uhSelectedUser.empId}</span>
                  <strong>{uhSelectedUser.name}</strong>
                  <span style={{ color: 'var(--muted)' }}>· {uhSelectedUser.department}</span>
                </div>
              )}

              {uhSelectedId && (
                <button className="btn btn-sm btn-secondary" onClick={() => { setUhSelectedId(''); setUhSearch(''); }}
                  style={{ fontSize: 12 }}>← All Users</button>
              )}
            </div>

            {reportData ? (
              uhSelectedId && selectedUserDailyEntries.length > 0 ? (
                /* ── Daily drill-down for selected user ── */
                <>
                  <div style={{ marginBottom: 12, padding: '10px 14px', background: 'var(--surface2)', borderRadius: 8, display: 'flex', gap: 24, flexWrap: 'wrap', fontSize: 13 }}>
                    <span><span style={{ color: 'var(--muted)' }}>User: </span><strong>{uhSelectedUser?.name}</strong></span>
                    <span><span style={{ color: 'var(--muted)' }}>Emp ID: </span><span style={{ fontFamily: 'var(--font-mono)' }}>{uhSelectedUser?.empId || '—'}</span></span>
                    <span><span style={{ color: 'var(--muted)' }}>Period: </span><span style={{ fontFamily: 'var(--font-mono)' }}>{from} → {to}</span></span>
                    <span><span style={{ color: 'var(--muted)' }}>Total: </span><strong style={{ color: 'var(--accent2)' }}>{selectedUserDailyEntries.reduce((s, d) => s + d.dayTotal, 0).toFixed(2)}h</strong></span>
                    <span><span style={{ color: 'var(--muted)' }}>Days worked: </span><strong>{selectedUserDailyEntries.length}</strong></span>
                  </div>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Date</th>
                          <th>Project</th>
                          <th>Client Code</th>
                          <th>Task</th>
                          <th style={{ textAlign: 'right' }}>Hours</th>
                          <th>Notes</th>
                        </tr>
                      </thead>
                      <tbody>
                        {selectedUserDailyEntries.map(({ date, logs, dayTotal }) => (
                          <>
                            {logs.map((l, li) => (
                              <tr key={`${date}-${li}`}>
                                {li === 0 ? (
                                  <td rowSpan={logs.length} style={{ verticalAlign: 'middle', fontFamily: 'var(--font-mono)', fontWeight: 700, fontSize: 12, background: 'var(--surface2)', borderRight: '1px solid var(--border)', whiteSpace: 'nowrap' }}>
                                    {fmtDate(date)}
                                  </td>
                                ) : null}
                                <td>{l.projectName}</td>
                                <td style={{ fontFamily: 'var(--font-mono)', fontSize: 11, color: 'var(--muted)' }}>{l.clientCode}</td>
                                <td><strong>{l.taskName}</strong></td>
                                <td style={{ fontFamily: 'var(--font-mono)', textAlign: 'right' }}>{l.hours.toFixed(2)}h</td>
                                <td style={{ color: 'var(--muted)', fontSize: 12 }}>{l.notes}</td>
                              </tr>
                            ))}
                            <tr style={{ background: 'rgba(99,102,241,.06)' }}>
                              <td colSpan={3} style={{ textAlign: 'right', fontWeight: 700, fontSize: 12, color: 'var(--muted)', paddingRight: 8 }}>Day Total</td>
                              <td style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, textAlign: 'right', color: 'var(--accent2)' }}>{dayTotal.toFixed(2)}h</td>
                              <td />
                            </tr>
                          </>
                        ))}
                        <tr style={{ background: 'var(--surface2)' }}>
                          <td colSpan={3} style={{ fontWeight: 700, fontFamily: 'var(--font-mono)' }}>GRAND TOTAL</td>
                          <td style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, textAlign: 'right', color: 'var(--accent2)' }}>
                            {selectedUserDailyEntries.reduce((s, d) => s + d.dayTotal, 0).toFixed(2)}h
                          </td>
                          <td />
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </>
              ) : (
                /* ── Summary table (all / filtered users) ── */
                <>
                  <div style={{ padding: '0 0 10px', fontSize: 11, color: 'var(--muted)', fontFamily: 'var(--font-mono)' }}>
                    Period: {from} to {to} | Total: {reportData.totalHrsAll.toFixed(2)}h across {visibleUserRows.length} user(s)
                    {uhSearch.trim() && !uhSelectedId ? <span style={{ marginLeft: 8, color: 'var(--amber)' }}>· filtered by "{uhSearch}"</span> : null}
                  </div>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr><th>Emp ID</th><th>User Name</th><th>Department</th><th>Role</th><th>Total Hours</th><th>Days Worked</th><th>Action</th></tr>
                      </thead>
                      <tbody>
                        {visibleUserRows.length ? visibleUserRows.map((row, index) => (
                          <tr key={index}>
                            <td style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>{row.empId}</td>
                            <td><strong>{row.userName}</strong></td>
                            <td>{row.department}</td>
                            <td><Badge label={row.role} type={statusMap[row.role] || 'gray'} /></td>
                            <td style={{ fontFamily: 'var(--font-mono)' }}>{row.totalHours.toFixed(2)}h</td>
                            <td style={{ fontFamily: 'var(--font-mono)' }}>
                              {reportData.byUserDaily[row.userId] ? Object.keys(reportData.byUserDaily[row.userId]).length : 0}
                            </td>
                            <td>
                              <button className="btn btn-sm btn-secondary" style={{ fontSize: 11 }}
                                onClick={() => { setUhSelectedId(row.userId); setUhSearch(row.userName); }}>
                                View Daily
                              </button>
                            </td>
                          </tr>
                        )) : (
                          <tr><td colSpan={7}><div className="empty-state"><p>{uhSearch ? 'No users match your search.' : 'No time logs in this date range.'}</p></div></td></tr>
                        )}
                        {visibleUserRows.length > 0 && (
                          <tr style={{ background: 'var(--surface2)' }}>
                            <td colSpan={4} style={{ fontWeight: 700, fontFamily: 'var(--font-mono)' }}>TOTAL</td>
                            <td style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, color: 'var(--accent2)' }}>{visibleUserRows.reduce((s, r) => s + r.totalHours, 0).toFixed(2)}h</td>
                            <td colSpan={2} />
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </>
              )
            ) : <div className="empty-state"><p>Run the report to display results.</p></div>}
          </div>
        )}

        {/* ── Project Progress tab ── */}
        {activeTab === 'projProgress' && (
          <div style={{ minHeight: 300, padding: 18 }}>
            {/* Filter bar: period (left) + search (right) */}
            <div style={{ display: 'flex', gap: 12, marginBottom: 14, flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span style={{ fontSize: 12, color: 'var(--muted)', fontWeight: 600 }}>Period</span>
                <select className="form-control" value={ppRange} onChange={(e) => setPpRange(e.target.value)} style={{ width: 190 }}>
                  {ppRangeOptions.map((o) => <option key={o.id} value={o.id}>{o.label}</option>)}
                </select>
                {ppRange === 'custom' ? (
                  <>
                    <input type="date" className="form-control" value={from} onClick={(e) => e.target.showPicker?.()} onChange={(e) => setFrom(e.target.value)} style={{ width: 145 }} />
                    <span style={{ color: 'var(--muted)' }}>→</span>
                    <input type="date" className="form-control" value={to} onClick={(e) => e.target.showPicker?.()} onChange={(e) => setTo(e.target.value)} style={{ width: 145 }} />
                  </>
                ) : (
                  <span style={{ fontSize: 12, color: 'var(--muted)', fontFamily: 'var(--font-mono)' }}>{from} → {to}</span>
                )}
                {dateRangeInvalid && <span style={{ fontSize: 12, color: 'var(--red)' }}>"From" is after "To"</span>}
              </div>
              <div style={{ display: 'flex', alignItems: 'center', background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: 6, padding: '0 10px', gap: 6, minWidth: 260 }}>
                <svg viewBox="0 0 24 24" width={14} height={14} fill="none" stroke="var(--muted)" strokeWidth="2"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.35-4.35"/></svg>
                <input type="text" placeholder="Search project or client code…" value={ppSearch} onChange={(e) => setPpSearch(e.target.value)}
                  style={{ background: 'none', border: 'none', outline: 'none', padding: '8px 0', fontSize: 13, color: 'var(--text)', width: '100%' }} />
                {ppSearch && <button onClick={() => setPpSearch('')} style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--muted)', padding: 0, lineHeight: 1 }}>✕</button>}
              </div>
            </div>

            {reportData ? (
              <>
                {/* Over Budget / At Risk summary cards (compact) */}
                <div className="pp-summary-grid" style={{ marginBottom: 14 }}>
                  {[
                    { label: 'Over Budget', flag: 'Over',    count: ppOverCount, clr: 'var(--red)',   sub: 'all-time hours above estimate' },
                    { label: 'At Risk',     flag: 'At Risk', count: ppRiskCount, clr: 'var(--amber)', sub: 'above 80% of estimate' },
                  ].map((c) => (
                    <div key={c.label} className="stat-card"
                      onClick={() => setPpHealth((cur) => (cur === c.flag ? null : c.flag))}
                      title={ppHealth === c.flag ? 'Click to show all projects' : `Click to show only ${c.label} projects`}
                      style={{ display: 'flex', alignItems: 'center', gap: 14, padding: '10px 16px', minHeight: 0, cursor: 'pointer', outline: ppHealth === c.flag ? `2px solid ${c.clr}` : 'none', outlineOffset: -2 }}>
                      <div className="value" style={{ fontSize: 26, lineHeight: 1, margin: 0, color: c.count ? c.clr : undefined }}>{c.count}</div>
                      <div>
                        <div className="label" style={{ margin: 0 }}>{c.label}</div>
                        <div className="sub" style={{ margin: 0 }}>{ppHealth === c.flag ? 'Filtering — click to clear' : c.sub}</div>
                      </div>
                    </div>
                  ))}
                </div>

                <div className="table-wrap-sticky" style={{ maxHeight: '68vh' }}>
                  <table>
                    <thead>
                      <tr>
                        {[
                          ['name', 'Project'], ['clientCode', 'Client Code'], ['status', 'Status'], ['taskCount', 'Tasks'], ['doneCount', 'Done'],
                          ['estimatedHrs', 'Est. Hrs'], ['periodHrs', 'Spent in Period'], ['spentHrs', 'Total Spent'], ['progressPct', 'Progress %'], ['flag', 'Health'],
                        ].map(([key, label]) => (
                          <th key={key} onClick={() => toggleProjSort(key)} style={{ cursor: 'pointer', userSelect: 'none', whiteSpace: 'nowrap' }}>
                            {label}{ppSort.key === key ? (ppSort.dir === 'asc' ? ' ▲' : ' ▼') : ''}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {ppSortedRows.length ? ppSortedRows.map((row) => {
                        const barW = Math.min(row.progressPct, 100);
                        const barClr = row.progressPct > 100 ? 'var(--red)' : row.progressPct > 80 ? 'var(--amber)' : 'var(--green)';
                        const isOpen = ppExpanded === row.id;
                        const userList = Object.entries(row.breakdown.users).sort((a, b) => b[1] - a[1]);
                        const taskList = Object.entries(row.breakdown.tasks).sort((a, b) => b[1] - a[1]);
                        return (
                          <Fragment key={row.id}>
                            <tr onClick={() => setPpExpanded(isOpen ? null : row.id)} style={{ cursor: 'pointer' }} title="Click to see who logged hours in this period">
                              <td><strong>{isOpen ? '▾' : '▸'} {row.name}</strong></td>
                              <td style={{ fontFamily:'var(--font-mono)', fontSize:12 }}>{row.clientCode}</td>
                              <td><Badge label={row.status} type={statusMap[row.status] || 'gray'} /></td>
                              <td style={{ fontFamily:'var(--font-mono)' }}>{row.taskCount}</td>
                              <td style={{ fontFamily:'var(--font-mono)' }}>{row.doneCount}</td>
                              <td style={{ fontFamily:'var(--font-mono)' }}>{row.estimatedHrs.toFixed(1)}h</td>
                              <td style={{ fontFamily:'var(--font-mono)', fontWeight: row.periodHrs > 0 ? 700 : 400, color: row.periodHrs > 0 ? 'var(--accent)' : 'var(--muted)' }}>{row.periodHrs > 0 ? `${row.periodHrs.toFixed(1)}h` : '—'}</td>
                              <td style={{ fontFamily:'var(--font-mono)' }}>{row.spentHrs.toFixed(1)}h</td>
                              <td><div style={{ display:'flex', alignItems:'center', gap:8 }}><div className="progress" style={{ width:80, flexShrink:0 }}><div className="progress-bar" style={{ width:`${barW}%`, background:barClr }} /></div><span style={{ fontFamily:'var(--font-mono)', fontSize:12 }}>{row.progressPct.toFixed(1)}%</span></div></td>
                              <td><span style={{ fontSize:12, fontWeight:700, color:row.flagClr }}>{row.flag}</span></td>
                            </tr>
                            {isOpen && (
                              <tr style={{ background: 'var(--surface2)' }}>
                                <td colSpan={10} style={{ padding: '12px 18px' }}>
                                  {row.periodHrs > 0 ? (
                                    <div style={{ display: 'flex', gap: 40, flexWrap: 'wrap' }}>
                                      <div style={{ minWidth: 260 }}>
                                        <div style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 700, marginBottom: 6, textTransform: 'uppercase' }}>By user</div>
                                        {userList.map(([n, h]) => (
                                          <div key={n} style={{ display: 'flex', justifyContent: 'space-between', gap: 24, fontSize: 13, padding: '2px 0' }}><span>{n}</span><span style={{ fontFamily: 'var(--font-mono)' }}>{h.toFixed(1)}h</span></div>
                                        ))}
                                      </div>
                                      <div className="pp-tasks">
                                        <div style={{ fontSize: 11, color: 'var(--muted)', fontWeight: 700, marginBottom: 6, textTransform: 'uppercase' }}>By task (click for users)</div>
                                        {taskList.map(([n, h]) => {
                                          const key = `${row.id}|${n}`;
                                          const shown = ppOpenTask === key;
                                          return (
                                            <div key={n}>
                                              <button type="button" className="pp-task" aria-expanded={shown} onClick={() => setPpOpenTask(shown ? null : key)}>
                                                <span>{shown ? '▾' : '▸'} {n}</span><span className="pp-hrs">{h.toFixed(1)}h</span>
                                              </button>
                                              {shown ? (
                                                <div className="pp-task-users">
                                                  {Object.entries(row.breakdown.taskUsers[n] || {}).sort((a, b) => b[1] - a[1]).map(([name, hours]) => (
                                                    <div key={name}><span>{name}</span><span className="pp-hrs">{hours.toFixed(1)}h</span></div>
                                                  ))}
                                                </div>
                                              ) : null}
                                            </div>
                                          );
                                        })}
                                      </div>
                                    </div>
                                  ) : <span style={{ fontSize: 13, color: 'var(--muted)' }}>No hours logged on this project between {from} and {to}.</span>}
                                </td>
                              </tr>
                            )}
                          </Fragment>
                        );
                      }) : <tr><td colSpan={10}><div className="empty-state"><p>{ppHealth ? `No ${ppHealth} projects` : ppSearch.trim() ? 'No projects match your search' : 'No projects found'}</p></div></td></tr>}
                      {ppSortedRows.length > 0 && (
                        <tr style={{ background: 'var(--surface2)' }}>
                          <td colSpan={6}><strong>Total hours in period</strong></td>
                          <td style={{ fontFamily:'var(--font-mono)', fontWeight:700 }}>{visibleProjPeriodTotal.toFixed(1)}h</td>
                          <td colSpan={3}></td>
                        </tr>
                      )}
                    </tbody>
                  </table>
                </div>
              </>
            ) : <div className="empty-state"><p>Loading…</p></div>}
          </div>
        )}

        {/* ── Over-Budget Tasks tab ── */}
        {activeTab === 'overBudget' && (
          <div style={{ minHeight: 300, padding: 18 }}>
            {reportData ? (
              <>
                <div style={{ padding: '0 0 10px', fontSize: 11, color: 'var(--red)', fontFamily: 'var(--font-mono)' }}>{reportData.overRows.length} task(s) have exceeded their estimated hours</div>
                <div className="table-wrap">
                  <table>
                    <thead><tr><th>Task Name</th><th>Project</th><th>Client Code</th><th>Est. Hrs</th><th>Spent Hrs</th><th>Over By (h)</th></tr></thead>
                    <tbody>
                      {reportData.overRows.length ? reportData.overRows.map((row, idx) => (
                        <tr key={idx} style={{ background: 'rgba(239,68,68,.05)' }}><td><strong>{row.taskName}</strong></td><td>{row.projectName}</td><td style={{ fontFamily:'var(--font-mono)', fontSize:12 }}>{row.clientCode}</td><td style={{ fontFamily:'var(--font-mono)' }}>{row.estimatedHrs.toFixed(1)}h</td><td style={{ fontFamily:'var(--font-mono)', color:'var(--red)' }}>{row.spentHrs.toFixed(1)}h</td><td style={{ fontFamily:'var(--font-mono)', fontWeight:700, color:'var(--red)' }}>+{row.overBy.toFixed(2)}h</td></tr>
                      )) : <tr><td colSpan={6}><div className="empty-state"><p>No over-budget tasks</p></div></td></tr>}
                    </tbody>
                  </table>
                </div>
              </>
            ) : <div className="empty-state"><p>Run the report to display results.</p></div>}
          </div>
        )}

        {/* ── Day Report tab ── */}
        {activeTab === 'dayReport' && (
          <div style={{ padding: 16 }}>
            <div className="dr-bar">
              <div className="dr-date">
                <button type="button" className="btn btn-secondary dr-arrow" aria-label="Previous day" onClick={() => shiftDay(-1)}>‹</button>
                <input type="date" className="form-control" value={dayDate} onClick={(e) => e.target.showPicker?.()} onChange={(e) => e.target.value && setDayDate(e.target.value)} />
                <button type="button" className="btn btn-secondary dr-arrow" aria-label="Next day" onClick={() => shiftDay(1)}>›</button>
                {dayDate !== localDateStr() ? <button type="button" className="btn btn-secondary" onClick={() => setDayDate(localDateStr())}>Today</button> : null}
              </div>
              <div style={{ display: 'flex', background: 'var(--surface2)', borderRadius: 6, padding: 2, gap: 2 }}>
                {[{ id: 'dept', label: 'Department' }, { id: 'team', label: 'Team' }].map((v) => (
                  <button key={v.id} type="button" onClick={() => { setDayView(v.id); setDayOpen(null); }}
                    style={{ padding: '6px 18px', borderRadius: 5, border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 600,
                             background: dayView === v.id ? 'var(--accent)' : 'transparent', color: dayView === v.id ? '#fff' : 'var(--muted)' }}>
                    {v.label}
                  </button>
                ))}
              </div>
            </div>
            {dayReport.off ? <div className="dr-note">Weekly off: nobody is counted as “not logged” today.</div> : null}
            <div className="dr-stats">
              <div className="dr-stat"><div className="l">Logged</div><div className="v" style={{ color: 'var(--green)' }}>{dayReport.total.logged} / {dayReport.total.count}</div><div className="s">people who entered logs</div></div>
              <div className="dr-stat"><div className="l">Not logged</div><div className="v" style={{ color: dayReport.total.notLogged ? 'var(--red)' : undefined }}>{dayReport.total.notLogged}</div><div className="s">still to enter hours</div></div>
              <div className="dr-stat"><div className="l">Total hours</div><div className="v">{dayReport.total.hours.toFixed(1)}h</div><div className="s">all groups</div></div>
              <div className="dr-stat dr-stat-avg"><div className="l">Avg per person</div><div className="v">{dayReport.total.avg.toFixed(1)}h</div><div className="s">people who logged</div></div>
            </div>

            <table className="tl-table">
              <thead>
                <tr>
                  <th>{dayView === 'team' ? 'Team' : 'Department'}</th><th>Members</th><th>Logged</th><th>Not logged</th><th>Total hrs</th><th>Avg hrs</th><th>Coverage</th>
                </tr>
              </thead>
              <tbody>
                {dayGroups.length ? dayGroups.map((g) => {
                  const key = `${dayView}|${g.key}`;
                  const isOpen = dayOpen === key;
                  const barClr = g.pct === 100 ? 'var(--green)' : g.pct >= 70 ? 'var(--amber)' : 'var(--red)';
                  return (
                    <Fragment key={key}>
                      <tr onClick={() => setDayOpen(isOpen ? null : key)} style={{ cursor: 'pointer' }} title="Click to see each member">
                        <td><strong>{isOpen ? '▾' : '▸'} {g.label}</strong></td>
                        <td style={{ fontFamily: 'var(--font-mono)' }}>{g.count}</td>
                        <td style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, color: 'var(--green)' }}>{g.logged}</td>
                        <td style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, color: g.notLogged ? 'var(--red)' : 'var(--muted)' }}>{g.notLogged}</td>
                        <td style={{ fontFamily: 'var(--font-mono)', fontWeight: 700 }}>{g.total.toFixed(1)}h</td>
                        <td style={{ fontFamily: 'var(--font-mono)' }}>{g.avg.toFixed(1)}h</td>
                        <td><div style={{ display: 'flex', alignItems: 'center', gap: 8 }}><div className="progress" style={{ width: 80, flexShrink: 0 }}><div className="progress-bar" style={{ width: `${g.pct}%`, background: barClr }} /></div><span style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>{g.pct}%</span></div></td>
                      </tr>
                      {isOpen ? (
                        <tr style={{ background: 'var(--surface2)' }}>
                          <td colSpan={7} style={{ padding: '8px 18px 12px 34px' }}>
                            <div className="dr-people">
                              {g.members.map((m) => (
                                <div key={m.user.id}>
                                  <span className="n">{m.user.name}</span>
                                  <span className="t">{m.items.length ? m.items.map(([n]) => n).join(', ') : (dayReport.off ? 'Weekly off' : 'Not logged')}</span>
                                  <span className="h" style={{ color: dayHrsColor(m.hours) }}>{m.hours.toFixed(1)}h</span>
                                </div>
                              ))}
                            </div>
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  );
                }) : <tr><td colSpan={7}><div className="empty-state"><p>No active members to show</p></div></td></tr>}
                {dayGroups.length > 0 && (
                  <tr style={{ background: 'var(--surface2)' }}>
                    <td><strong>Total</strong></td>
                    <td style={{ fontFamily: 'var(--font-mono)' }}>{dayReport.total.count}</td>
                    <td style={{ fontFamily: 'var(--font-mono)', fontWeight: 700 }}>{dayReport.total.logged}</td>
                    <td style={{ fontFamily: 'var(--font-mono)', fontWeight: 700 }}>{dayReport.total.notLogged}</td>
                    <td style={{ fontFamily: 'var(--font-mono)', fontWeight: 700 }}>{dayReport.total.hours.toFixed(1)}h</td>
                    <td style={{ fontFamily: 'var(--font-mono)' }}>{dayReport.total.avg.toFixed(1)}h</td>
                    <td></td>
                  </tr>
                )}
              </tbody>
            </table>

            <div className="tl-cards">
              {dayGroups.length ? dayGroups.map((g) => {
                const key = `${dayView}|${g.key}`;
                const isOpen = dayOpen === key;
                return (
                  <div key={key} className="m-card">
                    <button type="button" className="m-card-main" aria-expanded={isOpen} onClick={() => setDayOpen(isOpen ? null : key)}>
                      <span className="tl-row"><span className="tl-task">{g.label}</span><span className="tl-hours">{g.total.toFixed(1)}h</span></span>
                      <span className="tl-meta">{g.logged} of {g.count} logged · avg {g.avg.toFixed(1)}h</span>
                      <span className="m-bar"><span className={`m-bar-fill ${g.pct === 100 ? 'm-bar-ok' : g.pct >= 70 ? 'm-bar-risk' : 'm-bar-over'}`} style={{ width: `${g.pct}%` }} /></span>
                    </button>
                    {isOpen ? (
                      <div className="dr-people dr-people-card">
                        {g.members.map((m) => (
                          <div key={m.user.id}>
                            <span className="n">{m.user.name}</span>
                            <span className="h" style={{ color: dayHrsColor(m.hours) }}>{m.hours.toFixed(1)}h</span>
                            <span className="t">{m.items.length ? m.items.map(([n]) => n).join(', ') : (dayReport.off ? 'Weekly off' : 'Not logged')}</span>
                          </div>
                        ))}
                      </div>
                    ) : null}
                  </div>
                );
              }) : <div className="empty-state"><p>No active members to show</p></div>}
            </div>
            <div style={{ fontSize: 12, color: 'var(--muted)', marginTop: 12 }}>Active users only, admins not counted. Under 8h is amber, over {shiftHours}h is blue, 0h is red.</div>
          </div>
        )}

        {/* ── OT Hours tab ── */}
        {activeTab === 'otHours' && (
          <div style={{ minHeight: 300, padding: 18 }}>
            {/* Shift-hours threshold + search */}
            <div style={{ display: 'flex', gap: 16, marginBottom: 16, flexWrap: 'wrap', alignItems: 'center' }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, padding: '8px 12px', background: 'var(--surface2)', borderRadius: 6, border: '1px solid var(--border)' }}>
                <label style={{ fontSize: 12, color: 'var(--muted)', whiteSpace: 'nowrap' }}>Shift Hours (per day)</label>
                <input
                  type="number"
                  min="0"
                  step="0.5"
                  className="form-control"
                  value={shiftHours}
                  onChange={(e) => setShiftHours(parseFloat(e.target.value) || 0)}
                  style={{ width: 80, fontFamily: 'var(--font-mono)', textAlign: 'center' }}
                />
              </div>
              <div style={{ position: 'relative', minWidth: 240 }}>
                <div style={{ display: 'flex', alignItems: 'center', background: 'var(--surface2)', border: '1px solid var(--border)', borderRadius: 6, padding: '0 10px', gap: 6 }}>
                  <svg viewBox="0 0 24 24" width={14} height={14} fill="none" stroke="var(--muted)" strokeWidth="2"><circle cx="11" cy="11" r="7"/><path d="m21 21-4.35-4.35"/></svg>
                  <input
                    type="text"
                    placeholder="Search by name or Emp ID…"
                    value={otSearch}
                    onChange={(e) => { setOtSearch(e.target.value); setOtSelectedId(''); }}
                    style={{ background: 'none', border: 'none', outline: 'none', padding: '7px 0', fontSize: 13, color: 'var(--text)', width: '100%' }}
                  />
                  {(otSearch || otSelectedId) && (
                    <button onClick={() => { setOtSearch(''); setOtSelectedId(''); }}
                      style={{ background: 'none', border: 'none', cursor: 'pointer', color: 'var(--muted)', padding: 0, lineHeight: 1 }}>✕</button>
                  )}
                </div>
              </div>
              {otSelectedId && (
                <button className="btn btn-sm btn-secondary" onClick={() => setOtSelectedId('')} style={{ fontSize: 12 }}>← All Users</button>
              )}
              <span style={{ fontSize: 11, color: 'var(--muted)', marginLeft: 'auto' }}>
                Any day above {shiftHours}h counts as overtime
              </span>
            </div>

            {reportData ? (
              otSelectedId && selectedUserOtDaily.length > 0 ? (
                /* ── Daily drill-down for selected user ── */
                <>
                  <div style={{ marginBottom: 12, padding: '10px 14px', background: 'var(--surface2)', borderRadius: 8, display: 'flex', gap: 24, flexWrap: 'wrap', fontSize: 13 }}>
                    <span><span style={{ color: 'var(--muted)' }}>User: </span><strong>{otSelectedUser?.userName}</strong></span>
                    <span><span style={{ color: 'var(--muted)' }}>Emp ID: </span><span style={{ fontFamily: 'var(--font-mono)' }}>{otSelectedUser?.empId || '—'}</span></span>
                    <span><span style={{ color: 'var(--muted)' }}>Period: </span><span style={{ fontFamily: 'var(--font-mono)' }}>{from} → {to}</span></span>
                    <span><span style={{ color: 'var(--muted)' }}>OT Days: </span><strong>{otSelectedUser?.otDays}</strong></span>
                    <span><span style={{ color: 'var(--muted)' }}>Total OT: </span><strong style={{ color: 'var(--amber)' }}>{otSelectedUser?.totalOt.toFixed(2)}h</strong></span>
                  </div>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Date</th>
                          <th style={{ textAlign: 'right' }}>Hours Worked</th>
                          <th style={{ textAlign: 'right' }}>Shift Hours</th>
                          <th style={{ textAlign: 'right' }}>OT Hours</th>
                        </tr>
                      </thead>
                      <tbody>
                        {selectedUserOtDaily.map((row, idx) => (
                          <tr key={idx} style={{ background: 'rgba(245,158,11,.06)' }}>
                            <td style={{ fontFamily: 'var(--font-mono)', fontSize: 12, whiteSpace: 'nowrap' }}>{fmtDate(row.date)}</td>
                            <td style={{ fontFamily: 'var(--font-mono)', textAlign: 'right' }}>{row.worked.toFixed(2)}h</td>
                            <td style={{ fontFamily: 'var(--font-mono)', textAlign: 'right', color: 'var(--muted)' }}>{shiftHours.toFixed(1)}h</td>
                            <td style={{ fontFamily: 'var(--font-mono)', textAlign: 'right', fontWeight: 700, color: 'var(--amber)' }}>+{row.otHours.toFixed(2)}h</td>
                          </tr>
                        ))}
                        <tr style={{ background: 'var(--surface2)' }}>
                          <td style={{ fontWeight: 700, fontFamily: 'var(--font-mono)' }}>TOTAL</td>
                          <td colSpan={2} />
                          <td style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, textAlign: 'right', color: 'var(--amber)' }}>
                            {selectedUserOtDaily.reduce((s, r) => s + r.otHours, 0).toFixed(2)}h
                          </td>
                        </tr>
                      </tbody>
                    </table>
                  </div>
                </>
              ) : (
                /* ── Per-user summary (default view) ── */
                <>
                  <div style={{ padding: '0 0 10px', fontSize: 11, color: 'var(--amber)', fontFamily: 'var(--font-mono)' }}>
                    {visibleOtUserSummary.length} user{visibleOtUserSummary.length === 1 ? '' : 's'} with overtime between {from} and {to} (above {shiftHours}h/day)
                  </div>
                  <div className="table-wrap">
                    <table>
                      <thead>
                        <tr>
                          <th>Emp ID</th><th>User Name</th><th>Department</th><th>Role</th>
                          <th style={{ textAlign: 'right' }}>OT Days</th>
                          <th style={{ textAlign: 'right' }}>Total OT</th>
                          <th style={{ textAlign: 'right' }}>Avg OT / Day</th>
                          <th style={{ textAlign: 'right' }}>Max OT (single day)</th>
                          <th>Action</th>
                        </tr>
                      </thead>
                      <tbody>
                        {visibleOtUserSummary.length ? visibleOtUserSummary.map((row, idx) => (
                          <tr key={idx} style={{ background: 'rgba(245,158,11,.06)' }}>
                            <td style={{ fontFamily: 'var(--font-mono)', fontSize: 12 }}>{row.empId}</td>
                            <td><strong>{row.userName}</strong></td>
                            <td>{row.department}</td>
                            <td><Badge label={row.role} type={statusMap[row.role] || 'gray'} /></td>
                            <td style={{ fontFamily: 'var(--font-mono)', textAlign: 'right' }}>{row.otDays}</td>
                            <td style={{ fontFamily: 'var(--font-mono)', textAlign: 'right', fontWeight: 700, color: 'var(--amber)' }}>{row.totalOt.toFixed(2)}h</td>
                            <td style={{ fontFamily: 'var(--font-mono)', textAlign: 'right' }}>{row.avgOt.toFixed(2)}h</td>
                            <td style={{ fontFamily: 'var(--font-mono)', textAlign: 'right' }}>{row.maxOt.toFixed(2)}h</td>
                            <td>
                              <button className="btn btn-sm btn-secondary" style={{ fontSize: 11 }}
                                onClick={() => { setOtSelectedId(row.userId); setOtSearch(row.userName); }}>
                                View Daily
                              </button>
                            </td>
                          </tr>
                        )) : (
                          <tr><td colSpan={9}><div className="empty-state"><p>{otSearch ? 'No users match your search.' : `No days exceeded ${shiftHours}h in this date range.`}</p></div></td></tr>
                        )}
                        {visibleOtUserSummary.length > 0 && (
                          <tr style={{ background: 'var(--surface2)' }}>
                            <td colSpan={4} style={{ fontWeight: 700, fontFamily: 'var(--font-mono)' }}>TOTAL</td>
                            <td style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, textAlign: 'right' }}>
                              {visibleOtUserSummary.reduce((s, r) => s + r.otDays, 0)}
                            </td>
                            <td style={{ fontFamily: 'var(--font-mono)', fontWeight: 700, textAlign: 'right', color: 'var(--amber)' }}>
                              {visibleOtUserSummary.reduce((s, r) => s + r.totalOt, 0).toFixed(2)}h
                            </td>
                            <td colSpan={3} />
                          </tr>
                        )}
                      </tbody>
                    </table>
                  </div>
                </>
              )
            ) : <div className="empty-state"><p>Run the report to display results.</p></div>}
          </div>
        )}
      </div>
    </>
  );
}
// TimesheetsPage 

// ─────────────────────────────────────────────────────────────
// ChatPage — 1:1 and group messaging.
//
// Two-pane layout: conversation list (left) + active thread (right),
// the standard chat UI shape. All persistence is server-side via
// /api/chat/*; this component owns only the UI state (which thread
// is open, the message draft, the new-chat/new-group modal).
//
// Live updates arrive through props: `liveMessage`, `liveConversationId`
// (new conversation pushed in), and `liveRead` are passed down from App
// whenever its chat socket listeners fire, since the socket connection
// itself lives at the App level (one connection for the whole session,
// not reopened every time this page mounts). This component reacts to
// those props with effects rather than opening its own socket.
// ─────────────────────────────────────────────────────────────
function ChatPage({ user, users, canCreateGroup, registerRefresh, liveMessage, liveConversationNew, liveRead, onUnreadChange }) {
  const [conversations, setConversations] = useState([]);
  const [loadingList, setLoadingList] = useState(true);
  const [activeId, setActiveId] = useState('');
  const [messages, setMessages] = useState([]);
  const [readUpTo, setReadUpTo] = useState(null);
  const [loadingMessages, setLoadingMessages] = useState(false);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [showNewChat, setShowNewChat] = useState(false);
  const [newChatMode, setNewChatMode] = useState('direct'); // 'direct' | 'group'
  const [newChatSearch, setNewChatSearch] = useState('');
  const [groupName, setGroupName] = useState('');
  const [groupMemberIds, setGroupMemberIds] = useState([]);
  const [creating, setCreating] = useState(false);
  const [convoFilter, setConvoFilter] = useState('');
  const threadEndRef = useRef(null);
  const activeIdRef = useRef('');
  useEffect(() => { activeIdRef.current = activeId; }, [activeId]);

  const loadConversations = useCallback(async () => {
    try {
      const data = await API.fetch('/chat/conversations');
      if (Array.isArray(data)) {
        setConversations(data);
        onUnreadChange?.(data.reduce((s, c) => s + (c.unreadCount || 0), 0));
      }
    } catch (err) {
      console.error('Failed to load conversations:', err);
    } finally {
      setLoadingList(false);
    }
  }, [onUnreadChange]);

  const loadMessages = useCallback(async (conversationId) => {
    if (!conversationId) return;
    setLoadingMessages(true);
    try {
      const data = await API.fetch(`/chat/conversations/${conversationId}/messages`);
      setMessages(data?.messages || []);
      setReadUpTo(data?.readUpTo || null);
      await API.fetch(`/chat/conversations/${conversationId}/read`, { method: 'PATCH' });
      // Reflect the read locally immediately rather than waiting on a refetch.
      setConversations((prev) => prev.map((c) => c.id === conversationId ? { ...c, unreadCount: 0 } : c));
    } catch (err) {
      console.error('Failed to load messages:', err);
    } finally {
      setLoadingMessages(false);
    }
  }, []);

  // Quiet variant of loadMessages — used when someone else's read receipt
  // comes in for the thread that's currently open. Refetches messages +
  // readUpTo (so ticks update) without the loading spinner or re-marking
  // this user's own read state (which is already correct).
  const refreshReadStatus = useCallback(async (conversationId) => {
    if (!conversationId) return;
    try {
      const data = await API.fetch(`/chat/conversations/${conversationId}/messages`);
      setMessages(data?.messages || []);
      setReadUpTo(data?.readUpTo || null);
    } catch (err) {
      console.error('Failed to refresh read status:', err);
    }
  }, []);

  // "Clear chat" — hides history from this user's view only (see
  // DELETE /chat/conversations/:id/messages). The other member(s) are
  // unaffected. Confirms first since it's not reversible from the UI.
  const clearChat = async () => {
    if (!activeId) return;
    if (!window.confirm('Clear this chat? Messages will be removed from your view only — the other person still has them.')) return;
    try {
      await API.fetch(`/chat/conversations/${activeId}/messages`, { method: 'DELETE' });
      setMessages([]);
      setReadUpTo(null);
      loadConversations();
    } catch (err) {
      console.error('Failed to clear chat:', err);
    }
  };

  // Initial load + let App's socket effect call us back to refresh.
  useEffect(() => {
    loadConversations();
    registerRefresh?.(loadConversations);
    return () => registerRefresh?.(null);
  }, [loadConversations, registerRefresh]);

  useEffect(() => {
    // Keep the badge total in sync whenever the list changes for any reason.
    onUnreadChange?.(conversations.reduce((s, c) => s + (c.unreadCount || 0), 0));
  }, [conversations, onUnreadChange]);

  useEffect(() => {
    if (activeId) loadMessages(activeId);
    else { setMessages([]); setReadUpTo(null); }
  }, [activeId, loadMessages]);

  useEffect(() => {
    threadEndRef.current?.scrollIntoView({ behavior: 'smooth', block: 'end' });
  }, [messages]);

  // A message arrived over the socket (see App's chat:message listener).
  useEffect(() => {
    if (!liveMessage) return;
    if (liveMessage.conversationId === activeIdRef.current) {
      setMessages((prev) => {
        if (prev.some((m) => m.id === liveMessage.id)) {
          // Edited/deleted version of a message already shown — replace it.
          return prev.map((m) => m.id === liveMessage.id ? liveMessage : m);
        }
        return [...prev, liveMessage];
      });
      // Already viewing this thread — mark read immediately so the
      // unread count doesn't blip up then back down a moment later.
      API.fetch(`/chat/conversations/${liveMessage.conversationId}/read`, { method: 'PATCH' }).catch(() => {});
    }
    loadConversations();
  }, [liveMessage, loadConversations]);

  // A brand-new conversation was pushed to us (direct chat started, or
  // added to a group) — just refresh the list so it appears.
  useEffect(() => {
    if (liveConversationNew) loadConversations();
  }, [liveConversationNew, loadConversations]);

  // Someone else's read receipt — refreshes the conversation list, and if
  // it's for the thread currently open, quietly refetches so tick marks
  // (sent vs read) update live without a full reload.
  useEffect(() => {
    if (!liveRead) return;
    loadConversations();
    if (liveRead.conversationId === activeIdRef.current) {
      refreshReadStatus(liveRead.conversationId);
    }
  }, [liveRead, loadConversations, refreshReadStatus]);

  const sendMessage = async () => {
    const body = draft.trim();
    if (!body || !activeId || sending) return;
    setSending(true);
    setDraft('');
    try {
      const saved = await API.fetch(`/chat/conversations/${activeId}/messages`, {
        method: 'POST',
        body: JSON.stringify({ body }),
      });
      setMessages((prev) => [...prev, saved]);
      loadConversations();
    } catch (err) {
      console.error('Send failed:', err);
      setDraft(body); // give the text back so nothing is lost
    } finally {
      setSending(false);
    }
  };

  const startDirectChat = async (otherUserId) => {
    setCreating(true);
    try {
      const result = await API.fetch('/chat/conversations', {
        method: 'POST',
        body: JSON.stringify({ type: 'direct', userId: otherUserId }),
      });
      await loadConversations();
      setActiveId(result.id);
      setShowNewChat(false);
      setNewChatSearch('');
    } catch (err) {
      console.error('Failed to start chat:', err);
    } finally {
      setCreating(false);
    }
  };

  const createGroup = async () => {
    if (!groupName.trim() || groupMemberIds.length === 0) return;
    setCreating(true);
    try {
      const result = await API.fetch('/chat/conversations', {
        method: 'POST',
        body: JSON.stringify({ type: 'group', name: groupName.trim(), memberIds: groupMemberIds }),
      });
      await loadConversations();
      setActiveId(result.id);
      setShowNewChat(false);
      setGroupName('');
      setGroupMemberIds([]);
    } catch (err) {
      console.error('Failed to create group:', err);
    } finally {
      setCreating(false);
    }
  };

  const active = conversations.find((c) => c.id === activeId) || null;
  const visibleConversations = convoFilter.trim()
    ? conversations.filter((c) => c.name.toLowerCase().includes(convoFilter.trim().toLowerCase()))
    : conversations;
  const otherUsers = users.filter((u) => u.id !== user.id);
  const newChatMatches = newChatSearch.trim()
    ? otherUsers.filter((u) =>
        u.name.toLowerCase().includes(newChatSearch.toLowerCase()) ||
        String(u.empId || '').includes(newChatSearch.trim())
      )
    : otherUsers;

  const fmtChatTime = (value) => {
    if (!value) return '';
    const d = new Date(value);
    const now = new Date();
    const sameDay = d.toDateString() === now.toDateString();
    return sameDay
      ? d.toLocaleTimeString('en-US', { hour: '2-digit', minute: '2-digit', hour12: true })
      : d.toLocaleDateString('en-GB', { day: '2-digit', month: 'short' });
  };

  // Day separators ("Today" / "Yesterday" / date) — computed once per
  // render off the message list, not stored in state.
  const fmtDaySeparator = (value) => {
    const d = new Date(value);
    const today = new Date();
    const yesterday = new Date(today); yesterday.setDate(today.getDate() - 1);
    if (d.toDateString() === today.toDateString()) return 'Today';
    if (d.toDateString() === yesterday.toDateString()) return 'Yesterday';
    return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: d.getFullYear() !== today.getFullYear() ? 'numeric' : undefined });
  };

  // Build render-ready rows: a day-separator entry whenever the calendar
  // day changes, and a `grouped` flag on consecutive same-sender messages
  // (within 3 minutes) so only the first bubble in a run gets the name/
  // avatar — this is what makes a thread of replies feel like one block
  // instead of a wall of repeated headers, same as every modern chat app.
  const threadRows = (() => {
    const rows = [];
    let lastDay = null;
    let lastSenderId = null;
    let lastTs = 0;
    for (const m of messages) {
      const day = new Date(m.createdAt).toDateString();
      if (day !== lastDay) {
        rows.push({ kind: 'separator', key: `sep-${day}`, label: fmtDaySeparator(m.createdAt) });
        lastDay = day;
        lastSenderId = null;
      }
      const ts = new Date(m.createdAt).getTime();
      const grouped = m.senderId === lastSenderId && (ts - lastTs) < 3 * 60 * 1000;
      rows.push({ kind: 'message', key: m.id, message: m, grouped });
      lastSenderId = m.senderId;
      lastTs = ts;
    }
    return rows;
  })();

  return (
    <>
      <style>{`
        @keyframes chatBubbleIn { from { opacity: 0; transform: translateY(4px); } to { opacity: 1; transform: none; } }
        @keyframes chatPulse { 0%,100% { box-shadow: 0 0 0 0 rgba(59,130,246,.45); } 70% { box-shadow: 0 0 0 6px rgba(59,130,246,0); } }
        .chat-list-item { position: relative; transition: background .15s, transform .1s; background: transparent; }
        .chat-list-item:hover { background: var(--surface2); }
        .chat-list-item.active { background: var(--surface2); }
        .chat-list-item.active::before {
          content: ''; position: absolute; left: 0; top: 8px; bottom: 8px; width: 3px; border-radius: 3px;
          background: linear-gradient(180deg, var(--accent), var(--purple));
        }
        .chat-avatar-wrap { position: relative; }
        .chat-unread-dot { animation: chatPulse 2s infinite; }
        .chat-bubble { animation: chatBubbleIn .18s ease; }
        .chat-bubble-mine { background: linear-gradient(135deg, var(--accent), var(--accent2)) !important; }
        .chat-input-bar { transition: box-shadow .15s, border-color .15s; }
        .chat-input-bar:focus-within { border-color: var(--accent) !important; box-shadow: 0 0 0 3px rgba(59,130,246,.15); }
        .chat-send-btn { transition: transform .12s, background .15s; }
        .chat-send-btn:not(:disabled):hover { transform: scale(1.07); }
        .chat-send-btn:not(:disabled):active { transform: scale(.94); }
        .chat-newchat-btn { transition: transform .15s, box-shadow .15s; }
        .chat-newchat-btn:hover { transform: translateY(-1px) scale(1.05); box-shadow: 0 4px 14px rgba(59,130,246,.35); }
        .chat-empty-icon-wrap {
          width: 96px; height: 96px; border-radius: 50%; display: flex; align-items: center; justify-content: center;
          background: radial-gradient(circle, rgba(59,130,246,.12), rgba(168,85,247,.06) 70%, transparent);
        }
        .chat-search-input:focus { border-color: var(--accent) !important; box-shadow: 0 0 0 3px rgba(59,130,246,.12); }
      `}</style>
      <div className={`chat-shell ${active ? 'has-active' : ''}`} style={{
        display: 'flex',
        height: 'calc(100vh - 112px)',
        minHeight: 520,
        background: 'var(--surface)',
        border: '1px solid var(--border)',
        borderRadius: 12,
        overflow: 'hidden',
        boxShadow: '0 4px 24px rgba(0,0,0,.18)',
      }}>
        {/* ── Conversation list ── */}
        <div className="chat-list-pane" style={{ width: 320, flexShrink: 0, borderRight: '1px solid var(--border)', display: 'flex', flexDirection: 'column', background: 'var(--surface)' }}>
          <div style={{ padding: '18px 18px 14px', background: 'linear-gradient(180deg, rgba(59,130,246,.06), transparent)' }}>
            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 14 }}>
              <h2 style={{ margin: 0, fontSize: 19, fontFamily: 'var(--font-display)', letterSpacing: '-0.3px' }}>Chat</h2>
              <div style={{ display: 'flex', gap: 6 }}>
                <button
                  className="chat-newchat-btn"
                  title="New chat"
                  onClick={() => { setShowNewChat(true); setNewChatMode('direct'); }}
                  style={{ width: 32, height: 32, borderRadius: '50%', border: 'none', cursor: 'pointer',
                           background: 'linear-gradient(135deg, var(--accent), var(--accent2))', color: '#fff', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                  <svg className="icon-pop" viewBox="0 0 24 24" width={16} height={16} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M12 5v14M5 12h14"/></svg>
                </button>
                {canCreateGroup ? (
                  <button
                    className="chat-newchat-btn"
                    title="New group"
                    onClick={() => { setShowNewChat(true); setNewChatMode('group'); }}
                    style={{ width: 32, height: 32, borderRadius: '50%', border: '1px solid var(--border)', cursor: 'pointer',
                             background: 'var(--surface2)', color: 'var(--text)', display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
                    <svg className="icon-wiggle" viewBox="0 0 24 24" width={15} height={15} fill="none" stroke="currentColor" strokeWidth="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/><path d="M16 3.13a4 4 0 0 1 0 7.75"/></svg>
                  </button>
                ) : null}
              </div>
            </div>
            <div style={{ position: 'relative' }}>
              <svg viewBox="0 0 24 24" width={14} height={14} fill="none" stroke="var(--muted)" strokeWidth="2"
                   style={{ position: 'absolute', left: 12, top: '50%', transform: 'translateY(-50%)' }}>
                <circle cx="11" cy="11" r="7"/><path d="m21 21-4.35-4.35"/>
              </svg>
              <input
                className="chat-search-input"
                placeholder="Search conversations"
                value={convoFilter}
                onChange={(e) => setConvoFilter(e.target.value)}
                style={{ width: '100%', boxSizing: 'border-box', background: 'var(--surface2)', border: '1px solid var(--border)',
                         borderRadius: 20, padding: '8px 12px 8px 32px', fontSize: 13, color: 'var(--text)', outline: 'none', transition: 'border-color .15s, box-shadow .15s' }}
              />
            </div>
          </div>

          <div style={{ flex: 1, overflowY: 'auto' }}>
            {loadingList ? (
              <div className="empty-state"><p>Loading conversations…</p></div>
            ) : visibleConversations.length === 0 ? (
              <div style={{ padding: '40px 24px', textAlign: 'center', color: 'var(--muted)' }}>
                <p style={{ fontSize: 13 }}>{convoFilter ? 'No matches' : 'No conversations yet — tap + to start one.'}</p>
              </div>
            ) : visibleConversations.map((c) => {
              const isActive = activeId === c.id;
              const preview = c.lastMessage ? (c.lastMessage.deleted ? 'Message deleted' : c.lastMessage.body) : 'No messages yet';
              return (
                <div key={c.id}
                  onClick={() => setActiveId(c.id)}
                  className={`chat-list-item ${isActive ? 'active' : ''}`}
                  style={{
                    padding: '10px 16px', cursor: 'pointer', display: 'flex', gap: 12, alignItems: 'center',
                  }}
                >
                  <div className="icon-wiggle"><Avatar name={c.name} role={c.type === 'group' ? undefined : c.otherMember?.role} isGroup={c.type === 'group'} /></div>
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 6 }}>
                      <strong style={{ fontSize: 13.5, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontWeight: c.unreadCount > 0 ? 700 : 600 }}>
                        {c.name}
                      </strong>
                      <span style={{ fontSize: 11, color: c.unreadCount > 0 ? 'var(--accent)' : 'var(--muted)', fontWeight: c.unreadCount > 0 ? 700 : 400, whiteSpace: 'nowrap', flexShrink: 0 }}>
                        {fmtChatTime(c.lastMessageAt)}
                      </span>
                    </div>
                    <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, marginTop: 2 }}>
                      <span style={{
                        fontSize: 12.5, color: c.unreadCount > 0 ? 'var(--text)' : 'var(--muted)', fontWeight: c.unreadCount > 0 ? 600 : 400,
                        overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                      }}>
                        {preview}
                      </span>
                      {c.unreadCount > 0 ? (
                        <span className="chat-unread-dot" style={{ background: 'linear-gradient(135deg, var(--accent), var(--purple))', color: '#fff', fontSize: 10.5, fontWeight: 700, minWidth: 19, height: 19, borderRadius: 10, flexShrink: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', padding: '0 5px' }}>
                          {c.unreadCount > 99 ? '99+' : c.unreadCount}
                        </span>
                      ) : null}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* ── Active thread ── */}
        <div className="chat-thread-pane" style={{ flex: 1, display: 'flex', flexDirection: 'column', minWidth: 0, background: 'var(--surface)' }}>
          {!active ? (
            <div style={{ flex: 1, display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'center', gap: 14, color: 'var(--muted)' }}>
              <div className="chat-empty-icon-wrap">
                <svg viewBox="0 0 24 24" width={40} height={40} fill="none" stroke="var(--accent2)" strokeWidth="1.5">
                  <path d="M21 11.5a8.38 8.38 0 0 1-.9 3.8 8.5 8.5 0 0 1-7.6 4.7 8.38 8.38 0 0 1-3.8-.9L3 21l1.9-5.7a8.38 8.38 0 0 1-.9-3.8 8.5 8.5 0 0 1 4.7-7.6 8.38 8.38 0 0 1 3.8-.9h.5a8.48 8.48 0 0 1 8 8v.5z"/>
                </svg>
              </div>
              <p style={{ fontSize: 14, margin: 0, fontWeight: 500 }}>Select a conversation to start messaging</p>
            </div>
          ) : (
            <>
              <div style={{ padding: '12px 20px', borderBottom: '1px solid var(--border)', display: 'flex', alignItems: 'center', gap: 12, flexShrink: 0, background: 'linear-gradient(180deg, rgba(59,130,246,.05), transparent)' }}>
                <button type="button" className="btn btn-ghost chat-back" aria-label="Back to conversations" onClick={() => setActiveId('')}>
                  <svg viewBox="0 0 24 24" width={20} height={20} fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round"><path d="M15 18l-6-6 6-6"/></svg>
                </button>
                <Avatar name={active.name} role={active.type === 'group' ? undefined : active.otherMember?.role} isGroup={active.type === 'group'} />
                <div style={{ minWidth: 0, flex: 1 }}>
                  <strong style={{ fontSize: 14.5, display: 'block', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{active.name}</strong>
                  <div style={{ fontSize: 12, color: 'var(--muted)' }}>
                    {active.type === 'group'
                      ? `${active.members?.length || 0} members`
                      : (active.otherMember?.department || active.otherMember?.role || '')}
                  </div>
                </div>
                <button
                  className="btn btn-ghost btn-sm"
                  onClick={clearChat}
                  title="Clear chat"
                  style={{ flexShrink: 0, color: 'var(--muted)' }}
                >
                  {icon('trash')}
                </button>
              </div>

              <div style={{ flex: 1, overflowY: 'auto', padding: '16px 20px', display: 'flex', flexDirection: 'column', gap: 2 }}>
                {loadingMessages ? (
                  <div className="empty-state"><p>Loading messages…</p></div>
                ) : threadRows.length === 0 ? (
                  <div style={{ margin: 'auto', textAlign: 'center', color: 'var(--muted)' }}>
                    <p style={{ fontSize: 13 }}>No messages yet — say hello 👋</p>
                  </div>
                ) : threadRows.map((row) => {
                  if (row.kind === 'separator') {
                    return (
                      <div key={row.key} style={{ display: 'flex', justifyContent: 'center', margin: '14px 0 10px' }}>
                        <span style={{ fontSize: 11.5, color: 'var(--muted)', background: 'var(--surface2)', padding: '4px 12px', borderRadius: 12, fontWeight: 600 }}>
                          {row.label}
                        </span>
                      </div>
                    );
                  }
                  const m = row.message;
                  const mine = m.senderId === user.id;
                  return (
                    <div key={row.key} style={{
                      display: 'flex', flexDirection: 'column', alignItems: mine ? 'flex-end' : 'flex-start',
                      marginTop: row.grouped ? 2 : 12,
                    }}>
                      {!mine && active.type === 'group' && !row.grouped ? (
                        <span style={{ fontSize: 11.5, fontWeight: 700, color: 'var(--accent2)', marginBottom: 3, marginLeft: 4 }}>{m.senderName}</span>
                      ) : null}
                      <div className={`chat-bubble ${mine ? 'chat-bubble-mine' : ''}`} style={{
                        maxWidth: '62%', padding: '9px 13px', fontSize: 13.5, lineHeight: 1.45,
                        borderRadius: mine
                          ? (row.grouped ? '14px 4px 4px 14px' : '14px 14px 4px 14px')
                          : (row.grouped ? '4px 14px 14px 4px' : '4px 14px 14px 14px'),
                        background: mine ? 'var(--accent)' : 'var(--surface2)',
                        color: mine ? '#fff' : 'var(--text)',
                        fontStyle: m.deleted ? 'italic' : 'normal',
                        opacity: m.deleted ? 0.6 : 1,
                        wordBreak: 'break-word',
                        boxShadow: mine ? '0 2px 8px rgba(59,130,246,.25)' : '0 1px 1px rgba(0,0,0,0.06)',
                      }}>
                        {m.deleted ? 'Message deleted' : m.body}
                      </div>
                      <span style={{ fontSize: 10.5, color: 'var(--muted)', marginTop: 3, marginRight: mine ? 4 : 0, marginLeft: mine ? 0 : 4, display: 'flex', alignItems: 'center', gap: 3 }}>
                        {fmtChatTime(m.createdAt)}
                        {mine && !m.deleted ? (
                          <span
                            title={readUpTo && new Date(m.createdAt) <= new Date(readUpTo) ? 'Read' : 'Sent'}
                            style={{ display: 'inline-flex', transform: 'scale(0.8)', color: (readUpTo && new Date(m.createdAt) <= new Date(readUpTo)) ? 'var(--accent)' : 'var(--muted)' }}
                          >
                            {icon(readUpTo && new Date(m.createdAt) <= new Date(readUpTo) ? 'check-check' : 'check')}
                          </span>
                        ) : null}
                      </span>
                    </div>
                  );
                })}
                <div ref={threadEndRef} />
              </div>

              <div className="chat-input-bar" style={{ padding: '14px 20px', borderTop: '1px solid var(--border)', display: 'flex', gap: 10, alignItems: 'flex-end', flexShrink: 0, background: 'var(--surface)' }}>
                <textarea
                  rows={1}
                  placeholder="Type a message"
                  value={draft}
                  onChange={(e) => setDraft(e.target.value)}
                  onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); } }}
                  style={{
                    flex: 1, resize: 'none', maxHeight: 120, fontFamily: 'inherit', fontSize: 13.5, lineHeight: 1.4,
                    padding: '10px 16px', borderRadius: 20, border: '1px solid var(--border)', background: 'var(--surface2)',
                    color: 'var(--text)', outline: 'none',
                  }}
                />
                <button
                  className="chat-send-btn"
                  onClick={sendMessage}
                  disabled={!draft.trim() || sending}
                  title="Send"
                  style={{
                    width: 38, height: 38, borderRadius: '50%', border: 'none', flexShrink: 0,
                    background: draft.trim() ? 'linear-gradient(135deg, var(--accent), var(--accent2))' : 'var(--surface2)',
                    color: draft.trim() ? '#fff' : 'var(--muted)',
                    cursor: draft.trim() && !sending ? 'pointer' : 'default',
                    display: 'flex', alignItems: 'center', justifyContent: 'center',
                    boxShadow: draft.trim() ? '0 2px 10px rgba(59,130,246,.35)' : 'none',
                  }}>
                  <svg className="icon-shake" viewBox="0 0 24 24" width={17} height={17} fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
                    <path d="M22 2 11 13"/><path d="M22 2 15 22l-4-9-9-4 20-7z"/>
                  </svg>
                </button>
              </div>
            </>
          )}
        </div>
      </div>

      {/* ── New chat / new group modal ── */}
      {showNewChat ? (
        <div className="modal-overlay" onClick={() => setShowNewChat(false)}>
          <div className="modal" style={{ maxWidth: 420 }} onClick={(e) => e.stopPropagation()}>
            <div className="modal-header">
              <h3>{newChatMode === 'direct' ? 'New Chat' : 'New Group'}</h3>
              <button className="btn btn-ghost" onClick={() => setShowNewChat(false)}>{icon('x')}</button>
            </div>
            <div className="modal-body">
              {canCreateGroup ? (
                <div style={{ display: 'flex', background: 'var(--surface2)', borderRadius: 6, padding: 2, gap: 2, marginBottom: 14 }}>
                  {[{ id: 'direct', label: 'Direct Message' }, { id: 'group', label: 'Group' }].map((m) => (
                    <button key={m.id} onClick={() => setNewChatMode(m.id)}
                      style={{ flex: 1, padding: '6px 0', borderRadius: 5, border: 'none', cursor: 'pointer', fontSize: 12, fontWeight: 600,
                               background: newChatMode === m.id ? 'var(--accent)' : 'transparent',
                               color: newChatMode === m.id ? '#fff' : 'var(--muted)' }}>
                      {m.label}
                    </button>
                  ))}
                </div>
              ) : null}

              {newChatMode === 'direct' ? (
                <>
                  <input
                    className="form-control"
                    placeholder="Search by name or Emp ID…"
                    value={newChatSearch}
                    onChange={(e) => setNewChatSearch(e.target.value)}
                    style={{ marginBottom: 10 }}
                    autoFocus
                  />
                  <div style={{ maxHeight: 280, overflowY: 'auto' }}>
                    {newChatMatches.length === 0 ? (
                      <div className="empty-state"><p>No users found</p></div>
                    ) : newChatMatches.map((u) => (
                      <div key={u.id}
                        onClick={() => !creating && startDirectChat(u.id)}
                        style={{ padding: '10px 8px', display: 'flex', alignItems: 'center', gap: 10, cursor: creating ? 'default' : 'pointer', borderRadius: 6 }}
                        onMouseEnter={(e) => e.currentTarget.style.background = 'var(--surface2)'}
                        onMouseLeave={(e) => e.currentTarget.style.background = 'transparent'}>
                        <Avatar name={u.name} role={u.role} />
                        <div>
                          <div style={{ fontWeight: 600, fontSize: 13 }}>{u.name}</div>
                          <div style={{ fontSize: 11, color: 'var(--muted)' }}>{u.empId} · {u.department || '—'}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </>
              ) : (
                <>
                  <label style={{ fontSize: 12, color: 'var(--muted)' }}>Group name</label>
                  <input
                    className="form-control"
                    placeholder="e.g. Project Phoenix Team"
                    value={groupName}
                    onChange={(e) => setGroupName(e.target.value)}
                    style={{ marginBottom: 12 }}
                  />
                  <label style={{ fontSize: 12, color: 'var(--muted)' }}>Members</label>
                  <div style={{ maxHeight: 220, overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 6, marginTop: 6 }}>
                    {otherUsers.map((u) => {
                      const checked = groupMemberIds.includes(u.id);
                      return (
                        <label key={u.id}
                          style={{ display: 'flex', alignItems: 'center', gap: 10, padding: '8px 10px', cursor: 'pointer', borderBottom: '1px solid var(--border)' }}>
                          <input

                            type="checkbox"
                            checked={checked}
                            onChange={() => setGroupMemberIds((prev) => checked ? prev.filter((id) => id !== u.id) : [...prev, u.id])}
                          />
                          <span style={{ fontSize: 13 }}>{u.name}</span>
                          <span style={{ fontSize: 11, color: 'var(--muted)', marginLeft: 'auto' }}>{u.department || ''}</span>
                        </label>
                      );
                    })}
                  </div>
                  <button className="btn btn-primary" style={{ marginTop: 14, width: '100%' }}
                    onClick={createGroup} disabled={creating || !groupName.trim() || groupMemberIds.length === 0}>
                    {creating ? 'Creating…' : 'Create Group'}
                  </button>
                </>
              )}
            </div>
          </div>
        </div>
      ) : null}
    </>
  );
}

const handleTimesheetUpdate = async (action, payload, refresh) => {
  const tsTable = DB.table('pp_timesheets');
  // Note: this function deliberately never touches pp_timelogs. Hours are
  // entered exclusively via the Time Log page; the Timesheet page is a
  // read-only weekly summary of whatever's already logged there, and
  // submitting/approving/rejecting only ever changes timesheet status.
  // (An earlier version had a 'saveLogs' action that deleted and
  // recreated that user's time_logs for the week on every submit,
  // matching only on user+date — it silently wiped out hours logged
  // against other tasks. Removed rather than patched.)

  const resolveTsId = async () => {
    if (payload.tsId) return payload.tsId;
    if (payload.userId && payload.weekStart) {
      const all = await tsTable.all();
      // Backend date columns often come back as full ISO timestamps
      // (e.g. "2026-07-20T00:00:00.000Z") while payload.weekStart is a
      // plain "2026-07-20" string — normalize both sides before comparing,
      // or an existing (e.g. previously-created Draft) timesheet is never
      // found and the update silently no-ops.
      const targetWeek = toDateOnly(payload.weekStart);
      const match = all.find(
        (ts) => ts.userId === payload.userId && toDateOnly(ts.weekStart) === targetWeek
      );
      return match?.id || null;
    }
    return null;
  };

  let result = { ok: true };

  try {
    if (action === 'createTs') {
      // The backend has no plain POST /timesheets route — only an atomic
      // get-or-create (always inserts as status 'Draft', ignoring any other
      // fields sent) plus PATCH /timesheets/:id to change status. Mirror
      // that two-step contract here instead of calling a route that 404s.
      const getOrCreateBody = mapFields('pp_timesheets', { userId: payload.userId, weekStart: payload.weekStart }, 'toBackend');
      const created = await API.fetch('/timesheets/get-or-create', { method: 'POST', body: JSON.stringify(getOrCreateBody) });
      const createdTs = mapFields('pp_timesheets', created, 'toFrontend');
      // submittedAt is no longer sent — the backend sets it itself (server
      // time, on transition to 'Submitted') so it can't be spoofed or sent
      // in a format MySQL's DATETIME column rejects.
      await tsTable.update(createdTs.id, { status: payload.status || 'Submitted' });
    }

    if (action === 'submitTs') {
      const id = await resolveTsId();
      if (!id) throw new Error('Could not find this timesheet — try reloading the page and submitting again.');
      await tsTable.update(id, { status: 'Submitted' });
    }

    if (action === 'approveTs') {
      const id = await resolveTsId();
      if (!id) throw new Error('Could not find this timesheet to approve.');
      // reviewedAt/reviewedBy are no longer sent — the backend derives them
      // from the authenticated reviewer, server time.
      await tsTable.update(id, { status: 'Approved' });
    }

    if (action === 'rejectTs') {
      const id = await resolveTsId();
      if (!id) throw new Error('Could not find this timesheet to reject.');
      await tsTable.update(id, {
        status: 'Rejected',
        rejectedReason: payload.reason,
      });
    }

    if (action === 'forceSubmitTs') {
      const id = await resolveTsId();
      if (!id) throw new Error('Could not find this timesheet.');
      await tsTable.update(id, {
        status: 'Submitted',
        submittedAt: new Date().toISOString(),
      });
    }
  } catch (err) {
    console.error(`handleTimesheetUpdate('${action}') error:`, err);
    result = { ok: false, error: err.message || 'Something went wrong' };
  }

  refresh();
  return result;
};

function TeamManagementPage({ users, showToast, refresh }) {
  const [search, setSearch] = useState('');

  // "Team leads" are anyone who can have direct reports — Managers and
  // Project Leaders. Grouping is entirely driven by each user's managerId.
  const leads = useMemo(() => users.filter((u) => u.role === 'Manager' || u.role === 'ProjectLeader'), [users]);
  const membersByLead = useMemo(() => {
    const map = new Map();
    users.forEach((u) => {
      if (!u.managerId) return;
      if (!map.has(u.managerId)) map.set(u.managerId, []);
      map.get(u.managerId).push(u);
    });
    return map;
  }, [users]);
  const unassigned = useMemo(
    () => users.filter((u) => !u.managerId && u.role !== 'Admin'),
    [users]
  );

  const query = search.trim().toLowerCase();
  const matchesQuery = (u) => !query || u.name.toLowerCase().includes(query) || (u.empId || '').toLowerCase().includes(query);
  const visibleUnassigned = unassigned.filter(matchesQuery);

  const reassign = async (userId, newManagerId) => {
    try {
      await DB.table('pp_users').update(userId, { managerId: newManagerId || '' });
      showToast('Reporting manager updated');
      refresh();
    } catch (err) {
      showToast(err.message || 'Unable to update reporting manager', 'error');
    }
  };

  return (
    <>
      <div className="page-header flex justify-between items-center">
        <div><h2>Team Management</h2><p>View reporting teams and reassign team members</p></div>
      </div>
      <div className="stats-grid">
        <div className="stat-card">
          <div className="label">Total Users</div>
          <div className="value">{users.length}</div>
        </div>
        <div className="stat-card">
          <div className="label">Team Leads/Managers</div>
          <div className="value">{leads.length}</div>
        </div>
        <div className="stat-card">
          <div className="label">Unassigned</div>
          <div className="value" style={{ color: unassigned.length ? 'var(--red)' : undefined }}>{unassigned.length}</div>
        </div>
      </div>
      <input
        className="form-control"
        placeholder="Search by name or emp ID..."
        value={search}
        onChange={(e) => setSearch(e.target.value)}
        style={{ maxWidth: 280, marginBottom: 16 }}
      />
      <div style={{ display: 'grid', gap: 16 }}>
        {leads.map((lead) => {
          const members = (membersByLead.get(lead.id) || []).filter(matchesQuery);
          if (query && !matchesQuery(lead) && members.length === 0) return null;
          return (
            <div key={lead.id} className="panel" style={{ padding: 16 }}>
              <div className="flex items-center justify-between" style={{ marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
                <div className="flex items-center gap-8">
                  <Avatar name={lead.name} role={lead.role} />
                  <div>
                    <div style={{ fontWeight: 700 }}>{lead.name}</div>
                    <div className="text-muted" style={{ fontSize: 12 }}>{lead.department || '—'}</div>
                  </div>
                  <Badge label={lead.role} type={statusMap[lead.role] || 'gray'} />
                </div>
                <span className="badge badge-blue">{members.length} member{members.length === 1 ? '' : 's'}</span>
              </div>
              {members.length ? (
                <table>
                  <thead><tr><th>Name</th><th>Role</th><th>Department</th><th>Reassign To</th></tr></thead>
                  <tbody>
                    {members.map((m) => (
                      <tr key={m.id}>
                        <td><div className="flex items-center gap-8">{m.name}</div></td>
                        <td><Badge label={m.role} type={statusMap[m.role] || 'gray'} /></td>
                        <td>{m.department || '—'}</td>
                        <td>
                          <select
                            className="form-control"
                            style={{ maxWidth: 200 }}
                            value={lead.id}
                            onChange={(e) => reassign(m.id, e.target.value)}
                          >
                            {leads.map((l2) => <option key={l2.id} value={l2.id}>{l2.name}</option>)}
                            <option value="">No Manager</option>
                          </select>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              ) : <p className="text-muted" style={{ fontSize: 13 }}>No team members yet.</p>}
            </div>
          );
        })}
        {visibleUnassigned.length ? (
          <div className="panel" style={{ padding: 16 }}>
            <div className="flex items-center justify-between" style={{ marginBottom: 12, flexWrap: 'wrap', gap: 8 }}>
              <div style={{ fontWeight: 700 }}>Unassigned</div>
              <span className="badge badge-red">{visibleUnassigned.length} member{visibleUnassigned.length === 1 ? '' : 's'}</span>
            </div>
            <table>
              <thead><tr><th>Name</th><th>Role</th><th>Department</th><th>Assign To</th></tr></thead>
              <tbody>
                {visibleUnassigned.map((m) => (
                  <tr key={m.id}>
                    <td><div className="flex items-center gap-8">{m.name}</div></td>
                    <td><Badge label={m.role} type={statusMap[m.role] || 'gray'} /></td>
                    <td>{m.department || '—'}</td>
                    <td>
                      <select
                        className="form-control"
                        style={{ maxWidth: 200 }}
                        defaultValue=""
                        onChange={(e) => reassign(m.id, e.target.value)}
                      >
                        <option value="">Select manager...</option>
                        {leads.map((l2) => <option key={l2.id} value={l2.id}>{l2.name}</option>)}
                      </select>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </div>
    </>
  );
}

function DepartmentsPage({ users }) {
  const deptTable = DB.table('pp_departments');
  const [departments, setDepartments] = useState([]);
  const [editId, setEditId] = useState('');
  const [name, setName] = useState('');
  const [description, setDescription] = useState('');
  const [isActive, setIsActive] = useState(true);
  const [alert, setAlert] = useState('');
  const [modal, setModal] = useState(null);

  const fetchDepartments = async () => {
    const data = await deptTable.all();
    setDepartments(data);
    return data;
  };

  const seedDepartments = async () => {
    const current = await fetchDepartments();
    if (!current.length) {
      await Promise.all(
        ['Engineering', 'Marketing', 'Sales', 'Finance', 'HR', 'Operations', 'Product', 'Design'].map((dname) =>
          deptTable.create({ name: dname, description: '', isActive: true })
        )
      );
      await fetchDepartments();
    }
  };

  useEffect(() => {
    seedDepartments();
  }, []);

  const clearForm = () => {
    setEditId('');
    setName('');
    setDescription('');
    setIsActive(true);
    setAlert('');
  };

  const saveDept = async () => {
    const trimmedName = name.trim();
    if (!trimmedName) {
      setAlert('Department name is required.');
      return;
    }

    const existing = (await deptTable.where((d) => d.name.toLowerCase() === trimmedName.toLowerCase() && d.id !== editId));
    if (existing.length) {
      setAlert('A department with this name already exists.');
      return;
    }

    if (editId) {
      await deptTable.update(editId, { name: trimmedName, description, isActive });
    } else {
      await deptTable.create({ name: trimmedName, description, isActive });
    }

    await fetchDepartments();
    clearForm();
  };

  const deleteDept = async (id) => {
    const d = await deptTable.get(id);
    if (!d) return;

    const inUse = users.filter((u) => u.department === d.name).length;
    if (inUse > 0) {
      setAlert(`Cannot delete — ${inUse} user(s) assigned to this department. Reassign them first.`);
      return;
    }

    setModal({
      type: 'confirm',
      title: 'Delete Department',
      message: `Delete department "${d.name}"? This cannot be undone.`,
      confirmLabel: 'Delete',
      danger: true,
      onConfirm: async () => {
        await deptTable.remove(id);
        await fetchDepartments();
        setModal(null);
      },
    });
  };

  const editDept = (id) => {
    const d = departments.find((dept) => dept.id === id);
    if (!d) return;
    setEditId(d.id);
    setName(d.name);
    setDescription(d.description || '');
    setIsActive(d.isActive !== false);
    setAlert('');
  };

  return (
    <>
      <div className="page-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
        <div>
          <h2>Departments</h2>
          <p>Manage company departments</p>
        </div>
        <button className="btn btn-primary" onClick={clearForm}>
          + New Department
        </button>
      </div>

      <div className="dept-grid">
        <div className="panel">
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Department Name</th>
                  <th>Description</th>
                  <th>Users</th>
                  <th>Status</th>
                  <th>Actions</th>
                </tr>
              </thead>
              <tbody>
                {departments.length ? (
                  departments.map((d) => {
                    const userCount = users.filter((u) => u.department === d.name).length;
                    return (
                      <tr key={d.id}>
                        <td>
                          <strong>{d.name}</strong>
                        </td>
                        <td className="text-muted">{(d.description || '').slice(0, 60) || '—'}</td>
                        <td>
                          <span className="badge badge-blue">{userCount} users</span>
                        </td>
                        <td>
                          {d.isActive !== false ? (
                            <span className="badge badge-green">Active</span>
                          ) : (
                            <span className="badge badge-gray">Inactive</span>
                          )}
                        </td>
                        <td>
                          <div className="flex gap-8">
                            <button className="btn btn-secondary btn-sm" onClick={() => editDept(d.id)}>
                              Edit
                            </button>
                            <button className="btn btn-danger btn-sm" onClick={() => deleteDept(d.id)}>
                              Delete
                            </button>
                          </div>
                        </td>
                      </tr>
                    );
                  })
                ) : (
                  <tr>
                    <td colSpan={5}>
                      <div className="empty-state">
                        <p>No departments yet</p>
                      </div>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>

        <div className="panel">
          <div className="panel-header">
            <h3>{editId ? 'Edit Department' : 'New Department'}</h3>
          </div>
          <div className="panel-body">
            {alert && <div className="alert alert-error">{alert}</div>}
            <div className="form-group">
              <label>Department Name *</label>
              <input
                type="text"
                className="form-control"
                placeholder="e.g. Engineering"
                value={name}
                onChange={(e) => {
                  setName(e.target.value);
                  setAlert('');
                }}
              />
            </div>
            <div className="form-group">
              <label>Description</label>
              <textarea
                className="form-control"
                placeholder="Optional description"
                rows="3"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
              />
            </div>
            <div className="form-group">
              <label>Status</label>
              <select
                className="form-control"
                value={isActive ? 'true' : 'false'}
                onChange={(e) => setIsActive(e.target.value === 'true')}
              >
                <option value="true">Active</option>
                <option value="false">Inactive</option>
              </select>
            </div>
            <div style={{ display: 'flex', gap: 8, marginTop: 16 }}>
              <button className="btn btn-primary" onClick={saveDept}>
                Save Department
              </button>
              <button className="btn btn-secondary" onClick={clearForm}>
                Clear
              </button>
            </div>
          </div>
        </div>
      </div>

      {modal && (
        <ConfirmModal
          title={modal.title}
          message={modal.message}
          confirmLabel={modal.confirmLabel}
          danger={modal.danger}
          onConfirm={modal.onConfirm}
          onCancel={() => setModal(null)}
        />
      )}
    </>
  );
}

function DataManagePage({ refresh, showToast }) {
  const clearData = () => {
    if (!window.confirm('Clear all local data except admin session? This cannot be undone.')) return;
    ['pp_projects', 'pp_tasks', 'pp_assignments', 'pp_timelogs', 'pp_timesheets', 'pp_users'].forEach((key) => localStorage.removeItem(key));
    showToast('Local data cleared');
    refresh();
  };

  return (
    <>
      <div className="page-header"><h2>Data Management</h2><p>Seed and reset local storage data for the React frontend.</p></div>
      <div className="panel">
        <div className="panel-body" style={{ padding: 20 }}>
          <button className="btn btn-primary" onClick={() => { DB.seed().then(() => { showToast('Seed data created'); refresh(); }); }}>Seed Default Admin</button>
          <button className="btn btn-danger" style={{ marginLeft: 12 }} onClick={clearData}>Clear Local Data</button>
        </div>
      </div>
    </>
  );
}

function ModalRenderer({ modal, setModal, refresh, showToast, user, projects, tasks, users, departments, assignments, theme, toggleTheme }) {
  const onClose = () => setModal(null);
  switch (modal.type) {
    case 'project': return <ProjectModal data={modal.data} onClose={onClose} refresh={refresh} showToast={showToast} user={user} />;
    case 'task': return <TaskModal data={modal.data} onClose={onClose} refresh={refresh} showToast={showToast} projects={projects} />;
    case 'user': return <UserModal data={modal.data} onClose={onClose} refresh={refresh} showToast={showToast} users={users} departments={departments} />;
    case 'resetPassword': return <ResetPasswordModal userId={modal.userId} userName={modal.userName} onClose={onClose} showToast={showToast} />;
    case 'settings': return <SettingsModal user={user} theme={theme} toggleTheme={toggleTheme} onClose={onClose} setModal={setModal} showToast={showToast} />;
    case 'changeMyPassword': return <ChangeMyPasswordModal onClose={onClose} showToast={showToast} />;
    case 'assignment': return <AssignmentModal data={modal.data} onClose={onClose} refresh={refresh} showToast={showToast} projects={projects} tasks={tasks} users={users} user={user} assignments={assignments} />;
    default: return null;
  }
}

function SettingsModal({ user, theme, toggleTheme, onClose, setModal, showToast }) {
  return (
    <div className="modal-overlay">
      <div className="modal" style={{ maxWidth: 420 }}>
        <div className="modal-header"><h3>Settings</h3><button className="btn btn-ghost" onClick={onClose}>{icon('x')}</button></div>
        <div className="modal-body">
          <div className="settings-row">
            <div>
              <div className="settings-row-title">Theme</div>
              <div className="settings-row-sub">Switch between light and dark mode</div>
            </div>
            <button className="btn btn-secondary btn-sm" onClick={toggleTheme} title={theme === 'dark' ? 'Switch to light mode' : 'Switch to dark mode'}>
              {icon(theme === 'dark' ? 'sun' : 'moon')}
              <span style={{ marginLeft: 6 }}>{theme === 'dark' ? 'Light mode' : 'Dark mode'}</span>
            </button>
          </div>
          <div className="settings-row">
            <div>
              <div className="settings-row-title">Password</div>
              <div className="settings-row-sub">Change your account password</div>
            </div>
            <button className="btn btn-secondary btn-sm" onClick={() => setModal({ type: 'changeMyPassword' })}>Change Password</button>
          </div>
        </div>
        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={onClose}>Close</button>
        </div>
      </div>
    </div>
  );
}

function ProjectModal({ data, onClose, refresh, showToast, user }) {
  const [name, setName] = useState(data?.name || '');
  const [clientCode, setClientCode] = useState(data?.clientCode || '');
  const [description, setDescription] = useState(data?.description || '');
  const [status, setStatus] = useState(data?.status || 'Active');
  const [startDate, setStartDate] = useState(data?.startDate ? localDateStr(data.startDate) : '');
  const [endDate, setEndDate] = useState(data?.endDate ? localDateStr(data.endDate) : '');
  const [allotedHours, setAllotedHours] = useState(data?.allotedHours ?? '');
  const [manualSpentHours, setManualSpentHours] = useState(data?.manualSpentHours ?? '');
  const [error, setError] = useState('');
  const isAdmin = user?.role === 'Admin';

  const save = async () => {
    if (!name.trim()) { setError('Project name is required.'); return; }
    if (!clientCode.trim()) { setError('Client code is required.'); return; }
    if (!startDate) { setError('Start date is required.'); return; }
    if (!endDate) { setError('End date is required.'); return; }
    if (new Date(endDate) < new Date(startDate)) { setError('End date cannot be before start date.'); return; }
    if (allotedHours !== '' && parseFloat(allotedHours) < 0) { setError('Alloted hours cannot be negative.'); return; }
    if (isAdmin && manualSpentHours !== '' && parseFloat(manualSpentHours) < 0) { setError('Spent hours cannot be negative.'); return; }
    const safeStartDate = localDateStr(startDate);
    const safeEndDate = localDateStr(endDate);
    const safeAllotedHours = allotedHours === '' ? null : parseFloat(allotedHours);
    const safeManualSpentHours = isAdmin ? (manualSpentHours === '' ? null : parseFloat(manualSpentHours)) : (data?.manualSpentHours ?? null);
    try {
      if (data) {
        await DB.table('pp_projects').update(data.id, { name, clientCode, description, status, startDate: safeStartDate, endDate: safeEndDate, allotedHours: safeAllotedHours, manualSpentHours: safeManualSpentHours });
        showToast('Project updated');
      } else {
        await DB.table('pp_projects').create({ name, clientCode, description, status, startDate: safeStartDate, endDate: safeEndDate, allotedHours: safeAllotedHours, manualSpentHours: safeManualSpentHours, createdBy: user.id });
        showToast('Project created');
      }
      refresh();
      onClose();
    } catch (err) {
      setError(err.message || 'Unable to save project.');
    }
  };

  return (
    <div className="modal-overlay" id="modalOverlay">
      <div className="modal" style={{ maxWidth: 500 }}>
        <div className="modal-header">
          <h3>{data ? "Edit Project" : "New Project"}</h3>
          <button className="btn btn-ghost" onClick={onClose}>
            {icon("x")}
          </button>
        </div>
        <div className="modal-body">
          {error ? <div className="alert alert-error">{error}</div> : null}
          <div className="grid2">
            <div className="form-group">
              <label>Project Name *</label>
              <input
                className="form-control"
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Enter project name"
              />
            </div>
            <div className="form-group">
              <label>Client Code *</label>
              <input
                className="form-control"
                value={clientCode}
                onChange={(e) => setClientCode(e.target.value)}
                placeholder="e.g. CLV001"
              />
            </div>
          </div>
          <div className="form-group">
            <label>Description</label>
            <textarea
              className="form-control"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Project description"
            />
          </div>
          <div className="form-group">
            <label>Status</label>
            <select
              className="form-control"
              value={status}
              onChange={(e) => setStatus(e.target.value)}
            >
              {["Active", "OnHold", "Completed", "Cancelled"].map((option) => (
                <option key={option} value={option}>
                  {option}
                </option>
              ))}
            </select>
          </div>
          <div className="grid2">
            <div className="form-group">
              <label>Start Date *</label>
              <input
                type="date"
                className="form-control"
                value={startDate}
                onClick={(e) => e.target.showPicker?.()}
                onChange={(e) => setStartDate(e.target.value)}
              />
            </div>
            <div className="form-group">
              <label>End Date *</label>
              <input
                type="date"
                className="form-control"
                value={endDate}
                onClick={(e) => e.target.showPicker?.()}
                onChange={(e) => setEndDate(e.target.value)}
              />
            </div>
          </div>
          <div className="form-group">
            <label>Ordered Hours</label>
            <input
              className="form-control"
              type="number"
              min="0"
              step="0.5"
              placeholder="e.g. 200"
              value={allotedHours}
              onChange={(e) => setAllotedHours(e.target.value)}
            />
            <p className="text-muted" style={{ fontSize: 12, marginTop: 6 }}>
              Total hours budgeted for this project. Spent hours are tracked automatically from tasks and time logs — once they exceed this, the project is flagged as delayed.
            </p>
          </div>
          {/* Spent Hours (manual) field is hidden; saved values are kept and still counted. */}
        </div>
        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={save}>
            Save Project
          </button>
        </div>
      </div>
    </div>
  );
}

function TaskModal({ data, onClose, refresh, showToast, projects }) {
  const [name, setName] = useState(data?.name || '');
  const [projectId, setProjectId] = useState(data?.projectId || '');
  const [description, setDescription] = useState(data?.description || '');
  const [status, setStatus] = useState(data?.status || 'Todo');
  const [priority, setPriority] = useState(data?.priority || 'Medium');
  const [estimatedHours, setEstimatedHours] = useState(data?.estimatedHours || '');
  const [startDate, setStartDate] = useState(data?.startDate ? localDateStr(data.startDate) : '');
  const [endDate, setEndDate] = useState(data?.endDate ? localDateStr(data.endDate) : '');
  const [error, setError] = useState('');

  const save = async () => {
    if (!name.trim()) { setError('Task name is required.'); return; }
    if (!projectId) { setError('Project is required.'); return; }
    if (!startDate) { setError('Start date is required.'); return; }
    if (!endDate) { setError('End date is required.'); return; }
    if (new Date(endDate) < new Date(startDate)) { setError('End date cannot be before start date.'); return; }
    const payload = { name, projectId, description, status, priority, estimatedHours: estimatedHours === '' ? 0 : parseFloat(estimatedHours), startDate: localDateStr(startDate), endDate: localDateStr(endDate) };
    try {
      if (data) {
        await DB.table('pp_tasks').update(data.id, payload);
        showToast('Task updated');
      } else {
        await DB.table('pp_tasks').create(payload);
        showToast('Task created');
      }
      refresh();
      onClose();
    } catch (err) {
      setError(err.message || 'Unable to save task.');
    }
  };

  return (
    <div className="modal-overlay">
      <div className="modal" style={{ maxWidth: 520 }}>
        <div className="modal-header"><h3>{data ? 'Edit Task' : 'New Task'}</h3><button className="btn btn-ghost" onClick={onClose}>{icon('x')}</button></div>
        <div className="modal-body">
          {error ? <div className="alert alert-error">{error}</div> : null}
          <div className="form-group"><label>Task Name *</label><input className="form-control" value={name} onChange={(e) => setName(e.target.value)} placeholder="Task name" /></div>
          <div className="form-group">
            <label>Project *</label>
            <SearchSelect
              items={projects}
              value={projectId}
              onChange={setProjectId}
              getLabel={(project) => project.name}
              placeholder="Search by project name..."
              emptyLabel="Select project"
            />
          </div>
          <div className="form-group"><label>Description</label><textarea className="form-control" value={description} onChange={(e) => setDescription(e.target.value)} placeholder="Task description" /></div>
          <div className="grid2">
            <div className="form-group"><label>Status</label><select className="form-control" value={status} onChange={(e) => setStatus(e.target.value)}>{['Todo','InProgress','Done','Blocked'].map((option) => <option key={option} value={option}>{option}</option>)}</select></div>
            <div className="form-group"><label>Priority</label><select className="form-control" value={priority} onChange={(e) => setPriority(e.target.value)}>{['Low','Medium','High','Critical'].map((option) => <option key={option} value={option}>{option}</option>)}</select></div>
          </div>
          <div className="grid1">
            <div className="form-group"><label>Est. Hours</label><input className="form-control" type="number" min="0" step="0.25" placeholder="0" value={estimatedHours}  onChange={(e) => setEstimatedHours(e.target.value)} /></div>
            
          </div>
          <div className="grid2">
            <div className="form-group"><label>Start Date *</label><input type="date" className="form-control" value={startDate} onClick={(e) => e.target.showPicker?.()} onChange={(e) => setStartDate(e.target.value)} /></div>
            <div className="form-group"><label>End Date *</label><input type="date" className="form-control" value={endDate} onClick={(e) => e.target.showPicker?.()} onChange={(e) => setEndDate(e.target.value)} /></div>
          </div>
        </div>
        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" onClick={save}>Save Task</button>
        </div>
      </div>
    </div>
  );
}

function UserModal({ data, onClose, refresh, showToast, users, departments }) {
  const [name, setName] = useState(data?.name || '');
  const [email, setEmail] = useState(data?.email || '');
  const [role, setRole] = useState(data?.role || 'User');
  const [department, setDepartment] = useState(data?.department || '');
  const [managerId, setManagerId] = useState(data?.managerId || '');
  const [empId, setEmpId] = useState(data?.empId || '');
  const [isActive, setIsActive] = useState(data?.isActive ?? true);
  const [password, setPassword] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const [error, setError] = useState('');

  const save = async () => {
    if (!name.trim()) { setError('Name is required.'); return; }
    if (!email.trim()) { setError('Email is required.'); return; }
    if (!empId.trim()) { setError('Employee ID is required.'); return; }
    
    const payload = { name, email, role, department, managerId, empId, isActive };
    
    try {
      if (data) {
        // Edit existing user
        await DB.table('pp_users').update(data.id, payload);
        showToast('User updated');
      } else {
        // Create new user
        if (!password) { setError('Password is required for new users.'); return; }
        await DB.table('pp_users').create({ ...payload, password });
        showToast('User created');
      }
      refresh();
      onClose();
    } catch (err) {
      setError(err.message || 'Unable to save user.');
    }
  };

  return (
    <div className="modal-overlay">
      <div className="modal" style={{ maxWidth: 520 }}>
        <div className="modal-header"><h3>{data ? 'Edit User' : 'New User'}</h3><button className="btn btn-ghost" onClick={onClose}>{icon('x')}</button></div>
        <div className="modal-body">
          {error ? <div className="alert alert-error">{error}</div> : null}
          <div className="grid2">
            <div className="form-group"><label>Full Name *</label><input className="form-control" placeholder="Full name" value={name} onChange={(e) => { setName(e.target.value); setError(''); }} /></div>
            <div className="form-group"><label>Employee ID *</label><input className="form-control" placeholder="e.g. EMP-001" value={empId} onChange={(e) => { setEmpId(e.target.value); setError(''); }} /></div>
          </div>
          <div className="form-group"><label>Email *</label><input className="form-control" placeholder="email@company.com" value={email} onChange={(e) => { setEmail(e.target.value); setError(''); }} /></div>
          <div className="grid2">
            <div className="form-group"><label>Role</label><select className="form-control" value={role} onChange={(e) => setRole(e.target.value)}>{['Admin','Manager','ProjectLeader','User'].map((option) => <option key={option} value={option}>{option}</option>)}</select></div>
            <div className="form-group"><label>Department</label><select className="form-control" value={department} onChange={(e) => setDepartment(e.target.value)}><option value="">Select department</option>{departments.map((d) => <option key={d.id} value={d.name}>{d.name}</option>)}</select></div>
          </div>
          <div className="form-group"><label>Reporting Manager</label><select className="form-control" value={managerId} onChange={(e) => setManagerId(e.target.value)}><option value="">None / Self</option>{users.filter((u) => ['Admin', 'Manager', 'ProjectLeader'].includes(u.role) && u.id !== data?.id).map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}</select></div>
          {!data && (
            <div className="form-group">
              <label>Password *</label>
              <div className="password-field">
                <input
                  type={showPassword ? 'text' : 'password'}
                  className="form-control"
                  placeholder="Set initial password"
                  value={password}
                  onChange={(e) => { setPassword(e.target.value); setError(''); }}
                />
                <button
                  type="button"
                  className="password-toggle"
                  onClick={() => setShowPassword((s) => !s)}
                  title={showPassword ? 'Hide password' : 'Show password'}
                  tabIndex={-1}
                >
                  {icon(showPassword ? 'eye-off' : 'eye')}
                </button>
              </div>
            </div>
          )}
          {data && (
            <div className="form-group"><label><input type="checkbox" checked={isActive} onChange={(e) => setIsActive(e.target.checked)} style={{ marginRight: 8 }} /> Active account</label></div>
          )}
        </div>
        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" onClick={save}>Save User</button>
        </div>
      </div>
    </div>
  );
}

function ChangeMyPasswordModal({ onClose, showToast }) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [password1, setPassword1] = useState('');
  const [password2, setPassword2] = useState('');
  const [showCurrent, setShowCurrent] = useState(false);
  const [showPassword1, setShowPassword1] = useState(false);
  const [showPassword2, setShowPassword2] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (!currentPassword) { setError('Current password is required.'); return; }
    if (!password1) { setError('New password is required.'); return; }
    if (password1.length < 6) { setError('New password must be at least 6 characters.'); return; }
    if (password1 !== password2) { setError('Passwords do not match.'); return; }

    setSaving(true);
    try {
      await API.fetch('/auth/change-password', {
        method: 'POST',
        body: JSON.stringify({ currentPassword, newPassword: password1 }),
      });
      showToast('Password updated');
      onClose();
    } catch (err) {
      setError(err.message || 'Unable to change password.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-overlay">
      <div className="modal" style={{ maxWidth: 420 }}>
        <div className="modal-header"><h3>Change Password</h3><button className="btn btn-ghost" onClick={onClose}>{icon('x')}</button></div>
        <div className="modal-body">
          {error ? <div className="alert alert-error">{error}</div> : null}
          <div className="form-group">
            <label>Current Password *</label>
            <div className="password-field">
              <input
                type={showCurrent ? 'text' : 'password'}
                className="form-control"
                placeholder="Current password"
                value={currentPassword}
                onChange={(e) => { setCurrentPassword(e.target.value); setError(''); }}
              />
              <button
                type="button"
                className="password-toggle"
                onClick={() => setShowCurrent((s) => !s)}
                title={showCurrent ? 'Hide password' : 'Show password'}
                tabIndex={-1}
              >
                {icon(showCurrent ? 'eye-off' : 'eye')}
              </button>
            </div>
          </div>
          <div className="form-group">
            <label>New Password *</label>
            <div className="password-field">
              <input
                type={showPassword1 ? 'text' : 'password'}
                className="form-control"
                placeholder="New password"
                value={password1}
                onChange={(e) => { setPassword1(e.target.value); setError(''); }}
              />
              <button
                type="button"
                className="password-toggle"
                onClick={() => setShowPassword1((s) => !s)}
                title={showPassword1 ? 'Hide password' : 'Show password'}
                tabIndex={-1}
              >
                {icon(showPassword1 ? 'eye-off' : 'eye')}
              </button>
            </div>
          </div>
          <div className="form-group">
            <label>Confirm New Password *</label>
            <div className="password-field">
              <input
                type={showPassword2 ? 'text' : 'password'}
                className="form-control"
                placeholder="Confirm new password"
                value={password2}
                onChange={(e) => { setPassword2(e.target.value); setError(''); }}
              />
              <button
                type="button"
                className="password-toggle"
                onClick={() => setShowPassword2((s) => !s)}
                title={showPassword2 ? 'Hide password' : 'Show password'}
                tabIndex={-1}
              >
                {icon(showPassword2 ? 'eye-off' : 'eye')}
              </button>
            </div>
          </div>
        </div>
        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={onClose} disabled={saving}>Cancel</button>
          <button className="btn btn-primary" onClick={save} disabled={saving}>{saving ? 'Updating...' : 'Update Password'}</button>
        </div>
      </div>
    </div>
  );
}

function ResetPasswordModal({ userId, userName, onClose, showToast, title }) {
  const [password1, setPassword1] = useState('');
  const [password2, setPassword2] = useState('');
  const [showPassword1, setShowPassword1] = useState(false);
  const [showPassword2, setShowPassword2] = useState(false);
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const save = async () => {
    if (!password1) { setError('Password is required.'); return; }
    if (password1.length < 6) { setError('Password must be at least 6 characters.'); return; }
    if (password1 !== password2) { setError('Passwords do not match.'); return; }

    setSaving(true);
    try {
      // Use the dedicated reset-password endpoint — it bcrypt-hashes server-side.
      // (PATCH /api/users/:id deliberately does not accept password fields.)
      await API.fetch(`/users/${userId}/reset-password`, {
        method: 'POST',
        body: JSON.stringify({ newPassword: password1 }),
      });
      showToast('Password updated');
      onClose();
    } catch (err) {
      setError(err.message || 'Unable to reset password.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-overlay">
      <div className="modal" style={{ maxWidth: 420 }}>
        <div className="modal-header"><h3>{title || 'Reset Password'}{userName ? ` — ${userName}` : ''}</h3><button className="btn btn-ghost" onClick={onClose}>{icon('x')}</button></div>
        <div className="modal-body">
          {error ? <div className="alert alert-error">{error}</div> : null}
          <div className="form-group">
            <label>New Password *</label>
            <div className="password-field">
              <input
                type={showPassword1 ? 'text' : 'password'}
                className="form-control"
                placeholder="New password"
                value={password1}
                onChange={(e) => { setPassword1(e.target.value); setError(''); }}
              />
              <button
                type="button"
                className="password-toggle"
                onClick={() => setShowPassword1((s) => !s)}
                title={showPassword1 ? 'Hide password' : 'Show password'}
                tabIndex={-1}
              >
                {icon(showPassword1 ? 'eye-off' : 'eye')}
              </button>
            </div>
          </div>
          <div className="form-group">
            <label>Confirm Password *</label>
            <div className="password-field">
              <input
                type={showPassword2 ? 'text' : 'password'}
                className="form-control"
                placeholder="Confirm password"
                value={password2}
                onChange={(e) => { setPassword2(e.target.value); setError(''); }}
              />
              <button
                type="button"
                className="password-toggle"
                onClick={() => setShowPassword2((s) => !s)}
                title={showPassword2 ? 'Hide password' : 'Show password'}
                tabIndex={-1}
              >
                {icon(showPassword2 ? 'eye-off' : 'eye')}
              </button>
            </div>
          </div>
        </div>
        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={onClose} disabled={saving}>Cancel</button>
          <button className="btn btn-primary" onClick={save} disabled={saving}>{saving ? 'Updating...' : 'Update Password'}</button>
        </div>
      </div>
    </div>
  );
}

function AssignmentModal({ data, onClose, refresh, showToast, projects, tasks, users, user, assignments }) {
  const isEdit = !!data;
  const [selectedUser, setSelectedUser] = useState(data?.userId || '');
  const [taskId, setTaskId] = useState(data?.taskId || '');
  const [projectId, setProjectId] = useState(data?.projectId || '');
  const [assignedHours, setAssignedHours] = useState(data?.assignedHours ?? '');
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const selectedTask = tasks.find((t) => t.id === taskId);
  const alreadyAssigned = useMemo(() => (assignments || [])
    .filter((a) => a.taskId === taskId && (!isEdit || a.id !== data.id))
    .reduce((sum, a) => sum + parseFloat(a.assignedHours || 0), 0), [assignments, taskId, isEdit, data]);
  const remainingHours = selectedTask ? Math.max(0, parseFloat(selectedTask.estimatedHours || 0) - alreadyAssigned) : null;

  const save = async () => {
    if (!selectedUser) { setError('User is required.'); return; }
    if (!taskId) { setError('Task is required.'); return; }
    if (!projectId) { setError('Project is required.'); return; }
    setSaving(true);
    try {
      if (isEdit) {
        // The backend only allows assigned_hours to change on an existing
        // assignment — user/task/project are fixed once created.
        await DB.table('pp_assignments').update(data.id, { assignedHours: assignedHours || 0 });
        showToast('Assignment updated');
      } else {
        await DB.table('pp_assignments').create({ userId: selectedUser, taskId, projectId, assignedBy: user.id, assignedHours: assignedHours || 0 });
        showToast('Assignment created');
      }
      refresh();
      onClose();
    } catch (err) {
      setError(err.message || 'Unable to save assignment.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-overlay">
      <div className="modal" style={{ maxWidth: 520 }}>
        <div className="modal-header">
          <h3>{isEdit ? 'Edit Assignment' : 'New Assignment'}</h3>
          <button className="btn btn-ghost" onClick={onClose}>
            {icon("x")}
          </button>
        </div>
        <div className="modal-body">
          {error ? <div className="alert alert-error">{error}</div> : null}
          <div className="form-group">
            <label>User</label>
            {isEdit ? (
              <input className="form-control" disabled value={users.find((u) => u.id === selectedUser)?.name || '—'} />
            ) : (
              <UserSearchSelect
                users={users.filter((u) => u.isActive)}
                value={selectedUser}
                onChange={setSelectedUser}
                emptyLabel="Select user"
              />
            )}
          </div>
          <div className="form-group">
            <label>Project</label>
            <SearchSelect
              items={projects}
              value={projectId}
              onChange={(id) => { setProjectId(id); setTaskId(''); }}
              getLabel={(project) => project.name}
              placeholder="Search by project name..."
              emptyLabel="Select project"
              disabled={isEdit}
            />
          </div>
          <div className="form-group">
  <label>Task</label>
  <SearchSelect
    items={tasks.filter((task) => task.projectId === projectId)}
    value={taskId}
    onChange={setTaskId}
    getLabel={(task) => task.name}
    placeholder="Search by task name..."
    emptyLabel="Select task"
    disabled={!projectId || isEdit}
  />
  {isEdit ? <p className="text-muted" style={{ fontSize: 12, marginTop: 6 }}>User, project and task can't be changed — remove and re-create the assignment instead.</p> : null}
</div>
          <div className="form-group">
            <label>Assigned Hours</label>
            <input
              className="form-control"
              type="number"
              min="0"
              step="0.25"
              placeholder="0"
              value={assignedHours}
              onChange={(e) => setAssignedHours(e.target.value)}
            />
            {selectedTask ? (
              <p className="text-muted" style={{ fontSize: 12, marginTop: 6 }}>
                Task estimate: {parseFloat(selectedTask.estimatedHours || 0)}h · Already assigned: {alreadyAssigned}h · Remaining: {remainingHours}h
              </p>
            ) : null}
          </div>
        </div>
        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={onClose} disabled={saving}>
            Cancel
          </button>
          <button className="btn btn-primary" onClick={save} disabled={saving}>
            {saving ? 'Saving...' : (isEdit ? 'Save Changes' : 'Save Assignment')}
          </button>
        </div>
      </div>
    </div>
  );
}

function TimeLogModal({ user, projects, tasks, assignments = [], data, prefill, contextLabel, onClose, onSaved }) {
  const isEdit = !!data;
  const [projectId, setProjectId] = useState(data?.projectId || prefill?.projectId || '');
  const [taskId, setTaskId] = useState(data?.taskId || prefill?.taskId || '');
  const [date, setDate] = useState(data?.date ? localDateStr(data.date) : localDateStr());
  const [hours, setHours] = useState(data?.hours ?? '');
  const [notes, setNotes] = useState(data?.notes || '');
  const [error, setError] = useState('');

  // Only offer projects/tasks the user is actually assigned to — logging
  // time against work nobody assigned them doesn't make sense. When editing
  // an existing entry (or arriving via a prefill from a specific assignment),
  // that project/task stays selectable even if the assignment was since removed.
  const myAssignments = useMemo(() => assignments.filter((a) => a.userId === user.id), [assignments, user.id]);
  const assignedProjectIds = useMemo(() => new Set(myAssignments.map((a) => a.projectId)), [myAssignments]);
  const scopedProjects = useMemo(() => {
    const list = projects.filter((p) => assignedProjectIds.has(p.id));
    if (projectId && !assignedProjectIds.has(projectId)) {
      const current = projects.find((p) => p.id === projectId);
      if (current) return [current, ...list];
    }
    return list;
  }, [projects, assignedProjectIds, projectId]);
  const assignedTaskIdsForProject = useMemo(
    () => new Set(myAssignments.filter((a) => a.projectId === projectId).map((a) => a.taskId)),
    [myAssignments, projectId]
  );
  const scopedTasks = useMemo(() => {
    const list = tasks.filter((task) => task.projectId === projectId && assignedTaskIdsForProject.has(task.id));
    if (taskId && !assignedTaskIdsForProject.has(taskId)) {
      const current = tasks.find((t) => t.id === taskId);
      if (current) return [current, ...list];
    }
    return list;
  }, [tasks, projectId, assignedTaskIdsForProject, taskId]);
  const hasNoAssignments = !isEdit && myAssignments.length === 0;

  const save = async () => {
    if (!projectId) { setError('Project is required.'); return; }
    if (!taskId) { setError('Task is required.'); return; }
    if (!date) { setError('Date is required.'); return; }
    if (!hours || Number(hours) <= 0) { setError('Hours must be greater than zero.'); return; }
    try {
      if (isEdit) {
        await DB.table('pp_timelogs').update(data.id, { projectId, taskId, date, hours: Number(hours), notes });
      } else {
        await DB.table('pp_timelogs').create({ projectId, taskId, userId: user.id, date, hours: Number(hours), notes });
      }
      onSaved();
    } catch (err) {
      setError(err.message || 'Unable to save time entry.');
    }
  };

  return (
    <div className="modal-overlay">
      <div className="modal" style={{ maxWidth: 520 }}>
        <div className="modal-header"><h3>{isEdit ? 'Edit Time Entry' : 'Log Time'}</h3><button className="btn btn-ghost" onClick={onClose}>{icon('x')}</button></div>
        <div className="modal-body">
          {contextLabel ? <p className="text-muted" style={{ marginTop: -4, marginBottom: 14 }}>{contextLabel}</p> : null}
          {error ? <div className="alert alert-error">{error}</div> : null}
          {hasNoAssignments ? (
            <div className="alert alert-error">You don't have any task assignments yet — ask your manager to assign you a task before logging time.</div>
          ) : null}
          <div className="form-group">
            <label>Project</label>
            <SearchSelect
              items={scopedProjects}
              value={projectId}
              onChange={(id) => { setProjectId(id); setTaskId(''); }}
              getLabel={(project) => project.name}
              placeholder="Search by project name..."
              emptyLabel="Select project"
              disabled={hasNoAssignments}
            />
          </div>
          <div className="form-group">
            <label>Task</label>
            <SearchSelect
              items={scopedTasks}
              value={taskId}
              onChange={setTaskId}
              getLabel={(task) => task.name}
              placeholder="Search by task name..."
              emptyLabel="Select task"
              disabled={!projectId || hasNoAssignments}
            />
          </div>
          <div className="grid2">
            <div className="form-group"><label>Date</label><input type="date" className="form-control" value={date} onClick={(e) => e.target.showPicker?.()} onChange={(e) => setDate(e.target.value)} /></div>
            <div className="form-group"><label>Hours</label><input type="number" className="form-control" min="0" step="0.25" value={hours} onChange={(e) => setHours(e.target.value)} /></div>
          </div>
          <div className="form-group"><label>Notes</label><textarea className="form-control" rows="3" value={notes} onChange={(e) => setNotes(e.target.value)} /></div>
        </div>
        <div className="modal-footer">
          <button className="btn btn-secondary" onClick={onClose}>Cancel</button>
          <button className="btn btn-primary" onClick={save} disabled={hasNoAssignments}>{isEdit ? 'Save Changes' : 'Save'}</button>
        </div>
      </div>
    </div>
  );
}

function getCurrentWeekKey() {
  const today = new Date();
  const year = today.getFullYear();
  const week = Math.ceil((((today - new Date(year, 0, 1)) / 86400000) + new Date(year, 0, 1).getDay() + 1) / 7);
  return `${year}-W${String(week).padStart(2, '0')}`;
}

function getOrCreateTimesheet(userId, weekKey) {
  const sheetTable = DB.table('pp_timesheets');
  const existing = sheetTable.where((ts) => ts.userId === userId && ts.weekStart === weekKey);
  if (existing.length > 0) return existing[0];
  return sheetTable.create({ userId, weekStart: weekKey, status: 'Draft', totalHours: 0, submittedAt: null, reviewedAt: null, reviewedBy: null, rejectedReason: '' });
}

export default App;
export { ErrorBoundary };