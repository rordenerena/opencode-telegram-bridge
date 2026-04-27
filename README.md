# telegram-bridge

Bridge local para conectar sesiones de OpenCode con un grupo privado de Telegram usando:

- un `topic` por proyecto
- un mensaje ancla por sesion
- replies de Telegram para volver a la sesion correcta
- reenvio del texto exacto del asistente, sin resumen ni reformatting

## Que resuelve

Si tienes varios proyectos y varias terminales de OpenCode abiertas a la vez, una DM unica de Telegram se vuelve caotica.

Este proyecto separa el flujo asi:

- `1 topic por proyecto`
- `1 sesion por hilo de replies`
- el bot reenvia cada respuesta cerrada del asistente como reply al mensaje ancla de esa sesion

Tu respondes en Telegram haciendo `reply` al mensaje de la sesion que quieres continuar, y el bridge reinyecta ese texto en la sesion correcta de OpenCode.

## Arquitectura

El proyecto tiene dos piezas:

1. `Daemon local unico`
- Es el unico proceso que hace `getUpdates` contra Telegram.
- Gestiona topics, mensajes, estado persistente y replies.

2. `Plugin fino de OpenCode`
- Vive en `~/.config/opencode/plugins/telegram-bridge.js`
- Escucha `session.idle`
- Extrae el ultimo mensaje final del asistente
- Lo envia al daemon local
- Hace polling local de la bandeja de entrada del daemon como fallback
- Reinyecta los replies de Telegram dentro de la sesion correcta usando las APIs locales de OpenCode

Cuando el daemon conoce un `serverUrl` valido de OpenCode, intenta reinyectar el reply directamente. Si esa via no esta disponible, deja el mensaje en cola para que el plugin lo recoja por polling.

Esto evita el problema de tener varias instancias de OpenCode compitiendo entre si por los updates del mismo bot de Telegram.

## Requisitos

- Node.js `>= 20`
- OpenCode instalado y funcionando
- Un bot de Telegram creado con `@BotFather`
- Un grupo privado de Telegram con:
  - topics activados
  - el bot dentro del grupo
  - el bot como admin
  - permiso `can_manage_topics`

## Instalacion

Clona el repo donde quieras tenerlo:

```bash
git clone <tu-url> telegram-bridge
cd telegram-bridge
bash ./scripts/install.sh
```

Eso hace lo siguiente:

- crea `~/.config/telegram-bridge/config.json` si no existe
- enlaza el plugin en `~/.config/opencode/plugins/telegram-bridge.js`
- enlaza el CLI en `~/.local/bin/telegram-bridge`
- genera un service file de systemd user en `~/.config/systemd/user/telegram-bridge.service`

## Configuracion

Edita:

```text
~/.config/telegram-bridge/config.json
```

Ejemplo:

```json
{
  "daemon": {
    "host": "127.0.0.1",
    "port": 4317,
    "pollingTimeoutSeconds": 25,
    "statePath": "~/.local/state/telegram-bridge/state.json",
    "logLevel": "info"
  },
  "telegram": {
    "botToken": "123456:ABC...",
    "chatId": "-1001234567890",
    "allowedUserIds": ["123456789"],
    "topicPrefix": "",
    "autoCreateTopics": true
  },
  "routing": {
    "requireReplyWhenMultipleSessions": true,
    "acceptBareMessagesWhenSingleSession": true,
    "activeSessionWindowMinutes": 720,
    "sessionAnchorTemplate": "Sesion abierta | proyecto: {project} | sesion: {session}"
  }
}
```

### Como sacar `chatId` y `allowedUserId`

1. Mete el bot en tu grupo privado.
2. Envia un mensaje al grupo, por ejemplo:

```text
/start@tu_bot
```

3. Ejecuta:

```bash
telegram-bridge discover-chat
```

Veras algo parecido a esto:

```text
- chat_id=-1001234567890 type=supergroup title=Mi Grupo
  sender_id=123456789
  last_text="/start@tu_bot"
```

Usa:

- `chat_id` como `telegram.chatId`
- `sender_id` como `telegram.allowedUserIds[0]`

Si queres permitir mas de una cuenta de Telegram para responder, usa `telegram.allowedUserIds`. El campo legacy `telegram.allowedUserId` sigue siendo aceptado por compatibilidad.

## Activacion

1. Instala el bridge con `bash ./scripts/install.sh`
2. Configura `~/.config/telegram-bridge/config.json`
3. Verifica con `telegram-bridge doctor`
4. Activa el daemon:

```bash
systemctl --user daemon-reload
systemctl --user enable --now telegram-bridge
systemctl --user status telegram-bridge
```

Si estas en WSL sin `systemd --user`, usa el arranque manual:

```bash
telegram-bridge daemon
```

5. Reinicia cualquier sesion de OpenCode que ya estuviera abierta antes de instalar o actualizar el plugin.

Sin ese reinicio, OpenCode seguira usando la version anterior del plugin en memoria.

## Verificacion

```bash
telegram-bridge doctor
```

Debe confirmar:

- bot accesible
- grupo correcto
- `is_forum=true`
- bot admin
- `can_manage_topics=true`

## Arranque

### Manual

```bash
telegram-bridge daemon
```

### Con systemd user

```bash
systemctl --user daemon-reload
systemctl --user enable --now telegram-bridge
systemctl --user status telegram-bridge
```

Si usas `nvm`, no hace falta tocar nada: `scripts/run-daemon.sh` intenta resolver `node` desde `PATH` y, si no lo encuentra, carga `~/.nvm/nvm.sh` automaticamente antes de arrancar el daemon.

## Uso diario

1. Abres OpenCode en uno o varios proyectos.
2. Cuando una sesion termina una respuesta, el plugin la manda al daemon.
3. El daemon:
   - crea topic del proyecto si no existe
   - crea mensaje ancla de la sesion si no existe
   - envia la respuesta exacta como reply al ancla
   - intenta reinyectar replies de Telegram directo en OpenCode
   - si no puede, los guarda en una cola por sesion
4. Tu respondes en Telegram haciendo `reply` a ese mensaje o a cualquier chunk de esa sesion.
5. El plugin de OpenCode recoge esa cola y reinyecta tu texto en la sesion correcta.

## Notas de fidelidad

- El bridge envia el `texto literal exacto` del asistente.
- No resume.
- No convierte Markdown a HTML/Telegram.
- No usa `parse_mode`.
- Si una respuesta supera el limite de Telegram, la divide en chunks manteniendo el texto exacto.

## Rutas y archivos importantes

- Config: `~/.config/telegram-bridge/config.json`
- Estado: `~/.local/state/telegram-bridge/state.json`
- Plugin OpenCode: `~/.config/opencode/plugins/telegram-bridge.js`
- CLI: `~/.local/bin/telegram-bridge`

## Comandos utiles

```bash
telegram-bridge config-path
telegram-bridge discover-chat
telegram-bridge doctor
telegram-bridge daemon
```

## Desinstalar

```bash
bash ./scripts/uninstall.sh
```

Eso elimina los symlinks instalados, pero deja intactos tu config y tu estado.

## Limitaciones conocidas

- El plugin necesita que la sesion de OpenCode siga existiendo para reinyectar replies.
- El modelo esta optimizado para replies; no para mensajes sueltos en el topic.

## Autorecuperacion

- Si borras manualmente un topic de proyecto, el bridge intentara recrearlo en la siguiente respuesta saliente del asistente para ese proyecto.
- Si borras el mensaje ancla de una sesion, el bridge intentara recrearlo automaticamente en la siguiente respuesta saliente de esa sesion.
- Si en un topic hay varias sesiones activas, sigue siendo recomendable responder con `reply` al mensaje de la sesion exacta que quieras continuar.

## Desarrollo local

Comprobacion rapida de sintaxis:

```bash
npm run check
```
