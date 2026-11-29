// Движок учебного nginx (engines/nginx) для systemd (system.js) и curl (network.js).
// Модуль nginx грузится лениво (nginx-loader.js) и сам регистрируется здесь — поэтому у
// этого файла нет импортов и нет кольца system.js → nginx → system.js.

let engine = null;

/** Движок nginx; не загружен — ошибка тренажёра (страница должна была вызвать loadNginx). */
export function nginxEngine() {
  if (!engine) throw new Error('учебный nginx не загружен (engines/linux/nginx-loader.js)');
  return engine;
}

export function setNginxEngine(api) {
  engine = api;
}

export const nginxLoaded = () => engine !== null;
