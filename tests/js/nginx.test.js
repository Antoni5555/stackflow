// Учебный nginx (engines/nginx): ошибки конфигов, nginx -t/-T/-s, выбор location, try_files,
// return, add_header, 413, 504, curl -F/--data-binary/--max-redirs, nginx в контейнере.
// Ожидания сняты с nginx 1.24 (Ubuntu 24.04) и 1.27.5 (образ Docker).

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import '../../src/static/js/engines/docker/index.js';
import '../../src/static/js/engines/nginx/index.js';
import { shellFromSetup } from '../../src/static/js/engines/linux/checker.js';
import { lineNeedsNginx, taskNeedsNginx } from '../../src/static/js/engines/linux/nginx-loader.js';

function run(sh, line) {
  const { chunks } = sh.run(line);
  return {
    out: chunks.filter((c) => !c.err).map((c) => c.text).join(''),
    err: chunks.filter((c) => c.err).map((c) => c.text).join(''),
    code: sh.status,
  };
}

const UNIT = `[Unit]
Description=gunicorn
[Service]
User=shop
WorkingDirectory=/srv/shop
ExecStart=/srv/shop/venv/bin/gunicorn --workers 2 --timeout 30 --bind 127.0.0.1:8000 config.wsgi:application
[Install]
WantedBy=multi-user.target
`;

/** Сервер с nginx (сайт shop включён) и gunicorn. */
function server(site, extra = {}) {
  return shellFromSetup({
    cwd: '/home/shop',
    files: {
      '/etc/nginx/sites-available/shop': site,
      '/etc/systemd/system/gunicorn.service': { content: UNIT, owner: 'root' },
      '/srv/shop/venv/bin/gunicorn': { content: '#!/srv/shop/venv/bin/python3\n', mode: '755' },
      ...extra,
    },
    links: { '/etc/nginx/sites-enabled/shop': '/etc/nginx/sites-available/shop' },
    services: { nginx: { active: true, enabled: true }, gunicorn: { active: true, enabled: true } },
  });
}

/** Первая строка nginx -t без времени и номера процесса. */
const firstError = (sh) => run(sh, 'sudo nginx -t').err.split('\n')[0].replace(/^\S+ \S+ (\[\w+\]) \d+#\d+: /, '$1 ');

const SITE = 'server {\n    listen 80;\n    server_name shop.example;\n\n    location /static/ {\n        alias /srv/shop/static/;\n    }\n\n    location / {\n        proxy_pass http://127.0.0.1:8000;\n    }\n}\n';

describe('nginx -t: ошибки, как у nginx 1.24 (файл и строка)', () => {
  const cases = [
    ['пропущена ; перед }', SITE.replace('8000;', '8000'), '[emerg] unexpected "}" in /etc/nginx/sites-enabled/shop:11'],
    ['не закрыт блок в середине', SITE.replace('static/;\n    }', 'static/;\n'), '[emerg] location "/" is outside location "/static/" in /etc/nginx/sites-enabled/shop:9'],
    ['нет последней }', SITE.replace(/}\n$/, ''), '[emerg] unexpected end of file, expecting "}" in /etc/nginx/sites-enabled/shop:12'],
    ['опечатка', SITE.replace('proxy_pass', 'proxy_pas'), '[emerg] unknown directive "proxy_pas" in /etc/nginx/sites-enabled/shop:10'],
    ['нет аргумента', SITE.replace('proxy_pass http://127.0.0.1:8000;', 'proxy_pass;'), '[emerg] invalid number of arguments in "proxy_pass" directive in /etc/nginx/sites-enabled/shop:10'],
    ['два одинаковых location', SITE.replace('location / {', 'location /static/ {'), '[emerg] duplicate location "/static/" in /etc/nginx/sites-enabled/shop:9'],
    ['неизвестное имя в proxy_pass', SITE.replace('127.0.0.1', 'app'), '[emerg] host not found in upstream "app" in /etc/nginx/sites-enabled/shop:10'],
    ['root с {', SITE.replace('alias /srv/shop/static/;', 'root /a {}'), '[emerg] directive "root" is not terminated by ";" in /etc/nginx/sites-enabled/shop:6'],
    ['директива не на месте', `proxy_pass http://127.0.0.1:8000;\n${SITE}`, '[emerg] "proxy_pass" directive is not allowed here in /etc/nginx/sites-enabled/shop:1'],
    ['размер', SITE.replace('listen 80;', 'listen 80;\n    client_max_body_size 10z;'), '[emerg] "client_max_body_size" directive invalid value in /etc/nginx/sites-enabled/shop:3'],
    ['порт', SITE.replace('listen 80;', 'listen 80000;'), '[emerg] invalid port in "80000" of the "listen" directive in /etc/nginx/sites-enabled/shop:2'],
    ['listen без ;', SITE.replace('listen 80;', 'listen 80'), '[emerg] invalid parameter "server_name" in /etc/nginx/sites-enabled/shop:3'],
    ['переменная с опечаткой', SITE.replace('proxy_pass http://127.0.0.1:8000;', 'return 301 https://$hots$request_uri;'), '[emerg] unknown "hots" variable'],
    ['URI в regex location', SITE.replace('location / {', 'location ~ \\.php$ {').replace('8000;', '8000/x/;'), '[emerg] "proxy_pass" cannot have URI part in location given by regular expression, or inside named location, or inside "if" statement, or inside "limit_except" block in /etc/nginx/sites-enabled/shop:10'],
    ['второй default_server', SITE.replace('listen 80;', 'listen 80 default_server;'), '[emerg] a duplicate default server for 0.0.0.0:80 in /etc/nginx/sites-enabled/shop:2'],
    ['root и alias', SITE.replace('alias /srv/shop/static/;', 'alias /a/;\n        root /b;'), '[emerg] "root" directive is duplicate, "alias" directive was specified earlier in /etc/nginx/sites-enabled/shop:7'],
    ['on/off', SITE.replace('listen 80;', 'listen 80;\n    sendfile yes;'), '[emerg] invalid value "yes" in "sendfile" directive, it must be "on" or "off" in /etc/nginx/sites-enabled/shop:3'],
    ['модификатор', SITE.replace('location / {', 'location ^ / {'), '[emerg] invalid location modifier "^" in /etc/nginx/sites-enabled/shop:9'],
  ];
  for (const [name, site, expected] of cases) {
    it(name, () => {
      const sh = server(SITE);
      run(sh, `sudo cp /dev/null /etc/nginx/sites-available/shop`);
      sh.fs.as('root', () => sh.fs.writeFile('/etc/nginx/sites-available/shop', site));
      assert.equal(firstError(sh), expected);
      assert.match(run(sh, 'sudo nginx -t').err, /\nnginx: configuration file \/etc\/nginx\/nginx\.conf test failed\n$/);
      assert.equal(run(sh, 'sudo nginx -t').code, 1);
    });
  }

  it('успех; -q молчит; без sudo — предупреждение про user и нет доступа к pid', () => {
    const sh = server(SITE);
    assert.deepEqual(run(sh, 'sudo nginx -t'), {
      out: '', err: 'nginx: the configuration file /etc/nginx/nginx.conf syntax is ok\nnginx: configuration file /etc/nginx/nginx.conf test is successful\n', code: 0,
    });
    assert.equal(run(sh, 'sudo nginx -t -q').err, '');
    const plain = run(sh, 'nginx -t');
    assert.equal(plain.code, 1);
    assert.match(plain.err, /\[warn\] \d+#\d+: the "user" directive makes sense only if the master process runs with super-user privileges, ignored in \/etc\/nginx\/nginx\.conf:1\nnginx: the configuration file \/etc\/nginx\/nginx\.conf syntax is ok\n.*\[emerg\] \d+#\d+: open\(\) "\/run\/nginx\.pid" failed \(13: Permission denied\)\nnginx: configuration file \/etc\/nginx\/nginx\.conf test failed\n$/);
  });

  it('битая ссылка в sites-enabled; конфликт имён — предупреждение', () => {
    const sh = server(SITE);
    run(sh, 'sudo ln -s /etc/nginx/sites-available/blog /etc/nginx/sites-enabled/blog');
    assert.equal(firstError(sh), '[emerg] open() "/etc/nginx/sites-enabled/blog" failed (2: No such file or directory) in /etc/nginx/nginx.conf:60');
    run(sh, 'sudo rm /etc/nginx/sites-enabled/blog');
    sh.fs.as('root', () => sh.fs.writeFile('/etc/nginx/sites-available/shop', 'server {\n    listen 80;\n    server_name _;\n}\n'));
    const result = run(sh, 'sudo nginx -t');
    assert.equal(result.code, 0);
    assert.match(result.err, /\[warn\] \d+#\d+: conflicting server name "_" on 0\.0\.0\.0:80, ignored\n/);
  });

  it('-T: все файлы по порядку include; -v, неверные ключи', () => {
    const sh = server(SITE);
    const dump = run(sh, 'sudo nginx -T');
    assert.deepEqual(dump.out.match(/^# configuration file .*:$/gm), [
      '# configuration file /etc/nginx/nginx.conf:', '# configuration file /etc/nginx/mime.types:',
      '# configuration file /etc/nginx/sites-enabled/default:', '# configuration file /etc/nginx/sites-enabled/shop:',
    ]);
    assert.match(dump.out, /# configuration file \/etc\/nginx\/sites-enabled\/shop:\nserver \{\n {4}listen 80;/);
    assert.equal(run(sh, 'nginx -v').err, 'nginx version: nginx/1.24.0 (Ubuntu)\n');
    assert.equal(run(sh, 'nginx -x').err, 'nginx: invalid option: "x"\n');
    assert.equal(run(sh, 'nginx -s foo').err, 'nginx: invalid option: "-s foo"\n');
  });
});

describe('старая песочница', () => {
  it('nginx.conf прошлой версии тренажёра (без events) заменяется настоящим', () => {
    const sh = server(SITE);
    sh.fs.as('root', () => sh.fs.writeFile('/etc/nginx/nginx.conf', 'user www-data;\nworker_processes auto;\n\nhttp {\n    include /etc/nginx/sites-enabled/*;\n}\n'));
    assert.equal(run(sh, 'sudo nginx -t').code, 0);
    assert.match(run(sh, 'cat /etc/nginx/nginx.conf').out, /^events \{$/m);
  });
});

describe('nginx -s reload и systemd', () => {
  it('reload с ошибкой: старый конфиг работает, в журнале [emerg]; исправили — notice', () => {
    const sh = server(SITE);
    sh.fs.as('root', () => sh.fs.writeFile('/etc/nginx/sites-available/shop', SITE.replace('8000;', '8000')));
    const failed = run(sh, 'sudo systemctl reload nginx');
    assert.equal(failed.code, 1);
    assert.equal(failed.err, 'Job for nginx.service failed.\nSee "systemctl status nginx.service" and "journalctl -xeu nginx.service" for details.\n');
    assert.match(run(sh, 'systemctl status nginx').out, /Active: active \(running\)[\s\S]*nginx\[\d+\]: \S+ \S+ \[emerg\] \d+#\d+: unexpected "}" in \/etc\/nginx\/sites-enabled\/shop:11\n.*Control process exited[\s\S]*Reload failed for nginx\.service/);
    assert.match(run(sh, 'sudo nginx -s reload').err, /\[emerg\] \d+#\d+: unexpected "}"/);
    sh.fs.as('root', () => sh.fs.writeFile('/etc/nginx/sites-available/shop', SITE));
    assert.match(run(sh, 'sudo nginx -s reload').err, /^\S+ \S+ \[notice\] \d+#\d+: signal process started\n$/);
    assert.match(run(sh, 'nginx -s reload').err, /\[alert\] \d+#\d+: kill\(\d+, 1\) failed \(1: Operation not permitted\)\n$/);
  });

  it('restart с ошибкой: nginx не запустился, в status — ExecStartPre', () => {
    const sh = server(SITE);
    sh.fs.as('root', () => sh.fs.writeFile('/etc/nginx/sites-available/shop', SITE.replace('proxy_pass', 'proxy_pas')));
    assert.match(run(sh, 'sudo systemctl restart nginx').err, /^Job for nginx\.service failed because the control process exited with error code\./);
    const status = run(sh, 'systemctl status nginx').out;
    assert.match(status, /Active: failed \(Result: exit-code\)/);
    assert.match(status, /Process: \d+ ExecStartPre=\/usr\/sbin\/nginx -t -q -g daemon on; master_process on; \(code=exited, status=1\/FAILURE\)/);
    assert.match(status, /unknown directive "proxy_pas"[^\n]*\n[^\n]*nginx: configuration file \/etc\/nginx\/nginx\.conf test failed/);
  });

  it('-s stop останавливает, без master — нет pid-файла', () => {
    const sh = server(SITE);
    run(sh, 'sudo nginx -s stop');
    assert.equal(run(sh, 'systemctl is-active nginx').out, 'inactive\n');
    assert.match(run(sh, 'sudo nginx -s reload').err, /\[error\] \d+#\d+: open\(\) "\/run\/nginx\.pid" failed \(2: No such file or directory\)\n$/);
  });
});

const ROUTES = `server {
    listen 80;
    server_name shop.example;
    root /var/www/shop;
    index index.html;
    client_max_body_size 1m;
    add_header X-Site shop;

    location = /exact { return 200 "exact\\n"; }
    location ^~ /static/ { alias /srv/shop/static/; }
    location ~* \\.(css|js)$ { return 200 "regex\\n"; }
    location /api/ {
        proxy_pass http://127.0.0.1:8000/;
        proxy_read_timeout 10s;
    }
    location /spa/ { try_files $uri $uri/ /app.html; }
    location /old { return 301 $scheme://$host/new$request_uri; }
    location /tmp { return 302 /exact; }
    location /loop { return 301 /loop; }
    location /drop { return 444; }
    location /hdr { add_header X-Always yes always; add_header X-Normal yes; return 404; }
    location / { try_files $uri $uri/ =404; }
}
`;
const FILES = {
  '/srv/shop/static/css/app.css': 'body{}\n', '/var/www/shop/index.html': '<h1>Shop</h1>\n',
  '/var/www/shop/docs/index.html': 'docs\n', '/var/www/shop/app.html': 'spa\n',
  '/home/shop/photo.jpg': { content: 'x', size: 3000000 }, '/home/shop/small.txt': 'x'.repeat(500),
};
const get = (sh, path, flags = '-si') => run(sh, `curl ${flags} -H "Host: shop.example" "http://127.0.0.1${path}"`);
const headers = (text) => text.split('\n\n')[0].split('\n').filter((line) => !line.startsWith('Date:'));

describe('ответы: location, try_files, return, add_header', () => {
  const sh = server(ROUTES, FILES);

  it('= точное; ^~ без регулярок; регулярка важнее префикса; заголовки как у nginx', () => {
    const exact = get(sh, '/exact').out;
    assert.deepEqual(headers(exact), ['HTTP/1.1 200 OK', 'Server: nginx/1.24.0 (Ubuntu)', 'Content-Type: application/octet-stream', 'Content-Length: 6', 'Connection: keep-alive', 'X-Site: shop']);
    assert.match(exact, /\n\nexact\n$/);
    assert.deepEqual(headers(get(sh, '/static/css/app.css').out).map((line) => line.split(':')[0]),
      ['HTTP/1.1 200 OK', 'Server', 'Content-Type', 'Content-Length', 'Last-Modified', 'Connection', 'ETag', 'X-Site', 'Accept-Ranges']);
    assert.match(get(sh, '/x/a.CSS').out, /Content-Type: text\/css[\s\S]*\n\nregex\n$/);
  });

  it('каталог без слеша — 301; index; try_files с запасным файлом', () => {
    assert.match(get(sh, '/docs').out, /^HTTP\/1\.1 301 Moved Permanently\n[\s\S]*Location: http:\/\/shop\.example\/docs\/\nConnection: keep-alive\n/);
    assert.match(get(sh, '/docs/').out, /\n\ndocs\n$/);
    assert.match(get(sh, '/spa/any/page').out, /\n\nspa\n$/);
    assert.match(get(sh, '/nofile').out, /^HTTP\/1\.1 404 Not Found\n/);
  });

  it('return 301/302: Location, порядок заголовков, 302 Moved Temporarily', () => {
    const old = headers(get(sh, '/old?a=1').out);
    assert.deepEqual(old.slice(-3), ['Connection: keep-alive', 'Location: http://shop.example/new/old?a=1', 'X-Site: shop']);
    const tmp = get(sh, '/tmp').out;
    assert.match(tmp, /^HTTP\/1\.1 302 Moved Temporarily\n[\s\S]*Location: http:\/\/shop\.example\/exact\nConnection/);
    assert.match(tmp, /<title>302 Found<\/title>/);
  });

  it('add_header в location отменяет серверные; без always — не на 404', () => {
    const hdr = headers(get(sh, '/hdr').out);
    assert.ok(hdr.includes('X-Always: yes'));
    assert.ok(!hdr.some((line) => line.startsWith('X-Normal') || line.startsWith('X-Site')));
  });

  it('444 — пустой ответ; бесконечный редирект — 50 переходов; --max-redirs', () => {
    assert.deepEqual(get(sh, '/drop'), { out: '', err: '', code: 52 });   // -s: без сообщения
    assert.equal(get(sh, '/drop', '-i').err, 'curl: (52) Empty reply from server\n');
    const loop = run(sh, 'curl -sIL http://shop.example/loop');
    assert.equal(loop.code, 47);
    assert.equal(loop.out.match(/^HTTP\/1\.1 301/gm).length, 51);
    assert.equal(loop.err, '');   // -s — без сообщения, только код 47
    assert.equal(run(sh, 'curl -IL http://shop.example/loop').err, 'curl: (47) Maximum (50) redirects followed\n');
    assert.equal(run(sh, 'curl -sSL --max-redirs 3 http://shop.example/loop').err, 'curl: (47) Maximum (3) redirects followed\n');
    assert.match(run(sh, 'curl -sL http://shop.example/tmp').out, /^exact\n$/);
  });

  it('proxy_pass со слешем — префикс location заменяется', () => {
    assert.match(get(sh, '/api/health/').out, /\n\n\{"status": "ok"\}$/);
  });
});

describe('413 и 504', () => {
  it('client_max_body_size: curl -F и --data-binary, error.log', () => {
    const sh = server(ROUTES, FILES);
    const form = get(sh, '/api/upload/', '-si -F file=@photo.jpg').out;
    assert.deepEqual(headers(form).slice(0, 5), ['HTTP/1.1 413 Request Entity Too Large', 'Server: nginx/1.24.0 (Ubuntu)', 'Content-Type: text/html', 'Content-Length: 192', 'Connection: close']);
    assert.equal(get(sh, '/api/upload/', '-s -o /dev/null -w %{http_code} --data-binary @photo.jpg').out, '413');
    assert.match(run(sh, 'sudo tail -2 /var/log/nginx/error.log').out,
      /\[error\] \d+#\d+: \*\d+ client intended to send too large body: 3000199 bytes, client: 127\.0\.0\.1, server: shop\.example, request: "POST \/api\/upload\/ HTTP\/1\.1", host: "shop\.example"\n.*too large body: 3000000 bytes/);
    assert.equal(run(sh, 'curl -s -F file=@small.txt -o /dev/null -w %{size_upload} http://127.0.0.1/').out, '699');
    assert.deepEqual(run(sh, 'curl -s -F file=@nosuch.jpg http://127.0.0.1/'), { out: '', err: '', code: 26 });
    assert.equal(run(sh, 'curl -sS -F file=@nosuch.jpg http://127.0.0.1/').err, 'curl: (26) Failed to open/read local data from file/application\n');
  });

  it('медленное приложение: 504 по proxy_read_timeout, часы идут; gunicorn --timeout — 500', () => {
    const sh = server(ROUTES, FILES);
    const before = Number(run(sh, 'date +%s').out);
    assert.match(get(sh, '/api/slow/?seconds=20').out, /^HTTP\/1\.1 504 Gateway Time-out\n/);
    const after = Number(run(sh, 'date +%s').out);
    assert.ok(after - before >= 10, 'curl ждал proxy_read_timeout');
    assert.match(run(sh, 'sudo tail -1 /var/log/nginx/error.log').out, /upstream timed out \(110: Connection timed out\) while reading response header from upstream, client: 127\.0\.0\.1, server: shop\.example, request: "GET \/api\/slow\/\?seconds=20 HTTP\/1\.1", upstream: "http:\/\/127\.0\.0\.1:8000\/slow\/\?seconds=20", host: "shop\.example"/);
    assert.match(get(sh, '/api/slow/?seconds=5').out, /\n\n\{"report": "ready", "seconds": 5\}$/);
    // таймаут nginx больше, чем у gunicorn: воркер убит, клиенту — 500 от gunicorn
    sh.fs.as('root', () => sh.fs.writeFile('/etc/nginx/sites-available/shop', ROUTES.replace('proxy_read_timeout 10s', 'proxy_read_timeout 60s')));
    run(sh, 'sudo systemctl reload nginx');
    assert.match(get(sh, '/api/slow/?seconds=45').out, /^HTTP\/1\.1 500 Internal Server Error\n[\s\S]*<title>Internal Server Error<\/title>/);
    assert.match(run(sh, 'sudo journalctl -u gunicorn -n 12').out, /\[CRITICAL\] WORKER TIMEOUT \(pid:\d+\)[\s\S]*\[ERROR\] Error handling request \/slow\/[\s\S]*SystemExit: 1[\s\S]*Worker exiting[\s\S]*Booting worker with pid/);
  });
});

describe('nginx в контейнере (1.27.5) и ленивая загрузка', () => {
  it('docker exec web nginx -t: две строки на ошибку; reload; host not found без порта', () => {
    const sh = shellFromSetup({ docker: { images: ['nginx:1.27'] } });
    run(sh, 'docker run -d --name web -p 8080:80 nginx:1.27');
    assert.equal(run(sh, 'docker exec web nginx -t').err, 'nginx: the configuration file /etc/nginx/nginx.conf syntax is ok\nnginx: configuration file /etc/nginx/nginx.conf test is successful\n');
    run(sh, `docker exec web sh -c 'echo "server { listen 80; location / { proxy_pass http://app:8000; } }" > /etc/nginx/conf.d/default.conf'`);
    const failed = run(sh, 'docker exec web nginx -t');
    assert.match(failed.err, /^\S+ \S+ \[emerg\] \d+#\d+: host not found in upstream "app" in \/etc\/nginx\/conf\.d\/default\.conf:1\nnginx: \[emerg\] host not found in upstream "app" in \/etc\/nginx\/conf\.d\/default\.conf:1\nnginx: configuration file \/etc\/nginx\/nginx\.conf test failed\n$/);
    run(sh, `docker exec web sh -c 'echo "server { listen 80; location / { return 200 ok; } }" > /etc/nginx/conf.d/default.conf'`);
    assert.match(run(sh, 'docker exec web nginx -s reload').err, /\[notice\] \d+#\d+: signal process started\n$/);
    assert.equal(run(sh, 'curl -s localhost:8080/').out, 'ok');
    assert.match(run(sh, 'docker logs web').err, /signal 1 \(SIGHUP\) received from \d+, reconfiguring/);
  });

  it('когда нужен модуль: setup, строка, установленный nginx', () => {
    assert.equal(taskNeedsNginx({ services: { nginx: { active: true } } }), true);
    assert.equal(taskNeedsNginx({ files: { '/home/shop/a.txt': 'x' } }, [{ path: '/home/shop/a.txt', exists: true }]), false);
    assert.equal(lineNeedsNginx('ls -la'), false);   // модуль уже загружен в тестах — больше не нужен
  });
});

// --- шаг 2: что видит приложение (Н3), upstream, log_format (Н11) ---

const unit = (name, bind) => `[Unit]\nDescription=${name}\n[Service]\nUser=shop\nRuntimeDirectory=${name}\nWorkingDirectory=/srv/shop\nExecStart=/srv/shop/venv/bin/gunicorn --workers 1 --bind ${bind} config.wsgi:application\n[Install]\nWantedBy=multi-user.target\n`;
const PROXY = `log_format timing '$remote_addr "$request" $status rt=$request_time urt=$upstream_response_time ua=$upstream_addr us=$upstream_status xff=$http_x_forwarded_for';
upstream app {
    server 127.0.0.1:8000;
    server 127.0.0.1:8001;
}
server {
    listen 81;
    server_name shop.example;
    access_log /var/log/nginx/shop.access.log timing;
    error_log /var/log/nginx/shop.error.log;
    location / { proxy_pass http://app; }
    location /plain/ { proxy_pass http://127.0.0.1:8000/debug/headers/; }
    location /params/ { include proxy_params; proxy_pass http://127.0.0.1:8000/debug/headers/; }
    location /sock/ { include proxy_params; proxy_pass http://unix:/run/g1/gunicorn.sock:/debug/headers/; }
    location /host/ { proxy_set_header Host $host; proxy_pass http://127.0.0.1:8000/debug/headers/; }
}
`;
function proxied() {
  return shellFromSetup({
    files: {
      '/etc/nginx/sites-available/shop': PROXY,
      '/etc/systemd/system/gunicorn.service': { content: unit('g1', '127.0.0.1:8000 --bind unix:/run/g1/gunicorn.sock'), owner: 'root' },
      '/etc/systemd/system/gunicorn2.service': { content: unit('g2', '127.0.0.1:8001'), owner: 'root' },
      '/srv/shop/venv/bin/gunicorn': { content: '#!/srv/shop/venv/bin/python3\n', mode: '755' },
    },
    links: { '/etc/nginx/sites-enabled/shop': '/etc/nginx/sites-available/shop' },
    services: { nginx: { active: true }, gunicorn: { active: true }, gunicorn2: { active: true } },
  });
}
const meta = (sh, path, flags = '-H "Host: shop.example:81"') => JSON.parse(run(sh, `curl -s ${flags} http://127.0.0.1:81${path}`).out);

describe('Н3: заголовки к приложению (/debug/headers/)', () => {
  it('без proxy_set_header — Host $proxy_host, X-* нет; proxy_params — всё; location заменяет заголовки сервера', () => {
    const sh = proxied();
    assert.deepEqual(meta(sh, '/plain/'), {
      HTTP_HOST: '127.0.0.1:8000', REMOTE_ADDR: '127.0.0.1', HTTP_X_REAL_IP: null,
      HTTP_X_FORWARDED_FOR: null, HTTP_X_FORWARDED_PROTO: null, SERVER_PORT: '8000',
    });
    assert.deepEqual(meta(sh, '/params/'), {
      HTTP_HOST: 'shop.example:81', REMOTE_ADDR: '127.0.0.1', HTTP_X_REAL_IP: '127.0.0.1',
      HTTP_X_FORWARDED_FOR: '127.0.0.1', HTTP_X_FORWARDED_PROTO: 'http', SERVER_PORT: '8000',
    });
    assert.equal(meta(sh, '/params/', '-H "Host: shop.example" -H "X-Forwarded-For: 203.0.113.7"').HTTP_X_FORWARDED_FOR, '203.0.113.7, 127.0.0.1');
    assert.deepEqual([meta(sh, '/host/').HTTP_HOST, meta(sh, '/host/').HTTP_X_REAL_IP], ['shop.example', null]);
    const sock = meta(sh, '/sock/');
    assert.deepEqual([sock.REMOTE_ADDR, sock.SERVER_PORT], ['', '81']);   // unix-сокет: адреса клиента нет
    assert.equal(JSON.parse(run(sh, 'curl -s http://127.0.0.1:8000/debug/headers/').out).HTTP_HOST, '127.0.0.1:8000');
  });

  it('upstream: по кругу; упал один — запрос уходит на второй, упавший пропускается; упали все — no live upstreams', () => {
    const sh = proxied();
    assert.deepEqual([1, 2, 3, 4].map(() => meta(sh, '/debug/headers/', '').SERVER_PORT), ['8000', '8001', '8000', '8001']);
    run(sh, 'sudo systemctl stop gunicorn2');
    run(sh, 'curl -s http://127.0.0.1:81/a; curl -s http://127.0.0.1:81/b; curl -s http://127.0.0.1:81/c');
    const log = run(sh, 'sudo tail -3 /var/log/nginx/shop.access.log').out;
    assert.match(log, /"GET \/b HTTP\/1\.1" 404 rt=0\.001 urt=0\.000, 0\.001 ua=127\.0\.0\.1:8001, 127\.0\.0\.1:8000 us=502, 404 xff=-\n.*"GET \/c HTTP\/1\.1" 404 rt=0\.001 urt=0\.001 ua=127\.0\.0\.1:8000 us=404 xff=-\n$/);
    assert.match(run(sh, 'sudo cat /var/log/nginx/shop.error.log').out, /^\S+ \S+ \[error\] \d+#\d+: \*\d+ connect\(\) failed \(111: Connection refused\) while connecting to upstream, client: 127\.0\.0\.1, server: shop\.example, request: "GET \/b HTTP\/1\.1", upstream: "http:\/\/127\.0\.0\.1:8001\/b", host: "127\.0\.0\.1:81"\n$/);
    run(sh, 'sudo systemctl stop gunicorn');
    assert.equal(run(sh, 'curl -s -o /dev/null -w %{http_code} http://127.0.0.1:81/d').out, '502');
    assert.equal(run(sh, 'curl -s -o /dev/null -w %{http_code} http://127.0.0.1:81/e').out, '502');
    assert.match(run(sh, 'sudo tail -1 /var/log/nginx/shop.error.log').out, /no live upstreams while connecting to upstream, .*upstream: "http:\/\/app\/e"/);
    assert.match(run(sh, 'sudo tail -1 /var/log/nginx/shop.access.log').out, /ua=app us=502/);
    assert.equal(run(sh, 'sudo test -e /var/log/nginx/error.log; echo $?').out, '1\n');   // error_log сайта — свой файл
  });
});

describe('Н11: log_format и журналы', () => {
  it('combined по умолчанию, escape (\\x22 и json), несколько access_log', () => {
    const sh = server(`log_format j escape=json '{"s":"$status","q":"$request"}';\nserver {\n    listen 81;\n    access_log /var/log/nginx/j.log j;\n    access_log /var/log/nginx/k.log;\n    location / { return 200 ok; }\n}\n`);
    run(sh, 'curl -s "http://127.0.0.1:81/a\\"b"');
    assert.equal(run(sh, 'sudo cat /var/log/nginx/j.log').out, '{"s":"200","q":"GET /a\\"b HTTP/1.1"}\n');
    assert.match(run(sh, 'sudo cat /var/log/nginx/k.log').out, /^127\.0\.0\.1 - - \[\d\d\/\w{3}\/\d{4}:[\d:]{8} \+0300\] "GET \/a\\x22b HTTP\/1\.1" 200 2 "-" "curl\/8\.5\.0"\n$/);
  });

  const cases = [
    ['неизвестный формат', 'server {\n listen 81;\n access_log /var/log/nginx/x.log nosuch;\n}\n', '[emerg] unknown log format "nosuch" in /etc/nginx/sites-enabled/shop:3'],
    ['combined уже есть', 'log_format combined "$status";\n', '[emerg] duplicate "log_format" name "combined" in /etc/nginx/sites-enabled/shop:1'],
    ['log_format в server', 'server {\n listen 81;\n log_format a "$status";\n}\n', '[emerg] "log_format" directive is not allowed here in /etc/nginx/sites-enabled/shop:3'],
    ['уровень error_log', 'server {\n listen 81;\n error_log /var/log/nginx/e.log debugx;\n}\n', '[emerg] invalid log level "debugx" in /etc/nginx/sites-enabled/shop:3'],
  ];
  for (const [name, site, expected] of cases) {
    it(name, () => {
      const sh = server(SITE);
      sh.fs.as('root', () => sh.fs.writeFile('/etc/nginx/sites-available/shop', site));
      assert.equal(firstError(sh), expected);
    });
  }

  it('папки журнала нет — «syntax is ok», потом open() failed', () => {
    const sh = server(SITE);
    sh.fs.as('root', () => sh.fs.writeFile('/etc/nginx/sites-available/shop', 'server {\n listen 81;\n access_log /var/log/shop/access.log;\n}\n'));
    assert.match(run(sh, 'sudo nginx -t').err, /^nginx: the configuration file \/etc\/nginx\/nginx\.conf syntax is ok\n\S+ \S+ \[emerg\] \d+#\d+: open\(\) "\/var\/log\/shop\/access\.log" failed \(2: No such file or directory\)\nnginx: configuration file \/etc\/nginx\/nginx\.conf test failed\n$/);
    run(sh, 'sudo mkdir /var/log/shop');
    assert.equal(run(sh, 'sudo nginx -t').code, 0);
  });
});

// --- шаг 3: allow/deny, limit_req (Н7), gzip, expires (Н9), curl -w ---

const LIMITS = `limit_req_zone $binary_remote_addr zone=one:10m rate=1r/s;
limit_req_zone $binary_remote_addr zone=two:10m rate=60r/m;
server {
    listen 81;
    root /var/www/shop;
    location /admin/ { allow 127.0.0.1; deny all; }
    location /early/ { deny all; return 200 "early\\n"; }
    location /api/ { limit_req zone=one; }
    location /burst/ { limit_req zone=one burst=3 nodelay; limit_req_status 429; }
    location /delay/ { limit_req zone=two burst=3; }
    location /static/ { expires 30d; gzip on; gzip_types text/css; gzip_vary on; }
    location /nogz/ { alias /var/www/shop/static/; expires max; }
}
`;
function limited() {
  const files = { '/etc/nginx/sites-available/shop': LIMITS, '/var/www/shop/index.html': '<h1>Shop</h1>\n', '/var/www/shop/static/app.css': 'body { color: red; }\n'.repeat(200) };
  for (const dir of ['admin', 'api', 'burst', 'delay']) files[`/var/www/shop/${dir}/index.html`] = `${dir}\n`;
  return shellFromSetup({ files, links: { '/etc/nginx/sites-enabled/shop': '/etc/nginx/sites-available/shop' }, services: { nginx: { active: true } } });
}
const codes = (sh, path, n) => run(sh, `for i in $(seq ${n}); do curl -s -o /dev/null -w "%{http_code} " http://127.0.0.1:81${path}; done`).out.trim();

describe('Н7: allow/deny и limit_req', () => {
  it('allow/deny: первое подходящее правило; запрет — 403 и access forbidden by rule; return раньше access', () => {
    const sh = limited();
    assert.equal(codes(sh, '/admin/', 1), '200');
    assert.equal(run(sh, 'curl -s -o /dev/null -w %{http_code} http://10.0.0.5:81/admin/').out, '403');
    assert.match(run(sh, 'sudo tail -1 /var/log/nginx/error.log').out, /\[error\] \d+#\d+: \*\d+ access forbidden by rule, client: 10\.0\.0\.5, server: , request: "GET \/admin\/ HTTP\/1\.1", host: "10\.0\.0\.5:81"/);
    assert.equal(run(sh, 'curl -s http://10.0.0.5:81/early/').out, 'early\n');   // return — фаза rewrite, до deny
  });

  it('limit_req: 503 сверх нормы, burst+nodelay+429, без nodelay — ожидание; index не считается дважды', () => {
    const sh = limited();
    assert.equal(codes(sh, '/api/', 4), '200 503 503 503');
    assert.match(run(sh, 'sudo tail -1 /var/log/nginx/error.log').out, /limiting requests, excess: (0\.9\d\d|1\.000) by zone "one", client: 127\.0\.0\.1/);
    assert.equal(codes(sh, '/burst/', 6), '200 200 200 429 429 429');
    const page = run(sh, 'curl -si http://127.0.0.1:81/burst/').out;
    assert.match(page, /^HTTP\/1\.1 429 Too Many Requests\n[\s\S]*Content-Length: 178\n/);
    const times = run(sh, 'for i in 1 2 3; do curl -s -o /dev/null -w "%{time_total}\\n" http://127.0.0.1:81/delay/; done').out.trim().split('\n').map(Number);
    assert.ok(times[0] < 0.01 && times[1] > 0.9 && times[2] > 0.9, `ожидание: ${times}`);
  });
});

describe('Н9: gzip и expires', () => {
  it('--compressed: заголовки как у nginx, сжатый размер; без --compressed — обычный ответ с Vary', () => {
    const sh = limited();
    const head = headers(run(sh, 'curl -si --compressed http://127.0.0.1:81/static/app.css').out).map((line) => line.split(':')[0]);
    assert.deepEqual(head, ['HTTP/1.1 200 OK', 'Server', 'Content-Type', 'Last-Modified', 'Transfer-Encoding', 'Connection', 'Vary', 'ETag', 'Expires', 'Cache-Control', 'Content-Encoding']);
    assert.match(run(sh, 'curl -sI --compressed http://127.0.0.1:81/static/app.css').out, /ETag: W\/"[0-9a-f]+-1068"\nExpires: .*\nCache-Control: max-age=2592000\nContent-Encoding: gzip\n/);
    const size = Number(run(sh, 'curl -s --compressed -o /dev/null -w %{size_download} http://127.0.0.1:81/static/app.css').out);
    assert.ok(size > 60 && size < 120, `размер gzip ${size}`);
    assert.match(run(sh, 'curl -s --compressed http://127.0.0.1:81/static/app.css').out, /^body \{ color: red; \}\n/);
    const plain = run(sh, 'curl -sI http://127.0.0.1:81/static/app.css').out;
    assert.match(plain, /Content-Length: 4200\n[\s\S]*Vary: Accept-Encoding\nETag: "[0-9a-f]+-1068"\n[\s\S]*Accept-Ranges: bytes/);
    assert.match(run(sh, 'curl -sI http://127.0.0.1:81/nogz/app.css').out, /Expires: Thu, 31 Dec 2037 23:55:55 GMT\nCache-Control: max-age=315360000\n/);
    assert.match(run(sh, 'curl -H "Accept-Encoding: gzip" http://127.0.0.1:81/static/app.css').err, /^Warning: Binary output can mess up your terminal/);
    assert.doesNotMatch(run(sh, 'curl -sI --compressed http://127.0.0.1:81/').out, /Content-Encoding/);   // 14 байт < gzip_min_length
  });
});

describe('curl -w и ошибки шага 3', () => {
  it('-w: время, размер, адрес, редирект; неизвестное имя; 000 без соединения', () => {
    const sh = limited();
    assert.match(run(sh, 'curl -s -o /dev/null -w "%{time_total} %{size_download} %{url_effective} %{remote_ip}:%{remote_port} %{content_type} %{num_redirects}" http://127.0.0.1:81/static/app.css').out,
      /^0\.000\d{3} 4200 http:\/\/127\.0\.0\.1:81\/static\/app\.css 127\.0\.0\.1:81 text\/css 0$/);
    assert.equal(run(sh, 'curl -s -o /dev/null -w "%{redirect_url}" http://127.0.0.1:81/admin').out, 'http://127.0.0.1:81/admin/');
    assert.deepEqual(run(sh, 'curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:1/'), { out: '000', err: '', code: 7 });
    assert.equal(run(sh, 'curl -o /dev/null -w "%{nosuch}" http://127.0.0.1:81/').err, "curl: unknown --write-out variable: 'nosuch'\n");
  });

  const cases = [
    ['rate', 'limit_req_zone $binary_remote_addr zone=a:10m rate=1x/s;\n', '[emerg] invalid rate "rate=1x/s" in /etc/nginx/sites-enabled/shop:1'],
    ['burst', 'limit_req_zone $binary_remote_addr zone=a:10m rate=1r/s;\nserver {\n listen 82;\n location / { limit_req zone=a burst=x; }\n}\n', '[emerg] invalid burst value "burst=x" in /etc/nginx/sites-enabled/shop:4'],
    ['статус', 'server {\n listen 82;\n location / { limit_req_status 200; }\n}\n', '[emerg] value must be between 400 and 599 in /etc/nginx/sites-enabled/shop:3'],
    ['адрес', 'server {\n listen 82;\n location / { deny 10.0.0.0/33; }\n}\n', '[emerg] invalid parameter "10.0.0.0/33" in /etc/nginx/sites-enabled/shop:3'],
    ['expires', 'server {\n listen 82;\n location / { expires 30x; }\n}\n', '[emerg] "expires" directive invalid value in /etc/nginx/sites-enabled/shop:3'],
    ['gzip_comp_level', 'server {\n listen 82;\n location / { gzip_comp_level 12; }\n}\n', '[emerg] value must be between 1 and 9 in /etc/nginx/sites-enabled/shop:3'],
  ];
  for (const [name, site, expected] of cases) {
    it(name, () => {
      const sh = server(SITE);
      sh.fs.as('root', () => sh.fs.writeFile('/etc/nginx/sites-available/shop', site));
      assert.equal(firstError(sh), expected);
    });
  }

  it('зона без limit_req_zone — после «syntax is ok»', () => {
    const sh = server(SITE);
    sh.fs.as('root', () => sh.fs.writeFile('/etc/nginx/sites-available/shop', 'server {\n listen 82;\n location / { limit_req zone=nope; }\n}\n'));
    assert.match(run(sh, 'sudo nginx -t').err, /syntax is ok\n\S+ \S+ \[emerg\] \d+#\d+: zero size shared memory zone "nope"\nnginx: configuration file \/etc\/nginx\/nginx\.conf test failed\n$/);
  });
});
