/**
 * preload.js - the whole surface the window is allowed to see.
 *
 * Two groups: the data bridge (one channel, so a new query never needs a new
 * entry here) and the file actions. Nothing else from Node or Electron is
 * exposed, and there is no way to reach the file system from the window.
 */
'use strict';
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('electronAPI', {
  // ---- data
  vtDb: request => ipcRenderer.invoke('vt:db', request),
  appInfo: () => ipcRenderer.invoke('vt:app:info'),
  openFolder: which => ipcRenderer.invoke('vt:app:open-folder', which),

  // ---- backups
  listDatabaseBackups: () => ipcRenderer.invoke('vt:backup:list'),
  backupNow: () => ipcRenderer.invoke('vt:backup:now'),
  restoreDatabaseBackup: name => ipcRenderer.invoke('vt:backup:restore', name),

  // ---- the JSON backup the current pages still use
  saveBackupToDisk: jsonData => ipcRenderer.invoke('save-backup-to-disk', jsonData),
  listBackups: () => ipcRenderer.invoke('list-backups'),
  restoreBackupFromDisk: filename => ipcRenderer.invoke('restore-backup-from-disk', filename),
  selectBackupFolder: () => ipcRenderer.invoke('select-backup-folder'),
  getBackupFolder: () => ipcRenderer.invoke('get-backup-folder'),
  setBackupFolder: folderPath => ipcRenderer.invoke('set-backup-folder', folderPath),

  // ---- excel
  exportExcelWorkbook: payload => ipcRenderer.invoke('export-excel-workbook', payload),
  saveExcelFile: (base64, defaultName) => ipcRenderer.invoke('save-excel-file', base64, defaultName),

  // ---- invoice import
  pickWorkbooks: () => ipcRenderer.invoke('vt:import:pick'),
  previewImport: paths => ipcRenderer.invoke('vt:import:preview', paths),
  commitImport: paths => ipcRenderer.invoke('vt:import:commit', paths),

  // ---- sync
  syncPost: request => ipcRenderer.invoke('vt:sync:post', request),

  // ---- notices from main (warnings raised during start)
  onNotice: handler => ipcRenderer.on('vt:notice', (event, payload) => handler(payload)),

  getPlatform: () => process.platform
});
