// nginx в контейнере (образы nginx:1.27, nginx:1.27-alpine) на общем учебном движке
// (engines/nginx): конфиги контейнера, имена соседей по сети в proxy_pass, журналы в
// docker logs (время UTC), команда nginx внутри (-t, -T, -s reload). Вывод — как у 1.27.5:
// предупреждения и ошибки дважды — со временем (error.log → stderr) и «nginx: [emerg] …».

import { advanceClock, now } from '../linux/clock.js';
import { FsError } from '../linux/fs.js';
import { ConfError, logFilesError, parseConfig } from '../nginx/config.js';
import { respond } from '../nginx/http.js';
import { configReader } from '../nginx/host.js';
import { resolve } from './dns.js';
import { utcParts } from './format.js';
import { dockerState, withContainerFs } from './state.js';

export const SERVER = 'nginx/1.27.5';
const CONF = '/etc/nginx/nginx.conf';
const EMPTY = { v: 1, servers: [], upstreams: {}, types: {} };

export const nginxTime = (ms = now()) => {
  const p = utcParts(ms);
  return `${p.year}/${p.month}/${p.day} ${p.time}`;
};

const accessTime = (ms = now()) => {
  const p = utcParts(ms);
  return `${p.day}/${p.monthName}/${p.year}:${p.time} +0000`;
};

/** Проверка конфигов контейнера: {ok, model, files, warnings, error}. */
export function checkContainer(hostFs, container, { conf = CONF } = {}) {
  const state = dockerState(hostFs);
  const warnings = [];
  const names = (name) => (name === 'localhost' ? '127.0.0.1' : resolve(state, container, name)?.ip ?? null);
  return withContainerFs(hostFs, container, (fs) => {
    try {
      const result = parseConfig({ ...configReader(fs), resolve: names, conf, warnings });
      // /var/log/nginx в образе есть всегда (access.log и error.log — ссылки на stdout и stderr)
      const logs = logFilesError(result.model, (dir) => dir === '/var/log/nginx' || fs.as('root', () => fs.exists(dir)));
      // журналы открываются раньше, чем создаётся разделяемая память зон limit_req
      const late = logs ?? result.lateError;
      if (late) return { ok: false, syntaxOk: true, error: late, warnings, files: result.files };
      return { ok: true, ...result };
    } catch (e) {
      if (!(e instanceof ConfError)) throw e;
      return { ok: false, error: e, warnings, files: [] };
    }
  });
}

/** Сообщение nginx 1.27 в терминал: со временем и с префиксом nginx: (кроме notice). */
export function messageLines(level, pid, text, time = now()) {
  const stamped = `${nginxTime(time)} [${level}] ${pid}#${pid}: ${text}`;
  return level === 'notice' ? [stamped] : [stamped, `nginx: [${level}] ${text}`];
}

/** Файл глазами пользователя nginx (воркеры). */
function fileInfo(fs, path) {
  return fs.as('nginx', () => {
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

function appendFile(fs, path, line) {
  fs.as('root', () => {
    try {
      fs.writeFile(path, `${line}\n`, { append: true });
    } catch (e) {
      if (!(e instanceof FsError)) throw e;
    }
  });
}

/** Ответ nginx из контейнера; proxy(url, request) — запрос к соседу по сети (networks.js). */
export function nginxAnswer(hostFs, container, request, proxy = null) {
  if (container.nginx?.v !== 1) {
    const checked = checkContainer(hostFs, container);
    container.nginx = checked.ok ? checked.model : EMPTY;
  }
  const state = dockerState(hostFs);
  state.nginxConnections = (state.nginxConnections ?? 0) + 1;
  const connection = state.nginxConnections;
  const worker = container.procs.find((proc) => proc.pid !== 1)?.pid ?? 29;
  const port = Number(request.port);
  const host = request.hostHeader ?? `localhost${request.hostPort && Number(request.hostPort) !== 80 ? `:${request.hostPort}` : ''}`;
  return withContainerFs(hostFs, container, (fs) => respond(container.nginx, {
    method: request.method, uri: request.path, host, port, ip: '172.17.0.2',
    client: request.client ?? '172.17.0.1', body: request.body ?? null, headers: request.headers ?? {},
  }, {
    server: SERVER,
    version: '1.27.5',
    hostname: container.id.slice(0, 12),
    now,
    advance: advanceClock,
    file: (path) => fileInfo(fs, path),
    upstream: (address, req) => {
      if (!proxy) return { error: 'refused' };
      const answer = proxy(`http://${address}`, { ...request, ...req });
      return answer.error ? { error: 'refused' } : answer;
    },
    timeLocal: () => accessTime(),
    timeIso: () => `${new Date(now()).toISOString().slice(0, 19)}+00:00`,
    connection,
    pid: worker,
    peers: (container.nginxPeers ??= {}),
    zones: (container.nginxZones ??= {}),
    // в образе access.log и error.log — ссылки на stdout и stderr: строки уходят в docker logs
    accessLog: (path, line) => {
      if (path === '/var/log/nginx/access.log') container.logs.push({ t: now(), err: false, text: line });
      else appendFile(fs, path, line);
    },
    errorLog: (text, fields, path) => (path !== '/var/log/nginx/error.log'
      ? appendFile(fs, path, `${nginxTime()} [error] ${worker}#${worker}: *${connection} ${text}, client: ${fields.client}, server: ${fields.server}, request: "${fields.request}"${fields.upstream ? `, upstream: "${fields.upstream}"` : ''}${fields.host ? `, host: "${fields.host}"` : ''}`)
      : container.logs.push({
      t: now(), err: true,
      text: `${nginxTime()} [error] ${worker}#${worker}: *${connection} ${text}, client: ${fields.client}, server: ${fields.server}, request: "${fields.request}"${fields.upstream ? `, upstream: "${fields.upstream}"` : ''}${fields.host ? `, host: "${fields.host}"` : ''}`,
    })),
  }));
}

/** Перечитать конфиги работающего nginx (nginx -s reload, kill -HUP 1): журнал как у 1.27. */
function reconfigure(container, model, signaller) {
  const t = nginxTime();
  const log = (text) => container.logs.push({ t: now(), err: true, text: `${t} [notice] ${text}` });
  container.nginx = model;
  log(`1#1: signal 1 (SIGHUP) received from ${signaller}, reconfiguring`);
  log('1#1: reconfiguring');
  log('1#1: using the "epoll" event method');
  log('1#1: start worker processes');
  const old = container.procs.filter((proc) => proc.pid !== 1);
  const base = Math.max(...container.procs.map((proc) => proc.pid)) + 2;
  const fresh = old.map((proc, k) => ({ ...proc, pid: base + k }));
  for (const proc of fresh) log(`1#1: start worker process ${proc.pid}`);
  for (const proc of old) {
    log(`${proc.pid}#${proc.pid}: gracefully shutting down`);
    log(`${proc.pid}#${proc.pid}: exiting`);
    log(`${proc.pid}#${proc.pid}: exit`);
  }
  container.procs = [container.procs[0], ...fresh];
}

const SIGNALS = { stop: 15, quit: 3, reopen: 10, reload: 1 };

/** Команда nginx внутри контейнера: -t, -T, -q, -s reload, -v. */
export const nginxCommand = {
  help: `nginx — веб-сервер в контейнере (nginx 1.27).
  nginx -t            проверить конфиги
  nginx -T            проверить и показать все конфиги
  nginx -s reload     перечитать конфиги без перезапуска контейнера
  nginx -v            версия`,
  run({ sh, args }) {
    const hostFs = sh.machine.hostFs;
    const container = dockerState(hostFs).containers.find((c) => c.id === sh.machine.container);
    const opts = {};
    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i];
      if (!arg.startsWith('-')) return { err: `nginx: invalid option: "${arg}"\n`, code: 1 };
      for (let k = 1; k < arg.length; k += 1) {
        const ch = arg[k];
        if ('?hvVtTq'.includes(ch)) opts[ch] = true;
        else if (ch === 's' || ch === 'c' || ch === 'g' || ch === 'p' || ch === 'e') {
          const value = arg.slice(k + 1) || args[(i += 1)];
          if (value === undefined) return { err: `nginx: option "-${ch}" requires ${ch === 's' ? 'signal name' : 'parameter'}\n`, code: 1 };
          if (ch === 's' && !(value in SIGNALS)) return { err: `nginx: invalid option: "-s ${value}"\n`, code: 1 };
          if (ch === 's') opts.signal = value;
          break;
        } else return { err: `nginx: invalid option: "${ch}"\n`, code: 1 };
      }
    }
    if (opts.v || opts.V || opts.h || opts['?']) return { err: `nginx version: ${SERVER}\n` };
    const pid = 40 + container.logs.length % 50;
    const result = checkContainer(hostFs, container);
    let err = result.warnings.flatMap((text) => messageLines('warn', pid, text)).map((line) => `${line}\n`).join('');
    if (!result.ok) {
      if (result.syntaxOk && (opts.t || opts.T) && !opts.q) err += `nginx: the configuration file ${CONF} syntax is ok\n`;
      err += messageLines('emerg', pid, result.error.message).map((line) => `${line}\n`).join('');
      if (opts.t || opts.T) err += `nginx: configuration file ${CONF} test failed\n`;
      return { err, code: 1 };
    }
    if (opts.t || opts.T) {
      if (!opts.q) err += `nginx: the configuration file ${CONF} syntax is ok\nnginx: configuration file ${CONF} test is successful\n`;
      const out = opts.T ? result.files.map((file) => `# configuration file ${file.path}:\n${file.text}\n`).join('') : '';
      return { out, err, errFirst: true };
    }
    if (opts.signal) {
      err += `${messageLines('notice', pid, 'signal process started')[0]}\n`;
      if (container.procs[0]?.comm !== 'nginx') {
        return { err: `${err}${nginxTime()} [error] ${pid}#${pid}: open() "/run/nginx.pid" failed (2: No such file or directory)\n`, code: 1 };
      }
      if (opts.signal === 'reload') reconfigure(container, result.model, pid);
      return { err };
    }
    const lines = ['0.0.0.0:80', '[::]:80'].map((address) => `${nginxTime()} [emerg] ${pid}#${pid}: bind() to ${address} failed (98: Address already in use)\nnginx: [emerg] bind() to ${address} failed (98: Address already in use)\n`).join('');
    return { err: `${lines.repeat(5)}${nginxTime()} [emerg] ${pid}#${pid}: still could not bind()\nnginx: [emerg] still could not bind()\n`, code: 1 };
  },
};
