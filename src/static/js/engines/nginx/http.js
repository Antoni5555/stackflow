// Ответ nginx на запрос по модели конфига (config.js): выбор сайта, location (=, ^~, ~, ~*,
// вложенные — порядок как у nginx), return, try_files, index, файлы, proxy_pass, error_page,
// client_max_body_size (413), proxy_read_timeout (504), add_header (always). Окружение (файлы,
// приложение, журналы, часы) даёт вызывающий: сервер Linux-симулятора или контейнер Docker.

import { COMBINED, compileRegex, parseRuleAddress, parseTime } from './config.js';

export const REASONS = {
  200: 'OK', 201: 'Created', 204: 'No Content', 206: 'Partial Content', 301: 'Moved Permanently',
  302: 'Moved Temporarily', 303: 'See Other', 304: 'Not Modified', 307: 'Temporary Redirect', 308: 'Permanent Redirect',
  400: 'Bad Request', 401: 'Unauthorized', 403: 'Forbidden', 404: 'Not Found', 405: 'Not Allowed',
  408: 'Request Time-out', 413: 'Request Entity Too Large', 414: 'Request-URI Too Large', 429: 'Too Many Requests',
  500: 'Internal Server Error', 502: 'Bad Gateway', 503: 'Service Temporarily Unavailable', 504: 'Gateway Time-out',
};
// add_header без always — только для этих кодов
const HEADER_CODES = new Set([200, 201, 204, 206, 301, 302, 303, 304, 307, 308]);
const REDIRECTS = new Set([301, 302, 303, 307, 308]);
// gzip сжимает только эти коды ответа
const GZIP_CODES = new Set([200, 403, 404]);

/**
 * Размер после gzip (уровень 1) без самого сжатия — в браузере синхронного zlib нет:
 * LZ77 по 3-байтным совпадениям (окно 32 КБ, длина до 258), литерал ~6.5 бит, ссылка ~18 бит,
 * заголовок и конец gzip 18 байт, таблицы Хаффмана ~18. Для 4201 байта css (200 одинаковых
 * строк) — 88, как у настоящего nginx.
 */
export function gzipSize(text) {
  const bytes = new TextEncoder().encode(text);
  const table = new Map();
  let literals = 0;
  let matches = 0;
  for (let i = 0; i < bytes.length;) {
    const key = (bytes[i] << 16) | (bytes[i + 1] << 8) | bytes[i + 2];
    const from = i + 2 < bytes.length ? table.get(key) : undefined;
    if (i + 2 < bytes.length) table.set(key, i);
    if (from !== undefined && i - from <= 32768) {
      let length = 0;
      while (length < 258 && i + length < bytes.length && bytes[from + length] === bytes[i + length]) length += 1;
      if (length >= 3) {
        matches += 1;
        i += length;
        continue;
      }
    }
    literals += 1;
    i += 1;
  }
  return 36 + Math.ceil((literals * 6.5 + matches * 18) / 8);
}

/** Адрес клиента подходит под allow/deny: all, IPv4/IPv6 с маской. */
function ruleMatches(rule, client) {
  const parsed = parseRuleAddress(rule);
  if (!parsed || parsed.unix) return false;
  if (parsed.all) return true;
  if (parsed.v6 !== client.includes(':')) return false;
  if (parsed.v6) return parsed.bits === 128 ? parsed.net === client : client.startsWith(parsed.net.replace(/::$/, ':'));
  const num = (ip) => ip.split('.').reduce((acc, part) => acc * 256 + Number(part), 0);
  const block = 2 ** (32 - parsed.bits);
  return Math.floor(num(parsed.net) / block) === Math.floor(num(client) / block);
}

/** Заголовки expires: Expires и Cache-Control (у nginx — для 200, 201, 204, 206 и редиректов). */
function expiresHeaders(args, now, modified) {
  const value = args.at(-1);
  if (value === 'off') return [];
  const date = (ms) => new Date(ms).toUTCString();
  if (value === 'epoch') return [['Expires', 'Thu, 01 Jan 1970 00:00:01 GMT'], ['Cache-Control', 'no-cache']];
  if (value === 'max') return [['Expires', 'Thu, 31 Dec 2037 23:55:55 GMT'], ['Cache-Control', 'max-age=315360000']];
  const negative = value.startsWith('-');
  const ms = parseTime(value.replace(/^[-@]/, '')) ?? 0;
  const base = args[0] === 'modified' ? modified : now;
  const at = negative ? base - ms : base + ms;
  const age = Math.round((at - now) / 1000);
  return [['Expires', date(at)], ['Cache-Control', age <= 0 ? 'no-cache' : `max-age=${age}`]];
}

const utf8 = (text) => new TextEncoder().encode(text).length;

/** Страница ошибки nginx (с \r\n, как у настоящего). */
export function errorPage(code, server) {
  const title = `${code} ${code === 302 ? 'Found' : REASONS[code] ?? ''}`.trim();
  return `<html>\r\n<head><title>${title}</title></head>\r\n<body>\r\n<center><h1>${title}</h1></center>\r\n${server ? `<hr><center>${server}</center>\r\n` : ''}</body>\r\n</html>\r\n`;
}

/** Путь запроса без %XX, лишних слешей, «.» и «..»; null — выход выше корня (400). */
function normalizeUri(path) {
  let decoded;
  try {
    decoded = decodeURIComponent(path);
  } catch (e) {
    decoded = path;
  }
  const parts = [];
  for (const part of decoded.split('/').slice(1)) {
    if (part === '..') {
      if (!parts.length) return null;
      parts.pop();
    } else if (part !== '.' && part !== '') parts.push(part);
  }
  const trailing = /\/(\.\.?)?$/.test(decoded) && parts.length ? '/' : '';
  return `/${parts.join('/')}${trailing}`;
}

const ipv6 = (ip) => ip.includes(':');

/** Сайт по адресу подключения и Host: имя (точное, *.x, x.*, ~regex) → default_server → первый. */
export function selectServer(model, { ip, port, host }) {
  const on = (server) => server.listen.filter((listen) => listen.port === port);
  const exact = model.servers.filter((server) => on(server).some((listen) => listen.host === ip || (ip === '::1' && listen.host === '[::1]')));
  const wild = model.servers.filter((server) => on(server).some((listen) => (ipv6(ip) ? listen.host === '[::]' : listen.host === '0.0.0.0')));
  const servers = exact.length ? exact : wild;
  if (!servers.length) return null;
  const name = String(host ?? '').replace(/:\d+$/, '').replace(/\.$/, '').toLowerCase();
  const byName = servers.find((server) => server.names.includes(name))
    ?? servers.find((server) => server.names.some((item) => (item.startsWith('*.') && name.endsWith(item.slice(1)))
      || (item.startsWith('.') && (name === item.slice(1) || name.endsWith(item)))))
    ?? servers.find((server) => server.names.some((item) => item.endsWith('.*') && name.startsWith(item.slice(0, -1))))
    ?? servers.find((server) => server.names.some((item) => item.startsWith('~') && compileRegex(item.slice(1), true).test(name)));
  return byName ?? servers.find((server) => server.listen.some((listen) => listen.port === port && listen.isDefault)) ?? servers[0];
}

/** location как у nginx: = → длинный префикс (и вложенные) → регулярки по порядку (^~ — без них). */
export function findLocation(locations, uri) {
  let prefix = null;
  for (const location of locations) {
    if (location.named || location.mod === '~' || location.mod === '~*') continue;
    if (location.mod === '=') {
      if (location.path === uri) return { location, final: true };
      continue;
    }
    if (uri.startsWith(location.path) && (!prefix || location.path.length > prefix.path.length)) prefix = location;
  }
  let found = prefix ? { location: prefix, final: false } : null;
  if (prefix?.locations.length) {
    const inner = findLocation(prefix.locations, uri);
    if (inner?.final) return inner;
    if (inner) found = inner;
  }
  if (prefix?.mod !== '^~') {
    for (const location of locations) {
      if (location.mod !== '~' && location.mod !== '~*') continue;
      const match = compileRegex(location.path, location.mod === '~*').exec(uri);
      if (match) return { location, final: true, captures: match };
    }
  }
  return found;
}

/**
 * Ответ nginx. request: {method, uri (как пришёл, с ?query), host (заголовок Host), port, ip,
 * client, body: {size} | null, headers: {имя: значение}}.
 * env: {server (строка Server), file(path) → {type, size, mtime, text} | {error}, upstream(target, req)
 * → ответ | {error}, accessLog(path, строка), errorLog(текст, поля, path), advance(мс), now(),
 * timeLocal(), timeIso(), peers (упавшие апстримы: {«имя адрес»: до какого мс}), next(имя)}.
 * → {code, reason, headers: [[имя, значение]], body} | {close: true} (444).
 */
export function respond(model, request, env) {
  const server = selectServer(model, request);
  const [rawPath, query = null] = request.uri.split(/\?(.*)/s);
  const hostName = String(request.host ?? '').replace(/:\d+$/, '').toLowerCase();
  const serverName = server?.names[0] ?? '';
  const state = {
    uri: normalizeUri(rawPath), args: query, captures: null, location: null, redirects: 0, errorPage: false,
    upstream: null, elapsed: 0,   // upstream — {addrs, statuses, times} для журнала; elapsed — мс ожидания
  };
  const wait = (ms) => {
    state.elapsed += ms;
    env.advance?.(ms);
  };
  const header = (name) => Object.entries(request.headers ?? {}).find(([key]) => key.toLowerCase() === name.toLowerCase())?.[1];
  const fields = (extra = {}) => ({
    client: request.client, server: serverName, request: `${request.method} ${request.uri} HTTP/1.1`,
    host: request.host, ...extra,
  });

  const vars = (text) => String(text).replace(/\$(?:\{(\w+)\}|(\w+))/g, (_, braced, plain) => {
    const name = braced ?? plain;
    if (/^\d$/.test(name)) return state.captures?.[Number(name)] ?? '';
    const root = state.location?.conf.root ?? server.conf.root;
    const values = {
      uri: state.uri, document_uri: state.uri, request_uri: request.uri, args: state.args ?? '', query_string: state.args ?? '',
      is_args: state.args === null ? '' : '?', host: hostName || serverName, scheme: 'http', https: '',
      request_method: request.method, remote_addr: request.client, server_name: serverName, server_port: String(request.port),
      server_addr: request.ip, server_protocol: 'HTTP/1.1', document_root: root ?? '', realpath_root: root ?? '',
      request_filename: `${root ?? ''}${state.uri}`, hostname: env.hostname ?? 'server', nginx_version: env.version ?? '1.24.0',
      request: `${request.method} ${request.uri} HTTP/1.1`, content_length: request.body ? String(request.body.size) : '',
    };
    if (name in values) return values[name];
    return extraValue(name) ?? '';
  });

  /** Переменные, которых может не быть (null): заголовки, аргументы, апстрим. */
  function extraValue(name) {
    const forwarded = header('X-Forwarded-For');
    if (name === 'http_host') return request.host ?? null;
    if (name === 'proxy_add_x_forwarded_for') return forwarded ? `${forwarded}, ${request.client}` : request.client;
    if (name === 'remote_user') return null;
    if (name.startsWith('http_')) return header(name.slice(5).replace(/_/g, '-')) ?? null;
    if (name.startsWith('arg_')) return new URLSearchParams(state.args ?? '').get(name.slice(4));
    if (name.startsWith('cookie_')) {
      const match = new RegExp(`(?:^|;\\s*)${name.slice(7)}=([^;]*)`).exec(header('Cookie') ?? '');
      return match ? match[1] : null;
    }
    const up = state.upstream;
    if (name === 'upstream_addr') return up ? up.addrs.join(', ') : null;
    if (name === 'upstream_status') return up ? up.statuses.join(', ') : null;
    if (name === 'upstream_response_time') return up ? up.times.map((ms) => (ms / 1000).toFixed(3)).join(', ') : null;
    if (name === 'upstream_connect_time' || name === 'upstream_header_time') return up ? up.times.map(() => '0.000').join(', ') : null;
    return null;
  }

  /** Строка журнала по log_format: пустые значения — «-», экранирование как у nginx (\x22). */
  function logLine(format, code, bytes, sent) {
    const escape = (text) => (format.escape === 'none' ? text
      : format.escape === 'json' ? JSON.stringify(text).slice(1, -1)
        : text.replace(/["\\\x00-\x1f\x7f]/g, (ch) => `\\x${ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0')}`));
    const logValues = {
      status: String(code), body_bytes_sent: String(bytes), bytes_sent: String(sent), time_local: env.timeLocal(),
      time_iso8601: env.timeIso(), msec: (env.now() / 1000).toFixed(3),
      request_time: ((state.elapsed + (state.upstream ? 1 : 0)) / 1000).toFixed(3),
      request_length: String(80 + (request.body?.size ?? 0)), connection: String(env.connection ?? 1),
      pid: String(env.pid ?? 1), upstream_cache_status: null,
    };
    return format.text.replace(/\$(?:\{(\w+)\}|(\w+))/g, (_, braced, plain) => {
      const name = braced ?? plain;
      let value = name in logValues ? logValues[name] : extraValue(name);
      if (value === null && !/^(http_|arg_|cookie_|upstream_|remote_user$)/.test(name)) value = vars(`$${name}`);
      return value === null || value === undefined ? '-' : escape(value);
    });
  }

  const absolute = (url) => {
    if (!url.startsWith('/')) return url;
    const host = hostName || serverName || request.ip;
    return `http://${host}${request.port === 80 ? '' : `:${request.port}`}${url}`;
  };

  // --- готовый ответ ---

  const conf = () => state.location?.conf ?? server.conf;
  /** headers — до Connection; after — после него (у файлов ETag и Accept-Ranges); add_header — перед Accept-Ranges. */
  const finish = (code, headers, body, { reason = REASONS[code], location = null, late = null, after = [] } = {}) => {
    const extra = conf().headers.filter((header) => header.always || HEADER_CODES.has(code))
      .map((header) => [header.name, vars(header.value)]).filter(([, value]) => value !== '');
    const list = [['Server', env.server], ['Date', new Date(env.now()).toUTCString()], ...headers];
    if (location) list.push(['Location', location]);
    list.push(['Connection', code === 413 || code === 400 ? 'close' : 'keep-alive']);
    if (late) list.push(['Location', late]);
    const c = server ? conf() : null;
    const type = headers.find(([name]) => name.toLowerCase() === 'content-type')?.[1]?.split(';')[0] ?? '';
    const length = Number(headers.find(([name]) => name.toLowerCase() === 'content-length')?.[1] ?? utf8(body));
    // gzip: тип из gzip_types (text/html — всегда), длина не меньше gzip_min_length, клиент принимает gzip
    const typeMatches = c?.gzip && (type === 'text/html' || c.gzipTypes.includes(type) || c.gzipTypes.includes('*'));
    const compress = typeMatches && GZIP_CODES.has(code) && length >= c.gzipMin
      && /\bgzip\b/.test(header('Accept-Encoding') ?? '')
      && !headers.some(([name]) => name.toLowerCase() === 'content-encoding');
    const lastModified = headers.find(([name]) => name === 'Last-Modified')?.[1];
    const expires = c?.expires && (HEADER_CODES.has(code))
      ? expiresHeaders(c.expires, env.now(), lastModified ? Date.parse(lastModified) : env.now()) : [];
    let after2 = after;
    if (compress) {
      list.splice(list.findIndex(([name]) => name.toLowerCase() === 'content-length'), 1);
      if (request.method !== 'HEAD') list.splice(list.findIndex(([name]) => name === 'Connection'), 0, ['Transfer-Encoding', 'chunked']);
      after2 = after.filter(([name]) => name !== 'Accept-Ranges').map(([name, value]) => (name === 'ETag' ? [name, `W/${value}`] : [name, value]));
    }
    if (typeMatches && c.gzipVary) list.push(['Vary', 'Accept-Encoding']);
    const ranges = after2.filter(([name]) => name === 'Accept-Ranges');
    list.push(...after2.filter(([name]) => name !== 'Accept-Ranges'), ...expires, ...extra, ...ranges);
    if (compress) list.push(['Content-Encoding', 'gzip']);
    const packed = compress ? gzipSize(body) : null;
    // в журнал — сжатое тело и разметка chunked
    const sentBody = request.method === 'HEAD' ? 0 : packed === null ? utf8(body) : packed + packed.toString(16).length + 9;
    const head = utf8(`HTTP/1.1 ${code} ${reason}\r\n${list.map(([name, value]) => `${name}: ${value}\r\n`).join('')}\r\n`);
    log(code, sentBody, head + sentBody);
    return {
      code, reason, headers: list, body: request.method === 'HEAD' ? '' : body,
      ...(packed !== null ? { gzip: packed } : {}),
      ...(state.elapsed ? { waited: state.elapsed } : {}),   // ожидание внутри nginx — curl считает в time_total
    };
  };
  const log = (code, bytes, sent = bytes) => {
    const access = server ? conf().access : [{ path: '/var/log/nginx/access.log', format: 'combined' }];
    for (const entry of access) {
      const format = model.formats?.[entry.format] ?? { text: COMBINED, escape: 'default' };
      env.accessLog(entry.path, logLine(format, code, bytes, sent));
    }
  };
  const errorLog = (text, extra) => env.errorLog(text, fields(extra), server ? conf().errorLog : '/var/log/nginx/error.log');
  const page = (code, { location = null, late = null } = {}) => {
    const body = errorPage(code, !server || conf().tokens ? env.server : 'nginx');
    return finish(code, [['Content-Type', 'text/html'], ['Content-Length', String(utf8(body))]], body, { location, late });
  };

  /** Код ошибки: error_page (одна внутренняя переадресация) или стандартная страница. */
  const fail = (code) => {
    const handler = conf().errorPages[code];
    if (handler && !state.errorPage) {
      state.errorPage = true;
      if (/^https?:\/\//.test(handler.uri)) return page(302, { late: handler.uri });
      const result = internal(handler.uri, handler.to ?? code);
      if (result) return result;
    }
    return page(code);
  };

  if (!server) return page(404);
  if (state.uri === null) return page(400);

  // --- фаза rewrite сервера: return на уровне server ---
  if (server.ret) return doReturn(server.ret);

  return run();

  function run() {
    state.redirects += 1;
    if (state.redirects > 10) {
      errorLog(`rewrite or internal redirection cycle while internally redirecting to "${state.uri}"`);
      return page(500);
    }
    const found = state.uri.startsWith('@')
      ? { location: server.locations.find((item) => item.path === state.uri) }
      : findLocation(server.locations, state.uri);
    state.location = found?.location ?? null;
    state.captures = found?.captures ?? null;
    const c = conf();
    if (request.body && c.maxBody && request.body.size > c.maxBody) {
      errorLog(`client intended to send too large body: ${request.body.size} bytes`);
      return page(413);
    }
    if (c.ret) return doReturn(c.ret);
    // фаза preaccess: limit_req (return выше уже сработал бы раньше — как у nginx); один раз на
    // запрос — после внутреннего перехода (index, try_files) не считается снова, как limit_req_set
    if (!state.limited) {
      state.limited = c.limits.length > 0;
      for (const limit of c.limits) {
        const result = limitRequest(limit, c.limitStatus);
        if (result) return result;
      }
    }
    // фаза access: allow/deny — первое подходящее правило
    for (const [action, address] of c.rules) {
      if (!ruleMatches(address, request.client)) continue;
      if (action === 'deny') {
        errorLog('access forbidden by rule');
        return fail(403);
      }
      break;
    }
    if (c.tryFiles) return tryFiles(c.tryFiles);
    if (c.proxy) return proxy(c.proxy);
    return serveStatic();
  }

  /**
   * limit_req (дырявое ведро, как ngx_http_limit_req_module): excess = прежний − rate·Δt + 1 (в
   * тысячных); больше burst — отказ (limit_req_status, в error.log «limiting requests»), иначе без
   * nodelay запрос ждёт (excess − delay)/rate. Состояние зон — env.zones.
   */
  function limitRequest(limit, status) {
    const zone = model.zones?.[limit.zone];
    if (!zone) return null;
    const key = zone.key === '$binary_remote_addr' ? request.client : vars(zone.key);
    if (!key) return null;
    const store = env.zones ?? {};
    const id = `${limit.zone} ${key}`;
    const now = env.now();
    const node = store[id];
    const excess = node ? Math.max(node.excess - zone.rate * Math.abs(now - node.last) + 1000, 0) : 0;
    if (node && excess > limit.burst * 1000) {
      errorLog(`limiting requests, excess: ${(excess / 1000).toFixed(3)} by zone "${limit.zone}"`);
      return fail(status);
    }
    store[id] = { excess, last: now };
    if (!limit.nodelay && excess > limit.delay * 1000) wait(Math.round((excess - limit.delay * 1000) / zone.rate));
    return null;
  }

  /** Переход внутри nginx на другой адрес (try_files, index, error_page). */
  function internal(uri, code = null) {
    const target = vars(uri);
    const [path, args] = target.split(/\?(.*)/s);
    state.uri = path.startsWith('@') ? path : normalizeUri(path);
    if (args !== undefined) state.args = args;
    const result = run();
    if (code && result.code === 200) return { ...result, code, reason: REASONS[code] };
    return result;
  }

  function doReturn({ code, value }) {
    if (code === 444) {
      log(444, 0);
      return { close: true };
    }
    if (REDIRECTS.has(code)) {
      const url = vars(value ?? '');
      return url.startsWith('/') ? page(code, { location: absolute(url) }) : page(code, { late: url });
    }
    if (value === undefined) return code >= 400 ? fail(code) : finish(code, [['Content-Type', 'text/plain'], ['Content-Length', '0']], '');
    const body = vars(value);
    return finish(code, [['Content-Type', typeOf(state.uri)], ['Content-Length', String(utf8(body))]], body);
  }

  function typeOf(path) {
    const ext = /\.([^./]+)$/.exec(path)?.[1]?.toLowerCase();
    return (ext && model.types?.[ext]) ?? conf().defaultType;
  }

  /** Путь на диске для адреса: alias заменяет префикс location, root — дописывается спереди. */
  function diskPath(uri) {
    const c = conf();
    const location = state.location;
    if (c.alias && location) {
      if (location.mod === '~' || location.mod === '~*') return vars(c.alias);
      return `${c.alias}${uri.slice(location.path.length)}`;
    }
    return `${vars(c.root ?? '/usr/share/nginx/html')}${uri}`.replace(/\/{2,}/g, '/');
  }

  function tryFiles(list) {
    for (const item of list.slice(0, -1)) {
      // «$uri/» — проверка каталога; адрес дальше — без этого слеша (у /docs статика ответит 301)
      const dir = item.endsWith('/');
      const uri = dir ? vars(item.slice(0, -1)) : vars(item);
      const path = diskPath(uri);
      const node = env.file(path.replace(/\/$/, '') || '/');
      // файл без прав на чтение тоже «есть» — дальше open() даст 403
      if (dir ? node.type === 'dir' : node.type === 'file' || node.error === 'EACCES') {
        state.uri = uri;
        return serveStatic();
      }
    }
    const last = list.at(-1);
    if (/^=\d+$/.test(last)) return fail(Number(last.slice(1)));
    return internal(last);
  }

  function serveStatic() {
    if (!['GET', 'HEAD'].includes(request.method)) return page(405);
    const c = conf();
    const path = diskPath(state.uri);
    if (state.uri.endsWith('/')) {
      for (const name of c.index) {
        const candidate = name.startsWith('/') ? name : `${path}${name}`;
        if (env.file(candidate).type === 'file') return internal(name.startsWith('/') ? name : `${state.uri}${name}`);
      }
      const dir = env.file(path.replace(/\/$/, '') || '/');
      if (dir.type === 'dir') {
        errorLog(`directory index of "${path}" is forbidden`);
        return fail(403);
      }
      errorLog(`"${path}${c.index[0]}" is not found (2: No such file or directory)`);
      return fail(404);
    }
    const node = env.file(path);
    if (node.type === 'dir') {
      return page(301, { location: absolute(`${state.uri}/${state.args === null ? '' : `?${state.args}`}`) });
    }
    if (node.error) {
      const denied = node.error === 'EACCES';
      errorLog(`open() "${path}" failed (${denied ? '13: Permission denied' : '2: No such file or directory'})`);
      return fail(denied ? 403 : 404);
    }
    const size = node.size ?? utf8(node.text ?? '');
    const mtime = Math.floor((node.mtime ?? env.now()) / 1000);
    return finish(200, [
      ['Content-Type', typeOf(path)], ['Content-Length', String(size)], ['Last-Modified', new Date(mtime * 1000).toUTCString()],
    ], node.text ?? '', { after: [['ETag', `"${mtime.toString(16)}-${size.toString(16)}"`], ['Accept-Ranges', 'bytes']] });
  }

  /**
   * proxy_pass: апстрим (upstream — по кругу, упавший пропускается 10 с, как max_fails=1
   * fail_timeout=10s; один сервер не помечается), ошибка соединения или таймаут — следующий.
   * Заголовки к приложению: Host $proxy_host, Connection close, proxy_set_header, заголовки клиента.
   */
  function proxy({ url, hostPort, uri: part }) {
    const location = state.location;
    const prefix = location && !location.mod ? location.path : location?.mod === '^~' || location?.mod === '=' ? location.path : null;
    let path = request.uri;
    if (part && prefix !== null) path = `${part}${state.uri.slice(prefix.length)}${state.args === null ? '' : `?${state.args}`}`;
    const scheme = url.split('://')[0];
    const group = model.upstreams?.[hostPort];
    const peers = group ?? [hostPort];
    const shown = (peer) => (peer.startsWith('unix:') ? peer.replace(/:$/, '') : peer);
    const headers = { Host: hostPort.startsWith('unix:') ? 'localhost' : hostPort.replace(/:80$/, ''), Connection: 'close' };
    for (const [name, value] of conf().proxyHeaders) {
      const key = Object.keys(headers).find((item) => item.toLowerCase() === name.toLowerCase());
      if (key) delete headers[key];
      const text = vars(value);
      if (text !== '') headers[name] = text;
    }
    for (const [name, value] of Object.entries(request.headers ?? {})) {
      if (/^(host|connection)$/i.test(name) || Object.keys(headers).some((key) => key.toLowerCase() === name.toLowerCase())) continue;
      headers[name] = value;
    }
    state.upstream = { addrs: [], statuses: [], times: [] };
    const down = env.peers ?? {};
    const start = group ? (env.next?.(hostPort) ?? 0) : 0;
    const order = peers.map((_, k) => peers[(start + k) % peers.length]);
    const alive = order.filter((peer) => peers.length === 1 || !(down[`${hostPort} ${peer}`] > env.now()));
    if (!alive.length) {
      state.upstream = { addrs: [hostPort], statuses: [502], times: [0] };
      errorLog('no live upstreams while connecting to upstream', { upstream: `${scheme}://${hostPort}${path}` });
      return fail(502);
    }
    let failure = 502;
    for (const peer of alive) {
      const upstreamUrl = `${scheme}://${shown(peer)}${path}`;
      const markDown = () => {
        if (peers.length > 1) down[`${hostPort} ${peer}`] = env.now() + 10000;
      };
      const answer = env.upstream(peer, { method: request.method, path, headers, body: request.body });
      state.upstream.addrs.push(shown(peer));
      if (answer.error) {
        const text = answer.error === 'nosocket'
          ? `connect() to ${shown(peer)} failed (2: No such file or directory) while connecting to upstream`
          : answer.error === 'denied'
            ? `connect() to ${shown(peer)} failed (13: Permission denied) while connecting to upstream`
            : 'connect() failed (111: Connection refused) while connecting to upstream';
        errorLog(text, { upstream: upstreamUrl });
        state.upstream.statuses.push(502);
        state.upstream.times.push(0);
        markDown();
        failure = 502;
        continue;
      }
      const timeout = conf().readTimeout;
      if (answer.delay && answer.delay > timeout) {
        wait(timeout);
        errorLog('upstream timed out (110: Connection timed out) while reading response header from upstream', { upstream: upstreamUrl });
        state.upstream.statuses.push(504);
        state.upstream.times.push(timeout);
        markDown();
        failure = 504;
        // POST после отправки тела на следующий сервер не передаётся (неидемпотентный)
        if (!['GET', 'HEAD'].includes(request.method)) break;
        continue;
      }
      if (answer.delay) wait(answer.delay);
      state.upstream.statuses.push(answer.code);
      state.upstream.times.push((answer.delay ?? 0) + 1);
      const passed = answer.headers.filter(([name]) => !['server', 'date', 'connection', 'keep-alive', 'transfer-encoding'].includes(name.toLowerCase()));
      return finish(answer.code, passed, answer.body ?? '', { reason: answer.reason ?? REASONS[answer.code] });
    }
    return fail(failure);
  }
}
