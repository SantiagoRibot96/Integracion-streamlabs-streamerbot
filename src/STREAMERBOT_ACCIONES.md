# Acciones en Streamer.bot al recibir una donación

Todos los ejemplos van dentro de una sub-acción **`Core → Execute C# Code`** en la acción `Streamlabs Donation`.  
Variables disponibles desde el scraper: `%alertName%` `%donanteName%` `%donanteMonto%` `%donanteMoneda%` `%donanteTexto%` `%mediaVisualUrl%` `%mediaAudioUrl%` `%timestamp%`

---

## Índice
1. [Inicio automático del scraper](#1-inicio-automático-del-scraper)
2. [Lógica condicional](#2-lógica-condicional)
3. [Acciones en la PC](#3-acciones-en-la-pc)
4. [Acciones de stream (OBS)](#4-acciones-de-stream-obs)
5. [Domótica](#5-domótica)

---

## 1. Inicio automático del scraper

El objetivo es que el streamer solo abra Streamer.bot y el scraper Node.js arranque solo en segundo plano, sin pasos manuales adicionales.

### Acción: "Iniciar Scraper"

- **Trigger**: `Core → Streamer.bot Started`
- **Sub-acción**: `Core → Execute C# Code`

El código guarda el PID del proceso al arrancarlo. Al volver a abrir Streamer.bot, primero mata el proceso anterior por PID (por si quedó huérfano de una sesión previa) y luego arranca uno nuevo. Esto evita tener dos scrapers corriendo al mismo tiempo si Streamer.bot se cerró de forma inesperada.

> **¿Por qué PID y no por nombre de proceso?**  
> Buscar por nombre (`node.exe`) mataría todos los procesos Node del sistema, incluyendo otras apps que el streamer pueda tener abiertas. El PID identifica exactamente el proceso que nosotros arrancamos.

```csharp
using System.Diagnostics;

public class CPHInline
{
    public bool Execute()
    {
        // Si quedó un proceso huérfano de la sesión anterior, cerrarlo por PID
        // true = leer desde disco (el valor persiste aunque Streamer.bot se haya cerrado)
        int savedPid = CPH.GetGlobalVar<int>("scraperPid", true);
        if (savedPid > 0)
        {
            try
            {
                Process.GetProcessById(savedPid)?.Kill();
                CPH.LogInfo($"Proceso anterior cerrado (PID {savedPid})");
            }
            catch { /* ya no existía, no pasa nada */ }
        }

        var info = new ProcessStartInfo
        {
            FileName         = "node.exe",
            Arguments        = "\"C:\\Users\\casa\\Desktop\\repo\\Integracion streamlabs y streamer.bot\\src\\index.js\"",
            WorkingDirectory = @"C:\Users\casa\Desktop\repo\Integracion streamlabs y streamer.bot\src",
            CreateNoWindow   = true,
            UseShellExecute  = false,
        };

        var proc = Process.Start(info);
        // true = guardar en disco para que sobreviva al cierre de Streamer.bot
        CPH.SetGlobalVar("scraperPid", proc.Id, true);
        CPH.LogInfo($"Scraper iniciado ✅ (PID {proc.Id})");
        return true;
    }
}
```

### Flujo completo desde el punto de vista del streamer

```
Streamer abre Streamer.bot
        ↓
Trigger "Streamer.bot Started" → arranca node src/index.js en segundo plano
        ↓
Llega una donación en Streamlabs
        ↓
Scraper la detecta → POST /DoAction → Streamer.bot dispara "Streamlabs Donation"
        ↓
Sub-acciones: TTS, luces, OBS, chat...
        ↓
Streamer cierra Streamer.bot
        ↓
Trigger "Streamer.bot Exiting" → mata el proceso node limpiamente
```

---

## 2. Lógica condicional

### Detectar palabra o frase secreta en el mensaje

```csharp
using System;

public class CPHInline
{
    public bool Execute()
    {
        string texto  = args["donanteTexto"].ToString().ToLower();
        string nombre = args["donanteName"].ToString();

        if (texto.Contains("perro rojo rabioso"))
        {
            CPH.LogInfo($"¡Palabra secreta activada por {nombre}!");
            CPH.RunAction("Accion Secreta");   // dispara otra acción de Streamer.bot
            return true;
        }

        // Sin la palabra → flujo normal
        CPH.LogInfo($"Donación normal de {nombre}");
        return true;
    }
}
```

### Múltiples palabras / frases clave

```csharp
using System;
using System.Collections.Generic;

public class CPHInline
{
    public bool Execute()
    {
        string texto = args["donanteTexto"].ToString().ToLower();

        var comandos = new Dictionary<string, string>
        {
            { "perro rojo rabioso", "Accion Secreta"   },
            { "lluvia de confetti", "Accion Confetti"  },
            { "apagar luces",       "Accion LucesOff"  },
        };

        foreach (var kv in comandos)
        {
            if (texto.Contains(kv.Key))
            {
                CPH.LogInfo($"Comando detectado: {kv.Key}");
                CPH.RunAction(kv.Value);
                return true;
            }
        }

        return true;
    }
}
```

### Comparar monto (ej: premio si dona más de $50)

```csharp
using System;

public class CPHInline
{
    public bool Execute()
    {
        string montoStr = args["donanteMonto"].ToString().Replace(",", ".");
        double monto    = double.TryParse(montoStr,
                              System.Globalization.NumberStyles.Any,
                              System.Globalization.CultureInfo.InvariantCulture,
                              out double v) ? v : 0;

        if (monto >= 50)
            CPH.RunAction("Accion Donacion VIP");
        else if (monto >= 10)
            CPH.RunAction("Accion Donacion Media");
        else
            CPH.RunAction("Accion Donacion Basica");

        return true;
    }
}
```

---

## 3. Acciones en la PC

> Requieren los imports de la sección. Agregar al inicio de cada bloque que los necesite:
> ```csharp
> using System.Runtime.InteropServices;
> using System.Threading;
> using System.Windows.Forms;
> using System.Diagnostics;
> using System.IO;
> ```

### Declaraciones P/Invoke (copiar una vez por bloque)

```csharp
[DllImport("user32.dll")] static extern bool SetCursorPos(int x, int y);
[DllImport("user32.dll")] static extern void mouse_event(uint f, int dx, int dy, int d, int e);
[DllImport("user32.dll")] static extern void keybd_event(byte vk, byte scan, uint f, int e);
[DllImport("user32.dll")] static extern bool SetForegroundWindow(IntPtr hWnd);
[DllImport("user32.dll")] static extern IntPtr FindWindow(string cls, string title);

const uint MOUSE_LEFTDOWN  = 0x0002;
const uint MOUSE_LEFTUP    = 0x0004;
const uint KEY_UP          = 0x0002;
const byte VK_ENTER = 0x0D;
const byte VK_CTRL  = 0x11;
const byte VK_V     = 0x56;
const byte VK_WIN   = 0x5B;
const byte VK_R     = 0x52;
```

### Abrir una aplicación

```csharp
Process.Start(@"C:\Windows\System32\notepad.exe");

// Con argumentos
Process.Start("chrome.exe", "https://www.youtube.com");

// Script de PowerShell
Process.Start(new ProcessStartInfo {
    FileName  = "powershell.exe",
    Arguments = "-File \"C:\\scripts\\donacion.ps1\"",
    WindowStyle = ProcessWindowStyle.Hidden,
});
```

### Escribir texto en la ventana activa

```csharp
string nombre = args["donanteName"].ToString();
string monto  = args["donanteMonto"].ToString();
string moneda = args["donanteMoneda"].ToString();

Thread.Sleep(300);   // pequeña espera para que la ventana tome foco

// Texto literal
SendKeys.SendWait($"{nombre} donó {moneda}{monto}");

// Teclas especiales: Enter, Tab, Ctrl+V, F5...
SendKeys.SendWait("{ENTER}");
SendKeys.SendWait("{TAB}");
SendKeys.SendWait("^v");     // Ctrl+V
SendKeys.SendWait("%{F4}");  // Alt+F4
```

### Mover mouse y hacer clic en coordenadas

```csharp
SetCursorPos(960, 540);              // mover a x=960, y=540
Thread.Sleep(100);
mouse_event(MOUSE_LEFTDOWN, 0, 0, 0, 0);
mouse_event(MOUSE_LEFTUP,   0, 0, 0, 0);
```

### Enfocar una ventana específica y escribir en ella

```csharp
// Busca la ventana por título (parcial no funciona; debe coincidir exacto)
IntPtr hwnd = FindWindow(null, "Sin título - Bloc de notas");
if (hwnd != IntPtr.Zero)
{
    SetForegroundWindow(hwnd);
    Thread.Sleep(200);
    SendKeys.SendWait("Texto enviado desde Streamer.bot{ENTER}");
}
```

### Notificación nativa de Windows (toast)

```csharp
// Usar PowerShell para lanzar un BurntToast / notificación básica
string nombre = args["donanteName"].ToString();
string monto  = args["donanteMonto"].ToString();
string msg    = $"{nombre} donó ${monto}";

Process.Start(new ProcessStartInfo {
    FileName  = "powershell.exe",
    Arguments = $"-Command \"[System.Reflection.Assembly]::LoadWithPartialName('System.Windows.Forms'); " +
                $"$n = New-Object System.Windows.Forms.NotifyIcon; " +
                $"$n.Icon = [System.Drawing.SystemIcons]::Information; " +
                $"$n.Visible = $true; " +
                $"$n.ShowBalloonTip(5000, 'Nueva donacion', '{msg}', 'Info')\"",
    WindowStyle = ProcessWindowStyle.Hidden,
    CreateNoWindow = true,
});
```

### Escribir en un archivo de log propio

```csharp
string linea = $"{args["timestamp"]} | {args["donanteName"]} | {args["donanteMoneda"]}{args["donanteMonto"]} | {args["donanteTexto"]}";
File.AppendAllText(@"C:\streams\donaciones.txt", linea + "\r\n");
```

---

## 4. Acciones de stream (OBS)

> Requiere OBS WebSocket instalado y configurado en Streamer.bot:  
> `Settings → Integrations → OBS WebSocket`

### Cambiar escena

```csharp
CPH.ObsSetScene("Escena Donacion");
Thread.Sleep(5000);           // mostrar 5 segundos
CPH.ObsSetScene("En vivo");   // volver a la escena principal
```

### Activar / desactivar una fuente

```csharp
// Parámetros: nombre de escena, nombre de la fuente, visible (true/false)
CPH.ObsSetSourceVisibility("En vivo", "AlertOverlay", true);
Thread.Sleep(4000);
CPH.ObsSetSourceVisibility("En vivo", "AlertOverlay", false);
```

### Reproducir un sonido local

```csharp
// Ruta al archivo .wav o .mp3
CPH.PlaySound(@"C:\streams\sonidos\donacion.wav");
```

### TTS — leer la donación en voz alta

```csharp
string nombre = args["donanteName"].ToString();
string monto  = args["donanteMonto"].ToString();
string moneda = args["donanteMoneda"].ToString();
string texto  = args["donanteTexto"].ToString();

string mensaje = $"{nombre} donó {moneda}{monto}. Dice: {texto}";
CPH.TtsSpeak(mensaje, "Microsoft Sabina", false);
// Voces disponibles: las que tengas instaladas en Windows
// false = no interrumpir TTS actual; true = interrumpir
```

### Mandar mensaje al chat de Twitch / YouTube

```csharp
string nombre = args["donanteName"].ToString();
string monto  = args["donanteMonto"].ToString();
string moneda = args["donanteMoneda"].ToString();

CPH.SendMessage($"¡Gracias {nombre} por la donación de {moneda}{monto}! 🎉");
// CPH.SendYouTubeMessage() para YouTube si corresponde
```

---

## 5. Domótica

### 4.1 Home Assistant (via REST API local)

> Home Assistant corre por defecto en `http://homeassistant.local:8123`.  
> Necesitás un **Long-Lived Access Token** desde tu perfil de usuario en HA.

```csharp
using System;
using System.Net.Http;
using System.Text;
using System.Threading.Tasks;

public class CPHInline
{
    static readonly HttpClient http = new HttpClient();

    const string HA_URL   = "http://homeassistant.local:8123";
    const string HA_TOKEN = "TU_TOKEN_AQUI";

    // Llamar a un servicio de HA (ej: encender una luz)
    void HaCall(string domain, string service, string entityId, string extraJson = "")
    {
        string url  = $"{HA_URL}/api/services/{domain}/{service}";
        string body = string.IsNullOrEmpty(extraJson)
            ? $"{{\"entity_id\":\"{entityId}\"}}"
            : $"{{\"entity_id\":\"{entityId}\",{extraJson}}}";

        http.DefaultRequestHeaders.Clear();
        http.DefaultRequestHeaders.Add("Authorization", $"Bearer {HA_TOKEN}");

        http.PostAsync(url, new StringContent(body, Encoding.UTF8, "application/json"))
            .Wait();
    }

    public bool Execute()
    {
        string nombre = args["donanteName"].ToString();

        // Encender luz
        HaCall("light", "turn_on", "light.sala");

        // Encender con color (RGB rojo) y brillo
        HaCall("light", "turn_on", "light.sala",
            "\"rgb_color\":[255,0,0],\"brightness\":200");

        // Apagar
        // HaCall("light", "turn_off", "light.sala");

        // Activar un script de HA
        // HaCall("script", "turn_on", "script.donacion_alerta");

        // Activar una escena
        // HaCall("scene", "turn_on", "scene.donacion");

        CPH.LogInfo($"HA: luces activadas para donación de {nombre}");
        return true;
    }
}
```

### 4.2 Philips Hue (Bridge local, sin nube)

> IP del bridge en tu red local. Necesitás un **username** de la API Hue  
> (se obtiene presionando el botón del bridge y haciendo un POST a `/api`).

```csharp
using System.Net.Http;
using System.Text;

public class CPHInline
{
    static readonly HttpClient http = new HttpClient();

    const string HUE_BRIDGE   = "http://192.168.1.X";   // IP del bridge
    const string HUE_USERNAME = "TU_USERNAME_HUE";
    const int    LUZ_ID       = 1;                       // ID de la lámpara

    void HuePut(string body)
    {
        string url = $"{HUE_BRIDGE}/api/{HUE_USERNAME}/lights/{LUZ_ID}/state";
        http.PutAsync(url, new StringContent(body, Encoding.UTF8, "application/json")).Wait();
    }

    public bool Execute()
    {
        // Encender en rojo
        HuePut("{\"on\":true,\"sat\":254,\"bri\":200,\"hue\":0}");

        System.Threading.Thread.Sleep(5000);

        // Volver a blanco
        HuePut("{\"on\":true,\"sat\":0,\"bri\":254,\"ct\":370}");

        return true;
    }
}
```

### 4.3 IFTTT Webhook (universal — controla cualquier dispositivo integrado en IFTTT)

> En IFTTT: creás un Applet con trigger **"Webhooks / Receive a web request"**,  
> event name: `donacion_recibida`. El then puede ser cualquier acción (Alexa, Google Home, TP-Link, etc.)

```csharp
using System.Net.Http;

public class CPHInline
{
    static readonly HttpClient http = new HttpClient();

    const string IFTTT_KEY   = "TU_API_KEY_IFTTT";
    const string IFTTT_EVENT = "donacion_recibida";

    public bool Execute()
    {
        string nombre = args["donanteName"].ToString();
        string monto  = args["donanteMonto"].ToString();
        string moneda = args["donanteMoneda"].ToString();

        string url  = $"https://maker.ifttt.com/trigger/{IFTTT_EVENT}/with/key/{IFTTT_KEY}";
        string body = $"{{\"value1\":\"{nombre}\",\"value2\":\"{moneda}{monto}\",\"value3\":\"donacion\"}}";

        http.PostAsync(url, new System.Text.StringContent(body,
            System.Text.Encoding.UTF8, "application/json")).Wait();

        CPH.LogInfo($"IFTTT disparado para {nombre}");
        return true;
    }
}
```

### 4.4 Govee (luces LED — API oficial en la nube)

> Requiere API Key de Govee (se solicita por email a developer@govee.com).  
> Device ID y model se obtienen con un GET a `https://developer-api.govee.com/v1/devices`.

```csharp
using System.Net.Http;
using System.Text;

public class CPHInline
{
    static readonly HttpClient http = new HttpClient();

    const string GOVEE_KEY    = "TU_API_KEY_GOVEE";
    const string GOVEE_DEVICE = "XX:XX:XX:XX:XX:XX:XX:XX";
    const string GOVEE_MODEL  = "H6159";

    void GoveeColor(int r, int g, int b)
    {
        string url = "https://developer-api.govee.com/v1/devices/control";
        string body = $@"{{
            ""device"":""{GOVEE_DEVICE}"",
            ""model"":""{GOVEE_MODEL}"",
            ""cmd"":{{""name"":""color"",""value"":{{""r"":{r},""g"":{g},""b"":{b}}}}}
        }}";

        http.DefaultRequestHeaders.Clear();
        http.DefaultRequestHeaders.Add("Govee-API-Key", GOVEE_KEY);
        http.PostAsync(url, new StringContent(body, Encoding.UTF8, "application/json")).Wait();
    }

    public bool Execute()
    {
        // Flash naranja al recibir donación
        GoveeColor(255, 80, 0);
        System.Threading.Thread.Sleep(4000);
        GoveeColor(255, 255, 255);   // volver a blanco
        return true;
    }
}
```

---

## Estructura recomendada: una acción maestra

En lugar de meter todo en un solo bloque de C#, conviene tener una acción principal que llame a acciones específicas según condiciones:

```
Acción: "Streamlabs Donation"
│
├── Execute C# Code → "Router de donación"
│       Lee texto, monto, nombre
│       Llama CPH.RunAction() según condición
│
├── Acción: "Donacion VIP"         (monto >= 50)
│       ├── ObsSetScene
│       ├── TtsSpeak
│       └── Execute C# → HA / Hue
│
├── Acción: "Donacion Normal"      (resto)
│       └── TtsSpeak
│
└── Acción: "Accion Secreta"       (palabra clave)
        ├── Execute C# → controlar luces
        └── SendMessage al chat
```

Esto hace que cada acción sea independiente, fácil de probar y modificar sin romper el resto.
