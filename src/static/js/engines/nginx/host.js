// nginx на сервере Linux-симулятора (пакет Ubuntu, nginx 1.24): конфиги читает root, файлы
// сайта — www-data; имена — localhost, имя сервера и /etc/hosts; журналы — как в Ubuntu
// (/var/log/nginx, время MSK); приложение — через учебную сеть (engines/linux/network.js).

import { advanceClock, mskDate, now } from '../linux/clock.js';
import { APT } from '../linux/apt.js';
import { FsError } from '../linux/fs.js';
import { LOCAL, httpRequest } from '../linux/network.js';
import { systemState } from '../linux/system.js';
import { ConfError, logFilesError, parseConfig } from './config.js';
import { respond } from './http.js';

export const SERVER = 'nginx/1.24.0 (Ubuntu)';
export const CONF = '/etc/nginx/nginx.conf';
export const EMPTY = { v: 1, servers: [], upstreams: {}, types: {} };

const pad = (n) => String(n).padStart(2, '0');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Строка журнала nginx: «2026/11/29 13:05:05 [emerg] 2230#2230: текст». */
export function stamp(level, pid, text, ms = now()) {
  const d = mskDate(ms);
  return `${d.getUTCFullYear()}/${pad(d.getUTCMonth() + 1)}/${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} [${level}] ${pid}#${pid}: ${text}`;
}

const isoTime = (ms = now()) => `${mskDate(ms).toISOString().slice(0, 19)}+03:00`;

const accessTime = (ms = now()) => {
  const d = mskDate(ms);
  return `${pad(d.getUTCDate())}/${MONTHS[d.getUTCMonth()]}/${d.getUTCFullYear()}:${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())} +0300`;
};

/** Чтение конфигов от root: текст | null | {dir} | {denied}. */
export function configReader(fs) {
  return {
    read: (path) => fs.as('root', () => {
      try {
        if (fs.lookup(path).type === 'dir') return { dir: true };
        return fs.readFile(path);
      } catch (e) {
        if (!(e instanceof FsError)) throw e;
        return e.code === 'EACCES' ? { denied: true } : null;
      }
    }),
    list: (dir) => fs.as('root', () => {
      try {
        return fs.list(dir).map(([name]) => name);
      } catch (e) {
        if (!(e instanceof FsError)) throw e;
        return null;
      }
    }),
  };
}

/** Имя → IP: localhost, имя сервера, адреса, /etc/hosts. */
export function hostResolver(fs) {
  return (name) => {
    if (LOCAL.has(name)) return LOCAL.get(name);
    if (/^\d+\.\d+\.\d+\.\d+$/.test(name)) return name;
    const hosts = fs.as('root', () => {
      try {
        return fs.readFile('/etc/hosts');
      } catch (e) {
        return '';
      }
    });
    for (const line of hosts.split('\n')) {
      const [ip, ...names] = line.replace(/#.*/, '').trim().split(/\s+/);
      if (ip && names.includes(name)) return ip;
    }
    return null;
  };
}

// nginx.conf из прошлых версий тренажёра (без events) — в сохранённых песочницах
const OLD_CONF = 'user www-data;\nworker_processes auto;\n\nhttp {\n    include /etc/nginx/sites-enabled/*;\n}\n';

/**
 * Песочница прошлых версий: старый учебный nginx.conf (его не правили) — настоящим из пакета,
 * иначе nginx его не примет; папка журналов /var/log/nginx — как после установки пакета.
 */
function upgradeOldConf(fs) {
  fs.as('root', () => {
    try {
      if (fs.exists('/usr/sbin/nginx') && !fs.exists('/var/log/nginx')) fs.mkdirAs('/var/log/nginx', 'root');
      if (fs.readFile(CONF) !== OLD_CONF) return;
      fs.writeFile(CONF, APT.nginx.files[CONF]);
      for (const [path, text] of Object.entries(APT.nginx.files)) {
        if (path.startsWith('/etc/nginx/') && !fs.exists(path)) fs.writeFile(path, text);
      }
    } catch (e) {
      if (!(e instanceof FsError)) throw e;
    }
  });
}

/**
 * Проверка конфигов, как nginx -t: {ok, model, files, warnings, error, syntaxOk}. error — ConfError;
 * syntaxOk — разбор прошёл, но журнал не открыть (nginx -t пишет «syntax is ok», потом ошибку).
 * root: false — запуск не от root (предупреждение про user).
 */
export function check(fs, { root = true, conf = CONF } = {}) {
  upgradeOldConf(fs);
  const warnings = [];
  try {
    const result = parseConfig({ ...configReader(fs), resolve: hostResolver(fs), root, conf, warnings });
    const logs = logFilesError(result.model, (dir) => fs.as('root', () => {
      try {
        return fs.lookup(dir).type === 'dir';
      } catch (e) {
        if (e instanceof FsError) return false;
        throw e;
      }
    }));
    // журналы открываются раньше, чем создаётся разделяемая память зон limit_req
    const late = logs ?? result.lateError;
    if (late) return { ok: false, syntaxOk: true, error: late, warnings, files: result.files };
    return { ok: true, ...result };
  } catch (e) {
    if (!(e instanceof ConfError)) throw e;
    return { ok: false, error: e, warnings, files: [] };
  }
}

/** Порты из модели — поле listen процесса nginx (для ss и curl). */
export function listenOf(model) {
  return [...new Set(model.servers.flatMap((server) => server.listen.map((item) => (item.port === null ? item.host : `${item.host}:${item.port}`))))];
}

/** Файл сайта глазами www-data: {type, size, mtime, text} | {type, error} | {error}. */
function fileInfo(fs, path) {
  return fs.as('www-data', () => {
    let node;
    try {
      node = fs.lookup(path);
    } catch (e) {
      if (!(e instanceof FsError)) throw e;
      return { error: e.code === 'EACCES' ? 'EACCES' : 'ENOENT' };
    }
    if (node.type === 'dir') return { type: 'dir' };
    try {
      return { type: 'file', size: node.size, mtime: node.mtime, text: fs.readFile(path) };
    } catch (e) {
      if (!(e instanceof FsError)) throw e;
      return { type: 'file', error: e.code === 'EACCES' ? 'EACCES' : 'ENOENT' };
    }
  });
}

function append(fs, path, line) {
  fs.as('root', () => {
    try {
      fs.mkdirAs('/var/log/nginx', 'root');
      fs.writeFile(path, `${line}\n`, { append: true });
    } catch (e) {
      if (!(e instanceof FsError)) throw e;
    }
  });
}

/** Адрес апстрима («127.0.0.1:8000», «unix:/run/gunicorn.sock:», «app») → цель для учебной сети. */
function upstreamTarget(fs, address) {
  if (address.startsWith('unix:')) return { unix: address.slice(5).replace(/:$/, '') };
  const match = /^(\[[^\]]+\]|[^:]+)(?::(\d+))?$/.exec(address);
  const host = match?.[1] ?? address;
  return { host, ip: hostResolver(fs)(host.replace(/^\[|\]$/g, '')) ?? host, port: Number(match?.[2] ?? 80) };
}

/** Ответ nginx сервера (master — его главный процесс со снимком конфига). */
export function hostRespond(fs, master, request) {
  if (master.nginx?.v !== 1) {
    // снимок из старой версии тренажёра — перечитать конфиги
    const result = check(fs);
    master.nginx = result.ok ? result.model : EMPTY;
  }
  const state = systemState(fs);
  const worker = state.procs.find((proc) => proc.unit === 'nginx' && proc.worker) ?? master;
  state.nginxConnections = (state.nginxConnections ?? 0) + 1;
  const connection = state.nginxConnections;
  return respond(master.nginx, request, {
    server: SERVER,
    version: '1.24.0',
    hostname: 'server',
    now,
    advance: advanceClock,
    file: (path) => fileInfo(fs, path),
    upstream: (address, req) => {
      const target = upstreamTarget(fs, address);
      const answer = httpRequest(fs, target, { ...req, hostHeader: req.headers.Host, viaProxy: true });
      if (!answer.error) return answer;
      if (target.unix) {
        const exists = fs.as('root', () => fs.exists(target.unix));
        return { error: exists ? 'refused' : 'nosocket' };
      }
      return { error: 'refused' };
    },
    timeLocal: () => accessTime(),
    timeIso: () => isoTime(),
    connection,
    pid: worker.pid,
    peers: (state.nginxPeers ??= {}),
    zones: (state.nginxZones ??= {}),
    accessLog: (path, line) => append(fs, path, line),
    errorLog: (text, fields, path) => append(fs, path, stamp('error', worker.pid, `*${connection} ${text}, client: ${fields.client}, server: ${fields.server}, request: "${fields.request}"${fields.upstream ? `, upstream: "${fields.upstream}"` : ''}${fields.host ? `, host: "${fields.host}"` : ''}`)),
    next: (name) => {
      state.nginxRoundRobin ??= {};
      const n = state.nginxRoundRobin[name] ?? 0;
      state.nginxRoundRobin[name] = n + 1;
      return n;
    },
  });
}
