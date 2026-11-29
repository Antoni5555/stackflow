---
title: "Статика и медиа"
type: lesson
level: 2
reading_time: 11
---

## Теория
В продакшене Django с `DEBUG=False` файлы не раздаёт: на `/static/css/main.css` он ответит 404. Это работа Nginx, и у Django здесь две разные папки.

- **Статика** — CSS, JS, иконки проекта и админки. Лежит в приложениях (`app/static/`), а при деплое команда `python manage.py collectstatic` собирает её в одну папку **`STATIC_ROOT`**, например `/srv/shop/static/`. Адрес — **`STATIC_URL = '/static/'`**.
- **Медиа** — файлы, которые загружают пользователи: фото товаров, аватары. Django сохраняет их в **`MEDIA_ROOT`** (`/srv/shop/media/`), адрес — **`MEDIA_URL = '/media/'`**. Их нет в Git, их не трогает `collectstatic`, а терять их нельзя: это данные, как база.

В Nginx на каждую папку — свой `location`, и путь к файлу задаёт одна из двух директив:
- **`root /srv/shop;`** — к папке **дописывается весь адрес**: `/static/css/main.css` → `/srv/shop` + `/static/css/main.css`.
- **`alias /srv/shop/static/;`** — **начало адреса, совпавшее с `location`, заменяется** папкой: `/static/css/main.css` → `/srv/shop/static/` + `css/main.css`.

`alias` удобнее, когда имя папки на диске не совпадает с адресом. С ним есть правило: **слеш в конце `location` и `alias` ставят одинаково**. `location /static/` и `alias /srv/shop/static` без слеша дадут склейку `/srv/shop/staticcss/main.css` и 404. Ещё одна частая ошибка — `root` с полным путём к папке: `location /static/ { root /srv/shop/static/; }` ищет файл в `/srv/shop/static/static/css/main.css`.

Читает файлы воркер Nginx от `www-data`. Ему нужны `x` на всех папках пути и `r` на файлах, иначе 403 (курс Linux, тема «Сеть»). На 404 и 403 Nginx пишет в `error.log` полный путь, по которому искал файл, и это главный инструмент отладки.

## Наглядно
**Рисунок 1.** `root` дописывает адрес целиком, `alias` заменяет совпавшее начало.

![Рисунок 1. Запрос /static/css/main.css. С root /srv/shop файл ищется по пути /srv/shop/static/css/main.css — к папке дописан весь адрес. С alias /srv/shop/static/ — по пути /srv/shop/static/css/main.css: часть /static/ заменена папкой. Ошибки: alias без слеша даёт /srv/shop/staticcss/main.css, root с полным путём даёт /srv/shop/static/static/css/main.css](img/root-alias.svg)

**Таблица 1.** Статика и медиа в Django и Nginx.

| | Статика | Медиа |
|---|---|---|
| Что это | CSS, JS, картинки проекта и админки | файлы пользователей: фото товаров |
| Django | `STATIC_URL = '/static/'`, `STATIC_ROOT` | `MEDIA_URL = '/media/'`, `MEDIA_ROOT` |
| Как попадает в папку | `collectstatic` при каждом деплое | Django сохраняет при загрузке |
| В Git | исходники — да, собранная папка — нет | нет |
| Nginx | `location /static/ { alias /srv/shop/static/; }` | `location /media/ { alias /srv/shop/media/; }` |
| Если потерять | соберётся заново | потеряны данные — нужен бэкап |

**Таблица 2.** Куда смотрит Nginx на запрос `/static/css/main.css`.

| Конфиг | Путь к файлу | Итог |
|---|---|---|
| `location /static/ { alias /srv/shop/static/; }` | `/srv/shop/static/css/main.css` | 200 |
| `location /static/ { root /srv/shop; }` | `/srv/shop/static/css/main.css` | 200 |
| `location /static/ { alias /srv/shop/static; }` | `/srv/shop/staticcss/main.css` | 404 |
| `location /static/ { root /srv/shop/static/; }` | `/srv/shop/static/static/css/main.css` | 404 |
| нет `location /static/` | запрос уходит в `location /` → Django | 404 от Django |

## На практике
Задача: после деплоя сайт открылся без оформления — стили отвечают 404. Найти причину по журналу и исправить. Вывод — из тренажёра курса.

### Шаг 1. Убедиться, кто отвечает 404
Запрашиваем стили через Nginx:
```bash
curl -I http://localhost/static/css/main.css
```
Результат:
```
HTTP/1.1 404 Not Found
Server: nginx/1.24.0 (Ubuntu)
Date: Sun, 29 Nov 2026 12:55:54 GMT
Content-Type: text/html
Content-Length: 162
Connection: keep-alive
```
`Content-Type: text/html` и короткая страница — это 404 самого Nginx. От Django был бы `charset=utf-8`.

### Шаг 2. Где Nginx искал файл
Последняя запись журнала ошибок:
```bash
sudo tail -n 1 /var/log/nginx/error.log
```
Результат:
```
2026/11/29 15:55:54 [error] 1210#1210: *1 open() "/srv/shop/staticcss/main.css" failed (2: No such file or directory), client: 127.0.0.1, server: shop.example, request: "HEAD /static/css/main.css HTTP/1.1", host: "localhost"
```
В пути `staticcss` — значит, у папки нет слеша в конце. В конфиге так и есть:
```bash
grep -n alias /etc/nginx/sites-available/shop
```
Результат:
```
6:        alias /srv/shop/static;
```

### Шаг 3. Исправить и проверить
Добавляем слеш, проверяем и перечитываем конфиг, повторяем запрос:
```bash
sudo sed -i 's|alias /srv/shop/static;|alias /srv/shop/static/;|' /etc/nginx/sites-available/shop
sudo nginx -t
sudo systemctl reload nginx
curl -I http://localhost/static/css/main.css
```
Результат:
```
nginx: the configuration file /etc/nginx/nginx.conf syntax is ok
nginx: configuration file /etc/nginx/nginx.conf test is successful
HTTP/1.1 200 OK
Server: nginx/1.24.0 (Ubuntu)
Date: Sun, 29 Nov 2026 12:55:54 GMT
Content-Type: text/css
Content-Length: 8
Connection: keep-alive
```
`Content-Type: text/css` — браузер применит стили.

## Частые ошибки
- **`alias` без слеша при `location` со слешем.** Склейка `/srv/shop/staticcss/…` — 404. Слеш в конце ставят у обоих или ни у одного.
- **`root` с полным путём до папки.** `root` дописывает весь адрес вместе с `/static/` — получается `/static/static/`. Для `root` указывают родительскую папку (`/srv/shop`), для `alias` — саму папку.
- **Забыть `collectstatic`.** Nginx смотрит в `STATIC_ROOT`, а новые стили лежат в приложениях — после деплоя старый CSS или 404. `collectstatic --noinput` — обязательный шаг деплоя.
- **`alias` в одну папку, `STATIC_ROOT` в другую.** `collectstatic` собирает в `/srv/shop/staticfiles/`, а Nginx читает `/srv/shop/static/`. Путь в `alias` должен совпадать с `STATIC_ROOT`.
- **Медиа без `location /media/`.** Запрос фото уходит в `location /` → Django без `DEBUG` отвечает 404. Медиа тоже отдаёт Nginx.
- **Медиа внутри папки статики или кода.** При следующем деплое папку пересоберут или перезапишут, и фото товаров пропадут. Медиа — отдельная папка с бэкапом.

## Итог
**Django**
- `collectstatic` собирает статику в `STATIC_ROOT`; медиа Django сохраняет в `MEDIA_ROOT`.
- С `DEBUG=False` Django файлы не раздаёт — это делает Nginx.

**root и alias**
- `root /srv/shop;` — путь = папка + весь адрес.
- `alias /srv/shop/static/;` — путь = папка + адрес без префикса `location`.
- Слеш в конце у `location` и `alias` — одинаково.

**Конфиг**
- `location /static/ { alias /srv/shop/static/; }`, `location /media/ { alias /srv/shop/media/; }`.
- Права: `www-data` нужны `x` на папках пути и `r` на файлах, иначе 403.

**Отладка**
- 404 с `Content-Type: text/html` без `charset` — отказал Nginx; путь поиска — в `error.log`: `open() "…" failed`.

## Вопросы на собеседовании
<details><summary>Чем `root` отличается от `alias`?</summary>

`root` задаёт папку, к которой дописывается весь URI: `location /static/ { root /srv/shop; }` для `/static/a.css` ищет `/srv/shop/static/a.css`. `alias` заменяет совпавшую с `location` часть URI: `location /static/ { alias /srv/shop/assets/; }` ищет `/srv/shop/assets/a.css`. С `alias` важно ставить слеш в конце так же, как у `location`.
</details>

<details><summary>Чем статика отличается от медиа в Django и как их раздают в продакшене?</summary>

Статика — файлы проекта (CSS, JS), её собирает в `STATIC_ROOT` команда `collectstatic` при каждом деплое, она воспроизводима из кода. Медиа — файлы пользователей в `MEDIA_ROOT`: их нет в репозитории, их нужно бэкапить. В продакшене обе папки раздаёт Nginx через свои `location`, потому что Django с `DEBUG=False` файлы не отдаёт.
</details>

<details><summary>После деплоя сайт без стилей. Как искать причину?</summary>

`curl -I` на файл стилей: 404 от Nginx или от Django (без `location /static/` запрос дошёл до Django). Если отказал Nginx, `error.log` покажет путь, по которому он искал: ошибка в `alias`/`root`, файла нет (не выполнен `collectstatic`, другой `STATIC_ROOT`) или `Permission denied` — права для `www-data`.
</details>
