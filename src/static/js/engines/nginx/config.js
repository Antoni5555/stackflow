// Конфиг nginx: разбор, как у настоящего, — по одной директиве, первая ошибка с файлом и
// строкой (строка — где стоит завершающий «;», «{» или «}»), include, проверки после разбора
// (адреса upstream, повторы location, переменные, default_server) и модель для ответов.
// Тексты ошибок сняты с nginx 1.24 (Ubuntu 24.04) и 1.27 (образ Docker).

/** Ошибка конфига: text и место {file, line} (у «unknown variable» места нет). */
export class ConfError {
  constructor(text, where = null) {
    this.text = text;
    this.where = where;
  }

  get message() {
    return this.where ? `${this.text} in ${this.where.file}:${this.where.line}` : this.text;
  }
}

// --- директивы: где можно (M main, E events, H http, S server, L location, I if, U upstream),
// --- сколько аргументов, тип значения; B — блок ---

const D = (ctx, args, kind = null) => ({ ctx, args, kind });
const DIRECTIVES = {
  user: D('M', '1-2'), worker_processes: D('M', '1'), pid: D('M', '1'), error_log: D('MHSL', '1-2'),
  include: D('MEHSLIU', '1'), load_module: D('M', '1'), worker_rlimit_nofile: D('M', '1'),
  daemon: D('M', '1', 'flag'), master_process: D('M', '1', 'flag'), env: D('M', '1'), pcre_jit: D('M', '1', 'flag'),
  events: D('M', '0', 'block'), http: D('M', '0', 'block'),
  worker_connections: D('E', '1'), multi_accept: D('E', '1', 'flag'), use: D('E', '1'),
  server: D('HU', '0+', 'server'), upstream: D('H', '1', 'block'), types: D('HSL', '0', 'block'),
  map: D('H', '2', 'block'), location: D('SL', '1-2', 'block'), if: D('SL', '1+', 'block'),
  limit_except: D('L', '1+', 'block'),
  listen: D('S', '1+'), server_name: D('S', '1+'),
  sendfile: D('HSLI', '1', 'flag'), tcp_nopush: D('HSL', '1', 'flag'), tcp_nodelay: D('HSL', '1', 'flag'),
  types_hash_max_size: D('HSL', '1'), types_hash_bucket_size: D('HSL', '1'),
  server_names_hash_bucket_size: D('H', '1'), server_names_hash_max_size: D('H', '1'),
  server_tokens: D('HSL', '1'), server_name_in_redirect: D('HSL', '1', 'flag'), port_in_redirect: D('HSL', '1', 'flag'),
  absolute_redirect: D('HSL', '1', 'flag'), default_type: D('HSL', '1'), charset: D('HSLI', '1'),
  keepalive_timeout: D('HSL', '1-2', 'time'), keepalive_requests: D('HSL', '1'), send_timeout: D('HSL', '1', 'time'),
  client_max_body_size: D('HSL', '1', 'size'), client_body_buffer_size: D('HSL', '1', 'size'),
  client_body_timeout: D('HSL', '1', 'time'), client_header_timeout: D('HS', '1', 'time'),
  client_header_buffer_size: D('HS', '1', 'size'), large_client_header_buffers: D('HS', '2'),
  root: D('HSLI', '1'), alias: D('L', '1'), index: D('HSL', '1+'), autoindex: D('HSL', '1', 'flag'),
  try_files: D('SL', '2+'), error_page: D('HSLI', '2+'), internal: D('L', '0'), etag: D('HSL', '1', 'flag'),
  return: D('SLI', '1-2'), rewrite: D('SLI', '2-3'), set: D('SLI', '2'), break: D('SLI', '0'),
  add_header: D('HSLI', '2-3'), expires: D('HSLI', '1-2'),
  access_log: D('HSLI', '1+'), log_format: D('H', '2+'), log_not_found: D('HSL', '1', 'flag'),
  open_file_cache: D('HSL', '1-2'),
  ssl_protocols: D('HS', '1+'), ssl_prefer_server_ciphers: D('HS', '1', 'flag'), ssl_certificate: D('HS', '1'),
  ssl_certificate_key: D('HS', '1'), ssl_ciphers: D('HS', '1'), ssl_session_cache: D('HS', '1+'),
  ssl_session_timeout: D('HS', '1', 'time'), ssl_session_tickets: D('HS', '1', 'flag'), ssl_dhparam: D('HS', '1'),
  ssl_stapling: D('HS', '1', 'flag'), ssl_stapling_verify: D('HS', '1', 'flag'), ssl_trusted_certificate: D('HS', '1'),
  gzip: D('HSLI', '1', 'flag'), gzip_vary: D('HSL', '1', 'flag'), gzip_proxied: D('HSL', '1+'),
  gzip_comp_level: D('HSL', '1'), gzip_buffers: D('HSL', '2'), gzip_http_version: D('HSL', '1'),
  gzip_types: D('HSL', '1+'), gzip_min_length: D('HSL', '1'), gzip_disable: D('HSL', '1+'), gzip_static: D('HSL', '1'),
  proxy_pass: D('LI', '1'), proxy_set_header: D('HSL', '2'), proxy_read_timeout: D('HSL', '1', 'time'),
  proxy_connect_timeout: D('HSL', '1', 'time'), proxy_send_timeout: D('HSL', '1', 'time'),
  proxy_redirect: D('HSL', '1-2'), proxy_buffering: D('HSL', '1', 'flag'), proxy_http_version: D('HSL', '1'),
  proxy_hide_header: D('HSL', '1'), proxy_pass_header: D('HSL', '1'), proxy_intercept_errors: D('HSL', '1', 'flag'),
  proxy_buffers: D('HSL', '2'), proxy_buffer_size: D('HSL', '1', 'size'), proxy_request_buffering: D('HSL', '1', 'flag'),
  proxy_cache_path: D('H', '2+'), proxy_cache: D('HSL', '1'), proxy_cache_key: D('HSL', '1'),
  proxy_cache_valid: D('HSL', '1+'), proxy_cache_bypass: D('HSL', '1+'), proxy_no_cache: D('HSL', '1+'),
  proxy_cache_use_stale: D('HSL', '1+'), proxy_cache_lock: D('HSL', '1', 'flag'),
  proxy_cache_background_update: D('HSL', '1', 'flag'), proxy_cache_methods: D('HSL', '1+'),
  allow: D('HSLX', '1'), deny: D('HSLX', '1'), limit_req_zone: D('H', '3+'), limit_req: D('HSL', '1-3'),
  limit_req_status: D('HSL', '1'), limit_conn_zone: D('H', '2'), limit_conn: D('HSL', '2'),
  real_ip_header: D('HSL', '1'), set_real_ip_from: D('HSL', '1'), resolver: D('HSL', '1+'),
  auth_basic: D('HSL', '1'), auth_basic_user_file: D('HSL', '1'), stub_status: D('SL', '0-1'),
  fastcgi_pass: D('LI', '1'), fastcgi_param: D('HSL', '2-3'), fastcgi_index: D('HSL', '1'),
  fastcgi_split_path_info: D('L', '1'), uwsgi_pass: D('LI', '1'), uwsgi_param: D('HSL', '2-3'),
  keepalive: D('U', '1'), least_conn: D('U', '0'), ip_hash: D('U', '0'), hash: D('U', '1-2'),
  zone: D('U', '1-2'), http2: D('HS', '1', 'flag'), merge_slashes: D('HS', '1', 'flag'),
};

// одно значение на уровень: второе — «directive is duplicate»
const SINGLE = new Set([
  'user', 'worker_processes', 'pid', 'worker_connections', 'sendfile', 'tcp_nopush', 'tcp_nodelay',
  'types_hash_max_size', 'server_tokens', 'default_type', 'charset', 'keepalive_timeout', 'client_max_body_size',
  'client_body_buffer_size', 'root', 'alias', 'autoindex', 'try_files', 'proxy_pass', 'proxy_read_timeout',
  'proxy_connect_timeout', 'proxy_send_timeout', 'proxy_buffering', 'proxy_http_version', 'gzip', 'gzip_vary',
  'gzip_comp_level', 'gzip_min_length', 'ssl_certificate_key', 'ssl_prefer_server_ciphers', 'proxy_cache',
  'proxy_cache_key', 'limit_req_status', 'expires', 'server_name_in_redirect', 'port_in_redirect', 'etag',
  'fastcgi_pass', 'uwsgi_pass', 'internal', 'auth_basic', 'auth_basic_user_file',
]);

const LISTEN_PARAMS = /^(default_server|default|ssl|http2|quic|proxy_protocol|reuseport|deferred|bind|ipv6only=(on|off)|backlog=-?\d+|rcvbuf=\S+|sndbuf=\S+|so_keepalive=\S+|fastopen=\d+|accept_filter=\S+|setfib=\d+)$/;

// --- переменные: известные имена и семейства ---

const VARIABLES = new Set([
  'uri', 'document_uri', 'request_uri', 'args', 'query_string', 'is_args', 'host', 'hostname', 'scheme', 'https',
  'request_method', 'request', 'remote_addr', 'remote_port', 'remote_user', 'server_name', 'server_addr',
  'server_port', 'server_protocol', 'document_root', 'realpath_root', 'request_filename', 'request_body',
  'request_length', 'request_time', 'request_id', 'content_type', 'content_length', 'status', 'body_bytes_sent',
  'bytes_sent', 'time_local', 'time_iso8601', 'msec', 'nginx_version', 'pid', 'connection', 'connection_requests',
  'proxy_host', 'proxy_port', 'proxy_add_x_forwarded_for', 'binary_remote_addr', 'limit_rate', 'date_local',
  'date_gmt', 'upstream_addr', 'upstream_status', 'upstream_response_time', 'upstream_connect_time',
  'upstream_header_time', 'upstream_cache_status', 'upstream_response_length', 'gzip_ratio', 'ssl_protocol',
  'ssl_cipher', 'ssl_server_name', 'realip_remote_addr', 'limit_req_status', 'fastcgi_script_name', 'fastcgi_path_info',
]);
const VARIABLE_PREFIXES = ['http_', 'arg_', 'cookie_', 'sent_http_', 'sent_trailer_', 'upstream_http_', 'upstream_cookie_', 'upstream_trailer_'];

const variablesIn = (text) => [...String(text).matchAll(/\$(?:\{(\w+)\}|(\w+))/g)].map((m) => m[1] ?? m[2]);

// --- значения ---

const SIZE = /^(\d+)([kKmMgG]?)$/;
/** «10m» → байты; null — неверное значение. */
export function parseSize(text) {
  const match = SIZE.exec(text);
  if (!match) return null;
  return Number(match[1]) * ({ '': 1, k: 1024, m: 1024 ** 2, g: 1024 ** 3 }[match[2].toLowerCase()]);
}

const TIME_UNITS = { ms: 1, s: 1000, m: 60000, h: 3600000, d: 86400000, w: 604800000, M: 2592000000, y: 31536000000 };
/** «60s», «1m30s», «500ms», «30» (секунды) → мс; null — неверное значение. */
export function parseTime(text) {
  if (/^\d+$/.test(text)) return Number(text) * 1000;
  const parts = [...String(text).matchAll(/(\d+)(ms|[smhdwMy])/g)];
  if (!parts.length || parts.map((m) => m[0]).join('') !== text) return null;
  return parts.reduce((sum, m) => sum + Number(m[1]) * TIME_UNITS[m[2]], 0);
}

/**
 * После разбора nginx открывает журналы: папки нет — [emerg] open() … (2: …) уже после
 * «syntax is ok». dirExists(path) — есть ли папка. → ConfError или null.
 */
export function logFilesError(model, dirExists) {
  for (const path of model.logFiles ?? []) {
    const dir = path.slice(0, path.lastIndexOf('/')) || '/';
    if (!dirExists(dir)) return new ConfError(`open() "${path}" failed (2: No such file or directory)`);
  }
  return null;
}

/** Регулярное выражение nginx (PCRE) → JS; ошибка — текст как у pcre2_compile. */
export function compileRegex(source, caseless) {
  try {
    return new RegExp(source, caseless ? 'i' : '');
  } catch (e) {
    const why = /Unterminated group/.test(e.message) ? 'missing closing parenthesis'
      : /Unmatched '\)'/.test(e.message) ? 'unmatched closing parenthesis'
        : /Nothing to repeat/.test(e.message) ? 'quantifier does not follow a repeatable item'
          : /Unterminated character class/.test(e.message) ? 'missing terminating ] for character class'
            : e.message.replace(/^Invalid regular expression: \/.*\/\w*: /, '').toLowerCase();
    throw new Error(`pcre2_compile() failed: ${why} in "${source}"`);
  }
}

// --- разбор текста на слова ---

// как ngx_conf_read_token: \" \' \\ \t \r \n — спецсимволы, остальное «\x» остаётся как есть (\. в регулярках)
const ESCAPES = { '"': '"', "'": "'", '\\': '\\', t: '\t', r: '\r', n: '\n' };

/** Текст файла → [{type: 'word'|';'|'{'|'}', value, line}] и число строк в конце. */
function tokenize(text) {
  const tokens = [];
  let line = 1;
  let i = 0;
  while (i < text.length) {
    const ch = text[i];
    if (ch === '\n') {
      line += 1;
      i += 1;
    } else if (/\s/.test(ch)) {
      i += 1;
    } else if (ch === '#') {
      while (i < text.length && text[i] !== '\n') i += 1;
    } else if (ch === ';' || ch === '{' || ch === '}') {
      tokens.push({ type: ch, line });
      i += 1;
    } else if (ch === '"' || ch === "'") {
      let value = '';
      let j = i + 1;
      while (j < text.length && text[j] !== ch) {
        if (text[j] === '\\' && j + 1 < text.length) {
          value += ESCAPES[text[j + 1]] ?? `\\${text[j + 1]}`;
          j += 2;
          continue;
        }
        if (text[j] === '\n') line += 1;
        value += text[j];
        j += 1;
      }
      if (j >= text.length) return { tokens, line, open: true };
      tokens.push({ type: 'word', value, line, quoted: true });
      i = j + 1;
    } else {
      let value = '';
      while (i < text.length && !/[\s;{}]/.test(text[i])) {
        if (text[i] === '\\' && i + 1 < text.length) {
          value += ESCAPES[text[i + 1]] ?? `\\${text[i + 1]}`;
          i += 2;
        } else if (text[i] === '$' && text[i + 1] === '{') {
          const close = text.indexOf('}', i);
          const end = close === -1 ? text.length : close + 1;
          value += text.slice(i, end);
          i = end;
        } else {
          value += text[i];
          i += 1;
        }
      }
      tokens.push({ type: 'word', value, line });
    }
  }
  return { tokens, line, open: false };
}

// --- разбор ---

const newLevel = (type, extra = {}) => ({ type, set: {}, headers: null, proxyHeaders: null, errorPages: null, access: null, errorLog: null, index: null, rules: null, limits: null, ...extra });

/** Адрес allow/deny: all, IPv4/IPv6 с маской, unix: → {all} | {net, bits, v6} | null. */
export function parseRuleAddress(text) {
  if (text === 'all') return { all: true };
  if (text === 'unix:') return { unix: true };
  const [addr, bitsText, extra] = text.split('/');
  if (extra !== undefined) return null;
  const v6 = addr.includes(':');
  const max = v6 ? 128 : 32;
  if (bitsText !== undefined && (!/^\d+$/.test(bitsText) || Number(bitsText) > max)) return null;
  if (!v6 && !/^\d{1,3}(\.\d{1,3}){3}$/.test(addr)) return null;
  if (!v6 && addr.split('.').some((part) => Number(part) > 255)) return null;
  if (v6 && !/^[0-9a-f:]+$/i.test(addr)) return null;
  return { net: addr, bits: bitsText === undefined ? max : Number(bitsText), v6 };
}

/** Формат журнала combined — есть всегда (у nginx — встроенный). */
export const COMBINED = '$remote_addr - $remote_user [$time_local] "$request" $status $body_bytes_sent "$http_referer" "$http_user_agent"';
const LOG_LEVELS = ['debug', 'info', 'notice', 'warn', 'error', 'crit', 'alert', 'emerg'];

/**
 * Проверить и разобрать конфиг.
 * read(path) → текст | null (нет файла) | {denied: true} | {dir: true}; list(dir) → имена или null;
 * resolve(host) → IP (или true), если имя находится (для listen и upstream); root — запуск от root.
 * warnings — сюда дописываются предупреждения (и до ошибки тоже).
 * Возвращает {model, files: [{path, text}], warnings} или бросает ConfError.
 */
export function parseConfig({ read, list, resolve, conf = '/etc/nginx/nginx.conf', prefix = '/etc/nginx/', root = true, warnings = [] }) {
  const files = [];
  const main = newLevel('M');
  const state = {
    stack: [main], http: null, events: false, upstreams: [], implicit: [], locations: [], variables: [], servers: [],
    formats: { combined: { text: COMBINED, escape: 'default' } }, logFiles: ['/var/log/nginx/error.log'],
    zones: {},   // limit_req_zone: {имя: {key, rate (запросов в секунду), defined}}
  };
  const fail = (text, where) => {
    throw new ConfError(text, where);
  };

  const openFile = (path, where) => {
    const text = read(path);
    if (text === null) fail(`open() "${path}" failed (2: No such file or directory)`, where);
    if (text.dir) fail(`pread() "${path}" failed (21: Is a directory)`, where);
    if (typeof text !== 'string') fail(`open() "${path}" failed (13: Permission denied)`, where);
    files.push({ path, text });
    return text;
  };

  function include(pattern, where) {
    const path = pattern.startsWith('/') ? pattern : `${prefix}${pattern}`;
    if (!/[*?[]/.test(path)) {
      parseText(path, openFile(path, where));
      return;
    }
    const slash = path.lastIndexOf('/');
    const dir = path.slice(0, slash) || '/';
    const mask = new RegExp(`^${path.slice(slash + 1).replace(/[.+^${}()|\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.')}$`);
    // как glob(): битая ссылка в sites-enabled тоже попадает в список — и open() падает
    for (const name of (list(dir) ?? []).filter((item) => mask.test(item) && !item.startsWith('.')).sort()) {
      const file = `${dir === '/' ? '' : dir}/${name}`;
      parseText(file, openFile(file, where));
    }
  }

  function parseText(file, text) {
    const { tokens, line: lastLine, open } = tokenize(text);
    const start = state.stack.length;
    let words = [];
    for (const token of tokens) {
      if (token.type === 'word') {
        words.push(token.value);
        continue;
      }
      const where = { file, line: token.line };
      if (token.type === '}') {
        if (words.length || state.stack.length === start) fail('unexpected "}"', where);
        closeBlock(state.stack.pop());
        continue;
      }
      if (!words.length) fail(`unexpected "${token.type}"`, where);
      directive(words, token.type === '{', where);
      words = [];
    }
    const end = { file, line: lastLine };
    if (open || words.length) fail('unexpected end of file, expecting ";" or "}"', end);
    if (state.stack.length > start) fail('unexpected end of file, expecting "}"', end);
  }

  function directive(words, block, where) {
    const [name, ...args] = words;
    const level = state.stack.at(-1);
    if (level.type === 'T') {                    // types { text/html html htm; }
      if (block) fail(`unexpected "{"`, where);
      for (const ext of args) level.types[ext.toLowerCase()] ??= name;
      return;
    }
    if (level.type === 'P') {                    // map: строки «значение результат;»
      if (block) fail(`unexpected "{"`, where);
      return;
    }
    const spec = DIRECTIVES[name];
    if (!spec) fail(`unknown directive "${name}"`, where);
    if (!spec.ctx.includes(level.type)) fail(`"${name}" directive is not allowed here`, where);
    const isBlock = spec.kind === 'block' || (spec.kind === 'server' && level.type === 'H');
    if (!isBlock && block) fail(`directive "${name}" is not terminated by ";"`, where);
    if (isBlock && !block) fail(`directive "${name}" has no opening "{"`, where);
    const [min, max] = spec.args.endsWith('+') ? [Number(spec.args.slice(0, -1)), Infinity]
      : spec.args.includes('-') ? spec.args.split('-').map(Number) : [Number(spec.args), Number(spec.args)];
    if (args.length < min || args.length > max) fail(`invalid number of arguments in "${name}" directive`, where);
    if (spec.kind === 'flag' && !['on', 'off'].includes(args[0])) {
      fail(`invalid value "${args[0]}" in "${name}" directive, it must be "on" or "off"`, where);
    }
    if (spec.kind === 'size' && parseSize(args[0]) === null) fail(`"${name}" directive invalid value`, where);
    if (spec.kind === 'time' && args.some((arg) => parseTime(arg) === null)) fail(`"${name}" directive invalid value`, where);
    if (SINGLE.has(name)) {
      if (name in level.set) fail(`"${name}" directive is duplicate`, where);
      const other = { root: 'alias', alias: 'root' }[name];
      if (other && other in level.set) fail(`"${name}" directive is duplicate, "${other}" directive was specified earlier`, where);
    }
    const handler = HANDLERS[name];
    if (handler) handler(args, level, where);
    else if (spec.kind !== 'block') level.set[name] = args;
    if (isBlock) {
      if (name === 'events') state.events = true;
      if (!handler) state.stack.push(newLevel({ events: 'E', types: 'T', map: 'P', limit_except: 'X' }[name] ?? 'X', { types: {} }));
    }
  }

  const remember = (args, where) => state.variables.push({ args, where });

  const HANDLERS = {
    include: (args, level, where) => include(args[0], where),
    user: (args, level, where) => {
      level.set.user = args;
      if (!root) warnings.push(`the "user" directive makes sense only if the master process runs with super-user privileges, ignored in ${where.file}:${where.line}`);
    },
    http: () => {
      state.http = newLevel('H', { types: {}, servers: [] });
      state.stack.push(state.http);
    },
    types: (args, level) => {
      const types = {};
      state.stack.push({ type: 'T', types, close: () => { level.typeMap = { ...(level.typeMap ?? {}), ...types }; } });
    },
    upstream: (args, level, where) => {
      const upstream = newLevel('U', { name: args[0], servers: [], where });
      state.upstreams.push(upstream);
      state.stack.push(upstream);
    },
    server: (args, level, where) => {
      if (level.type === 'U') {
        if (!args.length) fail('invalid number of arguments in "server" directive', where);
        const address = args[0];
        if (!address.startsWith('unix:')) {
          const host = address.replace(/:\d+$/, '').replace(/^\[|\]$/g, '');
          if (!resolve(host)) fail(`host not found in upstream "${address}"`, where);
        }
        level.servers.push(address);
        return;
      }
      if (args.length) fail('invalid number of arguments in "server" directive', where);
      const server = newLevel('S', { listen: [], names: [], locations: [], where, parent: level });
      state.servers.push(server);
      level.servers.push(server);
      state.stack.push(server);
    },
    listen: (args, level, where) => {
      const raw = args[0];
      let host = '0.0.0.0';
      let port = 80;
      if (raw.startsWith('unix:')) {
        host = raw;
        port = null;
      } else {
        const match = /^(?:\[([^\]]*)\]|([^:\[\]]*))(?::(.*))?$/.exec(raw);
        const hostPart = match?.[1] !== undefined ? `[${match[1]}]` : match?.[2] ?? '';
        let portText = match?.[3];
        if (portText === undefined && /^\d+$/.test(hostPart)) portText = hostPart;
        if (portText !== undefined) {
          if (!/^\d+$/.test(portText) || Number(portText) < 1 || Number(portText) > 65535) fail(`invalid port in "${raw}" of the "listen" directive`, where);
          port = Number(portText);
        }
        if (portText === undefined || portText !== hostPart) {
          if (hostPart.startsWith('[')) host = hostPart === '[::0]' ? '[::]' : hostPart;
          else if (hostPart === '*' || hostPart === '') host = '0.0.0.0';
          else if (/^\d+\.\d+\.\d+\.\d+$/.test(hostPart)) host = hostPart;
          else if (hostPart === 'localhost') host = '127.0.0.1';
          else {
            const ip = resolve(hostPart);
            if (!ip) fail(`host not found in "${raw}" of the "listen" directive`, where);
            host = typeof ip === 'string' ? ip : '0.0.0.0';
          }
        }
      }
      for (const param of args.slice(1)) if (!LISTEN_PARAMS.test(param)) fail(`invalid parameter "${param}"`, where);
      level.listen.push({ host, port, isDefault: args.includes('default_server') || args.includes('default'), ssl: args.includes('ssl'), where });
    },
    server_name: (args, level) => level.names.push(...args.map((name) => name.toLowerCase())),
    location: (args, level, where) => {
      let [mod, path] = args.length === 2 ? args : ['', args[0]];
      if (args.length === 2 && !['=', '~', '~*', '^~'].includes(mod)) fail(`invalid location modifier "${mod}"`, where);
      if (args.length === 1) {
        const glued = /^(=|\^~|~\*|~)(.+)$/.exec(path);
        if (glued) [, mod, path] = glued;
      }
      const regex = mod === '~' || mod === '~*';
      if (regex) {
        try {
          compileRegex(path, mod === '~*');
        } catch (e) {
          fail(e.message, where);
        }
      }
      const named = path.startsWith('@');
      if (level.type === 'L') {
        if (level.mod === '=') fail(`location "${path}" could not be inside the exact location "${level.path}"`, where);
        if (level.named) fail(`location "${path}" could not be inside the named location "${level.path}"`, where);
        if (named) fail(`named location "${path}" can be on the server level only`, where);
        if (!regex && !path.startsWith(level.path)) fail(`location "${path}" is outside location "${level.path}"`, where);
      }
      const location = newLevel('L', { mod, path, named, regex, locations: [], where, parent: level });
      level.locations.push(location);
      state.locations.push(location);
      state.stack.push(location);
    },
    if: (args, level, where) => {
      state.stack.push(newLevel('I', { where, parent: level, ignored: true }));
    },
    map: (args) => {
      state.variables.push({ define: args[1].replace(/^\$/, '') });
      state.stack.push({ type: 'P' });
    },
    set: (args, level, where) => {
      state.variables.push({ define: args[0].replace(/^\$/, '') });
      remember([args[1]], where);
    },
    proxy_pass: (args, level, where) => {
      const url = args[0];
      const match = /^(https?):\/\/(unix:[^:]*:?|[^/]*)(.*)$/i.exec(url);
      if (!match) fail('invalid URL prefix', where);
      const [, scheme, hostPort, uri] = match;
      const hasVars = /\$/.test(url);
      if (uri && !hasVars && (level.type === 'I' || level.regex || level.named)) {
        fail('"proxy_pass" cannot have URI part in location given by regular expression, or inside named location, or inside "if" statement, or inside "limit_except" block', where);
      }
      level.set.proxy_pass = { url, scheme: scheme.toLowerCase(), hostPort, uri };
      if (!hasVars && !hostPort.startsWith('unix:')) {
        state.implicit.push({ host: hostPort.replace(/:\d+$/, '').replace(/^\[|\]$/g, ''), named: !/:\d+$/.test(hostPort), where });
      }
      remember(args, where);
    },
    return: (args, level, where) => {
      let code;
      let value = args[1];
      if (/^\d+$/.test(args[0]) && Number(args[0]) <= 999) code = Number(args[0]);
      else if (args.length === 1 && /^(https?:\/\/|\$scheme)/.test(args[0])) {
        code = 302;
        value = args[0];
      } else fail(`invalid return code "${args[0]}"`, where);
      level.set.return ??= { code, value };
      remember(args, where);
    },
    rewrite: (args, level, where) => {
      try {
        compileRegex(args[0], false);
      } catch (e) {
        fail(e.message, where);
      }
      if (args[2] && !['last', 'break', 'redirect', 'permanent'].includes(args[2])) fail(`invalid parameter "${args[2]}"`, where);
      remember([args[1]], where);
    },
    try_files: (args, level, where) => {
      level.set.try_files = args;
      remember(args, where);
    },
    add_header: (args, level, where) => {
      if (args[2] && args[2] !== 'always') fail(`invalid parameter "${args[2]}"`, where);
      (level.headers ??= []).push({ name: args[0], value: args[1], always: args[2] === 'always' });
      remember([args[1]], where);
    },
    proxy_set_header: (args, level, where) => {
      (level.proxyHeaders ??= []).push([args[0], args[1]]);
      remember([args[1]], where);
    },
    error_page: (args, level, where) => {
      const uri = args.at(-1);
      let to = null;
      const codes = [];
      for (const item of args.slice(0, -1)) {
        if (item.startsWith('=')) {
          to = item.length > 1 ? Number(item.slice(1)) : 0;
          continue;
        }
        if (!/^\d+$/.test(item)) fail(`invalid value "${item}"`, where);
        if (Number(item) < 300 || Number(item) > 599) fail(`value "${item}" must be between 300 and 599`, where);
        codes.push(Number(item));
      }
      level.errorPages ??= {};
      for (const code of codes) level.errorPages[code] = { uri, to };
    },
    index: (args, level) => {
      (level.index ??= []).push(...args);
    },
    // несколько access_log на уровне — пишутся все; формат ищется сразу (объявлен выше — или ошибка)
    access_log: (args, level, where) => {
      if (args[0] === 'off') {
        level.access = [];
        return;
      }
      const format = args[1] && !args[1].includes('=') ? args[1] : 'combined';
      if (!(format in state.formats)) fail(`unknown log format "${format}"`, where);
      (level.access ??= []).push({ path: args[0], format });
      state.logFiles.push(args[0]);
      remember([args[0]], where);
    },
    log_format: (args, level, where) => {
      const [name, ...rest] = args;
      const escape = rest[0]?.startsWith('escape=') ? rest.shift().slice(7) : 'default';
      if (!['default', 'json', 'none'].includes(escape)) fail(`unknown log format escaping "${escape}"`, where);
      if (!rest.length) fail('invalid number of arguments in "log_format" directive', where);
      if (name in state.formats) fail(`duplicate "log_format" name "${name}"`, where);
      state.formats[name] = { text: rest.join(''), escape };
      remember(rest, where);
    },
    error_log: (args, level, where) => {
      if (args[1] && !LOG_LEVELS.includes(args[1])) fail(`invalid log level "${args[1]}"`, where);
      level.errorLog = args[0];
      if (args[0] !== 'stderr' && !args[0].startsWith('syslog:')) state.logFiles.push(args[0]);
    },
    root: (args, level, where) => {
      level.set.root = args;
      remember(args, where);
    },
    alias: (args, level, where) => {
      level.set.alias = args;
      remember(args, where);
    },
    allow: (args, level, where) => {
      if (!parseRuleAddress(args[0])) fail(`invalid parameter "${args[0]}"`, where);
      (level.rules ??= []).push(['allow', args[0]]);
    },
    deny: (args, level, where) => {
      if (!parseRuleAddress(args[0])) fail(`invalid parameter "${args[0]}"`, where);
      (level.rules ??= []).push(['deny', args[0]]);
    },
    // limit_req_zone ключ zone=имя:размер rate=Nr/s|r/m
    limit_req_zone: (args, level, where) => {
      const [key, ...rest] = args;
      let name = null;
      let rate = null;
      for (const arg of rest) {
        if (arg.startsWith('zone=')) {
          const match = /^zone=([^:]+):(\d+[kKmM]?)$/.exec(arg);
          if (!match) fail(`invalid zone size "${arg}"`, where);
          name = match[1];
        } else if (arg.startsWith('rate=')) {
          const match = /^rate=(\d+)r\/([sm])$/.exec(arg);
          if (!match || !Number(match[1])) fail(`invalid rate "${arg}"`, where);
          rate = Number(match[1]) * (match[2] === 's' ? 1 : 1 / 60);
        } else if (arg !== 'sync') fail(`invalid parameter "${arg}"`, where);
      }
      if (!name) fail('"limit_req_zone" must have "zone" parameter', where);
      if (rate === null) rate = 1;
      const old = state.zones[name];
      if (old && old.key !== key) fail(`limit_req_zone "${name}" is already bound to key "${old.key}"`, where);
      if (old?.defined) fail(`duplicate zone "${name}"`, where);
      state.zones[name] = { key, rate, defined: true };
      remember([key], where);
    },
    limit_req: (args, level, where) => {
      let zone = null;
      let burst = 0;
      let delay = 0;
      let nodelay = false;
      for (const arg of args) {
        if (arg.startsWith('zone=')) zone = arg.slice(5);
        else if (arg.startsWith('burst=')) {
          if (!/^\d+$/.test(arg.slice(6))) fail(`invalid burst value "${arg}"`, where);
          burst = Number(arg.slice(6));
        } else if (arg.startsWith('delay=')) {
          if (!/^\d+$/.test(arg.slice(6))) fail(`invalid delay value "${arg}"`, where);
          delay = Number(arg.slice(6));
        } else if (arg === 'nodelay') nodelay = true;
        else fail(`invalid parameter "${arg}"`, where);
      }
      if (!zone) fail('"limit_req" must have "zone" parameter', where);
      state.zones[zone] ??= { used: where };
      (level.limits ??= []).push({ zone, burst, delay, nodelay });
    },
    limit_req_status: (args, level, where) => {
      const code = Number(args[0]);
      if (!/^\d+$/.test(args[0]) || code < 400 || code > 599) fail('value must be between 400 and 599', where);
      level.set.limit_req_status = [args[0]];
    },
    expires: (args, level, where) => {
      const value = args.at(-1);
      if (args.length === 2 && args[0] !== 'modified') fail(`invalid value "${args[0]}"`, where);
      if (!['off', 'epoch', 'max'].includes(value) && !/^-?((\d+(ms|[smhdwMy])?)+)$/.test(value.replace(/^@/, ''))) {
        fail('"expires" directive invalid value', where);
      }
      if (/^-?\d/.test(value) && parseTime(value.replace(/^-/, '')) === null) fail('"expires" directive invalid value', where);
      level.set.expires = args;
    },
    gzip_comp_level: (args, level, where) => {
      if (!/^\d+$/.test(args[0]) || Number(args[0]) < 1 || Number(args[0]) > 9) fail('value must be between 1 and 9', where);
      level.set.gzip_comp_level = args;
    },
    gzip_min_length: (args, level, where) => {
      if (parseSize(args[0]) === null) fail('"gzip_min_length" directive invalid value', where);
      level.set.gzip_min_length = args;
    },
  };

  function closeBlock(level) {
    level.close?.();
  }

  include(conf, null);
  afterParse();
  return { model: buildModel(), files, warnings, lateError: zonesError() };

  // --- после разбора: как ngx_http_block — upstream, location, переменные, адреса ---

  /** Зоны без limit_req_zone: nginx узнаёт об этом при создании разделяемой памяти — после разбора. */
  function zonesError() {
    const missing = Object.entries(state.zones).find(([, zone]) => !zone.defined);
    return missing ? new ConfError(`zero size shared memory zone "${missing[0]}"`) : null;
  }

  function afterParse() {
    const named = new Set(state.upstreams.map((upstream) => upstream.name));
    for (const item of state.implicit) {
      if (item.named && named.has(item.host)) continue;
      if (!resolve(item.host)) fail(`host not found in upstream "${item.host}"`, item.where);
    }
    for (const level of [...state.servers, ...state.locations]) {
      const seen = new Map();
      for (const location of level.locations ?? []) {
        if (location.regex) continue;
        const key = `${location.mod === '=' ? '=' : location.named ? '@' : ''}${location.path}`;
        if (seen.has(key)) fail(`duplicate location "${location.path}"`, location.where);
        seen.set(key, true);
      }
    }
    const defined = new Set(state.variables.filter((item) => item.define).map((item) => item.define));
    for (const item of state.variables.filter((entry) => entry.args)) {
      for (const name of item.args.flatMap(variablesIn)) {
        if (VARIABLES.has(name) || defined.has(name) || /^\d$/.test(name)) continue;
        if (VARIABLE_PREFIXES.some((prefix) => name.startsWith(prefix))) continue;
        fail(`unknown "${name}" variable`);
      }
    }
    const defaults = new Map();
    const names = new Map();
    for (const server of state.servers) {
      if (!server.listen.length) server.listen.push({ host: '0.0.0.0', port: root ? 80 : 8000, isDefault: false, ssl: false });
      for (const listen of server.listen) {
        const key = listen.port === null ? listen.host : `${listen.host}:${listen.port}`;
        if (listen.isDefault) {
          if (defaults.has(key)) fail(`a duplicate default server for ${key}`, listen.where);
          defaults.set(key, server);
        }
        const taken = names.get(key) ?? new Map();
        names.set(key, taken);
        for (const name of server.names.length ? server.names : ['']) {
          if (taken.has(name) && taken.get(name) !== server) warnings.push(`conflicting server name "${name}" on ${key}, ignored`);
          else taken.set(name, server);
        }
      }
    }
    if (!state.events) fail('no "events" section in configuration');
  }

  // --- модель для ответов: настройки каждого уровня с наследованием, как у nginx ---

  function merged(level, parent) {
    const own = level.set;
    const conf = {
      root: own.root?.[0] ?? (own.alias ? null : parent?.root ?? '/usr/share/nginx/html'),
      alias: own.alias?.[0] ?? null,
      index: level.index ?? parent?.index ?? ['index.html'],
      maxBody: own.client_max_body_size ? parseSize(own.client_max_body_size[0]) : parent?.maxBody ?? 1024 * 1024,
      readTimeout: own.proxy_read_timeout ? parseTime(own.proxy_read_timeout[0]) : parent?.readTimeout ?? 60000,
      defaultType: own.default_type?.[0] ?? parent?.defaultType ?? 'text/plain',
      types: level.typeMap ? level.typeMap : parent?.types ?? null,
      headers: level.headers ?? parent?.headers ?? [],
      proxyHeaders: level.proxyHeaders ?? parent?.proxyHeaders ?? [],
      errorPages: level.errorPages ?? parent?.errorPages ?? {},
      access: level.access ?? parent?.access ?? [{ path: '/var/log/nginx/access.log', format: 'combined' }],
      errorLog: level.errorLog ?? parent?.errorLog ?? '/var/log/nginx/error.log',
      autoindex: own.autoindex ? own.autoindex[0] === 'on' : parent?.autoindex ?? false,
      rules: level.rules ?? parent?.rules ?? [],
      limits: level.limits ?? parent?.limits ?? [],
      limitStatus: own.limit_req_status ? Number(own.limit_req_status[0]) : parent?.limitStatus ?? 503,
      expires: own.expires ?? parent?.expires ?? null,
      gzip: own.gzip ? own.gzip[0] === 'on' : parent?.gzip ?? false,
      gzipTypes: own.gzip_types ?? parent?.gzipTypes ?? ['text/html'],
      gzipMin: own.gzip_min_length ? parseSize(own.gzip_min_length[0]) : parent?.gzipMin ?? 20,
      gzipVary: own.gzip_vary ? own.gzip_vary[0] === 'on' : parent?.gzipVary ?? false,
      gzipLevel: own.gzip_comp_level ? Number(own.gzip_comp_level[0]) : parent?.gzipLevel ?? 1,
      tokens: own.server_tokens ? own.server_tokens[0] !== 'off' : parent?.tokens ?? true,
      tryFiles: own.try_files ?? null,
      ret: own.return ?? null,
      proxy: own.proxy_pass ?? null,
    };
    if (level.type === 'S') conf.ret = null;
    return conf;
  }

  function buildModel() {
    const http = state.http;
    if (!http) return { v: 1, servers: [], upstreams: {} };
    const httpConf = merged(http, null);
    const location = (level, parent) => ({
      mod: level.mod, path: level.path, named: level.named, conf: merged(level, parent),
      locations: level.locations.map((child) => location(child, merged(level, parent))),
    });
    return {
      v: 1,
      formats: state.formats,
      zones: Object.fromEntries(Object.entries(state.zones).map(([name, zone]) => [name, { key: zone.key, rate: zone.rate }])),
      logFiles: [...new Set(state.logFiles)],
      types: httpConf.types ?? {},
      upstreams: Object.fromEntries(state.upstreams.map((upstream) => [upstream.name, upstream.servers])),
      servers: http.servers.map((server) => {
        const conf = merged(server, httpConf);
        return {
          listen: server.listen.map(({ host, port, isDefault, ssl }) => ({ host, port, isDefault, ssl })),
          names: server.names,
          conf: { ...conf, types: null },
          ret: server.set.return ?? null,
          locations: server.locations.map((child) => location(child, conf)),
        };
      }),
    };
  }
}
