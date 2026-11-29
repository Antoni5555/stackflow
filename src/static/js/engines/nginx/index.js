// Учебный nginx для Linux-симулятора. Подключается лениво (engines/linux/nginx-loader.js):
// на странице с nginx в setup, перед строкой со словом nginx или когда nginx установлен.
// Регистрирует команду nginx и движок, к которому обращаются systemd (system.js) и curl.

import { COMMANDS } from '../linux/commands.js';
import { setNginxEngine } from '../linux/nginx-engine.js';
import { nginx } from './cli.js';
import { check, hostRespond, listenOf, stamp } from './host.js';

COMMANDS.nginx = nginx;

setNginxEngine({ check, respond: hostRespond, listenOf, stamp });
