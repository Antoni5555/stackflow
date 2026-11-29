// Ответ nginx на запрос по модели конфига (config.js): выбор сайта, location (=, ^~, ~, ~*,
// вложенные — порядок как у nginx), return, try_files, index, файлы, proxy_pass, error_page,
// client_max_body_size (413), proxy_read_timeout (504), add_header (always). Окружение (файлы,
// приложение, журналы, часы) даёт вызывающий: сервер Linux-симулятора или контейнер Docker.

import { compileRegex } from './config.js';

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
 * → ответ | {error}, accessLog(path, запись), errorLog(текст, поля), advance(мс), now()}.
 * → {code, reason, headers: [[имя, значение]], body} | {close: true} (444).
 */
export function respond(model, request, env) {
  const server = selectServer(model, request);
  const [rawPath, query = null] = request.uri.split(/\?(.*)/s);
  const hostName = String(request.host ?? '').replace(/:\d+$/, '').toLowerCase();
  const serverName = server?.names[0] ?? '';
  const state = {
    uri: normalizeUri(rawPath), args: query, captures: null, location: null, redirects: 0, errorPage: false,
  };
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
    if (name.startsWith('http_')) {
      const header = name.slice(5).replace(/_/g, '-');
      return Object.entries(request.headers ?? {}).find(([key]) => key.toLowerCase() === header)?.[1] ?? '';
    }
    if (name.startsWith('arg_')) return new URLSearchParams(state.args ?? '').get(name.slice(4)) ?? '';
    return '';
  });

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
    const ranges = after.filter(([name]) => name === 'Accept-Ranges');
    list.push(...after.filter(([name]) => name !== 'Accept-Ranges'), ...extra, ...ranges);
    const bytes = request.method === 'HEAD' ? 0 : utf8(body);
    log(code, bytes);
    return { code, reason, headers: list, body: request.method === 'HEAD' ? '' : body };
  };
  const log = (code, bytes) => {
    const path = conf().access;
    if (path) env.accessLog(path, { client: request.client, method: request.method, uri: request.uri, code, bytes });
  };
  const page = (code, { location = null, late = null } = {}) => {
    const body = errorPage(code, conf().tokens ? env.server : 'nginx');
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
      env.errorLog(`rewrite or internal redirection cycle while internally redirecting to "${state.uri}"`, fields());
      return page(500);
    }
    const found = state.uri.startsWith('@')
      ? { location: server.locations.find((item) => item.path === state.uri) }
      : findLocation(server.locations, state.uri);
    state.location = found?.location ?? null;
    state.captures = found?.captures ?? null;
    const c = conf();
    if (request.body && c.maxBody && request.body.size > c.maxBody) {
      env.errorLog(`client intended to send too large body: ${request.body.size} bytes`, fields());
      return page(413);
    }
    if (c.ret) return doReturn(c.ret);
    if (c.tryFiles) return tryFiles(c.tryFiles);
    if (c.proxy) return proxy(c.proxy);
    return serveStatic();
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
        env.errorLog(`directory index of "${path}" is forbidden`, fields());
        return fail(403);
      }
      env.errorLog(`"${path}${c.index[0]}" is not found (2: No such file or directory)`, fields());
      return fail(404);
    }
    const node = env.file(path);
    if (node.type === 'dir') {
      return page(301, { location: absolute(`${state.uri}/${state.args === null ? '' : `?${state.args}`}`) });
    }
    if (node.error) {
      const denied = node.error === 'EACCES';
      env.errorLog(`open() "${path}" failed (${denied ? '13: Permission denied' : '2: No such file or directory'})`, fields());
      return fail(denied ? 403 : 404);
    }
    const size = node.size ?? utf8(node.text ?? '');
    const mtime = Math.floor((node.mtime ?? env.now()) / 1000);
    return finish(200, [
      ['Content-Type', typeOf(path)], ['Content-Length', String(size)], ['Last-Modified', new Date(mtime * 1000).toUTCString()],
    ], node.text ?? '', { after: [['ETag', `"${mtime.toString(16)}-${size.toString(16)}"`], ['Accept-Ranges', 'bytes']] });
  }

  function proxy({ url, hostPort, uri: part }) {
    const location = state.location;
    const prefix = location && !location.mod ? location.path : location?.mod === '^~' || location?.mod === '=' ? location.path : null;
    let path = request.uri;
    if (part && prefix !== null) path = `${part}${state.uri.slice(prefix.length)}${state.args === null ? '' : `?${state.args}`}`;
    const servers = model.upstreams?.[hostPort];
    const target = servers ? servers[(env.next?.(hostPort) ?? 0) % servers.length] : hostPort;
    const upstreamUrl = `${url.split('://')[0]}://${servers ? target : hostPort}${path}`;
    const headers = Object.fromEntries([['Host', servers ? hostPort : hostPort.replace(/:80$/, '')], ['Connection', 'close'],
      ...conf().proxyHeaders.map(([name, value]) => [name, vars(value)])].filter(([, value]) => value !== ''));
    const answer = env.upstream(target, { method: request.method, path, headers, body: request.body, client: request.client });
    if (answer.error) {
      const text = answer.error === 'nosocket'
        ? `connect() to ${target} failed (2: No such file or directory) while connecting to upstream`
        : answer.error === 'denied'
          ? `connect() to ${target} failed (13: Permission denied) while connecting to upstream`
          : 'connect() failed (111: Connection refused) while connecting to upstream';
      env.errorLog(text, fields({ upstream: upstreamUrl }));
      return fail(502);
    }
    const timeout = conf().readTimeout;
    if (answer.delay && answer.delay > timeout) {
      env.advance?.(timeout);
      env.errorLog('upstream timed out (110: Connection timed out) while reading response header from upstream', fields({ upstream: upstreamUrl }));
      return fail(504);
    }
    if (answer.delay) env.advance?.(answer.delay);
    if (answer.reset) {
      env.errorLog('upstream prematurely closed connection while reading response header from upstream', fields({ upstream: upstreamUrl }));
      return fail(502);
    }
    const passed = answer.headers.filter(([name]) => !['server', 'date', 'connection', 'keep-alive', 'transfer-encoding'].includes(name.toLowerCase()));
    return finish(answer.code, passed, answer.body ?? '', { reason: answer.reason ?? REASONS[answer.code] });
  }
}
