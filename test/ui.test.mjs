import test, { after, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { JSDOM } from 'jsdom';

const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/' });
const originalFetch = globalThis.fetch;
const originalConfirm = dom.window.confirm;
const globals = {
  window: dom.window,
  document: dom.window.document,
  navigator: dom.window.navigator,
  Element: dom.window.Element,
  HTMLElement: dom.window.HTMLElement,
  HTMLInputElement: dom.window.HTMLInputElement,
  HTMLButtonElement: dom.window.HTMLButtonElement,
  HTMLTextAreaElement: dom.window.HTMLTextAreaElement,
  HTMLSelectElement: dom.window.HTMLSelectElement,
  Node: dom.window.Node,
  Text: dom.window.Text,
  Event: dom.window.Event,
  MouseEvent: dom.window.MouseEvent,
  KeyboardEvent: dom.window.KeyboardEvent,
  CustomEvent: dom.window.CustomEvent,
  DocumentFragment: dom.window.DocumentFragment,
  MutationObserver: dom.window.MutationObserver,
  getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
  IS_REACT_ACT_ENVIRONMENT: true
};
const previousGlobals = new Map();
for (const [name, value] of Object.entries(globals)) {
  previousGlobals.set(name, Object.getOwnPropertyDescriptor(globalThis, name));
  Object.defineProperty(globalThis, name, { configurable: true, writable: true, value });
}

const { default: React } = await import('react');
const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
const { cleanup, fireEvent, render, screen, waitFor } = await import('@testing-library/react');
const { ActionButton } = await import('../src/ui/components.tsx');
const { fallbackT } = await import('../src/ui/messages.ts');
const { TrackerPanel } = await import('../src/ui/pr/list-panel.tsx');
const { PrDetailView } = await import('../src/ui/pr/detail-panel.tsx');
const { PrInfoGrid } = await import('../src/ui/pr/info-grid.tsx');
const { ReviewsSection } = await import('../src/ui/pr/reviews-section.tsx');
const { ConfigModal } = await import('../src/ui/config.tsx');
const { detailKey, STATE_KEY } = await import('../src/ui/pr/keys.ts');

const h = React.createElement;
const t = fallbackT;
const snapshot = { prs: [], authError: '', updatedAt: '', configured: true };
const json = data => new Response(JSON.stringify(data), { status: 200, headers: { 'content-type': 'application/json' } });
const clients = [];
const createClient = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false }, mutations: { retry: false } } });
  clients.push(client);
  return client;
};
const renderWithClient = (element, client = createClient()) => ({ client, ...render(h(QueryClientProvider, { client }, element)) });

afterEach(() => {
  cleanup();
  for (const client of clients) client.clear();
  clients.length = 0;
  globalThis.fetch = originalFetch;
  dom.window.confirm = originalConfirm;
});

after(() => {
  dom.window.close();
  for (const [name, descriptor] of previousGlobals) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else delete globalThis[name];
  }
});

test('ActionButton swaps its busy label and honors disabled state', () => {
  let clicks = 0;
  const view = render(h(ActionButton, { busy: true, busyChildren: 'Deleting…', disabled: true, onClick: () => clicks++ }, 'Delete'));
  assert.equal(screen.getByRole('button', { name: 'Deleting…' }).disabled, true);
  fireEvent.click(screen.getByRole('button'));
  assert.equal(clicks, 0);
  view.rerender(h(ActionButton, { busy: false, busyChildren: 'Deleting…', onClick: () => clicks++ }, 'Delete'));
  fireEvent.click(screen.getByRole('button', { name: 'Delete' }));
  assert.equal(clicks, 1);
});

test('PrInfoGrid renders fields and dispatches analysis/fix worktree actions', () => {
  const deleted = [];
  const pr = {
    key: 'owner/repo#1', repo: 'owner/repo', number: 1, state: 'open', pipelineStatus: 'success',
    branch: 'feature/test', base: 'main', author: 'bot', analysis: { worktreeDir: 'D:/repo/.worktrees/analysis' },
    fixWorktreeDir: 'D:/repo/.worktrees/fix', fixBranch: 'pr-tracker/fix-1'
  };
  const props = { t, pr, analysis: pr.analysis, busy: '', configured: true, deleteLocal: kind => deleted.push(kind) };
  const view = render(h(PrInfoGrid, props));
  assert.ok(screen.getByText('feature/test'));
  assert.ok(screen.getByText('D:/repo/.worktrees/analysis'));
  fireEvent.click(screen.getByRole('button', { name: t('deleteAnalysisDir') }));
  fireEvent.click(screen.getByRole('button', { name: t('deleteFixLocal') }));
  assert.deepEqual(deleted, ['analysis', 'fix']);
  view.rerender(h(PrInfoGrid, { ...props, busy: 'delete-local:analysis' }));
  assert.equal(screen.getByRole('button', { name: t('deleting') }).disabled, true);
  assert.equal(screen.getByRole('button', { name: t('deleteFixLocal') }).disabled, true);
});

test('ReviewsSection sends the selected decision and exposes active/disabled states', () => {
  const decisions = [];
  const comment = { id: 'comment-1', body: 'Please fix this', isAi: true, isReview: true, resolved: false, decision: 'ignored', author: 'bot' };
  const props = { t, comments: [comment], visibleComments: [comment], showAll: false, setShowAll: () => {}, busy: '', configured: true, decide: (id, decision) => decisions.push([id, decision]) };
  const view = render(h(ReviewsSection, props));
  assert.match(screen.getByRole('button', { name: t('markIgnored') }).className, /smallBtnActive/);
  fireEvent.click(screen.getByRole('button', { name: t('needsFix') }));
  fireEvent.click(screen.getByRole('button', { name: t('markIgnored') }));
  assert.deepEqual(decisions, [['comment-1', 'needs-fix'], ['comment-1', 'ignored']]);
  view.rerender(h(ReviewsSection, { ...props, busy: 'decision' }));
  assert.equal(screen.getByRole('button', { name: t('needsFix') }).disabled, true);
  assert.equal(screen.getByRole('button', { name: t('markIgnored') }).disabled, true);
});

test('add form rejects blank input without issuing an add request', async () => {
  const urls = [];
  globalThis.fetch = async input => {
    urls.push(String(input));
    return json({ ok: true, state: snapshot });
  };
  renderWithClient(h(TrackerPanel, { t }));
  await screen.findByText(t('empty'));
  fireEvent.change(screen.getByLabelText(t('addPr')), { target: { value: '   ' } });
  fireEvent.click(screen.getByRole('button', { name: t('addPr') }));
  assert.ok(await screen.findByText(t('error.addEmpty')));
  assert.equal(urls.some(url => url.endsWith('/add')), false);
});

test('add form trims input, submits it and clears after success', async () => {
  const requests = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    requests.push({ url, init });
    return json(url.endsWith('/add') ? { ok: true, state: snapshot } : { ok: true, state: snapshot });
  };
  renderWithClient(h(TrackerPanel, { t }));
  await screen.findByText(t('empty'));
  const input = screen.getByLabelText(t('addPr'));
  fireEvent.change(input, { target: { value: '  owner/repo#42  ' } });
  fireEvent.click(screen.getByRole('button', { name: t('addPr') }));
  assert.ok(await screen.findByText(t('msg.added')));
  const addRequest = requests.find(request => request.url.endsWith('/add'));
  assert.deepEqual(JSON.parse(addRequest.init.body), { input: 'owner/repo#42' });
  await waitFor(() => assert.equal(input.value, ''));
});

test('detail deletion confirms twice and escalates to force only after risk confirmation', async () => {
  const key = 'owner/repo#7';
  const pr = {
    key, repo: 'owner/repo', number: 7, title: 'Detail', state: 'open', comments: [], runs: [],
    analysis: { status: 'done', worktreeDir: 'D:/repo/.worktrees/analysis' }
  };
  const bodies = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input);
    if (url.includes('/pr?')) return json({ ok: true, pr });
    if (url.endsWith('/delete-local')) {
      const body = JSON.parse(init.body);
      bodies.push(body);
      return json(body.force ? { ok: true, pr: { ...pr, analysis: { status: 'done' } } } : { requiresConfirmation: true, changedFiles: 2 });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };
  const confirmations = [];
  dom.window.confirm = message => {
    confirmations.push(message);
    return true;
  };
  const client = createClient();
  client.setQueryData(detailKey(key), pr);
  client.setQueryData(STATE_KEY, snapshot);
  const notices = [];
  renderWithClient(h(PrDetailView, {
    t, selectedKey: key, onBack: () => {}, configured: true, snapshot, onOpenConfig: () => {}, busy: '', setBusy: () => {},
    error: '', setError: () => {}, notice: '', setNotice: notice => notices.push(notice)
  }), client);
  fireEvent.click(await screen.findByRole('button', { name: t('deleteAnalysisDir') }));
  await waitFor(() => assert.equal(bodies.length, 2));
  assert.deepEqual(bodies, [
    { key, kind: 'analysis', force: false },
    { key, kind: 'analysis', force: true }
  ]);
  assert.match(confirmations[0], /确认删除本地分析目录/);
  assert.match(confirmations[1], /检测到未删除的本地改动/);
  assert.match(confirmations[1], /未提交文件数: 2/);
  await waitFor(() => assert.ok(notices.includes(t('msg.localDeleted'))));
});

test('config form loads catalog values and saves normalized fields', async () => {
  const bodies = [];
  globalThis.fetch = async (input, init) => {
    if (String(input).endsWith('/config') && (init?.method || 'GET') === 'GET') {
      return json({
        ok: true,
        config: {
          localRepoRoot: 'D:/old', localPathTemplates: ['D:/old/*'], pollIntervalSeconds: 60,
          pollWindowStart: '08:00', pollWindowEnd: '23:59', autoAnalysis: true,
          deleteFixBranchOnMerge: true, analysisTimeoutSeconds: 600,
          analysisModel: { provider: 'provider', model: 'model' }, installDependencies: 'on-demand'
        }
      });
    }
    if (String(input).endsWith('/config') && init?.method === 'POST') {
      bodies.push(JSON.parse(init.body));
      return json({ ok: true, state: { ...snapshot, updatedAt: '2026-01-02T03:04:05.000Z' } });
    }
    throw new Error(`Unexpected fetch: ${input}`);
  };
  let closed = 0, saved = 0, started = 0;
  const { client } = renderWithClient(h(ConfigModal, {
    t,
    loadModelCatalog: async () => ({ groups: [{ id: 'provider', name: 'Provider', models: [{ id: 'model', name: 'Model' }] }] }),
    onClose: () => closed++, onSaved: () => saved++, onSaveStart: () => started++
  }));
  const root = await screen.findByLabelText(t('configLocalRoot'));
  await waitFor(() => assert.equal(root.value, 'D:/old'));
  assert.equal(screen.getByLabelText(t('configAnalysisModel')).value, 'provider/model');
  fireEvent.change(root, { target: { value: '  D:/new  ' } });
  fireEvent.change(screen.getByLabelText(t('configTemplates')), { target: { value: ' D:/one/* \n\n D:/two/* ' } });
  fireEvent.change(screen.getByLabelText(t('configPoll')), { target: { value: '120' } });
  fireEvent.change(screen.getByLabelText(t('configInstallDependencies')), { target: { value: 'never' } });
  fireEvent.click(screen.getByRole('button', { name: t('configSave') }));
  await waitFor(() => assert.equal(saved, 1));
  assert.equal(closed, 1);
  assert.equal(started, 1);
  assert.deepEqual(bodies, [{
    localRepoRoot: 'D:/new', localPathTemplates: ['D:/one/*', 'D:/two/*'], pollIntervalSeconds: 120,
    pollWindowStart: '08:00', pollWindowEnd: '23:59', autoAnalysis: true,
    deleteFixBranchOnMerge: true, analysisTimeoutSeconds: 600,
    analysisModel: 'provider/model', installDependencies: 'never'
  }]);
  assert.equal(client.getQueryData(STATE_KEY).updatedAt, '2026-01-02T03:04:05.000Z');
});

test('list deletion honors confirmation and removes the cached row', async () => {
  const pr = { key: 'owner/repo#9', repo: 'owner/repo', number: 9, title: 'Delete me', state: 'open', url: 'https://gitcode.com/owner/repo/pull/9' };
  const bodies = [];
  globalThis.fetch = async (input, init) => {
    if (String(input).endsWith('/state')) return json({ ok: true, state: { ...snapshot, prs: [pr] } });
    if (String(input).endsWith('/delete')) {
      bodies.push(JSON.parse(init.body));
      return json({ ok: true, state: snapshot });
    }
    throw new Error(`Unexpected fetch: ${input}`);
  };
  const answers = [false, true];
  dom.window.confirm = () => answers.shift() ?? true;
  renderWithClient(h(TrackerPanel, { t }));
  await screen.findByText('Delete me');
  fireEvent.click(screen.getByRole('button', { name: t('delete') }));
  assert.equal(bodies.length, 0);
  assert.ok(screen.getByText('Delete me'));
  fireEvent.click(screen.getByRole('button', { name: t('delete') }));
  await screen.findByText(t('empty'));
  assert.deepEqual(bodies, [{ key: pr.key }]);
});
