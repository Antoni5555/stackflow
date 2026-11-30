// Linux-симулятор (src/static/js/engines/linux/): команды, права, конвейеры, скрипты.
// Запуск: node --test tests/js/*.test.js

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { VirtualFS } from '../../src/static/js/engines/linux/fs.js';
import { Shell } from '../../src/static/js/engines/linux/shell.js';
import '../../src/static/js/engines/nginx/index.js';   // учебный nginx — модуль грузится лениво, в тестах сразу

/** Оболочка над setup задачи; cwd — из setup или домашняя папка. */
function shell(setup = {}) {
  return new Shell(VirtualFS.fromSetup(setup), setup.cwd ? { cwd: setup.cwd } : {});
}

/** Выполнить строку: {out, err, code}. */
function run(sh, line) {
  const { chunks, action } = sh.run(line);
  return {
    out: chunks.filter((c) => !c.err).map((c) => c.text).join(''),
    err: chunks.filter((c) => c.err).map((c) => c.text).join(''),
    code: sh.status,
    action,
  };
}

const SHOP = {
  cwd: '/srv/shop',
  files: {
    '/srv/shop/config/settings.ini': 'DEBUG=False\nSECRET=abc\n',
    '/srv/shop/logs/app.log': 'INFO start\nERROR db down\nINFO ok\nERROR timeout\n',
    '/srv/shop/orders.csv': 'id,city,total\n1,Moscow,500\n2,Kazan,1200\n3,Moscow,90\n',
    '/srv/shop/.env': 'SECRET_KEY=x\n',
    '/var/log/big.log': { size: '6M', owner: 'root', mtime: 10 },
    '/var/log/small.log': { content: 'x\n', owner: 'root', mtime: 1 },
    '/etc/nginx/nginx.conf': { content: 'server {}\n', owner: 'root' },
  },
  dirs: ['/srv/shop/backup', { '/etc/nginx/sites-enabled': { owner: 'root' } }],
};

describe('навигация', () => {
  it('pwd, cd, cd -, cd ~ и приглашение', () => {
    const sh = shell(SHOP);
    assert.equal(run(sh, 'pwd').out, '/srv/shop\n');
    run(sh, 'cd config');
    assert.equal(sh.cwd, '/srv/shop/config');
    assert.equal(run(sh, 'cd -').out, '/srv/shop\n');
    run(sh, 'cd ~');
    assert.equal(sh.prompt(), 'shop@server:~$ ');
    assert.match(run(sh, 'cd /nope').err, /^bash: cd: \/nope: No such file or directory/);
    assert.match(run(sh, 'cd /srv/shop/orders.csv').err, /Not a directory/);
    assert.match(run(sh, 'cd /root').err, /Permission denied/);
  });

  it('ls: скрытые, флаги вместе, в конвейере — по строке', () => {
    const sh = shell(SHOP);
    assert.equal(run(sh, 'ls').out, 'backup  config  logs  orders.csv\n');
    assert.equal(run(sh, 'ls -a').out, '.  ..  .env  backup  config  logs  orders.csv\n');
    assert.equal(run(sh, 'ls | wc -l').out, '4\n');
    const long = run(sh, 'ls -la config').out;
    assert.match(long, /^total \d+\n/);
    assert.match(long, /-rw-r--r-- 1 shop shop \s*23 \w{3} [ \d]\d \d\d:\d\d settings\.ini/);
    assert.match(run(sh, 'ls -lh /var/log').out, /6\.0M .* big\.log/);
    assert.equal(run(sh, 'ls nope').err, "ls: cannot access 'nope': No such file or directory\n");
    assert.equal(sh.status, 2);
    assert.match(run(sh, 'ls -z').err, /invalid option -- 'z'/);
  });

  it('--help у команд — коротко по-русски', () => {
    const sh = shell();
    assert.match(run(sh, 'ls --help').out, /-l\s+подробно/);
    assert.match(run(sh, 'cp --help').out, /-r/);
  });
});

describe('файлы', () => {
  it('cp без -r пропускает папку, с -r копирует', () => {
    const sh = shell(SHOP);
    const result = run(sh, 'cp config backup/');
    assert.equal(result.err, "cp: -r not specified; omitting directory 'config'\n");
    assert.equal(result.code, 1);
    run(sh, 'cp -r config backup/');
    assert.equal(run(sh, 'cat backup/config/settings.ini').out, 'DEBUG=False\nSECRET=abc\n');
    assert.ok(sh.fs.exists('/srv/shop/config/settings.ini'));
  });

  it('mv переносит папку целиком и переименовывает файлы', () => {
    const sh = shell(SHOP);
    run(sh, 'mv config backup/');
    assert.equal(run(sh, 'cat backup/config/settings.ini').code, 0);
    assert.ok(!sh.fs.exists('/srv/shop/config'));
    run(sh, 'mv orders.csv orders_old.csv');
    assert.deepEqual(run(sh, 'ls').out, 'backup  logs  orders_old.csv\n');
    assert.equal(run(sh, 'mv nope x').err, "mv: cannot stat 'nope': No such file or directory\n");
  });

  it('mkdir -p, touch, rm, rm -rf, защита от rm -rf /', () => {
    const sh = shell(SHOP);
    assert.equal(run(sh, 'mkdir a/b').err, 'mkdir: cannot create directory ‘a/b’: No such file or directory\n');
    run(sh, 'mkdir -p a/b/c && touch a/b/c/file.txt');
    assert.ok(sh.fs.exists('/srv/shop/a/b/c/file.txt'));
    assert.equal(run(sh, 'mkdir a').err, 'mkdir: cannot create directory ‘a’: File exists\n');
    assert.equal(run(sh, 'rm a').err, "rm: cannot remove 'a': Is a directory\n");
    run(sh, 'rm -rf a');
    assert.ok(!sh.fs.exists('/srv/shop/a'));
    assert.equal(run(sh, 'rm -f nope').code, 0);
    assert.match(run(sh, 'rm -rf /').err, /dangerous to operate recursively on '\/'/);
  });

  it('ссылки: ln -s и жёсткая ln', () => {
    const sh = shell(SHOP);
    run(sh, 'ln -s /srv/shop/config/settings.ini current.ini');
    assert.match(run(sh, 'ls -l current.ini').out, /^lrwxrwxrwx .* current\.ini -> \/srv\/shop\/config\/settings\.ini/);
    assert.equal(run(sh, 'cat current.ini').out, 'DEBUG=False\nSECRET=abc\n');
    run(sh, 'ln orders.csv hard.csv && echo "4,Omsk,1" >> hard.csv');
    assert.match(run(sh, 'tail -n 1 orders.csv').out, /Omsk/);
    assert.match(run(sh, 'ls -l orders.csv').out, /^-rw-r--r-- 2 /);
    assert.match(run(sh, 'ln config c2').err, /hard link not allowed for directory/);
  });

  it('скрытые файлы не попадают в *, кавычки отключают *', () => {
    const sh = shell(SHOP);
    assert.equal(run(sh, 'echo *').out, 'backup config logs orders.csv\n');
    assert.equal(run(sh, "echo '*'").out, '*\n');
    assert.equal(run(sh, 'echo logs/*.log').out, 'logs/app.log\n');
    assert.equal(run(sh, 'echo *.txt').out, '*.txt\n');            // нет совпадений — как есть
  });
});

describe('ls и символические ссылки — как в Ubuntu 24.04', () => {
  const SITES = {
    cwd: '/etc/nginx',
    files: {
      '/etc/nginx/sites-available/shop': { content: 'server {}\n', owner: 'root' },
      '/srv/shop/data/a.txt': 'a\n',
      '/srv/shop/backup/b.txt': 'b\n',
    },
    links: {
      '/etc/nginx/sites-enabled/shop': '/etc/nginx/sites-available/shop',
      '/etc/nginx/sites-enabled/shop2': 'sites-available/shop',   // битая: путь от sites-enabled
      '/etc/nginx/conf': '/etc/nginx/sites-available',
    },
  };

  it('ссылки из setup: владелец — как у папки, права lrwxrwxrwx', () => {
    const sh = shell(SITES);
    assert.match(run(sh, 'ls -l sites-enabled/shop').out,
      /^lrwxrwxrwx 1 root root \d+ .* sites-enabled\/shop -> \/etc\/nginx\/sites-available\/shop\n$/);
    assert.equal(run(sh, 'cat sites-enabled/shop').out, 'server {}\n');
  });

  it('битая ссылка: ls её показывает, cat — нет', () => {
    const sh = shell(SITES);
    assert.match(run(sh, 'ls -l sites-enabled/shop2').out, /sites-enabled\/shop2 -> sites-available\/shop\n$/);
    assert.equal(run(sh, 'ls sites-enabled/shop2').out, 'sites-enabled/shop2\n');
    assert.match(run(sh, 'cat sites-enabled/shop2').err, /No such file or directory/);
  });

  it('ссылка на папку: ls -l — сама ссылка, ls и «ссылка/» — содержимое', () => {
    const sh = shell(SITES);
    assert.match(run(sh, 'ls -l conf').out, /^lrwxrwxrwx .* conf -> \/etc\/nginx\/sites-available\n$/);
    assert.match(run(sh, 'ls -l conf/').out, /^total 4\n-rw-r--r-- .* shop\n$/);
    assert.equal(run(sh, 'ls conf').out, 'shop\n');
  });

  it('аргументы — по имени; total у папки из одних ссылок — 0; ссылок у папки — 2+', () => {
    const sh = shell(SITES);
    assert.equal(run(sh, 'ls /srv/shop/data/a.txt /srv/shop/backup/b.txt').out,
      '/srv/shop/backup/b.txt  /srv/shop/data/a.txt\n');
    assert.match(run(sh, 'ls -l sites-enabled').out, /^total 0\n/);
    const dirs = run(sh, 'ls -ld /srv/shop /srv/shop/data').out.split('\n');
    assert.match(dirs[0], /^drwxr-xr-x 4 /);   // . + имя в /srv + «..» в data и backup
    assert.match(dirs[1], /^drwxr-xr-x 2 /);
  });
});

describe('арифметика $((…)) — как в bash', () => {
  it('числа, переменные, $(…) внутри, порядок действий', () => {
    const sh = shell();
    assert.equal(run(sh, 'echo $(( $(nproc) * 2 + 1 ))').out, '5\n');
    assert.equal(run(sh, 'n=3; echo $((n+1)) $(($n*2)) "$((2**10))"').out, '4 6 1024\n');
    assert.equal(run(sh, 'echo $((7/2)) $((7%3)) $((-3+1)) $(( (1+2)*3 )) $((5 > 3)) $((1 && 0))').out, '3 1 -2 9 1 0\n');
    assert.equal(run(sh, 'i=0; i=$((i+1)); i=$((i+1)); echo $i').out, '2\n');
  });

  it('ошибка — сообщение bash, строка дальше не выполняется, код 1', () => {
    const sh = shell();
    assert.deepEqual(run(sh, 'echo $(( 7 / 0 )); echo after'), {
      out: '', err: 'bash: 7 / 0 : division by 0 (error token is "0 ")\n', code: 1, action: null,
    });
    assert.equal(run(sh, 'echo $((2 +))').err, 'bash: 2 +: syntax error: operand expected (error token is "+")\n');
    assert.equal(run(sh, 'echo $((2 3))').err, 'bash: 2 3: syntax error in expression (error token is "3")\n');
  });
});

describe('перенаправления и конвейеры', () => {
  it('>, >>, 2>, 2>&1, /dev/null, <', () => {
    const sh = shell(SHOP);
    run(sh, 'echo "DEBUG=True" > .env && echo "PORT=8000" >> .env');
    assert.equal(run(sh, 'cat .env').out, 'DEBUG=True\nPORT=8000\n');
    run(sh, 'ls nope 2> err.txt');
    assert.match(run(sh, 'cat err.txt').out, /cannot access 'nope'/);
    assert.equal(run(sh, 'ls nope 2>/dev/null').err, '');
    run(sh, 'ls nope orders.csv > all.txt 2>&1');
    assert.match(run(sh, 'cat all.txt').out, /cannot access 'nope'.*\norders\.csv\n$/s);
    assert.equal(run(sh, 'wc -l < orders.csv').out, '4\n');
    assert.equal(run(sh, 'echo x > /etc/hosts').err, 'bash: /etc/hosts: Permission denied\n');
    assert.equal(run(sh, 'echo x > nodir/file').err, 'bash: nodir/file: No such file or directory\n');
  });

  it('grep | sort | uniq -c | sort -nr и cut', () => {
    const sh = shell(SHOP);
    assert.equal(run(sh, 'grep ERROR logs/app.log').out, 'ERROR db down\nERROR timeout\n');
    assert.equal(run(sh, 'grep -c ERROR logs/app.log').out, '2\n');
    assert.equal(run(sh, 'grep -vn INFO logs/app.log').out, '2:ERROR db down\n4:ERROR timeout\n');
    assert.equal(run(sh, 'grep -i error logs/app.log | wc -l').out, '2\n');
    assert.equal(run(sh, 'grep -r SECRET .').out, '.env:SECRET_KEY=x\nconfig/settings.ini:SECRET=abc\n');
    assert.equal(run(sh, 'grep nothing logs/app.log').code, 1);
    assert.equal(
      run(sh, 'tail -n +2 orders.csv | cut -d , -f 2 | sort | uniq -c | sort -nr').out,
      '      2 Moscow\n      1 Kazan\n',
    );
    assert.equal(run(sh, 'sort -t, -n orders.csv').code, 2);
  });

  it('head и tail, -n N и -N', () => {
    const sh = shell(SHOP);
    assert.equal(run(sh, 'head -n 2 orders.csv').out, 'id,city,total\n1,Moscow,500\n');
    assert.equal(run(sh, 'tail -1 orders.csv').out, '3,Moscow,90\n');
    assert.match(run(sh, 'head nope').err, /head: cannot open 'nope' for reading: No such file or directory/);
  });

  it('&& и || по коду выхода, echo $?', () => {
    const sh = shell(SHOP);
    assert.equal(run(sh, 'ls nope 2>/dev/null && echo yes || echo no').out, 'no\n');
    run(sh, 'ls nope');
    assert.equal(run(sh, 'echo $?').out, '2\n');
    run(sh, 'foo');
    assert.equal(run(sh, 'echo $?').out, '127\n');
    assert.equal(run(sh, 'true; echo $?').out, '0\n');
  });
});

describe('как в Ubuntu: перенаправления, find без кавычек, tar', () => {
  const PROJECT = {
    cwd: '/srv/shop',
    files: {
      '/srv/shop/manage.py': 'print()\n',
      '/srv/shop/media/laptop-air.jpg': { size: '7M' },
      '/srv/shop/media/laptop-pro.jpg': { size: '14M' },
      '/srv/shop/notes.txt': { size: '1M' },
    },
  };

  it('перенаправления — слева направо', () => {
    const sh = shell(PROJECT);
    // ошибки ушли туда, куда вёл вывод до «> out.txt», — на экран
    const screen = run(sh, 'ls manage.py nope 2>&1 > out.txt');
    assert.equal(screen.out, "ls: cannot access 'nope': No such file or directory\n");
    assert.equal(run(sh, 'cat out.txt').out, 'manage.py\n');
    run(sh, 'ls manage.py nope > out.txt 2>&1');
    assert.equal(run(sh, 'cat out.txt').out,
      "ls: cannot access 'nope': No such file or directory\nmanage.py\n");
    // вывод в конвейер, ошибки — тоже туда
    assert.equal(run(sh, 'ls nope 2>&1 | wc -l').out, '1\n');
  });

  it('find -name *.jpg без кавычек — подсказка bash-ловушки', () => {
    const sh = shell({ ...PROJECT, cwd: '/srv/shop/media' });
    const result = run(sh, 'find . -name *.jpg');
    assert.equal(result.err, "find: paths must precede expression: `laptop-pro.jpg'\n"
      + "find: possible unquoted pattern after predicate `-name'?\n");
    assert.equal(result.code, 1);
    assert.equal(run(sh, "find . -name '*.jpg'").out, './laptop-air.jpg\n./laptop-pro.jpg\n');
  });

  it('tar: нет файла — Cannot stat, архив из остальных, код 2', () => {
    const sh = shell(PROJECT);
    const result = run(sh, 'tar -czf a.tar.gz manage.py nope');
    assert.equal(result.err, 'tar: nope: Cannot stat: No such file or directory\n'
      + 'tar: Exiting with failure status due to previous errors\n');
    assert.equal(result.code, 2);
    assert.equal(run(sh, 'tar -tzf a.tar.gz').out, 'manage.py\n');
  });

  it('gzip почти не сжимает фото, текст — сжимает', () => {
    const sh = shell(PROJECT);
    run(sh, 'tar -czf media.tar.gz media');
    const media = Number(run(sh, 'ls -l media.tar.gz').out.split(/\s+/)[4]);
    assert.ok(media > 21 * 1024 * 1024 * 0.97, `архив фото ${media}`);
    run(sh, 'gzip notes.txt');
    const notes = Number(run(sh, 'ls -l notes.txt.gz').out.split(/\s+/)[4]);
    assert.ok(notes < 1024 * 1024 * 0.5, `сжатый текст ${notes}`);
  });
});

describe('как в Ubuntu: ls в конвейере через sudo и скрипт, chown -R, groups, group', () => {
  const SITE = {
    cwd: '/srv/shop',
    files: {
      '/srv/shop/a/x': '1', '/srv/shop/a/y': '2', '/srv/shop/a/z/w': '3',
      '/srv/shop/list.sh': { content: '#!/bin/bash\nls a\n', mode: '755' },
    },
  };

  it('ls через sudo и в скрипте с выводом в конвейер — по имени в строке', () => {
    const sh = shell(SITE);
    assert.equal(run(sh, 'sudo ls a | head -n 2').out, 'x\ny\n');
    assert.equal(run(sh, './list.sh | cat').out, 'x\ny\nz\n');
    assert.equal(run(sh, 'bash list.sh > out.txt && cat out.txt').out, 'x\ny\nz\n');
    assert.equal(run(sh, './list.sh').out, 'x  y  z\n');      // в терминал — в строку
  });

  it('chgrp -R без прав — строка на каждый файл, папка после содержимого', () => {
    const sh = shell({ ...SITE, dirs: [{ '/srv/www': { owner: 'root' } }],
      files: { ...SITE.files, '/srv/www/s/i.html': { content: 'x', owner: 'root' } } });
    const result = run(sh, 'chgrp -R www-data /srv/www/s');
    assert.equal(result.err,
      "chgrp: changing group of '/srv/www/s/i.html': Operation not permitted\n"
      + "chgrp: changing group of '/srv/www/s': Operation not permitted\n");
    assert.equal(result.code, 1);
  });

  it('groups и правило group', async () => {
    const sh = shell(SITE);
    assert.equal(run(sh, 'groups').out, 'shop sudo\n');
    assert.equal(run(sh, 'groups www-data').out, 'www-data : www-data\n');
    const { firstFailedRule } = await import('../../src/static/js/engines/linux/checker.js');
    run(sh, 'sudo chgrp -R www-data a');
    const rule = (group) => [{ path: '/srv/shop/a/z/w', group, fail: 'группа' }];
    assert.equal(firstFailedRule(rule('www-data'), sh), null);
    assert.ok(firstFailedRule(rule('shop'), sh));
  });
});

describe('как в Ubuntu: apt в Linux-тренажёре, df, du, sort -h', () => {
  it('apt: install, remove оставляет /etc, purge удаляет; новые пакеты', () => {
    const sh = shell({});
    assert.match(run(sh, 'apt install nginx').err, /are you root\?/);
    run(sh, 'sudo apt install nginx postgresql-client build-essential');
    assert.equal(run(sh, 'which psql make').out, '/usr/bin/psql\n/usr/bin/make\n');
    run(sh, 'sudo apt remove nginx');
    assert.equal(run(sh, 'ls /usr/sbin/nginx').code, 2);
    assert.equal(run(sh, 'cat /etc/nginx/nginx.conf').code, 0);       // настройки остались
    assert.match(run(sh, 'sudo apt purge nginx').out, /Purging configuration files for nginx/);
    assert.match(run(sh, 'ls /etc/nginx').err, /No such file or directory/);
  });

  it('df -h — заголовок над колонками; du — вложенные папки первыми, пустой файл — 0', () => {
    const sh = shell({ cwd: '/srv/shop', files: {
      '/srv/shop/a/b/x': { size: '2M' }, '/srv/shop/a/c/y': { size: '95M' }, '/srv/shop/e': '',
      '/srv/shop/sizes.txt': '1.8G\n95M\n12K\n' } });
    assert.match(run(sh, 'df -h').out, /^Filesystem {6}Size {2}Used Avail Use% Mounted on\n\/dev\/sda1 {8}15G /);
    assert.deepEqual(run(sh, 'du -h a').out.split('\n').map((line) => line.split('\t')[1]),
      ['a/b', 'a/c', 'a', undefined]);
    assert.equal(run(sh, 'du -sh e').out, '0\te\n');
    assert.equal(run(sh, 'sort -h sizes.txt').out, '12K\n95M\n1.8G\n');
    assert.equal(run(sh, 'sort -hr sizes.txt').out, '1.8G\n95M\n12K\n');
  });
});

describe('как в Ubuntu: sed и tee', () => {
  const NUMS = { ...SHOP, files: { ...SHOP.files, '/srv/shop/n': '1\n2\n3\n', '/srv/shop/nn': 'a\nb' } };

  it('sed: замены, адреса, диапазоны, команды', () => {
    const sh = shell(NUMS);
    const out = (line) => run(sh, line).out;
    assert.equal(out("sed 's/DEBUG=False/DEBUG=True/' config/settings.ini"), 'DEBUG=True\nSECRET=abc\n');
    assert.equal(out("sed -n '2p;$=' n"), '2\n3\n');
    assert.equal(out("sed '2!d' n"), '2\n');
    assert.equal(out("sed '/2/,$d' n"), '1\n');
    assert.equal(out("sed '1i head' n"), 'head\n1\n2\n3\n');
    assert.equal(out("sed '$a tail' n"), '1\n2\n3\ntail\n');
    assert.equal(out("sed '1,2c X' n"), 'X\n3\n');
    assert.equal(out("sed 's/[[:digit:]]/<&>/g' n"), '<1>\n<2>\n<3>\n');
    assert.equal(out("echo a.b.c | sed 's/\\./-/2'"), 'a.b-c\n');
    assert.equal(out("echo aaa | sed 's/a/b/2g'"), 'abb\n');
    assert.equal(out("echo aaa | sed -E 's/(a+)/[\\1]/'"), '[aaa]\n');
    assert.equal(out("echo ab | sed 's/\\(a\\)\\(b\\)/\\2\\1/'"), 'ba\n');
    assert.equal(out("echo a+b | sed 's/a+/X/'"), 'Xb\n');            // в BRE + — обычный символ
    assert.equal(out("echo ab | sed 's/a\\|b/X/g'"), 'XX\n');
    assert.equal(out("echo hello | sed 's/L/X/Ig'"), 'heXXo\n');
    assert.equal(out("echo x | sed 's|x|/y|'"), '/y\n');
    assert.equal(out("echo x | sed 's/x/a&b\\&/'"), 'axb&\n');
    assert.equal(out("echo -e '1\\n2\\n3\\n4' | sed -n '2,1p;/3/,2p'"), '2\n3\n');
    assert.equal(out("sed -n '/1/,/2/p' n"), '1\n2\n');
    assert.equal(out("sed -n '$p' n n"), '3\n');
    assert.equal(out("sed -s -n '$p' n n"), '3\n3\n');
    assert.equal(out("sed 's/a/X/' nn"), 'X\nb');                        // без \n в конце — как было
    assert.equal(out("sed '$a end' nn"), 'a\nb\nend\n');
    assert.equal(out('sed 2q n'), '1\n2\n');
    assert.equal(run(sh, 'echo x | sed q5').code, 5);
  });

  it('sed: ошибки дословно', () => {
    const sh = shell(NUMS);
    const err = (line) => run(sh, line).err;
    assert.equal(err('echo x | sed k'), "sed: -e expression #1, char 1: unknown command: `k'\n");
    assert.equal(err("echo x | sed 's/a/b'"), "sed: -e expression #1, char 5: unterminated `s' command\n");
    assert.equal(err("echo x | sed 's/a/b/z'"), "sed: -e expression #1, char 7: unknown option to `s'\n");
    assert.equal(err("echo x | sed 's/x/\\1/'"), "sed: -e expression #1, char 7: invalid reference \\1 on `s' command's RHS\n");
    assert.equal(err("echo x | sed 's/\\(/x/'"), 'sed: -e expression #1, char 7: Unmatched ( or \\(\n');
    assert.equal(err('echo x | sed /x/'), 'sed: -e expression #1, char 3: missing command\n');
    assert.equal(err("echo x | sed 'p x'"), 'sed: -e expression #1, char 3: extra characters after command\n');
    assert.deepEqual([err('sed q nope'), sh.status], ["sed: can't read nope: No such file or directory\n", 2]);
    assert.deepEqual([err('sed -i s/a/b/'), sh.status], ['sed: no input files\n', 1]);
    assert.deepEqual([err('sed -n p config'), sh.status], ['sed: read error on config: Is a directory\n', 4]);
    assert.match(err("echo x | sed 'y/x/X/'"), /не поддерживается/);
  });

  it('sed -i: правка на месте, копия, права', () => {
    const sh = shell(NUMS);
    run(sh, "sed -i 's/False/True/;s/abc/xyz/' config/settings.ini");
    assert.equal(run(sh, 'cat config/settings.ini').out, 'DEBUG=True\nSECRET=xyz\n');
    run(sh, "sed -i.bak '1d' n");
    assert.equal(run(sh, 'cat n n.bak').out, '2\n3\n1\n2\n3\n');
    const denied = run(sh, "sed -i 's/server/x/' /etc/nginx/nginx.conf");
    assert.deepEqual([denied.err, denied.code], ["sed: couldn't open temporary file /etc/nginx/sedK3x9Qa: Permission denied\n", 4]);
    assert.equal(run(sh, "sudo sed -i 's/server {}/server { listen 80; }/' /etc/nginx/nginx.conf").code, 0);
    assert.equal(run(sh, 'cat /etc/nginx/nginx.conf').out, 'server { listen 80; }\n');
    assert.match(run(sh, 'ls -l /etc/nginx/nginx.conf').out, / root root /);
  });

  it('tee: экран и файлы, -a, права, sudo tee', () => {
    const sh = shell(NUMS);
    assert.equal(run(sh, 'echo hi | tee a.txt b.txt').out, 'hi\n');
    run(sh, 'echo more | tee -a a.txt > /dev/null');
    assert.equal(run(sh, 'cat a.txt b.txt').out, 'hi\nmore\nhi\n');
    const denied = run(sh, 'echo x | tee /etc/hosts');
    assert.deepEqual([denied.out, denied.err, denied.code], ['x\n', 'tee: /etc/hosts: Permission denied\n', 1]);
    run(sh, "echo '127.0.0.1 shop.local' | sudo tee -a /etc/hosts > /dev/null");
    assert.equal(run(sh, 'cat /etc/hosts').out, '127.0.0.1 shop.local\n');
    assert.equal(run(sh, 'which sed tee').out, '/usr/bin/sed\n/usr/bin/tee\n');
  });
});

describe('поиск и место', () => {
  it('find: -name, -type, -size, -mtime', () => {
    const sh = shell(SHOP);
    assert.equal(run(sh, "find /var/log -name '*.log' -size +5M").out, '/var/log/big.log\n');
    assert.equal(run(sh, 'find /var/log -type f -mtime +7').out, '/var/log/big.log\n');
    assert.equal(run(sh, 'find /var/log -type f -mtime -7').out, '/var/log/small.log\n');
    assert.equal(run(sh, 'find . -type d').out, '.\n./backup\n./config\n./logs\n');
    assert.match(run(sh, 'find /root').err, /find: ‘\/root’: Permission denied/);
  });

  it('du -sh и df -h', () => {
    const sh = shell(SHOP);
    assert.match(run(sh, 'du -sh /var/log').out, /^6\.1M\t\/var\/log\n$/);
    assert.match(run(sh, 'df -h').out, /^Filesystem\s+Size\s+Used\s+Avail\s+Use%\s+Mounted on\n\/dev\/sda1\s+15G/);
  });
});

describe('права и пользователи', () => {
  it('shop не пишет в /etc, sudo — может', () => {
    const sh = shell(SHOP);
    assert.equal(run(sh, 'touch /etc/nginx/new.conf').err, "touch: cannot touch '/etc/nginx/new.conf': Permission denied\n");
    run(sh, 'sudo touch /etc/nginx/new.conf');
    assert.match(run(sh, 'ls -l /etc/nginx/new.conf').out, / root root /);
    assert.equal(run(sh, 'whoami').out, 'shop\n');
    assert.equal(run(sh, 'sudo whoami').out, 'root\n');
    assert.equal(run(sh, 'id').out, 'uid=1000(shop) gid=1000(shop) groups=1000(shop),27(sudo)\n');
  });

  it('chmod числом и буквами, chown только через sudo, chgrp', () => {
    const sh = shell(SHOP);
    run(sh, 'chmod 600 .env');
    assert.match(run(sh, 'ls -la .env').out, /^-rw------- /m);
    run(sh, 'chmod u+x,g+r orders.csv');
    assert.match(run(sh, 'ls -l orders.csv').out, /^-rwxr--r-- /);
    assert.equal(run(sh, 'chmod 644 /etc/nginx/nginx.conf').err,
      "chmod: changing permissions of '/etc/nginx/nginx.conf': Operation not permitted\n");
    assert.equal(run(sh, 'chown www-data config').err,
      "chown: changing ownership of 'config': Operation not permitted\n");
    run(sh, 'sudo chown -R www-data:www-data config');
    assert.match(run(sh, 'ls -l config').out, / www-data www-data .*settings\.ini/);
    assert.equal(run(sh, 'chown bob x').err, 'chown: invalid user: ‘bob’\n');
    run(sh, 'chgrp sudo orders.csv');
    assert.match(run(sh, 'ls -l orders.csv').out, / shop sudo /);
  });

  it('файл без права r не читается', () => {
    const sh = shell({ files: { '/home/shop/secret.txt': { content: 'x', owner: 'root', mode: '600' } } });
    assert.equal(run(sh, 'cat secret.txt').err, 'cat: secret.txt: Permission denied\n');
    assert.equal(run(sh, 'sudo cat secret.txt').out, 'x');
  });
});

describe('скрипты', () => {
  const setup = {
    files: {
      '/home/shop/backup.sh': '#!/bin/bash\n# копия конфига\nNAME=backup\ncp -r conf "$NAME-$1"\necho "готово: $NAME-$1"\n',
      '/home/shop/conf/a.ini': 'a=1\n',
    },
  };

  it('./script.sh: без x — Permission denied, с chmod +x — работает, $1 и переменные', () => {
    const sh = shell(setup);
    assert.equal(run(sh, './backup.sh').err, 'bash: ./backup.sh: Permission denied\n');
    assert.equal(sh.status, 126);
    run(sh, 'chmod +x backup.sh');
    assert.equal(run(sh, './backup.sh mon').out, 'готово: backup-mon\n');
    assert.ok(sh.fs.exists('/home/shop/backup-mon/a.ini'));
    assert.equal(run(sh, 'echo "[$NAME]"').out, '[]\n');      // переменная скрипта не утекла
    assert.equal(run(sh, 'bash backup.sh tue').code, 0);
  });

  it('source оставляет переменные в текущей оболочке', () => {
    const sh = shell({ files: { '/home/shop/vars.sh': 'export MODE=prod\n' } });
    run(sh, 'source vars.sh');
    assert.equal(run(sh, 'echo $MODE').out, 'prod\n');
  });
});

describe('архивы', () => {
  it('tar -czf, tar -tzf, tar -xzf и gzip/gunzip', () => {
    const sh = shell(SHOP);
    run(sh, 'tar -czf backup/conf.tar.gz config');
    assert.equal(run(sh, 'tar -tzf backup/conf.tar.gz').out, 'config/\nconfig/settings.ini\n');
    run(sh, 'rm -r config && tar -xzf backup/conf.tar.gz');
    assert.equal(run(sh, 'cat config/settings.ini').out, 'DEBUG=False\nSECRET=abc\n');
    assert.match(run(sh, 'tar -xf backup/conf.tar.gz').err, /does not look like a tar archive/);
    run(sh, 'gzip orders.csv');
    assert.deepEqual([sh.fs.exists('/srv/shop/orders.csv'), sh.fs.exists('/srv/shop/orders.csv.gz')], [false, true]);
    run(sh, 'gunzip orders.csv.gz');
    assert.match(run(sh, 'cat orders.csv').out, /^id,city,total/);
  });
});

describe('интерфейс', () => {
  it('nano и clear — просьбы к терминалу', () => {
    const sh = shell(SHOP);
    assert.deepEqual(run(sh, 'nano .env').action, { type: 'edit', path: '/srv/shop/.env', name: '.env' });
    assert.deepEqual(run(sh, 'clear').action, { type: 'clear' });
  });

  it('снимок и разница: что изменила команда', () => {
    const sh = shell(SHOP);
    const before = sh.fs.snapshot('/srv/shop');
    run(sh, 'touch new.txt && echo x >> orders.csv && rm .env');
    const diff = VirtualFS.diff(before, sh.fs.snapshot('/srv/shop'));
    assert.deepEqual(diff, {
      added: ['/srv/shop/new.txt'], changed: ['/srv/shop/orders.csv'], removed: ['/srv/shop/.env'],
    });
  });

  it('неизвестная команда и Python', () => {
    const sh = shell();
    assert.equal(run(sh, 'foo').err, 'foo: command not found\n');
    assert.match(run(sh, 'python3 app.py').err, /тренажёр Python/);
    assert.equal(run(sh, 'which ls python3 cd').out, '/usr/bin/ls\n/usr/bin/python3\n');
  });
});

describe('разбор строки', () => {
  it('кавычки, экранирование, переменные, комментарии', () => {
    const sh = shell();
    assert.equal(run(sh, 'echo "a  b" \'$HOME\' c\\ d # комментарий').out, 'a  b $HOME c d\n');
    assert.equal(run(sh, 'echo "$HOME/x" ${USER}').out, '/home/shop/x shop\n');
    assert.equal(run(sh, 'GREETING=привет && echo $GREETING').out, 'привет\n');
    assert.equal(run(sh, 'echo -e "a\\nb"').out, 'a\nb\n');
    assert.match(run(sh, 'echo "abc').err, /unexpected EOF/);
    assert.match(run(sh, 'ls |').err, /syntax error/);
    assert.equal(run(sh, 'cd a b').err, 'bash: cd: too many arguments\n');
  });

  it('wc, cat -n, ls -R, history', () => {
    const sh = shell(SHOP);
    assert.equal(run(sh, 'wc -l orders.csv').out, '4 orders.csv\n');
    assert.equal(run(sh, 'wc orders.csv').out, ' 4  4 52 orders.csv\n');
    assert.equal(run(sh, 'cat -n config/settings.ini').out, '     1\tDEBUG=False\n     2\tSECRET=abc\n');
    assert.equal(run(sh, 'ls -R config').out, 'config:\nsettings.ini\n');
    assert.match(run(sh, 'history').out, /^\s+1  wc -l orders\.csv\n/);
  });
});

describe('терминал: Tab и сохранение', () => {
  it('дополнение команд и путей', () => {
    const sh = shell(SHOP);
    assert.deepEqual(sh.complete('mkd'), { line: 'mkdir ', options: [] });
    assert.deepEqual(sh.complete('cat con'), { line: 'cat config/', options: [] });
    assert.deepEqual(sh.complete('cat config/se'), { line: 'cat config/settings.ini ', options: [] });
    assert.deepEqual(sh.complete('ls '), { line: 'ls ', options: ['backup/', 'config/', 'logs/', 'orders.csv'] });
    assert.deepEqual(sh.complete('ls .e'), { line: 'ls .env ', options: [] });
    assert.deepEqual(sh.complete('c'), { line: 'c', options: ['cat', 'cd', 'chgrp', 'chmod', 'chown', 'clear', 'cp', 'crontab', 'curl', 'cut'] });
  });

  it('ФС → JSON → ФС без потерь', () => {
    const sh = shell(SHOP);
    run(sh, 'chmod 600 .env && mkdir x && ln -s orders.csv o');
    const copy = new Shell(VirtualFS.fromJSON(JSON.parse(JSON.stringify(sh.fs))), { cwd: '/srv/shop' });
    assert.equal(run(copy, 'ls -la').out.replace(/\d\d:\d\d/g, ''), run(sh, 'ls -la').out.replace(/\d\d:\d\d/g, ''));
    assert.equal(run(copy, 'cat o').out, run(sh, 'cat orders.csv').out);
  });
});

describe('задачи: правила состояния', async () => {
  const { firstFailedRule, verifyTask } = await import('../../src/static/js/engines/linux/checker.js');
  const task = {
    setup: {
      cwd: '/srv/shop',
      files: { '/srv/shop/config/settings.ini': 'DEBUG=False\n' },
      dirs: { '/srv/shop/backup': {} },
    },
    rules: [
      { path: '/srv/shop/backup/config/settings.ini', exists: true, fail: 'Нужен cp -r.' },
      { path: '/srv/shop/config/settings.ini', exists: true, fail: 'Нужен cp, а не mv.' },
    ],
    solution: 'cp -r config backup/\n',
  };

  it('эталон проходит, setup — нет', () => {
    assert.deepEqual(verifyTask(task), []);
  });

  it('ошибки эталона видны', () => {
    assert.match(verifyTask({ ...task, solution: 'mv config backup/' }).join('\n'), /Нужен cp, а не mv/);
    assert.match(verifyTask({ ...task, solution: 'cp config backup/' }).join('\n'), /кодом 1/);
    assert.match(verifyTask({ ...task, rules: [task.rules[1]] }).join('\n'), /нечего решать/);
  });

  it('contains, mode, owner, link_to, output_matches', () => {
    const sh = shell(SHOP);
    run(sh, 'chmod 600 .env && echo "PORT=8000" >> .env && sudo chown www-data orders.csv');
    run(sh, 'ln -s config/settings.ini current.ini && grep -c ERROR logs/app.log');
    const ok = (rule) => firstFailedRule([{ fail: 'x', ...rule }], sh) === null;
    assert.ok(ok({ path: '/srv/shop/.env', contains: '^PORT=8000$' }));
    assert.ok(ok({ path: '/srv/shop/.env', mode: '600' }));
    assert.ok(!ok({ path: '/srv/shop/.env', mode: '644' }));
    assert.ok(ok({ path: '/srv/shop/orders.csv', owner: 'www-data' }));
    assert.ok(ok({ path: '/srv/shop/current.ini', link_to: '/srv/shop/config/settings.ini' }));
    assert.ok(!ok({ path: '/srv/shop/orders.csv', link_to: '/srv/shop/config/settings.ini' }));
    assert.ok(ok({ output_matches: '^2$' }));
    assert.ok(ok({ path: '/srv/shop/nope', exists: false }));
    assert.ok(!ok({ path: '/srv/shop/nope', contains: 'x' }));
    assert.ok(ok({ path: '/srv/shop/.env', not_contains: '^PORT=9000$' }));
    assert.ok(!ok({ path: '/srv/shop/.env', not_contains: '^PORT=8000$' }));
    assert.ok(!ok({ path: '/srv/shop/nope', not_contains: 'x' }));   // файла нет — не пройдено
  });
});

describe('sed: $ и ^ в середине BRE — обычные символы', () => {
  it('как GNU sed', async () => {
    const { VirtualFS: FS } = await import('../../src/static/js/engines/linux/fs.js');
    const { Shell: Sh } = await import('../../src/static/js/engines/linux/shell.js');
    const sh = new Sh(FS.fromSetup({}));
    const out = (line) => sh.run(line).chunks.map((c) => c.text).join('');
    assert.equal(out("echo 'a ${X} b' | sed 's/${X}/Y/'"), 'a Y b\n');
    assert.equal(out("echo 'a$b' | sed 's/a$b/Z/'"), 'Z\n');
    assert.equal(out("echo 'b^a' | sed 's/b^a/W/'"), 'W\n');
    assert.equal(out("echo 'ab' | sed 's/b$/Z/'"), 'aZ\n');
    assert.equal(out("echo 'ab' | sed 's/^a/W/'"), 'Wb\n');
  });
});

describe('ufw, grep -o, seq, учебный Django (шаг 3 учебного Nginx)', () => {
  it('ufw: правила неактивным, вопрос при enable, status/verbose/numbered, delete, ошибки', () => {
    const sh = shell({ services: { nginx: { active: true } } });
    assert.equal(run(sh, 'ufw status').err, 'ERROR: You need to be root to run this script\n');
    assert.equal(run(sh, 'sudo ufw status').out, 'Status: inactive\n');
    assert.equal(run(sh, 'sudo ufw allow OpenSSH').out, 'Rules updated\nRules updated (v6)\n');
    run(sh, 'sudo ufw allow "Nginx Full"; sudo ufw deny 5432; sudo ufw allow from 203.0.113.7 to any port 22');
    assert.match(run(sh, 'sudo ufw enable').out, /^Command may disrupt existing ssh connections\. Proceed with operation \(y\|n\)\? \n$/);
    assert.equal(run(sh, 'sudo ufw status').out, 'Status: inactive\n');
    assert.equal(run(sh, 'echo y | sudo ufw enable').out, 'Command may disrupt existing ssh connections. Proceed with operation (y|n)? Firewall is active and enabled on system startup\n');
    assert.equal(run(sh, 'sudo ufw status').out, [
      'Status: active', '', 'To                         Action      From', '--                         ------      ----',
      'OpenSSH                    ALLOW       Anywhere                  ', 'Nginx Full                 ALLOW       Anywhere                  ',
      '5432                       DENY        Anywhere                  ', '22                         ALLOW       203.0.113.7               ',
      'OpenSSH (v6)               ALLOW       Anywhere (v6)             ', 'Nginx Full (v6)            ALLOW       Anywhere (v6)             ',
      '5432 (v6)                  DENY        Anywhere (v6)             ', '', '',
    ].join('\n'));
    assert.match(run(sh, 'sudo ufw status verbose').out, /^Status: active\nLogging: on \(low\)\nDefault: deny \(incoming\), allow \(outgoing\), deny \(routed\)\nNew profiles: skip\n\n[\s\S]*80,443\/tcp \(Nginx Full\) {4}ALLOW IN {4}Anywhere/);
    assert.match(run(sh, 'sudo ufw status numbered').out, /\n\[ 3\] 5432 {23}DENY IN {5}Anywhere/);
    assert.equal(run(sh, 'echo y | sudo ufw delete 3').out, 'Deleting:\n deny 5432\nProceed with operation (y|n)? Rule deleted\n');
    assert.equal(run(sh, 'sudo ufw delete allow 9999').out, 'Could not delete non-existent rule\nCould not delete non-existent rule (v6)\n');
    assert.equal(run(sh, 'sudo ufw allow 99999').err, 'ERROR: Bad port\n');
    assert.equal(run(sh, 'sudo ufw allow foo').err, "ERROR: Could not find a profile matching 'foo'\n");
    assert.equal(run(sh, 'sudo ufw allow 80,443').err, "ERROR: Must specify 'tcp' or 'udp' with multiple ports\n");
    assert.equal(run(sh, 'sudo ufw default deny incoming').out, "Default incoming policy changed to 'deny'\n(be sure to update your rules accordingly)\n");
    assert.equal(run(sh, 'sudo ufw disable').out, 'Firewall stopped and disabled on system startup\n');
  });

  it('grep -o и seq', () => {
    const sh = shell({ files: { '/home/shop/a.log': '1.2.3.4 "GET / HTTP/1.1" 200 5\n5.6.7.8 "GET /x HTTP/1.1" 404 9\n' } });
    assert.equal(run(sh, 'grep -o "[0-9]\\{3\\} " a.log').out, '200 \n404 \n');
    assert.equal(run(sh, 'grep -on "GET [^ ]*" a.log').out, '1:GET /\n2:GET /x\n');
    assert.equal(run(sh, 'grep -c -e GET -e 404 a.log').out, '2\n');
    assert.equal(run(sh, 'grep -ie "get /x" a.log').out, '5.6.7.8 "GET /x HTTP/1.1" 404 9\n');
    assert.equal(run(sh, 'seq 3').out, '1\n2\n3\n');
    assert.equal(run(sh, 'seq -s, 2 2 8').out, '2,4,6,8\n');
    assert.equal(run(sh, 'seq -w 8 10').out, '08\n09\n10\n');
    assert.equal(run(sh, 'echo $(seq 3)').out, '1 2 3\n');
  });

  it('учебный Django: админка без входа — 302 на вход, POST без CSRF — 403, неизвестный адрес — 404', () => {
    const sh = shell({ processes: [{ command: 'python3 manage.py runserver', user: 'shop' }], files: { '/home/shop/photo.jpg': 'x' } });
    assert.equal(run(sh, 'curl -s -o /dev/null -w "%{http_code} %{redirect_url}" http://127.0.0.1:8000/admin/products/').out, '302 http://127.0.0.1:8000/admin/login/?next=/admin/products/');
    assert.equal(run(sh, 'curl -s -X POST -o /dev/null -w %{http_code} http://127.0.0.1:8000/').out, '403');
    assert.match(run(sh, 'curl -s -X POST http://127.0.0.1:8000/admin/login/').out, /CSRF verification failed\. Request aborted\./);
    assert.equal(run(sh, 'curl -s -d a=1 -o /dev/null -w %{http_code} http://127.0.0.1:8000/nope/').out, '404');
    assert.equal(run(sh, 'curl -s -F image=@photo.jpg http://127.0.0.1:8000/upload/').out, '{"status": "uploaded"}');
    assert.equal(run(sh, 'curl -s -o /dev/null -w %{http_code} http://127.0.0.1:8000/upload/').out, '405');
  });
});

describe('кавычки: \\$ и \\` в двойных — сами символы (как в bash)', () => {
  it('без подстановки', () => {
    const sh = shell();
    assert.equal(run(sh, 'x=5; echo "a\\$x b$x"').out, 'a$x b5\n');
    assert.equal(run(sh, 'echo "cost: \\$10, \\$(date), \\`ls\\`"').out, 'cost: $10, $(date), `ls`\n');
    assert.equal(run(sh, 'x=1; echo "${x}y \\${x}"').out, '1y ${x}\n');
  });
});
