---
title: "Обратный прокси"
type: lesson
level: 2
reading_time: 13
---

## Теория
`proxy_pass http://127.0.0.1:8000;` — и Nginx передаёт запрос в Gunicorn. Но передаёт он его **по новому соединению, которое открывает сам**. Для Django клиент теперь Nginx: `REMOTE_ADDR` — `127.0.0.1`, а заголовок `Host` по умолчанию Nginx подставляет из адреса в `proxy_pass` — `127.0.0.1:8000`. Отсюда типичные поломки после переезда за Nginx:
- `ALLOWED_HOSTS = ['shop.example']`, а пришёл `Host: 127.0.0.1:8000` — Django отвечает **400 Bad Request**, в журнале `DisallowedHost`;
- ссылки в письмах и редиректах (`request.build_absolute_uri()`) ведут на `http://127.0.0.1:8000/…`;
- у всех покупателей один IP — `127.0.0.1`: журнал входов и ограничение попыток входа бесполезны.

Исправляют это **заголовками**, которые Nginx добавляет к запросу в Gunicorn, — директива `proxy_set_header`:
- **`Host $host`** (или `$http_host` — с портом, как прислал браузер) — имя сайта;
- **`X-Real-IP $remote_addr`** — IP клиента, который подключился к Nginx;
- **`X-Forwarded-For $proxy_add_x_forwarded_for`** — цепочка IP: что прислал клиент + `$remote_addr` в конце;
- **`X-Forwarded-Proto $scheme`** — `http` или `https`: Django узнаёт, что снаружи был HTTPS (`SECURE_PROXY_SSL_HEADER`, тема «Редиректы и заголовки»).

На Ubuntu эти четыре строки уже лежат в файле **`/etc/nginx/proxy_params`** — достаточно `include proxy_params;`. Подвох наследования: `proxy_set_header` можно писать в `server` и в `location`, но **если в `location` есть хоть один свой `proxy_set_header`, все заголовки из `server` для него пропадают**. Директивы не складываются — блок либо берёт все с уровня выше, либо только свои.

Заголовкам `X-Forwarded-For` верить нельзя целиком: первую часть цепочки присылает клиент, и подделать её может кто угодно. Надёжно только то, что дописал **ваш** Nginx: последнее значение или `X-Real-IP`.

Ещё две вещи про `proxy_pass`:
- **Слеш в конце** меняет путь. `location /api/ { proxy_pass http://127.0.0.1:8000; }` передаёт `/api/products/` как есть. `proxy_pass http://127.0.0.1:8000/;` — с адресом после порта — **заменяет** совпавший префикс `/api/` на `/`: Django получит `/products/`. Правило как у `alias`.
- **`upstream`** — группа серверов под одним именем. Nginx раздаёт запросы **по кругу**, а сервер, который не ответил, на 10 секунд пропускает и отдаёт запрос живому. Так запускают два Gunicorn и перезапускают их по очереди — без 502 для покупателей. Группа из двух Gunicorn:
```nginx
upstream shop_app {
    server 127.0.0.1:8000;
    server 127.0.0.1:8001;
}
```
Блок `upstream` пишут вне `server` (в том же файле сайта), а в `proxy_pass` — его имя: `proxy_pass http://shop_app;`.

## Наглядно
**Рисунок 1.** Что видит Django без заголовков и с `include proxy_params`.

![Рисунок 1. Покупатель с IP 203.0.113.7 открывает https://shop.example. Nginx передаёт запрос в Gunicorn по новому соединению, поэтому для Django клиент — Nginx. Без заголовков Django видит HTTP_HOST 127.0.0.1:8000, REMOTE_ADDR 127.0.0.1, заголовков X-Real-IP, X-Forwarded-For и X-Forwarded-Proto нет: ALLOWED_HOSTS отвечает 400, все покупатели — 127.0.0.1. С include proxy_params: HTTP_HOST shop.example, REMOTE_ADDR по-прежнему 127.0.0.1, X-Real-IP и X-Forwarded-For 203.0.113.7, X-Forwarded-Proto https](img/proxy-headers.svg)

**Таблица 1.** Заголовки из `proxy_params` и где их читает Django.

| Заголовок | Значение в Nginx | В Django |
|---|---|---|
| `Host` | `$http_host` — имя (и порт) из запроса | `request.get_host()`, проверка `ALLOWED_HOSTS` |
| `X-Real-IP` | `$remote_addr` — кто подключился к Nginx | `request.META['HTTP_X_REAL_IP']` |
| `X-Forwarded-For` | `$proxy_add_x_forwarded_for` — цепочка + `$remote_addr` | `request.META['HTTP_X_FORWARDED_FOR']` |
| `X-Forwarded-Proto` | `$scheme` — `http`/`https` | `SECURE_PROXY_SSL_HEADER` → `request.is_secure()` |

**Таблица 2.** `proxy_pass` со слешем и без. Запрос — `/api/products/`.

| Конфиг | Что получит Django |
|---|---|
| `location /api/ { proxy_pass http://127.0.0.1:8000; }` | `/api/products/` |
| `location /api/ { proxy_pass http://127.0.0.1:8000/; }` | `/products/` |
| `location /api/ { proxy_pass http://127.0.0.1:8000/v1/; }` | `/v1/products/` |

## На практике
Задача: в журналах магазина все покупатели — `127.0.0.1`. Посмотреть, что получает Django, исправить заголовки и подключить второй Gunicorn. В учебном проекте есть отладочный адрес `/debug/headers/`: он возвращает часть `request.META`. Вывод — из тренажёра курса.

### Шаг 1. Что видит Django
Запрос через Nginx:
```bash
curl -s http://localhost/debug/headers/
```
Результат:
```
{
  "HTTP_HOST": "127.0.0.1:8000",
  "REMOTE_ADDR": "127.0.0.1",
  "HTTP_X_REAL_IP": null,
  "HTTP_X_FORWARDED_FOR": null,
  "HTTP_X_FORWARDED_PROTO": null,
  "SERVER_PORT": "8000"
}
```
Мы спрашивали `localhost`, а Django получил `127.0.0.1:8000` — адрес из `proxy_pass`. Заголовков `X-*` нет.

### Шаг 2. Подключить proxy_params
Готовый набор заголовков:
```bash
cat /etc/nginx/proxy_params
```
Результат:
```
proxy_set_header Host $http_host;
proxy_set_header X-Real-IP $remote_addr;
proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
proxy_set_header X-Forwarded-Proto $scheme;
```
Добавляем `include proxy_params;` перед `proxy_pass` в `location /`, проверяем и перечитываем конфиг. Запрос с подделанным `X-Forwarded-For`, как от хитрого клиента:
```bash
sudo sed -i 's|        proxy_pass http://127.0.0.1:8000;|        include proxy_params;\n        proxy_pass http://127.0.0.1:8000;|' /etc/nginx/sites-available/shop
sudo nginx -t
sudo systemctl reload nginx
curl -s -H "Host: shop.example" -H "X-Forwarded-For: 203.0.113.7" http://127.0.0.1/debug/headers/
```
Результат:
```
nginx: the configuration file /etc/nginx/nginx.conf syntax is ok
nginx: configuration file /etc/nginx/nginx.conf test is successful
{
  "HTTP_HOST": "shop.example",
  "REMOTE_ADDR": "127.0.0.1",
  "HTTP_X_REAL_IP": "127.0.0.1",
  "HTTP_X_FORWARDED_FOR": "203.0.113.7, 127.0.0.1",
  "HTTP_X_FORWARDED_PROTO": "http",
  "SERVER_PORT": "8000"
}
```
Django видит настоящее имя сайта. В `X-Forwarded-For` первым стоит то, что прислал клиент, — `203.0.113.7` мог написать кто угодно. Настоящий адрес — последний, его дописал Nginx, он же в `X-Real-IP`. В тренажёре клиент и сервер — одна машина, поэтому адрес везде `127.0.0.1`; на настоящем сервере там будет IP покупателя.

### Шаг 3. Два Gunicorn через upstream
На сервере запущен второй Gunicorn на порту 8001 (служба `gunicorn2`). Конфиг магазина:
```nginx
upstream shop_app {
    server 127.0.0.1:8000;
    server 127.0.0.1:8001;
}

server {
    listen 80;
    server_name shop.example localhost;

    location / {
        include proxy_params;
        proxy_pass http://shop_app;
    }
}
```
Какой Gunicorn ответил, видно по `SERVER_PORT`:
```bash
for i in 1 2 3 4; do curl -s http://localhost/debug/headers/ | grep PORT; done
```
Результат:
```
  "SERVER_PORT": "8000"
  "SERVER_PORT": "8001"
  "SERVER_PORT": "8000"
  "SERVER_PORT": "8001"
```
Запросы идут по кругу. В тренажёре — строго через один; у настоящего Nginx свой счётчик у каждого рабочего процесса, поэтому подряд может прийти и 8000, 8000, 8001.

### Шаг 4. Один Gunicorn упал
Останавливаем второй и делаем три запроса:
```bash
sudo systemctl stop gunicorn2
for i in 1 2 3; do curl -s -o /dev/null -w "%{http_code}\n" http://localhost/; done
sudo tail -n 1 /var/log/nginx/error.log
```
Результат:
```
200
200
200
2026/11/29 19:23:43 [error] 1217#1217: *6 connect() failed (111: Connection refused) while connecting to upstream, client: 127.0.0.1, server: shop.example, request: "GET / HTTP/1.1", upstream: "http://127.0.0.1:8001/", host: "localhost"
```
Покупатели ничего не заметили: запрос, попавший на 8001, Nginx повторил на 8000. Ошибка в журнале одна — следующие 10 секунд упавший сервер пропускается. Если остановить и `gunicorn`, будет 502, а в журнале — `no live upstreams while connecting to upstream`.

## Частые ошибки
- **`proxy_pass` без `Host`.** Django получает `Host: 127.0.0.1:8000` и с правильным `ALLOWED_HOSTS` отвечает 400. Лечат заголовком, а не `ALLOWED_HOSTS = ['*']`.
- **Свой `proxy_set_header` в `location` — и пропали остальные.** Заголовки из `server` в такой `location` не наследуются. Повторите `include proxy_params;` в этом блоке.
- **Брать IP из начала `X-Forwarded-For`.** Первое значение присылает клиент — его подделывают, чтобы обойти ограничения по IP. Надёжно то, что дописал ваш Nginx: `X-Real-IP` или последнее значение цепочки.
- **Лишний или забытый слеш в `proxy_pass`.** `http://127.0.0.1:8000/` в `location /api/` срезает `/api/` — Django отвечает 404 на адреса, которые «точно есть» в `urls.py`. И наоборот.
- **Gunicorn на `0.0.0.0`.** К нему можно обратиться в обход Nginx и прислать любые `X-Forwarded-*`. Gunicorn слушает `127.0.0.1` или unix-сокет.

## Итог
**Заголовки**
- Без них Django видит `Host: 127.0.0.1:8000` и `REMOTE_ADDR 127.0.0.1`.
- `include proxy_params;` — `Host`, `X-Real-IP`, `X-Forwarded-For`, `X-Forwarded-Proto`.
- Свой `proxy_set_header` в `location` отменяет все заголовки из `server`.

**proxy_pass**
- Без пути после порта — адрес передаётся как есть; с `/` или `/v1/` — префикс `location` заменяется.

**upstream**
- `upstream имя { server …; server …; }` вне `server`, `proxy_pass http://имя;`.
- По кругу; упавший пропускается, запрос уходит живому; упали все — 502 и `no live upstreams`.

## Вопросы на собеседовании
<details><summary>Зачем передавать заголовки `X-Forwarded-For` и `X-Real-IP`?</summary>

Nginx открывает к приложению своё соединение, поэтому `REMOTE_ADDR` в приложении — адрес Nginx. Чтобы знать IP клиента (журналы, ограничение попыток входа, антифрод), Nginx передаёт его в заголовках: `X-Real-IP` — адрес, подключившийся к Nginx, `X-Forwarded-For` — цепочка всех прокси. Доверять можно только значениям, которые добавил свой прокси: начало цепочки присылает клиент.
</details>

<details><summary>Чем отличается `proxy_pass http://app;` от `proxy_pass http://app/;`?</summary>

Без пути после адреса Nginx передаёт URI запроса без изменений. Если путь указан (даже просто `/`), часть URI, совпавшая с префиксом `location`, заменяется на этот путь: `location /api/` + `proxy_pass http://app/;` превращает `/api/users/` в `/users/`.
</details>

<details><summary>Как обновить Django-приложение за Nginx без простоя?</summary>

Запустить несколько экземпляров приложения и объединить их в `upstream`: Nginx раздаёт запросы по кругу и при отказе одного сервера отдаёт запрос другому. Экземпляры перезапускают по очереди. Ещё Gunicorn умеет мягкий перезапуск рабочих по сигналу `HUP`: старые доделывают запросы, новые уже с новым кодом.
</details>
