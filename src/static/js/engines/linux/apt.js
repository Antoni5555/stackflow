// apt — пакеты Ubuntu (учебный справочник): ставить можно только через sudo, без него —
// настоящая ошибка блокировки dpkg. Установленное хранится в корне ФС (fs.root.apt)
// и видно файлами: /usr/sbin/nginx, /etc/nginx/… . Настройки пакета — файлы в /etc:
// remove их оставляет, purge удаляет (как dpkg). Есть и в тренажёре Linux, и в Git.

const ok = (out = '') => ({ out, err: '', code: 0 });
const fail = (err, code = 100) => ({ out: '', err, code });

/** Справочник: пакет → версия, файлы, которые появятся (путь → текст или null — программа). */
export const APT = {
  nginx: {
    version: '1.24.0-2ubuntu7.1',
    files: {
      '/usr/sbin/nginx': null,
      '/usr/lib/systemd/system/nginx.service': '[Unit]\nDescription=A high performance web server and a reverse proxy server\nDocumentation=man:nginx(8)\nAfter=network-online.target remote-fs.target nss-lookup.target\nWants=network-online.target\n\n[Service]\nType=forking\nPIDFile=/run/nginx.pid\nExecStartPre=/usr/sbin/nginx -t -q -g \'daemon on; master_process on;\'\nExecStart=/usr/sbin/nginx -g \'daemon on; master_process on;\'\nExecReload=/usr/sbin/nginx -g \'daemon on; master_process on;\' -s reload\nExecStop=-/sbin/start-stop-daemon --quiet --stop --retry QUIT/5 --pidfile /run/nginx.pid\nTimeoutStopSec=5\nKillMode=mixed\n\n[Install]\nWantedBy=multi-user.target\n',
      '/etc/nginx/nginx.conf': 'user www-data;\nworker_processes auto;\npid /run/nginx.pid;\nerror_log /var/log/nginx/error.log;\ninclude /etc/nginx/modules-enabled/*.conf;\n\nevents {\n\tworker_connections 768;\n\t# multi_accept on;\n}\n\nhttp {\n\n\t##\n\t# Basic Settings\n\t##\n\n\tsendfile on;\n\ttcp_nopush on;\n\ttypes_hash_max_size 2048;\n\t# server_tokens off;\n\n\t# server_names_hash_bucket_size 64;\n\t# server_name_in_redirect off;\n\n\tinclude /etc/nginx/mime.types;\n\tdefault_type application/octet-stream;\n\n\t##\n\t# SSL Settings\n\t##\n\n\tssl_protocols TLSv1 TLSv1.1 TLSv1.2 TLSv1.3; # Dropping SSLv3, ref: POODLE\n\tssl_prefer_server_ciphers on;\n\n\t##\n\t# Logging Settings\n\t##\n\n\taccess_log /var/log/nginx/access.log;\n\n\t##\n\t# Gzip Settings\n\t##\n\n\tgzip on;\n\n\t# gzip_vary on;\n\t# gzip_proxied any;\n\t# gzip_comp_level 6;\n\t# gzip_buffers 16 8k;\n\t# gzip_http_version 1.1;\n\t# gzip_types text/plain text/css application/json application/javascript text/xml application/xml application/xml+rss text/javascript;\n\n\t##\n\t# Virtual Host Configs\n\t##\n\n\tinclude /etc/nginx/conf.d/*.conf;\n\tinclude /etc/nginx/sites-enabled/*;\n}\n\n\n#mail {\n#\t# See sample authentication script at:\n#\t# http://wiki.nginx.org/ImapAuthenticateWithApachePhpScript\n#\n#\t# auth_http localhost/auth.php;\n#\t# pop3_capabilities \"TOP\" \"USER\";\n#\t# imap_capabilities \"IMAP4rev1\" \"UIDPLUS\";\n#\n#\tserver {\n#\t\tlisten     localhost:110;\n#\t\tprotocol   pop3;\n#\t\tproxy      on;\n#\t}\n#\n#\tserver {\n#\t\tlisten     localhost:143;\n#\t\tprotocol   imap;\n#\t\tproxy      on;\n#\t}\n#}\n',
      '/etc/nginx/mime.types': '\ntypes {\n    text/html                                        html htm shtml;\n    text/css                                         css;\n    text/xml                                         xml;\n    image/gif                                        gif;\n    image/jpeg                                       jpeg jpg;\n    application/javascript                           js;\n    application/atom+xml                             atom;\n    application/rss+xml                              rss;\n\n    text/plain                                       txt;\n\n    image/avif                                       avif;\n    image/png                                        png;\n    image/svg+xml                                    svg svgz;\n    image/webp                                       webp;\n    image/x-icon                                     ico;\n\n    font/woff                                        woff;\n    font/woff2                                       woff2;\n\n    application/json                                 json;\n    application/pdf                                  pdf;\n    application/zip                                  zip;\n    application/gzip                                 gz;\n    application/x-tar                                tar;\n    application/octet-stream                         bin exe dll;\n    application/wasm                                 wasm;\n\n    audio/mpeg                                       mp3;\n    video/mp4                                        mp4;\n    video/webm                                       webm;\n}\n',
      '/etc/nginx/proxy_params': 'proxy_set_header Host $http_host;\nproxy_set_header X-Real-IP $remote_addr;\nproxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;\nproxy_set_header X-Forwarded-Proto $scheme;\n',
      '/etc/nginx/sites-available/default': 'server {\n    listen 80 default_server;\n    listen [::]:80 default_server;\n\n    root /var/www/html;\n    index index.html index.htm index.nginx-debian.html;\n\n    server_name _;\n\n    location / {\n        try_files $uri $uri/ =404;\n    }\n}\n',
      '/var/www/html/index.nginx-debian.html': '<!DOCTYPE html>\n<html>\n<head>\n<title>Welcome to nginx!</title>\n<style>\nhtml { color-scheme: light dark; }\nbody { width: 35em; margin: 0 auto;\nfont-family: Tahoma, Verdana, Arial, sans-serif; }\n</style>\n</head>\n<body>\n<h1>Welcome to nginx!</h1>\n<p>If you see this page, the nginx web server is successfully installed and\nworking. Further configuration is required.</p>\n\n<p>For online documentation and support please refer to\n<a href=\"http://nginx.org/\">nginx.org</a>.<br/>\nCommercial support is available at\n<a href=\"http://nginx.com/\">nginx.com</a>.</p>\n\n<p><em>Thank you for using nginx.</em></p>\n</body>\n</html>\n',
    },
    links: { '/etc/nginx/sites-enabled/default': '/etc/nginx/sites-available/default' },
    dirs: ['/etc/nginx/conf.d', '/etc/nginx/modules-enabled', '/etc/nginx/snippets', '/var/log/nginx'],
  },
  git: { version: '1:2.43.0-1ubuntu7.1', files: { '/usr/bin/git': null } },
  curl: { version: '8.5.0-2ubuntu10.5', files: { '/usr/bin/curl': null } },
  tree: { version: '2.1.1-2ubuntu3', files: { '/usr/bin/tree': null } },
  htop: { version: '3.3.0-4build1', files: { '/usr/bin/htop': null } },
  'python3-venv': { version: '3.12.3-0ubuntu2', files: {} },
  'python3-pip': { version: '24.0+dfsg-1ubuntu1.1', files: { '/usr/bin/pip3': null } },
  'postgresql-client': { version: '16+257build1.1', files: { '/usr/bin/psql': null, '/usr/bin/pg_dump': null } },
  'build-essential': { version: '12.10ubuntu1', files: { '/usr/bin/gcc': null, '/usr/bin/make': null } },
  postgresql: { version: '16+257build1.1', files: { '/usr/lib/postgresql/16/bin/postgres': null, '/etc/postgresql/16/main/postgresql.conf': "listen_addresses = 'localhost'\n" } },
  'redis-server': { version: '5:7.0.15-1build2', files: { '/usr/bin/redis-server': null, '/etc/redis/redis.conf': 'bind 127.0.0.1\nport 6379\n' } },
};

/** Настройки пакета — всё в /etc: apt remove их не трогает. */
const isConfig = (path) => path.startsWith('/etc/');

/** После purge — пустые папки настроек пакета (/etc/nginx/sites-enabled…) тоже долой. */
function removeEmptyDirs(fs, paths) {
  for (const path of paths) {
    let dir = path.slice(0, path.lastIndexOf('/'));
    while (dir.startsWith('/etc/') && fs.exists(dir)) {
      const node = fs.lookup(dir);
      if (node.type !== 'dir' || node.children.size) break;
      fs.remove(dir);
      dir = dir.slice(0, dir.lastIndexOf('/'));
    }
  }
}

/** Кто ещё реагирует на install/remove/purge (сервисы — engines/linux/system.js). */
export const installHooks = [];

/** Пакеты, которые уже стоят на сервере. */
const PREINSTALLED = ['git', 'curl', 'python3-venv', 'python3-pip'];

function installedSet(fs) {
  fs.root.apt ??= [...PREINSTALLED];
  return fs.root.apt;
}

const LOCK = `E: Could not open lock file /var/lib/dpkg/lock-frontend - open (13: Permission denied)
E: Unable to acquire the dpkg frontend lock (/var/lib/dpkg/lock-frontend), are you root?
`;

export const apt = {
  help: `apt — пакеты Ubuntu (нужен sudo).
  sudo apt update           обновить списки пакетов
  sudo apt install nginx    поставить пакет
  sudo apt remove nginx     удалить (настройки в /etc остаются)
  sudo apt purge nginx      удалить вместе с настройками
В тренажёре — учебный набор: nginx, postgresql, postgresql-client, redis-server,
build-essential, tree, htop, curl, git.`,
  run(ctx) {
    const [sub, ...args] = ctx.args;
    const names = args.filter((arg) => !arg.startsWith('-'));
    if (!sub) return ok(`${apt.help}\n`);
    if (sub === 'list' && args.includes('--installed')) {
      return ok(`Listing... Done\n${installedSet(ctx.fs).sort().map((name) => `${name}/noble,now ${APT[name].version} amd64 [installed]\n`).join('')}`);
    }
    if (!['update', 'install', 'remove', 'purge', 'upgrade'].includes(sub)) return fail(`E: Invalid operation ${sub}\n`);
    if (ctx.fs.user !== 'root') return fail(LOCK);
    if (sub === 'update' || sub === 'upgrade') {
      return ok('Hit:1 http://archive.ubuntu.com/ubuntu noble InRelease\nHit:2 http://security.ubuntu.com/ubuntu noble-security InRelease\nReading package lists... Done\nBuilding dependency tree... Done\nReading state information... Done\nAll packages are up to date.\n');
    }
    const list = installedSet(ctx.fs);
    let out = 'Reading package lists... Done\nBuilding dependency tree... Done\nReading state information... Done\n';
    for (const name of names) {
      if (!APT[name]) return fail(`${out}E: Unable to locate package ${name}\n`);
    }
    if (sub === 'remove' || sub === 'purge') {
      const purge = sub === 'purge';
      for (const name of names) {
        const pkg = APT[name];
        const paths = [...Object.keys(pkg.files), ...Object.keys(pkg.links ?? {})];
        const emptyDirs = (pkg.dirs ?? []).filter(isConfig).map((dir) => `${dir}/-`);
        const configs = paths.filter(isConfig);
        const leftConfigs = configs.some((path) => ctx.fs.exists(path, { follow: false }));
        if (!list.includes(name) && !(purge && leftConfigs)) {
          out += `Package '${name}' is not installed, so not removed\n`;
          continue;
        }
        // remove — только программа; purge — ещё и настройки в /etc
        for (const path of paths.filter((item) => purge || !isConfig(item))) {
          if (ctx.fs.exists(path, { follow: false })) ctx.fs.remove(path);
        }
        if (list.includes(name)) {
          for (const hook of installHooks) hook(ctx.fs, name, sub);
          list.splice(list.indexOf(name), 1);
          out += `Removing ${name} (${pkg.version}) ...\n`;
        }
        if (purge && configs.length) {
          removeEmptyDirs(ctx.fs, [...configs, ...emptyDirs]);
          out += `Purging configuration files for ${name} (${pkg.version}) ...\n`;
        }
      }
      return ok(out);
    }
    const fresh = names.filter((name) => !list.includes(name));
    for (const name of names.filter((item) => list.includes(item))) {
      out += `${name} is already the newest version (${APT[name].version}).\n`;
    }
    if (!fresh.length) return ok(`${out}0 upgraded, 0 newly installed, 0 to remove and 0 not upgraded.\n`);
    out += `The following NEW packages will be installed:\n  ${fresh.join(' ')}\n0 upgraded, ${fresh.length} newly installed, 0 to remove and 0 not upgraded.\n`;
    for (const name of fresh) {
      const pkg = APT[name];
      for (const [path, text] of Object.entries(pkg.files)) {
        ctx.fs.mkdir(path.slice(0, path.lastIndexOf('/')), { parents: true });
        if (text === null) {
          const file = ctx.fs.createFile(path, { content: '', size: 1205632 });
          file.mode = 0o755;
        } else if (!ctx.fs.exists(path)) {
          ctx.fs.writeFile(path, text);
        }
      }
      for (const [path, target] of Object.entries(pkg.links ?? {})) {
        ctx.fs.mkdir(path.slice(0, path.lastIndexOf('/')), { parents: true });
        if (!ctx.fs.exists(path, { follow: false })) ctx.fs.symlink(target, path);
      }
      for (const dir of pkg.dirs ?? []) ctx.fs.mkdir(dir, { parents: true });
      list.push(name);
      out += `Setting up ${name} (${pkg.version}) ...\n`;
      for (const hook of installHooks) hook(ctx.fs, name, 'install');
    }
    return ok(out);
  },
};
