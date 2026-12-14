import { useState, useEffect, useCallback, useMemo } from 'react';
import DashboardCards from './components/DashboardCards';
import WorkspaceTabs from './components/WorkspaceTabs';
import { boardViews, taskViews, deliveryViews, workspaceView } from './utils/workspaceRoutes';
import FilterBar from './components/FilterBar';
import PMODatePicker from './components/PMODatePicker';
import WBSQualityBanner from './components/WBSQualityBanner';
import TaskTree from './components/TaskTree';
import GanttChart from './components/GanttChart';
import TaskDetail from './components/TaskDetail';
import MilestoneList from './components/MilestoneList';
import DeliverableLedger from './components/DeliverableLedger';
import PhaseGateView from './components/PhaseGateView';
import ThisWeekDeliverables from './components/ThisWeekDeliverables';
import OverdueDeliverables from './components/OverdueDeliverables';
import PMOWeeklyView from './components/PMOWeeklyView';
import DeliverableDetail from './components/DeliverableDetail';
import TaskLedger from './components/TaskLedger';
import StandardGapOperationsView from './components/StandardGapOperationsView';
import WeeklyIssueLedger from './components/WeeklyIssueLedger';
import { AmendmentControls } from './components/TaskAmendments';
import { buildAmendmentIndex, filterAmendedTasks, loadTaskAmendments, taskAmendment } from './utils/taskAmendments';
import { buildTaskTree, applyFilters, normalizeTasks, analyzeTasks, computeProjectRange, formatDate, parseDate, visibleGanttRows } from './utils/dateUtils';
import { buildDeliverableIndex, deliverableStorageKey } from './utils/deliverableIndex.js';
import { buildPhaseGates } from './utils/phaseGateUtils.js';
import { isExecutionStandardGap, transitionDeliverableStatus } from './utils/deliverableWorkflow.js';
import { useDeliverableFsEvents } from './hooks/useDeliverableFs.js';
import './App.css';

const DEFAULT_FILTERS = { year: 'all', mainline: 'all', department: 'all', vendor: 'all', risk: 'all', type: 'all', milestone: 'all', search: '', wbsDepth: 'all', taskKind: 'all', standardGap: 'all' };
const EVIDENCE_STORAGE_KEY = 'pmo-deliverable-evidence-v1';
const EVIDENCE_DB_NAME = 'pmo-deliverable-evidence-db';
const EVIDENCE_STORE_NAME = 'evidenceFiles';

function loadStoredEvidence() {
  try {
    const raw = window.localStorage.getItem(EVIDENCE_STORAGE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function saveStoredEvidence(evidenceMap) {
  try {
    window.localStorage.setItem(EVIDENCE_STORAGE_KEY, JSON.stringify(evidenceMap));
  } catch {
    // Storage quota or browser privacy mode should not block the dashboard.
  }
}

const loadDeliverableFsApi = import.meta.env.DEV
  ? () => import('./utils/deliverableFsApi.js')
  : async () => {
    const error = new Error('dev-only deliverable fs api unavailable');
    error.code = 'HTTP_ERROR';
    error.status = 404;
    throw error;
  };

// 台账索引只在 dev / 容器（均跑 Vite dev server）下可用。
// 静态构建时退化为纯计划投影视图，受控行为空 —— 这是已知且可接受的降级。
async function loadDeliverableLedgerSafe() {
  try {
    const { getDeliverableLedger } = await loadDeliverableFsApi();
    return await getDeliverableLedger();
  } catch (error) {
    console.warn('交付物台账索引不可用，退化为纯计划投影视图：', error.message);
    return null;
  }
}

// 责任部门名册解析自《信息化项目部门主备对接人名单》，不可用时降级为空表
async function loadRosterSafe() {
  try {
    const { getDeliverableRoster } = await loadDeliverableFsApi();
    return await getDeliverableRoster();
  } catch (error) {
    console.warn('责任部门名册不可用：', error.message);
    return [];
  }
}

async function loadProjectGovernanceSnapshot() {
  try {
    const response = await fetch('project-governance-weekly-report.json', { cache: 'no-store' });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    return {
      status: 'ready',
      data: await response.json(),
      error: null,
    };
  } catch (error) {
    return {
      status: 'missing',
      data: null,
      error: error.message || '项目治理快照未生成',
    };
  }
}

function openEvidenceDatabase() {
  return new Promise((resolve, reject) => {
    if (!window.indexedDB) {
      reject(new Error('当前浏览器不支持本地文件存储'));
      return;
    }

    const request = window.indexedDB.open(EVIDENCE_DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains(EVIDENCE_STORE_NAME)) {
        db.createObjectStore(EVIDENCE_STORE_NAME, { keyPath: 'deliverableId' });
      }
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

async function storeEvidenceFile(deliverableId, file, evidence) {
  const db = await openEvidenceDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(EVIDENCE_STORE_NAME, 'readwrite');
    transaction.objectStore(EVIDENCE_STORE_NAME).put({ deliverableId, ...evidence, file });
    transaction.oncomplete = () => {
      db.close();
      resolve();
    };
    transaction.onerror = () => {
      db.close();
      reject(transaction.error);
    };
  });
}

async function readEvidenceFile(deliverableId) {
  const db = await openEvidenceDatabase();
  return new Promise((resolve, reject) => {
    const transaction = db.transaction(EVIDENCE_STORE_NAME, 'readonly');
    const request = transaction.objectStore(EVIDENCE_STORE_NAME).get(deliverableId);
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => {
      db.close();
      reject(request.error);
    };
    transaction.oncomplete = () => db.close();
    transaction.onerror = () => {
      db.close();
      reject(transaction.error);
    };
  });
}

export default function App() {
  const [rawTasks, setRawTasks] = useState([]);
  const [allTasks, setAllTasks] = useState([]);
  const [deliverableIndex, setDeliverableIndex] = useState(null);
  const [suggestedNextId, setSuggestedNextId] = useState('');
  const [roster, setRoster] = useState([]);
  const [planScopeNote, setPlanScopeNote] = useState('');
  const [actionBusy, setActionBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [page, setPage] = useState(() => workspaceView(window.location));
  const taskView = taskViews.find(item => item.key === page);
  const deliveryView = deliveryViews.find(item => item.key === page);
  const boardView = boardViews.find(item => item.key === page);
  const pageTitle = page === 'procedure' ? '流程地图驾驶舱 · 历史参考'
    : `PMO 项目看板 · ${(taskView || deliveryView || boardView).label}`;
  const [filters, setFilters] = useState(DEFAULT_FILTERS);
  const [view, setView] = useState('all');
  const [selectedNodeKey, setSelectedNodeKey] = useState(null);
  const [monthWidth, setMonthWidth] = useState(82);
  const [showMilestonePanel, setShowMilestonePanel] = useState(false);
  const [selectedDeliverable, setSelectedDeliverable] = useState(null);
  const [pmoDate, setPmoDate] = useState(new Date());
  const [projectStart, setProjectStart] = useState(null);
  const [expandedOverrides, setExpandedOverrides] = useState({});
  const [evidenceMap, setEvidenceMap] = useState(loadStoredEvidence);
  const [ledgerFilters, setLedgerFilters] = useState({});
  const [ledgerSort, setLedgerSort] = useState({ key: 'plannedFinish', direction: 'asc' });
  const [standardBucket, setStandardBucket] = useState('all');
  const [localTransitions, setLocalTransitions] = useState({});
  const [projectGovernance, setProjectGovernance] = useState({ status: 'loading', data: null, error: null });
  const [amendmentState, setAmendmentState] = useState({ status: 'loading', data: null });
  const [amendmentBatchId, setAmendmentBatchId] = useState(null);
  const [onlyAmended, setOnlyAmended] = useState(false);
  const [highlightAmended, setHighlightAmended] = useState(true);

  const loadProjectData = useCallback(async ({ showLoading = false } = {}) => {
    if (showLoading) setLoading(true);
    try {
      const [response, projectGovernanceSnapshot, ledgerPayload, rosterRows, amendmentPayload, manifest] = await Promise.all([
        fetch('tasks.json', { cache: 'no-store' }),
        loadProjectGovernanceSnapshot(),
        loadDeliverableLedgerSafe(),
        loadRosterSafe(),
        loadTaskAmendments(),
        fetch('pmo-source-manifest.json', { cache: 'no-store' })
          .then(result => result.ok ? result.json() : null)
          .catch(() => null),
      ]);
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const data = await response.json();
      setProjectGovernance(projectGovernanceSnapshot);
      setRawTasks(data);
      setPlanScopeNote(manifest?.planScopeNote || '');
      setAmendmentState(amendmentPayload);
      const normalized = normalizeTasks(data);
      computeProjectRange(normalized);
      analyzeTasks(data);
      setAllTasks(normalized);
      setDeliverableIndex(buildDeliverableIndex({
        tasks: normalized,
        controlled: ledgerPayload?.controlled || [],
        scanErrors: ledgerPayload?.errors || [],
        detectedAt: new Date().toISOString(),
      }));
      setSuggestedNextId(ledgerPayload?.suggestedNextId || '');
      setRoster(rosterRows || []);
      const starts = normalized.map(t => parseDate(t.start)).filter(Boolean);
      if (starts.length) {
        setProjectStart(new Date(Math.min(...starts.map(d => d.getTime()))));
      }
      setError(null);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const onHashChange = () => {
      setPage(workspaceView(window.location));
      setSelectedNodeKey(null);
      setSelectedDeliverable(null);
      setShowMilestonePanel(false);
    };
    window.addEventListener('hashchange', onHashChange);
    return () => window.removeEventListener('hashchange', onHashChange);
  }, []);

  useEffect(() => {
    document.title = pageTitle;
  }, [pageTitle]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      loadProjectData({ showLoading: false });
    }, 0);
    return () => window.clearTimeout(timer);
  }, [loadProjectData]);

  useDeliverableFsEvents(() => {
    loadProjectData({ showLoading: false });
  });

  const deliverablesWithEvidence = useMemo(() => (deliverableIndex?.allRows || []).map(deliverable => {
    const key = deliverableStorageKey(deliverable);
    const evidence = evidenceMap[key];
    const transition = localTransitions[key];
    const merged = transition ? { ...deliverable, ...transition } : deliverable;
    if (!evidence) return merged;
    return {
      ...merged,
      evidence,
      deliverableStatus: merged.deliverableStatus === '未提交' ? '已提交' : merged.deliverableStatus,
      _actualSubmitDate: merged._actualSubmitDate || evidence.uploadedAt.slice(0, 10),
      notes: merged.notes || `已本地登记凭证：${evidence.fileName}`,
    };
  }), [deliverableIndex, evidenceMap, localTransitions]);

  // 交付物台账主表只承载受控行；计划投影行走候选池子页签。
  const controlledDeliverables = useMemo(
    () => deliverablesWithEvidence.filter(row => row.recordKind === 'controlled'),
    [deliverablesWithEvidence],
  );

  const treeData = useMemo(() => {
    const built = buildTaskTree(allTasks);
    Object.entries(expandedOverrides).forEach(([nodeKey, expanded]) => {
      if (built.map[nodeKey]) built.map[nodeKey]._expanded = expanded;
    });
    return built;
  }, [allTasks, expandedOverrides]);
  const phaseGates = useMemo(() => buildPhaseGates(deliverablesWithEvidence, pmoDate), [deliverablesWithEvidence, pmoDate]);

  const selectedDisplayDeliverable = useMemo(() => {
    const key = deliverableStorageKey(selectedDeliverable);
    if (!key) return null;
    return deliverablesWithEvidence.find(item => deliverableStorageKey(item) === key) || selectedDeliverable;
  }, [deliverablesWithEvidence, selectedDeliverable]);

  const amendmentBatches = amendmentState.data?.batches || [];
  const activeAmendmentBatch = amendmentBatches.find(batch => batch.id === amendmentBatchId) || amendmentBatches[0] || null;
  const amendmentIndex = useMemo(() => buildAmendmentIndex(allTasks, activeAmendmentBatch), [allTasks, activeAmendmentBatch]);
  const amendmentFilterActive = onlyAmended && amendmentState.status === 'ready' && !amendmentIndex.issues.length && Boolean(activeAmendmentBatch);
  const matchingTasks = useMemo(() => {
    const result = applyFilters(allTasks, filters, view);
    return filters.standardGap === 'yes' ? result.filter(isExecutionStandardGap) : result;
  }, [allTasks, filters, view]);

  // The ledger counts matches. Only the paired tree and timeline add context.
  const filteredTasks = useMemo(() => amendmentFilterActive
    ? filterAmendedTasks(matchingTasks, amendmentIndex)
    : matchingTasks, [matchingTasks, amendmentFilterActive, amendmentIndex]);

  const displayTasks = useMemo(
    () => visibleGanttRows(filteredTasks, treeData.roots),
    [filteredTasks, treeData]
  );

  const tasksWithDeliverableInfo = useMemo(() => {
    const byTaskId = {};
    const byNodeKey = {};
    deliverablesWithEvidence.forEach(deliverable => {
      if (deliverable.taskId != null) byTaskId[deliverable.taskId] = deliverable;
      if (deliverable.nodeKey) byNodeKey[deliverable.nodeKey] = deliverable;
    });
    return allTasks.map(task => {
      const deliverable = byTaskId[task.originalId] || byTaskId[task.id] || byNodeKey[task.nodeKey];
      if (!deliverable) return task;
      return {
        ...task,
        _deliverableId: deliverable.deliverableId,
        _deliverableName: deliverable.deliverableName,
        _deliverableType: deliverable.deliverableType,
        _deliverableLevel: deliverable.deliverableLevel,
        _deliverableStatus: deliverable.deliverableStatus,
        _isPhaseGate: deliverable.isPhaseGate,
      };
    });
  }, [allTasks, deliverablesWithEvidence]);

  const handleFilterChange = useCallback((newFilters) => { setFilters(newFilters); }, []);
  const handlePageChange = useCallback((nextPage) => {
    setSelectedNodeKey(null);
    setSelectedDeliverable(null);
    setShowMilestonePanel(false);
    if (nextPage === 'standard-governance') setStandardBucket('all');
    if (nextPage !== 'phasegates') setLedgerFilters(prev => {
      if (!prev.gateStatus) return prev;
      const next = { ...prev };
      delete next.gateStatus;
      return next;
    });
    window.location.hash = nextPage === 'procedure' ? '#/procedure-dashboard' : `#/${nextPage}`;
  }, []);

  const handleViewChange = useCallback((newView) => {
    if (newView === 'toggleMilestonePanel') { setShowMilestonePanel(prev => !prev); return; }
    setView(newView);
    if (['2026', '2027', '2028'].includes(newView)) { setFilters(prev => ({ ...prev, year: newView })); }
    else { setFilters(prev => ({ ...prev, year: 'all' })); }
  }, []);

  const handleSelect = useCallback((nodeKey) => { setSelectedNodeKey(nodeKey); setSelectedDeliverable(null); }, []);
  const handleToggle = useCallback((nodeKey) => {
    const node = treeData.map[nodeKey];
    if (!node) return;
    const nextExpanded = !(node._expanded !== false);
    setExpandedOverrides(prev => ({ ...prev, [nodeKey]: nextExpanded }));
  }, [treeData]);

  const handleZoom = useCallback((w) => { setMonthWidth(Math.max(24, Math.min(280, w))); }, []);

  const selectedTask = useMemo(() => {
    if (!selectedNodeKey) return null;
    return tasksWithDeliverableInfo.find(t => t.nodeKey === selectedNodeKey) || treeData.map[selectedNodeKey] || null;
  }, [selectedNodeKey, treeData, tasksWithDeliverableInfo]);

  const handleSelectDeliverable = useCallback((deliverable) => { setSelectedDeliverable(deliverable); }, []);
  const handleUploadDeliverable = useCallback(async (deliverable, file) => {
    if (!deliverable || !file) return;
    try {
      const { uploadDeliverableEvidence } = await loadDeliverableFsApi();
      await uploadDeliverableEvidence(deliverable.deliverableId, file, { deliverable });
      setEvidenceMap(prev => {
        if (!prev[deliverable.deliverableId]) return prev;
        const next = { ...prev };
        delete next[deliverable.deliverableId];
        saveStoredEvidence(next);
        return next;
      });
      await loadProjectData({ showLoading: false });
      return;
    } catch (error) {
      if (!['HTTP_ERROR', 'NOT_FOUND'].includes(error.code) && error.status !== 404) {
        window.alert(error.message || '上传凭证失败');
        return;
      }
    }

    const evidence = {
      fileName: file.name,
      fileSize: file.size,
      fileType: file.type || 'unknown',
      uploadedAt: new Date().toISOString(),
      source: '浏览器本地存储',
    };

    try {
      await storeEvidenceFile(deliverable.deliverableId, file, evidence);
    } catch (error) {
      evidence.source = '浏览器本地登记';
      evidence.storageNote = error.message || '文件本体未写入本地存储';
    }

    setEvidenceMap(prev => {
      const next = {
        ...prev,
        [deliverable.deliverableId]: evidence,
      };
      saveStoredEvidence(next);
      return next;
    });
  }, [loadProjectData]);

  const handleDownloadDeliverable = useCallback(async (deliverable) => {
    if (!deliverable?.deliverableId) return;
    try {
      const { getDeliverableRaw } = await loadDeliverableFsApi();
      const raw = await getDeliverableRaw(deliverable.deliverableId);
      const blob = new Blob([raw], { type: 'text/markdown;charset=utf-8' });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = deliverable.canonicalFileName || `${deliverable.deliverableId}-${deliverable.deliverableName || '正本'}.md`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => window.URL.revokeObjectURL(url), 0);
      return;
    } catch {
      // Dev plugin unavailable: fall back to old browser-local evidence storage.
    }

    try {
      const record = await readEvidenceFile(deliverable.deliverableId);
      if (!record?.file) {
        window.alert('当前只有凭证登记信息，未找到可下载的本地文件。');
        return;
      }
      const url = window.URL.createObjectURL(record.file);
      const link = document.createElement('a');
      link.href = url;
      link.download = record.fileName || deliverable.evidence?.fileName || `${deliverable.deliverableId}-evidence`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.setTimeout(() => window.URL.revokeObjectURL(url), 0);
    } catch {
      window.alert('读取本地凭证失败，请重新上传后再试。');
    }
  }, []);

  const handleDashboardCardNavigate = useCallback((target) => {
    if (!target) return;
    if (target.page === 'gantt') {
      handlePageChange('gantt');
      if (target.view) {
        handleViewChange(target.view);
      } else {
        handleViewChange('all');
      }
      setFilters(prev => {
        const taskFilters = target.taskFilters || {};
        const next = { ...prev, ...taskFilters, year: 'all' };
        if (taskFilters.taskKind == null) next.taskKind = 'all';
        if (taskFilters.milestone == null) next.milestone = 'all';
        if (taskFilters.risk == null) next.risk = 'all';
        return next;
      });
      return;
    }
    if (target.page === 'pmo') {
      handlePageChange(target.pmoView || 'pmo');
      if (target.ledgerFilters) setLedgerFilters(target.ledgerFilters);
      if (target.gateStatus) setLedgerFilters(prev => ({ ...prev, gateStatus: target.gateStatus }));
      if (target.taskFilters) {
        setView('all');
        setFilters({ ...DEFAULT_FILTERS, ...target.taskFilters });
      }
      if (target.standardBucket) setStandardBucket(target.standardBucket);
    }
  }, [handlePageChange, handleViewChange]);

  const handleLedgerFilterChange = useCallback((next) => {
    setLedgerFilters(next);
  }, []);

  const handleLedgerSortChange = useCallback((next) => {
    setLedgerSort(next);
  }, []);

  /** 把一条计划投影行提升为受控交付物：分配编号并创建正本骨架。 */
  const handlePromoteProjection = useCallback(async (projection, overrides = {}) => {
    if (!projection?.candidateName) return;
    try {
      const { createDeliverable } = await loadDeliverableFsApi();
      await createDeliverable({
        deliverableId: overrides.deliverableId || undefined,
        title: overrides.title || projection.candidateName,
        deliverableType: projection.deliverableType,
        deliverableLevel: projection.deliverableLevel,
        department: overrides.department || projection.department,
        plannedFinish: overrides.plannedFinish || projection.plannedFinish,
        taskId: projection.taskId,
        normalizedWbs: projection.normalizedWbs,
        ownerNote: `由计划候选池提升（task ${projection.taskId} / WBS ${projection.normalizedWbs}）`,
      });
      await loadProjectData({ showLoading: false });
    } catch (error) {
      window.alert(error.message || '提升为受控交付物失败');
    }
  }, [loadProjectData]);

  /** 行动项事件：发布 / 接收 / 提交结果 / 关闭 / 重新开启 / 期限调整。 */
  const handleDeliverableAction = useCallback(async (payload) => {
    const id = selectedDeliverable?.deliverableId;
    if (!id || !payload?.action) return;
    setActionBusy(true);
    try {
      const api = await loadDeliverableFsApi();
      const command = { ...payload, at: new Date().toISOString() };
      const options = { ["if" + "Match"]: selectedDeliverable.canonicalMtime };
      switch (payload.action) {
        case 'publish': await api.publishDeliverable(id, command, options); break;
        case 'acknowledge': await api.acknowledgeDeliverable(id, command, options); break;
        case 'submitResult': await api.submitDeliverableResult(id, command, options); break;
        case 'close': await api.closeDeliverableAction(id, command, options); break;
        case 'reopen': await api.reopenDeliverableAction(id, command, options); break;
        case 'changeDueDate': await api.changeDeliverableDueDate(id, command, options); break;
        default: throw new Error(`未知行动项动作: ${payload.action}`);
      }
      await loadProjectData({ showLoading: false });
    } catch (error) {
      window.alert(error.message || '行动项操作失败');
    } finally {
      setActionBusy(false);
    }
  }, [selectedDeliverable, loadProjectData]);

  const handleArchivePublishText = useCallback(async (text) => {
    try {
      const { archivePublishText } = await loadDeliverableFsApi();
      await archivePublishText(text);
    } catch {
      // 归档失败不影响剪贴板复制
    }
  }, []);

  const handleDeliverableTransition = useCallback((deliverable, command) => {
    if (!deliverable?.deliverableId || !command?.action) return;
    loadDeliverableFsApi()
      .then(({ transitionDeliverable }) => transitionDeliverable(deliverable.deliverableId, command, { ["if" + "Match"]: deliverable.canonicalMtime }))
      .then(() => loadProjectData({ showLoading: false }))
      .catch(error => {
        if (!['HTTP_ERROR', 'NOT_FOUND'].includes(error.code) && error.status !== 404) {
          window.alert(error.message || '状态变更失败');
          return;
        }
        try {
          const next = transitionDeliverableStatus(deliverable, command);
          setLocalTransitions(prev => ({ ...prev, [deliverable.deliverableId]: next }));
        } catch (fallbackError) {
          window.alert(fallbackError.message || '状态变更失败');
        }
      });
  }, [loadProjectData]);

  const handleOpenStandardTask = useCallback((task) => {
    setView('all');
    setFilters({
      ...DEFAULT_FILTERS,
      standardGap: 'yes',
      search: task?.wbs || task?.name || '',
    });
    handlePageChange('tasks');
  }, [handlePageChange]);

  const subtitle = useMemo(() => {
    if (!allTasks.length) return '';
    const realTasks = allTasks.filter(t => !t.notes || !t.notes.includes('[自动生成的虚拟父节点]'));
    const starts = realTasks.map(t => parseDate(t.start)).filter(Boolean);
    const ends = realTasks.map(t => parseDate(t.finish)).filter(Boolean);
    if (!starts.length) return '';
    const ds = new Date(Math.min(...starts.map(d => d.getTime())));
    const de = new Date(Math.max(...ends.map(d => d.getTime())));
    return `${formatDate(ds)} - ${formatDate(de)} ｜ 交付物 ${deliverablesWithEvidence.length} 项`;
  }, [allTasks, deliverablesWithEvidence]);

  useEffect(() => {
    const onKey = (e) => {
      if (e.key === 'Escape') {
        setSelectedNodeKey(null);
        setSelectedDeliverable(null);
      }
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  if (page !== 'procedure' && loading) return <div className="loading ui-empty" role="status">数据加载中</div>;
  if (page !== 'procedure' && error) return <div className="loading ui-error" role="alert">数据加载失败：{error}</div>;

  const amendmentControls = <AmendmentControls status={amendmentState.status} batches={amendmentBatches}
    batch={activeAmendmentBatch} index={amendmentIndex} onlyAmended={amendmentFilterActive}
    highlight={highlightAmended} onBatchChange={setAmendmentBatchId}
    onOnlyChange={setOnlyAmended} onHighlightChange={setHighlightAmended} />;

  const renderPMOContent = () => {
    switch (page) {
      case 'weekly-issues':
        return <WeeklyIssueLedger tasks={allTasks} deliverables={deliverablesWithEvidence} phaseGates={phaseGates} pmoDate={pmoDate} roster={roster} />;
      case 'deliverables':
        return <DeliverableLedger
          deliverables={controlledDeliverables}
          projections={deliverableIndex?.projections || []}
          health={deliverableIndex?.health}
          suggestedNextId={suggestedNextId}
          filters={ledgerFilters}
          sort={ledgerSort}
          onFilterChange={handleLedgerFilterChange}
          onSortChange={handleLedgerSortChange}
          onSelectDeliverable={handleSelectDeliverable}
          onUploadDeliverable={handleUploadDeliverable}
          onDownloadDeliverable={handleDownloadDeliverable}
          onPromoteProjection={handlePromoteProjection}
        />;
      case 'phasegates':
        return <PhaseGateView phaseGates={phaseGates} gateStatusFilter={ledgerFilters.gateStatus} />;
      case 'standard-governance':
        return <StandardGapOperationsView tasks={allTasks} bucket={standardBucket} onOpenTask={handleOpenStandardTask} />;
      case 'thisweek':
        return <ThisWeekDeliverables deliverables={deliverablesWithEvidence} pmoDate={pmoDate} onSelectDeliverable={handleSelectDeliverable} />;
      case 'overdue':
        return <OverdueDeliverables deliverables={deliverablesWithEvidence} pmoDate={pmoDate} onSelectDeliverable={handleSelectDeliverable} />;
      default:
        return <PMOWeeklyView deliverables={deliverablesWithEvidence} phaseGates={phaseGates} tasks={allTasks} pmoDate={pmoDate} projectGovernance={projectGovernance} onSelectDeliverable={handleSelectDeliverable} />;
    }
  };

  const headerSubtitle = page === 'procedure' ? '' : subtitle;

  return (
    <>
      <div className="header">
        <div className="header-top">
          <div>
            <h1>{pageTitle}</h1>
            {headerSubtitle && <div className="subtitle">{headerSubtitle}</div>}
            {page !== 'procedure' && planScopeNote && <div className="subtitle">{planScopeNote}</div>}
          </div>
          <nav className="page-tabs" aria-label="主导航">
            <button type="button" aria-pressed={Boolean(taskView)} className={taskView ? 'active' : ''}
              onClick={() => handlePageChange(taskView?.key || 'gantt')}>任务工作区</button>
            <button type="button" aria-pressed={Boolean(boardView || deliveryView)} className={boardView || deliveryView ? 'active' : ''}
              onClick={() => handlePageChange('pmo')}>PMO 项目看板</button>
            <button type="button" popoverTarget="pmo-reference" className={page === 'procedure' ? 'active' : ''}>更多</button>
          </nav>
          <div id="pmo-reference" popover="auto" className="ui-panel">
            <h2>历史参考与演练</h2>
            <div className="ui-toolbar">
              <button type="button" className="ui-button" popoverTarget="pmo-reference" popoverTargetAction="hide"
                onClick={() => handlePageChange('procedure')}>流程地图（历史参考）</button>
              {import.meta.env.DEV && <a className="ui-button" href="/project-rewards/">里程碑考核（演练）</a>}
            </div>
          </div>
        </div>
      </div>

      {taskView ? (
        <>
          <WorkspaceTabs label="任务工作区" items={taskViews} selected={page} onSelect={handlePageChange}>
            <button className="ui-button" type="button" onClick={() => {
              setFilters(DEFAULT_FILTERS);
              setView('all');
              setOnlyAmended(false);
            }}>重置筛选</button>
          </WorkspaceTabs>
          <FilterBar tasks={allTasks} filters={filters} view={view}
            onFilterChange={handleFilterChange} onViewChange={handleViewChange} />
          {amendmentControls}

          {page === 'tasks' ? (
            <TaskLedger tasks={filteredTasks} filters={filters}
              amendmentIndex={amendmentIndex} amendmentBatch={activeAmendmentBatch}
              highlightAmended={highlightAmended} onSelectTask={handleSelect} />
          ) : <div className="main-container">
            <TaskTree tasks={displayTasks}
              amendmentIndex={amendmentIndex} amendmentBatch={activeAmendmentBatch} highlightAmended={highlightAmended}
              selectedNodeKey={selectedNodeKey} onSelect={handleSelect} onToggle={handleToggle} />

            <GanttChart tasks={displayTasks}
              monthWidth={monthWidth} selectedNodeKey={selectedNodeKey}
              amendmentIndex={amendmentIndex} amendmentBatch={activeAmendmentBatch} highlightAmended={highlightAmended}
              onSelect={handleSelect} onZoomChange={handleZoom} />
          </div>}

          <MilestoneList tasks={filteredTasks} show={showMilestonePanel}
            onClose={() => setShowMilestonePanel(false)} />

        </>
      ) : page === 'procedure' ? (
        <div className="procedure-page">
          <iframe className="procedure-dashboard-frame" src="/procedure-management/dashboard.html" title="流程地图驾驶舱" />
        </div>
      ) : (
        <div className="pmo-page">
          <WBSQualityBanner rawTasks={rawTasks} />
          <DashboardCards tasks={allTasks} deliverables={deliverablesWithEvidence} phaseGates={phaseGates} pmoDate={pmoDate} onCardClick={handleDashboardCardNavigate} />
          <PMODatePicker pmoDate={pmoDate} onDateChange={setPmoDate} projectStart={projectStart} />
          <WorkspaceTabs label="项目看板" items={boardViews} selected={deliveryView ? 'deliverables' : page}
            onSelect={handlePageChange} />
          {deliveryView && <WorkspaceTabs label="交付跟踪" items={deliveryViews} selected={page}
            onSelect={handlePageChange}>
            <span className="delivery-scope">{page === 'deliverables'
              ? '受控交付物与计划候选分列。'
              : '含各等级的受控交付物和计划候选，按观察日期筛选。'}</span>
          </WorkspaceTabs>}
          {renderPMOContent()}
          {selectedDisplayDeliverable && (
            <DeliverableDetail
              deliverable={selectedDisplayDeliverable}
              phaseGates={phaseGates}
              roster={roster}
              actionBusy={actionBusy}
              onClose={() => setSelectedDeliverable(null)}
              onTransition={handleDeliverableTransition}
              onDownloadDeliverable={handleDownloadDeliverable}
              onActionEvent={handleDeliverableAction}
              onArchiveText={handleArchivePublishText}
            />
          )}
        </div>
      )}
      {selectedTask && taskView && <TaskDetail
        task={selectedTask} amendment={taskAmendment(selectedTask, amendmentIndex)} amendmentBatch={activeAmendmentBatch}
        onClose={() => setSelectedNodeKey(null)} />}
    </>
  );
}
