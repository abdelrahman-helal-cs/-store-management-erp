/**
 * main.js - the Electron main process.
 *
 * Responsibilities, and nothing else:
 *  - open the SQLite file under the app's userData folder (never the install dir);
 *  - run the migration and the daily backup through bootstrap;
 *  - answer the window's data requests on one channel;
 *  - own every file: backups, Excel export, workbook reading, and the sync POST.
 *
 * The window itself has no Node access: contextIsolation is on and the bridge
 * below is the whole surface.
 */
'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const path = require('path');
const fs = require('fs');
const https = require('https');

const { bootstrap } = require('./src/db/bootstrap');
const { createDbService } = require('./src/ipc/dbService');
const backup = require('./src/db/backupManager');

const APP_TITLE = 'نظام إدارة الأعمال والمشتريات | VisionTV ERP';
let mainWindow = null;
let state = null;      // { db, paths, dbService, warnings, version, counts }
let backupFolderSetting = null;

// --------------------------------------------------------------------- startup
function fatal(err) {
  const raw = err && err.message ? String(err.message) : String(err);
  const reason = /readonly|read-only|attempt to write/i.test(raw)
    ? 'ملف قاعدة البيانات للقراءة فقط، فلا يمكن الكتابة عليه. تأكد من صلاحيات المجلد ثم أعد المحاولة.'
    : /disk|full|ENOSPC|SQLITE_FULL/i.test(raw)
      ? 'القرص ممتلئ، فلم يُمكن فتح قاعدة البيانات للكتابة. فرّغ مساحة ثم أعد المحاولة. البيانات السابقة لم تُمس.'
      : /busy|locked/i.test(raw)
        ? 'قاعدة البيانات مشغولة بعملية أخرى. أغلق أي نسخة أخرى من البرنامج ثم أعد المحاولة.'
        : /corrupt|malformed|not a database/i.test(raw)
          ? 'ملف قاعدة البيانات تالف. أوقف العمل وافتح أحدث نسخة احتياطية من مجلد backups.'
          : raw;
  const message = 'تعذر فتح قاعدة البيانات.\n\n' + reason +
    '\n\nلم يُغيَّر أي ملف. التفاصيل الكاملة في startup-error.log داخل مجلد البيانات.';

  // 1. the trace first: a dialog can block, a file cannot
  try {
    const dir = app.getPath('userData');
    const line = new Date().toISOString() + '  ' + reason + '\n  raw: ' + raw + '\n\n';
    fs.appendFileSync(path.join(dir, 'startup-error.log'), line);
  } catch (e) { /* nothing else to do */ }
  console.error('STARTUP FAILED: ' + reason + ' | raw: ' + raw);

  // 2. then the dialog, and never let it hang the process
  try { dialog.showErrorBox('VisionTV ERP', message); } catch (e) { /* no window yet */ }
  app.quit();
}

async function start() {
  const userDataDir = app.getPath('userData');
  const legacyJsonPath = process.env.VT_LEGACY_JSON || path.join(userDataDir, 'data', 'incoming-legacy.json');
  try {
    state = await bootstrap({ userDataDir, legacyJsonPath });
  } catch (err) {
    fatal(err);
    return;
  }
  // --- app identity guard -------------------------------------------------
  // The profile folder is named after the app name. If this build runs under a
  // different name, the shop's existing data stays in the old folder while the
  // new one starts empty, which looks exactly like losing everything.
  state.warnings = state.warnings || [];
  const LEGACY_APP_NAME = 'vision-tv-erp';
  const profileName = path.basename(userDataDir);
  const legacyProfile = path.join(app.getPath('appData'), LEGACY_APP_NAME);
  if (profileName !== LEGACY_APP_NAME) {
    if (fs.existsSync(path.join(legacyProfile, 'IndexedDB'))) {
      state.warnings.push(
        'البرنامج يعمل الآن بمجلد بيانات مختلف (' + profileName + ') بينما بيانات النسخة السابقة في مجلد «' +
        LEGACY_APP_NAME + '». لا تبدأ العمل قبل نقل البيانات أو تصديرها، وإلا بدا الأمر كأن كل البيانات اختفت.');
    }
  } else if (fs.existsSync(path.join(userDataDir, 'IndexedDB')) && !state.imported) {
    // first start next to an old profile: the old app keeps its data in IndexedDB
    state.warnings.push(
      'وُجدت بيانات النسخة السابقة في نفس المجلد ولم تُستورد بعد. صدّر نسخة JSON من البرنامج القديم ثم استعدها من صفحة النسخ الاحتياطي قبل إدخال أي فاتورة جديدة.');
  }

  state.dbService = createDbService(state.db, { businessId: 1 });
  const active = state.db.prepare('SELECT value FROM settings WHERE key = ?').get('activeBusinessId');
  if (active && active.value) state.dbService.setBusiness(Number(active.value));
  createWindow();
  if (state.warnings && state.warnings.length) {
    mainWindow.webContents.once('did-finish-load', () => {
      state.warnings.forEach(w => mainWindow.webContents.send('vt:notice', { level: 'warn', text: w }));
    });
  }
}

function createWindow() {
  const iconPath = path.join(__dirname, 'assets', 'icon.png');
  // test hook: VT_WINDOW_SIZE=1024x768 renders the window at a shop-screen size
  const sizeParts = String(process.env.VT_WINDOW_SIZE || '').split('x').map(Number);
  const winWidth = sizeParts[0] > 400 ? sizeParts[0] : 1366;
  const winHeight = sizeParts[1] > 300 ? sizeParts[1] : 900;
  mainWindow = new BrowserWindow({
    width: winWidth,
    height: winHeight,
    title: APP_TITLE,
    backgroundColor: '#0f172a',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: false
    },
    ...(fs.existsSync(iconPath) ? { icon: iconPath } : {})
  });
  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadFile('index.html');
  mainWindow.webContents.on('did-finish-load', () => mainWindow.setTitle(APP_TITLE));

  // Design hook: VT_THEME=<name> loads one of the theme directions over the
  // default styling, so a direction can be rendered without touching the page.
  if (process.env.VT_THEME) {
    mainWindow.webContents.once('did-finish-load', async () => {
      const theme = JSON.stringify(process.env.VT_THEME);
      await mainWindow.webContents.executeJavaScript(`
        (function () {
          // the page already links a direction; this swaps it, so two
          // directions never stack on top of each other
          var link = document.getElementById('vt-theme');
          if (!link) {
            link = document.createElement('link');
            link.id = 'vt-theme';
            link.rel = 'stylesheet';
            document.head.appendChild(link);
          }
          link.href = 'assets/css/themes/' + ${theme} + '.css';
          document.documentElement.setAttribute('data-theme', ${theme});
          try { localStorage.setItem('vt.theme', ${theme}); } catch (e) { }
        })();
      `).catch(err => console.error('theme failed', err));
    });
  }

  // Test hook: VT_IMPORT_PAGE=<folder with workbooks> opens the import screen,
  // reads those files and saves a screenshot; used to prove the screen works.
  if (process.env.VT_IMPORT_PAGE) {
    mainWindow.webContents.once('did-finish-load', async () => {
      const fsx = require('fs');
      const dir = process.env.VT_IMPORT_PAGE;
      const files = fsx.readdirSync(dir).filter(f => f.endsWith('.xlsx')).map(f => path.join(dir, f));
      const out = process.env.VT_IMPORT_SHOT || '/tmp/import-page.png';
      try {
        await new Promise(r => setTimeout(r, 2000));
        const message = await mainWindow.webContents.executeJavaScript(`(async () => {
          document.querySelector('[data-page="import-invoices"]').click();
          await new Promise(r => setTimeout(r, 600));
          importPaths = ${JSON.stringify(files)};
          importPreview = await window.electronAPI.previewImport(importPaths);
          if (!importPreview.success) return 'preview failed: ' + importPreview.error;
          document.getElementById('page-content').innerHTML = renderImportInvoices();
          initImportEvents();
          await new Promise(r => setTimeout(r, 400));
          let committed = null;
          if (${'true'} && ${JSON.stringify(process.env.VT_IMPORT_COMMIT || '')}) {
            committed = await window.electronAPI.commitImport(importPaths);
          }
          return 'ok invoices=' + importPreview.invoices.length + (committed ? ' committed=' + JSON.stringify(committed) : '');
        })()`);
        console.log('IMPORT PAGE:', message);
        const image = await mainWindow.webContents.capturePage();
        fsx.writeFileSync(out, image.toPNG());
        console.log('screenshot:', out);
      } catch (err) {
        console.log('IMPORT PAGE FAILED:', err.message);
      }
      if (process.env.VT_IMPORT_EXIT) app.quit();
    });
  }

  // Test hook: VT_SHOT_PAGES=invoices,inventory clicks each page, prints what
  // the page actually shows and saves a screenshot per page.
  if (process.env.VT_SHOT_PAGES) {
    mainWindow.webContents.once('did-finish-load', async () => {
      const fsx = require('fs');
      const pages = process.env.VT_SHOT_PAGES.split(',').map(s => s.trim()).filter(Boolean);
      await new Promise(r => setTimeout(r, 2500));
      for (const page of pages) {
        try {
          const info = await mainWindow.webContents.executeJavaScript(`(async () => {
            document.querySelector('[data-page="${page}"]').click();
            await new Promise(r => setTimeout(r, 900));
            const el = document.getElementById('page-content');
            return { chars: el.innerText.length, rows: el.querySelectorAll('tbody tr').length, head: el.innerText.replace(/\s+/g, ' ').slice(0, 220) };
          })()`);
          console.log('PAGE ' + page + ' rows=' + info.rows + ' chars=' + info.chars + ' :: ' + info.head);
          const image = await mainWindow.webContents.capturePage();
          fsx.writeFileSync('/downloads/screen-' + page + '.png', image.toPNG());
        } catch (err) {
          console.log('PAGE ' + page + ' FAILED ' + err.message);
        }
      }
      app.quit();
    });
  }

  // Test hook: VT_SMOKE=1 walks every page and prints what each one rendered,
  // so a broken page is caught without clicking through the window.
  if (process.env.VT_SMOKE) {
    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const pages = ['dashboard', 'inventory', 'purchase-invoices', 'categories', 'invoices',
          'new-invoice', 'installments', 'customers', 'expenses', 'reports', 'backup',
          'suppliers', 'cash', 'businesses', 'users', 'settings', 'new-purchase'];
        const out = [];
        for (const page of pages) {
          const literal = JSON.stringify(page);
          const script = [
            '(async () => {',
            '  try {',
            '    await navigateTo(' + literal + ');',
            '    await new Promise(r => setTimeout(r, 350));',
            '    var el = document.getElementById("page-content");',
            '    var text = el ? (el.innerText || "") : "";',
            '    var bad = text.indexOf("\u062e\u0637\u0623 \u0641\u064a \u062a\u062d\u0645\u064a\u0644") !== -1;',
            '    return { page: ' + literal + ', ok: !bad, chars: text.length, head: text.slice(0, 80) };',
            '  } catch (e) { return { page: ' + literal + ', ok: false, err: String(e) }; }',
            '})()'
          ].join('\n');
          if (process.env.VT_SMOKE_DEBUG) console.log('SMOKE SCRIPT >>>' + script + '<<<');
          const result = await mainWindow.webContents.executeJavaScript(script)
            .catch(e => ({ page, ok: false, err: String(e) }));
          out.push(result);
        }
        console.log('SMOKE ' + JSON.stringify(out));
        app.quit();
      }, 4500);
    });
  }

  // Test hook: VT_SMOKE_WRITE=1 exercises the write paths on a copy of real
  // data: a purchase that must move stock, then a sale that must move it back.
  if (process.env.VT_SMOKE_WRITE) {
    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const script = [
          '(async () => {',
          '  var out = {};',
          '  try {',
          '    var before = await db.inventory.where("code").equals("P-1001").first();',
          '    out.stockBefore = before ? before.stockQuantity : null;',
          '    await navigateTo("purchase-invoices");',
          '    await new Promise(r => setTimeout(r, 500));',
          '    await showNewPurchaseInvoiceForm();',
          '    await new Promise(r => setTimeout(r, 400));',
          '    document.getElementById("pi-supplier-name").value = "test supplier";',
          '    document.getElementById("pi-item-name-0").value = "P-1001";',
          '    document.getElementById("pi-item-qty-0").value = "5";',
          '    document.getElementById("pi-item-price-0").value = "120";',
          '    await savePurchaseInvoice(null);',
          '    await new Promise(r => setTimeout(r, 900));',
          '    var after = await db.inventory.where("code").equals("P-1001").first();',
          '    out.stockAfterPurchase = after ? after.stockQuantity : null;',
          '    out.costAfterPurchase = after ? after.costPrice : null;',
          '    var bal = await db.stock_balances.where("productId").equals(after.id).toArray();',
          '    out.balanceAfterPurchase = bal.length ? bal[0].quantity : null;',
          '    var purchases = await db.purchase_invoices.toArray();',
          '    out.purchases = purchases.length;',
          '    var last = purchases[purchases.length - 1];',
          '    out.lastPurchase = last ? { total: last.total, lines: (last.items || []).length } : null;',
          '    await navigateTo("new-invoice");',
          '    await new Promise(r => setTimeout(r, 700));',
          '    var cust = (await db.customers.toArray())[0];',
          '    document.getElementById("inv-customer").value = String(cust.id);',
          '    document.getElementById("inv-payment").value = "cash";',
          '    invoiceItems.length = 0;',
          '    invoiceItems.push({ productId: after.id, name: "P-1001", qty: 2, price: 150 });',
          '    await saveInvoice();',
          '    await new Promise(r => setTimeout(r, 900));',
          '    var finalProduct = await db.inventory.get(after.id);',
          '    out.stockAfterSale = finalProduct ? finalProduct.stockQuantity : null;',
          '    out.invoices = (await db.invoices.toArray()).length;',
          '    var finalBal = await db.stock_balances.where("productId").equals(after.id).toArray();',
          '    out.balanceAfterSale = finalBal.length ? finalBal[0].quantity : null;',
          '    var stockNow = (await db.inventory.get(after.id)).stockQuantity;',
          '    out.invoicesBeforeOversell = (await db.invoices.toArray()).length;',
          '    await navigateTo("new-invoice");',
          '    await new Promise(r => setTimeout(r, 600));',
          '    document.getElementById("inv-customer").value = String(cust.id);',
          '    document.getElementById("inv-payment").value = "cash";',
          '    invoiceItems.length = 0;',
          '    invoiceItems.push({ productId: after.id, name: "P-1001", qty: stockNow + 100, price: 150 });',
          '    await saveInvoice();',
          '    await new Promise(r => setTimeout(r, 700));',
          '    out.oversellToast = (document.getElementById("toast-container") || {}).innerText || "";',
          '    out.oversellInvoices = (await db.invoices.toArray()).length;',
          '    out.oversellStock = (await db.inventory.get(after.id)).stockQuantity;',
          '    var pid = after.id;',
          '    await navigateTo("inventory");',
          '    await new Promise(r => setTimeout(r, 700));',
          '    await deleteProduct(pid);',
          '    await new Promise(r => setTimeout(r, 300));',
          '    out.blockModal = (document.getElementById("modal-content") || {}).innerText || "";',
          '    await archiveProduct(pid);',
          '    await new Promise(r => setTimeout(r, 600));',
          '    var archived = await db.inventory.get(pid);',
          '    out.archivedFlag = archived ? archived.active : null;',
          '    out.movementsKept = (await db.stock_movements.where("productId").equals(pid).toArray()).length;',
          '    out.invoicesKept = (await db.invoices.toArray()).length;',
          '    out.stillInActiveList = (await activeProducts()).some(function (p) { return Number(p.id) === Number(pid); });',
          '    await navigateTo("new-invoice");',
          '    await new Promise(r => setTimeout(r, 700));',
          '    var opts = Array.prototype.slice.call(document.querySelectorAll("select option"));',
          '    out.pickerOffersArchived = opts.some(function (o) { return o.textContent.indexOf("P-1001") !== -1; });',
          '    await navigateTo("inventory");',
          '    await new Promise(r => setTimeout(r, 500));',
          '    await restoreProduct(pid);',
          '    await new Promise(r => setTimeout(r, 500));',
          '    out.restoredFlag = (await db.inventory.get(pid)).active;',
          '  } catch (e) { out.error = String((e && e.message) || e); }',
          '  return out;',
          '})()'
        ].join('\n');
        const result = await mainWindow.webContents.executeJavaScript(script)
          .catch(e => ({ error: String(e) }));
        console.log('WRITE ' + JSON.stringify(result));
        app.quit();
      }, 4500);
    });
  }

  // Test hook: VT_SMOKE_OPS=1 restores the real JSON backup into an empty
  // install and then runs a stock count on the restored data.
  if (process.env.VT_SMOKE_OPS) {
    const backupFile = process.env.VT_SMOKE_OPS_JSON || '/tmp/real-backup.json';
    const raw = fs.readFileSync(backupFile, 'utf8');
    const literal = JSON.stringify(raw);
    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        const backupsBefore = fs.existsSync(state.paths.backups) ? fs.readdirSync(state.paths.backups).length : 0;
        const script = [
          '(async () => {',
          '  var out = {};',
          '  try {',
          '    out.beforeInvoices = (await db.invoices.toArray()).length;',
          '    out.beforeProducts = (await db.inventory.toArray()).length;',
          '    var payload = JSON.parse(' + literal + ');',
          '    await importAllData(payload);',
          '    await initBusinessSwitcher();',
          '    out.afterRestoreInvoices = (await db.invoices.toArray()).length;',
          '    out.afterRestoreProducts = (await db.inventory.toArray()).length;',
          '    out.afterRestoreSuppliers = (await db.suppliers.toArray()).length;',
          '    var storeName = await db.settings.get("storeName");',
          '    out.storeName = storeName ? storeName.value : null;',
          '    var product = await db.inventory.where("code").equals("P-1001").first();',
          '    out.stockAfterRestore = product ? product.stockQuantity : null;',
          '    await navigateTo("inventory");',
          '    await new Promise(r => setTimeout(r, 700));',
          '    await showStockCountModal();',
          '    await new Promise(r => setTimeout(r, 400));',
          '    var input = document.getElementById("count-" + product.id);',
          '    out.countInputFound = !!input;',
          '    if (input) input.value = String(Number(product.stockQuantity) + 3);',
          '    await saveStockCount();',
          '    await new Promise(r => setTimeout(r, 700));',
          '    var afterCount = await db.inventory.get(product.id);',
          '    out.stockAfterCount = afterCount ? afterCount.stockQuantity : null;',
          '    var moves = await db.stock_movements.where("sourceId").equals(product.id).toArray();',
          '    out.countMovements = moves.filter(function (m) { return m.sourceType === "count"; }).length;',
          '    out.auditEntries = (await db.audit_entries.where("action").equals("stock-count").toArray()).length;',
          '    var bal = await db.stock_balances.where("productId").equals(product.id).toArray();',
          '    out.balanceAfterCount = bal.length ? bal[0].quantity : null;',
          '    await navigateTo("dashboard");',
          '    await new Promise(r => setTimeout(r, 800));',
          '    var text = (document.getElementById("page-content") || {}).innerText || "";',
          '    out.dashboardOk = text.indexOf("\u0645\u0644\u062e\u0635") !== -1;',
          '  } catch (e) { out.error = String((e && e.message) || e); }',
          '  return out;',
          '})()'
        ].join('\n');
        const result = await mainWindow.webContents.executeJavaScript(script)
          .catch(e => ({ error: String(e) }));
        const backupsAfter = fs.existsSync(state.paths.backups) ? fs.readdirSync(state.paths.backups).length : 0;
        console.log('OPS ' + JSON.stringify(Object.assign({ backupsBefore, backupsAfter }, result)));
        app.quit();
      }, 4500);
    });
  }

  // Test hook: VT_TEST_MATRIX=<file> runs the written test matrix in this
  // window and writes one verdict per case to that file.
  if (process.env.VT_TEST_MATRIX) {
    const matrix = require('./test/matrix.cases');
    const onlyArea = process.env.VT_TEST_AREA || '';
    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        await mainWindow.webContents.executeJavaScript(matrix.PREAMBLE).catch(e => console.error('preamble', e));
        const results = [];
        const cases = matrix.CASES.filter(c => !onlyArea || c.area === onlyArea);
        for (const c of cases) {
          const script = '(async () => { try { ' + c.body + ' } catch (e) { return { ok: false, detail: "threw: " + String((e && e.message) || e) }; } })()';
          const r = await mainWindow.webContents.executeJavaScript(script).catch(e => ({ ok: false, detail: 'exec failed: ' + String(e) }));
          results.push({ id: c.id, area: c.area, title: c.title, expected: c.expected, gap: !!c.gap, ok: !!(r && r.ok), actual: (r && r.detail) || '' });
          console.log('CASE ' + c.id + ' ' + (r && r.ok ? 'PASS' : 'FAIL') + ' ' + ((r && r.detail) || ''));
        }
        fs.writeFileSync(process.env.VT_TEST_MATRIX, JSON.stringify(results, null, 2));
        const gaps = results.filter(r => r.gap).length;
        console.log('MATRIX DONE ' + results.filter(r => r.ok).length + '/' + (results.length - gaps) + ' pass, ' + gaps + ' recorded gap');
        app.quit();
      }, 4500);
    });
  }

  // Test hook: VT_EXIT_MS quits after N milliseconds, so a process-level case
  // can start the real app, let it settle, and move on without a timeout kill.
  if (process.env.VT_EXIT_MS) {
    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(() => { try { app.quit(); } catch (e) { } }, Number(process.env.VT_EXIT_MS) || 4000);
    });
  }

  // Test hook: VT_SHOT=<file> renders the window once and writes a PNG, so the
  // real UI can be checked on a machine with no screen.
  if (process.env.VT_SHOT) {
    mainWindow.webContents.once('did-finish-load', () => {
      setTimeout(async () => {
        try {
          if (process.env.VT_SHOT_JS) {
            await mainWindow.webContents.executeJavaScript(process.env.VT_SHOT_JS).catch(err => console.error('shot js', err));
            await new Promise(r => setTimeout(r, 1500));
          }
          if (process.env.VT_SHOT_PAGE) {
            await mainWindow.webContents.executeJavaScript(
              'navigateTo(' + JSON.stringify(process.env.VT_SHOT_PAGE) + ')').catch(() => {});
            await new Promise(r => setTimeout(r, 1500));
          }
          const image = await mainWindow.webContents.capturePage();
          fs.writeFileSync(process.env.VT_SHOT, image.toPNG());
          console.log('SHOT written', process.env.VT_SHOT);
        } catch (err) {
          console.error('SHOT failed', err);
        }
        app.quit();
      }, 4000);
    });
  }
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  // a second copy would fight over the same database file
  app.quit();
} else {
  app.on('second-instance', () => {
    if (mainWindow) {
      if (mainWindow.isMinimized()) mainWindow.restore();
      mainWindow.focus();
    }
  });
  app.whenReady().then(start);
  app.on('activate', () => { if (BrowserWindow.getAllWindows().length === 0 && state) createWindow(); });
  app.on('window-all-closed', () => {
    try { if (state && state.db) { state.db.exec('PRAGMA wal_checkpoint(TRUNCATE)'); state.db.close(); } } catch (e) { /* closing anyway */ }
    if (process.platform !== 'darwin') app.quit();
  });
}

// ------------------------------------------------------------------ data bridge
ipcMain.handle('vt:db', async (event, request) => {
  if (!state) throw new Error('the database is not open');
  return state.dbService.handle(request);
});

// --------------------------------------------------------------------- backups
function jsonFolder() {
  if (backupFolderSetting) return backupFolderSetting;
  return state.paths.backups;
}

ipcMain.handle('vt:backup:list', async () => ({ backups: backup.list(state.paths), folder: state.paths.backups }));
ipcMain.handle('vt:backup:now', async () => {
  try {
    const made = backup.snapshot(state.db, state.paths, 'manual');
    return { success: true, file: made };
  } catch (err) {
    return { success: false, error: err.message };
  }
});
ipcMain.handle('vt:backup:restore', async (event, name) => {
  try {
    const result = backup.restore(state.paths, name, { db: state.db, currentVersion: 5 });
    // the file on disk has changed under the open connection: start again on
    // the restored file rather than keep reading the one that was replaced
    setTimeout(() => { try { app.relaunch(); app.exit(0); } catch (e) { } }, 1200);
    return { success: true, result, restart: true };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// legacy JSON backup channels the current pages still call
ipcMain.handle('save-backup-to-disk', async (event, jsonData) => {
  try {
    const folder = jsonFolder();
    if (!fs.existsSync(folder)) fs.mkdirSync(folder, { recursive: true });
    const free = backup.freeBytes(folder);
    if (free !== null && free < 8 * 1024 * 1024) {
      return { success: false, error: 'لا توجد مساحة كافية على القرص لحفظ نسخة JSON' };
    }
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    const filepath = path.join(folder, 'vision-tv-backup_' + stamp + '.json');
    const parsed = JSON.parse(jsonData);
    parsed._backupMeta = { timestamp: new Date().toISOString(), source: 'sqlite', schemaVersion: 5 };
    fs.writeFileSync(filepath, JSON.stringify(parsed, null, 2), 'utf8');
    return { success: true, path: filepath, time: stamp };
  } catch (err) {
    return { success: false, error: err.message };
  }
});
ipcMain.handle('list-backups', async () => {
  try {
    const folder = jsonFolder();
    if (!fs.existsSync(folder)) fs.mkdirSync(folder, { recursive: true });
    const files = fs.readdirSync(folder).filter(f => f.endsWith('.json')).sort().reverse();
    return { success: true, files: files.map(f => ({ name: f, path: path.join(folder, f), size: fs.statSync(path.join(folder, f)).size })) };
  } catch (err) {
    return { success: false, error: err.message, files: [] };
  }
});
ipcMain.handle('restore-backup-from-disk', async (event, filename) => {
  try {
    const filepath = path.join(jsonFolder(), path.basename(filename));
    return { success: true, data: fs.readFileSync(filepath, 'utf8') };
  } catch (err) {
    return { success: false, error: err.message };
  }
});
ipcMain.handle('select-backup-folder', async () => {
  const result = await dialog.showOpenDialog({ properties: ['openDirectory', 'createDirectory'] });
  return result.canceled ? null : result.filePaths[0];
});
ipcMain.handle('get-backup-folder', async () => jsonFolder());
ipcMain.handle('set-backup-folder', async (event, folderPath) => {
  backupFolderSetting = folderPath || null;
  return true;
});

// ----------------------------------------------------------------------- excel
function sanitizeSheetName(name) {
  const cleaned = String(name || 'Sheet').replace(/[:\\/?*[\]]/g, ' ').trim() || 'Sheet';
  return cleaned.slice(0, 31);
}
function safeDefaultPath(defaultName) {
  const stamp = new Date().toISOString().slice(0, 10);
  let fileName = 'VisionTV_Report_' + stamp + '.xlsx';
  const given = path.basename(String(defaultName || ''));
  if (given && !/[^\x00-\x7F]/.test(given) && !/[<>:"/\\|?*]/.test(given)) {
    fileName = /\.xlsx$/i.test(given) ? given : given + '.xlsx';
  }
  return path.join(app.getPath('documents'), fileName);
}

ipcMain.handle('export-excel-workbook', async (event, payload) => {
  try {
    // the bundled copy, not an npm package: the packaged app has no node_modules
    const XLSX = require('./assets/libs/xlsx.full.min.js');
    const wb = XLSX.utils.book_new();
    const sheets = (payload && payload.sheets) || [];
    if (!sheets.length) return { success: false, error: 'لا توجد صفحات للتصدير' };
    const used = {};
    sheets.forEach((sheet, idx) => {
      const ws = XLSX.utils.aoa_to_sheet(sheet.rows || []);
      ws['!dir'] = 'rtl';
      if (sheet.cols) ws['!cols'] = sheet.cols;
      const base = sanitizeSheetName(sheet.name || ('Sheet' + (idx + 1)));
      let unique = base, n = 2;
      while (used[unique]) { unique = (base.slice(0, 28) + '_' + n).slice(0, 31); n += 1; }
      used[unique] = true;
      XLSX.utils.book_append_sheet(wb, ws, unique);
    });
    const buffer = XLSX.write(wb, { type: 'buffer', bookType: 'xlsx' });
    const result = await dialog.showSaveDialog({
      title: 'حفظ تقرير Excel',
      defaultPath: safeDefaultPath(payload && payload.defaultName),
      filters: [{ name: 'Excel Files', extensions: ['xlsx'] }]
    });
    if (result.canceled || !result.filePath) return { success: false, canceled: true };
    let outPath = result.filePath;
    if (!/\.xlsx$/i.test(outPath)) outPath += '.xlsx';
    fs.writeFileSync(outPath, buffer);
    return { success: true, path: outPath };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

ipcMain.handle('save-excel-file', async (event, base64OrBuffer, defaultName) => {
  try {
    const result = await dialog.showSaveDialog({
      title: 'حفظ تقرير Excel',
      defaultPath: safeDefaultPath(defaultName),
      filters: [{ name: 'Excel Files', extensions: ['xlsx'] }]
    });
    if (result.canceled || !result.filePath) return { success: false, canceled: true };
    let outPath = result.filePath;
    if (!/\.xlsx$/i.test(outPath)) outPath += '.xlsx';
    const buffer = typeof base64OrBuffer === 'string' ? Buffer.from(base64OrBuffer, 'base64') : Buffer.from(base64OrBuffer);
    fs.writeFileSync(outPath, buffer);
    return { success: true, path: outPath };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// -------------------------------------------------------------- workbook import
const importer = require('./src/import/importIntoDatabase');
const driver = require('./src/db/sqliteDriver');

ipcMain.handle('vt:import:pick', async () => {
  const result = await dialog.showOpenDialog({
    title: 'اختر ملفات الفواتير',
    properties: ['openFile', 'multiSelections'],
    filters: [{ name: 'Excel', extensions: ['xlsx', 'xls'] }]
  });
  if (result.canceled || !result.filePaths.length) return { canceled: true };
  return { paths: result.filePaths };
});

// what the files hold, before anything is written
ipcMain.handle('vt:import:preview', async (event, filePaths) => {
  try {
    const read = importer.readFiles(filePaths || []);
    return {
      success: true,
      files: read.files,
      references: read.refReport,
      invoices: read.invoices.map(doc => ({
        file: doc.sourceFile,
        sheet: doc.sourceSheet,
        invoiceNumber: doc.invoiceNumber,
        date: doc.date,
        party: doc.party ? doc.party.kind + ' — ' + doc.party.name : null,
        lines: doc.lineCount,
        pages: doc.pages || 1,
        computedTotal: doc.computedTotal,
        typedTotal: doc.typedTotal,
        expectedTotal: doc.expectedTotal,
        discount: doc.discount || 0,
        categories: doc.categories,
        warnings: doc.warnings,
        sample: doc.lines.slice(0, 5).map(l => ({ lineNo: l.lineNo, name: l.name, qty: l.qty, unitPrice: l.unitPrice, total: l.lineTotal, category: l.category }))
      }))
    };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// the import itself: one transaction, and a file cannot land twice
ipcMain.handle('vt:import:commit', async (event, filePaths) => {
  if (!state || !state.db) return { success: false, error: 'قاعدة البيانات غير مفتوحة' };
  try {
    const read = importer.readFiles(filePaths || []);
    const businessId = Number((driver.get(state.db, "SELECT value FROM settings WHERE key = 'activeBusinessId'") || {}).value || 1);
    const now = new Date().toISOString();
    let result;
    driver.transaction(state.db, () => {
      result = importer.writeDocuments(state.db, businessId, read.invoices, read.files, now);
    });
    return { success: true, imported: result.imported, skipped: result.skipped, refused: result.refused };
  } catch (err) {
    return { success: false, error: err.message };
  }
});

// ------------------------------------------------------------------ sync (out)
ipcMain.handle('vt:sync:post', async (event, { url, token, payload, timeoutMs }) => {
  return new Promise(resolve => {
    let parsed;
    try { parsed = new URL(url); } catch (e) { return resolve({ ok: false, error: 'عنوان غير صالح' }); }
    if (parsed.protocol !== 'https:') return resolve({ ok: false, error: 'يجب أن يكون العنوان https' });
    const body = JSON.stringify(payload || {});
    const req = https.request({
      hostname: parsed.hostname,
      path: parsed.pathname + parsed.search,
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(body),
        'X-Sync-Token': token || ''
      },
      timeout: timeoutMs || 15000
    }, res => {
      let data = '';
      res.on('data', chunk => { data += chunk; });
      res.on('end', () => resolve({ ok: res.statusCode >= 200 && res.statusCode < 300, status: res.statusCode, body: data.slice(0, 2000) }));
    });
    req.on('timeout', () => { req.destroy(); resolve({ ok: false, error: 'انتهت مدة الاتصال' }); });
    req.on('error', err => resolve({ ok: false, error: err.message }));
    req.write(body);
    req.end();
  });
});

ipcMain.handle('vt:app:info', async () => ({
  version: app.getVersion(),
  electron: process.versions.electron,
  node: process.versions.node,
  paths: state ? state.paths : null,
  schemaVersion: state ? state.version : null,
  counts: state ? state.counts : null,
  warnings: state ? state.warnings : []
}));

ipcMain.handle('vt:app:open-folder', async (event, which) => {
  if (!state) return { success: false };
  const target = which === 'backups' ? state.paths.backups : state.paths.dir;
  await shell.openPath(target);
  return { success: true, path: target };
});
