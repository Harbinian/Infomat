/** Read a local process-review export and original review catalog; write a new immutable JSON field catalog. No network or database writes. */
import {readFileSync, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {pathToFileURL} from 'node:url';
import {jsonFieldId} from './json-catalog.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const list = value => Array.isArray(value) ? value : [];
const text = value => typeof value === 'string' ? value : '';
const label = (value, fallback) => text(value).trim() ? value : fallback;
const sourceRole = {provides_value: '取值依赖声明', validation_basis: '核验参考，不能视为值复制', reference_only: '仅作参考'};

export function buildJsonCatalog(exported, processExportDigest, reviewCatalogDigest) {
  if (exported.format !== 'process-review-local-export-v1' || !Array.isArray(exported.materials)) throw new Error('Expected a process review export');
  const fields = [], tables = [], sources = [], references = {}, batches = [];
  for (const material of exported.materials) {
    if (hash(material.rawText) !== material.sha256) throw new Error('Original JSON bytes do not match material digest');
    const doc = JSON.parse(material.rawText.replace(/^\uFEFF/, ''));
    if (!['process-governance-v8', 'process-governance-v9'].includes(doc.schema_version)) throw new Error('Unsupported process source');
    const department = material.sourceDepartment || '提交部门待核对', processName = label(doc.process?.process_name, material.name || '未命名流程');
    const fileName = material.sourcePath.split(/[\\/]/).pop();
    const scope = material.sourcePath.includes('第19周') ? '第19周提交' : '已有材料';
    const suffix = `${scope} / ${fileName} / ${material.id.slice(-6)}`;
    const local = [], data = list(doc.data_objects), forms = list(doc.forms);
    sources.push({materialId: material.id, sha256: material.sha256, sourcePath: material.sourcePath,
      processName, sourceDepartment: department, processRef: doc.process?.process_ref, schemaVersion: doc.schema_version, status: material.status});
    const addTable = (owner, pointer, kind, index) => {
      const name = label(kind === 'data_field' ? owner?.data_name : owner?.form_name, kind === 'data_field' ? '未命名数据对象' : '未命名表单');
      const title = kind === 'data_field' ? '数据对象' : '表单';
      const id = 'json-table:' + hash(JSON.stringify([material.id, material.sha256, pointer])).slice(0, 28);
      const tableLabel = `${department} / ${processName} / ${title}${index + 1}：${name} / ${suffix}`;
      tables.push({id, materialId: material.id, sourcePointer: pointer, kind, name, tableLabel});
      return {id, tableLabel, name};
    };
    const addField = (raw, table, pointer, kind, location, extra) => {
      const name = label(kind === 'data_field' ? raw?.field_name : raw?.item_name, '未命名项（待核对）');
      const field = {id: jsonFieldId(material.id, material.sha256, pointer), system: '流程JSON', table: table.id,
        tableLabel: table.tableLabel, name, displayName: name, jsonKind: kind, department, processName,
        materialId: material.id, schemaVersion: doc.schema_version, sourceFile: material.sourcePath,
        sourceSha256: material.sha256, sourcePointer: pointer, sourceLocation: location, usageStatus: 'json_unconfirmed',
        labelStatus: 'json_declared_name', labelSource: '原始JSON声明，业务属性待核对',
        identity: false, computed: false, likelyGenerated: false, primaryKeyOrdinal: 0,
        evidence: [{caption: `${processName} / ${table.name} / ${name}`, context: material.sourcePath + ' #' + pointer}],
        rawDefinition: raw, ...extra, jsonRelations: []};
      fields.push(field); local.push(field); return field;
    };
    data.forEach((owner, oi) => {
      const table = addTable(owner, `/data_objects/${oi}`, 'data_field', oi);
      list(owner?.fields).forEach((raw, fi) => addField(raw, table, `/data_objects/${oi}/fields/${fi}`, 'data_field',
        `数据对象${oi + 1} · 字段${fi + 1}`, {dataRef: owner?.data_ref, fieldRef: raw?.field_ref, objectIndex: oi}));
    });
    forms.forEach((form, fi) => {
      const table = addTable(form, `/forms/${fi}`, 'form_item', fi);
      list(form?.areas).forEach((area, ai) => list(area?.items).forEach((raw, ii) => addField(raw, table,
        `/forms/${fi}/areas/${ai}/items/${ii}`, 'form_item', `${label(area?.area_title || area?.area_name, '区域' + (ai + 1))} · 表单项${ii + 1}`,
        {formRef: form?.form_ref, areaRef: area?.area_ref, itemRef: raw?.item_ref, dataRef: raw?.business_data_ref, fieldRef: raw?.data_field_ref,
          formDesignState: form?.form_design_state ?? null, formIndex: fi})));
    });
    const dataFields = local.filter(f => f.jsonKind === 'data_field');
    const resolve = (dataRef, fieldRef) => fieldRef ? dataFields.filter(f => (!dataRef || f.dataRef === dataRef) && f.fieldRef === fieldRef) : [];
    for (const field of local) {
      const raw = field.rawDefinition, owner = field.jsonKind === 'data_field' ? data[field.objectIndex] : forms[field.formIndex];
      if (field.jsonKind === 'form_item' && raw?.data_field_ref) {
        const targets = resolve(raw.business_data_ref, raw.data_field_ref), target = targets.length === 1 ? targets[0] : null;
        field.jsonRelations.push({kind: 'form_field_ref', title: '表单项引用数据字段',
          description: target ? `${target.processName} / ${target.name}` : '引用未唯一定位，保留原标识待核对',
          pointer: field.sourcePointer + '/data_field_ref', targetFieldId: target?.id,
          declaration: {business_data_ref: raw.business_data_ref, data_field_ref: raw.data_field_ref}});
        if (target) target.jsonRelations.push({kind: 'form_item_backref', title: '被表单项引用',
          description: `${owner?.form_name || '未命名表单'} / ${field.name}（由原JSON字段引用建立反向索引）`,
          pointer: field.sourcePointer + '/data_field_ref', targetFieldId: field.id});
      }
      list(raw?.source_links).forEach((source, si) => {
        const targets = resolve(source?.source_data_ref, source?.source_field_ref), target = targets.length === 1 ? targets[0] : null;
        field.jsonRelations.push({kind: 'source_link', title: sourceRole[source?.source_role] || '来源声明，实际关系待核对',
          description: [source?.source_system_name, source?.source_data_name, source?.source_data_ref].filter(Boolean).join(' / ') || '来源名称未声明',
          pointer: field.sourcePointer + '/source_links/' + si, targetFieldId: target?.id, declaration: source});
      });
      const links = list(owner?.behavior_links).map(link => ({...link, behaviorName: list(doc.behaviors).find(b => b?.behavior_ref === link?.behavior_ref)?.behavior_name}));
      field.behaviorLinks = links;
      field.objectSourceRelations = field.jsonKind === 'data_field' ? list(owner?.source_relations) : [];
      references[field.id] = [{id: 'JSON-' + field.id.slice(5), title: field.jsonKind === 'data_field' ? 'JSON数据字段的产生与使用' : 'JSON表单项的填写与引用',
        source: `${department} / ${processName} / ${tableName(field)} / ${field.name}`,
        evidence: material.sourcePath + ' #' + field.sourcePointer + '；按本文件快照定位，名称相同不合并。',
        pending: '核对实际业务属性、原始载体、产生动作、取值方式与时点、关联键和变更处理；JSON引用和核验依据不代表已发生复制、同步或写入。空白定义不按数据库全空字段排除。'}];
    }
  }
  for (const department of [...new Set(fields.map(f => f.department))].sort()) for (const kind of ['data_field', 'form_item']) {
    const fieldIds = fields.filter(f => f.department === department && f.jsonKind === kind).map(f => f.id);
    if (fieldIds.length) batches.push({id: 'json-' + hash(department + '/' + kind).slice(0, 16),
      name: '流程JSON · ' + department + ' · ' + (kind === 'data_field' ? '数据对象字段' : '表单项'), fieldIds});
  }
  return {format: 'review-json-fields-v1', reviewCatalogDigest, processExportDigest, sources, tables, fields, references, batches,
    summary: {materials: sources.length, dataObjects: tables.filter(t => t.kind === 'data_field').length,
      forms: tables.filter(t => t.kind === 'form_item').length, fields: fields.length,
      dataFields: fields.filter(f => f.jsonKind === 'data_field').length, formItems: fields.filter(f => f.jsonKind === 'form_item').length,
      selectableTables: new Set(fields.map(f => f.table)).size,
      formReferences: fields.flatMap(f => f.jsonRelations).filter(r => r.kind === 'form_field_ref').length,
      resolvedFormReferences: fields.flatMap(f => f.jsonRelations).filter(r => r.kind === 'form_field_ref' && r.targetFieldId).length}};
}
const tableName = field => field.jsonKind === 'data_field' ? '数据对象字段' : '表单项';

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [source, review, output] = process.argv.slice(2);
  if (!source || !review || !output) throw new Error('Usage: node build-json-catalog.mjs <process-export.json> <review-catalog.json> <new-output.json>');
  const bytes = readFileSync(source), catalog = buildJsonCatalog(JSON.parse(bytes.toString('utf8')), hash(bytes), hash(readFileSync(review)));
  writeFileSync(output, JSON.stringify(catalog, null, 2) + '\n', {flag: 'wx'});
  console.log(JSON.stringify(catalog.summary));
}
