import { getWbsLevel } from '../utils/dateUtils';
import { AmendmentBadge } from './TaskAmendments';
import { taskAmendment } from '../utils/taskAmendments';

export default function TaskTree({ tasks, selectedNodeKey, onSelect, onToggle, amendmentIndex, amendmentBatch, highlightAmended }) {
  function renderNode(node) {
    const level = node.wbsLevel || getWbsLevel(node.wbs);
    const hasChildren = node.children && node.children.length > 0;
    const expanded = node._expanded !== false;
    const isMs = node.isMilestone;
    const isHighRisk = node.risk === '高';
    const isSum = node.isSummary;
    const sel = node.nodeKey === selectedNodeKey ? ' selected' : '';
    const indent = Math.max(0, level - 1) * 14;

    return (
      <div key={node.nodeKey}>
        <div className={`tree-node level-${level}${isMs ? ' type-milestone' : ''}${isHighRisk ? ' risk-high' : ''}${isSum ? ' type-summary' : ''}${sel}${highlightAmended && taskAmendment(node, amendmentIndex) ? ' amendment-row' : ''}`}
          data-wbs={node.originalWbs || node.wbs}
          style={{ paddingLeft: indent }}
          onClick={(e) => {
            if (e.target.closest('[data-action="toggle"]')) { onToggle(node.nodeKey); }
            else { onSelect(node.nodeKey); }
          }}>
          <span className="toggle-icon" data-action="toggle">
            {hasChildren ? (expanded ? '▼' : '▶') : ' '}
          </span>
          <span className="col-wbs">{node.originalWbs || node.wbs}</span>
          <span className="col-name" title={node.name}>{node.name}</span>
          <AmendmentBadge task={node} index={amendmentIndex} batch={amendmentBatch} />
        </div>
      </div>
    );
  }

  return (
    <div className={`task-tree-panel${amendmentBatch ? ' has-amendments' : ''}`} id="taskTreePanel"
      onClick={(e) => { if (e.target === e.currentTarget) onSelect(null); }}>
      <div className="tree-header">
        <span className="col-wbs">WBS</span>
        <span className="col-name">任务名称</span>
      </div>
      <div id="taskTree">
        {tasks.map(renderNode)}
      </div>
    </div>
  );
}
