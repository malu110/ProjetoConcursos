// db.js — IndexedDB local (sem servidor, sem login). A chave de API fica fora do backup.
const DB_NAME = 'ConcursoFocoDB';
const DB_VERSION = 1;
const STORES = ['concursos', 'items', 'cache', 'settings', 'logs'];

const DEFAULT_MODEL = 'gemini-3.5-flash-lite';

function uid(prefix = 'id') {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

function todayKey(offsetDays = 0) {
  const d = new Date();
  d.setHours(0, 0, 0, 0);
  d.setDate(d.getDate() + offsetDays);
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

function daysBetween(aKey, bKey) {
  const a = new Date(aKey + 'T00:00:00');
  const b = new Date(bKey + 'T00:00:00');
  return Math.round((b - a) / 86400000);
}

class LocalDB {
  constructor() {
    this.db = null;
  }

  open() {
    if (this.db) return Promise.resolve(this.db);
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = (e) => {
        const db = e.target.result;
        if (!db.objectStoreNames.contains('concursos')) {
          db.createObjectStore('concursos', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('items')) {
          const s = db.createObjectStore('items', { keyPath: 'id' });
          s.createIndex('concursoId', 'concursoId', { unique: false });
        }
        if (!db.objectStoreNames.contains('cache')) {
          db.createObjectStore('cache', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('settings')) {
          db.createObjectStore('settings', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('logs')) {
          db.createObjectStore('logs', { keyPath: 'id' });
        }
      };
      req.onsuccess = () => {
        this.db = req.result;
        resolve(this.db);
      };
      req.onerror = () => reject(req.error);
    });
  }

  async _tx(store, mode, fn) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(store, mode);
      const os = tx.objectStore(store);
      const req = fn(os);
      tx.oncomplete = () => resolve(req && 'result' in req ? req.result : undefined);
      tx.onerror = () => reject(tx.error || (req && req.error));
    });
  }

  getAll(store) {
    return this._tx(store, 'readonly', (os) => os.getAll());
  }

  get(store, key) {
    return this._tx(store, 'readonly', (os) => os.get(key));
  }

  put(store, value) {
    return this._tx(store, 'readwrite', (os) => os.put(value));
  }

  delete(store, key) {
    return this._tx(store, 'readwrite', (os) => os.delete(key));
  }

  clear(store) {
    return this._tx(store, 'readwrite', (os) => os.clear());
  }

  async getItemsByConcurso(concursoId) {
    const db = await this.open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('items', 'readonly');
      const idx = tx.objectStore('items').index('concursoId');
      const req = idx.getAll(concursoId);
      req.onsuccess = () => resolve(req.result || []);
      req.onerror = () => reject(req.error);
    });
  }

  async getSetting(key, fallback = null) {
    const row = await this.get('settings', key);
    return row ? row.value : fallback;
  }

  async setSetting(key, value) {
    return this.put('settings', { key, value });
  }

  async exportBackup() {
    const [concursos, items, cache, logs, settings] = await Promise.all([
      this.getAll('concursos'),
      this.getAll('items'),
      this.getAll('cache'),
      this.getAll('logs'),
      this.getAll('settings')
    ]);
    // Nunca inclui a chave de API no backup
    const safeSettings = settings.filter((s) => s.key !== 'geminiApiKey');
    const now = new Date().toISOString();
    await this.setSetting('lastBackupAt', now);
    return {
      app: 'ConcursoFoco',
      version: 1,
      exportedAt: now,
      concursos,
      items,
      cache,
      logs,
      settings: safeSettings
    };
  }

  async importBackup(data) {
    if (!data || typeof data !== 'object' || !Array.isArray(data.concursos) || !Array.isArray(data.items)) {
      throw new Error('Arquivo de backup inválido ou incompleto.');
    }
    const existingApiKey = await this.getSetting('geminiApiKey', '');
    for (const c of data.concursos) {
      if (c && c.id) await this.put('concursos', c);
    }
    for (const it of data.items) {
      if (it && it.id && it.concursoId) await this.put('items', it);
    }
    if (Array.isArray(data.cache)) {
      for (const ch of data.cache) {
        if (ch && ch.key) await this.put('cache', ch);
      }
    }
    if (Array.isArray(data.logs)) {
      for (const lg of data.logs) {
        if (lg && lg.id) await this.put('logs', lg);
      }
    }
    if (Array.isArray(data.settings)) {
      for (const st of data.settings) {
        if (st && st.key && st.key !== 'geminiApiKey') await this.put('settings', st);
      }
    }
    if (existingApiKey) {
      await this.setSetting('geminiApiKey', existingApiKey);
    }
  }
}

window.db = new LocalDB();
window.uid = uid;
window.todayKey = todayKey;
window.daysBetween = daysBetween;
window.DEFAULT_MODEL = DEFAULT_MODEL;
