const puppeteer = require('puppeteer');
const fs = require('fs');

const ALERT_BOX_URL = 'https://streamlabs.com/alert-box/v3/EE30651144E8530B510F7178E472780726F43437165A0FC2CB0288F1BD9252890D4378A65E2363087772C397E191D284E5DCDA7E2A623CDC17C0C1605C2FFA22ECC6AEDA8B6945A76609B05FACC443B6FCBB08607F719418141AF86D104A5ABBE97742D3941AC00F27B9DF023B17777639730148F560036E29756F3696';
const LOG_FILE = 'mutations.jsonl';

async function main() {
    const browser = await puppeteer.launch({
        headless: false,
        devtools: false, // ya no necesitamos DevTools
        args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'],
    });

    const page = await browser.newPage();
    page.on('console', msg => {
        //if (msg.text().startsWith('[ALERTA]')) {
            console.log(msg.text());
        //}
    });

    await page.goto(ALERT_BOX_URL, { waitUntil: 'networkidle2', timeout: 30000 });
    console.log('✅ Widget cargado');

    await page.waitForSelector('#sl_frame', { timeout: 10000 });
    const slFrame    = await page.$('#sl_frame');
    const frameContent = await slFrame.contentFrame();

    if (!frameContent) {
        console.error('❌ No se pudo acceder al iframe');
        return;
    }

    console.log('✅ Escuchando donaciones...\n');

/*     // ─── Bridge: de browser → Node.js ────────────────────────────────────
    await page.exposeFunction('onDonation', (data) => {
        console.log('\n🔔 ══════════════════════════════════════');
        console.log(`   👤 Donante : ${data.name}`);
        console.log(`   💰 Monto   : ${data.amount}`);
        console.log(`   💬 Mensaje : ${data.message}`);
        console.log(`   🕐 Hora    : ${data.timestamp}`);
        console.log('══════════════════════════════════════\n');
        console.log(data);
        // ── Acá va tu integración con Streamer.bot ──
        // sendToStreamerBot(data);
    }); */

    await page.exposeFunction('onMutation', (data) => {
        // Mostrar en consola resumido
        console.log(`\n[${data.type?.toUpperCase() || 'EVENT'}] ${data.tag} .${data.classes}`);
        if (data.text)          console.log(`  texto   : ${data.text.substring(0, 120)}`);
        if (data.spans?.length) console.log(`  spans   : ${JSON.stringify(data.spans)}`);
        if (data.media?.images?.length) console.log(`  imágenes: ${JSON.stringify(data.media.images)}`);
        if (data.media?.videos?.length) console.log(`  videos  : ${JSON.stringify(data.media.videos)}`);
        if (data.media?.audio?.length)  console.log(`  audio   : ${JSON.stringify(data.media.audio)}`);
        if (data.styles?.animationName && data.styles.animationName !== 'none') {
            console.log(`  animación: ${data.styles.animationName}`);
        }

        // Guardar línea completa en el archivo (JSON Lines format)
        fs.appendFileSync(LOG_FILE, JSON.stringify(data) + '\n');
    });
    
    // ─── MutationObserver dentro del iframe ──────────────────────────────
    await frameContent.evaluate(() => {
        // ── Serializar un nodo completo con TODA su información ─────────────
        function serializeNode(node) {
            if (node.nodeType !== 1) return null; // solo elementos HTML

            // ── Atributos ──────────────────────────────────────────────────────
            const attributes = {};
            for (const attr of node.attributes) {
                attributes[attr.name] = attr.value;
            }

            // ── Estilos computados relevantes ──────────────────────────────────
            const computed = window.getComputedStyle(node);
            const styles = {
                display:          computed.display,
                visibility:       computed.visibility,
                opacity:          computed.opacity,
                animation:        computed.animation,
                animationName:    computed.animationName,
                backgroundImage:  computed.backgroundImage,
                fontFamily:       computed.fontFamily,
                color:            computed.color,
            };

            // ── CSS custom properties (variables) del nodo ─────────────────────
            const cssVars = {};
            for (const sheet of document.styleSheets) {
                try {
                    for (const rule of sheet.cssRules) {
                        if (rule.style) {
                            for (const prop of rule.style) {
                                if (prop.startsWith('--')) {
                                    cssVars[prop] = rule.style.getPropertyValue(prop).trim();
                                }
                            }
                        }
                    }
                } catch(e) {} // ignorar reglas cross-origin
            }

            // ── Recursos multimedia dentro del nodo ───────────────────────────
            const media = {
                images:  [...node.querySelectorAll('img')]
                            .map(el => ({ src: el.src, alt: el.alt })),
                videos:  [...node.querySelectorAll('video')]
                            .map(el => ({
                            src:      el.src,
                            currentSrc: el.currentSrc,
                            sources:  [...el.querySelectorAll('source')].map(s => s.src),
                            })),
                iframes: [...node.querySelectorAll('iframe')]
                            .map(el => ({ src: el.src, id: el.id })),
                audio:   [...node.querySelectorAll('audio')]
                            .map(el => ({
                            src:     el.src,
                            sources: [...el.querySelectorAll('source')].map(s => s.src),
                            })),
            };

            // ── Texto ──────────────────────────────────────────────────────────
            const spans = [...node.querySelectorAll('span')]
                .map(s => s.textContent.trim())
                .filter(t => t && !t.includes('BESbswy'));

            const fullText = node.textContent
                .split('\n')
                .map(l => l.trim())
                .filter(l => l && !l.includes('BESbswy'))
                .join(' | ');

            // ── HTML completo (para inspección manual) ─────────────────────────
            const rawHTML = node.outerHTML.substring(0, 2000);

            // ── Estructura de hijos directos ───────────────────────────────────
            const children = [...node.children].map(child => ({
                tag:       child.tagName,
                id:        child.id        || null,
                classes:   child.className || null,
                text:      child.textContent.trim().substring(0, 100),
                src:       child.src       || child.getAttribute('src') || null,
                dataSrc:   child.dataset?.src || null,
            }));

            return {
                tag:        node.tagName,
                id:         node.id        || null,
                classes:    node.className || null,
                attributes,
                styles,
                cssVars,
                text:       fullText,
                spans,
                media,
                children,
                rawHTML,
                timestamp:  new Date().toISOString(),
            };
/*         // Extraer datos estructurados del nodo de alerta
        function parseDonationNode(node) {
        const fullText = node.textContent || '';

        // Filtrar ruido de Google Fonts
        if (fullText.includes('BESbswy')) return null;
        // Solo procesar si tiene contenido real
        if (fullText.trim().length < 3) return null;

        // Buscar spans con datos específicos
        // El widget genera spans para nombre y monto por separado
        const spans = [...node.querySelectorAll('span')]
            .map(s => s.textContent.trim())
            .filter(t => t && !t.includes('BESbswy') && t.length > 0);

        // El primer span suele ser el nombre, el segundo el monto
        // Formato típico: ["@yaelpanda4478", "MX$20"]
        const uniqueSpans = [...new Set(spans)]; // deduplicar

        // Detectar si es una alerta de donación por el texto
        const isDonation = fullText.includes('$') || 
                            fullText.includes('plata') || 
                            fullText.includes('donó') ||
                            fullText.includes('donated');

        if (!isDonation) return null;

        // Extraer nombre (span con @)
        const nameSpan = uniqueSpans.find(s => s.startsWith('@'));
        // Extraer monto (span con $ o moneda)
        const amountSpan = uniqueSpans.find(s => /[\$€£¥]|\d/.test(s) && s !== nameSpan);

        // Extraer mensaje (líneas del texto completo sin nombre ni monto)
        const lines = fullText
            .split('\n')
            .map(l => l.trim())
            .filter(l => l && !l.includes('BESbswy'));

        // El mensaje del donante suele ser la última línea con contenido
        const messageLine = lines.filter(l =>
            l !== nameSpan &&
            l !== amountSpan &&
            !l.includes(nameSpan) &&
            !l.includes(amountSpan)
        ).pop();

        return {
            name:      nameSpan    || 'Desconocido',
            amount:    amountSpan  || '?',
            message:   messageLine || '',
            timestamp: new Date().toISOString(),
            rawText:   fullText.trim().substring(0, 200),
        }; */
        }
        // ── Observer: captura todo sin filtrar ──────────────────────────────
        const seen = new Set(); // evitar duplicados por nodo idéntico

        const observer = new MutationObserver((mutations) => {
            for (const mutation of mutations) {

                // ── Nodos agregados ──────────────────────────────────────────────
                mutation.addedNodes.forEach(node => {
                    if (node.nodeType !== 1) return;
                    if (node.textContent?.includes('BESbswy')) return; // filtrar font detection

                    // Usar outerHTML como fingerprint del nodo
                    const fingerprint = node.outerHTML?.substring(0, 100);
                    if (seen.has(fingerprint)) return;
                    seen.add(fingerprint);
                    setTimeout(() => seen.delete(fingerprint), 15000); // expirar en 15s

                    const data = serializeNode(node);
                    if (!data) return;

                    console.log('[MUTATION:ADD]', JSON.stringify(data));
                    window.onMutation({ type: 'added', ...data });
                });

                // ── Cambios de atributos (clases, estilos, src) ──────────────────
                if (mutation.type === 'attributes') {
                    const node = mutation.target;
                    console.log('[MUTATION:ATTR]', JSON.stringify({
                        tag:       node.tagName,
                        id:        node.id || null,
                        classes:   node.className || null,
                        attribute: mutation.attributeName,
                        oldValue:  mutation.oldValue,
                        newValue:  node.getAttribute(mutation.attributeName),
                        timestamp: new Date().toISOString(),
                    }));
                }
            }
        });

        observer.observe(document.body, {
            childList:      true,
            subtree:        true,
            attributes:     true,
            attributeOldValue: true,          // capturar valor anterior del atributo
            attributeFilter: ['src', 'class', 'style', 'data-src', 'href'], // atributos relevantes
        });

        console.log('[OBSERVER] Modo dump completo activo ✅');
    });
/*         // ── Observer ────────────────────────────────────────────────────────
        let lastAlertId = null; // evitar procesar el mismo nodo dos veces

        const observer = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
            mutation.addedNodes.forEach(node => {
            if (node.nodeType !== 1) return; // solo elementos HTML

            // Buscar el div contenedor principal de la alerta
            // Tiene clase "animated" o contiene spans con datos
            const isAlertContainer =
                node.classList?.contains('animated') ||
                node.classList?.contains('hidden') ||
                node.querySelector?.('span');

            if (!isAlertContainer) return;

            // Pequeño delay para que el DOM termine de renderizarse
            setTimeout(() => {
                const data = parseDonationNode(node);
                if (!data) return;

                // Evitar duplicados (el observer puede disparar múltiples veces)
                const alertId = `${data.name}-${data.amount}-${data.timestamp.substring(0, 16)}`;
                if (alertId === lastAlertId) return;
                lastAlertId = alertId;

                console.log('[ALERTA]', JSON.stringify(data));
                window.onDonation(data); // llamar a Node.js
            }, 100);
            });
        }
        });

        observer.observe(document.body, {
        childList: true,
        subtree: true,
        });
    });
 */
    await new Promise(() => {});
}

main().catch(console.error);