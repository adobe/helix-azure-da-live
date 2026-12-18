/* eslint-disable no-underscore-dangle -- Companion to ew-editor-doc's private source state. */
import { loadLocalDocument } from './local-document.js';
import { buildSourceUrl } from './source.js';
import { canvasBus } from '../../utils/canvas-bus.js';

// Cross-project request/reply contract with Nexter's opt-in instance content tools.
const SOURCE_WRITE_EVENT = 'nx-instance-source-write';

export default function connectInstanceSourceWrites(editor) {
  const onWrite = ({ detail }) => {
    if (typeof detail?.register !== 'function') return;
    const session = editor.getComparisonSession(detail);
    if (!session) return;
    detail.register(() => {
      if (!editor.offline || !editor._canWrite || editor.hasPendingSave
        || editor._instanceSourceWrite) {
        throw new Error('Save local edits and finish any current operation before asking Coworker to change this document.');
      }
      const { view, ydoc, context } = session;
      const controller = editor._controllerCtx;
      const lock = {
        doc: view.state.doc,
        editable: view.props.editable,
        canWrite: editor._canWrite,
        controllerCanWrite: controller?.canWrite,
        changed: false,
      };
      editor._instanceSourceWrite = lock;
      editor._canWrite = false;
      view.setProps({ editable: () => false });
      if (controller) controller.canWrite = false;
      const isCurrent = () => editor._proseContext === session && editor.ctx === context;
      const assertActive = () => {
        if (!isCurrent() || lock.changed || view.state.doc !== lock.doc) {
          throw new Error('The open document changed during the Coworker operation. Local edits were not replaced.');
        }
      };
      return {
        assertActive,
        async complete() {
          if (!isCurrent()) return;
          try {
            assertActive();
            const source = await loadLocalDocument(await buildSourceUrl(context.path));
            if (!isCurrent()) return;
            assertActive();
            if (source.missing) throw new Error('The source no longer exists. Reopen another document before editing.');
            const nextDoc = view.state.schema.nodeFromJSON(source.initialDoc.toJSON());
            nextDoc.check();
            editor._sourceUpdateOff?.();
            editor._sourceUpdateOff = undefined;
            await editor._sourcePersistence?.dispose();
            assertActive();
            ydoc.transact(() => {
              const metadata = ydoc.getMap('daMetadata');
              metadata.clear();
              Object.entries(source.initialMetadata)
                .forEach(([key, value]) => metadata.set(key, value));
            });
            // ySync only persists ProseMirror transactions while the view is editable.
            view.setProps({ editable: lock.editable });
            try {
              view.dispatch(view.state.tr
                .replaceWith(0, view.state.doc.content.size, nextDoc.content)
                .setMeta('addToHistory', false));
            } finally {
              view.setProps({ editable: () => false });
            }
            lock.doc = view.state.doc;
            editor._setupSourcePersistence(ydoc, context, false);
            editor._emitHtmlChange();
          } catch (error) {
            if (!isCurrent()) return;
            lock.error = `Coworker source synchronization stopped: ${error.message}`;
            canvasBus.editorSaveState.emit({ status: 'error', error: lock.error });
            throw new Error(lock.error);
          }
        },
        release() {
          if (!isCurrent() || editor._instanceSourceWrite !== lock) return;
          // A failed readback must not leave the stale buffer able to overwrite saved source.
          if (lock.changed && !lock.error) {
            lock.error = 'Local edits changed during Coworker synchronization. They were kept, but automatic saving is paused to protect the saved source.';
            canvasBus.editorSaveState.emit({ status: 'error', error: lock.error });
          }
          if (lock.error) return;
          editor._instanceSourceWrite = undefined;
          editor._canWrite = lock.canWrite;
          view.setProps({ editable: lock.editable });
          if (controller) controller.canWrite = lock.controllerCanWrite;
        },
      };
    });
  };
  document.addEventListener(SOURCE_WRITE_EVENT, onWrite);
  return () => document.removeEventListener(SOURCE_WRITE_EVENT, onWrite);
}
