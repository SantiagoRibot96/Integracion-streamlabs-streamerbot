const puppeteer = require('puppeteer');
const fs        = require('fs');

const ALERT_BOX_URL = 'https://streamlabs.com/alert-box/v3/EE30651144E8530B510F7178E472780726F43437165A0FC2CB0288F1BD9252890D4378A65E2363087772C397E191D284E5DCDA7E2A623CDC17C0C1605C2FFA22ECC6AEDA8B6945A76609B05FACC443B6FCBB08607F719418141AF86D104A5ABBE97742D3941AC00F27B9DF023B17777639730148F560036E29756F3696';
const LOG_FILE      = 'donations.jsonl';

const STREAMERBOT_URL         = 'http://localhost:7474/DoAction';
const STREAMERBOT_ACTION_NAME = '2- Acciones';
const STREAMERBOT_ACTION_ID   = '';  // pegar aquí el ID: clic derecho en la acción → Copy Action ID

function getAlertName(alert) {
  const src = alert.imageWrap?.media?.videos?.[0]?.currentSrc
           || alert.imageWrap?.media?.videos?.[0]?.src
           || alert.imageWrap?.media?.images?.[0]?.src;
  if (!src) return null;
  const match = src.match(/\/library\/([^/?#]+?)(?:\.\w+)?(?:[?#].*)?$/);
  return match ? match[1] : null;
}

async function sendToStreamerbot(alert) {
  const alertName = getAlertName(alert);

  const amountStr = alert.tokens?.amount ?? '';
  const amountMatch = amountStr.match(/^([^\d]*)([\d.,]+)/);
  const donanteMoneda = amountMatch?.[1]?.trim() || '';
  const donanteMonto  = amountMatch?.[2] || amountStr;

  const visualUrl = alert.imageWrap?.media?.videos?.[0]?.currentSrc
                 || alert.imageWrap?.media?.videos?.[0]?.src
                 || alert.imageWrap?.media?.images?.[0]?.src
                 || null;

  const payload = {
    action: {
      ...(STREAMERBOT_ACTION_ID   ? { id:   STREAMERBOT_ACTION_ID   } : {}),
      ...(STREAMERBOT_ACTION_NAME ? { name: STREAMERBOT_ACTION_NAME } : {}),
    },
    args: {
      alertName:      alertName             ?? '',
      donanteName:    alert.tokens?.name    ?? '',
      donanteMonto:   donanteMonto,
      donanteMoneda:  donanteMoneda,
      donanteTexto:   alert.message         ?? '',
      mediaVisualUrl: visualUrl             ?? '',
      mediaAudioUrl:  alert.audioUrl        ?? '',
      timestamp:      alert.timestamp,
      rawJson:        JSON.stringify(alert),
    },
  };

  try {
    const res = await fetch(STREAMERBOT_URL, {
      method:  'POST',
      headers: { 'Content-Type': 'application/json' },
      body:    JSON.stringify(payload),
    });
    if (!res.ok) console.warn(`[STREAMERBOT] HTTP ${res.status}`);
    else         console.log(`[STREAMERBOT] ✅ Enviado: ${alertName} — ${alert.tokens?.name}`);
  } catch (err) {
    console.warn('[STREAMERBOT] ⚠️ No se pudo conectar:', err.message);
  }
}

async function main() {

  // ── Buffer de audio — vive en Node, accesible via exposeFunction ───
  const audioBuffer = { audioUrl: null, tts: null, boombox: null, webAudio: null, lastUpdate: 0 };

  const browser = await puppeteer.launch({
    headless: 'new',
    devtools: false,
    args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'],
    
  });

  const page = await browser.newPage();
  page.on('console', msg => console.log('[WIDGET LOG]', msg.type(), ' - ', msg.text()));

  // reportAudio: el browser escribe en el buffer de Node
  await page.exposeFunction('reportAudio', (type, data) => {
    audioBuffer.lastUpdate = Date.now();
    if (type === 'url')      audioBuffer.audioUrl = data;
    if (type === 'tts')      audioBuffer.tts      = data;
    if (type === 'boombox')  audioBuffer.boombox  = data;
    if (type === 'webAudio') audioBuffer.webAudio = data;
    console.log(`[AUDIO:${type.toUpperCase()}]`, typeof data === 'string' ? data : JSON.stringify(data));
  });

  // getAudioBuffer: el iframe lo llama desde flush() para leer el buffer
  await page.exposeFunction('getAudioBuffer', () => ({ ...audioBuffer }));

  await page.goto(ALERT_BOX_URL, { waitUntil: 'networkidle2', timeout: 30000 });
  console.log('✅ Widget cargado');

  await page.waitForSelector('#sl_frame', { timeout: 10000 });
  const frameContent = await (await page.$('#sl_frame')).contentFrame();
  if (!frameContent) { console.error('❌ iframe inaccesible'); return; }

  // Monitoreo de red via CDP — captura audio/video de todos los frames sin depender del contexto JS del iframe
  const cdp = await page.target().createCDPSession();
  await cdp.send('Network.enable');

  const pendingMedia     = new Map();
  const pendingDonations = [];

  cdp.on('Network.requestWillBeSent', ({ requestId, request, type }) => {
    if (type === 'Media') pendingMedia.set(requestId, request.url);
    if (type === 'Document' && /youtube\.com\/embed|youtu\.be/.test(request.url)) {
      audioBuffer.boombox    = request.url;
      audioBuffer.lastUpdate = Date.now();
      console.log('[AUDIO:BOOMBOX]', request.url);
      for (const d of pendingDonations) if (!d.boombox) d.boombox = request.url;
    }
  });

  cdp.on('Network.responseReceived', ({ requestId, response }) => {
    if (!pendingMedia.has(requestId)) return;
    const url = pendingMedia.get(requestId);
    pendingMedia.delete(requestId);
    const mime = response.mimeType || '';
    if (mime.startsWith('audio/')) {
      audioBuffer.audioUrl   = url;
      audioBuffer.lastUpdate = Date.now();
      console.log('[AUDIO:URL]', url);
      for (const d of pendingDonations) if (!d.audioUrl) d.audioUrl = url;
    }
  });

  // Hook TTS — única señal que no genera tráfico de red
  await frameContent.evaluate(() => {
    const origSpeak = window.speechSynthesis?.speak?.bind(window.speechSynthesis);
    if (origSpeak) {
      window.speechSynthesis.speak = function(utt) {
        window.reportAudio('tts', {
          text:   utt.text,
          lang:   utt.lang,
          rate:   utt.rate,
          pitch:  utt.pitch,
          volume: utt.volume,
          voice:  utt.voice?.name || null,
        });
        return origSpeak(utt);
      };
    }
    console.log('[AUDIO HOOKS] Hook TTS listo ✅');
  });

  console.log('✅ Escuchando donaciones...\n');

  // onDonation — recibe el objeto final ya ensamblado
  await page.exposeFunction('onDonation', (alert) => {

    if (alert.id === 'alert-text-wrap') {
      if (alert.text)    console.log(` [DONATION] texto     : ${alert.text.substring(0, 120)}`);
      if (alert.tokens)  console.log(` [DONATION] tokens    : ${JSON.stringify(alert.tokens)}`);
      if (alert.subtype) console.log(` [DONATION] subtipo   : ${alert.subtype}`);
      if (alert.media?.images?.length) console.log(` [DONATION] imágenes  : ${JSON.stringify(alert.media.images)}`);
      if (alert.media?.videos?.length) console.log(` [DONATION] videos    : ${JSON.stringify(alert.media.videos)}`);
      console.log(` [DONATION] hora      : ${alert.timestamp}`);
    }

    // Esperar hasta 1.2 s para que CDP adjunte el audio antes de escribir en disco
    pendingDonations.push(alert);
    setTimeout(() => {
      const idx = pendingDonations.indexOf(alert);
      if (idx !== -1) pendingDonations.splice(idx, 1);

      if (alert.audioUrl) console.log(` [DONATION] audioUrl  : ${alert.audioUrl}`);
      if (alert.tts)      console.log(` [DONATION] tts       : ${JSON.stringify(alert.tts)}`);
      if (alert.boombox)  console.log(` [DONATION] boombox   : ${alert.boombox}`);

      fs.appendFileSync(LOG_FILE, JSON.stringify(alert) + '\n');

      sendToStreamerbot(alert);
    }, 1200);
  });

  // observer dentro del iframe
  await frameContent.evaluate(() => {
    const pending = {};
    const timers  = {};
    const seen    = new Set();

    async function flush(ts) {
      const data = pending[ts];
      if (!data) return;
      delete pending[ts];
      delete timers[ts];
      if (!data.id) return;

      // Adjuntar audio desde Node via getAudioBuffer
      try {
        const audio = await window.getAudioBuffer();
        const isRecent = (Date.now() - audio.lastUpdate) < 1000;
        if (isRecent) {
          data.audioUrl = audio.audioUrl || null;
          data.tts      = audio.tts      || null;
          data.boombox  = audio.boombox  || null;
          data.webAudio = audio.webAudio || null;
        }
      } catch(e) {}

      window.onDonation(data);
    }

    function serializeNode(node) {
      if (node.nodeType !== 1) return null;

      const attributes = {};
      for (const attr of node.attributes) attributes[attr.name] = attr.value;

      const computed = window.getComputedStyle(node);
      const styles = {
        display:         computed.display,
        visibility:      computed.visibility,
        opacity:         computed.opacity,
        animationName:   computed.animationName,
        backgroundImage: computed.backgroundImage,
        fontFamily:      computed.fontFamily,
        color:           computed.color,
      };

      const media = {
        images:  [...node.querySelectorAll('img')]
                  .map(el => ({ src: el.src, alt: el.alt })),
        videos:  [...node.querySelectorAll('video')]
                  .map(el => ({ src: el.getAttribute('src'), currentSrc: el.currentSrc })),
        audio:   [...node.querySelectorAll('audio')]
                  .map(el => ({ src: el.src })),
      };

      const text = node.textContent
        .split('\n').map(l => l.trim())
        .filter(l => l && !l.includes('BESbswy'))
        .join(' | ');

      const tokens = {};
      node.querySelectorAll('[data-token]').forEach(el => {
        const key     = el.getAttribute('data-token');
        const letters = [...el.querySelectorAll('.animated-letter')]
          .map(l => l.textContent).join('');
        tokens[key] = letters || el.textContent.trim();
      });

      // Detectar subtipo si hay tokens
      const keys = Object.keys(tokens);
      let subtype = null;
      if (keys.length > 0) {
        if (keys.includes('amount')) {
          subtype = text.includes('Super Chat') ? 'superchat' : 'donation';
        } else if (keys.includes('months')) {
          subtype = text.includes('miembro') || text.includes('member') ? 'yt_membership'
                  : text.includes('prime') ? 'prime' : 'resub';
        } else if (keys.includes('viewers')) subtype = 'raid';
        else if (keys.includes('count'))     subtype = 'cheer';
        else if (keys.length === 1 && keys[0] === 'name') subtype = 'follow';
      }

      // Mensaje del usuario
      const message = node.querySelector('#alert-user-message')?.textContent?.trim() || null;

      return {
        id:         node.id       || null,
        classes:    node.className || null,
        attributes,
        styles,
        text,
        tokens:     keys.length > 0 ? tokens : null,  // null si no hay tokens
        subtype,
        message,
        media,
        timestamp:  new Date().toISOString(),
      };
    }

    const observer = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        mutation.addedNodes.forEach(node => {
          if (node.nodeType !== 1) return;
          if (node.id !== 'alert-image-wrap' && node.id !== 'alert-text-wrap') return;

          const fingerprint = node.id + (node.textContent?.substring(0, 40) || '');
          if (seen.has(fingerprint)) return;
          seen.add(fingerprint);
          setTimeout(() => seen.delete(fingerprint), 10000);

          setTimeout(() => {
            const ts = Math.round(Date.now() / 300) * 300;
            if (!pending[ts]) pending[ts] = { timestamp: new Date().toISOString() };

            const serialized = serializeNode(node);
            if (!serialized) return;

            if (node.id === 'alert-image-wrap') {
              pending[ts].id         = serialized.id;
              pending[ts].imageWrap  = {
                classes:   serialized.classes,
                styles:    serialized.styles,
                media:     serialized.media,   // acá vive el video/gif
              };
            }

            if (node.id === 'alert-text-wrap') {
              pending[ts].id        = serialized.id;
              pending[ts].textWrap  = {
                classes:  serialized.classes,
                styles:   serialized.styles,
                text:     serialized.text,
                tokens:   serialized.tokens,
                subtype:  serialized.subtype,
                message:  serialized.message,
                media:    serialized.media,
              };

              pending[ts].text    = serialized.text;
              pending[ts].tokens  = serialized.tokens;
              pending[ts].subtype = serialized.subtype;
              pending[ts].message = serialized.message;
            }

            clearTimeout(timers[ts]);
            timers[ts] = setTimeout(() => flush(ts), 300);
          }, 150);
        });
      }
    });

    observer.observe(document.body, { childList: true, subtree: true });
    console.log('[OBSERVER] Observer activo ✅');
  });

  await new Promise(() => {});
}

main().catch(console.error);