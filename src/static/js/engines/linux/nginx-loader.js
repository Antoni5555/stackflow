// Учебный nginx (engines/nginx): разбор конфигов, ответы на запросы, команда nginx. Грузится
// по требованию — на страницах, где nginx не нужен, его не скачивают:
// - задача с nginx в setup или сохранённый тренажёр с nginx — до создания оболочки;
// - строка терминала со словом nginx, запуск скрипта или nginx уже установлен — перед строкой.
// Загруженный модуль регистрируется в nginx-engine.js.

import { nginxLoaded } from './nginx-engine.js';

let loading = null;

/** Нужен ли nginx, чтобы выполнить строку: слово nginx, скрипт (в нём может быть apt install nginx) или nginx установлен. */
export function lineNeedsNginx(line, fs) {
  if (nginxLoaded()) return false;
  if (/nginx|(^|[\s;&|(])(bash|sh|source|\.)\s|\.\/|\.sh\b/.test(line)) return true;
  return Boolean(fs?.as('root', () => fs.exists('/etc/nginx')));
}

/** Нужен ли nginx задаче или сохранённому состоянию (текст setup, правил, JSON ФС). */
export const taskNeedsNginx = (...parts) => parts.some((part) => JSON.stringify(part ?? '').includes('nginx'));

/** Загрузить модуль nginx (один раз). */
export function loadNginx() {
  loading ??= import('../nginx/index.js');
  return loading;
}
