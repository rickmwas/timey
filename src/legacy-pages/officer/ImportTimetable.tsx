"use client";

import { useState, useRef, useEffect, useCallback } from 'react';
import {
  Upload,
  FileText,
  CheckCircle,
  XCircle,
  AlertCircle,
  AlertTriangle,
  Trash2,
  WifiOff,
  Pencil,
  Save,
  X,
} from 'lucide-react';
import { Layout } from '../../components/layout/Layout';
import { Card } from '../../components/ui/Card';
import { Button } from '../../components/ui/Button';
import { ImportStatusBadge } from '../../components/ui/StatusBadge';
import { useAuth } from '../../contexts/AuthContext';
import { apiClient } from '../../lib/api-client';
import { IMPORT_JOBS } from '../../data/mock';
import { formatFileSize, formatDateTime } from '../../lib/utils';
import type { ImportJob } from '../../types';

type Step = 'upload' | 'preview' | 'conflicts' | 'done';
type ImportMode = 'REPLACE_PERIOD' | 'APPEND_TO_PERIOD';

type DiagnosticFinding = {
  ruleId: string;
  category: string;
  severity: 'BLOCKING' | 'WARNING' | 'INFO';
  code: string;
  message: string;
  suggestedActions?: Array<{ label: string }>;
};

type StagedEntryRow = {
  id: string;
  rawRowIndex: number;
  sheetName?: string | null;
  rawCourseCode: string | null;
  rawCourseTitle?: string | null;
  rawVenue: string | null;
  rawDay: string | null;
  rawTime: string | null;
  rawLecturer: string | null;
  rawCohort: string | null;
  validationStatus: 'PENDING' | 'VALID' | 'WARNING' | 'INVALID' | 'CONFLICT';
  errors: string[];
  conflicts: Array<{ type: string; details?: string; day?: string; startTime?: string; endTime?: string }>;
  findings?: DiagnosticFinding[];
};

type ActiveJobState = {
  id: string;
  version: number;
  status: string;
  importMode: ImportMode;
  fileName: string;
};

type ValidationSummary = {
  importMode: ImportMode;
  totalRows: number;
  validRows: number;
  warningRows: number;
  invalidRows: number;
  conflictRows: number;
  canPublish: boolean;
};

const MOCK_PREVIEW_ROWS: StagedEntryRow[] = [
  {
    id: 'mock-1',
    rawRowIndex: 2,
    rawCourseCode: 'SOEN 311',
    rawCohort: 'IN16-Y2',
    rawDay: 'Monday',
    rawTime: '08:00-10:00',
    rawVenue: 'LH 26',
    rawLecturer: 'Dr. Judith Ouma (Lecturer)',
    validationStatus: 'VALID',
    errors: [],
    conflicts: [],
    findings: [],
  },
];

export function ImportTimetable() {
  const { mode } = useAuth();
  const [jobs, setJobs] = useState<ImportJob[]>([]);
  const [step, setStep] = useState<Step>('upload');
  const [importMode, setImportMode] = useState<ImportMode>('REPLACE_PERIOD');
  const [dragging, setDragging] = useState(false);
  const [uploadedFile, setUploadedFile] = useState<File | null>(null);
  const [processing, setProcessing] = useState(false);
  const [activeJob, setActiveJob] = useState<ActiveJobState | null>(null);
  const [stagedRows, setStagedRows] = useState<StagedEntryRow[]>([]);
  const [summary, setSummary] = useState<ValidationSummary | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [isOffline, setIsOffline] = useState(false);
  const [editingRowId, setEditingRowId] = useState<string | null>(null);
  const [editDraft, setEditDraft] = useState<{
    rawCourseCode: string;
    rawCohort: string;
    rawDay: string;
    rawTime: string;
    rawVenue: string;
    rawLecturer: string;
  }>({
    rawCourseCode: '',
    rawCohort: '',
    rawDay: '',
    rawTime: '',
    rawVenue: '',
    rawLecturer: '',
  });
  const fileRef = useRef<HTMLInputElement>(null);

  const fetchJobs = useCallback(async () => {
    if (mode === 'mock') {
      setJobs(IMPORT_JOBS);
      return;
    }
    try {
      const res = await apiClient.imports.list({ limit: 20 });
      if (res && Array.isArray(res.items)) {
        const mapped: ImportJob[] = res.items.map((j: any) => ({
          id: j.id,
          filename: j.fileName,
          fileSize: j.fileSize ?? 0,
          uploadedById: j.createdById || 'user-1',
          uploadedBy: {
            id: j.createdById || 'user-1',
            identifier: 'STAFF',
            name: 'Timetable Officer',
            email: '',
            role: 'TIMETABLE_OFFICER',
            active: true,
            createdAt: j.createdAt,
          },
          status: j.status,
          totalRows: j.totalRows ?? 0,
          validRows: j.validRows ?? 0,
          conflictRows: j.conflictRows ?? 0,
          unresolvedRows: Math.max(0, (j.totalRows ?? 0) - (j.validRows ?? 0) - (j.conflictRows ?? 0)),
          createdAt: j.createdAt,
        }));
        setJobs(mapped);
        setIsOffline(false);
      }
    } catch {
      setIsOffline(true);
    }
  }, [mode]);

  useEffect(() => {
    fetchJobs();
  }, [fetchJobs]);

  function applyValidationPayload(job: any, entries: StagedEntryRow[], valSummary?: ValidationSummary) {
    setActiveJob({
      id: job.id,
      version: job.version,
      status: job.status,
      importMode: job.importMode ?? importMode,
      fileName: job.fileName,
    });
    setStagedRows(entries);
    if (valSummary) {
      setSummary(valSummary);
    } else {
      const validRows = entries.filter((r) => r.validationStatus === 'VALID').length;
      const warningRows = entries.filter((r) => r.validationStatus === 'WARNING').length;
      const invalidRows = entries.filter((r) => r.validationStatus === 'INVALID' || r.validationStatus === 'PENDING').length;
      const conflictRows = entries.filter((r) => r.validationStatus === 'CONFLICT').length;
      setSummary({
        importMode: job.importMode ?? importMode,
        totalRows: entries.length,
        validRows,
        warningRows,
        invalidRows,
        conflictRows,
        canPublish: entries.length > 0 && invalidRows === 0 && conflictRows === 0,
      });
    }
  }

  async function handleFile(file: File) {
    setUploadedFile(file);
    setProcessing(true);
    setErrorMessage(null);
    setEditingRowId(null);

    if (mode === 'mock') {
      setTimeout(() => {
        setProcessing(false);
        setStagedRows(MOCK_PREVIEW_ROWS);
        setSummary({
          importMode,
          totalRows: MOCK_PREVIEW_ROWS.length,
          validRows: MOCK_PREVIEW_ROWS.length,
          warningRows: 0,
          invalidRows: 0,
          conflictRows: 0,
          canPublish: true,
        });
        setStep('preview');
      }, 400);
      return;
    }

    try {
      const periodRes = await apiClient.catalog.academicPeriod();
      const periodId = periodRes?.period?.id;
      if (!periodId) {
        throw new Error('No active academic period configured.');
      }

      const uploadRes = await apiClient.imports.upload(file, periodId, importMode);
      const uploadedJob = uploadRes?.job;
      if (!uploadedJob?.id) {
        throw new Error('Server did not return an import job.');
      }

      const validated = await apiClient.imports.validate(uploadedJob.id, uploadedJob.version);
      const job = validated?.job ?? uploadedJob;
      const entries: StagedEntryRow[] = Array.isArray(validated?.stagedEntries)
        ? validated.stagedEntries
        : (await apiClient.imports.get(job.id))?.job?.stagedEntries ?? [];

      applyValidationPayload(job, entries, validated?.summary);
      setStep('preview');
      await fetchJobs();
    } catch (err: any) {
      setErrorMessage(err?.message || 'Import upload or validation failed.');
    } finally {
      setProcessing(false);
    }
  }

  function handleDrop(e: React.DragEvent) {
    e.preventDefault();
    setDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) handleFile(file);
  }

  function startEditRow(row: StagedEntryRow) {
    setEditingRowId(row.id);
    setEditDraft({
      rawCourseCode: row.rawCourseCode ?? '',
      rawCohort: row.rawCohort ?? '',
      rawDay: row.rawDay ?? '',
      rawTime: row.rawTime ?? '',
      rawVenue: row.rawVenue ?? '',
      rawLecturer: row.rawLecturer ?? '',
    });
  }

  async function handleSaveRow(rowId: string) {
    if (!activeJob || mode === 'mock') return;
    setProcessing(true);
    setErrorMessage(null);
    try {
      const editRes = await apiClient.imports.editRow(activeJob.id, rowId, {
        expectedVersion: activeJob.version,
        rawCourseCode: editDraft.rawCourseCode || null,
        rawCohort: editDraft.rawCohort || null,
        rawDay: editDraft.rawDay || null,
        rawTime: editDraft.rawTime || null,
        rawVenue: editDraft.rawVenue || null,
        rawLecturer: editDraft.rawLecturer || null,
      });
      const nextVersion = editRes?.job?.version ?? activeJob.version + 1;
      const validated = await apiClient.imports.validate(activeJob.id, nextVersion);
      const job = validated?.job;
      const entries: StagedEntryRow[] = validated?.stagedEntries ?? [];
      applyValidationPayload(job, entries, validated?.summary);
      setEditingRowId(null);
      await fetchJobs();
    } catch (err: any) {
      setErrorMessage(err?.message || 'Could not update row.');
    } finally {
      setProcessing(false);
    }
  }

  async function handleCommit() {
    if (mode === 'mock') {
      setStep('done');
      return;
    }
    if (!activeJob) {
      setErrorMessage('No active import job to publish.');
      return;
    }
    setProcessing(true);
    setErrorMessage(null);
    try {
      await apiClient.imports.publish(activeJob.id, activeJob.version);
      setStep('done');
      await fetchJobs();
    } catch (err: any) {
      setErrorMessage(err?.message || 'Publish failed. Resolve all blocking errors and conflicts before publishing.');
    } finally {
      setProcessing(false);
    }
  }

  async function handleDiscard() {
    setErrorMessage(null);
    if (activeJob && mode !== 'mock') {
      try {
        await apiClient.imports.discard(activeJob.id, activeJob.version);
        await fetchJobs();
      } catch (err: any) {
        setErrorMessage(err?.message || 'Discard failed.');
        return;
      }
    }
    setStep('upload');
    setUploadedFile(null);
    setActiveJob(null);
    setStagedRows([]);
    setSummary(null);
  }

  const statusIcon = (s: string) => {
    if (s === 'VALID') return <CheckCircle size={14} className="text-emerald-500" />;
    if (s === 'WARNING') return <AlertTriangle size={14} className="text-amber-500" />;
    if (s === 'CONFLICT' || s === 'INVALID') return <XCircle size={14} className="text-red-500" />;
    return <AlertCircle size={14} className="text-amber-500" />;
  };

  const statusStyle = (s: string) =>
    ({
      VALID: 'text-emerald-700',
      WARNING: 'text-amber-700 bg-amber-50 px-1.5 py-0.5 rounded',
      CONFLICT: 'text-red-700 bg-red-50 px-1.5 py-0.5 rounded',
      INVALID: 'text-red-700 bg-red-50 px-1.5 py-0.5 rounded',
      PENDING: 'text-slate-600 bg-slate-100 px-1.5 py-0.5 rounded',
    }[s] || '');

  const problemRows = stagedRows.filter((r) => r.validationStatus !== 'VALID');
  const canPublish = Boolean(summary?.canPublish);

  return (
    <Layout breadcrumb={[{ label: 'Dashboard', to: '/dashboard' }, { label: 'Import Timetable' }]}>
      {isOffline && (
        <div className="bg-amber-50 text-amber-900 text-xs px-3.5 py-2.5 rounded-xl flex items-center gap-2 border border-amber-200 mb-5 shadow-sm">
          <WifiOff size={15} className="text-amber-600 flex-shrink-0" />
          <span>Unable to reach the server. Please check your connection or sign in again before importing.</span>
        </div>
      )}

      <div className="mb-5">
        <h1 className="font-display text-2xl text-slate-900">Import Timetable</h1>
        <p className="text-slate-500 text-sm">
          Upload CSV, Excel (.xlsx), or digital PDF files to stage, validate, and publish timetable entries atomically
        </p>
      </div>

      {/* Step indicator */}
      <div className="flex items-center gap-0 mb-6 overflow-x-auto">
        {(['upload', 'preview', 'conflicts', 'done'] as Step[]).map((s, i) => {
          const labels = { upload: 'Upload', preview: 'Review', conflicts: 'Publish Check', done: 'Complete' };
          const isActive = s === step;
          const isDone =
            ['upload', 'preview', 'conflicts', 'done'].indexOf(s) <
            ['upload', 'preview', 'conflicts', 'done'].indexOf(step);
          return (
            <div key={s} className="flex items-center flex-shrink-0">
              <div
                className={`flex items-center gap-2 px-3 py-1.5 rounded-lg text-sm font-medium transition-colors ${
                  isActive ? 'bg-[#1a2f5c] text-white' : isDone ? 'text-emerald-600' : 'text-slate-400'
                }`}
              >
                <span
                  className={`w-5 h-5 rounded-full flex items-center justify-center text-xs font-bold ${
                    isActive ? 'bg-white text-[#1a2f5c]' : isDone ? 'bg-emerald-100 text-emerald-700' : 'bg-slate-100 text-slate-400'
                  }`}
                >
                  {isDone ? '✓' : i + 1}
                </span>
                {labels[s]}
              </div>
              {i < 3 && <div className="w-6 h-px bg-slate-200 mx-1" />}
            </div>
          );
        })}
      </div>

      {errorMessage && (
        <div className="p-3 mb-4 rounded-lg bg-red-50 text-red-800 text-xs border border-red-200 flex items-center gap-2">
          <XCircle size={15} className="flex-shrink-0" />
          <span>{errorMessage}</span>
        </div>
      )}

      {/* Upload step */}
      {step === 'upload' && (
        <div className="max-w-xl space-y-4">
          <Card>
            <label className="block text-xs font-semibold text-slate-700 uppercase tracking-wider mb-2">
              Import Mode
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => setImportMode('REPLACE_PERIOD')}
                className={`p-3 rounded-lg border text-left transition-colors ${
                  importMode === 'REPLACE_PERIOD'
                    ? 'border-[#1a2f5c] bg-blue-50/60 text-[#1a2f5c]'
                    : 'border-slate-200 hover:bg-slate-50 text-slate-700'
                }`}
              >
                <p className="text-xs font-semibold">Replace Entire Semester</p>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Archives existing active entries on publish; checks conflicts within this file only.
                </p>
              </button>
              <button
                type="button"
                onClick={() => setImportMode('APPEND_TO_PERIOD')}
                className={`p-3 rounded-lg border text-left transition-colors ${
                  importMode === 'APPEND_TO_PERIOD'
                    ? 'border-[#1a2f5c] bg-blue-50/60 text-[#1a2f5c]'
                    : 'border-slate-200 hover:bg-slate-50 text-slate-700'
                }`}
              >
                <p className="text-xs font-semibold">Append to Existing</p>
                <p className="text-[11px] text-slate-500 mt-0.5">
                  Keeps active entries and validates new rows against them.
                </p>
              </button>
            </div>
          </Card>

          <div
            className={`border-2 border-dashed rounded-xl p-10 text-center transition-colors cursor-pointer ${
              dragging ? 'border-[#3b6fd4] bg-blue-50' : 'border-slate-300 hover:border-[#3b6fd4] hover:bg-slate-50'
            }`}
            onDragOver={(e) => {
              e.preventDefault();
              setDragging(true);
            }}
            onDragLeave={() => setDragging(false)}
            onDrop={handleDrop}
            onClick={() => fileRef.current?.click()}
          >
            <Upload size={32} className="mx-auto text-slate-400 mb-3" />
            <p className="text-base font-medium text-slate-700">Drop your file here, or click to browse</p>
            <p className="text-sm text-slate-500 mt-1">Supports CSV, Excel (.xlsx), and digital PDF files up to 10 MB</p>
            <input
              ref={fileRef}
              type="file"
              accept=".csv,.xlsx,.pdf"
              className="hidden"
              onChange={(e) => e.target.files?.[0] && handleFile(e.target.files[0])}
            />
          </div>

          {processing && (
            <Card className="flex items-center gap-3">
              <div className="animate-spin w-5 h-5 border-2 border-[#3b6fd4] border-t-transparent rounded-full" />
              <div>
                <p className="text-sm font-medium text-slate-800">Processing {uploadedFile?.name}...</p>
                <p className="text-xs text-slate-500">Extracting, normalizing, resolving entities, and checking conflicts</p>
              </div>
            </Card>
          )}

          <Card>
            <h3 className="text-sm font-semibold text-slate-700 mb-2">Expected Kisii University Timetable Format</h3>
            <code className="text-xs text-slate-600 bg-slate-50 p-2 rounded block">
              Course Code, Venue, Day, Time (or Start Time + End Time), Lecturer, Cohort
            </code>
          </Card>
        </div>
      )}

      {/* Preview step */}
      {step === 'preview' && (
        <div className="space-y-4">
          <div className="grid grid-cols-5 gap-3">
            {[
              { label: 'Total Rows', value: summary?.totalRows ?? stagedRows.length, color: 'text-slate-900' },
              { label: 'Valid', value: summary?.validRows ?? 0, color: 'text-emerald-600' },
              { label: 'Warnings', value: summary?.warningRows ?? 0, color: 'text-amber-600' },
              { label: 'Invalid', value: summary?.invalidRows ?? 0, color: 'text-red-600' },
              { label: 'Conflicts', value: summary?.conflictRows ?? 0, color: 'text-red-700' },
            ].map((s) => (
              <Card key={s.label} className="text-center">
                <p className={`text-2xl font-bold ${s.color}`}>{s.value}</p>
                <p className="text-xs text-slate-500 mt-0.5">{s.label}</p>
              </Card>
            ))}
          </div>

          <Card padding="none">
            <div className="px-4 py-3 border-b border-slate-100 flex items-center justify-between">
              <h3 className="text-sm font-semibold">
                Staged Preview ({activeJob?.importMode === 'APPEND_TO_PERIOD' ? 'Append Mode' : 'Replace Period Mode'})
              </h3>
              <span className="text-xs text-slate-500">
                {activeJob?.fileName || uploadedFile?.name} (v{activeJob?.version ?? 1})
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 bg-slate-50">
                    {['Row', 'Course', 'Cohort', 'Day', 'Time', 'Venue', 'Lecturer', 'Status', 'Actions'].map((h) => (
                      <th key={h} className="px-3 py-2 text-left text-xs font-semibold text-slate-500 uppercase tracking-wider">
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {stagedRows.map((row) => {
                    const isEditing = editingRowId === row.id;
                    const rowBg =
                      row.validationStatus === 'CONFLICT' || row.validationStatus === 'INVALID'
                        ? 'bg-red-50/60'
                        : row.validationStatus === 'WARNING'
                          ? 'bg-amber-50/50'
                          : '';

                    return (
                      <tr key={row.id} className={rowBg}>
                        <td className="px-3 py-2 text-xs text-slate-400 whitespace-nowrap">
                          {row.rawRowIndex}
                          {row.sheetName ? <span className="block text-[10px] text-slate-400">{row.sheetName}</span> : null}
                        </td>
                        {isEditing ? (
                          <>
                            <td className="px-2 py-1.5">
                              <input
                                className="w-24 px-2 py-1 text-xs border rounded"
                                value={editDraft.rawCourseCode}
                                onChange={(e) => setEditDraft((d) => ({ ...d, rawCourseCode: e.target.value }))}
                              />
                            </td>
                            <td className="px-2 py-1.5">
                              <input
                                className="w-24 px-2 py-1 text-xs border rounded"
                                value={editDraft.rawCohort}
                                onChange={(e) => setEditDraft((d) => ({ ...d, rawCohort: e.target.value }))}
                              />
                            </td>
                            <td className="px-2 py-1.5">
                              <input
                                className="w-20 px-2 py-1 text-xs border rounded"
                                value={editDraft.rawDay}
                                onChange={(e) => setEditDraft((d) => ({ ...d, rawDay: e.target.value }))}
                              />
                            </td>
                            <td className="px-2 py-1.5">
                              <input
                                className="w-28 px-2 py-1 text-xs border rounded"
                                value={editDraft.rawTime}
                                onChange={(e) => setEditDraft((d) => ({ ...d, rawTime: e.target.value }))}
                              />
                            </td>
                            <td className="px-2 py-1.5">
                              <input
                                className="w-24 px-2 py-1 text-xs border rounded"
                                value={editDraft.rawVenue}
                                onChange={(e) => setEditDraft((d) => ({ ...d, rawVenue: e.target.value }))}
                              />
                            </td>
                            <td className="px-2 py-1.5">
                              <input
                                className="w-32 px-2 py-1 text-xs border rounded"
                                value={editDraft.rawLecturer}
                                onChange={(e) => setEditDraft((d) => ({ ...d, rawLecturer: e.target.value }))}
                              />
                            </td>
                            <td className="px-3 py-2 text-xs text-slate-500">Editing</td>
                            <td className="px-3 py-2 whitespace-nowrap flex gap-1">
                              <button
                                type="button"
                                disabled={processing}
                                onClick={() => handleSaveRow(row.id)}
                                className="inline-flex items-center gap-1 px-2 py-1 text-xs rounded bg-emerald-600 text-white hover:bg-emerald-700"
                              >
                                <Save size={12} /> Save
                              </button>
                              <button
                                type="button"
                                onClick={() => setEditingRowId(null)}
                                className="inline-flex items-center gap-1 px-2 py-1 text-xs rounded border border-slate-200 text-slate-600"
                              >
                                <X size={12} />
                              </button>
                            </td>
                          </>
                        ) : (
                          <>
                            <td className="px-3 py-2 font-medium text-slate-900 text-xs">{row.rawCourseCode || '—'}</td>
                            <td className="px-3 py-2 text-xs text-slate-600">{row.rawCohort || '—'}</td>
                            <td className="px-3 py-2 text-xs text-slate-600">{row.rawDay || '—'}</td>
                            <td className="px-3 py-2 text-xs text-slate-600 whitespace-nowrap">{row.rawTime || '—'}</td>
                            <td className="px-3 py-2 text-xs text-slate-600">{row.rawVenue || '—'}</td>
                            <td className="px-3 py-2 text-xs text-slate-600">{row.rawLecturer || <span className="text-amber-600">Missing</span>}</td>
                            <td className="px-3 py-2">
                              <span className={`inline-flex items-center gap-1 text-xs font-medium ${statusStyle(row.validationStatus)}`}>
                                {statusIcon(row.validationStatus)} {row.validationStatus}
                              </span>
                              {(row.findings?.length ?? 0) > 0 && (
                                <p className="text-[11px] text-slate-600 mt-1 max-w-xs">
                                  {row.findings![0].message}
                                </p>
                              )}
                            </td>
                            <td className="px-3 py-2">
                              {mode !== 'mock' && (
                                <button
                                  type="button"
                                  onClick={() => startEditRow(row)}
                                  className="inline-flex items-center gap-1 text-xs text-[#3b6fd4] hover:underline"
                                >
                                  <Pencil size={12} /> Edit
                                </button>
                              )}
                            </td>
                          </>
                        )}
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </Card>

          <div className="flex gap-3">
            <Button variant="outline" onClick={() => setStep('upload')}>Back</Button>
            <Button onClick={() => setStep('conflicts')}>Review Findings & Publish →</Button>
            <Button variant="danger" onClick={handleDiscard} disabled={processing}>
              <Trash2 size={15} /> Discard
            </Button>
          </div>
        </div>
      )}

      {/* Conflicts / Publish Check step */}
      {step === 'conflicts' && (
        <div className="space-y-4">
          <Card className={canPublish ? 'border-emerald-200 bg-emerald-50' : 'border-red-200 bg-red-50'}>
            <div className="flex items-start gap-3">
              {canPublish ? (
                <CheckCircle size={18} className="text-emerald-600 flex-shrink-0 mt-0.5" />
              ) : (
                <AlertCircle size={18} className="text-red-600 flex-shrink-0 mt-0.5" />
              )}
              <div>
                <p className={`text-sm font-semibold ${canPublish ? 'text-emerald-900' : 'text-red-900'}`}>
                  {canPublish ? 'Ready to Publish' : 'Blocking Issues Must Be Resolved Before Publishing'}
                </p>
                <p className={`text-xs mt-0.5 ${canPublish ? 'text-emerald-700' : 'text-red-700'}`}>
                  {canPublish
                    ? `${(summary?.validRows ?? 0) + (summary?.warningRows ?? 0)} rows passed validation (${summary?.warningRows ?? 0} with non-blocking warnings).`
                    : `${summary?.invalidRows ?? 0} invalid row(s) and ${summary?.conflictRows ?? 0} conflict row(s) block publication. Return to Review to edit rows inline.`}
                </p>
              </div>
            </div>
          </Card>

          {problemRows.map((row) => (
            <Card key={row.id} className={row.validationStatus === 'WARNING' ? 'border-amber-200' : 'border-red-200'}>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <p className="text-sm font-semibold text-slate-900">
                    Row {row.rawRowIndex} {row.sheetName ? `(${row.sheetName})` : ''} — {row.rawCourseCode || 'Unknown Course'} · {row.validationStatus}
                  </p>
                  <ul className="mt-1.5 space-y-1">
                    {(row.findings && row.findings.length > 0
                      ? row.findings
                      : row.errors.map((msg) => ({ severity: 'BLOCKING', message: msg, suggestedActions: [] }))
                    ).map((f, idx) => (
                      <li key={idx} className="text-xs text-slate-700">
                        <span className={`font-semibold ${f.severity === 'WARNING' ? 'text-amber-700' : 'text-red-700'}`}>
                          [{f.severity}]
                        </span>{' '}
                        {f.message}
                        {f.suggestedActions?.[0]?.label ? (
                          <span className="block text-[11px] text-blue-600 mt-0.5">
                            Suggestion: {f.suggestedActions[0].label}
                          </span>
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </div>
                <Button variant="outline" onClick={() => { setStep('preview'); startEditRow(row); }}>
                  Fix Row
                </Button>
              </div>
            </Card>
          ))}

          <div className="flex gap-3">
            <Button variant="outline" onClick={() => setStep('preview')}>Back to Review</Button>
            <Button onClick={handleCommit} disabled={processing || !canPublish}>
              {processing ? 'Publishing...' : 'Commit & Publish Timetable'}
            </Button>
            <Button variant="danger" onClick={handleDiscard} disabled={processing}>
              <Trash2 size={15} /> Discard Import
            </Button>
          </div>
        </div>
      )}

      {/* Done step */}
      {step === 'done' && (
        <Card className="max-w-md text-center py-10">
          <CheckCircle size={40} className="mx-auto text-emerald-500 mb-4" />
          <h3 className="text-lg font-semibold text-slate-900">Timetable Published Successfully</h3>
          <p className="text-sm text-slate-500 mt-2">
            Entries are now live in the academic catalog. Notifications have been dispatched to enrolled student cohorts.
          </p>
          <div className="flex justify-center gap-3 mt-6">
            <Button
              onClick={() => {
                setStep('upload');
                setUploadedFile(null);
                setActiveJob(null);
                setStagedRows([]);
                setSummary(null);
              }}
              variant="outline"
            >
              Import Another File
            </Button>
            <Button onClick={() => { window.location.href = '/timetable'; }}>
              View Live Timetable
            </Button>
          </div>
        </Card>
      )}

      {/* Import history */}
      <div className="mt-8">
        <h2 className="text-sm font-semibold text-slate-700 mb-3">Recent Imports</h2>
        <Card padding="none">
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 bg-slate-50">
                  {['File', 'Uploaded By', 'Rows', 'Valid', 'Conflicts', 'Status', 'Date'].map((h) => (
                    <th key={h} className="px-4 py-3 text-left text-xs font-semibold text-slate-500 uppercase tracking-wider">
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {jobs.map((j) => (
                  <tr key={j.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <div className="flex items-center gap-2">
                        <FileText size={14} className="text-slate-400 flex-shrink-0" />
                        <div>
                          <p className="font-medium text-slate-900 text-xs">{j.filename}</p>
                          <p className="text-xs text-slate-400">{formatFileSize(j.fileSize)}</p>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">{j.uploadedBy.name}</td>
                    <td className="px-4 py-3 text-slate-900 font-medium text-xs">{j.totalRows}</td>
                    <td className="px-4 py-3 text-emerald-600 font-medium text-xs">{j.validRows}</td>
                    <td className="px-4 py-3 text-xs">
                      <span className={j.conflictRows > 0 ? 'text-red-600 font-medium' : 'text-slate-400'}>{j.conflictRows}</span>
                    </td>
                    <td className="px-4 py-3"><ImportStatusBadge status={j.status} /></td>
                    <td className="px-4 py-3 text-xs text-slate-500 whitespace-nowrap">{formatDateTime(j.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </Card>
      </div>
    </Layout>
  );
}
