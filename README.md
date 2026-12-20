Lingua — одноранговый видеозвонок на PeerJS/WebRTC. Все файлы в одном каталоге. Загрузите содержимое каталога в корень GitHub-репозитория; Vercel развернет статический сайт. Гостевая ссылка сохраняется на устройстве организатора; для ее работы организатор должен быть онлайн. Web Push и TURN пока не реализованы. API-ключи не сохраняются сайтом, iOS Passwords может предлагать автозаполнение. Не публикуйте ключи в GitHub.


Connection revision: retain persistent room link; retry guest DataConnection up to four times, 12-second open timeout, 24-second host handshake timeout; recovery via PeerJS reconnect; 3 public STUN endpoints; PeerJS reliable shim disabled. No TURN relay included. Tested by JS syntax only, not real phones.


## PeerJS connection repair (2026-11-04)
- PeerJS negotiation errors are handled per DataConnection, rather than destroying the host Peer.
- Only one active guest data-channel offer is negotiated at a time, with a 32-second window per attempt.
- PeerJS `peer-unavailable` is treated as transient during guest connection attempts; retry uses the permanent host ID.
- Host refuses duplicate concurrent handshake requests and retains its signaling registration.
- Debug line includes PeerJS error type and a short nonsecret error description.
- A full functional test still requires two real devices; READY deployment alone is not validation.


## ICE diagnostics and TURN preparation (2026-11-05)
- Root cause analysis: in PeerJS 1.5.5 `negotiation-failed` is emitted only when `iceConnectionState` becomes `failed`. SDP offer/answer and candidate exchange work; no candidate pair succeeds. The old screen showed `ICE: checking` because the diagnostic listener ran after the connection had already been removed.
- New debug lines: `CAND L: … | R: … | PAIRS: … | GATHER: …` (candidate type/protocol/address kind for local and remote side, candidate-pair states) and `LAST FAIL (…)` with the snapshot of the last failed attempt. No IP addresses or IDs are displayed.
  - `host/udp/mdns` = address hidden behind a `.local` name; `srflx` = public address found via STUN; `relay` = TURN; `R: none` = no remote candidates arrived.
- TURN: add servers to `TURN_SERVERS` at the top of `app.js`. `&relay=1` in the guest link (or `#relay=1` on the host page) forces relay-only mode to verify the TURN server.
- Host keeps its PeerJS registration after a guest failure or hang-up; the permanent link works again without pressing «Пригласить».
- A newer guest attempt replaces an older unfinished one on the host (previously the second attempt was rejected as a duplicate).
- `peer-unavailable` (host offline / Safari in background) no longer consumes WebRTC attempts; the guest keeps searching for about 4 minutes. The page reconnects to PeerJS when it becomes visible again.
- Reconnect counter fixed; invite link becomes visible when share and clipboard both fail; debug styles moved to `style.css` (CSP blocked inline styles).
- Tested in two Chromium instances with a local PeerJS server: direct connection, host offline then online, no direct route (relay-only without TURN), guest hang-up and rejoin. Not tested on real iPhones.


## Cloudflare TURN (2026-11-05)
- `middleware.js` (Vercel Routing Middleware, root of the project, no `api/` folder) answers `GET /api/turn` with short-lived credentials from Cloudflare Realtime TURN (`generate-ice-servers`). Port 53 URLs are removed, as Cloudflare documents they are blocked by browsers. `package.json` only sets `"type": "module"`, which Vercel requires for middleware without a framework.
- Vercel environment variables (Production and Preview), then redeploy:
  - `CLOUDFLARE_TURN_KEY_ID` — Turn Token ID of the TURN key
  - `CLOUDFLARE_TURN_API_TOKEN` — API token of the TURN key (never commit it)
  - `TURN_TTL_SECONDS` — optional, default 43200 (12 h)
- Both devices fetch credentials before creating the Peer. The host refreshes them every 2 hours (and when the page becomes visible) by updating `peer.options.config`, which PeerJS reads for every new connection.
- If `/api/turn` fails the app continues with STUN only; the debug line shows `TURN: no (<reason>)`, e.g. `not-configured`, `cloudflare-401`, `http-404`.
- The connection label shows `● Соединение через TURN` when the selected candidate pair uses the relay.
- Cross-site requests to `/api/turn` are refused (Sec-Fetch-Site). This blocks other web pages, not scripted clients; Cloudflare usage is visible in its dashboard.
- Tested locally: middleware with mocked Cloudflare responses; two Chromium instances through a local TURN server in relay-only mode; fallback with `/api/turn` missing. Not yet tested against the real Cloudflare API or on iPhones.


## Chat first, separate video window (2026-11-05)
- Accepting the invitation opens only the translated chat (data channel); no camera is requested.
- Video call: camera button to the right of the translation language. It opens a separate full-screen video window and turns the camera on. The other side sees a pulsing camera button and «Собеседник приглашает в видеозвонок → Включить видео». The organiser starts the media call once both windows are open.
- In the video window: microphone, video, voice consent, captions (host), «Чат» (back to the chat, the call continues; a red dot shows new messages) and «Выключить видео» (ends only the video, the chat continues). Video failures never end the chat; the organiser retries the video twice.
- «Завершить разговор» ends the session. On the organiser's side the permanent link stays valid; the organiser's camera is switched off when the guest leaves.
- Debug panel is hidden; «⚙ Настройки» (bottom) → «Показывать диагностику соединения» (remembered on the device). `&relay=1` turns it on automatically.
- API keys: each key has its own login-style form (hidden user name «Gemini API» / «DeepSeek API» + password field with `autocomplete=current-password`), so Safari / the iPhone Passwords app offers saved keys on tap. «Проверить» submits the form into an `about:blank` iframe: Safari sees a real submission and can offer to save; nothing is sent over the network (verified: no requests). The site itself still never stores keys. Manual fallback: Passwords app → «+» → this site, user «Gemini API» or «DeepSeek API», password = key.
- «Получить ключ» next to each key: Gemini → aistudio.google.com/app/apikey, DeepSeek → platform.deepseek.com/api_keys.
- Keys are no longer wiped when a conversation ends (they are re-filled from Passwords anyway).
- New protocol messages on the data channel: `video-ready`, `video-end` (replace `ready`).
- Tested in two Chromium instances (iPhone-sized viewport) with a local PeerJS server: chat-only connect, video invite/accept, minimise during a call, video off with chat continuing, video on again, hang-up and rejoin, debug toggle, key form submit without network requests. The Safari save prompt for keys could not be tested here.


## AI keys on the server (2026-11-06)
- Vercel environment variables: `GEMINI_API_KEY`, `DEEPSEEK_API_KEY` (each optional) and `LINGUA_ACCESS_CODE` (required for the AI routes). Redeploy after adding them.
- `middleware.js` adds `/api/ai/status`, `/api/ai/gemini-token`, `/api/ai/gemini-text`, `/api/ai/deepseek`. They only translate (model and instructions fixed on the server, text ≤ 8000 characters, target must be a language code), so the keys cannot be used as a general proxy. Without a valid `x-lingua-access` header they answer 401; without `LINGUA_ACCESS_CODE` they refuse (503).
- Captions (Gemini Live) still run over a WebSocket directly from the browser to Google, but with a one-use ephemeral token (`/v1beta/auth_tokens`, valid 30 min, must be opened within 1 min) on the `BidiGenerateContentConstrained?access_token=` endpoint. Ephemeral tokens are a Preview feature of the Gemini API.
- Settings → «Ключи на сервере»: the organiser enters the access code once; it is remembered in this browser (localStorage) and can be saved in Passwords. «Забыть» removes it. Keys typed in the fields below take priority over server keys.
- Tested: middleware with mocked Google/DeepSeek (access code, status, token, both translators, validation, cross-site refusal); browser end-to-end with mocked providers: wrong/right code, remembered after reload, caption check via ephemeral token, chat via server DeepSeek and Gemini, no keys in browser requests. Not yet tested against the real Google/DeepSeek APIs.


## Automatic captions (2026-11-18)
- Captions start automatically in both directions as soon as the video call connects: no consent checkbox, no «Включить субтитры» button. The privacy note states that during a video call both voices are sent to Google for captions.
- The organiser has one toggle in the video window: «Выключить субтитры» / «Включить субтитры». Every new video call starts with captions on.
- `prefs.consent` is always `true` (kept in the protocol for compatibility).
- Tested in two Chromium instances with a mocked Gemini Live endpoint and server keys: two caption sessions start without any clicks, toggle off/on, restart after the video is turned off and on again.


## Split bilingual captions and voice-pipeline tuning (2026-11-22)
- Captions are now shown in two columns on every device: the partner's lines on the left, your own on the right. The host relays both directions over the data channel (`speaker:'peer'|'self'`); older messages without the flag default to the partner, so old and new builds interoperate.
- Each column keeps the last 4 lines (was 3). Older lines fade (opacity 1 / .85 / .66 / .48), chips sit on a translucent background (`rgba(10,26,22,.42)`) so the video shows through, caption font is smaller (15px mobile, clamp up to 21px desktop), and the overlay no longer blocks taps on the video.
- Voice request optimization: interim captions are coalesced (one update per 250ms per session, final always flushed at `turnComplete`) instead of sending every transcription token to the DOM/data channel; audio base64 is encoded in 8KB chunks instead of per-byte string concatenation; when the socket backs up, frames are dropped instead of failing the whole session ('slow' is kept only for the transcript-translator queue overflow).
- The PCM worklet now decimates to 16 kHz by averaging the samples in each output period (cheap anti-alias filter) instead of plain decimation, which aliased high frequencies into the speech band.
- JS syntax checked with `node --check`; caption layout/rotation/clear verified in headless Chromium. No real two-device or Gemini API test was run.


## Small video tiles in the chat (2026-11-19)
- The main video window is unchanged (full screen, captions, microphone/video, «Чат», «Выключить видео», captions toggle), opened with the camera button next to the translation language.
- New: a small camera button in the chat heading. It turns the video on/off and shows two small tiles (partner, you) at the top of the chat — no captions there; sound plays through the main video element, the tiles are muted. Tapping the tiles opens the main video window; «Чат» there returns to the chat with tiles. While the tiles are shown the chat fills the visible screen (follows `visualViewport`), so the input stays above the iPhone keyboard.
- Kept from the previous version: guest auto-rejoin (up to 5 times, chat history kept on both sides), the «Код PeerJS: …» message clears after the server connection is restored.
- Tested in two Chromium instances (iPhone-sized): video from the chat button with tiles on both sides, automatic captions running, tile → main window → «Чат», video off via the chat button, the classic main-window path, automatic rejoin.


## Subtitle layout + camera switch patch (2026-11-22)

- In the full video window: partner captions on the left, own captions on the right, independent histories of four utterances each. Oldest lines fade, with a smaller font and more transparent chips. Text is clamped visually to fit small portrait screens; no original transcript is discarded. The browser now reuses caption nodes during live updates.
- Top-right video button switches between front/rear cameras using a new video track and RTCRtpSender.replaceTrack(), retaining the same PeerJS call, audio stream, and translation sessions. Includes camera-busy fallback for iOS and attempts to restore the previous camera on failure. Local preview mirroring is disabled on the rear camera.
- Updated CSS and app.js references carry a version query to bypass stale browser caches when Vercel publishes this ZIP. Both participants should fully reload the page after deployment.
- No changes to translation.js, pcm.js, PeerJS, key management, chat, TURN or server middleware.
- Manual hardware check required on two devices (front/rear switching and captions during actual Gemini translation); these cannot be verified by static tests.


## Auto-expanding subtitle chips (2026-12-21)

- In the full video call, the left/right caption chips now expand vertically to show the entire original phrase and translated text instead of clipping the original to 1 line and the translation to 2 lines.
- Each side still holds up to four recent utterances; older ones remain progressively faded, and caption chips keep their translucent backgrounds.
- If four unusually long utterances cannot fit in the video viewport, each column scrolls independently. The current utterance remains at the bottom as it updates, unless the viewer has scrolled upward to read a previous one.
- Only `style.css`, `app.js`, and `index.html` are modified for this fix. Gemini, PeerJS, chat, video tracks, server routes, and existing camera-switch code remain unchanged.
- All files are included for a direct GitHub replacement; use `Lingua_Subtitles_Camera_Fix_V1_2026-11-22.zip` as the rollback snapshot.


## Qwen ASR / MT для Lingua L3 — патч 2026-12-21 (поверх V2 субтитров)

Добавлены **два независимых режима титров**, соответствующие вариантам Lingua L4:

- **Qwen3 ASR Flash + MT Flash** — распознавание коротких речевых фрагментов через HTTP. VAD режет аудио на реплики, формирует WAV 16 kHz/mono/PCM16. Серверный маршрут `/api/ai/qwen-asr` обращается к `qwen3-asr-flash`; `/api/ai/qwen-mt` переводит на русский, английский или вьетнамский через `qwen-mt-flash`. Оригинал и перевод показываются в прежних двух колонках.
- **Qwen3 ASR Flash Realtime + MT Flash** — аудиофрагменты PCM передаются по защищённому WebSocket `/api/qwen-live` (новая Vercel Node.js Function), оттуда на Qwen-ASR-Realtime. Финальные транскрипции переводятся MT Flash, а субтитры идут через прежний PeerJS data-канал. При недоступности WebSocket используется HTTP-схема ASR Flash.

**Установка.** Распакуйте полный ZIP и загрузите содержимое `Lingua/` в корень `Faust-R/l3` с сохранением каталога `api/`. В проекте L3 на Vercel добавьте только секрет `DASHSCOPE_API_KEY` (API Key Alibaba Cloud Model Studio Singapore), окружение Production. Имеющийся `LINGUA_ACCESS_CODE` не меняйте. Для выделенного домена Alibaba Cloud можно дополнительно задать `DASHSCOPE_WORKSPACE_ID` (не обязательно; без него используется работающий legacy-адрес Singapore `dashscope-intl.aliyuncs.com`). Сохраните изменения и дождитесь нового Production Deploy, затем закройте и повторно откройте приложение на обоих устройствах.

В **Настройки → Титры** выберите Qwen Flash или Qwen Realtime. Кнопка **Проверить Qwen** отправляет короткий тест *только Qwen MT Flash* и проверяет ключ/перевод; работу ASR и WebSocket следует проверять в реальном звонке (RU↔VI). Кнопка **Получить ключ Qwen** открывает консоль Alibaba. Код доступа вводится в прежнем блоке «Ключи на сервере». Никакой API-ключ в исходники, localStorage и приглашение гостю не добавляется.

Новые файлы: `api/qwen-live.js`, зависимость `ws` в `package.json`. Изменены `translation.js`, `middleware.js`, `app.js`, `index.html`, `controls.js`, `key-manager.js`, `style.css`, `README.md`. `vercel.json`, `pcm.js`, PeerJS, чат, двухколоночные расширяемые субтитры, переключение камер и Cloudflare TURN **не изменены**. Прежние режимы Gemini сохранены.

**Тестирование:** синтаксис всех JS проверен через Node. Локальные имитации server routes, аудиокодирования WAV, ASR→MT, Qwen Realtime, доступа по коду и перехода Realtime→Flash прошли. Реального ключа Qwen здесь нет; вызовы Alibaba и WebSocket на Vercel, соединение двух физических устройств требуют ручного теста. Realtime работает при поддержке Vercel WebSocket Functions и Fluid Compute; иначе приложение автоматически переходит на HTTP Flash.

Документация: https://help.aliyun.com/en/model-studio/qwen-asr-api-reference ; https://help.aliyun.com/en/model-studio/qwen-asr-realtime-interaction-process ; https://help.aliyun.com/en/model-studio/machine-translation ; https://vercel.com/docs/functions/websockets
