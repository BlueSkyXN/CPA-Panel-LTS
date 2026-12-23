import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryRouter } from 'react-router';
import { createServer } from 'vite';

test('leaving during a permission save keeps the active confirmation and allows another back after failure', async (t) => {
  const vite = await createServer({
    appType: 'custom',
    logLevel: 'silent',
    server: { middlewareMode: true },
  });
  t.after(() => vite.close());
  const { handleBlockedNavigation } = await vite.ssrLoadModule(
    '/src/hooks/useUnsavedChangesGuard.ts'
  );
  const { useNotificationStore } = await vite.ssrLoadModule('/src/stores/useNotificationStore.ts');
  const router = createMemoryRouter([{ path: '/' }, { path: '/analytics/resources' }], {
    initialEntries: ['/', '/analytics/resources'],
  });
  t.after(() => router.dispose());
  router.getBlocker('draft', () => true);
  const store = useNotificationStore.getState;
  const dialog = {
    title: 'Discard',
    message: 'Discard changes?',
    confirmText: 'Leave',
    cancelText: 'Stay',
  };
  store().showConfirmation({ title: 'Save', message: 'Review changes', onConfirm() {} });
  store().setConfirmationLoading(true);
  const saving = store().confirmation;
  for (const destination of [-1, '/']) {
    await router.navigate(destination);
    const blocker = router.state.blockers.get('draft');
    assert.equal(blocker.state, 'blocked');
    handleBlockedNavigation(blocker, dialog, true);
    assert.equal(router.state.location.pathname, '/analytics/resources');
    assert.equal(router.state.blockers.get('draft').state, 'unblocked');
    assert.equal(store().confirmation, saving);
  }

  store().hideConfirmation();
  await router.navigate(-1);
  handleBlockedNavigation(router.state.blockers.get('draft'), dialog);
  assert.equal(store().confirmation.options.title, 'Discard');
  store().confirmation.options.onCancel();
  assert.equal(router.state.location.pathname, '/analytics/resources');
  await router.navigate(-1);
  handleBlockedNavigation(router.state.blockers.get('draft'), dialog);
  store().confirmation.options.onConfirm();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(router.state.location.pathname, '/');
});
