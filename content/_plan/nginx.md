# Курс: Nginx и деплой — шаг 90

**Контекст:** магазин запускается в продакшене, от пустого сервера до автодеплоя. Ученик ставит Nginx перед Gunicorn, раздаёт статику и фото товаров, подключает HTTPS, кэширует каталог, разбирает аварии (502, 504, 413, бесконечный редирект) и в конце собирает деплой целиком: сервер → compose → HTTPS → CI/CD → бэкапы.
**Тренажёр:** Linux-симулятор (`engine: linux`) — учебный Nginx на сервере магазина (разделы 1–5) и учебный Docker с compose (раздел 6). Задачи — `quiz`, `fix` конфигов и `exercise` в терминале: правишь конфиг в `nano`, `nginx -t`, `reload`, проверяешь `curl`, читаешь логи.
**Опирается на:** Linux (права `www-data`, systemd, `ss`, `curl`, 502 и 403 — уже разобраны там, здесь только ссылки), «Веб и API» (коды ответа, заголовки), Docker (образ магазина, compose со стеком 4.05, реестр).
**Источники:** `DevOps/Nginx/nginx.md` (**NG**), `training_skills/nginx_gunicorn.md` (**DEP**), `training_skills/website_performance_optimization.md` (**PERF**) — отчёт про конкретный сайт: берём идеи, не структуру; `practice/create_to_myportfolio/server_connect.md`, `work_server.md`, `nginx.conf` (**PF**). React-деплой из DEP §9 и WhiteNoise из PERF §2 не берём (только упоминание).

Формат — [docs/content-format.md](../../docs/content-format.md), легенда — [00-overview.md](00-overview.md). В колонке «Задачи» — что можно сделать в тренажёре; **Н1…Н12** — что нужно добавить в учебный Nginx (список внизу).

## 1. Основы ●○○
| # | Тема | Что разбираем | Задачи | Сырьё |
|---|---|---|---|---|
| 01 | Путь запроса | браузер → DNS → Nginx → Gunicorn → Django → БД; веб-сервер и сервер приложений; что из этого уже видели в Linux | quiz; exercise: `curl` через Nginx и напрямую в `127.0.0.1:8000` | 🟡 NG §2 |
| 02 | Nginx и Gunicorn | WSGI, событийная модель Nginx против воркеров Gunicorn, почему не `runserver` | quiz | ✅ NG §1, §6; DEP §6 |
| 03 | Устройство конфигов | `nginx.conf`, `http` → `server` → `location`, `include`, `sites-available` + ссылка в `sites-enabled`, `nginx -t`, `reload` и `restart` (битый конфиг: `reload` падает, сайт работает) | fix; exercise: включить сайт ссылкой, `nginx -t`, `reload` — **Н1** | 🟡 DEP §7 |

## 2. Конфигурация ●●○
| # | Тема | Что разбираем | Задачи | Сырьё |
|---|---|---|---|---|
| 01 | server | `listen`, `server_name`, `default_server`, несколько сайтов, `return 444` для чужих имён | exercise: магазин и промо-сайт на одном сервере, `curl -H Host` — уже есть | 🟡 DEP §7 |
| 02 | location | префикс, `=`, `^~`, `~`/`~*`, порядок выбора, `try_files` | quiz «какой location сработает»; exercise — **Н2** | ❌ |
| 03 | Обратный прокси | `proxy_pass` (со слешем и без), `proxy_set_header Host`, `X-Real-IP`, `X-Forwarded-For`, `X-Forwarded-Proto`, `upstream` | fix; exercise: Django видит IP Nginx → правим заголовки — **Н3** | 🟡 DEP §7, PF |
| 04 | Статика и медиа | `root` и `alias` (слеш в конце — частая ошибка), `collectstatic`, медиа товаров, права `www-data` (ссылка на Linux) | exercise: 404 на CSS после деплоя | 🟡 DEP §10 |
| 05 | Загрузка файлов | `client_max_body_size`, 413, таймауты `proxy_read_timeout` и 504 | exercise: фото товара не загружается — **Н4** | ✅ DEP §12–13 |

## 3. HTTPS и безопасность ●●○
| # | Тема | Что разбираем | Задачи | Сырьё |
|---|---|---|---|---|
| 01 | HTTPS и сертификаты | TLS в двух словах, Let's Encrypt, certbot (`--nginx` и webroot), `/.well-known/acme-challenge`, срок 90 дней, `certbot renew --dry-run` | quiz; exercise: получить сертификат в учебной сети — **Н5** | 🟡 DEP §8, PF §5–7 |
| 02 | Редиректы и заголовки | `return 301 https://$host$request_uri`, `www` → без `www`, HSTS, `add_header`; связка с `SECURE_PROXY_SSL_HEADER` в Django — бесконечный редирект | fix; exercise: `curl -I` видит 301 и `Location` — **Н6** | 🟡 PF `nginx.conf` |
| 03 | Ограничение доступа | `allow`/`deny` для `/admin/`, `limit_req_zone` + `limit_req` (429/503), `server_tokens off`, файрвол `ufw` (80, 443, 22 — подробно, в Linux был квиз) | fix; exercise — **Н7**, **Н8** | ❌ |

## 4. Производительность ●●●
| # | Тема | Что разбираем | Задачи | Сырьё |
|---|---|---|---|---|
| 01 | Сжатие и кэш в браузере | `gzip`, `gzip_types`, `expires`/`Cache-Control` для статики, версии файлов из `collectstatic` (ManifestStaticFilesStorage — упоминание) | exercise: `curl -I --compressed` — **Н9** | 🟡 PERF §2 (идея) |
| 02 | proxy_cache: основы | путь запроса с кэшем и без, `proxy_cache_path`, `proxy_cache_key`, `proxy_cache_valid`, `$upstream_cache_status` (MISS/HIT), исключение `/admin/`, корзины и запросов с cookie сессии | exercise: второй запрос — HIT — **Н10** | ✅ NG §3–4, PERF §5–6 |
| 03 | proxy_cache: устойчивость | `proxy_cache_lock`, `use_stale`, `background_update`, `revalidate`: каталог отвечает, пока Django перезапускается | quiz, fix; exercise: остановить Gunicorn → STALE вместо 502 — **Н10** | ✅ NG §4, PERF |
| 04 | Настройка Gunicorn | `--workers` (2×CPU+1 как отправная точка), `--threads`, `--timeout`, память, `nproc` | quiz; exercise: workers в unit-файле, `ps` (нужен `nproc`) | ✅ PERF §1, DEP §12 |

## 5. Отладка ●●●
| # | Тема | Что разбираем | Задачи | Сырьё |
|---|---|---|---|---|
| 01 | Логи | формат `access.log` (combined), `error.log` и уровни, `tail`, `grep`/`cut`/`sort`/`uniq -c` (курс Linux): топ адресов, все 5xx за час, медленные запросы (`$request_time` в своём `log_format`) | exercise: найти по логу, кто долбит `/admin/login/` — **Н11** | ❌ |
| 02 | Частые аварии | 502 и 403 (повтор из Linux коротко), 504, 404 на статику, 413, бесконечный редирект, `nginx -t` не проходит: причина → диагностика → исправление | exercise: пять аварий магазина, по одной на упражнение | ✅ DEP §13 |

## 6. Деплой целиком ●●●
Сводит вместе Linux, Git, Docker и Nginx: путь «пустой сервер → магазин по HTTPS → обновляется сам». Тренажёр — учебный Docker с compose (Nginx в контейнере, как в Docker 4.05); SSH в тренажёре — только теория.
| # | Тема | Что разбираем | Задачи | Сырьё |
|---|---|---|---|---|
| 01 | Подготовка сервера | пользователь вместо root, `sudo`, вход по ключу, `PasswordAuthentication no`, `ufw`, установка Docker | quiz, fix (`sshd_config`) | ✅ PF §2–3 |
| 02 | Настройки продакшена | `.env` на сервере, `DEBUG=False`, `ALLOWED_HOSTS`, `CSRF_TRUSTED_ORIGINS`, `SECRET_KEY`, `manage.py check --deploy` | fix; quiz | 🟡 DEP §5 |
| 03 | Запуск стека | `compose.production.yaml`: образы из реестра (не `build`), Nginx с конфигом и томами статики, первый запуск, миграции и `collectstatic` шагами | exercise в учебном Docker | ✅ PF §3–4, `work_server.md` |
| 04 | HTTPS в контейнерах | certbot в контейнере с webroot, тома `certbot/conf` и `www`, переключение на HTTPS-конфиг, обновление по cron + `nginx -s reload` | fix, quiz; exercise — **Н12** (если сделаем) | ✅ PF §5–7 |
| 05 | Обновление и откат | `pull` → `migrate` → `up -d`; теги версий вместо `latest`, откат на прошлый тег, миграции, которые не дают откатиться | exercise: выкатить 1.5.0 и откатить на 1.4.2 (реестр уже есть) | 🟡 `work_server.md` |
| 06 | CI/CD | GitHub Actions: тесты → сборка образа → push → деплой по SSH; секреты репозитория; ключ только для деплоя | fix workflow; quiz | ✅ PF §8 |
| 07 | Бэкапы и мониторинг | `pg_dump` из контейнера по cron, хранение вне сервера, **проверка восстановления**; healthcheck, уведомления о падении (бот, как у деплоев сайта) | exercise: дамп, удалить таблицу, восстановить — **Н12** | 🟡 PF §9 |

## Итог
6 разделов, 24 темы (как в прежнем плане; добавлены `return`/`try_files`, `upstream`, 504, `ufw`, откат и проверка восстановления). Сильные стороны источников — кэш, ошибки деплоя и практика проекта портфолио. Пишем с нуля: выбор `location`, ограничение доступа, сжатие, логи, бэкапы.
⚠️ Курс «Django» во втором этапе — настройки продакшена (`DEBUG`, `ALLOWED_HOSTS`, `SECURE_PROXY_SSL_HEADER`, `collectstatic`) объясняем внутри уроков коротко.
⚠️ В конспектах: certbot в PF запускается с `--email` реального человека и доменом автора — в уроках учебные `shop.example` и `admin@shop.example`; `latest` в compose PF — показываем как подводный камень.

## Что нужно от тренажёра (просьба «Разработке» после «ок» на план)
Учебный Nginx — тот, что уже есть в Linux-симуляторе (сайты, `server_name`, `root`/`alias`, `proxy_pass`, журналы). Добавить:
- **Н1.** `nginx -t` (и `sudo nginx -t`): «syntax is ok / test is successful» и настоящие ошибки с файлом и строкой — `unknown directive`, `unexpected "}"`, `directive "…" is not terminated by ";"`, `invalid number of arguments`, `duplicate location`, `host not found in upstream`; `nginx -s reload`; `nginx -T`. Те же ошибки — в `systemctl reload/status`.
- **Н2.** `location` с `=`, `^~`, `~`, `~*` и порядок выбора, как у nginx; `try_files $uri $uri/ =404` и `… /index.html`; `index`.
- **Н3.** `proxy_set_header` — что видит приложение: учебный Django/Gunicorn отдаёт по адресу вроде `/debug/headers/` полученные `Host`, `X-Real-IP`, `X-Forwarded-For`, `X-Forwarded-Proto` и `REMOTE_ADDR`; `upstream` с несколькими `server`; `proxy_pass` со слешем в конце и без (замена префикса).
- **Н4.** `client_max_body_size` и 413 (`curl -F file=@photo.jpg` или `--data-binary @файл` по размеру файла; запись в `error.log` «client intended to send too large body»); `proxy_read_timeout` и 504 для медленного адреса приложения (в учебном Gunicorn — адрес, который «думает» N секунд).
- **Н5.** HTTPS в учебной сети: `listen 443 ssl`, `ssl_certificate*`; `curl https://…` (без сертификата — настоящая ошибка curl); учебный `certbot` (`certonly --webroot`, `--nginx`, `certificates`, `renew --dry-run`) — выдаёт файлы в `/etc/letsencrypt/live/shop.example/`, проверяет, что `/.well-known/acme-challenge/` отдаётся по HTTP.
- **Н6.** `return 301|302|444 …` с `$host`, `$request_uri`, `$scheme`; `add_header` (и `always`); `curl -I`/`-L` по цепочке, `--max-redirs` и «Maximum (50) redirects followed» для бесконечного редиректа.
- **Н7.** `allow`/`deny` (403 и запись в `error.log` «access forbidden by rule»), `limit_req_zone`/`limit_req` (`burst`, `nodelay`, `limit_req_status`) — серия запросов `for` в терминале получает 503/429.
- **Н8.** `ufw` (`status [verbose]`, `allow 22/tcp|OpenSSH|'Nginx Full'`, `deny`, `delete`, `enable` с вопросом, `default deny incoming`) — только состояние и вывод, без настоящей сети снаружи.
- **Н9.** `gzip on`, `gzip_types`, `gzip_min_length`: `curl -I --compressed` → `Content-Encoding: gzip`; `expires 30d` → `Cache-Control: max-age=…` и `Expires`.
- **Н10.** `proxy_cache_path`, `proxy_cache`, `proxy_cache_key`, `proxy_cache_valid`, `proxy_cache_bypass`/`proxy_no_cache` (cookie `sessionid`), `proxy_cache_use_stale`, `proxy_cache_lock`, `proxy_cache_background_update`; переменная `$upstream_cache_status` в `add_header` — MISS/HIT/EXPIRED/STALE/BYPASS; время для `valid` — по часам симулятора (`setup.now` уже есть).
- **Н11.** `log_format` со своими полями (`$request_time`, `$upstream_response_time`, `$upstream_cache_status`) и `access_log … имя`; строки `access.log` в формате combined; в `setup` — готовый журнал на несколько сотен строк (файлом).
- **Н12.** Для раздела 6: в учебном Docker — `pg_dump`/`pg_restore` и `psql < файл` в контейнере postgres (PGlite), certbot как образ `certbot/certbot` с томами (если это недорого — иначе 6.04 оставляем quiz/fix).
Порядок: Н1, Н2, Н4, Н6 — нужны уже разделам 1–2 и аварии; Н3, Н5, Н7–Н11 — по мере разделов; Н12 — к разделу 6.
