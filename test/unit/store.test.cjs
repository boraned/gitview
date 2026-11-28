'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Store } = require('../../electron/store.cjs');

const tmp = () => fs.mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), 'gitview-store-'));

test('a settings file from before folder grouping switches the Changes list to the tree once', async () => {
  const dir = tmp();
  fs.writeFileSync(path.join(dir, 'gitview.json'), JSON.stringify({ version: 2, projects: [], prefs: { listMode: 'list', sort: 'status' } }));
  const store = await new Store(dir).load();
  assert.equal(store.prefs.listMode, 'tree');
  assert.equal(store.prefs.sort, 'status', 'other settings are kept');
  store.setPrefs({ listMode: 'list' });
  await store.flush();
  const again = await new Store(dir).load();
  assert.equal(again.prefs.listMode, 'list', 'a list chosen after the switch is kept');
  fs.rmSync(dir, { recursive: true, force: true });
});
