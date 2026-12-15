export const workspaceRoutes = [
  { id: 'dashboard', label: 'Dashboard Overview', group: 'firm', guide: 'user-guide' },
  { id: 'close', label: 'Firm Close Board', group: 'firm', guide: 'reports-close-packs' },
  { id: 'close-pack', label: 'Close Packs', group: 'firm', guide: 'reports-close-packs' },
  { id: 'ledger', label: 'GST Reconciliation Ledger', group: 'review', guide: 'gst-reconciliation' },
  { id: 'risk', label: 'Risk Analysis', group: 'review', guide: 'gst-reconciliation' },
  { id: 'mismatch', label: 'Mismatch Review', group: 'review', guide: 'gst-reconciliation' },
  { id: 'vendor', label: 'Vendor Management', group: 'vendors', guide: 'gst-reconciliation' },
  { id: 'invoice', label: 'Invoice Detail', group: 'vendors', guide: 'agent-investigation' },
  { id: 'upload', label: 'Import Purchase Register', group: 'imports', guide: 'gst-reconciliation' },
  { id: 'quarantine', label: 'Import Exceptions', group: 'imports', guide: 'gst-reconciliation' },
  { id: 'reports', label: 'Reports & Analytics', group: 'imports', guide: 'reports-close-packs' },
];
const screens = new Set(workspaceRoutes.filter(route => route.id !== 'invoice').map(route => route.id));

export const publicRoutes = [
  { id: 'workflow', label: 'Workflow', path: '/workflow' },
  { id: 'product', label: 'Product', path: '/product' },
  { id: 'agents', label: 'Agents', path: '/agents' },
  { id: 'guide', label: 'Guide', path: '/guide' },
];

/** @param {string} [guide] */
export function documentationPath(guide) {
  return guide ? '/docs/' + guide : '/docs';
}

/** @param {string} pathname @param {string} hash */
export function parseEntryRoute(pathname, hash) {
  const token = /^#\/intake\/([a-zA-Z0-9_-]{43})$/.exec(hash)?.[1];
  if (token) return { surface: 'intake', token };

  // Reserve the intake namespace even when the supplied link is malformed.
  if (/^#\/*intake(?:[/?#]|%(?:2f|3f|23)|$)/i.test(hash)) return { surface: 'invalid-intake' };

  const documentation = /^\/docs(?:\/([a-z0-9-]+))?\/?$/.exec(pathname);
  if (documentation) return { surface: 'documentation', guide: documentation[1] || '' };
  const publicPath = pathname.endsWith('/') ? pathname.slice(0, -1) : pathname;
  const publicPage = publicRoutes.find(route => route.path === publicPath);
  if (publicPage) return { surface: 'public', page: publicPage.id };

  const legacyStaffPrefix = hash.startsWith('#') ? hash.slice(1).split('/')[0] : '';
  if (pathname !== '/' || hash.startsWith('#/') ||
      screens.has(legacyStaffPrefix) || legacyStaffPrefix === 'invoice') {
    return { surface: 'staff' };
  }
  return { surface: 'landing' };
}

/** @param {string} hash */
export function parseRoute(hash) {
  const parts = hash.replace(/^#\/?/, '').split('/');
  if (parts.length === 3 && parts[0] === 'upload' &&
      /^[0-9A-Z]{15}$/.test(parts[1]) && /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/.test(parts[2])) {
    return { page: 'upload', intakeClient: parts[1], intakeId: parts[2] };
  }
  if (parts.length === 3 && parts[0] === 'ledger' && parts[1] === 'vendor' && /^[0-9A-Z]{15}$/.test(parts[2])) {
    return { page: 'ledger', ledgerVendor: parts[2] };
  }
  if (parts.length === 2 && parts[0] === 'invoice' && /^[a-f0-9]{64}$/.test(parts[1])) {
    return { page: 'invoice', id: parts[1] };
  }
  return { page: parts.length === 1 && screens.has(parts[0]) ? parts[0] : 'dashboard' };
}

/** @param {string} page @param {string} [id] */
export function pageHash(page, id) {
  if (page === 'ledger' && /^[0-9A-Z]{15}$/.test(id || '')) return '#/ledger/vendor/' + id;
  if (page === 'invoice' && /^[a-f0-9]{64}$/.test(id || '')) return '#/invoice/' + id;
  return '#/' + (screens.has(page) ? page : 'dashboard');
}
