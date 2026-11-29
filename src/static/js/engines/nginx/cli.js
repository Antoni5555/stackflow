// Команда nginx на сервере Linux-симулятора: -t, -T, -q, -s reload|stop|quit|reopen, -v, -V,
// -h, -c. Вывод и ошибки — как у nginx 1.24 из Ubuntu (сообщения идут в stderr).

import { nginxService } from '../linux/system.js';
import { CONF, SERVER, check, stamp } from './host.js';

const CONFIGURE = "configure arguments: --with-cc-opt='-g -O2 -fstack-protector-strong -Wformat -Werror=format-security -fPIC -D_FORTIFY_SOURCE=3' --with-ld-opt='-Wl,-Bsymbolic-functions -Wl,-z,relro -Wl,-z,now -fPIC' --prefix=/usr/share/nginx --conf-path=/etc/nginx/nginx.conf --http-log-path=/var/log/nginx/access.log --error-log-path=stderr --lock-path=/var/lock/nginx.lock --pid-path=/run/nginx.pid --modules-path=/usr/lib/nginx/modules --http-client-body-temp-path=/var/lib/nginx/body --http-fastcgi-temp-path=/var/lib/nginx/fastcgi --http-proxy-temp-path=/var/lib/nginx/proxy --http-scgi-temp-path=/var/lib/nginx/scgi --http-uwsgi-temp-path=/var/lib/nginx/uwsgi --with-compat --with-debug --with-pcre-jit --with-http_ssl_module --with-http_stub_status_module --with-http_realip_module --with-http_auth_request_module --with-http_v2_module --with-http_dav_module --with-http_slice_module --with-threads --with-http_addition_module --with-http_flv_module --with-http_gunzip_module --with-http_gzip_static_module --with-http_mp4_module --with-http_random_index_module --with-http_secure_link_module --with-http_sub_module --with-mail_ssl_module --with-stream_ssl_module --with-stream_ssl_preread_module --with-stream_realip_module --with-http_geoip_module=dynamic --with-http_image_filter_module=dynamic --with-http_perl_module=dynamic --with-http_xslt_module=dynamic --with-mail=dynamic --with-stream=dynamic --with-stream_geoip_module=dynamic";

const USAGE = `Usage: nginx [-?hvVtTq] [-s signal] [-p prefix]
             [-e filename] [-c filename] [-g directives]

Options:
  -?,-h         : this help
  -v            : show version and exit
  -V            : show version and configure options then exit
  -t            : test configuration and exit
  -T            : test configuration, dump it and exit
  -q            : suppress non-error messages during configuration testing
  -s signal     : send signal to a master process: stop, quit, reopen, reload
  -p prefix     : set prefix path (default: /usr/share/nginx/)
  -e filename   : set error log file (default: stderr)
  -c filename   : set configuration file (default: /etc/nginx/nginx.conf)
  -g directives : set global directives out of configuration file

`;

const SIGNALS = { stop: 15, quit: 3, reopen: 10, reload: 1 };

/** Ключи как у nginx: -tq, -s reload, -sreload, -c файл. */
function parseArgs(args) {
  const opts = { conf: CONF };
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    if (!arg.startsWith('-')) return { error: `nginx: invalid option: "${arg}"\n` };
    for (let k = 1; k < arg.length; k += 1) {
      const ch = arg[k];
      if ('?hvVtTq'.includes(ch)) {
        opts[{ '?': 'help', h: 'help', v: 'version', V: 'build', t: 'test', T: 'dump', q: 'quiet' }[ch]] = true;
        continue;
      }
      if ('spceg'.includes(ch)) {
        const value = arg.slice(k + 1) || args[(i += 1)];
        if (value === undefined) return { error: `nginx: option "-${ch}" requires ${ch === 's' ? 'signal name' : ch === 'g' ? 'directives' : ch === 'p' ? 'directory name' : 'file name'}\n` };
        if (ch === 's') {
          if (!(value in SIGNALS)) return { error: `nginx: invalid option: "-s ${value}"\n` };
          opts.signal = value;
        }
        if (ch === 'c') opts.conf = value;
        break;
      }
      return { error: `nginx: invalid option: "${ch}"\n` };
    }
  }
  return opts;
}

export const nginx = {
  noWhich: true,
  help: `nginx — веб-сервер (учебный, nginx 1.24 из Ubuntu).
  sudo nginx -t            проверить конфиги: синтаксис и ошибки с файлом и строкой
  sudo nginx -T            проверить и показать все конфиги целиком
  sudo nginx -s reload     перечитать конфиги (как systemctl reload nginx)
  nginx -v                 версия
Запускают и останавливают nginx через systemctl: sudo systemctl start|stop|restart nginx.`,
  run(ctx) {
    const { fs } = ctx;
    if (!fs.as('root', () => fs.exists('/usr/sbin/nginx'))) return { err: 'nginx: command not found\n', code: 127 };
    const opts = parseArgs(ctx.args);
    if (opts.error) return { err: opts.error, code: 1 };
    const version = `nginx version: ${SERVER}\n`;
    if (opts.help) return { err: `${version}${USAGE}` };
    if (opts.version || opts.build) {
      return { err: opts.build ? `${version}built with OpenSSL 3.0.13 30 Jan 2024\nTLS SNI support enabled\n${CONFIGURE}\n` : version };
    }
    const root = fs.user === 'root';
    const pid = nginxService.nextPid(fs);
    const result = check(fs, { root, conf: opts.conf });
    let err = result.warnings.map((text) => `${stamp('warn', pid, text)}\n`).join('');
    if (!result.ok) {
      if (result.syntaxOk && (opts.test || opts.dump) && !opts.quiet) err += `nginx: the configuration file ${opts.conf} syntax is ok\n`;
      err += `${stamp('emerg', pid, result.error.message)}\n`;
      if (opts.test || opts.dump) err += `nginx: configuration file ${opts.conf} test failed\n`;
      return { err, code: 1 };
    }

    if (opts.test || opts.dump) {
      if (!opts.quiet) err += `nginx: the configuration file ${opts.conf} syntax is ok\n`;
      if (!root) {
        err += `${stamp('emerg', pid, 'open() "/run/nginx.pid" failed (13: Permission denied)')}\nnginx: configuration file ${opts.conf} test failed\n`;
        return { err, code: 1 };
      }
      if (!opts.quiet) err += `nginx: configuration file ${opts.conf} test is successful\n`;
      const out = opts.dump ? result.files.map((file) => `# configuration file ${file.path}:\n${file.text}\n`).join('') : '';
      return { out, err, errFirst: true };
    }

    const master = nginxService.master(fs);
    if (opts.signal) {
      err += `${stamp('notice', pid, 'signal process started')}\n`;
      if (!master) return { err: `${err}${stamp('error', pid, 'open() "/run/nginx.pid" failed (2: No such file or directory)')}\n`, code: 1 };
      if (!root) return { err: `${err}${stamp('alert', pid, `kill(${master.pid}, ${SIGNALS[opts.signal]}) failed (1: Operation not permitted)`)}\n`, code: 1 };
      if (opts.signal === 'reload') nginxService.reload(fs, result.model);
      if (opts.signal === 'stop' || opts.signal === 'quit') nginxService.stop(fs);
      return { err };
    }

    // nginx без ключей — запуск
    if (!root) return { err: `${err}${stamp('emerg', pid, 'open() "/var/log/nginx/error.log" failed (13: Permission denied)')}\n`, code: 1 };
    if (master) {
      const busy = master.listen.filter((address) => !address.startsWith('unix:'));
      const lines = busy.map((address) => `nginx: [emerg] bind() to ${address} failed (98: Address already in use)\n`).join('');
      return { err: `${err}${lines.repeat(5)}nginx: [emerg] still could not bind()\n`, code: 1 };
    }
    const started = nginxService.start(fs);
    return started.ok ? { err } : { err: `${err}${started.error ?? ''}`, code: 1 };
  },
};
