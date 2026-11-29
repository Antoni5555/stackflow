---
title: "Загрузка файлов"
type: lesson
level: 2
reading_time: 12
---

## Теория
Менеджер загружает в админке фото товара на 3 МБ и получает `413 Request Entity Too Large`. Django здесь ни при чём: запрос до него не дошёл. Nginx ограничивает размер тела запроса директивой **`client_max_body_size`**, и по умолчанию это **1 МБ**. Тело больше — Nginx отвечает 413 сам, а в `error.log` пишет `client intended to send too large body`.

Лимит задают в `http`, `server` или `location`. Обычно — на весь сайт с запасом под самые большие загрузки (`client_max_body_size 10m;`) или отдельно для адреса загрузки. `0` снимает ограничение совсем — так не делают: любой сможет забить диск и память сервера одним запросом. У Django свои лимиты: `DATA_UPLOAD_MAX_MEMORY_SIZE` (2,5 МБ на тело без файлов), а файлы больше `FILE_UPLOAD_MAX_MEMORY_SIZE` он пишет во временную папку на диске.

Вторая беда долгих запросов — **таймауты**. Отчёт за год считается полторы минуты, а у Nginx и Gunicorn свои пределы ожидания:
- **`proxy_read_timeout`** (по умолчанию 60 с) — сколько Nginx ждёт очередную порцию ответа от Gunicorn. Не дождался — отвечает **504 Gateway Time-out** и пишет `upstream timed out (110: Connection timed out)`. Рядом — `proxy_connect_timeout` (установить соединение) и `proxy_send_timeout` (передать запрос).
- **`--timeout`** у Gunicorn (по умолчанию 30 с) — сколько воркер может молчать. Дольше — главный процесс убивает его: в журнале `[CRITICAL] WORKER TIMEOUT`, клиент получает **500**.

Срабатывает меньший из таймаутов. С настройками по умолчанию запрос на 40 секунд получит 500 от Gunicorn, а не 504 от Nginx. Поднимать таймауты нужно согласованно и **только там, где это нужно** — в `location` отчётов, а не на весь сайт: иначе зависший запрос надолго занимает воркер Gunicorn. Совсем долгую работу (выгрузки, рассылки) выносят в фоновые задачи — Celery или RQ, а пользователю сразу отвечают «отчёт готовится».

## Наглядно
**Рисунок 1.** Ограничения на пути запроса.

![Рисунок 1. Браузер отправляет POST с фото. В Nginx: client_max_body_size 1m — тело больше, и Nginx отвечает 413, до Django запрос не доходит; proxy_read_timeout 60s — если Gunicorn молчит дольше, клиент получает 504 Gateway Time-out. В Gunicorn: --timeout 30 — воркер, который думает дольше, убит с WORKER TIMEOUT, клиенту 500. Срабатывает меньший таймаут: 30 секунд меньше 60, поэтому долгий запрос получит 500. 413 и 504 пишет Nginx в error.log, 500 по таймауту — Gunicorn в journalctl](img/limits.svg)

**Таблица 1.** Кто отвечает и где искать причину.

| Код | Кто ответил | Причина | Где смотреть |
|---|---|---|---|
| 413 | Nginx | тело больше `client_max_body_size` | `error.log`: `client intended to send too large body` |
| 504 | Nginx | Gunicorn не ответил за `proxy_read_timeout` | `error.log`: `upstream timed out (110: …)` |
| 500 | Gunicorn | воркер убит по `--timeout` | `journalctl -u gunicorn`: `WORKER TIMEOUT` |
| 502 | Nginx | Gunicorn не запущен или воркер упал | `error.log`: `connect() failed` |

**Таблица 2.** Директивы и значения по умолчанию.

| Где | Директива | По умолчанию |
|---|---|---|
| Nginx | `client_max_body_size` | `1m` |
| Nginx | `proxy_connect_timeout` | `60s` |
| Nginx | `proxy_read_timeout` | `60s` |
| Nginx | `proxy_send_timeout` | `60s` |
| Gunicorn | `--timeout` | `30` секунд |

## На практике
Задача: в магазине не загружается фото товара на 3 МБ и падает годовой отчёт. Фото принимает адрес `/upload/` учебного проекта, отчёт — адрес `/slow/?seconds=N`: он отвечает через N секунд. Время в тренажёре идёт мгновенно, но часы показывают, сколько бы прошло. Вывод — из тренажёра курса.

### Шаг 1. 413 на фото
Отправляем файл, как это сделала бы форма (`-F` — `multipart/form-data`), и смотрим журнал:
```bash
ls -lh photo.jpg
curl -s -o /dev/null -w "%{http_code}\n" -F "image=@photo.jpg" http://localhost/upload/
sudo tail -n 1 /var/log/nginx/error.log
```
Результат:
```
-rw-r--r-- 1 shop shop 3.0M Nov 29 19:30 photo.jpg
413
2026/11/29 19:30:00 [error] 1211#1211: *1 client intended to send too large body: 3145928 bytes, client: 127.0.0.1, server: shop.example, request: "POST /upload/ HTTP/1.1", host: "localhost"
```
Тело чуть больше файла: `multipart` добавляет границы и заголовки части.

### Шаг 2. Поднять лимит
Ставим 10 МБ на весь сайт — в блок `server`:
```bash
sudo sed -i 's|    server_name shop.example localhost;|    server_name shop.example localhost;\n    client_max_body_size 10m;|' /etc/nginx/sites-available/shop
sudo nginx -t
sudo systemctl reload nginx
curl -s -o /dev/null -w "%{http_code}\n" -F "image=@photo.jpg" http://localhost/upload/
```
Результат:
```
nginx: the configuration file /etc/nginx/nginx.conf syntax is ok
nginx: configuration file /etc/nginx/nginx.conf test is successful
200
```
Запрос дошёл до Django, и код ответа теперь ставит он.

### Шаг 3. Отчёт падает с 500
Запускаем отчёт на 40 секунд и засекаем время:
```bash
date +%T
curl -s "http://localhost/slow/?seconds=40" | grep title
date +%T
sudo journalctl -u gunicorn | grep -E "CRITICAL|ERROR"
```
Результат:
```
19:30:16
    <title>Internal Server Error</title>
19:30:46
Nov 29 19:30:46 server gunicorn[1200]: [2026-11-29 19:30:46 +0300] [1200] [CRITICAL] WORKER TIMEOUT (pid:1201)
Nov 29 19:30:46 server gunicorn[1201]: [2026-11-29 19:30:46 +0300] [1201] [ERROR] Error handling request /slow/
```
Ровно через 30 секунд главный процесс Gunicorn убил воркер — `--timeout` по умолчанию. Страница 500 — от Gunicorn, Nginx передал её как есть. В `error.log` Nginx ничего нет: для него Gunicorn ответил.

### Шаг 4. Поднять оба таймаута
Отчёт за год считается полторы минуты. Поднимаем `--timeout` Gunicorn в unit-файле и `proxy_read_timeout` в Nginx до 120 секунд:
```bash
sudo sed -i 's|--workers 3|--workers 3 --timeout 120|' /etc/systemd/system/gunicorn.service
sudo systemctl daemon-reload
sudo systemctl restart gunicorn
sudo sed -i 's|        proxy_pass http://127.0.0.1:8000;|        proxy_pass http://127.0.0.1:8000;\n        proxy_read_timeout 120s;|' /etc/nginx/sites-available/shop
sudo nginx -t
sudo systemctl reload nginx
date +%T
curl -s "http://localhost/slow/?seconds=90"
echo
date +%T
```
Результат:
```
nginx: the configuration file /etc/nginx/nginx.conf syntax is ok
nginx: configuration file /etc/nginx/nginx.conf test is successful
19:30:51
{"report": "ready", "seconds": 90}
19:32:21
```
Если поднять только `--timeout` у Gunicorn, на 60-й секунде ответит Nginx — `504 Gateway Time-out`, а в `error.log` появится `upstream timed out (110: Connection timed out) while reading response header from upstream`. `echo` добавляет перевод строки: в ответе отчёта его нет.

## Частые ошибки
- **Искать 413 в Django.** Запрос не дошёл до приложения — в журнале Gunicorn пусто. Причина в `error.log` Nginx, лечится `client_max_body_size`.
- **`client_max_body_size 0`.** Снимает ограничение полностью — один запрос может забить диск. Ставьте разумный лимит с запасом.
- **Поднять один таймаут из двух.** Сработает меньший: подняли `proxy_read_timeout` — получите 500 от Gunicorn, подняли `--timeout` — 504 от Nginx.
- **Большие таймауты на весь сайт.** Зависший запрос держит sync-воркер Gunicorn всё это время, и при паре таких запросов сайт перестаёт отвечать. Длинный таймаут — только в `location` долгих адресов, а долгую работу — в фоновые задачи.
- **Править unit-файл без `daemon-reload` и `restart`.** systemd запустит Gunicorn со старой командой, и новый `--timeout` не применится.

## Итог
**Размер тела**
- `client_max_body_size` (по умолчанию `1m`) — больше: 413 от Nginx, `client intended to send too large body` в `error.log`.
- Задаётся в `http`, `server` или `location`; `0` — без ограничения, так не делают.

**Таймауты**
- `proxy_read_timeout` (60 с) — 504 и `upstream timed out` в `error.log`.
- Gunicorn `--timeout` (30 с) — `WORKER TIMEOUT` в журнале, клиенту 500.
- Срабатывает меньший; поднимают оба и только для долгих адресов.

## Вопросы на собеседовании
<details><summary>Пользователь получает 413 при загрузке файла. Что это и как исправить?</summary>

413 Request Entity Too Large — тело запроса больше `client_max_body_size` Nginx (по умолчанию 1 МБ). Nginx отвечает сам и пишет в `error.log` `client intended to send too large body`. Нужно поднять лимит в `server` или в `location` загрузки и проверить лимиты приложения (`DATA_UPLOAD_MAX_MEMORY_SIZE` в Django).
</details>

<details><summary>Чем 502 отличается от 504?</summary>

Оба пишет прокси. 502 Bad Gateway — от upstream не получен корректный ответ: соединение отклонено (приложение не запущено) или оборвано. 504 Gateway Time-out — приложение не ответило за `proxy_read_timeout`. Причина в обоих случаях — в `error.log` Nginx: `connect() failed (111…)` для 502 и `upstream timed out (110…)` для 504.
</details>

<details><summary>Отчёт строится две минуты и падает по таймауту. Что делать?</summary>

Быстро — поднять `--timeout` Gunicorn и `proxy_read_timeout` Nginx согласованно и только для этого адреса. Правильно — вынести построение отчёта в фоновую задачу (Celery, RQ): запрос сразу отвечает «отчёт готовится», а результат сохраняется в файл или приходит письмом. Так воркеры Gunicorn не заняты минутами.
</details>
