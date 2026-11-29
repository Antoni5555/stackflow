// ufw — файрвол Ubuntu (учебный): только состояние и вывод, на учебную сеть не влияет
// (снаружи к серверу никто не подключается). Вывод — как у ufw 0.36.2 (Ubuntu 24.04).
// Состояние — fs.root.ufw (сохраняется вместе с ФС).

const ok = (out = '') => ({ out, err: '', code: 0 });
const fail = (err, code = 1) => ({ out: '', err, code });

const USAGE = `
Usage: ufw COMMAND

Commands:
 enable                          enables the firewall
 disable                         disables the firewall
 default ARG                     set default policy
 logging LEVEL                   set logging to LEVEL
 allow ARGS                      add allow rule
 deny ARGS                       add deny rule
 reject ARGS                     add reject rule
 limit ARGS                      add limit rule
 delete RULE|NUM                 delete RULE
 insert NUM RULE                 insert RULE at NUM
 prepend RULE                    prepend RULE
 route RULE                      add route RULE
 route delete RULE|NUM           delete route RULE
 route insert NUM RULE           insert route RULE at NUM
 reload                          reload firewall
 reset                           reset firewall
 status                          show firewall status
 status numbered                 show firewall status as numbered list of RULES
 status verbose                  show verbose firewall status
 show ARG                        show firewall report
 version                         display version information

Application profile commands:
 app list                        list application profiles
 app info PROFILE                show information on PROFILE
 app update PROFILE              update PROFILE
 app default ARG                 set default application policy

`;

// профили приложений: OpenSSH — всегда (sshd стоит), Nginx — когда установлен пакет nginx
const PROFILES = {
  'Nginx Full': { ports: '80,443/tcp', title: 'Web Server (Nginx, HTTP + HTTPS)', description: 'Small, but very powerful and efficient web server', nginx: true },
  'Nginx HTTP': { ports: '80/tcp', title: 'Web Server (Nginx, HTTP)', description: 'Small, but very powerful and efficient web server', nginx: true },
  'Nginx HTTPS': { ports: '443/tcp', title: 'Web Server (Nginx, HTTPS)', description: 'Small, but very powerful and efficient web server', nginx: true },
  OpenSSH: { ports: '22/tcp', title: 'Secure shell server, an rshd replacement', description: 'OpenSSH is a free implementation of the Secure Shell protocol.' },
};
const SERVICES = { ssh: '22/tcp', http: '80/tcp', https: '443/tcp', postgresql: '5432/tcp', smtp: '25/tcp', domain: '53', mysql: '3306/tcp' };

function ufwState(fs) {
  fs.root.ufw ??= { active: false, rules: [], defaults: { incoming: 'deny', outgoing: 'allow', routed: 'deny' }, logging: 'low' };
  return fs.root.ufw;
}

const profiles = (fs) => Object.keys(PROFILES).filter((name) => !PROFILES[name].nginx || fs.as('root', () => fs.exists('/usr/sbin/nginx'))).sort();

/** Порт ufw: 22, 22/tcp, 80,443/tcp, 8000:8010/tcp → текст или ошибка. */
function parsePort(text) {
  const [ports, proto] = text.split('/');
  if (proto !== undefined && !['tcp', 'udp'].includes(proto)) return { error: 'ERROR: Bad port' };
  const items = ports.split(',');
  if ((items.length > 1 || ports.includes(':')) && !proto) return { error: "ERROR: Must specify 'tcp' or 'udp' with multiple ports" };
  for (const item of items) {
    for (const port of item.split(':')) {
      if (!/^\d+$/.test(port) || Number(port) < 1 || Number(port) > 65535) return { error: 'ERROR: Bad port' };
    }
  }
  return { to: text };
}

const validAddress = (text) => text === 'any' || /^\d{1,3}(\.\d{1,3}){3}(\/\d{1,2})?$/.test(text) || /^[0-9a-f:]+(\/\d{1,3})?$/i.test(text);

/** Аргументы правила → {to, from, app, v6} или {error}. */
function parseRule(fs, args) {
  if (!args.length) return { error: 'ERROR: Invalid syntax' };
  if (args[0] !== 'from' && args[0] !== 'to' && args[0] !== 'proto') {
    if (args.length > 1) return { error: 'ERROR: Invalid syntax' };
    const [spec] = args;
    if (PROFILES[spec] && profiles(fs).includes(spec)) return { to: spec, app: spec, from: 'Anywhere', v6: true };
    if (SERVICES[spec]) return { to: SERVICES[spec], from: 'Anywhere', v6: true, command: spec };
    if (/^[\d,:/a-z]+$/.test(spec) && /^\d/.test(spec)) {
      const port = parsePort(spec);
      return port.error ? port : { to: port.to, from: 'Anywhere', v6: true };
    }
    return { error: `ERROR: Could not find a profile matching '${spec}'` };
  }
  // from IP [to any] [port N] [proto tcp]
  let from = 'Anywhere';
  let to = 'Anywhere';
  let port = null;
  let proto = null;
  for (let i = 0; i < args.length; i += 2) {
    const [key, value] = [args[i], args[i + 1]];
    if (value === undefined) return { error: 'ERROR: Invalid syntax' };
    if (key === 'from') {
      if (!validAddress(value)) return { error: `ERROR: Bad source address` };
      from = value === 'any' ? 'Anywhere' : value;
    } else if (key === 'to') {
      if (!validAddress(value)) return { error: 'ERROR: Bad destination address' };
      to = value === 'any' ? 'Anywhere' : value;
    } else if (key === 'port') {
      const parsed = parsePort(value);
      if (parsed.error) return parsed;
      port = value;
    } else if (key === 'proto') {
      if (!['tcp', 'udp'].includes(value)) return { error: 'ERROR: Unsupported protocol' };
      proto = value;
    } else return { error: 'ERROR: Invalid syntax' };
  }
  const target = port ? `${port}${proto ? `/${proto}` : ''}` : proto ? `Anywhere/${proto}` : to;
  return { to: target, from, v6: from === 'Anywhere' };
}

const sameRule = (a, b) => a.action === b.action && a.to === b.to && a.from === b.from && a.v6 === b.v6;

/** Строки таблицы: сначала все IPv4, потом IPv6, как у ufw. */
function rows(state, { verbose = false, numbered = false } = {}) {
  const ordered = [...state.rules.filter((rule) => !rule.v6), ...state.rules.filter((rule) => rule.v6)];
  return ordered.map((rule) => {
    const app = rule.app ? PROFILES[rule.app] : null;
    const suffix = rule.v6 ? ' (v6)' : '';
    const to = app && verbose ? `${app.ports} (${rule.app}${suffix})` : `${rule.to}${suffix}`;
    const from = rule.from === 'Anywhere' ? `Anywhere${suffix}` : rule.from;
    const action = `${rule.action.toUpperCase()}${verbose || numbered ? ' IN' : ''}`;
    return { rule, text: `${to.length >= 27 ? `${to} ` : to.padEnd(27)}${action.padEnd(12)}${from.padEnd(26)}` };
  });
}

/** Вопрос (y|n): ответ — из stdin (echo y | sudo ufw …); без него — пометка тренажёра. */
function ask(ctx, question, command, proceed) {
  const answer = ctx.stdin.trim().toLowerCase();
  if (!ctx.stdin) {
    const hint = `(в тренажёре на вопрос не ответить: echo y | sudo ufw ${command}${command === 'enable' ? ' или sudo ufw --force enable' : ''})\n`;
    return { chunks: [{ text: `${question}\n`, err: false }, { text: hint, err: true }], code: 0 };
  }
  if (answer !== 'y' && answer !== 'yes') return { out: `${question}Aborted\n`, err: '', code: 0 };
  const result = proceed();
  return { ...result, out: `${question}${result.out}` };
}

export const ufw = {
  help: `ufw — файрвол Ubuntu (только через sudo; в тренажёре — правила и статус, сеть не меняется).
  sudo ufw status [verbose|numbered]    состояние и правила
  sudo ufw allow OpenSSH | 'Nginx Full' | 22/tcp | from 203.0.113.7 to any port 22
  sudo ufw deny 5432          запретить;  sudo ufw delete allow 8000/tcp | sudo ufw delete 2
  sudo ufw default deny incoming        политика по умолчанию
  sudo ufw enable             включить (сначала разрешите OpenSSH!);  sudo ufw disable
  sudo ufw app list | app info 'Nginx Full'`,
  run(ctx) {
    const { fs } = ctx;
    let args = [...ctx.args];
    const force = args.includes('--force');
    args = args.filter((arg) => arg !== '--force');
    if (args[0] === 'version' || args[0] === '--version') return ok('ufw 0.36.2\nCopyright 2008-2023 Canonical Ltd.\n');
    if (fs.user !== 'root') return fail('ERROR: You need to be root to run this script\n');
    const state = ufwState(fs);
    const [command, ...rest] = args;
    if (!command) return fail(`ERROR: not enough args\n${USAGE}`);

    if (command === 'status') {
      if (!state.active) return ok('Status: inactive\n');
      const verbose = rest[0] === 'verbose';
      const numbered = rest[0] === 'numbered';
      if (rest.length > 1 || (rest[0] && !verbose && !numbered)) return fail(`ERROR: Invalid syntax\n${USAGE}`);
      const head = verbose
        ? `Status: active\nLogging: ${state.logging === 'off' ? 'off' : `on (${state.logging})`}\nDefault: ${state.defaults.incoming} (incoming), ${state.defaults.outgoing} (outgoing), ${state.defaults.routed} (routed)\nNew profiles: skip\n`
        : 'Status: active\n';
      const list = rows(state, { verbose, numbered });
      if (!list.length) return ok(head);
      const pad = numbered ? '     ' : '';
      const table = [`${pad}To                         Action      From`, `${pad}--                         ------      ----`,
        ...list.map((row, k) => (numbered ? `[${String(k + 1).padStart(2)}] ${row.text}` : row.text))];
      return ok(`${head}\n${table.join('\n')}\n\n`);
    }
    if (command === 'enable') {
      const enable = () => {
        state.active = true;
        return ok('Firewall is active and enabled on system startup\n');
      };
      // по SSH ufw спрашивает: включение без правила для ssh отрежет текущее подключение
      return force ? enable() : ask(ctx, 'Command may disrupt existing ssh connections. Proceed with operation (y|n)? ', 'enable', enable);
    }
    if (command === 'disable') {
      state.active = false;
      return ok('Firewall stopped and disabled on system startup\n');
    }
    if (command === 'reload') return ok(state.active ? 'Firewall reloaded\n' : 'Firewall not enabled (skipping reload)\n');
    if (command === 'logging') {
      const level = rest[0];
      if (!['on', 'off', 'low', 'medium', 'high', 'full'].includes(level)) return fail(`ERROR: Invalid syntax\n${USAGE}`);
      state.logging = level === 'on' ? 'low' : level;
      return ok(level === 'off' ? 'Logging disabled\n' : 'Logging enabled\n');
    }
    if (command === 'default') {
      const [policy, direction = 'incoming'] = rest;
      if (!['allow', 'deny', 'reject'].includes(policy) || !['incoming', 'outgoing', 'routed'].includes(direction)) return fail(`ERROR: Invalid syntax\n${USAGE}`);
      state.defaults[direction] = policy;
      return ok(`Default ${direction} policy changed to '${policy}'\n(be sure to update your rules accordingly)\n`);
    }
    if (command === 'app') {
      if (rest[0] === 'list') return ok(`Available applications:\n${profiles(fs).map((name) => `  ${name}\n`).join('')}`);
      if (rest[0] === 'info' && rest[1]) {
        const profile = profiles(fs).includes(rest[1]) ? PROFILES[rest[1]] : null;
        if (!profile) return fail(`ERROR: Could not find profile '${rest[1]}'\n`);
        const ports = profile.ports.includes(',') ? 'Ports' : 'Port';
        return ok(`Profile: ${rest[1]}\nTitle: ${profile.title}\nDescription: ${profile.description}\n\n${ports}:\n  ${profile.ports}\n`);
      }
      return fail(`ERROR: Invalid syntax\n${USAGE}`);
    }
    if (['allow', 'deny', 'reject', 'limit'].includes(command)) {
      const parsed = parseRule(fs, rest);
      if (parsed.error) return fail(`${parsed.error}\n${parsed.error === 'ERROR: Invalid syntax' ? USAGE : ''}`);
      let out = '';
      for (const v6 of parsed.v6 ? [false, true] : [false]) {
        const rule = { action: command, to: parsed.to, from: parsed.from, app: parsed.app, v6 };
        if (state.rules.some((item) => sameRule(item, rule))) out += `Skipping adding existing rule${v6 ? ' (v6)' : ''}\n`;
        else {
          state.rules.push(rule);
          out += `Rules updated${v6 ? ' (v6)' : ''}\n`;
        }
      }
      return ok(out);
    }
    if (command === 'delete') {
      if (/^\d+$/.test(rest[0] ?? '') && rest.length === 1) {
        const list = rows(state, { numbered: true });
        const row = list[Number(rest[0]) - 1];
        if (!row) return fail('ERROR: Could not find rule\n');
        const { rule } = row;
        const shown = rule.app ? `'${rule.app}'` : rule.from !== 'Anywhere' ? `from ${rule.from}${rule.to !== 'Anywhere' ? ` to any port ${rule.to}` : ''}` : rule.to;
        return ask(ctx, `Deleting:\n ${rule.action} ${shown}${rule.v6 ? ' (v6)' : ''}\nProceed with operation (y|n)? `, `delete ${rest[0]}`, () => {
          state.rules = state.rules.filter((item) => item !== rule);
          return ok(`Rule deleted${rule.v6 ? ' (v6)' : ''}\n`);
        });
      }
      const [action, ...spec] = rest;
      if (!['allow', 'deny', 'reject', 'limit'].includes(action)) return fail(`ERROR: Invalid syntax\n${USAGE}`);
      const parsed = parseRule(fs, spec);
      if (parsed.error) return fail(`${parsed.error}\n`);
      let out = '';
      for (const v6 of parsed.v6 ? [false, true] : [false]) {
        const rule = { action, to: parsed.to, from: parsed.from, v6 };
        const found = state.rules.find((item) => sameRule(item, rule));
        if (found) {
          state.rules = state.rules.filter((item) => item !== found);
          out += `Rule deleted${v6 ? ' (v6)' : ''}\n`;
        } else out += `Could not delete non-existent rule${v6 ? ' (v6)' : ''}\n`;
      }
      return ok(out);
    }
    return fail(`ERROR: Invalid syntax\n${USAGE}`);
  },
};
