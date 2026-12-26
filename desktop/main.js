// Операторская Tarvuz как программа для Windows: окно без адресной строки, которое открывает операторскую со своего сервера.
// Адрес сервера можно поменять без пересборки: файл server.txt рядом с программой (одна строка, https://...).
const { app, BrowserWindow, Menu, shell } = require('electron');
const fs = require('fs');
const path = require('path');

const DEFAULT_URL = 'https://test.tarvuztaxi.uz/operator/';

function serverUrl() {
  const near = path.dirname(process.env.PORTABLE_EXECUTABLE_FILE || app.getPath('exe'));
  for (const file of [path.join(near, 'server.txt'), path.join(app.getPath('userData'), 'server.txt')]) {
    try {
      const u = fs.readFileSync(file, 'utf8').trim();
      if (/^https:\/\/[^\s]+$/.test(u)) return u;
    } catch {
      /* файла нет: берём адрес по умолчанию */
    }
  }
  return DEFAULT_URL;
}

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', () => {
    const w = BrowserWindow.getAllWindows()[0];
    if (w) {
      if (w.isMinimized()) w.restore();
      w.focus();
    }
  });

  app.whenReady().then(() => {
    const url = serverUrl();
    const origin = new URL(url).origin;
    const win = new BrowserWindow({
      width: 1440, height: 900, minWidth: 1100, minHeight: 700, title: 'Tarvuz · Операторская', backgroundColor: '#EEF2EF', autoHideMenuBar: true,
      webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    win.maximize();
    Menu.setApplicationMenu(
      Menu.buildFromTemplate([
        {
          label: 'Tarvuz',
          submenu: [
            { label: 'Обновить', accelerator: 'F5', click: () => win.loadURL(url) },
            { label: 'Во весь экран', accelerator: 'F11', click: () => win.setFullScreen(!win.isFullScreen()) },
            { label: 'Крупнее', accelerator: 'CommandOrControl+=', role: 'zoomIn' },
            { label: 'Мельче', accelerator: 'CommandOrControl+-', role: 'zoomOut' },
            { label: 'Обычный размер', accelerator: 'CommandOrControl+0', role: 'resetZoom' },
            { type: 'separator' },
            { label: 'Выход', role: 'quit' },
          ],
        },
        { label: 'Правка', submenu: [{ role: 'undo' }, { role: 'redo' }, { type: 'separator' }, { role: 'cut' }, { role: 'copy' }, { role: 'paste' }, { role: 'selectAll' }] },
      ]),
    );
    // Внутри программы открывается только свой сервер; любая другая ссылка уходит в обычный браузер.
    // Правило одно для всех окон программы: и для главного, и для окон, вынесенных из него на второй монитор
    // («Положение экипажей», «Трекинг экипажа» и другие), и для окон, открытых уже из них.
    const mine = (to) => to === origin || to.startsWith(origin + '/');
    /** Чужая ссылка открывается в обычном браузере, и только если это адрес сайта (не файл и не команда другой программе). */
    const outside = (to) => {
      if (/^https?:\/\//i.test(to)) shell.openExternal(to);
    };
    const guard = (contents) => {
      contents.setWindowOpenHandler(({ url: to }) => {
        if (mine(to)) {
          return {
            action: 'allow',
            overrideBrowserWindowOptions: { autoHideMenuBar: true, backgroundColor: '#EEF2EF', minWidth: 520, minHeight: 360, webPreferences: { contextIsolation: true, nodeIntegration: false, sandbox: true } },
          };
        }
        outside(to);
        return { action: 'deny' };
      });
      contents.on('will-navigate', (e, to) => {
        if (!mine(to) && !to.startsWith('file:')) {
          e.preventDefault();
          outside(to);
        }
      });
    };
    guard(win.webContents);
    app.on('web-contents-created', (_e, contents) => guard(contents));
    // нет связи с сервером: показываем понятную страницу и пробуем снова каждые 5 секунд
    let retry = null;
    win.webContents.on('did-fail-load', (_e, code, _desc, _url, isMainFrame) => {
      if (!isMainFrame || code === -3) return;
      win.loadFile(path.join(__dirname, 'offline.html'));
      clearTimeout(retry);
      retry = setTimeout(() => win.loadURL(url), 5000);
    });
    win.on('closed', () => {
      clearTimeout(retry);
      // главное окно закрыли: вынесенные окна закрываются вместе с ним, программа не остаётся висеть
      for (const w of BrowserWindow.getAllWindows()) w.close();
    });
    win.loadURL(url);
  });

  app.on('window-all-closed', () => app.quit());
}
