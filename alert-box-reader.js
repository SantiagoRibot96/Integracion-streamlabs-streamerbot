const puppeteer = require('puppeteer-extra');
const StealthPlugin = require('puppeteer-extra-plugin-stealth');
puppeteer.use(StealthPlugin());

const ALERT_BOX_URL = 'https://streamlabs.com/alert-box/v3/EE30651144E8530B510F7178E472780726F43437165A0FC2CB0288F1BD9252890D4378A65E2363087772C397E191D284E5DCDA7E2A623CDC17C0C1605C2FFA22ECC6AEDA8B6945A76609B05FACC443B6FCBB08607F719418141AF86D104A5ABBE97742D3941AC00F27B9DF023B17777639730148F560036E29756F3696';

async function main() {
  const browser = await puppeteer.launch({
    headless: false,          // false = ver Chromium
    devtools: true,           // abre DevTools automáticamente
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--autoplay-policy=no-user-gesture-required', // permite audio
    ],
  });

  const page = await browser.newPage();

  // ─── 1. INTERCEPTAR REQUESTS (ver qué APIs llama) ───────────────────
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    const url = req.url();
    if (url.includes('socket.io') || url.includes('api.streamlabs')) {
      console.log('[REQUEST]', req.method(), url);
    }
    req.continue();
  });

  // ─── 2. ESCUCHAR CONSOLE LOGS DEL WIDGET ────────────────────────────
  page.on('console', (msg) => {
    console.log('[WIDGET LOG]', msg.type(), msg.text());
  });

  // ─── 3. NAVEGAR AL WIDGET ───────────────────────────────────────────
  await page.goto(ALERT_BOX_URL, {
    waitUntil: 'networkidle2',
    timeout: 30000,
  });

  console.log('✅ Widget cargado');

  // ─── 4. LEER EL DOM ─────────────────────────────────────────────────
  const domInfo = await page.evaluate(() => {
    return {
      // Variables globales expuestas por el widget
      windowKeys: Object.keys(window).filter(k =>
        k.toLowerCase().includes('streamlabs') ||
        k.toLowerCase().includes('alert') ||
        k.toLowerCase().includes('widget') ||
        k.toLowerCase().includes('socket')
      ),

      // Elementos del DOM relevantes
      bodyHTML: document.body.innerHTML.substring(0, 500), // preview
      scripts: [...document.querySelectorAll('script[src]')]
        .map(s => s.src),

      // Intentar leer config si está expuesta
      config: window.widgetConfig || window.alertConfig || window.config || null,
    };
  });

  console.log('\n[DOM INFO]');
  console.log('Variables globales encontradas:', domInfo.windowKeys);
  console.log('Scripts cargados:', domInfo.scripts);
  console.log('Config encontrada:', domInfo.config);

  // ─── 5. INTERCEPTAR SOCKET.IO ───────────────────────────────────────
  // Esperar a que Socket.IO esté disponible e interceptar eventos
  await page.waitForFunction(() => typeof window.io !== 'undefined' || typeof window.socket !== 'undefined', {
    timeout: 15000,
  }).catch(() => console.log('⚠️  Socket.IO no encontrado en window global'));

  await page.evaluate(() => {
    // Hook en Socket.IO — intercepta TODOS los eventos entrantes
    const originalEmit = EventTarget.prototype.dispatchEvent;
    EventTarget.prototype.dispatchEvent = function(event) {
      if (event.type.includes('alert') || event.type.includes('streamlabs')) {
        console.log('[EVENT INTERCEPTADO]', event.type, JSON.stringify(event.detail));
      }
      return originalEmit.call(this, event);
    };

    // Si el socket está expuesto globalmente
    if (window.socket) {
      const originalOn = window.socket.on.bind(window.socket);
      window.socket.on = (event, callback) => {
        return originalOn(event, (data) => {
          console.log('[SOCKET EVENT]', event, JSON.stringify(data));
          callback(data);
        });
      };
      console.log('[HOOK] Socket.IO interceptado');
    }
  });

  // ─── 6. INYECTAR UNA ALERTA DE PRUEBA ───────────────────────────────
  // Streamlabs expone una función para test alerts
  await page.waitForTimeout(3000); // dar tiempo al widget de inicializarse

  const testAlertResult = await page.evaluate(() => {
    // Método 1: función global directa (común en versiones antiguas)
    if (typeof window.testAlert === 'function') {
      window.testAlert();
      return 'testAlert() ejecutado';
    }

    // Método 2: disparar evento customizado
    const event = new CustomEvent('alert.test', {
      detail: {
        type: 'donation',
        message: 'Test desde Puppeteer!',
        amount: 100,
        name: 'PuppeteerBot',
      }
    });
    document.dispatchEvent(event);
    return 'CustomEvent disparado';
  });

  console.log('[TEST ALERT]', testAlertResult);

  // ─── 7. MODIFICAR ESTILOS EN TIEMPO REAL ────────────────────────────
  await page.evaluate(() => {
    // Cambiar colores del widget
    const style = document.createElement('style');
    style.textContent = `
      /* Override estilos del alert box */
      :root {
        --alert-color: #ff6b6b !important;
        --font-size: 48px !important;
      }
      .alert-text, .alert_text {
        color: red !important;
        font-size: 48px !important;
      }
    `;
    document.head.appendChild(style);
    console.log('[STYLES] CSS inyectado');
  });

  // ─── 8. TOMAR SCREENSHOT ────────────────────────────────────────────
  await page.screenshot({ path: 'alert-box-snapshot.png', fullPage: true });
  console.log('📸 Screenshot guardado: alert-box-snapshot.png');

  // ─── 9. ESCUCHAR EVENTOS CONTINUAMENTE ──────────────────────────────
  // Exponer una función de Node.js al contexto del browser
  await page.exposeFunction('onAlertEvent', (eventName, data) => {
    console.log(`\n🔔 [ALERTA RECIBIDA] ${eventName}`);
    console.log(JSON.stringify(data, null, 2));
    // Acá podrías enviar a tu propio backend, base de datos, etc.
  });

  await page.evaluate(() => {
    // Llamar a la función de Node cuando llegue un evento
    document.addEventListener('alert', (e) => {
      window.onAlertEvent('alert', e.detail);
    });
  });

  console.log('\n👂 Escuchando eventos... (Ctrl+C para salir)\n');
  // Mantener el proceso vivo
  await new Promise(() => {});
}

main().catch(console.error);