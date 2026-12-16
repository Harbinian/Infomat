// Shared by the portal and the offline workspace inspection. No environment or file reads here.
import { isIP, isIPv4 } from 'node:net';

const text = (value) => typeof value === 'string' && value.trim().length > 0;
const fields = ['name', 'label', 'description', 'category', 'icon', 'color', 'pageMarker'];
const allowed = new Set([...fields, 'id', 'port', 'path', 'access', 'host', 'tags', 'note']);
const validPort = (value) => Number.isInteger(value) && value > 0 && value <= 65535;

function canonicalPath(path) {
  if (!text(path) || !/^\/(?!\/)/.test(path) || /[\\\x00-\x20?#]/.test(path)) return false;
  return !path.split('/').some((part) => /^\.{1,2}$/.test(part.replace(/%2e/gi, '.')));
}

export function validateCatalog(items) {
  if (!Array.isArray(items) || !items.length) throw new Error('Invalid portal catalog');
  const ids = new Set();
  const routes = new Set();
  for (const [index, item] of items.entries()) {
    const fail = (field) => {
      throw new Error('Invalid portal catalog #' + (index + 1) + ' (' + field + ')');
    };
    if (!item || typeof item !== 'object' || Object.keys(item).some((key) => !allowed.has(key)))
      fail('fields');
    if (!text(item.id) || !/^[a-z][a-z0-9-]+$/.test(item.id) || ids.has(item.id)) fail('id');
    if (!validPort(item.port)) fail('port');
    if (!canonicalPath(item.path)) fail('path');
    if (
      !['host', 'loopback', 'fixed', 'portal'].includes(item.access) ||
      (item.access === 'portal' && item.path !== '/reference-data/') ||
      (item.access === 'fixed' ? !isIPv4(item.host) : 'host' in item)
    )
      fail('access');
    if (
      fields.some((key) => !text(item[key])) ||
      !/^[a-z][a-z0-9-]*$/.test(item.color) ||
      ('note' in item && !text(item.note)) ||
      !Array.isArray(item.tags) ||
      !item.tags.every(text)
    )
      fail('display');
    // Embedded pages follow the current portal origin even when the listen port is overridden.
    const origin = item.access === 'portal' ? 'portal' : (item.host ?? item.access) + ':' + item.port;
    const route = origin + new URL(item.path, 'http://portal.local').pathname;
    if (routes.has(route)) fail('duplicate route');
    routes.add(route);
    ids.add(item.id);
  }
  return items;
}

function host(value, key) {
  const name = value || '127.0.0.1';
  if (!isIP(name) && !/^[a-z0-9_][a-z0-9._-]*$/i.test(name)) throw new Error('Invalid ' + key);
  return name;
}

export function portalSettings(env) {
  const port = env.PORTAL_PORT || '8080';
  if (!/^\d+$/.test(port) || !validPort(Number(port))) throw new Error('Invalid PORTAL_PORT');
  return {
    port: Number(port),
    bindHost: host(env.PORTAL_BIND_HOST, 'PORTAL_BIND_HOST'),
    probeHost: host(env.PORTAL_PROBE_HOST, 'PORTAL_PROBE_HOST'),
  };
}

export function legacyCatalog(doc) {
  return validateCatalog(
    doc.entries.map((e) => ({
      id: e.legacy_id,
      name: e.name,
      label: e.actions[0].label,
      category: e.category,
      description: e.summary,
      port: e.port,
      path: e.path,
      access: e.access,
      icon: e.icon,
      color: e.color,
      tags: [...new Set(e.actions.flatMap((a) => a.keywords))],
      pageMarker: e.pageMarker,
      ...(e.note ? { note: e.note } : {}),
      ...(e.host ? { host: e.host } : {}),
    }))
  );
}

const safeRoute = (route) =>
  text(route) &&
  canonicalPath(route.split(/[?#]/)[0]) &&
  /^\/[a-zA-Z0-9/_?=#&.-]*$/.test(route) &&
  !/^\/(?:ops|api|result-management)(?:[/?#.]|$)/i.test(route);

export function publishedAction({ compatibility, ...action }) {
  if (!compatibility) return action;
  return {
    ...action,
    route: compatibility.route,
    label: compatibility.hint ? action.label + ' · ' + compatibility.hint : action.label,
  };
}

export function validateManifest(doc, { historical = false } = {}) {
  const ensure = (ok, field) => {
    if (!ok) throw new Error('Invalid portal catalog (' + field + ')');
  };
  const words = (x) => Array.isArray(x) && x.length && x.every(text);
  const distinct = (items) =>
    Array.isArray(items) &&
    items.length &&
    new Set(items.map((e) => e.id)).size === items.length &&
    items.every((e) => /^[a-z][\w-]+$/.test(e.id));
  ensure(doc?.schema_version === '2.0.0' && /^\d{4}-\d\d-\d\d$/.test(doc.updated_at), 'version');
  ensure([doc.tiers, doc.themes, doc.entries].every(distinct), 'ids');
  ensure(
    doc.tiers.every(
      (t) =>
        text(t.label) &&
        Number.isInteger(t.order) &&
        typeof t.collapse_by_default === 'boolean' &&
        typeof t.default_visible === 'boolean' &&
        words(t.visible_roles) &&
        t.default_visible === t.visible_roles.includes('all')
    ),
    'visibility'
  );
  const ops = doc.tiers.find((t) => t.id === 'engineering_ops');
  ensure(
    ops && !ops.default_visible && ops.visible_roles.every((r) => ['developer', 'admin'].includes(r)),
    'engineering roles'
  );
  for (const entry of doc.entries) {
    // An old mounted directory must not restore the standalone MDM via a hot reload.
    ensure(
      historical || (entry.port !== 3000 && entry.legacy_id !== 'mdm' && entry.id !== 'mdm-platform'),
      'standalone MDM'
    );
    ensure(
      doc.tiers.some((t) => t.id === entry.tier) &&
        (!entry.theme_group || doc.themes.some((t) => t.id === entry.theme_group)),
      'tier/theme'
    );
    ensure(entry.base_url === 'http://localhost:' + entry.port, 'origin');
    ensure(entry.port !== 18080 || entry.tier === 'engineering_ops', 'code-map roles');
    ensure(words(entry.boundary?.owns) && words(entry.boundary?.not_owns), 'boundary');
    ensure(
      Array.isArray(entry.actions) &&
        entry.actions.length &&
        entry.actions.every(
          (a) =>
            text(a.label) &&
            words(a.keywords) &&
            safeRoute(a.route) &&
            (!Object.hasOwn(a, 'compatibility') ||
              (safeRoute(a.compatibility?.route) &&
                typeof a.compatibility.hint === 'string' &&
                Object.keys(a.compatibility).every((k) => ['route', 'hint'].includes(k))))
        ),
      'action'
    );
  }
  legacyCatalog(doc);
  return doc;
}

export function visibleCatalog(doc, roles = []) {
  const tiers = doc.tiers
    .filter((t) => t.default_visible || t.visible_roles.some((r) => roles.includes(r)))
    .sort((a, b) => a.order - b.order);
  const entries = doc.entries
    .filter((e) => tiers.some((t) => t.id === e.tier))
    .map(({ pageMarker: _marker, ...e }) => ({ ...e, actions: e.actions.map(publishedAction) }));
  return {
    schema_version: doc.schema_version,
    updated_at: doc.updated_at,
    tiers,
    themes: doc.themes,
    entries,
  };
}
