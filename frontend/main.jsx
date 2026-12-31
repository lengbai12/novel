import React, {useEffect, useMemo, useRef, useState} from 'react';
import {createRoot} from 'react-dom/client';
import {Alert, AutoComplete, Button, Checkbox, Collapse, ConfigProvider, Drawer, Dropdown, Form, Input, InputNumber, Modal, Popconfirm, Progress, Select, Space, Tabs, Tag, Tree, Upload} from 'antd';
import 'antd/dist/reset.css';
import './style.css';
import * as engine from '../src/engine.js';
import {apiOrigin, resolveApiKey} from '../src/credentials.js';
import {confirmedFeedback} from '../src/consistency.js';
import {checkModel, normalizeConfig} from '../src/model.js';
import {scanMarks} from '../src/original-scan.js';
import {confirmedScanText} from '../src/scan-view.js';
import {exportData, importData, inspectBackup} from '../src/store.js';
import {SCAN_KIND_OPTIONS, countScanKinds, filterScanFindings, sortScanFindings} from '../src/scan-view.js';
import {DEFAULT_MODEL, activeProfile, createProfile, loadModelStore, modelProfileId, parseModelImport,
  profileOptionLabel, profileToModel, removeProfile, saveModelStore, serviceLabel, upsertProfile} from '../src/model-profiles.js';

const PROVIDERS = {
  auto: {label: '自动识别（按 URL）'},
  llama: {label: '本地 llama.cpp / Qwen', api_url: 'http://127.0.0.1:8000/v1', model: 'qwen3.5-9b'},
  deepseek: {label: 'DeepSeek 官方 API', api_url: 'https://api.deepseek.com', model: 'deepseek-flash'},
  siliconflow: {label: 'SiliconFlow', api_url: 'https://api.siliconflow.cn/v1', model: 'Qwen/Qwen3.5-9B'},
  openai: {label: '自定义 OpenAI 兼容'}
};
const MODEL_SUGGESTIONS = {
  deepseek: ['deepseek-flash', 'deepseek-v4-pro'],
  llama: ['qwen3.5-9b'],
  siliconflow: ['Qwen/Qwen3.5-9B'],
  openai: []
};
const VISITOR_PROVIDERS = {
  deepseek: PROVIDERS.deepseek,
  llama: {label: '本地 llama.cpp（仅本机可用）', api_url: 'http://127.0.0.1:8000/v1', model: 'qwen3.5-9b'},
  siliconflow: PROVIDERS.siliconflow,
  openai: PROVIDERS.openai
};
const VISITOR_DEFAULT = DEFAULT_MODEL;
const loadVisitorModel = () => profileToModel(activeProfile(loadModelStore()));

const store = {
  get(key) { try { return localStorage.getItem('qilu.' + key); } catch { return null; } },
  set(key, value) { try { value == null ? localStorage.removeItem('qilu.' + key) : localStorage.setItem('qilu.' + key, String(value)); } catch {} }
};
const describe = value => typeof value === 'string' ? value : value == null ? '' : JSON.stringify(value, null, 2);
const displayProse = value => String(value || '').replace(/\n[ \t\n]*\n/g, '\n\n').trim();
const chapterProse = (value, title) => {
  const body = displayProse(value);
  const lines = body.split('\n');
  return title && lines[0]?.trim() === String(title).trim() ? lines.slice(1).join('\n').trim() : body;
};
function safeFileName(name, fallback = 'download') {
  let cleaned = String(name ?? '')
    .replace(/[\\/:*?"<>|\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, '_')
    .replace(/^\.+|[. ]+$/g, '')
    .trim();
  const base = cleaned.split('.')[0];
  if (/^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(base)) cleaned = '_' + cleaned;
  if (cleaned.length > 100) {
    const ext = cleaned.match(/\.[^.]{1,10}$/)?.[0] || '';
    cleaned = [...cleaned.slice(0, 100 - ext.length)].slice(0, 100 - ext.length).join('') + ext;
  }
  return cleaned || fallback;
}
function download(name, blob) {
  name = safeFileName(name);
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = name;
  link.style.display = 'none';
  document.body.appendChild(link);
  try { link.click(); } finally { link.remove(); }
  setTimeout(() => URL.revokeObjectURL(url), 60000);
}

function jobViewChanged(previous, next) {
  if (!previous || !next) return true;
  return previous.id !== next.id || previous.status !== next.status || previous.stage !== next.stage
    || previous.progress !== next.progress || previous.total !== next.total
    || previous.published !== next.published || previous.error !== next.error
    || previous.recovery_error !== next.recovery_error
    || previous.reasoning_chars !== next.reasoning_chars
    || previous.preview !== next.preview || previous.draft !== next.draft
    || previous.draft_chapter !== next.draft_chapter
    || previous.branch_id !== next.branch_id
    || previous.result?.branch_id !== next.result?.branch_id
    || previous.result?.book_id !== next.result?.book_id
    || previous.check_report !== next.check_report;
}
function scanJobViewChanged(previous, next) {
  if (!previous || !next) return true;
  return previous.id !== next.id || previous.status !== next.status || previous.stage !== next.stage
    || previous.progress !== next.progress || previous.total !== next.total
    || previous.error !== next.error || previous.scan_report?.checked_at !== next.scan_report?.checked_at;
}
function statusViewChanged(previous, next) {
  return !previous || previous.active_jobs !== next.active_jobs
    || previous.max_concurrency !== next.max_concurrency
    || previous.capacity_available !== next.capacity_available
    || previous.busy !== next.busy;
}

function CheckCitation({label, offset, quote, onOpen}) {
  return <><p>{label} · 字符位置 {offset + 1}</p><blockquote>{quote}</blockquote>
    <Button size="small" onClick={onOpen}>查看{label}原文</Button></>;
}

function App() {
  const [books, setBooks] = useState([]);
  const [book, setBook] = useState(null);
  const [chapter, setChapter] = useState(null);
  const [number, setNumber] = useState(1);
  const [branch, setBranch] = useState(null);
  const [status, setStatus] = useState({});
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [importing, setImporting] = useState(false);
  const [importOpen, setImportOpen] = useState(false);
  const [file, setFile] = useState(null);
  const [importTitle, setImportTitle] = useState('');
  const [pendingImport, setPendingImport] = useState(null);
  const [replacing, setReplacing] = useState(false);
  const [dataImportError, setDataImportError] = useState('');
  const [exporting, setExporting] = useState(false);
  const [lastBackup, setLastBackup] = useState(() => store.get('last_backup') || '');
  const [backupModalNotice, setBackupModalNotice] = useState('');
  const [backupModalError, setBackupModalError] = useState('');
  const [inspecting, setInspecting] = useState(false);
  const [scanReloadEpoch, setScanReloadEpoch] = useState(0);
  const [scanStarting, setScanStarting] = useState(false);
  const [scanClearing, setScanClearing] = useState(false);
  const [scanShowCount, setScanShowCount] = useState(40);
  const [unmarkedOnly, setUnmarkedOnly] = useState(false);
  const [markState, setMarkState] = useState(null);
  const [scanExplainedCount, setScanExplainedCount] = useState(12);
  const [scanKind, setScanKind] = useState('all');
  const [scanSort, setScanSort] = useState('priority');
  const [scanReviewedOnly, setScanReviewedOnly] = useState(false);
  const [scanHideGeneric, setScanHideGeneric] = useState(false);
  const [notice, setNotice] = useState('');
  const [bookImportError, setBookImportError] = useState('');
  const [closeConfirmOpen, setCloseConfirmOpen] = useState(false);
  const [pendingLaunch, setPendingLaunch] = useState(null);
  const [chapterError, setChapterError] = useState('');
  const [ifFocus, setIfFocus] = useState(null);
  const [ifOpenKeys, setIfOpenKeys] = useState([]);
  const [tab, setTab] = useState(store.get('tab') === 'branches' ? 'branches' : 'create');
  const [readerMode, setReaderMode] = useState('original');
  const [mobilePane, setMobilePane] = useState('reader');
  const [tocOpen, setTocOpen] = useState(false);
  const [jobId, setJobId] = useState(() => engine.recoverJobId());
  const [job, setJob] = useState(null);
  const [scanJobId, setScanJobId] = useState(null);
  const [scanJob, setScanJob] = useState(null);
  const [scanReport, setScanReport] = useState(null);
  const [jobCollapsed, setJobCollapsed] = useState(false);
  const [scanCollapsed, setScanCollapsed] = useState(true);
  const [checkPanelOpen, setCheckPanelOpen] = useState(false);
  const [outputOpen, setOutputOpen] = useState(false);
  const [autoScroll, setAutoScroll] = useState(true);
  const [copyState, setCopyState] = useState('');
  const [revisionFeedback, setRevisionFeedback] = useState('');
  const [checkChapter, setCheckChapter] = useState(null);
  const [checkDecisions, setCheckDecisions] = useState({});
  const [checkCitation, setCheckCitation] = useState(null);
  const citationMark = useRef(null);
  const [rejoinTarget, setRejoinTarget] = useState(null);
  const [renameOpen, setRenameOpen] = useState(false);
  const [renameTitle, setRenameTitle] = useState('');
  const [renameSaving, setRenameSaving] = useState(false);
  const [renameError, setRenameError] = useState('');
  const [rejoinSaving, setRejoinSaving] = useState(false);
  const [form] = Form.useForm();
  const [settingsForm] = Form.useForm();
  const settingsProvider = Form.useWatch('provider', settingsForm) || 'auto';
  const createFork = Form.useWatch('fork_chapter', form);
  const createRejoin = Form.useWatch('rejoin_chapter', form);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsLoading, setSettingsLoading] = useState(false);
  const [settingsSaving, setSettingsSaving] = useState(false);
  const [settingsLoaded, setSettingsLoaded] = useState(false);
  const [settingsError, setSettingsError] = useState('');
  const [settingsNotice, setSettingsNotice] = useState('');
  const [settingsProfileId, setSettingsProfileId] = useState(null);
  const [profileStore, setProfileStore] = useState(() => loadModelStore());
  const [visitorModel, setVisitorModel] = useState(loadVisitorModel);
  const [visitorReady, setVisitorReady] = useState(false);
  const [visitorChecking, setVisitorChecking] = useState(false);
  const [visitorError, setVisitorError] = useState('');
  const [hasStoredKey, setHasStoredKey] = useState(() => !!loadVisitorModel().api_key);
  const current = useRef({book: null, number: 1, branch: null, bookRequest: 0, chapterRequest: 0, branchRequest: 0, jobId, scanJobId: null, submitting: false, scanStarting: false});
  const outputRef = useRef(null);
  const drawerOutputRef = useRef(null);
  const dataFileRef = useRef(null);
  const scanContextRef = useRef(null);
  const visitorModelRef = useRef(visitorModel);
  visitorModelRef.current = visitorModel;
  const modelCheckSeq = useRef(0);
  const settingsOriginRef = useRef('');
  const modelIdentity = [visitorModel.provider, visitorModel.api_url, visitorModel.model, visitorModel.reasoning_effort].join('|');
  const guard = fn => (...args) => Promise.resolve().then(() => fn(...args)).catch(e => setError(e.message || String(e)));
  const atCapacity = status.capacity_available === false;
  const locked = !visitorReady || atCapacity || submitting || !!jobId || loading || !!scanJobId || rejoinSaving;
  const readLocked = !visitorReady || atCapacity || submitting || !!jobId || loading || rejoinSaving;
  const branchBusy = submitting || loading || rejoinSaving || (!!jobId && String(job?.branch_id || job?.result?.branch_id || '') === String(branch?.id || ''));
  const activeServiceLabel = serviceLabel(activeProfile(profileStore));
  const scanJobForBook = scanJob && String(scanJob.book_id) === String(book?.id) ? scanJob : null;
  const scanReportData = scanJobForBook?.scan_report || scanReport;
  const scanFindings = scanReportData?.findings ?? [];
  const marksReady = !!scanReport && markState?.report === scanReport;
  const marks = marksReady ? markState.marks : {};
  const confirmedCount = scanFindings.filter(item => marks[item.id] === 'confirmed').length;
  const rejectedCount = scanFindings.filter(item => marks[item.id] === 'rejected').length;
  useEffect(() => {
    let alive = true;
    setMarkState(null); setUnmarkedOnly(false);
    if (scanReport?.findings?.length) {
      scanMarks(scanReport.book_id, normalizeConfig(visitorModelRef.current), scanReport.checked_at)
        .then(marks => { if (alive) setMarkState({report: scanReport, marks}); })
        .catch(error => { if (alive) setError(`读取人工核对记录失败：${error.message}`); });
    }
    return () => { alive = false; };
  }, [scanReport, modelIdentity]);
  async function markFinding(id, value) {
    const updated = await scanMarks(scanReport.book_id, normalizeConfig(visitorModel), scanReport.checked_at, {id, value});
    setMarkState(previous => previous?.report === scanReport ? {...previous, marks: updated} : previous);
  }
  const scanTopItems = useMemo(() => {
    const counts = {};
    for (const item of scanFindings) {
      const name = item.item || item.category || '未命名';
      counts[name] = (counts[name] || 0) + 1;
    }
    return Object.entries(counts).sort((a, b) => b[1] - a[1]).slice(0, 6);
  }, [scanReportData]);
  const scanKindCounts = useMemo(() => countScanKinds(scanFindings), [scanReportData]);
  const visibleScanFindings = useMemo(() => sortScanFindings(
    filterScanFindings(scanFindings, {kind: scanKind, reviewedOnly: scanReviewedOnly, hideGeneric: scanHideGeneric, unmarkedOnly, marks}),
    scanSort), [scanReportData, scanKind, scanSort, scanReviewedOnly, scanHideGeneric, unmarkedOnly, markState]);
  const scanComplete = !!scanReportData && scanReportData.complete === true
    && !(scanReportData.failures?.length) && !scanReportData.review_failures && !scanReportData.interrupted;
  const scanBlockedByJob = !!jobId && (job?.kind !== 'read' || String(job?.book_id || '') !== String(book?.id || ''));
  const scanTerminal = ['done', 'error', 'cancelled'].includes(scanJobForBook?.status);
  const scanDisplayTotal = scanJobForBook?.total || scanReportData?.total || 0;
  const scanReportDone = scanReportData
    ? Math.max(0, (scanReportData.total || 0) - (scanReportData.pending_count || 0) - (scanReportData.failures?.length || 0)) : 0;
  const scanDisplayDone = scanJobForBook?.total && !scanTerminal ? (scanJobForBook.progress || 0)
    : scanReportData ? scanReportDone : (scanJobForBook?.progress || 0);
  const scanRetryLabel = scanReportData?.interrupted || (scanReportData?.pending_count || 0) > 0 ? '继续原书初筛'
    : scanReportData?.failures?.length > 0 ? '重试失败章节'
      : scanReportData?.review_failures > 0 ? '重试失败复核'
        : scanReportData?.complete ? null
          : ['error', 'cancelled'].includes(scanJobForBook?.status) ? '继续原书初筛' : null;
  const scanStatusLabel = scanJobForBook?.status === 'running' ? '初筛运行中'
    : scanJobForBook?.status === 'queued' ? '初筛排队中'
      : scanJobForBook?.status === 'cancelled' ? '初筛已取消'
        : scanJobForBook?.status === 'error' ? '初筛已暂停'
          : scanReportData?.interrupted ? '初筛已中断 · 可继续'
            : (scanJobForBook?.status === 'done' || (!scanJobForBook?.status && scanReportData))
              ? (scanReportData?.complete === false ? '初筛部分完成' : '初筛完成') : '初筛提交中';
  const visitorLabel = visitorChecking ? '检测中…' : (!visitorModel.api_key && visitorModel.provider !== 'llama') ? '未配置模型' : visitorReady ? `我的模型就绪 · ${activeServiceLabel}` : '模型未就绪';
  const visitorClass = visitorReady ? 'ready' : visitorChecking ? 'pending' : 'warn';
  const revisionAvailable = !job?.published && (['error', 'cancelled'].includes(job?.status) || (job?.status === 'done' && job?.check_report?.draft_job_id)) && typeof job?.draft === 'string' && !!job.draft.trim();
  const revisionMetadataReady = !!job?.id && !!(job?.branch_id || job?.result?.branch_id) && Number.isInteger(job?.draft_chapter) && job.draft_chapter >= 1 && job.draft_chapter <= 100000;
  const outputText = job?.preview || job?.draft || '';
  const draftText = typeof job?.draft === 'string' ? job.draft : '';
  const showDraft = !!draftText.trim() && !!job?.preview && draftText !== job.preview;
  const report = job?.check_report;
  const coverage = report?.coverage;
  const repairs = (report?.repaired?.relocated ?? 0) + (report?.repaired?.direction ?? 0);
  const checkStateLabel = checkChapter
    ? (job?.kind === 'consistency' && ['queued', 'running'].includes(job?.status)
      ? `检查中 · IF ${checkChapter} 章`
      : report && report.chapter === checkChapter
        ? (report.incomplete ? `已检查 IF ${checkChapter} 章 · 未完成` : `已检查 IF ${checkChapter} 章 · ${report.findings?.length ?? 0} 条`)
        : `IF ${checkChapter} 章`)
    : '未选择章节';
  const importDisabled = !!jobId || submitting || !!scanJobId || replacing || loading || exporting || inspecting || scanStarting || scanClearing || importing;
  const checkFeedback = report ? confirmedFeedback(report.findings, checkDecisions) : '';

  async function refreshStatus() {
    if (document.hidden) return;
    const next = await engine.status();
    setStatus(previous => statusViewChanged(previous, next) ? next : previous);
  }
  function fillSettingsForm(profile) {
    settingsForm.resetFields();
    settingsForm.setFieldsValue({
      name: profile.name || '', provider: profile.provider || VISITOR_DEFAULT.provider,
      api_url: profile.api_url || VISITOR_DEFAULT.api_url, model: profile.model || VISITOR_DEFAULT.model,
      reasoning_effort: profile.reasoning_effort || VISITOR_DEFAULT.reasoning_effort, api_key: '',
    });
    settingsOriginRef.current = apiOrigin(profile.api_url || '');
    setHasStoredKey(!!profile.api_key);
  }
  function applyProfileStore(next) {
    const previousActive = activeProfile(profileStore);
    const saved = saveModelStore(next);
    if (!saved.ok) return {ok: false, error: saved.error, normalized: null};
    const normalized = saved.store;
    setProfileStore(normalized);
    const nextActive = activeProfile(normalized);
    const changed = ['provider', 'api_url', 'model', 'reasoning_effort', 'api_key']
      .some(key => previousActive?.[key] !== nextActive?.[key]);
    if (changed) {
      setVisitorModel(profileToModel(nextActive));
      setVisitorReady(false); setVisitorError('');
    }
    return {ok: true, error: '', normalized};
  }
  function openSettings() {
    if (scanJobId || scanStarting || scanClearing) { setError('原书初筛运行中，暂时不能打开或切换模型；请等待或取消初筛。'); return; }
    const active = activeProfile(profileStore);
    setSettingsOpen(true); setSettingsError(''); setSettingsNotice(''); setSettingsLoaded(true); setSettingsLoading(false);
    setSettingsProfileId(active.id);
    fillSettingsForm(active);
  }
  function selectSettingsProfile(id) {
    const profile = profileStore.profiles.find(item => item.id === id);
    if (!profile) return;
    setSettingsProfileId(id); fillSettingsForm(profile); setSettingsError(''); setSettingsNotice('');
  }
  function newSettingsProfile() {
    const profile = createProfile({...VISITOR_DEFAULT, name: '新配置'}, VISITOR_DEFAULT, modelProfileId());
    setSettingsProfileId(profile.id); fillSettingsForm(profile); setSettingsError('');
    setSettingsNotice('这是新配置草稿，填写后点“保存并测试”才会保存并切换。');
  }
  async function importSettingsProfiles(selectedFile) {
    if (settingsSaving) return;
    setSettingsError(''); setSettingsNotice('');
    try {
      const formValues = settingsForm.getFieldsValue();
      const fallback = {...VISITOR_DEFAULT, ...formValues, api_key: formValues.api_key || ''};
      const incoming = parseModelImport(await selectedFile.text(), fallback);
      const signature = p => [p.provider, p.api_url, p.model, p.reasoning_effort, p.api_key].join('\u0000');
      const known = new Set(profileStore.profiles.map(signature));
      const unique = [];
      for (const item of incoming) {
        const sig = signature(item);
        if (known.has(sig)) continue;
        known.add(sig); unique.push(item);
      }
      if (!unique.length) {
        setSettingsNotice(`这 ${incoming.length} 个配置已经存在，已跳过重复导入。`);
        return;
      }
      let next = profileStore;
      for (const item of unique) next = upsertProfile(next, item, false);
      const applied = applyProfileStore(next);
      if (!applied.ok) { setSettingsError(applied.error); return; }
      const normalized = applied.normalized;
      const chosen = normalized.profiles.find(profile => profile.id === unique[0].id) || normalized.profiles.at(-1);
      if (chosen) { setSettingsProfileId(chosen.id); fillSettingsForm(chosen); }
      setSettingsNotice(`已导入 ${unique.length} 个新配置（跳过重复 ${incoming.length - unique.length} 个，不覆盖已有配置与 Key）；选择后点“保存并测试”切换使用。`);
    } catch (error) {
      setSettingsError(error.message || '导入配置失败。');
    }
  }
  function closeSettings() {
    if (settingsSaving) return;
    settingsForm.resetFields(); setSettingsError(''); setSettingsNotice(''); setSettingsOpen(false);
  }
  function deleteSettingsProfile() {
    const selected = profileStore.profiles.find(profile => profile.id === settingsProfileId);
    if (!selected) { setSettingsError('当前是新配置草稿，还没有保存。'); return; }
    if (profileStore.profiles.length <= 1) { setSettingsError('至少保留一个模型配置。'); return; }
    const applied = applyProfileStore(removeProfile(profileStore, selected.id));
    if (!applied.ok) { setSettingsError(applied.error); return; }
    const normalized = applied.normalized;
    const active = activeProfile(normalized);
    setSettingsProfileId(active.id); fillSettingsForm(active);
    setSettingsError(''); setSettingsNotice(`已删除配置：${selected.name}`);
  }
  async function saveSettings() {
    if (settingsLoading || settingsSaving || !settingsLoaded) return;
    let values;
    try { values = await settingsForm.validateFields(); } catch { return; }
    const selected = profileStore.profiles.find(profile => profile.id === settingsProfileId) || null;
    const isLocal = values.provider === 'llama';
    if (isLocal && selected?.api_key && !String(values.api_key || '').trim()) {
      setSettingsError('该配置保存了 API Key；切换到本地模型不会自动沿用旧 Key。请先点“清除该配置 Key”，或填写本地模型使用的 Key。');
      return;
    }
    const key = isLocal ? String(values.api_key || '').trim() : resolveApiKey({
      storedKey: selected?.api_key || '',
      typedKey: values.api_key,
      storedUrl: selected?.api_url || '',
      nextUrl: values.api_url,
    });
    if (!key && !isLocal) {
      setSettingsError(selected?.api_key
        ? 'API 地址已更改，出于安全考虑不会沿用旧 Key；请重新填写新地址的 Key。'
        : '请填写你自己的 API Key。');
      return;
    }
    let parsedUrl;
    try { parsedUrl = new URL(values.api_url.trim()); }
    catch { setSettingsError('API URL 格式无效。'); return; }
    const loopback = /^(?:127\.0\.0\.1|localhost|\[::1\])$/.test(parsedUrl.hostname);
    if (isLocal && !loopback) {
      setSettingsError('本地模型接口必须是 127.0.0.1 或 localhost；远程兼容接口请选择“自定义 OpenAI 兼容”。');
      return;
    }
    if (!isLocal && parsedUrl.protocol !== 'https:' && !loopback) {
      setSettingsError('出于 API Key 安全，远程模型接口必须使用 https://；本机服务可使用 http://127.0.0.1 或 http://localhost。');
      return;
    }
    const config = {provider: values.provider, api_url: values.api_url.trim(), model: values.model.trim(), reasoning_effort: values.reasoning_effort, api_key: key};
    setSettingsSaving(true); setSettingsError(''); setSettingsNotice(''); setVisitorChecking(true);
    try {
      const result = await checkModel(config);
      if (!result.ready) {
        setSettingsError(result.error || '模型未就绪，请检查地址、模型 ID 和 Key。');
        return;
      }
      const profile = createProfile({
        id: settingsProfileId || modelProfileId(),
        name: (values.name || '').trim() || selected?.name || `${values.provider} · ${config.model}`,
        ...config,
      });
      const applied = applyProfileStore(upsertProfile(profileStore, profile, true));
      if (!applied.ok) { setSettingsError(applied.error); return; }
      const normalized = applied.normalized;
      const active = activeProfile(normalized);
      setHasStoredKey(!!active.api_key); setVisitorReady(true); setVisitorError('');
      setSettingsOpen(false);
    } catch (e) {
      setSettingsError(e.message || '模型检测失败，请检查 API 地址、模型 ID 和 Key。');
    } finally { setSettingsSaving(false); setVisitorChecking(false); }
  }
  function clearVisitorKey() {
    const selected = profileStore.profiles.find(profile => profile.id === settingsProfileId);
    if (!selected) { settingsForm.setFieldValue('api_key', ''); setHasStoredKey(false); return; }
    const applied = applyProfileStore(upsertProfile(profileStore, {...selected, api_key: ''}, false));
    if (!applied.ok) { setSettingsError(applied.error); return; }
    setHasStoredKey(false);
    settingsForm.setFieldValue('api_key', '');
    setSettingsNotice('已清除该配置保存的 Key；如需继续调用请重新填写。');
  }
  useEffect(() => {
    const seq = ++modelCheckSeq.current;
    if (!visitorModel.api_url || !/^https?:\/\//i.test(visitorModel.api_url)) {
      setVisitorReady(false); setVisitorChecking(false); setVisitorError('请先配置模型 API 地址。');
      return;
    }
    if (!visitorModel.api_key && visitorModel.provider !== 'llama') {
      setVisitorReady(false); setVisitorChecking(false); setVisitorError('');
      return;
    }
    let alive = true;
    setVisitorChecking(true);
    checkModel(visitorModel)
      .then(result => {
        if (!alive || seq !== modelCheckSeq.current) return;
        setVisitorReady(!!result.ready);
        setVisitorError(result.ready ? '' : (result.error || '模型未就绪'));
      })
      .catch(error => {
        if (!alive || seq !== modelCheckSeq.current) return;
        setVisitorReady(false); setVisitorError(error.message || '模型检测失败');
      })
      .finally(() => { if (alive && seq === modelCheckSeq.current) setVisitorChecking(false); });
    return () => { alive = false; };
  }, [visitorModel]);
  async function refreshBooks() {
    const data = await engine.listBooks();
    setBooks(data.books);
    return data.books;
  }
  async function openChapter(n, id = current.current.book?.id) {
    if (!id) return;
    const request = ++current.current.chapterRequest;
    current.current.number = n;
    setNumber(n); setChapter(null); setChapterError('');
    store.set('chapter', n);
    try {
      const data = await engine.getChapter(id, n);
      if (request !== current.current.chapterRequest || String(current.current.book?.id) !== String(id)) return;
      setChapter(data);
    } catch (error) {
      if (request !== current.current.chapterRequest) return;
      setChapterError(error?.message || String(error));
    }
  }
  async function openBranch(id, reveal = true) {
    const bookId = current.current.book?.id;
    const request = ++current.current.branchRequest;
    setBranch(null); current.current.branch = null;
    const data = await engine.getBranch(id);
    if (request !== current.current.branchRequest || String(current.current.book?.id) !== String(bookId)) return;
    if (String(data.book_id) !== String(bookId)) throw new Error('支线不属于当前小说');
    current.current.branch = data; setBranch(data); store.set('branch', data.id);
    if (reveal) { setReaderMode('branch'); setTab('branches'); store.set('tab', 'branches'); setMobilePane('reader'); }
  }
  async function refreshBookState() {
    if (!current.current.book?.id) return null;
    const updated = await engine.getBook(current.current.book.id);
    current.current.book = updated; setBook(updated);
    return updated;
  }
  async function renameSelectedBranch() {
    const title = renameTitle.trim();
    if (!branch || !title) return;
    await engine.renameBranch(branch.id, {title});
    setRenameOpen(false);
    await refreshBookState();
    await openBranch(branch.id, false);
    await refreshBooks();
  }
  async function saveRename() {
    if (renameSaving || branchBusy || !renameTitle.trim()) return;
    setRenameSaving(true); setRenameError('');
    try { await renameSelectedBranch(); }
    catch (error) { setRenameError(error.message || String(error)); }
    finally { setRenameSaving(false); }
  }
  async function truncateSelectedBranch() {
    if (!branch) return;
    await engine.truncateBranch(branch.id);
    await refreshBookState();
    await openBranch(branch.id, false);
    await refreshBooks();
  }
  async function saveRejoin(clear = false) {
    if (!branch || rejoinSaving || branchBusy) return;
    const target = clear ? null : rejoinTarget;
    if (!clear && target == null) throw new Error('请选择要接回的原作章节');
    setRejoinSaving(true);
    try {
      await engine.setRejoin(branch.id, {rejoin_chapter: target});
      await refreshBookState();
      await openBranch(branch.id, false);
      await refreshBooks();
    } finally { setRejoinSaving(false); }
  }
  async function deleteSelectedBranch() {
    if (!branch) return;
    const removed = branch.id;
    await engine.deleteBranch(branch.id);
    const updated = await refreshBookState();
    const next = updated?.branches.find(item => item.id !== removed);
    if (next) await openBranch(next.id, false);
    else {
      current.current.branch = null; setBranch(null); store.set('branch', null);
      setReaderMode('original');
    }
    await refreshBooks();
  }
  async function openBook(id, restore = false) {
    if (current.current.scanStarting || scanStarting || scanClearing) { setError('原书初筛正在启动或清除记录，请稍候再切换书籍。'); return; }
    const request = ++current.current.bookRequest;
    ++current.current.chapterRequest; ++current.current.branchRequest;
    current.current.book = null; current.current.branch = null;
    setBook(null); setBranch(null); setChapter(null); setChapterError(''); setLoading(true); setReaderMode('original'); setMobilePane('reader');
    try {
      const data = await engine.getBook(id);
      if (request !== current.current.bookRequest) return;
      current.current.book = data; setBook(data); store.set('book', id);
      const n = restore ? Math.max(1, Math.min(data.chapter_count, Number(store.get('chapter')) || 1)) : 1;
      form.setFieldValue('fork_chapter', n);
      form.setFieldValue('rejoin_chapter', null);
      const savedBranch = restore ? store.get('branch') : null;
      if (!restore) store.set('branch', null);
      await openChapter(n, id);
      if (request !== current.current.bookRequest) return;
      if (savedBranch && data.branches.some(b => String(b.id) === savedBranch)) await openBranch(savedBranch, false);
    } finally { if (request === current.current.bookRequest) setLoading(false); }
  }
  async function reloadLibrary() {
    const list = await refreshBooks();
    if (list.length) await openBook(list[0].id);
    else {
      store.set('book', null); store.set('branch', null);
      current.current.book = null; current.current.branch = null;
      setBook(null); setBranch(null); setChapter(null); setReaderMode('original');
    }
  }
  async function prepareDataImport(selectedFile) {
    setDataImportError(''); setBackupModalNotice(''); setBackupModalError('');
    setInspecting(true);
    try {
      if (selectedFile.size > 128 * 1024 * 1024) throw new Error('备份文件超过 128 MiB，拒绝导入。');
      const text = await selectedFile.text();
      const summary = {...inspectBackup(text), filename: selectedFile.name};
      setPendingImport({text, summary});
    } catch (error) {
      setPendingImport({text: '', summary: null, filename: selectedFile.name});
      setDataImportError(error.message || String(error));
    } finally { setInspecting(false); }
  }
  async function replaceData() {
    if (replacing) return;
    if (exporting) { setDataImportError('备份导出尚未完成，请等待下载触发后再替换数据。'); return; }
    if (jobId || scanJobId || scanStarting || scanClearing || importing || (engine.status().active_jobs || 0) > 0) {
      setDataImportError('请先等待运行中的任务结束或取消，再恢复备份。'); return;
    }
    if (!pendingImport?.text) { setDataImportError('请选择要恢复的备份文件。'); return; }
    setReplacing(true); setDataImportError('');
    let replaced = false;
    try {
      await importData(pendingImport.text);
      replaced = true;
      const recoveryId = job?.id || engine.recoverJobId();
      if (recoveryId) { try { engine.dismissJob(recoveryId); } catch {} }
      try { if (scanJob?.id) engine.dismissJob(scanJob.id); } catch {}
      setJob(null); setJobId(null); current.current.jobId = null;
      setScanJob(null); setScanJobId(null); current.current.scanJobId = null; setScanReport(null); setScanCollapsed(true);
      scanContextRef.current = null;
      setCheckDecisions({});
      const summary = pendingImport.summary;
      await reloadLibrary();
      store.set('last_backup', null); setLastBackup('');
      setPendingImport(null); setBackupModalNotice(''); setBackupModalError('');
      setScanReloadEpoch(value => value + 1);
      setNotice(`已恢复备份：${summary.books} 本书 / ${summary.chapters} 个章节 / ${summary.branches} 条支线。`);
    } catch (error) {
      if (replaced) {
        setPendingImport(null);
        setError('备份数据已替换，但重新加载书架失败：' + (error.message || String(error)));
      } else {
        setDataImportError(error.message || String(error));
      }
    } finally { setReplacing(false); }
  }
  async function exportAll() {
    if (exporting) return;
    setExporting(true); setError(''); setBackupModalNotice(''); setBackupModalError('');
    try {
      const raw = await exportData();
      const now = new Date();
      const pad = value => String(value).padStart(2, '0');
      const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`;
      const filename = `novel-if-data-${stamp}.json`;
      const bytes = new Blob([raw]).size;
      const parsed = JSON.parse(raw);
      download(filename, new Blob([raw], {type: 'application/json'}));
      const iso = now.toISOString();
      store.set('last_backup', iso); setLastBackup(iso);
      const summary = `${filename} · ${parsed.books.length} 本书 / ${parsed.branches.length} 条支线 / ${parsed.chapters.length} 个章节 · ${(bytes / 1024 / 1024).toFixed(2)} MB`;
      setBackupModalNotice(`已生成备份并触发下载：${summary}。请在浏览器下载列表中确认文件位置。`);
      setNotice(`已生成备份 ${summary}。备份为明文，含原书全文与记忆，请妥善保管。`);
    } catch (error) {
      const message = error?.message || String(error);
      setBackupModalError(message);
      setError(message);
    } finally { setExporting(false); }
  }
  async function refreshAfterJob(completed) {
    if (completed.check_report || completed.kind === 'consistency' || completed.kind === 'original-scan') return;
    if (completed.recovered) return; // 刷新后恢复的旧任务不重新播放页面切换。
    await refreshBooks();
    const selected = current.current.book;
    if (!selected || (completed.result?.book_id && String(completed.result.book_id) !== String(selected.id))) return;
    const request = current.current.bookRequest;
    const updated = await engine.getBook(selected.id);
    if (request !== current.current.bookRequest || current.current.book?.id !== selected.id) return;
    current.current.book = updated; setBook(updated);
    await openChapter(current.current.number, selected.id);
    if (request !== current.current.bookRequest) return;
    const branchId = completed.result?.branch_id || current.current.branch?.id;
    if (branchId && updated.branches.some(b => String(b.id) === String(branchId))) {
      const reveal = completed.status === 'done' && !!completed.result?.branch_id;
      await openBranch(branchId, reveal);
    }
  }
  async function runJob(launch) {
    if (current.current.submitting || current.current.jobId || !visitorReady || atCapacity) throw new Error('你的模型未就绪、并发容量已满或本窗口已有任务');
    if (!visitorModel.api_key && visitorModel.provider !== 'llama') throw new Error('请先在“我的模型”中填写 API Key');
    current.current.submitting = true; setSubmitting(true); setError('');
    setJobCollapsed(false);
    try {
      const data = await launch(visitorModel);
      if (job?.id) { try { engine.dismissJob(job.id); } catch {} }
      current.current.jobId = String(data.job_id);
      setJob(null); setJobId(String(data.job_id));
    } finally { current.current.submitting = false; setSubmitting(false); }
  }
  function beginJob(launch, force = false) {
    if (current.current.submitting || current.current.jobId || !visitorReady || atCapacity) throw new Error('你的模型未就绪、并发容量已满或本窗口已有任务');
    if (!visitorModel.api_key && visitorModel.provider !== 'llama') throw new Error('请先在“我的模型”中填写 API Key');
    if (revisionAvailable && !force) { setPendingLaunch(() => ({launch, force})); return Promise.resolve(); }
    return runJob(launch);
  }
  async function reviseDraft() {
    if (!revisionAvailable || !revisionMetadataReady || !revisionFeedback.trim() || locked) throw new Error('请填写编辑反馈和有效的草稿章号，并等待模型可用');
    const feedback = revisionFeedback.trim();
    await beginJob(model => engine.startRevise(job.id, {feedback, model}), true);
    setRevisionFeedback('');
  }
  useEffect(() => { setRevisionFeedback(''); setCheckDecisions({}); }, [job?.id]);
  useEffect(() => { setCheckChapter(branch?.chapters.at(-1)?.number ?? null); }, [branch?.id, branch?.chapters.length]);
  useEffect(() => { setRejoinTarget(branch?.rejoin_chapter ?? null); }, [branch?.id, branch?.rejoin_chapter]);
  useEffect(() => {
    if (!autoScroll || job?.status !== 'running') return;
    const anchor = outputOpen ? drawerOutputRef.current : outputRef.current;
    if (!anchor) return;
    if (outputOpen) { anchor.scrollTop = anchor.scrollHeight; return; }
    const dock = anchor.closest('.task-dock');
    if (dock) dock.scrollTop = dock.scrollHeight;
  }, [outputText, draftText, autoScroll, outputOpen, job?.status]);
  useEffect(() => {
    if (!copyState) return;
    const timer = setTimeout(() => setCopyState(''), 1600);
    return () => clearTimeout(timer);
  }, [copyState]);
  async function copyOutput(text) {
    if (!text) return;
    try { await navigator.clipboard.writeText(text); setCopyState('已复制'); }
    catch { setError('复制失败，请手动选中文本复制'); }
  }
  async function openOriginalCitation(item, target) {
    const chapterNumber = target ? item.target_chapter : item.source_chapter;
    const quote = target ? item.target_quote : item.evidence_quote;
    const offset = target ? item.target_offset : item.evidence_offset;
    const row = await engine.getChapter(scanReport?.book_id || scanJobForBook?.book_id || book?.id, chapterNumber);
    if (!row || !Number.isInteger(offset) || row.text?.slice(offset, offset + quote.length) !== quote) {
      throw new Error('正文已变化，无法定位此引用；请重新检查。');
    }
    setCheckCitation({title: row.title, text: row.text, offset, quote});
  }
  function closeScanJob() {
    try { if (scanJobForBook?.id) engine.dismissJob(scanJobForBook.id); } catch {}
    setScanJob(null); setScanJobId(null); current.current.scanJobId = null; setScanCollapsed(true);
  }
  async function clearScanRecord() {
    if (!book || scanClearing) return;
    if (scanJobId || current.current.scanJobId) throw new Error('原书初筛正在运行，请先等待或取消后再清除记录。');
    const targetBookId = scanReport?.book_id || scanJobForBook?.book_id;
    if (!targetBookId || String(targetBookId) !== String(book.id)) throw new Error('当前显示的不是本书的初筛报告，无法清除。');
    setScanClearing(true);
    try {
      await engine.clearOriginalScanReport(targetBookId, {model: visitorModel});
      if (scanJobForBook?.id) { try { engine.dismissJob(scanJobForBook.id); } catch {} }
      setScanJob(null); setScanJobId(null); current.current.scanJobId = null;
      setScanReport(null); setScanCollapsed(true); scanContextRef.current = null;
      setScanReloadEpoch(value => value + 1);
      setNotice('已清除当前模型配置下的原书初筛记录，可重新发起初筛。');
    } finally { setScanClearing(false); }
  }
  async function openCheckCitation(item, target) {
    const report = job.check_report;
    const sourceId = target ? 'target' : item.source_id;
    const quote = target ? item.target_quote : item.evidence_quote;
    const offset = target ? item.target_offset : item.evidence_offset;
    const bookId = job.result?.book_id;
    let row;
    if (sourceId === 'target' && report.draft_job_id) {
      row = {title: `IF 第 ${report.chapter} 章 · 未保存草稿`, text: job.draft};
    } else if (sourceId?.startsWith('original-')) {
      row = await engine.getChapter(bookId, Number(sourceId.slice('original-'.length)));
    } else if (sourceId === 'target' || sourceId?.startsWith('if-')) {
      const number = sourceId === 'target' ? report.chapter : Number(sourceId.slice('if-'.length));
      const sourceBranch = await engine.getBranch(report.branch_id);
      if (sourceBranch.book_id === bookId) row = sourceBranch.chapters.find(chapter => chapter.number === number);
    }
    if (!row || !Number.isInteger(offset) || offset < 0 || row.text?.slice(offset, offset + quote.length) !== quote) {
      throw new Error('正文已变化，无法定位此引用；请重新检查。');
    }
    setCheckCitation({title: row.title, text: row.text, offset, quote});
  }
  function performCloseJob() {
    engine.dismissJob(job?.id);
    setJob(null);
    setCloseConfirmOpen(false);
  }
  function closeJob() {
    if (revisionAvailable) { setCloseConfirmOpen(true); return; }
    performCloseJob();
  }
  useEffect(() => {
    let alive = true;
    void refreshStatus();
    guard(async () => {
      const list = await refreshBooks();
      if (!alive) return;
      const saved = store.get('book');
      if (list.length) await openBook(list.some(b => String(b.id) === saved) ? saved : list[0].id, true);
    })();
    const timer = setInterval(refreshStatus, 10000);
    return () => { alive = false; clearInterval(timer); };
  }, []);
  useEffect(() => {
    if (!jobId) return;
    let alive = true, timer;
    async function poll() {
      try {
        const data = await engine.getJob(jobId);
        if (!alive) return;
        if (data.recovered && data.status === 'done' && data.published) {
          try { engine.dismissJob(data.id); } catch {}
          current.current.jobId = null; setJobId(null); setJob(null);
          await refreshStatus();
          return;
        }
        setJob(previous => jobViewChanged(previous, data) ? data : previous);
        if (['done', 'error', 'cancelled'].includes(data.status)) {
          current.current.jobId = null; setJobId(null);
          if (data.status === 'error') setError(describe(data.error) || '任务失败');
          try { await refreshStatus(); } catch {}
          try { await refreshAfterJob(data); }
          catch (error) { if (alive) setError(error?.message || String(error)); }
          return;
        }
      } catch (e) {
        if (!alive) return;
        if (/任务不存在/.test(e.message)) {
          current.current.jobId = null; setJobId(null); setError('无法恢复任务：' + e.message); return;
        }
        setJob(previous => ({...previous, stage: e.message + '；自动重试中'}));
      }
      if (alive) timer = setTimeout(poll, 1000);
    }
    void poll();
    return () => { alive = false; clearTimeout(timer); };
  }, [jobId]);
  useEffect(() => {
    if (!scanJobId) return;
    let alive = true, timer;
    async function pollScan() {
      try {
        const data = await engine.getJob(scanJobId);
        if (!alive) return;
        setScanJob(previous => scanJobViewChanged(previous, data) ? data : previous);
        if (['done', 'error', 'cancelled'].includes(data.status)) {
          let report = data.status === 'done' ? data.scan_report : null;
          const context = scanContextRef.current;
          const targetBookId = context?.book_id || book.id;
          const targetModel = context?.model || visitorModel;
          if (data.status !== 'done') {
            try { report = await engine.getOriginalScanReport(targetBookId, {model: targetModel}); }
            catch (error) { if (alive) setNotice(`读取初筛断点失败：${error.message}`); }
          }
          if (!alive) return;
          current.current.scanJobId = null; setScanJobId(null);
          const currentModel = visitorModelRef.current;
          const sameModel = !context?.model || (context.model.api_url === currentModel.api_url
            && context.model.model === currentModel.model
            && context.model.reasoning_effort === currentModel.reasoning_effort
            && context.model.provider === currentModel.provider);
          const sameBook = report && String(report.book_id) === String(current.current.book?.id);
          if (report && sameBook && sameModel) setScanReport(report);
          else if (report) setNotice('原书初筛已结束，但你已切换书籍或模型；请切回原书与原模型后查看结果。');
          if (data.status === 'error') {
            setError(describe(data.error) || '原书矛盾初筛失败');
            setScanCollapsed(false);
          }
          try { engine.dismissJob(data.id); } catch {}
          try { await refreshStatus(); } catch {}
          return;
        }
      } catch (e) {
        if (!alive) return;
        setError(e.message || String(e));
        current.current.scanJobId = null; setScanJobId(null);
        await refreshStatus();
        return;
      }
      if (alive) timer = setTimeout(pollScan, 1000);
    }
    void pollScan();
    return () => { alive = false; clearTimeout(timer); };
  }, [scanJobId]);
  useEffect(() => {
    let alive = true;
    setScanReport(null);
    if (!scanJobId) { setScanJob(null); scanContextRef.current = null; }
    if (!book?.id) return () => { alive = false; };
    engine.getOriginalScanReport(book.id, {model: visitorModelRef.current})
      .then(report => { if (alive && report && !current.current.scanJobId) setScanReport(report); })
      .catch(error => { if (alive) setError(`读取本地初筛报告失败：${error.message}`); });
    return () => { alive = false; };
  }, [book?.id, modelIdentity, scanReloadEpoch]);
  useEffect(() => {
    setScanShowCount(40); setScanExplainedCount(12);
    setScanKind('all'); setScanSort('priority'); setScanReviewedOnly(false); setScanHideGeneric(false);
  }, [scanReport?.book_id, scanReport?.model, scanReport?.checked_at]);
  useEffect(() => { setScanShowCount(40); }, [scanKind, scanReviewedOnly, scanHideGeneric, unmarkedOnly]);
  useEffect(() => {
    if (scanJobId || !scanReport) return;
    if (scanReport.complete === false || scanReport.interrupted || scanReport.pending_count > 0
      || scanReport.failures?.length > 0 || scanReport.review_failures > 0) setScanCollapsed(false);
  }, [scanReport?.checked_at, scanReport?.complete, scanReport?.interrupted, scanReport?.pending_count,
    scanReport?.failures?.length, scanReport?.review_failures, scanJobId]);
  useEffect(() => {
    if (!job) return;
    if (job.status === 'error' || job.status === 'cancelled' || job.check_report
      || (job.status === 'done' && job.draft && !job.published)) setJobCollapsed(false);
  }, [job?.status, job?.id]);

  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(''), 9000);
    return () => clearTimeout(timer);
  }, [notice]);
  useEffect(() => {
    if (!jobId) return;
    const node = document.querySelector('.job-panel:not(.scan-panel)');
    if (node && window.matchMedia('(max-width: 1024px)').matches) node.scrollIntoView({block: 'nearest'});
  }, [jobId]);
  useEffect(() => {
    if (!scanJobId) return;
    const node = document.querySelector('.scan-panel');
    if (node && window.matchMedia('(max-width: 1024px)').matches) node.scrollIntoView({block: 'nearest'});
  }, [scanJobId]);
  useEffect(() => {
    const chapters = branch?.chapters || [];
    setIfOpenKeys(chapters.length ? [String(chapters.at(-1).number)] : []);
    setIfFocus(null);
  }, [branch?.id]);
  useEffect(() => {
    if (readerMode !== 'branch' || !ifFocus) return;
    const timer = setTimeout(() => {
      document.getElementById(`if-ch-${ifFocus}`)?.scrollIntoView({block: 'start'});
    }, 60);
    return () => clearTimeout(timer);
  }, [readerMode, ifFocus, branch?.id]);

  async function beginScanJob() {
    if (!book) throw new Error('请先打开小说');
    if (!visitorReady) throw new Error('模型未就绪，请先在“我的模型”中完成配置或等待检测。');
    if (current.current.scanJobId || current.current.scanStarting || scanStarting || scanJobId) throw new Error('原书初筛已在运行，请等待或取消当前初筛。');
    if (submitting) throw new Error('另一个任务正在启动，请稍候。');
    if (!visitorModel.api_key && visitorModel.provider !== 'llama') throw new Error('请先在“我的模型”中填写 API Key');
    if (atCapacity) throw new Error('并发容量已满，请等待当前任务结束。');
    if (jobId && job?.kind !== 'read') throw new Error('只有“理解全书/理解至本章”可与原书初筛并行；请等待当前任务结束。');
    if (scanClearing || inspecting || importing || replacing) throw new Error('当前正在处理其他数据操作，请稍候再发起原书初筛。');
    if (scanReport?.findings?.length && !marksReady) throw new Error('人工核对记录尚未加载，请稍后再试。');
    if (confirmedCount + rejectedCount && !window.confirm('重试会重新生成报告并清除本次人工核对标记。请先导出工作台备份。继续重试？')) return;
    setError('');
    current.current.scanStarting = true; setScanStarting(true);
    const scanModel = {...visitorModel};
    try {
      const data = await engine.startOriginalScan(book.id, {model: scanModel});
      current.current.scanJobId = String(data.job_id);
      scanContextRef.current = {book_id: book.id, model: scanModel};
      setScanJobId(String(data.job_id)); setScanJob(null);
      setScanReport(null); setScanCollapsed(false);
    } finally { current.current.scanStarting = false; setScanStarting(false); }
  }

  async function importBook() {
    if (scanJobId || scanStarting || scanClearing || replacing || importing) { setBookImportError('原书初筛或其他导入/恢复操作正在进行，请稍候。'); return; }
    if (!file) { setBookImportError('请选择 TXT / EPUB 文件'); return; }
    if (!/\.(txt|epub)$/i.test(file.name)) { setBookImportError('仅支持 TXT / EPUB'); return; }
    if (file.size > 32 * 1024 * 1024) { setBookImportError('文件不能超过 32 MiB'); return; }
    setBookImportError(''); setImporting(true);
    try {
      const data = await engine.importBook({filename: file.name, title: importTitle.trim() || undefined, buffer: await file.arrayBuffer()});
      await refreshBooks(); await openBook(data.id);
      setImportOpen(false); setFile(null); setImportTitle('');
    } catch (error) {
      setBookImportError(error.message || String(error));
    } finally { setImporting(false); }
  }
  const forkHere = () => {
    form.setFieldValue('fork_chapter', number);
    if (form.getFieldValue('rejoin_chapter') != null && form.getFieldValue('rejoin_chapter') <= number) form.setFieldValue('rejoin_chapter', null);
    setTab('create'); store.set('tab', 'create'); setMobilePane('if');
  };
  const rejoinRange = branch?.rejoin_chapter && branch.rejoin_chapter > branch.fork_chapter + 1
    ? `${branch.fork_chapter + 1}${branch.rejoin_chapter > branch.fork_chapter + 2 ? `—${branch.rejoin_chapter - 1}` : ''}` : '';
  const branchRejoinOptions = branch ? (book?.chapters || []).filter(c => c.number > branch.fork_chapter).map(c => ({value: c.number, label: `第 ${c.number} 章 · ${c.title}`})) : [];
  const exportBranch = () => {
    const rejoinNote = branch.rejoin_chapter
      ? `\n\n【接回原作第 ${branch.rejoin_chapter} 章${branch.rejoin_title ? `「${branch.rejoin_title}」` : ''}；${rejoinRange ? `原作第 ${rejoinRange} 章由本支线 IF 章节替代` : 'IF 章节后直接接回原作，不替代中间原作章节'}】`
      : '';
    download(`${branch.title}.txt`, new Blob([`${branch.title}\n\nIF目标：${branch.premise}\n\n${branch.chapters.map(c => c.text).join('\n\n')}${rejoinNote}`], {type: 'text/plain;charset=utf-8'}));
    setNotice('已导出支线 TXT；文件为明文，含正文内容，请妥善保管。');
  };
  const tocData = useMemo(() => (book?.chapters || []).map(c => ({key: String(c.number), title: <span>{c.read && <span className="read-mark">✓</span>}{c.title}</span>})), [book?.id, book?.chapters]);
  const toc = <div className="toc-content"><div className="pane-heading">章节 <span>{book?.chapter_count || 0} · 已理解 {book?.read_chapters || 0}</span></div><Tree blockNode selectedKeys={[String(number)]} treeData={tocData} onSelect={keys => { if (keys.length) { setReaderMode('original'); setTocOpen(false); setMobilePane('reader'); guard(openChapter)(Number(keys[0])); } }}/></div>;
  const branchOptions = (book?.branches || []).map(b => ({value: b.id, label: `${b.title}${b.chapter_count ? ` · ${b.chapter_count}章` : ''}${b.created_at ? ` · ${b.created_at.slice(5, 16)}` : ''}`}));
  const createForkTitle = book?.chapters?.find(c => c.number === createFork)?.title;
  const createRejoinTitle = book?.chapters?.find(c => c.number === createRejoin)?.title;
  const ifPane = <section className="if-content" aria-label="IF 工作区"><Tabs activeKey={tab} onChange={value => { setTab(value); store.set('tab', value); }} items={[
    {key: 'create', label: '创建 IF', children: <Form form={form} layout="vertical" initialValues={{chapter_words: 1200, fork_chapter: 1}} onFinish={guard(values => beginJob(model => engine.startBranch(book.id, {...values, rejoin_chapter: values.rejoin_chapter ?? null, title: values.title.trim(), premise: values.premise.trim(), style: values.style?.trim() || '', model})))}>
      <Form.Item label="支线名称" name="title" rules={[{required: true, whitespace: true, message: '填写支线名称'}]}><Input aria-label="支线名称"/></Form.Item>
      <Form.Item label="分叉章节（仅沿用分歧前事实）" name="fork_chapter" rules={[{required: true}]}><Select aria-label="分叉章节" options={(book?.chapters || []).map(c => ({value: c.number, label: c.title + ' 之后'}))} onChange={value => { if (form.getFieldValue('rejoin_chapter') != null && form.getFieldValue('rejoin_chapter') <= value) form.setFieldValue('rejoin_chapter', null); }}/></Form.Item>
      <div className="fork-hint">{createFork ? <>分歧点：<strong>{createForkTitle || `阅读段 ${createFork}`} 之后</strong>。该章结束前的事实保留；未设置接回点时，之后原作全部作废。</> : '请选择第 1 章或之后的章节作为分叉点。'}</div>
      <Form.Item label="接回原作章节（可选，仅改写中间一段）" name="rejoin_chapter"><Select aria-label="接回原作章节" allowClear placeholder="不接回，自由续写" options={(book?.chapters || []).filter(c => c.number > (createFork || 0)).map(c => ({value: c.number, label: `第 ${c.number} 章 · ${c.title}`}))}/></Form.Item>
      {createRejoin ? <div className="fork-hint">改写段：{createRejoin > (createFork || 0) + 1
        ? `IF 章节替代原作第 ${(createFork || 0) + 1}${createRejoin > (createFork || 0) + 2 ? `—${createRejoin - 1}` : ''} 章，之后从原作第 ${createRejoin} 章${createRejoinTitle ? `「${createRejoinTitle}」` : ''}接回。`
        : `IF 章节后直接从原作第 ${createRejoin} 章${createRejoinTitle ? `「${createRejoinTitle}」` : ''}接回，不替代中间原作章节。`}</div> : null}
      <Form.Item label="IF 设定 / 转折点" name="premise" rules={[{required: true, whitespace: true, message: '填写 IF 设定'}]}><Input.TextArea aria-label="IF 设定" rows={6}/></Form.Item>
      <Form.Item label="写作风格（可选）" name="style"><Input.TextArea aria-label="写作风格" rows={3}/></Form.Item>
      <Form.Item label="每章字数" name="chapter_words" rules={[{required: true}]}><InputNumber aria-label="每章字数" step={100}/></Form.Item>
      <Button type="primary" htmlType="submit" block disabled={!book || locked} loading={submitting}>创建支线并写首章</Button>
    </Form>},
    {key: 'branches', label: `支线 ${book?.branches?.length || 0}`, children: <><Select aria-label="选择支线" placeholder="选择支线" value={branch?.id} options={branchOptions} onChange={guard(id => openBranch(id, false))} className="full-width" popupMatchSelectWidth={340}/>{branch ? <><div className="fork-card"><div className="fork-kicker">开篇位置</div><div className="fork-title">{branch.fork_chapter ? `${branch.fork_title || `阅读段 ${branch.fork_chapter}`} 之后` : '故事开始前'}</div><div className="fork-book">《{branch.book_title || book?.title}》</div><p>{branch.fork_chapter ? branch.rejoin_chapter ? (branch.rejoin_chapter > branch.fork_chapter + 1 ? `保留该章结束前的事实；IF 章节替代原作第 ${rejoinRange} 章，并在原作第 ${branch.rejoin_chapter} 章接回。` : `保留该章结束前的事实；IF 章节后直接接回原作第 ${branch.rejoin_chapter} 章，不替代中间原作章节。`) : '只保留该章结束前的事实；未设置接回点，这一章之后的原作全部作废。' : '不采用原作剧情，从故事开始前改写。'}</p>{branch.fork_excerpt && <details className="fork-excerpt"><summary>查看分歧点原文尾段</summary><pre>{branch.fork_excerpt}</pre></details>}</div><div className="branch-meta"><span>{branch.chapters.length} 章</span><span>{branch.chapter_words} 字/章</span><span>{branch.fork_chapter ? '从原作分叉' : '故事开始前'}</span></div><div className="branch-rejoin"><div className="branch-section-head">接回原作 <span>{branch.rejoin_chapter ? `第 ${branch.rejoin_chapter} 章` : '未设置'}</span></div>{branch.rejoin_chapter ? <p className="rejoin-note">{rejoinRange ? `IF 章节替代原作第 ${rejoinRange} 章，之后` : 'IF 章节后直接'}从原作第 {branch.rejoin_chapter} 章{branch.rejoin_title ? `「${branch.rejoin_title}」` : ''}接回，后续继续沿用原作。</p> : <p className="rejoin-note">只对原作中间一段不满时，可在这里选择接回点：IF 章节之后恢复原作，中间原作章节由本支线替代。</p>}<Space wrap><Select aria-label="接回原作章节" value={rejoinTarget} onChange={setRejoinTarget} options={branchRejoinOptions} placeholder="选择接回原作章节" style={{minWidth: 230}} popupMatchSelectWidth={380}/><Button loading={rejoinSaving} disabled={branchBusy || rejoinSaving || !branch.chapters.length || rejoinTarget == null || rejoinTarget === branch.rejoin_chapter} onClick={guard(() => saveRejoin(false))}>{branch.rejoin_chapter ? '更新接回点' : '设置接回点'}</Button>{branch.rejoin_chapter && <Button disabled={branchBusy || rejoinSaving} onClick={guard(() => saveRejoin(true))}>取消接回</Button>}</Space>{!branch.chapters.length && <p className="branch-note">空支线不保留接回点。若首章失败或取消，请在写出首章后重新设置接回点。</p>}</div><Space direction="vertical" className="branch-actions"><Button type="primary" disabled={locked} onClick={guard(() => beginJob(model => engine.startContinue(branch.id, {model})))}>续写一章</Button><Button disabled={locked} onClick={guard(() => beginJob(model => engine.startRegenerate(branch.id, {model})))}>{branch.chapters.length ? '重新生成末章（保留原版）' : '重新生成首章'}</Button><Button onClick={() => { setReaderMode('branch'); setMobilePane('reader'); }}>阅读支线</Button><Button onClick={exportBranch}>导出 TXT</Button></Space><div className="branch-section"><div className="branch-section-head">已写章节 <span>{branch.chapters.length}</span></div>{branch.chapters.length ? <div className="branch-chapter-list">{branch.chapters.map(c => <button type="button" key={c.number} className={`branch-chapter ${readerMode === 'branch' && ifFocus === c.number ? 'active' : ''}`} aria-current={readerMode === 'branch' && ifFocus === c.number ? 'true' : undefined} onClick={() => { setReaderMode('branch'); setMobilePane('reader'); setIfFocus(c.number); setIfOpenKeys([String(c.number)]); }}><span className="branch-chapter-num">{c.number}</span><span className="branch-chapter-title">{c.title}</span><span className="branch-chapter-count">{c.text.length} 字</span></button>)}</div> : <div className="branch-empty">还没有正文。点“续写一章”开始。</div>}</div><div className="branch-admin"><Button size="small" disabled={branchBusy} onClick={() => { setRenameTitle(branch.title); setRenameError(''); setRenameOpen(true); }}>重命名</Button><Popconfirm title="删除最后一章？" description={`将删除第 ${branch.chapters.length} 章正文，其他章保留；${branch.chapters.length === 1 && branch.rejoin_chapter ? `接回原作第 ${branch.rejoin_chapter} 章的设置也将清除。` : ""}之后可重新续写。不可恢复，建议先导出 TXT。`} okText="确认删除" cancelText="取消" okButtonProps={{danger: true}} disabled={branchBusy || !branch.chapters.length} onConfirm={guard(truncateSelectedBranch)}><Button size="small" danger disabled={branchBusy || !branch.chapters.length}>删除末章</Button></Popconfirm><Popconfirm title="删除整条支线？" description="正文和支线记忆会一并删除，无法恢复；原书不受影响。建议先导出 TXT 备份。" okText="确认删除" cancelText="取消" okButtonProps={{danger: true}} disabled={branchBusy} onConfirm={guard(deleteSelectedBranch)}><Button size="small" danger type="text" disabled={branchBusy}>删除支线</Button></Popconfirm></div><p className="branch-note">不进行自动评分，质量只由你的阅读感受决定。重新生成会新建支线并保留原版；“删除末章”只移除最后一条正文，便于重写。</p><Collapse className="details" items={[{key: 'premise', label: '设定 / 风格', children: <pre>{branch.premise}{branch.style ? '\n\n' + branch.style : ''}</pre>}, {key: 'outline', label: '支线大纲', children: <pre>{describe(branch.outline)}</pre>}]}/><Collapse className="details" items={[{key: 'all', label: `全部支线（${book?.branches?.length || 0}）`, children: <div className="branch-overview-list">{(book?.branches || []).map(item => <button type="button" key={item.id} className={`branch-overview-item ${item.id === branch.id ? 'active' : ''}`} aria-current={item.id === branch.id ? 'true' : undefined} onClick={guard(() => openBranch(item.id, false))}><span className="branch-overview-title">{item.title}</span><span className="branch-overview-meta">{item.created_at ? `${item.created_at.slice(5, 16)} · ` : ''}{item.fork_chapter ? `从「${item.fork_title || `阅读段 ${item.fork_chapter}`}」之后` : '故事开始前'} · {item.chapter_count} 章</span></button>)}</div>}]}/></> : <div className="branch-empty-state">选择一条支线查看开篇位置和管理操作，或到“创建 IF”新建。</div>}</>}
  ]}/></section>;

  const moreMenu = {items: [
    {key: 'export', label: exporting ? '正在导出备份…' : '导出备份', disabled: exporting, onClick: () => guard(exportAll)()},
    {key: 'restore', label: inspecting ? '正在读取备份…' : '恢复备份…', disabled: importDisabled, onClick: () => dataFileRef.current?.click()},
    {key: 'help', label: '使用帮助', onClick: () => window.open('help.html', '_blank', 'noopener,noreferrer')},
  ]};
  return <ConfigProvider componentSize="middle" wave={{disabled: true}} theme={{token: {borderRadius: 8, borderRadiusLG: 14, colorPrimary: '#2f6b5f', colorInfo: '#2f6b5f', colorText: '#252a2e', colorTextSecondary: '#5f666a', colorBorder: '#e0dacd', colorBgContainer: '#fffdf8', colorBgLayout: '#f1eee7', colorLink: '#2f6b5f', fontSize: 13.5, controlHeight: 32}, components: {Button: {primaryShadow: '0 2px 8px rgba(47, 107, 95, .22)', defaultShadow: 'none', fontWeight: 500}, Select: {optionSelectedBg: '#e7f0ec'}, Collapse: {headerPadding: '8px 12px', contentPadding: '8px 12px'}}}}>
    <div className="workbench">
      <header className="toolbar"><div className="brand-block"><span className="brand">小说工作台</span></div><Select aria-label="选择小说" className="book-select" placeholder="选择小说" value={book?.id} loading={loading} disabled={!!scanJobId || scanStarting || scanClearing || replacing || exporting || importing} options={books.map(b => ({value: b.id, label: b.title}))} onChange={guard(id => openBook(id))}/><Button disabled={!!scanJobId || scanStarting || scanClearing || replacing || importing} onClick={() => { setBookImportError(''); setImportOpen(true); }}>导入小说</Button><Button disabled={!!scanJobId || scanStarting || scanClearing} onClick={openSettings}>我的模型</Button><Button className="desktop-secondary" loading={exporting} onClick={guard(exportAll)}>导出备份</Button><Button className="desktop-secondary" loading={inspecting} disabled={importDisabled} onClick={() => dataFileRef.current?.click()}>恢复备份</Button><Button className="help-button desktop-secondary" href="help.html" target="_blank" rel="noopener noreferrer" aria-label="打开使用帮助">帮助</Button><Dropdown menu={moreMenu} trigger={['click']}><Button className="more-actions" loading={exporting}>更多</Button></Dropdown><input ref={dataFileRef} type="file" accept=".json,application/json" hidden onChange={event => { const selected = event.target.files?.[0]; event.target.value = ''; if (selected) guard(prepareDataImport)(selected); }}/><Tag bordered={false} className={`model-status ${visitorClass}`} color={visitorReady ? 'success' : 'warning'} role="button" tabIndex={0} aria-disabled={!!scanJobId || scanStarting || scanClearing} aria-label={`当前模型：${activeServiceLabel}，${visitorModel.model}，思考：${visitorModel.reasoning_effort}，${visitorLabel}，任务 ${status.active_jobs ?? 0}/${status.max_concurrency ?? 1}`} onClick={() => { if (!scanJobId && !scanStarting && !scanClearing) openSettings(); }} onKeyDown={event => { if (scanJobId || scanStarting || scanClearing) return; if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); openSettings(); } }} title={(scanJobId || scanStarting || scanClearing) ? '原书初筛运行中，暂时不能切换模型' : `${VISITOR_PROVIDERS[visitorModel.provider]?.label || visitorModel.provider} · ${visitorModel.model} · 思考：${visitorModel.reasoning_effort} · 任务 ${status.active_jobs ?? 0}/${status.max_concurrency ?? 1}`}>{visitorLabel} · {status.active_jobs ?? 0}/{status.max_concurrency ?? 1}</Tag></header>
      {error && <Alert className="notice-bar" type="error" message={error} closable onClose={() => setError('')} showIcon/>}
      {notice && <Alert className="notice-bar" type="success" message={notice} closable onClose={() => setNotice('')} showIcon/>}
      <span className="sr-only" role="status" aria-live="polite">{copyState}</span>
      <div className="mobile-navigation"><Button onClick={() => setTocOpen(true)} disabled={!book}>章节</Button><Tabs activeKey={mobilePane} onChange={setMobilePane} items={[{key: 'reader', label: '阅读'}, {key: 'if', label: 'IF / 支线'}]}/><Button className="help-mobile" href="help.html" target="_blank" rel="noopener noreferrer" aria-label="打开使用帮助">帮助</Button></div>
      <div className="task-dock">
      {branch && <section className={`consistency-panel ${checkPanelOpen ? '' : 'collapsed'}`} aria-label="一致性检查入口"><div className="check-panel-head"><strong>独立一致性检查</strong><span className="check-panel-state">{checkStateLabel}</span>{report && <Button type="link" size="small" onClick={() => { setJobCollapsed(false); setTimeout(() => document.querySelector('.consistency-report')?.scrollIntoView({block: 'start'}), 0); }}>查看结果</Button>}<Button type="text" size="small" aria-label={checkPanelOpen ? '收起一致性检查' : '展开一致性检查'} aria-expanded={checkPanelOpen} onClick={() => setCheckPanelOpen(v => !v)}>{checkPanelOpen ? '收起' : '展开'}</Button></div><div className="check-panel-body"><Space wrap><Select aria-label="检查 IF 章节" placeholder="选择已保存章节" value={checkChapter} onChange={setCheckChapter} style={{minWidth: 220}} options={branch.chapters.map(c => ({value:c.number,label:`IF ${c.number} · ${c.title}`}))}/><Button disabled={locked || !checkChapter} onClick={guard(() => beginJob(model => engine.startConsistencyCheck(branch.id, {chapter:checkChapter, model})))}>检查所选章节</Button></Space><details className="check-help"><summary>检查范围</summary><p>从目标章提取物品，检索分叉章及之前的原作和此前 IF 正文；只把命中处及相邻上下文发给模型。另初筛目标章内明确同时的人物位置。</p></details></div></section>}
      {(job || jobId) && <section className={`job-panel ${jobCollapsed ? 'collapsed' : ''}`} aria-label="后台任务"><div className="job-row"><span role="status" className={`job-status ${job?.status || 'queued'}`}>{({done: '任务完成', error: '任务失败', cancelled: '已取消', running: '运行中', queued: '排队中'})[job?.status] || '提交成功'} · {job?.stage || ''}</span><Space size={6} wrap><span className="job-meta">{outputText.length} 字{job?.reasoning_chars ? ` · 思考 ${job.reasoning_chars} 字` : ''}</span>{jobId ? <Button onClick={guard(async () => { await engine.cancelJob(jobId); setJob(j => ({...j, stage: '已请求取消'})); })}>取消任务</Button> : <Button type="text" onClick={guard(closeJob)}>关闭</Button>}<Button type="text" size="small" aria-label={jobCollapsed ? '展开后台任务' : '收起后台任务'} aria-expanded={!jobCollapsed} onClick={() => setJobCollapsed(v => !v)}>{jobCollapsed ? '展开' : '收起'}</Button></Space></div><Progress aria-label="任务进度" percent={job?.total ? Math.min(100, Math.round(100 * (job.progress || 0) / job.total)) : 0} status={job?.status === 'error' ? 'exception' : job?.status === 'done' ? 'success' : 'active'} size="small" format={() => job?.total ? `${job.progress || 0}/${job.total}` : ''}/>
        {job?.recovery_error && <Alert type="warning" showIcon message={job.recovery_error}/>}
        {job?.recovered && <Alert type="info" showIcon message="已恢复本标签页最近任务。未完成任务不会自动继续；关闭面板将清除恢复记录。"/>}
        <div className="job-output-wrap"><div className="job-output-bar"><span>模型输出{job?.status === 'running' ? ' · 实时' : ''}</span><Space size={10} wrap><Checkbox checked={autoScroll} onChange={event => setAutoScroll(event.target.checked)}>自动滚动</Checkbox><Button type="link" size="small" disabled={!outputText} onClick={() => copyOutput(outputText)}>{copyState || '复制'}</Button><Button type="link" size="small" disabled={!outputText} onClick={() => setOutputOpen(true)}>放大查看</Button></Space></div><pre className="job-output" ref={outputRef}>{outputText || '等待模型输出…'}</pre></div>
        {showDraft && <div className="job-output-wrap"><div className="job-output-bar"><span>{job?.published ? '本次正文（已保存）' : '最后完整草稿（未保存）'}</span><Space size={10}><Button type="link" size="small" onClick={() => copyOutput(draftText)}>{copyState || '复制'}</Button><Button type="link" size="small" onClick={() => setOutputOpen(true)}>放大查看</Button></Space></div><pre className="job-output job-draft">{draftText}</pre></div>}
        {revisionAvailable && <Button disabled={locked || !revisionMetadataReady} onClick={guard(() => beginJob(model => engine.startConsistencyCheck(job.branch_id || job.result.branch_id, {chapter:job.draft_chapter, draftJobId:job.id, model}), true))}>检查未保存草稿</Button>}
        {report && <section className="consistency-report" aria-label="一致性检查结果">
          <h3>IF 第 {report.chapter} 章 · 检查结果</h3>
          <p>{report.scope} · {report.model} · {report.checked_at}</p>
          <Alert type={report.incomplete ? 'warning' : 'info'} showIcon message={report.incomplete
            ? (report.review_failed ? '检查未完成：远距复核失败或超出预算，已保留原始线索，可继续检查未完成批次。' : '检查未完成：部分批次请求失败或证据无法校验。')
            : report.findings.length ? '以下是依据正文得到的待复核问题。' : '本次未找到待复核问题，不代表全文无矛盾。'}/>
          {coverage && <p>完成 {coverage.checked}/{coverage.total} 批{coverage.failed.length > 0 && `；未完成批次：${coverage.failed.map(batch => `${batch.batch}（${batch.sources.join('、')}：${batch.reason || '原因未记录'}）`).join('，')}`}</p>}
          {coverage?.historyTotal !== undefined && <p>检索范围内 {coverage.historyTotal} 个前文段，命中 {coverage.historyMatched} 段；只核对命中处及相邻上下文。</p>}
          {coverage?.reused > 0 && <p>本次复用 {coverage.reused} 个已完成批次。</p>}
          {coverage?.cacheErrors > 0 && <Alert type="warning" message="部分断点读取或保存失败，下次可能需要重新检查这些批次。"/>}
          {report.incomplete && coverage && <Button disabled={locked} onClick={guard(() => beginJob(model => engine.startConsistencyCheck(report.branch_id,
            {chapter: report.chapter, draftJobId: report.draft_job_id ? job.id : null, model}), !!report.draft_job_id))}>继续检查未完成批次</Button>}
          {repairs > 0 && <p>已按原文自动纠正 {repairs} 处模型标注，引用均已核对存在。</p>}
          {report.search_note && <Alert type="info" message={report.search_note}/>}
          {report.review_note && <Alert type="warning" message={report.review_note}/>}
          {report.explained?.length > 0 && <details><summary>复核后解释为合理变化的远距线索</summary>{report.explained.map(item => <div key={item.id}>
            <p>{item.reason}</p>
            <CheckCitation label="目标章引用" offset={item.target_offset} quote={item.target_quote} onOpen={guard(() => openCheckCitation(item, true))}/>
            <CheckCitation label={item.source_label} offset={item.evidence_offset} quote={item.evidence_quote} onOpen={guard(() => openCheckCitation(item, false))}/>
          </div>)}</details>}
          {report.transitions?.length > 0 && <details><summary>有交接依据的持有变化</summary><ul>{report.transitions.map((event, index) => <li key={index}>{event.item}：{event.quote}</li>)}</ul></details>}
          {report.findings.length > 0 && <details className="consistency-findings-details"><summary>查看检查条目（{report.findings.length} 条）</summary>{report.findings.map(item => <div className="consistency-finding" key={item.id}>
            <Space wrap><Tag color={item.certainty === 'conflict' ? 'orange' : 'default'}>{item.certainty === 'conflict' ? '疑似明确冲突' : '证据不足'}</Tag>
              <strong>{{location: '人物位置', custody: '物品持有', knowledge: '知情范围'}[item.category]}</strong><span>{item.reason}</span></Space>
            {item.distance_layer && <p>{item.distance_layer} · {{D0:'同段', D1:'同章跨段', D2:'相邻章', D3:'远距候选'}[item.distance_layer]} · {item.reviewed ? '模型已复核' : '规则初筛'}{item.evidence_span > 0 && ` · 当前引文相隔 ${item.evidence_span} 章`}</p>}
            {item.uncertainty_kind && <p className="check-finding-hint">{{
              review_uncertain: '复核后仍缺少充分证据',
              time_gap: '待核对：时间间隔',
              identity: '待核对：对象指代',
              evidence_distance: '远距线索尚待复核',
              retrieval_evidence: '待核对：找回或代取',
              proof_conditions: '待核对：时点与状态证明',
            }[item.uncertainty_kind]}</p>}
            <CheckCitation label="目标章引用" offset={item.target_offset} quote={item.target_quote} onOpen={guard(() => openCheckCitation(item, true))}/>
            <CheckCitation label={item.source_label} offset={item.evidence_offset} quote={item.evidence_quote} onOpen={guard(() => openCheckCitation(item, false))}/>
            <Space className="check-decisions">
              <Button type={checkDecisions[item.id] === 'confirmed' ? 'primary' : 'default'} aria-pressed={checkDecisions[item.id] === 'confirmed'} onClick={() => setCheckDecisions(d => ({...d, [item.id]: 'confirmed'}))}>确认问题</Button>
              <Button type={checkDecisions[item.id] === 'rejected' ? 'primary' : 'default'} aria-pressed={checkDecisions[item.id] === 'rejected'} onClick={() => setCheckDecisions(d => ({...d, [item.id]: 'rejected'}))}>驳回</Button>
            </Space>
          </div>)}</details>}
          <Space wrap><Button disabled={!checkFeedback} onClick={() => copyOutput(checkFeedback)}>复制确认的问题</Button>
            {revisionAvailable && <Button disabled={!checkFeedback} onClick={() => setRevisionFeedback(checkFeedback)}>带入草稿修订反馈</Button>}</Space>
          <p>已保存章节本版仅检查、复制反馈，不覆盖正文。确认／驳回选择仅在当前面板保留。</p>
        </section>}
        {revisionAvailable && <div className="draft-revision">
          <Input.TextArea aria-label="草稿修订反馈" placeholder="填写编辑反馈；仅修订此任务的未发布草稿，不覆盖已保存章节" showCount autoSize={{minRows: 2, maxRows: 4}} value={revisionFeedback} onChange={event => setRevisionFeedback(event.target.value)} disabled={submitting}/>
          <div className="draft-revision-actions">
            <span>草稿 IF 第 {job.draft_chapter} 章 · 未发布</span>
            <Button type="primary" loading={submitting} disabled={locked || !revisionMetadataReady || !revisionFeedback.trim()} onClick={guard(reviseDraft)}>按反馈修订</Button>
          </div>
          {!(job?.id && (job?.branch_id || job?.result?.branch_id)) && <span className="draft-revision-note">任务缺少来源或 IF 支线信息，无法修订。</span>}
        </div>}
      </section>}
      {(scanJobForBook || scanJobId || scanReport) && <section className={`job-panel scan-panel ${scanCollapsed ? 'collapsed' : ''}`} aria-label="原书矛盾初筛任务">
        <div className="job-row"><span role="status" className={`job-status ${scanJobForBook?.status || 'queued'}`}>{scanStatusLabel}{scanJobForBook?.stage ? ` · ${scanJobForBook.stage}` : ''}</span><Space size={6} wrap><span className="job-meta">{scanJobForBook?.total ? `${(!scanTerminal ? scanJobForBook.progress : scanDisplayDone) || 0}/${scanJobForBook.total} 段` : scanReportData?.interrupted ? `已抽取 ${scanDisplayDone}/${scanDisplayTotal} 段 · 待处理 ${scanReportData.pending_count || 0} 段` : scanReportData ? `${scanReportData.findings?.length ?? 0} 条候选` : '0 段'}</span>{!scanJobId && (scanCollapsed || !scanReportData) && scanRetryLabel && <Button loading={scanStarting} disabled={!visitorReady || submitting || scanStarting || scanClearing || atCapacity || scanBlockedByJob} onClick={guard(beginScanJob)}>{scanRetryLabel}</Button>}{scanJobId && <Button onClick={guard(async () => { await engine.cancelJob(scanJobId); setScanJob(j => ({...j, stage: '已请求取消'})); })}>取消初筛</Button>}{!scanJobId && !scanReport && <Button type="text" onClick={closeScanJob}>隐藏初筛</Button>}<Button type="text" size="small" aria-label={scanCollapsed ? '展开原书初筛' : '收起原书初筛'} aria-expanded={!scanCollapsed} onClick={() => setScanCollapsed(v => !v)}>{scanCollapsed ? '展开' : '收起'}</Button></Space></div>
        <Progress aria-label="原书初筛进度" percent={scanDisplayTotal ? Math.min(100, Math.round(100 * scanDisplayDone / scanDisplayTotal)) : 0} status={scanJobForBook?.status === 'error' ? 'exception' : scanReportData?.complete === true ? 'success' : (scanJobForBook?.status === 'done' || scanTerminal) ? 'exception' : 'active'} size="small" format={() => scanDisplayTotal ? `${scanDisplayDone}/${scanDisplayTotal}` : ''}/>
        {scanReport && <div className="scan-report" aria-label="原书矛盾初筛结果">
          <Alert type="info" showIcon message={scanReport.interrupted
            ? `${scanReport.checked_at || ''} · ${scanReport.model || ''} · 上次任务中断，尚未生成候选报告`
            : `${scanReport.checked_at || ''} · ${scanReport.model || ''} · 疑似明确冲突 ${scanReport.summary?.conflict ?? 0} 条，待核对 ${scanReport.summary?.uncertain ?? 0} 条，合理变化 ${scanReport.summary?.explained ?? 0} 条`}/>
          {scanReport.interrupted
            ? <p>已完成章节已保存；点击“继续原书初筛”只处理待处理和失败章节，不会重新抽取已成功章节。</p>
            : <p>{scanReport.coverage} {scanReport.note}</p>}
          {scanReport.review_note && <Alert type="warning" showIcon message={scanReport.review_note}/>}
          {(scanReport.failures?.length > 0 || scanReport.review_failures > 0 || scanReport.interrupted || scanReport.pending_count > 0) && <><Alert type="warning" showIcon message={scanReport.interrupted
            ? `上次初筛中断：已抽取 ${scanReport.total - (scanReport.pending_count || 0) - (scanReport.failures?.length || 0)}/${scanReport.total} 段，待处理 ${scanReport.pending_count || 0} 段，抽取失败 ${scanReport.failures?.length || 0} 段。`
            : `有 ${scanReport.failures?.length || 0} 段抽取失败${scanReport.review_failures ? `、${scanReport.review_failures} 个复核组失败` : ''}，初筛不完整。`}/><Button loading={scanStarting} disabled={!visitorReady || !!scanJobId || submitting || scanStarting || scanClearing || atCapacity || scanBlockedByJob} onClick={guard(beginScanJob)}>{scanRetryLabel || '继续原书初筛'}</Button></>}
          {scanTopItems.length > 0 && <div className="scan-item-summary"><span>候选物品</span>{scanTopItems.map(([name, count]) => <Tag key={name}>{name} · {count}</Tag>)}</div>}
          {!scanReport.interrupted && scanReport.findings?.length === 0 && <p>本次没有产生物品持有候选；这不代表全书没有矛盾。</p>}
          {scanReport.findings?.length > 0 && <div className="scan-filter-bar">
            <span role="status">人工已核对 {confirmedCount + rejectedCount}/{scanFindings.length}（确认 {confirmedCount} · 驳回 {rejectedCount}）</span>
            <Checkbox disabled={!marksReady} checked={unmarkedOnly} onChange={e => setUnmarkedOnly(e.target.checked)}>仅看未核对</Checkbox>
            <Button size="small" disabled={!confirmedCount} onClick={() => copyOutput(confirmedScanText(scanFindings, marks))}>复制已确认问题（全部）</Button>
            <Select size="small" aria-label="初筛候选分类" value={scanKind} onChange={setScanKind} style={{minWidth: 150}}
              options={SCAN_KIND_OPTIONS.filter(opt => opt.value === 'all' || (scanKindCounts[opt.value] || 0) > 0).map(opt => ({value: opt.value, label: `${opt.label}（${scanKindCounts[opt.value] || 0}）`}))}/>
            <Select size="small" aria-label="初筛候选排序" value={scanSort} onChange={setScanSort} style={{minWidth: 130}}
              options={[{value: 'priority', label: '可核对度优先'}, {value: 'chapter', label: '按章节顺序'}, {value: 'reason', label: '按原因分类'}]}/>
            <Checkbox checked={scanReviewedOnly} onChange={event => setScanReviewedOnly(event.target.checked)}>仅看已复核</Checkbox>
            <Checkbox checked={scanHideGeneric} onChange={event => setScanHideGeneric(event.target.checked)} title="保留疑似明确冲突">排除通用物品（保留冲突）</Checkbox>
            <span className="job-meta" role="status" aria-live="polite">匹配 {visibleScanFindings.length} / {scanReport.findings.length} 条</span>
          </div>}
          {scanReport.findings?.length > 0 && <details className="scan-findings-details"><summary>查看候选明细（显示前 {Math.min(scanShowCount, visibleScanFindings.length)} 条，匹配 {visibleScanFindings.length} / 共 {scanReport.findings.length} 条）</summary><div className="scan-finding-list">{visibleScanFindings.length === 0 && <p>当前筛选条件下没有候选。</p>}{visibleScanFindings.slice(0, scanShowCount).map(item => <div className="scan-finding" key={item.id}>
            <Space wrap><Tag color={item.certainty === 'conflict' ? 'orange' : 'default'}>{item.certainty === 'conflict' ? '疑似明确冲突' : '证据不足'}</Tag><strong>{item.target_label}</strong><span>{item.reason}</span></Space>
            <Space wrap size={4}>
              <strong>{item.item}</strong>
              <Button size="small" disabled={!marksReady} aria-pressed={marks[item.id] === 'confirmed'} type={marks[item.id] === 'confirmed' ? 'primary' : 'default'} onClick={guard(() => markFinding(item.id, 'confirmed'))}>确认问题</Button>
              <Button size="small" disabled={!marksReady} aria-pressed={marks[item.id] === 'rejected'} type={marks[item.id] === 'rejected' ? 'primary' : 'default'} onClick={guard(() => markFinding(item.id, 'rejected'))}>驳回</Button>
              <Button size="small" disabled={!marks[item.id]} onClick={guard(() => markFinding(item.id, null))}>清除标记</Button>
            </Space>
            {item.distance_layer && <p>{item.distance_layer} · {item.reviewed ? '模型已复核' : '规则初筛'}{item.evidence_span > 0 && ` · 相隔 ${item.evidence_span} 章/段`}</p>}
            <CheckCitation label="目标章引用" offset={item.target_offset} quote={item.target_quote} onOpen={guard(() => openOriginalCitation(item, true))}/>
            <CheckCitation label={item.source_label} offset={item.evidence_offset} quote={item.evidence_quote} onOpen={guard(() => openOriginalCitation(item, false))}/>
          </div>)}</div><Button size="small" disabled={scanShowCount >= visibleScanFindings.length} onClick={() => setScanShowCount(value => value + 40)}>{scanShowCount < visibleScanFindings.length ? `显示更多候选（剩余 ${visibleScanFindings.length - scanShowCount} 条）` : '已显示全部匹配候选'}</Button></details>}
          {scanReport.explained?.length > 0 && <details><summary>复核后解释为合理变化的线索（显示前 {Math.min(scanExplainedCount, scanReport.explained.length)} 条，共 {scanReport.explained.length} 条）</summary>{scanReport.explained.slice(0, scanExplainedCount).map(item => <div key={item.id}><p>{item.reason}</p><CheckCitation label="目标章引用" offset={item.target_offset} quote={item.target_quote} onOpen={guard(() => openOriginalCitation(item, true))}/><CheckCitation label={item.source_label} offset={item.evidence_offset} quote={item.evidence_quote} onOpen={guard(() => openOriginalCitation(item, false))}/></div>)}<Button size="small" disabled={scanExplainedCount >= scanReport.explained.length} onClick={() => setScanExplainedCount(value => value + 12)}>{scanExplainedCount < scanReport.explained.length ? `显示更多合理变化（剩余 ${scanReport.explained.length - scanExplainedCount} 条）` : '已显示全部合理变化'}</Button></details>}
          {!scanJobId && <Space wrap className="scan-actions"><Popconfirm title="清除当前模型的初筛记录？" description={`只删除当前模型配置下《${book?.title || ''}》的初筛报告与断点，不影响原文和支线；清除后可重新初筛。`} okText="清除记录" cancelText="取消" okButtonProps={{danger: true}} onConfirm={guard(clearScanRecord)}><Button danger type="text" size="small" loading={scanClearing} disabled={!!scanJobId || submitting || scanClearing || scanStarting}>清除本次初筛记录</Button></Popconfirm><Button size="small" onClick={() => { if (!scanReport) return; const now = new Date(); const pad = v => String(v).padStart(2, '0'); const stamp = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}-${pad(now.getHours())}${pad(now.getMinutes())}`; download(`original-scan-${scanReport.book_id || 'book'}-${stamp}.json`, new Blob([JSON.stringify(scanReport, null, 2)], {type: 'application/json'})); setNotice('已导出原书初筛结果 JSON；文件为明文，含原书逐字引文，请妥善保存，勿随意分享。'); }}>导出初筛结果</Button></Space>}
        </div>}
      </section>}
      </div>

      <main className="workspace"><aside className="toc-pane">{toc}</aside><section className={`reader-pane ${mobilePane !== 'reader' ? 'mobile-hidden' : ''}`} aria-label="正文阅读"><div className="reader-toolbar"><Tabs activeKey={readerMode} onChange={setReaderMode} items={[{key: 'original', label: '原作'}, {key: 'branch', label: 'IF 正文', disabled: !branch}]}/>{readerMode === 'original' && branch?.rejoin_chapter && number >= branch.rejoin_chapter && <Tag color="cyan">经《{branch.title}》接回的原作</Tag>}{readerMode === 'original' && <Space><Button aria-label="上一章" disabled={!chapter || number <= 1} onClick={guard(() => openChapter(number - 1))}>上一章</Button><Button aria-label="下一章" disabled={!chapter || number >= book?.chapter_count} onClick={guard(() => openChapter(number + 1))}>下一章</Button></Space>}</div><article className="prose-scroll" key={`${book?.id}-${readerMode}-${number}-${branch?.id}`}>
        {readerMode === 'original' ? chapter ? <><h1>{chapter.title}</h1><div className="prose">{chapterProse(chapter.text, chapter.title)}</div><Collapse className="details" items={[{key: 'memory', label: '累计记忆', children: <pre>{describe(chapter.memory) || '尚未理解本章'}</pre>}]}/></> : <div className="empty-text">{chapterError ? <Space direction="vertical" align="center"><span>章节加载失败：{chapterError}</span><Button onClick={() => guard(openChapter)(number)}>重试加载</Button></Space> : loading || book ? '加载章节…' : '导入 TXT / EPUB 或选择小说'}</div> : <><Collapse ghost destroyOnHidden activeKey={ifOpenKeys} onChange={keys => setIfOpenKeys(Array.isArray(keys) ? keys : [keys])} items={(branch?.chapters || []).map(c => ({key: String(c.number), label: <span id={`if-ch-${c.number}`}>{c.title}</span>, children: <div className="prose">{chapterProse(c.text, c.title)}</div>}))}/>{branch?.rejoin_chapter && <div className="rejoin-card" aria-label="接回原作"><h3>接回原作 · 第 {branch.rejoin_chapter} 章</h3><p>IF 第 {branch.chapters.length} 章之后，从原作第 {branch.rejoin_chapter} 章{branch.rejoin_title ? `「${branch.rejoin_title}」` : ''}继续阅读；{rejoinRange ? `原作第 ${rejoinRange} 章由本支线 IF 章节替代。` : 'IF 章节后直接接回原作，不替代中间原作章节。'}</p><Button type="primary" onClick={guard(() => { setReaderMode('original'); return openChapter(branch.rejoin_chapter, branch.book_id); })}>从原作第 {branch.rejoin_chapter} 章继续阅读</Button></div>}</>}
      </article>{readerMode === 'original' && <footer className="reader-actions"><Button disabled={!chapter || readLocked} onClick={guard(() => beginJob(model => engine.startRead(book.id, {through: number, model})))}>理解至本章</Button><Button disabled={!book || readLocked} onClick={guard(() => beginJob(model => engine.startRead(book.id, {through: book.chapter_count, model})))}>理解全书</Button><Button loading={scanStarting} disabled={!book || !visitorReady || !!scanJobId || submitting || scanStarting || scanClearing || atCapacity || scanBlockedByJob} title={scanComplete ? '当前模型的原书初筛已完成；可在初筛面板查看或清除记录后重新初筛。' : undefined} onClick={() => { if (scanComplete) { setScanCollapsed(false); setNotice('当前模型的原书初筛已完成；可在初筛面板查看结果，或清除记录后重新初筛。'); setTimeout(() => document.querySelector('.scan-panel')?.scrollIntoView({block: 'start'}), 0); return; } guard(beginScanJob)(); }}>原书矛盾初筛</Button><Button disabled={!chapter} onClick={forkHere}>从本章后分叉</Button></footer>}</section><aside className={`if-pane ${mobilePane !== 'if' ? 'mobile-hidden' : ''}`}>{ifPane}</aside></main>
      <Drawer title="章节" placement="left" width={300} open={tocOpen} onClose={() => setTocOpen(false)}>{toc}</Drawer>
      <Drawer rootClassName="check-citation-drawer" title={checkCitation?.title || '核对原文'} width="min(720px, 100vw)" open={!!checkCitation}
        onClose={() => setCheckCitation(null)} afterOpenChange={open => {
          if (open) {
            citationMark.current?.focus({preventScroll: true});
            citationMark.current?.scrollIntoView({block: 'center'});
          }
        }}>
        {checkCitation && <div className="prose">{checkCitation.text.slice(0, checkCitation.offset)}<mark className="check-citation-mark" ref={citationMark}
          tabIndex={-1}>{checkCitation.quote}</mark>{checkCitation.text.slice(checkCitation.offset + checkCitation.quote.length)}</div>}
      </Drawer>
      <Drawer title="模型输出" placement="right" width="min(980px, 94vw)" open={outputOpen} onClose={() => setOutputOpen(false)} extra={<Space size={8}><Checkbox checked={autoScroll} onChange={event => setAutoScroll(event.target.checked)}>自动滚动</Checkbox><Button disabled={!outputText} onClick={() => copyOutput(outputText)}>{copyState || '复制'}</Button></Space>}>
        <div className="job-output-bar"><span>{job?.stage || '模型输出'} · {outputText.length} 字{job?.reasoning_chars ? ` · 思考 ${job.reasoning_chars} 字` : ''}</span><span>{job?.model || ''}</span></div>
        <pre className="job-output job-output-full" ref={drawerOutputRef}>{outputText || '等待模型输出…'}</pre>
        {showDraft && <><div className="job-output-bar">最后完整草稿（未保存）</div><pre className="job-output job-output-full job-draft">{draftText}</pre></>}
      </Drawer>
      <Modal title="我的模型" open={settingsOpen} onCancel={closeSettings} onOk={saveSettings} confirmLoading={settingsSaving} okText="保存并测试" cancelText="取消" cancelButtonProps={{disabled: settingsSaving}} okButtonProps={{disabled: settingsSaving || settingsLoading}}>
        {settingsError && <Alert type="error" message={settingsError} showIcon/>}
        {settingsNotice && <Alert type="info" message={settingsNotice} showIcon/>}
        <Alert className="settings-hint" type="info" showIcon message="模型由你提供：多个配置及 API Key 以明文保存在本浏览器的 localStorage 中，切换配置不会覆盖其他 Key，也不会随小说数据导出。请勿在公用电脑保存；使用本地 llama 或转发器时请限制 CORS 来源并加访问鉴权。"/>
        <div className="model-profile-bar">
          <Select aria-label="选择已保存模型" placeholder="新建配置" value={profileStore.profiles.some(profile => profile.id === settingsProfileId) ? settingsProfileId : undefined} options={profileStore.profiles.map(profile => ({value: profile.id, label: profileOptionLabel(profile, profile.id === profileStore.active_id)}))} onChange={selectSettingsProfile} style={{flex: 1, minWidth: 260}} popupMatchSelectWidth={460}/>
          <Button size="small" disabled={settingsSaving} onClick={newSettingsProfile}>新建</Button>
          <Upload accept=".json,.txt,.key" showUploadList={false} disabled={settingsSaving} beforeUpload={selected => { void importSettingsProfiles(selected); return false; }}><Button size="small" disabled={settingsSaving}>导入 Key/配置</Button></Upload>
          <Popconfirm title="删除这个模型配置？" description="将删除该配置及其中保存的 API Key，无法恢复；若删除当前配置，会自动切换到其他配置。" okText="确认删除" cancelText="取消" okButtonProps={{danger: true}} disabled={settingsSaving || !profileStore.profiles.some(profile => profile.id === settingsProfileId) || profileStore.profiles.length <= 1} onConfirm={deleteSettingsProfile}><Button size="small" danger disabled={settingsSaving || !profileStore.profiles.some(profile => profile.id === settingsProfileId) || profileStore.profiles.length <= 1}>删除</Button></Popconfirm>
        </div>
        <Form form={settingsForm} layout="vertical" disabled={settingsLoading || settingsSaving} autoComplete="off" onValuesChange={changed => {
          setSettingsError(''); setSettingsNotice('');
          if (Object.hasOwn(changed, 'provider')) settingsForm.setFieldValue('api_key', '');
          if (changed.api_url) {
            const origin = apiOrigin(changed.api_url);
            if (origin !== settingsOriginRef.current) {
              if (settingsForm.getFieldValue('api_key')) {
                settingsForm.setFieldValue('api_key', '');
                setSettingsNotice('接口地址来源已更改，请重新填写该地址的 API Key。');
              }
              settingsOriginRef.current = origin;
            }
          }
          const preset = VISITOR_PROVIDERS[changed.provider];
          if (preset?.api_url) settingsForm.setFieldsValue({api_url: preset.api_url, model: preset.model});
        }}>
          <Form.Item label="配置名称" name="name" rules={[{required: true, whitespace: true, message: '填写配置名称'}]}><Input aria-label="配置名称" placeholder="例如 DeepSeek 官方 / OpenCode Go"/></Form.Item>
          <Form.Item label="接口类型" name="provider" rules={[{required: true}]}><Select aria-label="接口类型" options={Object.entries(VISITOR_PROVIDERS).map(([value, preset]) => ({value, label: preset.label}))}/></Form.Item>
          {settingsProvider === 'deepseek' && <Alert className="settings-hint" type="info" showIcon message="DeepSeek：模型 deepseek-flash / deepseek-v4-pro；使用你自己的 DeepSeek API Key。"/>
            || settingsProvider === 'llama' && <Alert className="settings-hint" type="warning" showIcon message="本地 llama.cpp 应只监听 127.0.0.1/localhost，并只允许当前工作台来源的 CORS；如开放无鉴权接口，同机其他页面也可能调用它。"/>
            || settingsProvider === 'siliconflow' && <Alert className="settings-hint" type="info" showIcon message="SiliconFlow：使用你自己的 SiliconFlow API Key，模型 ID 以 SiliconFlow 为准。"/>
            || <Alert className="settings-hint" type="info" showIcon message="自定义 OpenAI 兼容接口：需允许浏览器跨域访问；使用你自己的 Key。"/>}
          <Form.Item label="API URL（OpenAI 兼容基础地址）" name="api_url" rules={[{required: true, whitespace: true, message: '填写 API URL'}]}><Input aria-label="API URL" placeholder="https://api.deepseek.com"/></Form.Item>
          <Form.Item label="模型 ID" name="model" rules={[{required: true, whitespace: true, message: '填写模型 ID'}]}><AutoComplete aria-label="模型 ID" placeholder={settingsProvider === 'deepseek' ? 'deepseek-flash 或 deepseek-v4-pro' : '填写模型 ID'} options={(MODEL_SUGGESTIONS[settingsProvider] || []).map(value => ({value}))}/></Form.Item>
          <Form.Item label={settingsProvider === 'deepseek' ? '思考强度（映射到官方 none/low/high/max）' : '思考强度'} name="reasoning_effort" rules={[{required: true}]}><Select aria-label="思考强度" options={settingsProvider === 'deepseek' ? [{value: 'none', label: '关闭'}, {value: 'low', label: '低'}, {value: 'medium', label: '中（官方归为 high）'}, {value: 'high', label: '高（官方 max）'}] : [{value: 'none', label: '关闭'}, {value: 'low', label: '低 · 2048 tokens'}, {value: 'medium', label: '中 · 4096 tokens'}, {value: 'high', label: '高 · 8192 tokens'}]}/></Form.Item>
          <Form.Item label={`API 密钥（${settingsProvider === 'llama' ? '本地模型通常不需要' : hasStoredKey ? '已保存；仅同一 API 地址可留空沿用' : '未配置'}）`} name="api_key"><Input.Password aria-label="API 密钥" autoComplete="new-password" visibilityToggle={false} placeholder={settingsProvider === 'llama' ? '本地服务无鉴权时留空' : hasStoredKey ? '已保存 Key；仅同一 API 地址留空沿用' : '粘贴你自己的 API Key'}/></Form.Item>
          <Space wrap><Popconfirm title="清除这个配置的 API Key？" description="已保存的 Key 将从本机浏览器删除，无法恢复；需要时可重新填写。" okText="确认清除" cancelText="取消" okButtonProps={{danger: true}} disabled={settingsSaving || !hasStoredKey} onConfirm={clearVisitorKey}><Button danger type="text" size="small" disabled={settingsSaving || !hasStoredKey}>清除该配置 Key</Button></Popconfirm>{visitorChecking ? <Tag>检测中…</Tag> : visitorReady ? <Tag color="success">已连接</Tag> : null}</Space>
          {visitorError && <Alert className="settings-hint" type="warning" showIcon message={visitorError}/>}
        </Form>
      </Modal>
      <Modal title="重命名支线" open={renameOpen} onCancel={() => { if (!renameSaving) { setRenameOpen(false); setRenameError(''); } }} onOk={saveRename} confirmLoading={renameSaving} okText="保存" cancelText="取消" cancelButtonProps={{disabled: renameSaving}} okButtonProps={{disabled: renameSaving || branchBusy || !renameTitle.trim()}}>
        {renameError && <Alert type="error" message={renameError} showIcon/>}
        <Input aria-label="支线名称" value={renameTitle} onChange={event => { setRenameTitle(event.target.value); setRenameError(''); }} onPressEnter={saveRename}/>
      </Modal>
      <Modal title="导入 TXT / EPUB" open={importOpen} onCancel={() => !importing && setImportOpen(false)} onOk={importBook} confirmLoading={importing} okText="导入" cancelText="取消" cancelButtonProps={{disabled: importing}}>
        {bookImportError && <Alert type="error" message={bookImportError} showIcon/>}
        <Form layout="vertical"><Form.Item label="小说文件（最大 32 MiB）"><Upload accept=".txt,.epub" maxCount={1} beforeUpload={selected => { setFile(selected); setBookImportError(''); return false; }} onRemove={() => setFile(null)} fileList={file ? [{uid: 'selected', name: file.name, status: 'done'}] : []}><Button aria-label="选择小说文件" disabled={importing}>选择文件</Button></Upload></Form.Item><Form.Item label="书名（可选）"><Input aria-label="导入书名" value={importTitle} onChange={e => setImportTitle(e.target.value)}/></Form.Item></Form>
      </Modal>
      <Modal title="恢复备份（替换全部数据）" open={pendingImport !== null} onCancel={() => { if (!replacing && !exporting) { setPendingImport(null); setDataImportError(''); setBackupModalError(''); } }} onOk={replaceData} confirmLoading={replacing} okText="替换全部数据" cancelText="取消" okButtonProps={{danger: true, disabled: replacing || exporting || !pendingImport?.text || !pendingImport?.summary}} cancelButtonProps={{disabled: replacing || exporting}} maskClosable={!replacing && !exporting} closable={!replacing && !exporting}>
        {dataImportError && <Alert type="error" message={dataImportError} showIcon/>}
        {backupModalError && <Alert type="error" message={backupModalError} showIcon/>}
        {backupModalNotice && <Alert type="success" message={backupModalNotice} showIcon/>}
        {(revisionAvailable || (job?.draft && !job?.published) || (!job && !!engine.recoverJobId())) && <Alert type="warning" showIcon message="当前标签页还有未发布的完整草稿或任务恢复记录；恢复备份会永久丢弃该草稿及其恢复记录。请先复制草稿或取消恢复。"/>}
        {!!scanReport && <Alert type="warning" showIcon message="当前模型下还有原书初筛报告或断点；恢复备份会一并清除。可先在初筛面板点“导出初筛结果”保存。"/>}
        <Alert type="warning" showIcon message="恢复备份会删除当前浏览器中的全部小说、章节、支线和记忆，并用所选文件替换；此操作无法撤销。" description="导出文件是明文 JSON，包含整部原书全文与记忆，不包含 API Key。恢复前建议先导出当前备份。"/>
        {pendingImport?.summary && <div className="import-preview">
          <p>文件：{pendingImport.summary.filename}</p>
          <p>导出时间：{pendingImport.summary.exported_at || '未记录'}</p>
          <p>文件内容：{pendingImport.summary.books} 本书 / {pendingImport.summary.chapters} 个章节 / {pendingImport.summary.branches} 条支线 / {pendingImport.summary.branch_chapters} 章 IF 正文 / {pendingImport.summary.scan_records} 条初筛记录。</p>
          <p>当前库：{books.length} 本书{book ? `（当前《${book.title}》${book.chapter_count} 章）` : ''}。</p>
          <p>上次导出备份：{lastBackup ? lastBackup.replace('T', ' ').slice(0, 16) : '本浏览器未记录'}</p>
          {pendingImport.summary.warnings?.length > 0 && <p className="import-warning">校验提醒：{pendingImport.summary.warnings.join('；')}。请确认文件来源与内容是否完整。</p>}
        </div>}
        <Space wrap><Button onClick={guard(exportAll)} loading={exporting} disabled={replacing || exporting}>先导出当前备份</Button></Space>
      </Modal>
      <Modal title="关闭任务面板？" open={closeConfirmOpen} onCancel={() => setCloseConfirmOpen(false)} onOk={performCloseJob} okText="丢弃并关闭" cancelText="取消" okButtonProps={{danger: true}} cancelButtonProps={{disabled: false}}>
        <p>当前任务还有未发布的完整草稿。关闭会从本标签页的恢复记录中移除该草稿和检查结果，无法撤销。</p>
      </Modal>
      <Modal title="开始新任务？" open={pendingLaunch !== null} onCancel={() => setPendingLaunch(null)} onOk={guard(async () => { const pending = pendingLaunch; setPendingLaunch(null); if (pending?.launch) await runJob(pending.launch); })} okText="丢弃草稿并继续" cancelText="取消" okButtonProps={{danger: true}}>
        <p>当前面板还有未发布的完整草稿。开始新任务会替换任务面板，并清除该草稿的恢复记录，草稿内容不会保留。请先复制草稿或完成修订；确需继续再确认。</p>
      </Modal>
    </div>
  </ConfigProvider>;
}

createRoot(document.getElementById('root')).render(<App/>);
