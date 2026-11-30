// Учебная сеть Linux-симулятора: ss, curl, ping, hostname; ssh и scp — только теория.
// Сервер без выхода в интернет: отвечает только он сам (localhost, 127.0.0.1, server).
// Кто слушает порт — процессы из engines/linux/system.js (поле listen). Ответ nginx —
// учебный nginx (engines/nginx, грузится лениво): конфиги, location, proxy_pass, журналы.
// Приложение Django (gunicorn, runserver) отвечает само: /, /health/, /admin, /slow/.

import { advanceClock, now } from './clock.js';
import { FsError, normalize } from './fs.js';
import { nginxEngine } from './nginx-engine.js';
import { gunicornWorkerTimeout, parseAddress, systemState } from './system.js';

const ok = (out = '') => ({ out, err: '', code: 0 });
const fail = (err, code = 1) => ({ out: '', err, code });

const HOST = 'server';
const SERVER_IP = '10.0.0.5';
export const LOCAL = new Map([
  ['localhost', '127.0.0.1'], ['127.0.0.1', '127.0.0.1'], ['0.0.0.0', '127.0.0.1'],
  [HOST, SERVER_IP], [SERVER_IP, SERVER_IP], ['[::1]', '::1'], ['::1', '::1'],
]);
const NGINX = 'nginx/1.24.0 (Ubuntu)';
const SERVICES = { 22: 'ssh', 53: 'domain', 80: 'http', 443: 'https', 5432: 'postgresql', 6379: 'redis', 8000: 'irdmi' };
const BACKLOG = { nginx: 511, gunicorn: 2048, postgres: 200, 'redis-server': 511, sshd: 4096, 'systemd-resolve': 4096, python3: 10 };

const pad = (n) => String(n).padStart(2, '0');

// --- ss ---

export const ss = {
  help: `ss — сетевые соединения и порты.
  ss -tlnp   какие программы слушают TCP-порты (t — TCP, l — слушают, n — числа, p — процессы)
  ss -tuln   TCP и UDP
  ss -xlp    unix-сокеты (gunicorn через /run/gunicorn/gunicorn.sock)
Процессы чужих пользователей видно только с sudo.`,
  run(ctx) {
    const flags = ctx.args.filter((arg) => arg.startsWith('-')).join('').replace(/-/g, '');
    const want = {
      tcp: flags.includes('t') || (!flags.includes('u') && !flags.includes('x')),
      udp: flags.includes('u'),
      unix: flags.includes('x'),
      listening: flags.includes('l') || flags.includes('a'),
      numeric: flags.includes('n'),
      processes: flags.includes('p'),
    };
    const state = systemState(ctx.fs);
    const rows = [];
    // UDP 53 — только systemd-resolved; TCP — все, у кого есть listen
    for (const proc of state.procs.filter((item) => item.listen?.length)) {
      for (const address of proc.listen) {
        const parsed = parseAddress(address);
        if (parsed.unix) {
          if (want.unix) rows.push({ proto: 'u_str', state: 'LISTEN', parsed, proc });
          continue;
        }
        const udp = proc.comm === 'systemd-resolve';
        if (udp && want.udp) rows.push({ proto: 'udp', state: 'UNCONN', parsed, proc });
        if (want.tcp) rows.push({ proto: 'tcp', state: 'LISTEN', parsed, proc });
      }
    }
    const visible = want.listening ? rows : [];
    const host = (h) => {
      if (h === '[::]') return '*';
      if (want.numeric) return h === '127.0.0.53' ? '127.0.0.53%lo' : h;
      return { '127.0.0.1': 'localhost', '127.0.0.53': '127.0.0.53%lo' }[h] ?? h;
    };
    const port = (p) => (want.numeric ? String(p) : SERVICES[p] ?? String(p));
    const sharing = (proc) => state.procs.filter((item) => item.unit && item.unit === proc.unit
      && (item.listen || item.worker));
    const users = (proc) => {
      if (!want.processes) return '';
      if (ctx.fs.user !== 'root' && proc.user !== ctx.fs.user) return '';
      const owners = proc.unit ? sharing(proc).reverse() : [proc];
      return `users:(${owners.map((item) => `("${item.comm}",pid=${item.pid},fd=${proc.comm === 'nginx' ? 6 : 5})`).join(',')})`;
    };
    const netid = want.udp || want.unix;
    // unix-сокет: путь и номер inode, собеседник «* 0»; в выводе — первыми, как у ss
    const inode = (path) => String(4500000 + [...path].reduce((sum, ch) => (sum * 31 + ch.charCodeAt(0)) % 99991, 7));
    const table = visible
      .sort((a, b) => Number(Boolean(b.parsed.unix)) - Number(Boolean(a.parsed.unix)) || a.parsed.port - b.parsed.port || a.parsed.host.localeCompare(b.parsed.host))
      .map(({ proto, state: st, parsed, proc }) => [
        ...(netid ? [proto] : []), st, '0', String(BACKLOG[proc.comm] ?? 128),
        parsed.unix ? `${parsed.unix} ${inode(parsed.unix)}` : `${host(parsed.host)}:${port(parsed.port)}`,
        parsed.unix ? '* 0' : parsed.host === '[::]' ? '*:*' : '0.0.0.0:*', users(proc),
      ]);
    const head = [...(netid ? ['Netid'] : []), 'State', 'Recv-Q', 'Send-Q', 'Local Address:Port', 'Peer Address:Port', 'Process'];
    const all = [head, ...table];
    const widths = head.map((_, col) => Math.max(...all.map((row) => row[col].length)));
    const local = head.indexOf('Local Address:Port');
    const lines = all.map((row) => row.map((cell, col) => {
      if (col === row.length - 1) return cell;
      return col === local ? cell.padStart(widths[col]) : cell.padEnd(widths[col]);
    }).join(' ').trimEnd());
    return ok(`${lines.join('\n')}\n`);
  },
};

// --- HTTP: кто ответит ---

/** Процесс, который слушает адрес (TCP host:port или unix-сокет), или null. */
export function listenerFor(state, target) {
  return state.procs.find((proc) => (proc.listen ?? []).some((address) => {
    const own = parseAddress(address);
    if (target.unix || own.unix) return own.unix === target.unix;
    if (own.port !== target.port) return false;
    const v6 = target.ip === '::1';
    if (own.host === '[::]') return v6 || own.port === 22;
    if (v6) return own.host === '[::1]';
    return own.host === '0.0.0.0' || own.host === target.ip;
  })) ?? null;
}

const STATUS_TEXT = {
  200: 'OK', 301: 'Moved Permanently', 302: 'Found', 403: 'Forbidden', 404: 'Not Found',
  500: 'Internal Server Error', 502: 'Bad Gateway',
};

const httpDate = () => new Date(now()).toUTCString();
const utf8 = (text) => new TextEncoder().encode(text).length;

/**
 * Ответ Django-приложения (gunicorn или runserver). req — что пришло: headers (заголовки),
 * remoteAddr (REMOTE_ADDR: адрес клиента; через unix-сокет — пусто), port — где слушает.
 */
export function appResponse(proc, path, req = {}) {
  const server = proc.comm === 'gunicorn' ? 'gunicorn' : 'WSGIServer/0.2 CPython/3.12.3';
  const headers = (type, length) => [['Server', server], ['Date', httpDate()], ['Content-Type', type], ['Content-Length', String(length)]];
  const redirect = (code, location) => ({
    code, body: '',
    headers: [['Server', server], ['Date', httpDate()], ['Content-Type', 'text/html; charset=utf-8'], ['Location', location], ['Content-Length', '0']],
  });
  const [route, query = ''] = path.split(/\?(.*)/s);
  // загрузка файлов: API без CSRF (csrf_exempt, require_POST) — для задач на client_max_body_size
  if (route === '/upload/') {
    if (!['POST', 'PUT'].includes(req.method)) {
      return { code: 405, headers: [...headers('text/html; charset=utf-8', 0), ['Allow', 'POST']], body: '' };
    }
    const body = '{"status": "uploaded"}';
    return { code: 200, headers: headers('application/json', body.length), body };
  }
  const known = ['/', '/health/', '/slow/', '/debug/headers/'].includes(route) || route.startsWith('/admin/');
  // CSRF: POST (PUT, DELETE…) без токена на существующий адрес — 403, как у Django; неизвестный — 404 ниже
  if (known && req.method && !['GET', 'HEAD', 'OPTIONS', 'TRACE'].includes(req.method)) {
    return { code: 403, headers: headers('text/html; charset=utf-8', utf8(CSRF_PAGE)), body: CSRF_PAGE };
  }
  // APPEND_SLASH: /admin → /admin/; админка без входа — на страницу входа (любой её адрес)
  if (route === '/admin') return redirect(301, '/admin/');
  if (route.startsWith('/admin/') && !route.startsWith('/admin/login/')) {
    return redirect(302, `/admin/login/?next=${encodeURI(path).replace(/[?&=]/g, encodeURIComponent)}`);
  }
  if (route.startsWith('/admin/login/')) {
    const body = '<!DOCTYPE html>\n<html lang="ru">\n<head><title>Войти | Административный сайт Django</title></head>\n<body><h1>Администрирование Django</h1></body>\n</html>\n';
    return { code: 200, headers: headers('text/html; charset=utf-8', utf8(body)), body };
  }
  // отладочный адрес учебного проекта: что Django видит в request.META (заголовки от nginx)
  if (route === '/debug/headers/') {
    const header = (name) => Object.entries(req.headers ?? {}).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1] ?? null;
    const meta = {
      HTTP_HOST: header('Host'), REMOTE_ADDR: req.remoteAddr ?? '127.0.0.1',
      HTTP_X_REAL_IP: header('X-Real-IP'), HTTP_X_FORWARDED_FOR: header('X-Forwarded-For'),
      HTTP_X_FORWARDED_PROTO: header('X-Forwarded-Proto'), SERVER_PORT: req.port ?? '8000',
    };
    const body = `${JSON.stringify(meta, null, 2)}\n`;
    return { code: 200, headers: headers('application/json', utf8(body)), body };
  }
  if (route === '/health/') {
    const body = '{"status": "ok"}';
    return { code: 200, headers: headers('application/json', body.length), body };
  }
  // медленный отчёт: «думает» seconds секунд (по умолчанию 40) — для таймаутов nginx и gunicorn
  if (route === '/slow/') {
    const seconds = Number(new URLSearchParams(query).get('seconds')) || 40;
    const body = `{"report": "ready", "seconds": ${seconds}}`;
    return { code: 200, headers: headers('application/json', body.length), body, delay: seconds * 1000 };
  }
  if (route === '/') {
    const body = '<!doctype html>\n<html lang="ru">\n<head><meta charset="utf-8"><title>Магазин</title></head>\n<body><h1>Магазин</h1></body>\n</html>\n';
    return { code: 200, headers: headers('text/html; charset=utf-8', utf8(body)), body };
  }
  // Django без DEBUG: статику не раздаёт (это работа nginx), чужие адреса — 404
  const body = '\n<!doctype html>\n<html lang="en">\n<head>\n  <title>Not Found</title>\n</head>\n<body>\n  <h1>Not Found</h1><p>The requested resource was not found on this server.</p>\n</body>\n</html>\n';
  return { code: 404, headers: headers('text/html; charset=utf-8', body.length), body };
}

// страница Django (DEBUG=False) при ошибке CSRF
const CSRF_PAGE = '\n<!DOCTYPE html>\n<html lang="en">\n<head>\n  <meta http-equiv="content-type" content="text/html; charset=utf-8">\n  <meta name="robots" content="NONE,NOARCHIVE">\n  <title>403 Forbidden</title>\n</head>\n<body>\n  <h1>Forbidden <span>(403)</span></h1>\n  <p>CSRF verification failed. Request aborted.</p>\n</body>\n</html>\n';

const GUNICORN_500 = '<html>\n  <head>\n    <title>Internal Server Error</title>\n  </head>\n  <body>\n    <h1><p>Internal Server Error</p></h1>\n    \n  </body>\n</html>\n';

/** Приложение с учётом времени: gunicorn убивает воркер дольше --timeout (Gunicorn 23 — ответ 500). */
function appAnswer(fs, proc, path, req = {}) {
  const answer = appResponse(proc, path, req);
  if (!answer.delay || proc.comm !== 'gunicorn') return answer;
  const timeout = Number(/(?:--timeout|-t)[=\s]+(\d+)/.exec(proc.cmd)?.[1] ?? 30) * 1000;
  if (answer.delay <= timeout) return answer;
  gunicornWorkerTimeout(fs, proc, path.split('?')[0], now() + timeout);
  return {
    code: 500, delay: timeout, body: GUNICORN_500,
    headers: [['Connection', 'close'], ['Content-Type', 'text/html'], ['Content-Length', String(GUNICORN_500.length)]],
  };
}

/**
 * Кто ещё отвечает на запросы: учебный Docker (engines/docker) — за опубликованные порты
 * (процесс docker-proxy) и процессы внутри контейнеров (у них есть поле container).
 * hook(fs, proc, request) → {code, headers, body} | {error} | null (не его процесс).
 */
export const requestHooks = [];

/**
 * Адреса, которые знает учебный Docker: внутри контейнера — имена соседей по сети и localhost,
 * на сервере — IP контейнеров. hook(ctx, {host, port, method, path}) → null (не его адрес) |
 * {unresolved: true} | {ip, answer: () => ответ как у request}.
 */
export const connectHooks = [];

/**
 * Запрос к адресу сервера: {code, headers, body, reason?, delay?} | {error: [номер, текст]} | {close}.
 * req: {method, path, hostHeader, headers, body: {size} | null}.
 */
export function httpRequest(fs, target, req) {
  const state = systemState(fs);
  const proc = listenerFor(state, target);
  if (proc?.container) {
    for (const hook of requestHooks) {
      const answer = hook(fs, proc, { ...target, ...req });
      if (answer) return answer;
    }
  }
  const where = target.unix ? target.unix : `${target.host} port ${target.port}`;
  if (!proc) {
    return { error: target.unix
      ? [7, `Failed to connect to ${target.host} port ${target.port} after 0 ms: Could not connect to server`]
      : [7, `Failed to connect to ${where} after 0 ms: Couldn't connect to server`] };
  }
  if (proc.comm === 'nginx') {
    const client = target.ip === '::1' ? '::1' : target.ip === SERVER_IP ? SERVER_IP : '127.0.0.1';
    const host = req.hostHeader ?? `${target.host ?? 'localhost'}${target.port === 80 ? '' : `:${target.port}`}`;
    return nginxEngine().respond(fs, proc, {
      method: req.method, uri: req.path, host, port: target.port ?? 80, ip: target.ip ?? '127.0.0.1',
      client, body: req.body ?? null, headers: req.headers ?? {},
    });
  }
  if (proc.comm === 'gunicorn' || /runserver/.test(proc.cmd)) {
    // через unix-сокет gunicorn не знает адреса клиента; SERVER_PORT — из Host (сокет) или где слушает
    const hostPort = /:(\d+)$/.exec(req.hostHeader ?? '')?.[1];
    return appAnswer(fs, proc, req.path, {
      method: req.method,
      headers: { Host: req.hostHeader, ...(req.headers ?? {}) },
      remoteAddr: target.unix ? '' : target.ip === '::1' ? '::1' : target.ip === SERVER_IP ? SERVER_IP : '127.0.0.1',
      port: target.unix ? hostPort ?? '80' : String(target.port),
    });
  }
  if (proc.comm === 'postgres') return { error: [52, 'Empty reply from server'] };
  return { error: [1, 'Received HTTP/0.9 when not allowed'] };
}

/** Имя → IP: localhost и имя сервера, /etc/hosts, домены из server_name nginx (DNS «смотрит» на сервер). */
function resolveName(fs, host) {
  if (LOCAL.has(host)) return LOCAL.get(host);
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return host;
  const hosts = fs.as('root', () => {
    try {
      return fs.readFile('/etc/hosts');
    } catch (e) {
      return '';
    }
  });
  for (const line of hosts.split('\n')) {
    const [ip, ...names] = line.replace(/#.*/, '').trim().split(/\s+/);
    if (ip && names.includes(host)) return LOCAL.get(ip) ?? ip;
  }
  const master = systemState(fs).procs.find((proc) => proc.unit === 'nginx' && proc.main);
  const names = (master?.nginx?.servers ?? []).flatMap((server) => server.names ?? []);
  return host.includes('.') && names.includes(host.toLowerCase()) ? SERVER_IP : null;
}

// curl знает типы только этих файлов (-F file=@…), остальное — application/octet-stream
const CURL_TYPES = { gif: 'image/gif', jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', svg: 'image/svg+xml', txt: 'text/plain', htm: 'text/html', html: 'text/html', pdf: 'application/pdf', xml: 'application/xml' };
const BOUNDARY = 46;

/**
 * curl -w: %{http_code} %{time_total} %{size_download} и др. — как curl 8.5 (время — 6 знаков,
 * учебная сеть быстрая: доли миллисекунды + ожидание приложения и limit_req). Неизвестное имя —
 * ошибка в stderr и пустое значение.
 */
function writeOut(template, info) {
  let err = '';
  const total = info.waited / 1000 + 0.000231;
  const values = {
    http_code: String(info.answer.code).padStart(3, '0'), response_code: String(info.answer.code),
    time_total: total.toFixed(6), time_connect: '0.000074', time_namelookup: '0.000012',
    time_starttransfer: (total - 0.000022).toFixed(6), time_appconnect: '0.000000', time_pretransfer: '0.000083', time_redirect: '0.000000',
    size_download: String(info.size), size_upload: String(info.body?.size ?? 0), size_header: String(utf8(`${info.headerText.replace(/\n/g, '\r\n')}\r\n\r\n`)),
    size_request: '78', speed_download: String(Math.round(info.size / total)), speed_upload: '0',
    url_effective: info.url.includes('://') ? info.url : `http://${info.url}`, remote_ip: info.ip, remote_port: String(info.port),
    local_ip: info.ip, content_type: info.answer.headers.find(([name]) => name.toLowerCase() === 'content-type')?.[1] ?? '',
    num_redirects: String(info.redirects), redirect_url: info.location, scheme: 'HTTP', method: info.method,
    http_version: '1.1', exitcode: '0', errormsg: '', num_connects: '1', num_headers: String(info.answer.headers.length),
  };
  const text = template.replace(/%\{(\w+)\}|%%|\\n|\\t|\\r/g, (match, name) => {
    if (match === '%%') return '%';
    if (match === '\\n') return '\n';
    if (match === '\\t') return '\t';
    if (match === '\\r') return '\r';
    if (name in values) return values[name];
    err += `curl: unknown --write-out variable: '${name}'\n`;
    return '';
  });
  return { text, err };
}

// --- curl ---

export const curl = {
  help: `curl адрес — HTTP-запрос (учебный сервер: только он сам, без интернета).
  curl http://localhost/           тело ответа
  curl -I http://localhost/        только заголовки
  curl -i …   заголовки и тело;  -v  подробно;  -s  тихо;  -L  идти по редиректам (--max-redirs N)
  curl -o файл …   сохранить тело в файл;  -w '%{http_code}'  вывести код ответа
  curl -H 'Host: shop.example' …   свой заголовок
  curl -F file=@photo.jpg …        отправить файл формой;  --data-binary @файл  — файл как есть
  curl --unix-socket /run/gunicorn.sock http://localhost/   через unix-сокет`,
  run(ctx) {
    // -s — без сообщений об ошибках и предупреждений (с -S ошибки остаются), как у curl
    const silent = ctx.args.some((arg) => arg === '--silent' || /^-[a-zA-Z]*s[a-zA-Z]*$/.test(arg) && !arg.startsWith('--'));
    const showError = ctx.args.some((arg) => arg === '--show-error' || /^-[a-zA-Z]*S[a-zA-Z]*$/.test(arg) && !arg.startsWith('--'));
    const result = curlRun(ctx);
    if (!silent || result.chunks) return result;
    const err = (result.err ?? '').split('\n').filter((line) => !(line.startsWith('Warning: ') || (!showError && /^curl: (\(\d+\)|Failed to open)/.test(line)))).join('\n');
    return { ...result, err };
  },
};

function curlRun(ctx) {
  {
    const opts = { method: null, head: false, include: false, verbose: false, follow: false, fail: false, maxRedirs: 50 };
    let url = null;
    let output = null;
    let write = null;
    let socket = null;
    let hostHeader = null;
    const headers = {};
    const form = [];
    const data = [];
    const args = [...ctx.args];
    const usage = (option) => ({ out: '', err: `curl: option ${option}: error encountered when reading a file\ncurl: try 'curl --help' or 'curl --manual' for more information\n`, code: 26 });
    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i];
      if (arg === '-I' || arg === '--head') opts.head = true;
      else if (arg === '-i' || arg === '--include') opts.include = true;
      else if (arg === '-v' || arg === '--verbose') opts.verbose = true;
      else if (arg === '-L' || arg === '--location') opts.follow = true;
      else if (arg === '-f' || arg === '--fail') opts.fail = true;
      else if (arg === '--compressed') opts.compressed = true;
      else if (arg === '-s' || arg === '--silent' || arg === '-S' || arg === '--show-error' || arg === '-k' || arg === '--insecure') continue;
      else if (arg === '-o' || arg === '--output') output = args[(i += 1)];
      else if (arg === '-w' || arg === '--write-out') write = args[(i += 1)];
      else if (arg === '--max-redirs') opts.maxRedirs = Number(args[(i += 1)]);
      else if (arg === '-X' || arg === '--request') opts.method = (args[(i += 1)] ?? 'GET').toUpperCase();
      else if (arg === '-H' || arg === '--header') {
        const header = /^\s*([^:]+?)\s*:\s*(.*)$/.exec(args[(i += 1)] ?? '');
        if (header && /^host$/i.test(header[1])) hostHeader = header[2];
        else if (header) headers[header[1]] = header[2];
      } else if (arg === '-F' || arg === '--form') form.push(args[(i += 1)] ?? '');
      else if (['-d', '--data', '--data-binary', '--data-raw', '--data-urlencode', '--data-ascii'].includes(arg)) data.push([arg, args[(i += 1)] ?? '']);
      else if (arg === '-A' || arg === '--user-agent' || arg === '-e' || arg === '--referer' || arg === '-u' || arg === '-b' || arg === '--cookie' || arg === '-m' || arg === '--max-time') i += 1;
      else if (arg === '--unix-socket') socket = args[(i += 1)];
      else if (/^-[sSfLiIvk]+$/.test(arg)) {
        if (arg.includes('I')) opts.head = true;
        if (arg.includes('i')) opts.include = true;
        if (arg.includes('L')) opts.follow = true;
        if (arg.includes('f')) opts.fail = true;
        if (arg.includes('v')) opts.verbose = true;
      } else if (arg.startsWith('-')) return fail(`curl: option ${arg}: is unknown\ncurl: try 'curl --help' or 'curl --manual' for more information\n`, 2);
      else url = arg;
    }
    if (!url) return fail("curl: try 'curl --help' or 'curl --manual' for more information\n", 2);

    // тело запроса: размер, как у curl (форма — граница 46 символов и заголовки частей)
    const readLocal = (name) => ctx.fs.as(ctx.fs.user, () => {
      try {
        const path = normalize(name, ctx.sh.cwd);
        const node = ctx.fs.lookup(path);
        if (node.type === 'dir') return null;
        return { text: ctx.fs.readFile(path), size: node.size };
      } catch (e) {
        if (e instanceof FsError) return null;
        throw e;
      }
    });
    let body = null;
    if (form.length) {
      let size = BOUNDARY + 6;
      for (const item of form) {
        const eq = item.indexOf('=');
        const name = item.slice(0, eq);
        const value = item.slice(eq + 1);
        let disposition = `Content-Disposition: form-data; name="${name}"`;
        let length;
        if (value.startsWith('@') || value.startsWith('<')) {
          const [file, ...params] = value.slice(1).split(';');
          const found = readLocal(file);
          if (!found) return { out: '', err: 'curl: (26) Failed to open/read local data from file/application\n', code: 26 };
          const type = params.find((param) => param.startsWith('type='))?.slice(5)
            ?? CURL_TYPES[/\.([^./]+)$/.exec(file)?.[1]?.toLowerCase()] ?? 'application/octet-stream';
          if (value.startsWith('@')) {
            disposition += `; filename="${file.split('/').pop()}"`;
            size += `Content-Type: ${type}`.length + 2;
          }
          length = found.size;
        } else {
          length = utf8(value);
        }
        size += BOUNDARY + 4 + disposition.length + 2 + 2 + length + 2;
      }
      body = { size, kind: 'form' };
    } else if (data.length) {
      let size = 0;
      for (const [option, value] of data) {
        if (value.startsWith('@') && option !== '--data-raw') {
          const found = readLocal(value.slice(1));
          if (!found) {
            const result = usage(option);
            return opts.verbose || !ctx.args.some((item) => /^-[a-zA-Z]*s/.test(item) || item === '--silent')
              ? { ...result, err: `curl: Failed to open ${value.slice(1)}\n${result.err}` } : result;
          }
          size += option === '--data-binary' ? found.size : utf8(found.text.replace(/[\r\n]/g, ''));
        } else {
          size += utf8(value);
        }
      }
      size += data.length - 1;
      body = { size, kind: 'data' };
    }
    opts.method ??= opts.head ? 'HEAD' : body ? 'POST' : 'GET';

    let err = '';
    let out = '';
    let current = url;
    let currentHost = null;
    let redirects = 0;
    let waited = 0;   // мс ожидания (медленное приложение, limit_req) — для %{time_total}
    for (let hop = 0; ; hop += 1) {
      const match = /^(?:(https?):\/\/)?([^/:?]+|\[[^\]]+\])(?::(\d+))?([/?].*)?$/.exec(current);
      if (!match) return fail(`curl: (3) URL rejected: Malformed input to a URL function\n`, 3);
      const [, scheme = 'http', host, portText] = match;
      let path = match[4] ?? '/';
      if (path.startsWith('?')) path = `/${path}`;
      const port = Number(portText ?? (scheme === 'https' ? 443 : 80));
      // свой Host (-H) — только для первого адреса и редиректов на тот же адрес
      if (currentHost !== null && currentHost !== host) hostHeader = null;
      currentHost = host;
      // адрес контейнера Docker (имя в сети, 172.17.0.2, localhost внутри контейнера)
      const hooked = socket ? null
        : connectHooks.reduce((found, hook) => found ?? hook(ctx, { host, port, method: opts.method, path, hostHeader: hostHeader ?? undefined, headers: { 'User-Agent': 'curl/8.5.0', Accept: '*/*', ...headers }, body }), null);
      if (hooked?.unresolved) return { out, err: `${err}curl: (6) Could not resolve host: ${host}\n`, code: 6 };
      const ip = hooked?.ip ?? resolveName(ctx.fs, host);
      if (!socket && !ip) return { out, err: `${err}curl: (6) Could not resolve host: ${host}\n`, code: 6 };
      const target = socket ? { unix: socket, host, port } : { host, ip, port };
      const sentHost = hostHeader ?? `${host}${port === (scheme === 'https' ? 443 : 80) ? '' : `:${port}`}`;
      if (opts.verbose) err += `*   Trying ${socket ?? `${ip}:${port}`}...\n`;
      // как curl: User-Agent и Accept есть всегда; --compressed — просит сжатие
      const sent = { 'User-Agent': 'curl/8.5.0', Accept: '*/*', ...(opts.compressed ? { 'Accept-Encoding': 'deflate, gzip, br, zstd' } : {}), ...headers };
      const ask = () => (hooked ? hooked.answer() : httpRequest(ctx.fs, target, { method: opts.method, path, hostHeader: sentHost, headers: sent, body }));
      if (scheme === 'https' && !socket) {
        const answer = ask();
        if (answer.error) return { out, err: `${err}curl: (${answer.error[0]}) ${answer.error[1]}\n`, code: answer.error[0] };
        return { out, err: `${err}curl: (35) OpenSSL/3.0.13: error:0A00010B:SSL routines::wrong version number\n`, code: 35 };
      }
      const answer = ask();
      // не соединился: -w всё равно печатает (http_code — 000)
      const failed = (code, text) => ({
        out: write ? `${out}${writeOut(write, { answer: { code: 0, headers: [] }, body, redirects, waited, ip: ip ?? '', port, method: opts.method, url: current, headerText: '', size: 0, location: '' }).text}` : out,
        err: `${err}${text}`, code,
      });
      if (answer.error) return failed(answer.error[0], `curl: (${answer.error[0]}) ${answer.error[1]}\n`);
      if (answer.close) return { out, err: `${err}curl: (52) Empty reply from server\n`, code: 52 };
      // прямой запрос к приложению: curl ждёт, пока оно «думает»
      if (answer.delay) advanceClock(answer.delay);
      waited += (answer.delay ?? 0) + (answer.waited ?? 0);
      const status = `HTTP/1.1 ${answer.code} ${answer.reason ?? STATUS_TEXT[answer.code] ?? ''}`.trimEnd();
      const headerText = [status, ...answer.headers.map(([name, value]) => `${name}: ${value}`)].join('\n');
      if (opts.verbose) {
        err += `* Connected to ${host} (${socket ?? ip}) port ${port}\n> ${opts.method} ${path} HTTP/1.1\n> Host: ${sentHost}\n`;
        err += `${Object.entries(sent).map(([name, value]) => `> ${name}: ${value}\n`).join('')}>\n`;
        err += `${headerText.split('\n').map((line) => `< ${line}`).join('\n')}\n<\n`;
      }
      const location = answer.headers.find(([name]) => name === 'Location')?.[1];
      if (opts.follow && location && answer.code >= 300 && answer.code < 400) {
        if (opts.include || opts.head) out += `${headerText}\n\n`;
        redirects += 1;
        if (hop >= opts.maxRedirs) return { out, err: `${err}curl: (47) Maximum (${opts.maxRedirs}) redirects followed\n`, code: 47 };
        current = location.startsWith('/') ? `${scheme}://${host}${portText ? `:${portText}` : ''}${location}` : location;
        // 301/302/303 после POST — дальше GET без тела, как у curl
        if ([301, 302, 303].includes(answer.code) && opts.method === 'POST') {
          opts.method = 'GET';
          body = null;
        }
        continue;
      }
      if (opts.fail && answer.code >= 400) {
        return { out, err: `${err}curl: (22) The requested URL returned error: ${answer.code}\n`, code: 22 };
      }
      let text = opts.method === 'HEAD' ? '' : answer.body;
      // тело сжато (gzip), а --compressed нет — двоичные данные: в терминал curl их не выводит
      const binary = answer.gzip !== undefined && !opts.compressed && opts.method !== 'HEAD';
      if (binary) {
        if (!output && ctx.tty) {
          return {
            out, code: 23,
            err: `${err}Warning: Binary output can mess up your terminal. Use "--output -" to tell \nWarning: curl to output it to your terminal anyway, or consider "--output \nWarning: <FILE>" to save to a file.\n`,
          };
        }
        text = `\x1f\x8b${'\x00'.repeat(Math.max(answer.gzip - 2, 0))}`;
      }
      if (opts.head || opts.include) text = `${headerText}\n\n${text}`;
      if (output) {
        try {
          ctx.fs.writeFile(normalize(output, ctx.sh.cwd), text);
        } catch (e) {
          if (!(e instanceof FsError)) throw e;
          return { out, err: `${err}curl: (23) Failure writing output to destination\n`, code: 23 };
        }
      } else {
        out += text;
      }
      if (write) {
        const result = writeOut(write, {
          answer, body, redirects, waited, ip: ip ?? '', port, method: opts.method, url: current, headerText,
          size: answer.gzip !== undefined ? answer.gzip : utf8(answer.body ?? ''),
          // %{redirect_url} — всегда полный адрес (относительный Location curl дополняет)
          location: opts.follow || !location ? '' : location.startsWith('/') ? `${scheme}://${host}${portText ? `:${portText}` : ''}${location}` : location,
        });
        out += result.text;
        err += result.err;
      }
      if (opts.verbose) err += `* Connection #0 to host ${host} left intact\n`;
      return { out, err, code: 0 };
    }
  }
}

// --- ping, hostname, ssh, scp ---

export const ping = {
  help: `ping -c N адрес — проверить, отвечает ли машина (N пакетов).
Учебный сервер без интернета: отвечает только он сам.`,
  run(ctx) {
    let count = null;
    let host = null;
    for (let i = 0; i < ctx.args.length; i += 1) {
      const arg = ctx.args[i];
      if (arg === '-c') count = Number(ctx.args[(i += 1)]);
      else if (/^-c\d+$/.test(arg)) count = Number(arg.slice(2));
      else if (!arg.startsWith('-')) host = arg;
    }
    if (!host) return fail('ping: usage error: Destination address required\n', 1);
    const note = count === null ? 'ping без -c шёл бы, пока не нажмёте Ctrl+C; в тренажёре — 4 пакета (пишите ping -c 4)\n' : '';
    count ??= 4;
    // в Ubuntu 24.04 localhost — сначала IPv6 (::1): ping идёт по нему
    const ip = host === 'localhost' ? '::1' : LOCAL.get(host) ?? (/^\d+(\.\d+){3}$/.test(host) ? host : null);
    if (!ip) return fail(`ping: ${host}: Temporary failure in name resolution\n`, 2);
    const shown = host === ip ? ip : `${host} (${ip})`;
    const size = ip.includes(':') ? '56 data bytes' : '56(84) bytes of data.';
    let out = `PING ${host} (${ip}) ${size}\n`;
    const reachable = LOCAL.has(host) || [...LOCAL.values()].includes(ip) || ip.startsWith('127.');
    if (reachable) {
      for (let seq = 1; seq <= count; seq += 1) out += `64 bytes from ${shown}: icmp_seq=${seq} ttl=64 time=0.0${30 + seq * 3} ms\n`;
    }
    out += `\n--- ${host} ping statistics ---\n`;
    out += `${count} packets transmitted, ${reachable ? count : 0} received, ${reachable ? 0 : 100}% packet loss, time ${(count - 1) * 1003}ms\n`;
    if (reachable) out += 'rtt min/avg/max/mdev = 0.033/0.041/0.052/0.007 ms\n';
    return { out, err: note, code: reachable ? 0 : 1 };
  },
};

export const hostname = {
  help: 'hostname — имя сервера; hostname -I — его IP-адреса.',
  run: ({ sh, args }) => {
    const machine = sh.machine ?? { host: HOST, ip: SERVER_IP };
    return ok(args.includes('-I') ? `${machine.ip}\n` : `${machine.host}\n`);
  },
};

const theory = (name) => ({
  help: `${name} — подключение к другому серверу. В тренажёре один сервер, поэтому ${name} разбирается в теории и задачах-вопросах.`,
  run: () => fail(`${name}: в тренажёре нет второго сервера — ${name} разбирается в теории и задачах-вопросах\n`, 255),
});

export const ssh = theory('ssh');
export const scp = theory('scp');
