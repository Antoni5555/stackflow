---
title: "Частые аварии"
type: lesson
level: 3
reading_time: 12
---

## Теория
Почти все аварии сайта за Nginx укладываются в десяток сценариев, и разбирать их стоит всегда в одном порядке:
1. **Что видит клиент.** `curl -I` на проблемный адрес: код ответа и заголовок `Server`. Ответил Nginx, Gunicorn или никто.
2. **Журнал того, кто ответил.** Ошибки 502, 504, 403, 404 и 413 Nginx объясняет в `/var/log/nginx/error.log`. 500 от Django — в `journalctl -u gunicorn`. Нет ответа вовсе — `systemctl status nginx` и `sudo nginx -t`.
3. **Проверка гипотезы** отдельной командой: `ss -tlnp` — кто слушает порт, `ls -l` — права, `curl` мимо Nginx в `127.0.0.1:8000`.
4. **Правка** → `nginx -t` → `reload` → снова `curl`.

Главное правило — не чинить вслепую. «Перезапущу всё» прячет причину: авария повторится, а в журнале останется только ваш перезапуск.

Самые частые сценарии:
- **502 Bad Gateway** — Nginx не смог соединиться с Gunicorn. В `error.log` `connect() failed (111: Connection refused)`: Gunicorn не запущен или слушает **другой адрес** — порт или сокет в `ExecStart` не совпадает с `proxy_pass`.
- **504 Gateway Time-out** — Gunicorn не ответил за `proxy_read_timeout`: `upstream timed out`.
- **403 Forbidden** на статику — у `www-data` нет прав: `open() "…" failed (13: Permission denied)`. Нужны `x` на всех папках пути и `r` на файле.
- **404** на статику — путь в `alias`/`root` не совпадает с `STATIC_ROOT`, или не выполнен `collectstatic`: `open() "…" failed (2: No such file or directory)` с путём, где Nginx искал.
- **413** — тело больше `client_max_body_size`.
- **500** — ошибка в коде Django или `WORKER TIMEOUT` у Gunicorn: смотрим `journalctl -u gunicorn`.
- **Бесконечный редирект** — браузер пишет «Слишком много переадресаций», `curl -L` — `curl: (47) Maximum (50) redirects followed`. Два правила отправляют запрос друг к другу: `www` ↔ без `www` или `http` ↔ `https`.
- **Nginx не запускается** — после правки сделали `restart` с ошибкой в конфиге. `curl: (7) Failed to connect`, в `systemctl status nginx` — `[emerg]` с файлом и строкой.

## Наглядно
**Рисунок 1.** От симптома к журналу и причине.

![Рисунок 1. Первый шаг — curl -I: код ответа и заголовок Server. Нет ответа, curl: (7) Failed to connect — смотрим systemctl status nginx и sudo nginx -t: Nginx не запущен. 502 или 504 — в error.log connect() failed (111) или upstream timed out, дальше ss -tlnp и journalctl -u gunicorn: Gunicorn слушает не тот адрес, упал или отвечает слишком долго. 403, 404, 413 — в error.log open() failed (13) или (2), too large body: права, путь в alias или root, лимит размера. 500 — error.log пуст, в journalctl -u gunicorn трейсбек Django или WORKER TIMEOUT. curl: (47) — curl -IL --max-redirs 5 показывает цепочку Location по кругу: редиректы друг на друга](img/incidents.svg)

**Таблица 1.** Симптом, запись в журнале, исправление.

| Симптом | Запись | Исправление |
|---|---|---|
| 502 | `connect() failed (111: Connection refused)` | запустить Gunicorn; сверить `--bind` и `proxy_pass` |
| 504 | `upstream timed out (110: Connection timed out)` | `proxy_read_timeout` и `--timeout`, фоновая задача |
| 403 на статику | `open() "…" failed (13: Permission denied)` | `chmod` для `www-data`: `x` на папках, `r` на файлах |
| 404 на статику | `open() "…" failed (2: No such file or directory)` | `alias` = `STATIC_ROOT`, слеш в конце, `collectstatic` |
| 413 | `client intended to send too large body` | `client_max_body_size` |
| 500 | в `error.log` пусто | `journalctl -u gunicorn`: трейсбек, `WORKER TIMEOUT` |
| `curl: (47)` | в `access.log` подряд 301 | убрать встречный редирект |
| `curl: (7)` на 80-й порт | `[emerg]` в `systemctl status nginx` | исправить конфиг, `nginx -t`, `start` |

## На практике
Задача: после работы коллеги на сервере магазина две аварии. Разобрать их по порядку: код, журнал, проверка, правка. Вывод — из тренажёра курса.

### Шаг 1. Что видит клиент
Запрашиваем главную:
```bash
curl -I http://localhost/
```
Результат:
```
HTTP/1.1 502 Bad Gateway
Server: nginx/1.24.0 (Ubuntu)
Date: Sun, 29 Nov 2026 16:55:20 GMT
Content-Type: text/html
Content-Length: 166
Connection: keep-alive
```
Ответил Nginx, значит, он жив. Причину 502 он пишет в журнал ошибок.

### Шаг 2. Журнал и проверка
Последняя запись `error.log` и кто на самом деле слушает:
```bash
sudo tail -n 1 /var/log/nginx/error.log
sudo ss -tlnp | grep gunicorn
```
Результат:
```
2026/11/29 19:55:20 [error] 1207#1207: *1 connect() failed (111: Connection refused) while connecting to upstream, client: 127.0.0.1, server: shop.example, request: "HEAD / HTTP/1.1", upstream: "http://127.0.0.1:8000/", host: "localhost"
LISTEN 0      2048       127.0.0.1:8001 0.0.0.0:*         users:(("gunicorn",pid=1203,fd=5),("gunicorn",pid=1201,fd=5),("gunicorn",pid=1200,fd=5))
```
Nginx стучится в 8000, а Gunicorn работает на 8001 — коллега поменял `--bind` в unit-файле. Gunicorn жив, перезапуск ничего бы не дал.

### Шаг 3. Правка
Возвращаем адрес в `ExecStart` и перезапускаем Gunicorn:
```bash
sudo sed -i 's|127.0.0.1:8001|127.0.0.1:8000|' /etc/systemd/system/gunicorn.service
sudo systemctl daemon-reload
sudo systemctl restart gunicorn
curl -sI http://localhost/ | head -n 1
```
Результат:
```
HTTP/1.1 200 OK
```
Можно было поправить и `proxy_pass` в Nginx — главное, чтобы адреса совпали.

### Шаг 4. Бесконечный редирект
Вторая жалоба: на `shop.example` браузер пишет «Слишком много переадресаций». Смотрим цепочку, ограничив её тремя переходами:
```bash
curl -IL --max-redirs 3 http://shop.example/catalog/
```
Результат (одинаковые заголовки сокращены):
```
HTTP/1.1 301 Moved Permanently
...
Location: http://www.shop.example/catalog/

HTTP/1.1 301 Moved Permanently
...
Location: http://shop.example/catalog/

HTTP/1.1 301 Moved Permanently
...
Location: http://www.shop.example/catalog/

HTTP/1.1 301 Moved Permanently
...
Location: http://shop.example/catalog/
curl: (47) Maximum (3) redirects followed
```
`-L` идёт по `Location`, `--max-redirs` ограничивает число переходов. Адрес ходит по кругу: `shop.example` → `www` → `shop.example`. В конфиге два встречных `return 301`: старый блок `www` перенаправляет на адрес без `www`, а новый блок магазина — обратно на `www`. Исправление — оставить одно направление (упражнение «Карусель редиректов»).

## Частые ошибки
- **Перезапускать всё подряд.** `restart` Gunicorn не лечит неверный порт, а `restart` Nginx с битым конфигом роняет сайт. Сначала журнал.
- **Смотреть только в браузер.** Страница 502 одинакова при любой причине, а браузер ещё и кэширует 301. `curl -I` показывает код и кто ответил, без кэша.
- **Искать 500 в `error.log` Nginx.** Для Nginx Gunicorn ответил — ошибки нет. Трейсбек — в `journalctl -u gunicorn`.
- **`chmod 777` от 403.** Права на запись всем — дыра. `www-data` нужны только `x` на папках пути и `r` на файлах.
- **Забыть, что 301 кэшируется.** После исправления редиректа браузер может по памяти уходить по старому `Location`. Проверяйте `curl` или в приватном окне.

## Итог
**Порядок разбора**
- `curl -I` → журнал того, кто ответил → проверка (`ss -tlnp`, `ls -l`, `curl` в `127.0.0.1:8000`) → правка → `nginx -t` → `reload` → `curl`.

**Где причина**
- 502, 504, 403, 404, 413 — `error.log` Nginx; 500 — `journalctl -u gunicorn`.
- Нет ответа — `systemctl status nginx`, `nginx -t`.
- `curl: (47)` — встречные редиректы: `curl -IL --max-redirs N`.

## Вопросы на собеседовании
<details><summary>Сайт отвечает 502. Ваши действия?</summary>

502 пишет Nginx: он не смог получить ответ от приложения. Смотрю `error.log`: `connect() failed (111)` — к адресу никто не подключается. Проверяю, запущено ли приложение (`systemctl status gunicorn`) и где оно слушает (`ss -tlnp`), сверяю с `proxy_pass`. Проверяю приложение напрямую: `curl 127.0.0.1:8000`. Если процесс падает — причина в `journalctl -u gunicorn`.
</details>

<details><summary>Как найти причину бесконечного редиректа?</summary>

`curl -IL --max-redirs 5 адрес` показывает цепочку ответов и заголовков `Location`. По ней видно, кто и куда перенаправляет: два правила в Nginx, Nginx и Django (`SECURE_SSL_REDIRECT` без `X-Forwarded-Proto`) или `APPEND_SLASH` против правила, убирающего слеш. Исправляют, оставляя одно направление.
</details>

<details><summary>Статика отвечает 403, а Django-страницы работают. Почему?</summary>

Статику читает с диска рабочий процесс Nginx от `www-data`, а страницы отдаёт Gunicorn от своего пользователя. В `error.log` будет `open() "…" failed (13: Permission denied)`. Нужны права `x` на каждой папке пути и `r` на файлах — например, `chmod o+x` на домашней папке или группа `www-data` у папки статики.
</details>
