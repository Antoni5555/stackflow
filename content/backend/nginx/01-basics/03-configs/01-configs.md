---
title: "Устройство конфигов"
type: lesson
level: 1
reading_time: 11
---

## Теория
Всё поведение Nginx задают текстовые конфиги в `/etc/nginx/`. Ошибка в одном символе может положить сайт, поэтому порядок работы всегда один: **правка → `sudo nginx -t` → `sudo systemctl reload nginx` → проверка `curl`**.

Конфиг состоит из **директив**. Простая директива — имя, аргументы и точка с запятой: `listen 80;`. Блочная директива — имя и фигурные скобки, внутри другие директивы: `server { … }`. Блоки вложены друг в друга, и это вложение называют **контекстами**:
- `http { … }` — всё про HTTP: форматы журналов, сжатие, подключение сайтов;
- `server { … }` — один сайт: порт (`listen`), имена (`server_name`), корень файлов;
- `location /путь/ { … }` — что делать с адресами, которые начинаются с этого пути: отдать файл или передать в `proxy_pass`.

Главный файл — `/etc/nginx/nginx.conf`. Сайты в нём не описывают, а подключают директивой **`include`**. На Ubuntu принято так: настройки сайта лежат в `/etc/nginx/sites-available/`, а включённый сайт — это символическая ссылка на него из `/etc/nginx/sites-enabled/`. `nginx.conf` подключает только `sites-enabled/*`. Выключить сайт — удалить ссылку, а настройки останутся (курс Linux, тема «Ссылки»). Есть и вторая папка `conf.d/*.conf`, её подключают целиком. Её используют в Docker-образе `nginx` и на других дистрибутивах.

**`nginx -t`** проверяет все конфиги, ничего не меняя в работающем Nginx. Он пишет файл и строку ошибки. После проверки изменения применяют командой `reload`. **`reload`** перечитывает конфиг на ходу: master запускает новых воркеров, а старые доделывают текущие запросы — сайт не прерывается ни на секунду. Если конфиг битый, `reload` откажет, и Nginx продолжит работать на старом. **`restart`** останавливает Nginx и запускает заново: соединения рвутся, а с битым конфигом Nginx просто не запустится — сайт упадёт.

## Наглядно
**Рисунок 1.** Nginx читает `nginx.conf`, а сайты подключает по `include` из `sites-enabled`.

![Рисунок 1. Файл /etc/nginx/nginx.conf: user www-data, блок http с include sites-enabled/*. Вложенность контекстов: http, server, location. Из sites-enabled идут ссылки shop и default на файлы в sites-available; там же лежит выключенный сайт promo без ссылки. Порядок работы: правка, sudo nginx -t, sudo systemctl reload nginx. Битый конфиг: reload откажет, сайт живёт на старом; restart с битым конфигом — Nginx остановится и не запустится](img/nginx-configs.svg)

**Таблица 1.** Файлы и папки в `/etc/nginx/` на Ubuntu.

| Путь | Что там |
|---|---|
| `nginx.conf` | главный конфиг: `user`, `worker_processes`, блок `http` с `include` |
| `sites-available/` | настройки сайтов — по файлу на сайт |
| `sites-enabled/` | ссылки на включённые сайты; Nginx читает только их |
| `conf.d/*.conf` | ещё одно место для конфигов (так в Docker-образе `nginx`) |
| `mime.types` | расширение файла → `Content-Type` |
| `/var/log/nginx/` | `access.log` и `error.log` |

**Таблица 2.** Команды управления.

| Команда | Что делает | Если конфиг битый |
|---|---|---|
| `sudo nginx -t` | проверяет конфиги, Nginx не трогает | пишет ошибку с файлом и строкой |
| `sudo nginx -T` | проверка + печать всех конфигов, как Nginx их собрал | то же |
| `sudo systemctl reload nginx` | перечитать конфиг без остановки | отказ, работает старый конфиг |
| `sudo nginx -s reload` | то же сигналом master-процессу | то же |
| `sudo systemctl restart nginx` | остановить и запустить | Nginx не запустится — сайт лежит |

## На практике
Задача: включить на сервере новый сайт магазина `shop`. Его конфиг уже лежит в `sites-available`, пока работает только страница-заглушка Nginx. Вывод — из тренажёра курса.

### Шаг 1. Что подключено сейчас
Смотрим главный конфиг и включённые сайты:
```bash
grep include /etc/nginx/nginx.conf
ls -l /etc/nginx/sites-enabled/
```
Результат:
```
include /etc/nginx/modules-enabled/*.conf;
	include /etc/nginx/mime.types;
	include /etc/nginx/conf.d/*.conf;
	include /etc/nginx/sites-enabled/*;
total 0
lrwxrwxrwx 1 root root 34 Nov 29 15:19 default -> /etc/nginx/sites-available/default
```
Сайты Nginx берёт из `sites-enabled`, а ещё подключает модули, таблицу типов файлов `mime.types` и папку `conf.d`. Включён только сайт `default` — отсюда «Welcome to nginx!».

### Шаг 2. Читаем конфиг сайта
Конфиг магазина:
```bash
cat /etc/nginx/sites-available/shop
```
Результат:
```nginx
server {
    listen 80;
    server_name shop.example localhost;

    location /static/ {
        alias /srv/shop/static/;
    }

    location / {
        proxy_pass http://127.0.0.1:8000;
    }
}
```
Один `server` с двумя `location`: стили — с диска, остальное — в Gunicorn. У каждой простой директивы в конце `;`, у каждого блока — пара скобок.

### Шаг 3. Включаем и проверяем
Создаём ссылку и проверяем конфиги:
```bash
sudo ln -s /etc/nginx/sites-available/shop /etc/nginx/sites-enabled/
sudo nginx -t
```
Результат:
```
nginx: the configuration file /etc/nginx/nginx.conf syntax is ok
nginx: configuration file /etc/nginx/nginx.conf test is successful
```
Ссылка уже есть, но работающий Nginx про неё не знает — конфиг он читает только при запуске и при `reload`:
```bash
curl -s http://localhost/ | grep title
```
Результат:
```
<title>Welcome to nginx!</title>
```

### Шаг 4. Применяем
Перечитываем конфиг без остановки:
```bash
sudo systemctl reload nginx
curl -s http://localhost/ | grep title
```
Результат:
```
<head><meta charset="utf-8"><title>Магазин</title></head>
```
Отвечает Django магазина.

### Шаг 5. Что будет с ошибкой
Допустим, при правке потерялась `;` после `proxy_pass http://127.0.0.1:8000`. Проверка:
```bash
sudo nginx -t
```
Результат:
```
2026/11/29 19:05:04 [emerg] 1225#1225: unexpected "}" in /etc/nginx/sites-enabled/shop:11
nginx: configuration file /etc/nginx/nginx.conf test failed
```
В начале строки — время и номер процесса, `[emerg]` — уровень «авария»: с такой ошибкой Nginx не запустится. Nginx указывает на строку 11 со скобкой, а не на строку 10, где пропущена `;`. Без `;` он читает `}` как продолжение директивы `proxy_pass`. Ищите ошибку **на указанной строке и строкой выше**. Путь — `sites-enabled/shop`, как Nginx его подключил; правим файл в `sites-available` — это тот же файл. Другие частые сообщения:

**Таблица 3.** Ошибки `nginx -t` и что они значат.

| Сообщение | Причина |
|---|---|
| `unexpected "}"` | пропущена `;` в строке выше или лишняя `}` |
| `unexpected end of file, expecting "}"` | не закрыт блок — нет последней `}` |
| `unknown directive "proxy_pas"` | опечатка в имени директивы |
| `"location" directive is not allowed here` | `location` вне `server` |

Если сделать `reload` с такой ошибкой, systemd ответит `Job for nginx.service failed`, а сайт продолжит работать на старом конфиге. Если сделать `restart`, Nginx остановится и не запустится.

## Частые ошибки
- **`restart` вместо `reload`.** `restart` рвёт соединения, а с битым конфигом оставляет сайт лежать. Для изменений конфига — `nginx -t` и `reload`. `restart` нужен редко, например после обновления пакета.
- **Правка без `reload`.** Nginx читает конфиг только при запуске и `reload` — правка и новая ссылка сами не применяются.
- **Копия вместо ссылки в `sites-enabled`.** Правите файл в `sites-available`, а Nginx читает старую копию. В `sites-enabled` — только `ln -s`.
- **Искать ошибку только на указанной строке.** Для пропущенной `;` Nginx показывает следующую строку — смотрите и строку выше.
- **Резервная копия в `sites-enabled`.** `cp shop shop.bak` в этой папке — и Nginx подключит оба файла (`include sites-enabled/*`). Проверка пройдёт с предупреждением `[warn] conflicting server name "shop.example" on 0.0.0.0:80, ignored`: запросы обслуживает тот файл, что подключился первым по алфавиту, и правки во втором ни на что не влияют. Копии храните вне `sites-enabled`.

## Итог
**Синтаксис**
- Простая директива: `listen 80;` — в конце `;`. Блочная: `server { … }`.
- Контексты: `http` → `server` → `location`.

**Файлы**
- `nginx.conf` подключает сайты: `include /etc/nginx/sites-enabled/*;`.
- Сайт — файл в `sites-available`, включён — ссылка в `sites-enabled`: `sudo ln -s /etc/nginx/sites-available/shop /etc/nginx/sites-enabled/`.

**Порядок работы**
- Правка → `sudo nginx -t` → `sudo systemctl reload nginx` → `curl`.
- `nginx -t`: `syntax is ok` / `test is successful` или ошибка с файлом и строкой.
- `unexpected "}"` — чаще всего пропущена `;` строкой выше.

**reload и restart**
- `reload` — без остановки; битый конфиг: отказ, работает старый.
- `restart` — остановка и запуск; битый конфиг: сайт лежит.

## Вопросы на собеседовании
<details><summary>Чем `nginx -s reload` отличается от `restart`?</summary>

При `reload` master-процесс проверяет новый конфиг, запускает новых воркеров с ним и мягко завершает старых, когда те доделают текущие запросы. Соединения не рвутся, а если конфиг битый, остаётся старый. `restart` останавливает Nginx целиком и запускает заново: соединения рвутся, а с ошибкой в конфиге Nginx не стартует.
</details>

<details><summary>Зачем на Ubuntu две папки — `sites-available` и `sites-enabled`?</summary>

В `sites-available` лежат настройки всех сайтов, в `sites-enabled` — ссылки на включённые, и только их подключает `nginx.conf`. Сайт включают и выключают ссылкой, не удаляя и не копируя настройки. В Docker-образе `nginx` и на других дистрибутивах обходятся одной папкой `conf.d/*.conf`.
</details>

<details><summary>Как безопасно применить изменения конфига Nginx на рабочем сервере?</summary>

Сначала `sudo nginx -t` — проверка всех файлов без влияния на работающий Nginx. Если `test is successful` — `sudo systemctl reload nginx`. Затем проверка `curl -I` и при необходимости `tail /var/log/nginx/error.log`. `restart` для этого не нужен.
</details>
