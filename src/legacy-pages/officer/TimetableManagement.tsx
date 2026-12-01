"use client";

import { useState, useEffect, useCallback } from 'react';
import { Search, Plus, RefreshCw, MapPin, XCircle, WifiOff, AlertTriangle, CheckCircle2 } from 'lucide-react';
import { Layout } from '../../components/layout/Layout';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { Modal } from '../../components/ui/Modal';
import { Input, Select } from '../../components/ui/Input';
import { TimetableStatusBadge } from '../../components/ui/StatusBadge';
import { useAuth } from '../../contexts/AuthContext';
import { apiClient, ApiError } from '../../lib/api-client';
import { normalizeTimetableEntry } from '../../hooks/use-timetable';
import { TIMETABLE_ENTRIES, COURSES, COHORTS, VENUES } from '../../data/mock';
import { DAY_LABELS, formatTime, DAY_ORDER } from '../../lib/utils';
import type { TimetableEntry, Day } from '../../types';

const DAY_INDEX: Record<Day, number> = {
  MONDAY: 1,
  TUESDAY: 2,
  WEDNESDAY: 3,
  THURSDAY: 4,
  FRIDAY: 5,
  SATURDAY: 6,
};

function dateForDayInSameWeek(baseDateIso: string, targetDay: Day): string {
  const base = new Date(`${baseDateIso}T00:00:00.000Z`);
  if (Number.isNaN(base.getTime())) return baseDateIso;
  const diff = DAY_INDEX[targetDay] - base.getUTCDay();
  base.setUTCDate(base.getUTCDate() + diff);
  return base.toISOString().slice(0, 10);
}

function dayFromIsoDate(dateIso: string): Day | null {
  const parsed = new Date(`${dateIso}T00:00:00.000Z`);
  if (Number.isNaN(parsed.getTime())) return null;
  const utcDay = parsed.getUTCDay();
  const match = (Object.entries(DAY_INDEX) as Array<[Day, number]>).find(([, idx]) => idx === utcDay);
  return match ? match[0] : null;
}

interface CatalogCourse {
  id: string;
  code: string;
  title: string;
}

interface CatalogCohort {
  id: string;
  code: string;
  name: string;
}

interface CatalogVenue {
  id: string;
  code: string;
  name: string;
  building: string;
  capacity: number;
  isActive: boolean;
  isUnderMaintenance?: boolean;
}

interface CatalogLecturer {
  id: string;
  fullName: string;
  institutionalId: string;
}

export function TimetableManagement() {
  const { mode } = useAuth();
  const [entries, setEntries] = useState<TimetableEntry[]>([]);
  const [courses, setCourses] = useState<CatalogCourse[]>([]);
  const [cohorts, setCohorts] = useState<CatalogCohort[]>([]);
  const [venues, setVenues] = useState<CatalogVenue[]>([]);
  const [lecturers, setLecturers] = useState<CatalogLecturer[]>([]);
  const [activePeriod, setActivePeriod] = useState<{ id: string; name: string } | null>(null);

  const [search, setSearch] = useState('');
  const [dayFilter, setDayFilter] = useState('ALL');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [cohortFilter, setCohortFilter] = useState('ALL');

  const [showNewModal, setShowNewModal] = useState(false);
  const [showRescheduleModal, setShowRescheduleModal] = useState(false);
  const [showCancelModal, setShowCancelModal] = useState(false);
  const [showMoveVenueModal, setShowMoveVenueModal] = useState(false);
  const [selectedEntry, setSelectedEntry] = useState<TimetableEntry | null>(null);

  const [cancelReason, setCancelReason] = useState('');
  const [newVenueId, setNewVenueId] = useState('');
  const [newDay, setNewDay] = useState<Day>('MONDAY');
  const [rescheduleReplacementDate, setRescheduleReplacementDate] = useState('');
  const [rescheduleReason, setRescheduleReason] = useState('Rescheduled by timetable officer');
  const [newStartTime, setNewStartTime] = useState('');
  const [newEndTime, setNewEndTime] = useState('');

  // New Entry modal state
  const [createCourseId, setCreateCourseId] = useState('');
  const [createCohortId, setCreateCohortId] = useState('');
  const [createLecturerId, setCreateLecturerId] = useState('');
  const [createVenueId, setCreateVenueId] = useState('');
  const [createDay, setCreateDay] = useState<Day>('MONDAY');
  const [createStartTime, setCreateStartTime] = useState('08:00');
  const [createEndTime, setCreateEndTime] = useState('10:00');
  const [slotConflicts, setSlotConflicts] = useState<Array<{ type: string; details?: string }>>([]);
  const [slotValidated, setSlotValidated] = useState(false);
  const [slotValidating, setSlotValidating] = useState(false);
  const [slotValidationError, setSlotValidationError] = useState<string | null>(null);

  const [actionError, setActionError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [isLoading, setIsLoading] = useState(true);
  const [isOffline, setIsOffline] = useState(false);

  const fetchAll = useCallback(async () => {
    setIsLoading(true);
    if (mode === 'mock') {
      setEntries(TIMETABLE_ENTRIES);
      setCourses(COURSES.map(c => ({ id: c.id, code: c.code, title: c.title })));
      setCohorts(COHORTS.map(c => ({ id: c.id, code: c.code, name: c.name })));
      setVenues(VENUES.filter(v => v.active).map(v => ({
        id: v.id,
        code: v.code,
        name: v.name,
        building: v.building,
        capacity: v.capacity,
        isActive: v.active,
      })));
      const demoLecturers = Array.from(
        new Map(
          TIMETABLE_ENTRIES.map(e => [
            e.lecturer.id,
            { id: e.lecturer.id, fullName: e.lecturer.name, institutionalId: e.lecturer.identifier },
          ])
        ).values()
      );
      setLecturers(demoLecturers);
      setActivePeriod({ id: 'mock-period', name: 'Demo Academic Period' });
      setIsOffline(false);
      setIsLoading(false);
      return;
    }
    try {
      const [entriesRes, coursesRes, cohortsRes, venuesRes, lecturersRes, periodRes] = await Promise.all([
        apiClient.timetableEntries.list(),
        apiClient.catalog.courses().catch(() => ({ items: [] })),
        apiClient.catalog.cohorts().catch(() => ({ items: [] })),
        apiClient.venues.list({ limit: 100 }).catch(() => ({ items: [] })),
        apiClient.catalog.lecturers().catch(() => ({ items: [] })),
        apiClient.catalog.academicPeriod().catch(() => ({ period: null })),
      ]);

      setEntries(Array.isArray(entriesRes?.items) ? entriesRes.items.map(normalizeTimetableEntry) : []);
      setCourses(coursesRes.items ?? []);
      setCohorts(cohortsRes.items ?? []);
      setVenues((venuesRes.items ?? []).filter((v: CatalogVenue) => v.isActive && !v.isUnderMaintenance));
      setLecturers(lecturersRes.items ?? []);
      setActivePeriod(periodRes?.period ?? null);
      setIsOffline(false);
    } catch {
      setIsOffline(true);
    } finally {
      setIsLoading(false);
    }
  }, [mode]);

  useEffect(() => {
    fetchAll();
  }, [fetchAll]);

  // Live slot conflict check for New Entry modal
  useEffect(() => {
    if (!showNewModal || !createCohortId || !createLecturerId || !createVenueId || !createStartTime || !createEndTime) {
      setSlotConflicts([]);
      setSlotValidated(false);
      setSlotValidating(false);
      setSlotValidationError(null);
      return;
    }
    if (createEndTime <= createStartTime) {
      setSlotConflicts([{ type: 'INVALID_TIME', details: 'End time must be later than start time.' }]);
      setSlotValidated(false);
      setSlotValidating(false);
      setSlotValidationError(null);
      return;
    }

    if (mode === 'mock') {
      setSlotConflicts([]);
      setSlotValidated(true);
      setSlotValidating(false);
      setSlotValidationError(null);
      return;
    }

    let cancelled = false;
    setSlotValidating(true);
    setSlotValidated(false);
    setSlotValidationError(null);

    const timer = setTimeout(async () => {
      try {
        const result = await apiClient.timetables.validateSlot({
          periodId: activePeriod?.id,
          cohortId: createCohortId,
          lecturerId: createLecturerId,
          venueId: createVenueId,
          day: createDay,
          startTime: createStartTime,
          endTime: createEndTime,
        });
        if (!cancelled) {
          setSlotConflicts(result.conflicts ?? []);
          setSlotValidated(true);
          setSlotValidationError(null);
        }
      } catch (err) {
        if (!cancelled) {
          setSlotValidated(false);
          setSlotValidationError(
            err instanceof ApiError ? err.message : 'Unable to verify slot conflicts with the server. Please retry.'
          );
        }
      } finally {
        if (!cancelled) {
          setSlotValidating(false);
        }
      }
    }, 250);

    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [showNewModal, mode, activePeriod?.id, createCohortId, createLecturerId, createVenueId, createDay, createStartTime, createEndTime]);

  const filtered = entries.filter(e => {
    const matchSearch = !search ||
      e.course.title.toLowerCase().includes(search.toLowerCase()) ||
      e.course.code.toLowerCase().includes(search.toLowerCase()) ||
      e.cohort.code.toLowerCase().includes(search.toLowerCase()) ||
      e.lecturer.name.toLowerCase().includes(search.toLowerCase()) ||
      e.venue.code.toLowerCase().includes(search.toLowerCase());
    const matchDay = dayFilter === 'ALL' || e.day === dayFilter;
    const matchStatus = statusFilter === 'ALL' || e.status === statusFilter;
    const matchCohort = cohortFilter === 'ALL' || e.cohortId === cohortFilter;
    return matchSearch && matchDay && matchStatus && matchCohort;
  }).sort((a, b) => DAY_ORDER.indexOf(a.day) - DAY_ORDER.indexOf(b.day) || a.startTime.localeCompare(b.startTime));

  async function handleCreateEntry() {
    if (!createCourseId || !createCohortId || !createLecturerId || !createVenueId) {
      setActionError('Please select a course, cohort, lecturer, and venue.');
      return;
    }
    setIsSubmitting(true);
    setActionError(null);
    try {
      await apiClient.timetableEntries.create({
        periodId: activePeriod?.id,
        courseId: createCourseId,
        cohortId: createCohortId,
        lecturerId: createLecturerId,
        venueId: createVenueId,
        day: createDay,
        startTime: createStartTime,
        endTime: createEndTime,
      });
      setShowNewModal(false);
      setCreateCourseId('');
      setCreateCohortId('');
      setCreateLecturerId('');
      setCreateVenueId('');
      await fetchAll();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Failed to create timetable entry.');
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleCancel() {
    if (!selectedEntry || !cancelReason.trim()) return;
    setIsSubmitting(true);
    setActionError(null);
    try {
      await apiClient.timetableEntries.cancel(selectedEntry.id, {
        occurrenceDate: selectedEntry.occurrenceDate || new Date().toISOString().slice(0, 10),
        expectedVersion: selectedEntry.version ?? 1,
        reason: cancelReason.trim(),
      });
      setShowCancelModal(false);
      setSelectedEntry(null);
      setCancelReason('');
      await fetchAll();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Failed to cancel class occurrence.');
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleMoveVenue() {
    if (!selectedEntry || !newVenueId) return;
    setIsSubmitting(true);
    setActionError(null);
    try {
      await apiClient.timetableEntries.update(selectedEntry.id, {
        venueId: newVenueId,
        expectedVersion: selectedEntry.version ?? 1,
        reason: 'Venue updated by timetable officer',
      });
      setShowMoveVenueModal(false);
      setSelectedEntry(null);
      setNewVenueId('');
      await fetchAll();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Failed to update venue.');
    } finally {
      setIsSubmitting(false);
    }
  }

  async function handleReschedule() {
    if (!selectedEntry || !newStartTime || !newEndTime || !rescheduleReason.trim()) return;
    setIsSubmitting(true);
    setActionError(null);
    try {
      const occurrenceDate =
        selectedEntry.occurrenceDate || dateForDayInSameWeek(new Date().toISOString().slice(0, 10), selectedEntry.day);
      const replacementDate = rescheduleReplacementDate || dateForDayInSameWeek(occurrenceDate, newDay);

      await apiClient.timetableEntries.reschedule(selectedEntry.id, {
        occurrenceDate,
        expectedVersion: selectedEntry.version ?? 1,
        replacementDate,
        startTime: newStartTime,
        endTime: newEndTime,
        reason: rescheduleReason.trim(),
      });
      setShowRescheduleModal(false);
      setSelectedEntry(null);
      setNewStartTime('');
      setNewEndTime('');
      setRescheduleReplacementDate('');
      await fetchAll();
    } catch (err) {
      setActionError(err instanceof ApiError ? err.message : 'Failed to reschedule class occurrence.');
    } finally {
      setIsSubmitting(false);
    }
  }

  const dayOptions = [
    { value: 'ALL', label: 'All Days' },
    ...DAY_ORDER.map(d => ({ value: d, label: DAY_LABELS[d] })),
  ];

  const statusOptions = [
    { value: 'ALL', label: 'All Statuses' },
    { value: 'ACTIVE', label: 'Active' },
    { value: 'RESCHEDULED', label: 'Rescheduled' },
    { value: 'CANCELLED', label: 'Cancelled' },
    { value: 'POSTPONED', label: 'Postponed' },
  ];

  const cohortOptions = [
    { value: 'ALL', label: 'All Cohorts' },
    ...cohorts.map(c => ({ value: c.id, label: c.code })),
  ];

  return (
    <Layout breadcrumb={[{ label: 'Dashboard', to: '/dashboard' }, { label: 'Timetable Management' }]}>
      {isOffline && (
        <div className="bg-amber-50 text-amber-900 text-xs px-3.5 py-2.5 rounded-xl flex items-center gap-2 border border-amber-200 mb-5 shadow-sm">
          <WifiOff size={15} className="text-amber-600 flex-shrink-0" />
          <span>Unable to reach the server. Timetable changes cannot be saved while offline.</span>
        </div>
      )}
      <div className="mb-5 flex flex-col sm:flex-row sm:items-center gap-3">
        <div>
          <h1 className="font-display text-2xl text-slate-900">Timetable Management</h1>
          <p className="text-slate-500 text-sm">
            {activePeriod?.name ? `${activePeriod.name} · ` : ''}{filtered.length} entries
          </p>
        </div>
        <div className="sm:ml-auto">
          <Button onClick={() => { setActionError(null); setShowNewModal(true); }}>
            <Plus size={16} /> New Entry
          </Button>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-wrap gap-3 mb-5">
        <div className="relative flex-1 min-w-48">
          <Search size={15} className="absolute left-3 top-1/2 -translate-y-1/2 text-slate-400" />
          <input
            type="search"
            placeholder="Search courses, lecturers, venues..."
            value={search}
            onChange={e => setSearch(e.target.value)}
            className="w-full pl-9 pr-3 py-2 text-sm rounded-lg border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-[#3b6fd4]"
          />
        </div>
        <select value={dayFilter} onChange={e => setDayFilter(e.target.value)} className="px-3 py-2 text-sm rounded-lg border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-[#3b6fd4]">
          {dayOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        <select value={statusFilter} onChange={e => setStatusFilter(e.target.value)} className="px-3 py-2 text-sm rounded-lg border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-[#3b6fd4]">
          {statusOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
        <select value={cohortFilter} onChange={e => setCohortFilter(e.target.value)} className="px-3 py-2 text-sm rounded-lg border border-slate-200 bg-white focus:outline-none focus:ring-2 focus:ring-[#3b6fd4]">
          {cohortOptions.map(o => <option key={o.value} value={o.value}>{o.label}</option>)}
        </select>
      </div>

      <Card padding="none">
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-slate-200 bg-slate-50">
                {['Course', 'Cohort', 'Day', 'Time', 'Venue', 'Lecturer', 'Status', 'Actions'].map(h => (
                  <th key={h} className="px-4 py-3 text-left text-xs font-semibold text-slate-500 uppercase tracking-wider whitespace-nowrap">{h}</th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map(e => (
                <tr key={`${e.id}-${e.occurrenceDate || e.day}`} className="hover:bg-slate-50 transition-colors group">
                  <td className="px-4 py-3">
                    <p className="font-medium text-slate-900">{e.course.title}</p>
                    <p className="text-xs text-slate-500 font-mono">{e.course.code}</p>
                  </td>
                  <td className="px-4 py-3 text-xs text-slate-600">{e.cohort.code}</td>
                  <td className="px-4 py-3 text-slate-600 whitespace-nowrap">{DAY_LABELS[e.day]}</td>
                  <td className="px-4 py-3 text-slate-600 whitespace-nowrap text-xs">{formatTime(e.startTime)}–{formatTime(e.endTime)}</td>
                  <td className="px-4 py-3">
                    <p className="text-slate-900 font-medium">{e.venue.code}</p>
                    <p className="text-xs text-slate-400">{e.venue.building}</p>
                  </td>
                  <td className="px-4 py-3 text-slate-600 whitespace-nowrap">
                    <p>{e.lecturer.name.split(' ').slice(0, 2).join(' ')}</p>
                  </td>
                  <td className="px-4 py-3"><TimetableStatusBadge status={e.status} /></td>
                  <td className="px-4 py-3">
                    <div className="flex items-center gap-1 opacity-0 group-hover:opacity-100 transition-opacity">
                      {e.status !== 'CANCELLED' && (
                        <>
                          <button
                            onClick={() => {
                              const occDate = e.occurrenceDate || dateForDayInSameWeek(new Date().toISOString().slice(0, 10), e.day);
                              setActionError(null);
                              setSelectedEntry(e);
                              setNewDay(e.day);
                              setRescheduleReplacementDate(occDate);
                              setRescheduleReason('Rescheduled by timetable officer');
                              setNewStartTime(e.startTime);
                              setNewEndTime(e.endTime);
                              setShowRescheduleModal(true);
                            }}
                            className="p-1.5 rounded text-slate-500 hover:bg-amber-100 hover:text-amber-700 transition-colors"
                            title="Reschedule"
                          >
                            <RefreshCw size={14} />
                          </button>
                          <button
                            onClick={() => { setActionError(null); setSelectedEntry(e); setShowMoveVenueModal(true); setNewVenueId(e.venueId); }}
                            className="p-1.5 rounded text-slate-500 hover:bg-blue-100 hover:text-blue-700 transition-colors"
                            title="Move venue"
                          >
                            <MapPin size={14} />
                          </button>
                          <button
                            onClick={() => { setActionError(null); setSelectedEntry(e); setShowCancelModal(true); }}
                            className="p-1.5 rounded text-slate-500 hover:bg-red-100 hover:text-red-600 transition-colors"
                            title="Cancel"
                          >
                            <XCircle size={14} />
                          </button>
                        </>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!isLoading && filtered.length === 0 && (
            <div className="text-center py-10 text-slate-400 text-sm">No timetable entries match your filters</div>
          )}
          {isLoading && (
            <div className="text-center py-10 text-slate-400 text-sm">Loading timetable entries...</div>
          )}
        </div>
      </Card>

      {/* Cancel modal */}
      <Modal
        open={showCancelModal}
        onClose={() => { setShowCancelModal(false); setCancelReason(''); setActionError(null); }}
        title="Cancel Class"
        footer={
          <>
            <Button variant="outline" size="sm" onClick={() => setShowCancelModal(false)}>Cancel</Button>
            <Button variant="danger" size="sm" onClick={handleCancel} disabled={isSubmitting || !cancelReason.trim()}>
              {isSubmitting ? 'Cancelling...' : 'Confirm Cancellation'}
            </Button>
          </>
        }
      >
        {selectedEntry && (
          <div className="space-y-4">
            <div className="p-3 bg-slate-50 rounded-lg text-sm">
              <p className="font-medium text-slate-900">{selectedEntry.course.title}</p>
              <p className="text-slate-500 text-xs mt-0.5">{DAY_LABELS[selectedEntry.day]} · {formatTime(selectedEntry.startTime)} – {formatTime(selectedEntry.endTime)} · {selectedEntry.venue.code}</p>
            </div>
            {actionError && <p className="text-xs text-red-600 bg-red-50 p-2.5 rounded-lg">{actionError}</p>}
            <div className="flex flex-col gap-1">
              <label className="text-sm font-medium text-slate-700">Cancellation Reason <span className="text-red-500">*</span></label>
              <textarea
                value={cancelReason}
                onChange={e => setCancelReason(e.target.value)}
                rows={3}
                placeholder="Provide a reason for cancellation..."
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3b6fd4] resize-none"
              />
            </div>
            <p className="text-xs text-slate-500">Affected students and the lecturer will be notified.</p>
          </div>
        )}
      </Modal>

      {/* Move venue modal */}
      <Modal
        open={showMoveVenueModal}
        onClose={() => { setShowMoveVenueModal(false); setActionError(null); }}
        title="Move Venue"
        footer={
          <>
            <Button variant="outline" size="sm" onClick={() => setShowMoveVenueModal(false)}>Cancel</Button>
            <Button size="sm" onClick={handleMoveVenue} disabled={isSubmitting || !newVenueId}>
              {isSubmitting ? 'Saving...' : 'Confirm Venue Change'}
            </Button>
          </>
        }
      >
        {selectedEntry && (
          <div className="space-y-4">
            <div className="p-3 bg-slate-50 rounded-lg text-sm">
              <p className="font-medium">{selectedEntry.course.title}</p>
              <p className="text-slate-500 text-xs">{DAY_LABELS[selectedEntry.day]} · Current venue: {selectedEntry.venue.code}</p>
            </div>
            {actionError && <p className="text-xs text-red-600 bg-red-50 p-2.5 rounded-lg">{actionError}</p>}
            <Select
              label="New Venue"
              value={newVenueId}
              onChange={e => setNewVenueId(e.target.value)}
              options={venues.map(v => ({ value: v.id, label: `${v.code} – ${v.name} (Cap: ${v.capacity})` }))}
            />
          </div>
        )}
      </Modal>

      {/* Reschedule modal */}
      <Modal
        open={showRescheduleModal}
        onClose={() => { setShowRescheduleModal(false); setActionError(null); }}
        title="Reschedule Class"
        footer={
          <>
            <Button variant="outline" size="sm" onClick={() => setShowRescheduleModal(false)}>Cancel</Button>
            <Button
              size="sm"
              onClick={handleReschedule}
              disabled={isSubmitting || !newStartTime || !newEndTime || !rescheduleReason.trim()}
            >
              {isSubmitting ? 'Rescheduling...' : 'Confirm Reschedule'}
            </Button>
          </>
        }
      >
        {selectedEntry && (
          <div className="space-y-4">
            <div className="p-3 bg-slate-50 rounded-lg text-sm">
              <p className="font-medium">{selectedEntry.course.title}</p>
              <p className="text-slate-500 text-xs">Original: {DAY_LABELS[selectedEntry.day]} · {formatTime(selectedEntry.startTime)} – {formatTime(selectedEntry.endTime)}</p>
            </div>
            {actionError && <p className="text-xs text-red-600 bg-red-50 p-2.5 rounded-lg">{actionError}</p>}
            <div className="grid grid-cols-2 gap-3">
              <Select
                label="New Day"
                value={newDay}
                onChange={e => {
                  const nextDay = e.target.value as Day;
                  setNewDay(nextDay);
                  const baseOcc = selectedEntry.occurrenceDate || new Date().toISOString().slice(0, 10);
                  setRescheduleReplacementDate(dateForDayInSameWeek(baseOcc, nextDay));
                }}
                options={DAY_ORDER.map(d => ({ value: d, label: DAY_LABELS[d] }))}
              />
              <Input
                label="Replacement Date"
                type="date"
                value={rescheduleReplacementDate}
                onChange={e => {
                  const nextDate = e.target.value;
                  setRescheduleReplacementDate(nextDate);
                  const syncedDay = dayFromIsoDate(nextDate);
                  if (syncedDay) setNewDay(syncedDay);
                }}
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <Input label="New Start Time" type="time" value={newStartTime} onChange={e => setNewStartTime(e.target.value)} />
              <Input label="New End Time" type="time" value={newEndTime} onChange={e => setNewEndTime(e.target.value)} />
            </div>
            <div className="flex flex-col gap-1">
              <label className="text-sm font-medium text-slate-700">Reason <span className="text-red-500">*</span></label>
              <input
                type="text"
                value={rescheduleReason}
                onChange={e => setRescheduleReason(e.target.value)}
                placeholder="Reason for rescheduling..."
                className="w-full rounded-md border border-slate-300 px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-[#3b6fd4]"
              />
            </div>
          </div>
        )}
      </Modal>

      {/* New Entry modal */}
      <Modal
        open={showNewModal}
        onClose={() => { setShowNewModal(false); setActionError(null); }}
        title="New Timetable Entry"
        size="lg"
        footer={
          <>
            <Button variant="outline" size="sm" onClick={() => setShowNewModal(false)}>Cancel</Button>
            <Button
              size="sm"
              onClick={handleCreateEntry}
              disabled={
                isSubmitting ||
                slotValidating ||
                !slotValidated ||
                Boolean(slotValidationError) ||
                slotConflicts.length > 0 ||
                !createCourseId ||
                !createCohortId ||
                !createLecturerId ||
                !createVenueId
              }
            >
              {isSubmitting ? 'Creating...' : slotValidating ? 'Validating...' : 'Create Entry'}
            </Button>
          </>
        }
      >
        <div className="space-y-4">
          {actionError && <p className="text-xs text-red-600 bg-red-50 p-2.5 rounded-lg">{actionError}</p>}
          <div className="grid grid-cols-2 gap-4">
            <Select
              label="Course"
              value={createCourseId}
              onChange={e => setCreateCourseId(e.target.value)}
              options={[{ value: '', label: 'Select course...' }, ...courses.map(c => ({ value: c.id, label: `${c.code} – ${c.title}` }))]}
            />
            <Select
              label="Cohort"
              value={createCohortId}
              onChange={e => setCreateCohortId(e.target.value)}
              options={[{ value: '', label: 'Select cohort...' }, ...cohorts.map(c => ({ value: c.id, label: `${c.code} – ${c.name}` }))]}
            />
          </div>
          <div className="grid grid-cols-2 gap-4">
            <Select
              label="Lecturer"
              value={createLecturerId}
              onChange={e => setCreateLecturerId(e.target.value)}
              options={[{ value: '', label: 'Select lecturer...' }, ...lecturers.map(l => ({ value: l.id, label: `${l.fullName} (${l.institutionalId})` }))]}
            />
            <Select
              label="Venue"
              value={createVenueId}
              onChange={e => setCreateVenueId(e.target.value)}
              options={[{ value: '', label: 'Select venue...' }, ...venues.map(v => ({ value: v.id, label: `${v.code} (Cap: ${v.capacity})` }))]}
            />
          </div>
          <div className="grid grid-cols-3 gap-4">
            <Select
              label="Day"
              value={createDay}
              onChange={e => setCreateDay(e.target.value as Day)}
              options={DAY_ORDER.map(d => ({ value: d, label: DAY_LABELS[d] }))}
            />
            <Input label="Start Time" type="time" value={createStartTime} onChange={e => setCreateStartTime(e.target.value)} />
            <Input label="End Time" type="time" value={createEndTime} onChange={e => setCreateEndTime(e.target.value)} />
          </div>
          {slotValidating ? (
            <div className="p-3 bg-slate-50 border border-slate-200 rounded-lg text-xs text-slate-600">
              Checking for schedule conflicts...
            </div>
          ) : slotValidationError ? (
            <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 flex items-center gap-1.5">
              <AlertTriangle size={14} /> {slotValidationError}
            </div>
          ) : slotConflicts.length > 0 ? (
            <div className="p-3 bg-red-50 border border-red-200 rounded-lg text-xs text-red-700 space-y-1">
              <div className="flex items-center gap-1.5 font-semibold">
                <AlertTriangle size={14} /> Schedule conflicts detected:
              </div>
              {slotConflicts.map((c, idx) => (
                <p key={idx}>• {c.type}{c.details ? `: ${c.details}` : ''}</p>
              ))}
            </div>
          ) : slotValidated ? (
            <div className="p-3 bg-emerald-50 border border-emerald-200 rounded-lg text-xs text-emerald-700 flex items-center gap-1.5">
              <CheckCircle2 size={14} /> No conflicts detected for this time slot.
            </div>
          ) : null}
        </div>
      </Modal>
    </Layout>
  );
}
