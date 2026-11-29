---
title: "Путь запроса"
type: lesson
level: 1
reading_time: 9
---

## Теория
Покупатель открывает `https://shop.example/catalog/`. Пока страница не появилась, запрос проходит несколько участков, и на каждом что-то может сломаться. Чтобы чинить сайт быстро, нужно знать этот путь наизусть и уметь проверить каждый участок по отдельности.

1. **DNS.** Браузер узнаёт IP-адрес сервера по имени `shop.example`.
2. **Nginx** — веб-сервер. Он принимает соединение на портах 80 (HTTP) и 443 (HTTPS) и смотрит на адрес. Запросы к `/static/` и `/media/` (стили, скрипты, фото товаров) он обслуживает сам: читает файл с диска и отдаёт его. Остальные пересылает дальше — это называется **обратный прокси** (reverse proxy).
3. **Gunicorn** — сервер приложений. Он слушает `127.0.0.1:8000`, принимает запрос от Nginx и вызывает Django.
4. **Django** выполняет view, ходит в **PostgreSQL** и возвращает HTML.
5. Ответ идёт обратно тем же путём: Django → Gunicorn → Nginx → браузер.

Веб-сервер и сервер приложений — разные роли. Nginx не знает Python, зато быстро держит тысячи соединений, отдаёт файлы и шифрует HTTPS. Gunicorn умеет запускать Python-код, но плохо переносит прямой интернет. Поэтому снаружи открыт только Nginx, а Gunicorn слушает `127.0.0.1` — к нему может подключиться только сам сервер.

В курсе Linux вы уже видели концы этого пути: службу `gunicorn` в systemd, порт 8000 в `ss -tlnp`, 502 при упавшем Gunicorn и 403 на статику из-за прав. В этом курсе разбираем середину — сам Nginx.

## Наглядно
**Рисунок 1.** Путь запроса: статику Nginx отдаёт сам, остальное передаёт в Gunicorn.

![Рисунок 1. Браузер узнаёт IP по DNS и подключается к Nginx на сервере магазина (порты 80 и 443). Запросы /static/ и /media/ Nginx отдаёт файлами с диска, остальные передаёт в Gunicorn на 127.0.0.1:8000, тот вызывает Django, Django обращается к PostgreSQL. Снаружи открыт только Nginx](img/request-path.svg)

**Таблица 1.** Участки пути, чем их проверить и что видно при поломке.

| Участок | Проверка | Если сломан |
|---|---|---|
| DNS | `ping shop.example`, `dig shop.example` | `Could not resolve host` |
| Nginx | `curl -I http://localhost/`, `systemctl status nginx` | `Failed to connect … port 80` |
| Статика | `curl -I http://localhost/static/css/main.css` | 404 или 403, запись в `error.log` |
| Nginx → Gunicorn | `curl -I http://127.0.0.1:8000/` — мимо Nginx | у Nginx 502, у Gunicorn — `Failed to connect … port 8000` |
| Django и БД | `journalctl -u gunicorn` | 500 от Django, трейсбек в журнале |

**Таблица 2.** Кто чем занимается.

| | Nginx (веб-сервер) | Gunicorn (сервер приложений) |
|---|---|---|
| Слушает | `0.0.0.0:80`, `:443` — весь интернет | `127.0.0.1:8000` — только сервер |
| Статика и медиа | отдаёт сам с диска | не отдаёт (Django без `DEBUG` — 404) |
| HTTPS | шифрует и расшифровывает | получает обычный HTTP |
| Python-код | не выполняет | запускает Django |
| Журналы | `/var/log/nginx/access.log`, `error.log` | `journalctl -u gunicorn` |

## На практике
Задача: убедиться, что каждый участок пути работает, и увидеть, как выглядит поломка связки Nginx → Gunicorn. На сервере магазина уже включён сайт `shop`: `/static/` — файлы из `/srv/shop/static/`, остальное — `proxy_pass http://127.0.0.1:8000`. Вывод — из тренажёра курса: в нём учебный Nginx 1.24 на Ubuntu, формат строк — как у настоящего.

### Шаг 1. Запрос через Nginx
`curl -I` показывает только заголовки ответа:
```bash
curl -I http://localhost/
```
Результат:
```
HTTP/1.1 200 OK
Server: nginx/1.24.0 (Ubuntu)
Date: Sun, 29 Nov 2026 12:19:08 GMT
Content-Type: text/html; charset=utf-8
Content-Length: 143
Connection: keep-alive
```
Ответил Nginx (`Server: nginx`), но `charset=utf-8` и размер 143 байта — это главная страница Django: Nginx сходил за ней в Gunicorn.

### Шаг 2. Тот же запрос мимо Nginx
Обращаемся прямо к Gunicorn — так проверяют второй участок отдельно:
```bash
curl -I http://127.0.0.1:8000/
```
Результат:
```
HTTP/1.1 200 OK
Server: gunicorn
Date: Sun, 29 Nov 2026 12:19:08 GMT
Content-Type: text/html; charset=utf-8
Content-Length: 143
```
Тот же ответ, но `Server: gunicorn`. Снаружи так не обратиться: Gunicorn слушает только `127.0.0.1`.

### Шаг 3. Статику Nginx отдаёт сам
Запрашиваем стили через Nginx и напрямую:
```bash
curl -I http://localhost/static/css/main.css
curl -I http://127.0.0.1:8000/static/css/main.css
```
Результат:
```
HTTP/1.1 200 OK
Server: nginx/1.24.0 (Ubuntu)
Content-Type: text/css
Content-Length: 8
...
HTTP/1.1 404 Not Found
Server: gunicorn
```
Nginx прочитал файл с диска. Django в продакшене статику не раздаёт — до Gunicorn такой запрос и не должен доходить.

### Шаг 4. Ломаем второй участок
Останавливаем Gunicorn и повторяем оба запроса:
```bash
sudo systemctl stop gunicorn
curl -I http://localhost/
curl -I http://127.0.0.1:8000/
```
Результат:
```
HTTP/1.1 502 Bad Gateway
Server: nginx/1.24.0 (Ubuntu)
...
curl: (7) Failed to connect to 127.0.0.1 port 8000 after 0 ms: Couldn't connect to server
```
Nginx жив, но передать запрос некому — 502. Причину он записал в журнал ошибок:
```bash
sudo tail -n 1 /var/log/nginx/error.log
```
Результат:
```
2026/11/29 15:19:08 [error] 1206#1206: *1 connect() failed (111: Connection refused) while connecting to upstream, client: 127.0.0.1, server: shop.example, request: "HEAD / HTTP/1.1", upstream: "http://127.0.0.1:8000/", host: "localhost"
```
`upstream` — так Nginx называет сервер, которому передаёт запросы. Каждый запрос, удачный или нет, — строка в `access.log`:
```bash
tail -n 2 /var/log/nginx/access.log
```
Результат:
```
127.0.0.1 - - [29/Nov/2026:15:19:08 +0300] "HEAD /static/css/main.css HTTP/1.1" 200 0 "-" "curl/8.5.0"
127.0.0.1 - - [29/Nov/2026:15:19:08 +0300] "HEAD / HTTP/1.1" 502 0 "-" "curl/8.5.0"
```
Запуск `sudo systemctl start gunicorn` возвращает сайт.

## Частые ошибки
- **Проверять только через браузер.** Страница «502» не говорит, какой участок сломан. `curl` через Nginx и прямо в `127.0.0.1:8000` за две команды делит путь пополам.
- **Открывать Gunicorn в интернет** (`--bind 0.0.0.0:8000`). Мимо Nginx не работают HTTPS, раздача статики и защита от медленных клиентов, а порт 8000 виден сканерам. Gunicorn слушает `127.0.0.1` или unix-сокет.
- **Чинить Django при ошибке Nginx.** 502 и 504 пишет Nginx: Django до запроса не дошёл или не успел ответить. Трейсбек ищут в `journalctl -u gunicorn`, а причину 502 — в `error.log` Nginx.
- **Ждать статику от Django в продакшене.** С `DEBUG=False` Django файлы из `/static/` не отдаёт — это работа Nginx (тема «Статика и медиа»).

## Итог
**Путь**
- Браузер → DNS → Nginx (:80/:443) → Gunicorn (`127.0.0.1:8000`) → Django → PostgreSQL и обратно.
- Статику и медиа Nginx отдаёт сам, остальное передаёт через `proxy_pass` — это обратный прокси.

**Роли**
- Nginx — веб-сервер: соединения, файлы, HTTPS. Python не выполняет.
- Gunicorn — сервер приложений: запускает Django, слушает только `127.0.0.1`.

**Проверка по участкам**
- Через Nginx: `curl -I http://localhost/` — в ответе `Server: nginx`.
- Мимо Nginx: `curl -I http://127.0.0.1:8000/` — `Server: gunicorn`.
- 502 через Nginx и «Failed to connect» напрямую — не запущен Gunicorn.

**Журналы**
- `access.log` — каждый запрос с кодом ответа; `error.log` — почему не получилось (`connect() failed … while connecting to upstream`).

## Вопросы на собеседовании
<details><summary>Что происходит, когда пользователь открывает страницу Django-сайта в продакшене?</summary>

Браузер находит IP по DNS и подключается к Nginx на порт 80 или 443. Nginx по адресу решает: файл из `/static/` или `/media/` отдаёт сам с диска, остальное передаёт как обратный прокси в Gunicorn на `127.0.0.1:8000`. Gunicorn вызывает Django через WSGI, Django выполняет view и запросы к PostgreSQL и возвращает ответ. Ответ идёт обратно через Gunicorn и Nginx.
</details>

<details><summary>Зачем Nginx перед Gunicorn, если Gunicorn сам умеет отвечать по HTTP?</summary>

Nginx быстро отдаёт статику, шифрует HTTPS, держит тысячи соединений и буферизует медленных клиентов, чтобы они не занимали воркеры Gunicorn. Ещё он кэширует ответы, ограничивает частоту запросов и размер загрузок. Gunicorn остаётся за ним на `127.0.0.1` и занимается только Python-кодом.
</details>

<details><summary>Сайт отвечает 502. С чего начать?</summary>

502 пишет Nginx: он не получил ответ от upstream. Проверяем второй участок напрямую — `curl -I http://127.0.0.1:8000/`. Если не подключается — Gunicorn не запущен или слушает другой адрес: `systemctl status gunicorn`, `journalctl -u gunicorn`, `ss -tlnp`. Точную причину Nginx пишет в `/var/log/nginx/error.log`.
</details>
